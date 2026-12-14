/**
 * Role and field-level authorisation.
 *
 * Two separate questions are answered here:
 *   1. Capability  — may this role perform this kind of action at all?
 *   2. Field policy — which columns of a task may this role write?
 *
 * Keeping both as data (rather than scattered `if (role === ...)` checks) means
 * the rules are testable in isolation and visible in one place.
 */
import { Role } from './enums.ts';
import { forbidden, notFound } from '../lib/errors.ts';

export const Capability = {
  CreateProject: 'project:create',
  CreateWorkstream: 'workstream:create',
  CreateMilestone: 'milestone:create',
  CreateDeliverable: 'deliverable:create',
  CreateTask: 'task:create',
  ViewAllTasks: 'task:view_all',
  ReassignTask: 'task:reassign',
  DecideDeadlineRequest: 'deadline_request:decide',
  RequestDeadlineChange: 'deadline_request:create',
  ViewTeamProgress: 'dashboard:team',
  /**
   * See the roster: who exists, their role, their email.
   *
   * Separate from ManageTeam because viewing and changing are different
   * questions — they simply have the same answer, which is "a manager".
   * Knowing who holds which role is organisational information, not
   * something needed to do or to review the work.
   */
  ViewTeam: 'team:view',
  ResolveClarification: 'clarification:resolve',
  ManageTeam: 'team:manage',
  ManageSupply: 'supply:manage',
  BulkAssignTasks: 'task:bulk_assign',
} as const;
export type Capability = (typeof Capability)[keyof typeof Capability];

const MANAGER_CAPABILITIES: readonly Capability[] = [
  Capability.CreateProject,
  Capability.CreateWorkstream,
  Capability.CreateMilestone,
  Capability.CreateDeliverable,
  Capability.CreateTask,
  Capability.ViewAllTasks,
  Capability.ReassignTask,
  Capability.DecideDeadlineRequest,
  Capability.ViewTeamProgress,
  Capability.ViewTeam,
  Capability.ResolveClarification,
  Capability.ManageTeam,
  Capability.ManageSupply,
  Capability.BulkAssignTasks,
];

const EMPLOYEE_CAPABILITIES: readonly Capability[] = [Capability.RequestDeadlineChange];

/**
 * A reviewer holds every capability a Task Assigner does: the roles differ in
 * name and in what each is expected to do day to day, not in what the system
 * will let them do. They also keep the right to ask for an extension, because
 * they may own work of their own.
 */
const REVIEWER_CAPABILITIES: readonly Capability[] = [
  ...MANAGER_CAPABILITIES,
  Capability.RequestDeadlineChange,
];

/**
 * Whether a role carries Task Assigner powers: manager and reviewer both do.
 * Every "is this a manager?" question that is really about what somebody may
 * do goes through here, so the two cannot drift apart.
 */
export const isTaskAssigner = (role: Role): boolean =>
  role === Role.Manager || role === Role.Reviewer;

export const CAPABILITIES_BY_ROLE: Record<Role, readonly Capability[]> = {
  [Role.Manager]: MANAGER_CAPABILITIES,
  [Role.Reviewer]: REVIEWER_CAPABILITIES,
  [Role.Employee]: EMPLOYEE_CAPABILITIES,
};

/**
 * Whether a role sees the whole board rather than only its own work.
 *
 * Read-only breadth, nothing more: a reviewer has to be able to find what is
 * waiting on them, which is not the same as being able to change it.
 */
export const seesAllWork = (role: Role): boolean => isTaskAssigner(role);

export const can = (role: Role, capability: Capability): boolean =>
  CAPABILITIES_BY_ROLE[role].includes(capability);

/**
 * Whether a person may delete a task.
 *
 * Deliberately NOT a role capability: deleting is irreversible, so it is
 * granted to named individuals (by email) rather than to everyone who holds a
 * role. The allowlist comes from configuration; this stays a pure check.
 */
export const isTaskDeleter = (
  email: string | null | undefined,
  allowlist: readonly string[],
): boolean => !!email && allowlist.includes(email.toLowerCase());

export function assertCan(role: Role, capability: Capability): void {
  if (!can(role, capability)) {
    throw forbidden(`Your role (${role}) is not permitted to perform "${capability}".`);
  }
}

/**
 * Task fields a member may write on a task they are involved in.
 * Everything outside this list — owner, project, priority, due date — is
 * Task-Assigner-only, which is what the "no silent reassignment or deadline
 * extension" rule comes down to.
 */
export const EMPLOYEE_WRITABLE_TASK_FIELDS = [
  'status',
  'progress',
  'blocker',
  'nextAction',
  'evidenceUrl',
] as const;

export const MANAGER_WRITABLE_TASK_FIELDS = [
  ...EMPLOYEE_WRITABLE_TASK_FIELDS,
  'title',
  'description',
  'ownerId',
  'reviewerId',
  'supportingMemberIds',
  'priority',
  'effortDays',
  'startDate',
  'dueDate',
  'milestoneId',
  'deliverableId',
  'dependencyTaskIds',
] as const;

export type TaskField = (typeof MANAGER_WRITABLE_TASK_FIELDS)[number];

export const WRITABLE_TASK_FIELDS_BY_ROLE: Record<Role, readonly TaskField[]> = {
  [Role.Manager]: MANAGER_WRITABLE_TASK_FIELDS,
  [Role.Reviewer]: MANAGER_WRITABLE_TASK_FIELDS,
  [Role.Employee]: EMPLOYEE_WRITABLE_TASK_FIELDS,
};

/** Human-facing reason used when a member attempts a Task-Assigner-only field. */
const FIELD_DENIAL_REASON: Partial<Record<TaskField, string>> = {
  ownerId: 'Only a Task Assigner can reassign a task owner.',
  priority: 'Only a Task Assigner can change priority.',
  dueDate: 'Request a deadline change instead — a Task Assigner must approve it.',
  effortDays: 'Only a Task Assigner can change the effort budget.',
  startDate: 'Only a Task Assigner can change the start date.',
  milestoneId: 'Only a Task Assigner can move a task to another milestone.',
  deliverableId: 'Only a Task Assigner can move a task to another deliverable.',
  reviewerId: 'Only a Task Assigner can change the reviewer.',
  supportingMemberIds: 'Only a Task Assigner can change supporting members.',
  dependencyTaskIds: 'Only a Task Assigner can change dependencies.',
  title: 'Only a Task Assigner can rename a task.',
  description: 'Only a Task Assigner can edit the task description.',
};

export const canWriteTaskField = (role: Role, field: TaskField): boolean =>
  WRITABLE_TASK_FIELDS_BY_ROLE[role].includes(field);

export function assertCanWriteTaskFields(role: Role, fields: readonly string[]): void {
  const denied = fields.filter((f) => !canWriteTaskField(role, f as TaskField));
  if (denied.length === 0) return;
  const reasons = denied.map((f) => FIELD_DENIAL_REASON[f as TaskField] ?? `"${f}" is read-only for your role.`);
  throw forbidden(`${[...new Set(reasons)].join(' ')} (fields: ${denied.join(', ')})`);
}

/** Who a member counts as "involved" for: owner, supporter or reviewer. */
export type TaskParticipants = {
  /** `null` for work nobody has been assigned yet. */
  readonly ownerId: string | null;
  readonly reviewerId: string | null;
  readonly supportingMemberIds: readonly string[];
};

export const isParticipant = (task: TaskParticipants, userId: string): boolean =>
  (task.ownerId !== null && task.ownerId === userId) ||
  (task.reviewerId !== null && task.reviewerId === userId) ||
  task.supportingMemberIds.includes(userId);

export const canViewTask = (role: Role, task: TaskParticipants, userId: string): boolean =>
  seesAllWork(role) || isParticipant(task, userId);

export function assertCanViewTask(role: Role, task: TaskParticipants, userId: string): void {
  if (!canViewTask(role, task, userId)) {
    throw forbidden('You can only view tasks you are assigned to.');
  }
}

/**
 * Updating is narrower than viewing: a supporting member or reviewer can see a
 * task, but only the owner (or a Task Assigner) drives its status and progress.
 */
export const canUpdateTask = (role: Role, task: TaskParticipants, userId: string): boolean =>
  isTaskAssigner(role) ||
  (task.ownerId !== null && task.ownerId === userId) ||
  (task.reviewerId !== null && task.reviewerId === userId);

export function assertCanUpdateTask(role: Role, task: TaskParticipants, userId: string): void {
  if (!canUpdateTask(role, task, userId)) {
    throw forbidden('Only the task owner, its reviewer or a Task Assigner can update this task.');
  }
}

/**
 * Which workstreams an actor may see.
 *
 * A Task Assigner sees the whole plan. A Member sees only the workstreams they
 * hold work in — the structure around someone else's workstream is as
 * invisible to them as the tasks inside it.
 *
 * Kept as a value rather than a predicate over the database so this stays pure
 * and the caller resolves the ids once per request instead of per node.
 */
export type WorkstreamScope =
  /** Every workstream, present and future. */
  | { readonly kind: 'all' }
  /** Exactly these ids and no others. */
  | { readonly kind: 'some'; readonly ids: ReadonlySet<string> };

export const ALL_WORKSTREAMS: WorkstreamScope = { kind: 'all' };

export const workstreamScope = (ids: Iterable<string>): WorkstreamScope => ({
  kind: 'some',
  ids: new Set(ids),
});

/** The scope a role implies, given the workstreams the user participates in. */
export const scopeForRole = (role: Role, participantWorkstreamIds: Iterable<string>): WorkstreamScope =>
  seesAllWork(role) ? ALL_WORKSTREAMS : workstreamScope(participantWorkstreamIds);

export const canViewWorkstream = (scope: WorkstreamScope, workstreamId: string): boolean =>
  scope.kind === 'all' || scope.ids.has(workstreamId);

/**
 * Refuses as "not found" rather than "forbidden" on purpose: a member has
 * no business learning that a workstream they cannot see exists at all.
 */
export function assertCanViewWorkstream(scope: WorkstreamScope, workstreamId: string): void {
  if (!canViewWorkstream(scope, workstreamId)) throw notFound('Workstream');
}
