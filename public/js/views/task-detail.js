/** Screens 5 & 8 — Task detail, update form, comments and activity history. */
import { api, session } from '../api.js';
import { isTaskAssigner } from '../access.js';
import {
  el, card, field, select, statusBadge, priorityTag, flagTag, progressBar, unassignedTag,
  formatDate, formatDateTime, relativeDays, pageHead, errorBox, toast, addDays, STATUS_LABEL,
  clarificationLabel, clarificationField, factId, daysInRange, todayIso,
  nextWorkingIso, workingDaysFrom, roleLabel,
} from '../ui.js';

const HISTORY_TEXT = {
  created: 'created the task',
  status_changed: 'changed status',
  progress_changed: 'updated progress',
  field_changed: 'changed',
  blocker_added: 'added a blocker',
  blocker_cleared: 'cleared the blocker',
  next_action_set: 'set the next action',
  evidence_linked: 'linked evidence',
  reassigned: 'reassigned the task',
  comment_added: 'commented',
  deadline_change_requested: 'requested a deadline change',
  deadline_change_approved: 'approved a deadline change',
  deadline_change_rejected: 'rejected a deadline change',
};

function historyLine(entry) {
  const parts = [el('span', { class: 'who', text: entry.actorName }), ' ', HISTORY_TEXT[entry.kind] ?? entry.kind];
  if (entry.field && entry.kind === 'field_changed') parts.push(' ', el('strong', { text: entry.field }));
  if (entry.fromValue && entry.toValue) {
    parts.push(': ', el('span', { class: 'muted', text: entry.fromValue }), ' → ', el('strong', { text: entry.toValue }));
  } else if (entry.toValue) {
    parts.push(': ', el('strong', { text: entry.toValue }));
  }
  if (entry.note) parts.push(el('div', { class: 'muted small', text: entry.note }));
  return el(
    'li',
    {},
    el('span', { class: 'when', text: formatDateTime(entry.createdAt) }),
    el('span', { class: 'what' }, parts),
  );
}


/**
 * How settled a task's schedule is, in words.
 *
 * Only two states survive: either the owner has said when they start, or they
 * have not. Nobody agrees a schedule any more, so there is no middle.
 */
const SCHEDULE_LABEL = {
  unset: 'No start date yet — the owner picks one',
  locked: 'Scheduled',
};

function scheduleLabel(task) {
  return SCHEDULE_LABEL[task.scheduleState] ?? task.scheduleState;
}

export async function taskDetailView(mount, params, taskId) {
  const [data, rules, dayLogs] = await Promise.all([
    api.task(taskId),
    api.rules(),
    api.dayLogs(taskId),
  ]);
  const task = data.task;
  const maxEffortDays = rules.maxTaskEffortDays;
  const me = session.user;
  const isManager = isTaskAssigner(me?.role);
  const canDrive = isManager || task.ownerId === me?.id || task.reviewerId === me?.id;
  const isOwner = task.ownerId === me?.id;
  const isReviewer = task.reviewerId === me?.id;
  const isDoer = isOwner || (task.supportingMemberIds ?? []).includes(me?.id);
  const locked = task.scheduleState === 'locked';

  const openClarifications = (task.clarifications ?? []).filter((c) => !c.resolved);

  /**
   * A gap is rendered on the field it is about.
   *
   * The task list says "2 gaps"; the answer to "which two?" has to be visible
   * where the values are, not only in a side panel the reader must correlate
   * by hand. `field` maps a clarification code to a row of this panel.
   */
  const gapsOn = (label) => openClarifications.filter((c) => clarificationField(c.code) === label);

  /** Questions about the whole record rather than one field. */
  const recordGaps = openClarifications.filter((c) => clarificationField(c.code) === null);

  // Lookups the gap editors need, fetched the first time one is opened rather
  // than on every task view.
  let usersPromise = null;
  const loadUsers = () => (usersPromise ??= api.users());
  let tasksPromise = null;
  const loadTasks = () => (tasksPromise ??= api.tasks({}));
  let milestonesPromise = null;
  const loadMilestones = () => (milestonesPromise ??= api.milestones(task.workstreamId));

  /**
   * How to fill each field a gap can sit on: the control to show, and the
   * patch to send. `updateTask` closes the clarification itself once the value
   * lands, so there is no separate "mark as resolved" step to remember.
   */
  const FIELD_EDITOR = {
    Owner: {
      edit: 'Change owner',

      managerOnly: true,
      action: 'Assign an owner',
      done: 'Owner assigned',
      build: async () =>
        select(
          [
            { value: '', label: '— choose a person —' },
            ...(await loadUsers()).map((u) => ({ value: u.id, label: u.role ? `${u.name} (${u.role})` : u.name })),
          ],
          task.ownerId ?? '',
        ),
      payload: (node) => (node.value ? { ownerId: node.value } : null),
    },
    Priority: {
      edit: 'Change priority',

      managerOnly: true,
      action: 'Set a priority',
      done: 'Priority set',
      build: () =>
        select(
          [
            { value: '', label: '— choose —' },
            { value: 'P0', label: 'P0 — Critical' },
            { value: 'P1', label: 'P1 — High' },
            { value: 'P2', label: 'P2 — Normal' },
            { value: 'P3', label: 'P3 — Low' },
          ],
          task.priority ?? '',
        ),
      payload: (node) => (node.value ? { priority: node.value } : null),
    },
    'Due date': {
      gapOnly: true,

      managerOnly: true,
      action: 'Set a deadline',
      done: 'Deadline set',
      build: () => el('input', { type: 'date', value: task.dueDate ?? addDays(todayIso(), 7) }),
      payload: (node) => (node.value ? { dueDate: node.value } : null),
    },
    Status: {
      gapOnly: true,

      managerOnly: false,
      action: 'Set the status',
      done: 'Status set',
      build: () =>
        select(
          [
            { value: task.status, label: `${STATUS_LABEL[task.status]} (current)` },
            ...data.availableTransitions.map((t) => ({ value: t, label: `→ ${STATUS_LABEL[t]}` })),
          ],
          task.status,
        ),
      payload: (node) => (node.value !== task.status ? { status: node.value } : null),
    },
    Progress: {
      gapOnly: true,

      managerOnly: false,
      action: 'Record progress',
      done: 'Progress recorded',
      build: () =>
        el('input', { type: 'number', min: '0', max: '100', step: '5', value: task.progress ?? 0 }),
      payload: (node) => (node.value === '' ? null : { progress: Number(node.value) }),
    },
    Supporting: {
      edit: 'Change who is supporting',

      managerOnly: true,
      action: 'Confirm who is supporting',
      done: 'Supporting members confirmed',
      build: async () => {
        const box = el('select', { multiple: true, size: '4' });
        for (const user of await loadUsers()) {
          box.append(el('option', {
            value: user.id,
            selected: task.supportingMemberIds?.includes(user.id),
          }, user.name));
        }
        return box;
      },
      payload: (node) => ({ supportingMemberIds: [...node.selectedOptions].map((o) => o.value) }),
    },
    Hierarchy: {
      edit: 'Move to another milestone',

      managerOnly: true,
      action: 'Attach to a milestone',
      done: 'Milestone attached',
      build: async () => {
        const milestones = await loadMilestones();
        if (milestones.length === 0) {
          return el('div', { class: 'hint',
            text: 'This workstream has no milestones yet — add one from the project screen first.' });
        }
        return select(
          [{ value: '', label: '— choose a milestone —' },
           ...milestones.map((m) => ({ value: m.id, label: m.name }))],
          task.milestoneId ?? '',
        );
      },
      payload: (node) => (node.value ? { milestoneId: node.value } : null),
    },
    Reviewer: {
      managerOnly: true,
      action: 'Name a reviewer',
      edit: 'Change reviewer',
      done: 'Reviewer changed',
      build: async () =>
        select(
          (await loadUsers()).map((u) => ({ value: u.id, label: `${u.name} (${roleLabel(u.role)})` })),
          task.reviewerId ?? '',
        ),
      payload: (node) => (node.value && node.value !== task.reviewerId ? { reviewerId: node.value } : null),
    },
    Title: {
      managerOnly: true,
      action: 'Give it a title',
      edit: 'Rename',
      done: 'Title changed',
      build: () => el('input', { type: 'text', value: task.title }),
      payload: (node) => {
        const next = node.value.trim();
        return next && next !== task.title ? { title: next } : null;
      },
    },
    Description: {
      managerOnly: true,
      action: 'Describe the work',
      edit: task.description ? 'Edit description' : 'Add a description',
      done: 'Description saved',
      build: () => {
        const box = el('textarea', { rows: '4', placeholder: 'What does this task involve?' });
        box.value = task.description ?? '';
        return box;
      },
      // Empty clears it, so a description added by mistake can be taken back.
      payload: (node) => {
        const next = node.value.trim() || null;
        return next !== (task.description ?? null) ? { description: next } : null;
      },
    },
    Dependencies: {
      managerOnly: true,
      action: 'Say what must land first',
      edit: 'Change dependencies',
      done: 'Dependencies changed',
      build: async () => {
        const others = (await loadTasks()).filter((t) => t.id !== task.id);
        if (others.length === 0) {
          return el('div', { class: 'hint', text: 'There is no other task to depend on yet.' });
        }
        const box = el('select', { multiple: true, size: '6' });
        for (const other of others) {
          box.append(el('option', {
            value: other.id,
            selected: (task.dependencyTaskIds ?? []).includes(other.id),
          }, `${other.ref} ${other.title}`));
        }
        return box;
      },
      payload: (node) =>
        node.selectedOptions
          ? { dependencyTaskIds: [...node.selectedOptions].map((o) => o.value) }
          : null,
    },
  };

  /**
   * The control that turns a highlighted gap into a filled field in place —
   * without it the marker says what is missing but gives you nowhere to fix it.
   */
  const fixers = new Map();

  /**
   * `mode` is 'gap' when answering an unanswered question and 'edit' when
   * simply changing a value that is already there. The control and the write
   * are identical; only what the button says, and what it says when nothing
   * changed, differ.
   */
  function gapFixer(fieldName, mode = 'gap') {
    const spec = FIELD_EDITOR[fieldName];
    if (!spec) return null;
    if (mode === 'edit' && spec.gapOnly) return null;
    if (!(spec.managerOnly ? isManager : canDrive)) return null;
    const openLabel = mode === 'edit' ? (spec.edit ?? 'Change') : spec.action;

    const slot = el('div', { class: 'gap-fix' });

    const showButton = () =>
      slot.replaceChildren(
        el('button', {
          class: mode === 'edit' ? 'btn gap-fix-open subtle' : 'btn gap-fix-open',
          type: 'button',
          text: openLabel,
          onclick: showForm,
        }),
      );

    async function showForm() {
      slot.replaceChildren(el('span', { class: 'muted small', text: 'Loading…' }));
      let control;
      try {
        control = await spec.build();
      } catch (error) {
        slot.replaceChildren(errorBox(error));
        return;
      }
      const errors = el('div');
      const save = el('button', { class: 'primary', type: 'submit', text: 'Save' });
      slot.replaceChildren(
        el(
          'form',
          {
            class: 'gap-form',
            onsubmit: async (event) => {
              event.preventDefault();
              const payload = spec.payload(control);
              if (!payload) {
                errors.replaceChildren(errorBox({
                  message: mode === 'edit' ? 'Nothing has changed yet.' : 'Choose a value first.',
                }));
                return;
              }
              save.disabled = true;
              try {
                // What this screen was showing when the edit was made: the
                // server rejects the write if somebody else moved first.
                await api.updateTask(task.id, {
                  ...payload,
                  expectedLastUpdatedAt: task.lastUpdatedAt,
                });
              } catch (error) {
                errors.replaceChildren(errorBox(error));
                save.disabled = false;
                return;
              }
              toast(spec.done);
              // The value is stored by this point. A refresh that fails must
              // not look like a save that failed, or the next thing you do is
              // type it in again.
              try {
                await taskDetailView(mount, params, taskId);
              } catch {
                toast(`${spec.done}. Reload the page to see it.`, true);
                save.disabled = false;
              }
            },
          },
          errors,
          control,
          el('div', { class: 'row' }, save,
            el('button', { type: 'button', text: 'Cancel', onclick: showButton })),
        ),
      );
    }

    if (mode === 'gap') fixers.set(fieldName, showForm);
    showButton();
    return slot;
  }

  const gapNote = (clarification) =>
    el(
      'div',
      { class: 'gap-note' },
      el('span', { class: 'flag NEEDS_INFO', text: 'NEEDS INFO' }),
      el('span', { class: 'gap-why', text: clarificationLabel(clarification.code) }),
      el('div', { class: 'gap-detail', text: clarification.detail }),
      gapFixer(clarificationField(clarification.code)),
    );

  /** One dt/dd pair, carrying whatever gaps belong to that field. */
  function fact(label, ...content) {
    const gaps = gapsOn(label);
    const marked = gaps.length > 0 ? ' has-gap' : '';
    return [
      el('dt', { id: factId(label), class: `fact-label${marked}` }, label,
        gaps.length ? el('span', { class: 'sr-only', text: ' — needs information' }) : null),
      el(
        'dd',
        { class: `fact-value${marked}` },
        ...content,
        ...gaps.map(gapNote),
        // A gap already carries its own control; a second one beside it would
        // be two buttons for one decision.
        gaps.length === 0 ? gapFixer(label, 'edit') : null,
      ),
    ];
  }

  // --- facts panel --------------------------------------------------------
  const facts = el(
    'dl',
    { class: 'facts' },
    fact('Title', task.title),
    fact('Description', task.description
      ? el('div', { class: 'fact-prose', text: task.description })
      : el('span', { class: 'muted', text: 'None' })),
    fact('Owner', task.ownerName ? task.ownerName : unassignedTag()),
    fact('Reviewer', task.reviewerName ?? '—'),
    fact('Supporting', task.supportingMemberNames.join(', ') || '—'),
    fact('Status', statusBadge(task.status)),
    fact('Priority', priorityTag(task.priority),
      task.priority === null ? el('span', { class: 'small muted', text: ' not assigned' }) : null),
    fact('Progress', el('div', { class: 'row' },
      el('span', { class: 'small', text: task.progress === null ? 'unknown' : `${task.progress}%` }),
      el('div', { style: 'flex:1' }, progressBar(task.progress)))),
    task.progressNote ? fact('Reported as', task.progressNote) : null,
    fact('Start date', task.startDate ? formatDate(task.startDate) : 'Not set'),
    fact('Due date',
      task.dueDate === null
        ? el('span', { class: 'due none', text: 'No deadline agreed' })
        : formatDate(task.dueDate),
      task.status !== 'completed' && task.daysUntilDue !== null
        ? el('span', { class: 'muted small', text: ` · ${relativeDays(task.daysUntilDue)}` })
        : null,
      task.originalDueDate && task.dueDate !== task.originalDueDate
        ? el('div', { class: 'small muted', text: `Originally committed: ${formatDate(task.originalDueDate)}` })
        : null),
    fact(
      'Effort budget',
      task.effortDays === null
        ? el('span', { class: 'muted', text: 'not set' })
        : `${task.effortDays} working day${task.effortDays === 1 ? '' : 's'}`,
      task.originalEffortDays !== null && task.originalEffortDays !== task.effortDays
        ? el('div', {
            class: 'small muted',
            text: `Originally estimated: ${task.originalEffortDays} working days.`,
          })
        : null,
    ),
    fact(
      'Dates',
      el('span', { class: `badge schedule-${task.scheduleState}`, text: scheduleLabel(task) }),
      task.scheduleReviewNote
        ? el('div', { class: 'small muted', text: task.scheduleReviewNote })
        : null,
    ),
    task.sourceTimeline
      ? fact('Planned window', task.sourceTimeline,
          el('div', { class: 'small muted', text: 'Relative week range from the build timeline.' }))
      : null,
    task.sourceDate
      ? fact('Source log date', formatDate(task.sourceDate),
          el('div', { class: 'small muted', text: 'Date the task was logged — not a deadline.' }))
      : null,
    fact('Hierarchy',
      // The plan, opened on this task's own milestone where it has one.
      el('a', {
        href: task.milestoneId
          ? `#/milestones?open=${task.milestoneId}`
          : '#/milestones?groupBy=workstream',
        text: task.projectName,
      }),
      ` › ${task.workstreamName}`,
      task.milestoneName
        ? ` › ${task.milestoneName}${task.deliverableName ? ` › ${task.deliverableName}` : ''}`
        : el('span', { class: 'muted', text: ' › no milestone assigned' })),
    fact('Evidence', task.evidenceUrl
      ? el('a', { href: task.evidenceUrl, target: '_blank', rel: 'noreferrer noopener', text: task.evidenceUrl })
      : el('span', { class: 'muted', text: 'Not linked' })),
    fact('Dependencies', task.dependencyRefs.length
      ? el('div', { class: 'row' }, task.dependencyRefs.map((d) =>
          el('a', { href: `#/tasks/${d.id}`, title: d.title }, el('span', { class: 'ref', text: d.ref }), ' ', statusBadge(d.status))))
      : el('span', { class: 'muted', text: 'None' })),
    fact('Reviewer note', task.reviewNote ?? '—'),
    fact('Created', formatDateTime(task.createdAt),
      task.origin === 'import'
        ? el('div', { class: 'small muted', text: 'Imported record — not created in this system.' })
        : null),
    fact('Last updated', formatDateTime(task.lastUpdatedAt)),
  );

  const sourceBox =
    task.origin === 'import'
      ? el(
          'div',
          { class: 'source-box' },
          el('div', { class: 'label', text: 'Imported record — values exactly as supplied' }),
          el(
            'dl',
            {},
            el('dt', { text: 'Source row' }),
            el('dd', { text: task.sourceRef ?? '—' }),
            el('dt', { text: 'Source owner' }),
            el('dd', { text: task.sourceOwnerLabel ?? '—' }),
            el('dt', { text: 'Source status' }),
            el('dd', { text: task.sourceStatus === null ? '(blank)' : task.sourceStatus }),
            el('dt', { text: 'Source date' }),
            el('dd', { text: task.sourceDate ?? '—' }),
          ),
        )
      : null;

  /** Scroll a facts row into view and flash it, so "which field?" is answered. */
  function revealField(label) {
    const dt = document.getElementById(factId(label));
    if (!dt) return;
    dt.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
    const row = [dt, dt.nextSibling].filter(Boolean);
    for (const node of row) node.classList?.add('gap-flash');
    setTimeout(() => {
      for (const node of row) node.classList?.remove('gap-flash');
    }, 1800);
  }

  const gapItem = (c) => {
    const fieldName = clarificationField(c.code);
    return el(
      'div',
      { class: 'clar-item' },
      el(
        'div',
        { class: 'head' },
        el('strong', { text: clarificationLabel(c.code) }),
        fieldName ? el('span', { class: 'gap-field', text: fieldName }) : null,
      ),
      el('div', { class: 'detail', text: c.detail }),
      el(
        'div',
        { class: 'row', style: 'margin-top:7px' },
        fieldName
          ? el('button', {
              class: 'subtle',
              type: 'button',
              text: fixers.has(fieldName) ? `Fix ${fieldName} ↓` : `Show me ${fieldName} ↓`,
              title: fixers.has(fieldName)
                ? `Jump to ${fieldName} in Details and open it for editing`
                : `Highlight the ${fieldName} row in Details`,
              onclick: () => {
                revealField(fieldName);
                fixers.get(fieldName)?.();
              },
            })
          : null,
        isManager
          ? el('button', {
              class: 'subtle',
              type: 'button',
              text: 'Mark as resolved',
              onclick: async (event) => {
                event.target.disabled = true;
                try {
                  await api.resolveClarification(c.id);
                  toast('Marked resolved');
                  taskDetailView(mount, params, taskId);
                } catch (error) {
                  toast(error.message, true);
                  event.target.disabled = false;
                }
              },
            })
          : null,
      ),
    );
  };

  const fieldGaps = openClarifications.filter((c) => clarificationField(c.code) !== null);

  // Titled "Gaps" to match the column in the task list the reader arrived from.
  const clarificationBox = openClarifications.length
    ? card(
        `Gaps (${openClarifications.length})`,
        el(
          'div',
          {},
          el('div', { class: 'muted small', style: 'margin-bottom:10px',
            text: 'The source data did not establish these — nothing has been guessed. ' +
              'Each one is also marked on the field it affects, in Details.' }),
          ...fieldGaps.map(gapItem),
          recordGaps.length
            ? el('div', { class: 'gap-group', text: 'About the record as a whole' })
            : null,
          ...recordGaps.map(gapItem),
        ),
      )
    : null;
  clarificationBox?.setAttribute('id', 'gaps-card');

  const callouts = el('div', {});
  if (task.blocker) {
    callouts.append(el('div', { class: 'callout block' }, el('div', { class: 'label', text: 'Blocked by' }), task.blocker));
  }
  if (task.nextAction) {
    callouts.append(el('div', { class: 'callout next' }, el('div', { class: 'label', text: 'Next action' }), task.nextAction));
  }

  // --- update form --------------------------------------------------------
  const errors = el('div');
  const statusOptions = [
    { value: task.status, label: `${STATUS_LABEL[task.status]} (current)` },
    ...data.availableTransitions.map((s) => ({ value: s, label: `→ ${STATUS_LABEL[s]}` })),
  ];
  const statusSel = select(statusOptions, task.status);
  const progressInput = el('input', { type: 'number', min: '0', max: '100', step: '5', value: task.progress });
  const blockerInput = el('textarea', { placeholder: 'What is stopping this task?' });
  blockerInput.value = task.blocker ?? '';
  const nextInput = el('input', { type: 'text', placeholder: 'The single next step', value: task.nextAction ?? '' });
  const evidenceInput = el('input', { type: 'url', placeholder: 'https://…', value: task.evidenceUrl ?? '' });
  const commentInput = el('textarea', { placeholder: 'Add a note to the activity log (optional)' });

  const updateButton = el('button', { class: 'primary', type: 'submit', text: 'Save update' });

  const updateForm = el(
    'form',
    {
      onsubmit: async (event) => {
        event.preventDefault();
        errors.replaceChildren();
        updateButton.disabled = true;
        const payload = {};
        if (statusSel.value !== task.status) payload.status = statusSel.value;
        if (Number(progressInput.value) !== task.progress) payload.progress = Number(progressInput.value);
        const blocker = blockerInput.value.trim();
        if (blocker !== (task.blocker ?? '')) payload.blocker = blocker === '' ? null : blocker;
        const next = nextInput.value.trim();
        if (next !== (task.nextAction ?? '')) payload.nextAction = next === '' ? null : next;
        const evidence = evidenceInput.value.trim();
        if (evidence !== (task.evidenceUrl ?? '')) payload.evidenceUrl = evidence === '' ? null : evidence;
        if (commentInput.value.trim()) payload.comment = commentInput.value.trim();

        if (Object.keys(payload).length === 0) {
          errors.replaceChildren(errorBox({ message: 'Nothing has changed yet.' }));
          updateButton.disabled = false;
          return;
        }
        try {
          await api.updateTask(task.id, { ...payload, expectedLastUpdatedAt: task.lastUpdatedAt });
          toast('Task updated');
          taskDetailView(mount, params, taskId);
        } catch (error) {
          errors.replaceChildren(errorBox(error));
          updateButton.disabled = false;
        }
      },
    },
    errors,
    el('div', { class: 'grid-2' },
      field('Status', statusSel),
      field('% Progress', progressInput)),
    field('Blocker', blockerInput, 'Required while the status is Blocked.'),
    field('Next action', nextInput),
    field('Output / evidence link', evidenceInput),
    field('Comment', commentInput),
    el('div', { class: 'row' }, updateButton),
  );

  // --- schedule ------------------------------------------------------------
  // A Task Assigner edits the window and the day outcomes together, because the two
  // are one decision: stretching a task to three days creates two more days
  // that have to say what they deliver.
  const pendingRequest = data.deadlineRequests.find((r) => r.status === 'pending');
  const noDeadlineYet = task.dueDate === null;

  const storedDays = daysInRange(task.startDate, task.dueDate).length;
  const overLimit = storedDays > maxEffortDays;
  const budget = task.effortDays ?? maxEffortDays;

  // The owner says when they start and, if they need fewer, how many of their
  // budgeted days they will take. The deadline is worked out from that in
  // working days — nobody types it, so nobody can quietly take longer.
  const scheduleStart = el('input', {
    type: 'date',
    value: task.startDate ?? nextWorkingIso(todayIso()),
  });
  const scheduleDaysInput = el('input', {
    type: 'number',
    min: '1',
    max: String(budget),
    value: String(task.effortDays ?? 1),
  });
  const derivedDue = el('div', { class: 'derived-due' });
  const scheduleNote = el('div', { class: 'hint' });

  const takenDays = () => {
    const asked = Number(scheduleDaysInput.value) || 1;
    return Math.max(1, Math.min(asked, budget));
  };
  const coveredDays = () => workingDaysFrom(scheduleStart.value, takenDays());

  function renderScheduleDays() {
    // A weekend start has no working day to begin on, so move it forward
    // rather than letting the server refuse something the form allowed.
    if (scheduleStart.value) scheduleStart.value = nextWorkingIso(scheduleStart.value);

    const days = coveredDays();
    const due = days[days.length - 1];
    derivedDue.replaceChildren(
      el('span', { class: 'derived-due-label', text: 'Deadline' }),
      el('span', { class: 'derived-due-date', text: due ? formatDate(due) : '—' }),
      el('span', {
        class: 'small muted',
        text: `${days.length} working day${days.length === 1 ? '' : 's'}, weekends excluded`,
      }),
    );

    scheduleNote.textContent =
      days.length <= 1
        ? 'One working day. Report what it produced as you go.'
        : `${days.length} working days. Report what each one produced as you go.`;
  }
  scheduleStart.addEventListener('change', renderScheduleDays);
  scheduleDaysInput.addEventListener('input', renderScheduleDays);
  renderScheduleDays();

  const scheduleErrors = el('div');
  const scheduleForm = el(
    'form',
    {
      onsubmit: async (event) => {
        event.preventDefault();
        scheduleErrors.replaceChildren();
        try {
          await api.proposeSchedule(task.id, {
            startDate: scheduleStart.value,
            effortDays: takenDays(),
          });
          toast('Schedule set');
          taskDetailView(mount, params, taskId);
        } catch (error) {
          scheduleErrors.replaceChildren(errorBox(error));
        }
      },
    },
    scheduleErrors,
    // An imported task can already run longer than the limit. Saying so beats
    // quietly shortening the dates under the reader.
    overLimit
      ? el('div', { class: 'hint', style: 'margin-bottom:10px' },
          `This task runs ${storedDays} days, from before it was tracked here. Saving will ` +
            `shorten it to at most ${maxEffortDays} days; split off the rest as its own task.`)
      : null,
    el('div', { class: 'grid-2' },
      field('Start date', scheduleStart, 'A working day — the deadline is counted in them.'),
      field('Working days', scheduleDaysInput, `Budgeted ${budget}. Ask for more if you need it.`)),
    derivedDue,
    scheduleNote,
    el('div', { class: 'row' },
      el('button', { class: 'primary', type: 'submit', text: noDeadlineYet ? 'Set schedule' : 'Update schedule' })),
  );

  // The owner commits to when they start; a Task Assigner can do it for them
  // when somebody is away.
  const canSetSchedule = isOwner || isManager;

  // --- effort change request ----------------------------------------------
  // The deadline is derived, so what gets asked for is DAYS. Approving one
  // moves the budget, and the deadline follows.
  const budgetInput = el('input', {
    type: 'number',
    min: '1',
    max: String(maxEffortDays),
    value: String(Math.min(maxEffortDays, (task.effortDays ?? 1) + 1)),
  });
  const reasonInput = el('input', { type: 'text', placeholder: 'Why does it need longer?' });
  const requestPreview = el('div', { class: 'hint' });

  const renderRequestPreview = () => {
    const asked = Math.max(1, Math.min(Number(budgetInput.value) || 1, maxEffortDays));
    const days = task.startDate ? workingDaysFrom(task.startDate, asked) : [];
    const due = days[days.length - 1];
    requestPreview.textContent = due
      ? `Approved, the deadline would move to ${formatDate(due)} — ${asked} working days from ${formatDate(task.startDate)}.`
      : `A task runs for at most ${maxEffortDays} working days.`;
  };
  budgetInput.addEventListener('input', renderRequestPreview);
  renderRequestPreview();

  const describeRequest = (request) =>
    `Requested by ${request.requestedByName}: ` +
    `${request.currentEffortDays} → ${request.requestedEffortDays} working days`;

  const deadlineBody = isManager || isReviewer
    ? el(
        'div',
        {},
        pendingRequest
          ? el(
              'div',
              { class: 'pending-request' },
              el('div', { class: 'small muted', text: describeRequest(pendingRequest) }),
              el('div', { class: 'small', style: 'margin:6px 0', text: pendingRequest.reason }),
              el('div', { class: 'row' },
                el('button', { class: 'primary', text: 'Approve', onclick: async () => {
                  try { await api.decideDeadline(pendingRequest.id, true, null); toast('Budget updated'); taskDetailView(mount, params, taskId); }
                  catch (error) { toast(error.message, true); }
                } }),
                el('button', { class: 'danger', text: 'Reject', onclick: async () => {
                  try { await api.decideDeadline(pendingRequest.id, false, null); toast('Request rejected'); taskDetailView(mount, params, taskId); }
                  catch (error) { toast(error.message, true); }
                } })),
              el('div', { class: 'hint', text: 'Approving raises the budget and moves the deadline with it. Any day it adds will need an outcome.' }),
            )
          : el('div', { class: 'muted small', text: 'Nothing is waiting on a decision.' }),
      )
    : noDeadlineYet
    ? el('div', { class: 'muted small',
        text: 'This task has no schedule yet. Set a start date before asking for more days.' })
    : pendingRequest
    ? el(
        'div',
        {},
        el('div', { class: 'small muted', text: describeRequest(pendingRequest) }),
        el('div', { class: 'small', style: 'margin:6px 0', text: pendingRequest.reason }),
        el('div', { class: 'small muted', text: 'Awaiting a decision.' }),
      )
    : el(
        'form',
        {
          onsubmit: async (event) => {
            event.preventDefault();
            try {
              await api.requestDeadline(task.id, {
                requestedEffortDays: Number(budgetInput.value),
                reason: reasonInput.value.trim(),
              });
              toast('Asked for a change to the budget');
              taskDetailView(mount, params, taskId);
            } catch (error) {
              toast(error.message, true);
            }
          },
        },
        field('Working days needed', budgetInput,
          `Budgeted ${task.effortDays ?? '—'}. A task runs for at most ${maxEffortDays}.`),
        requestPreview,
        field('Reason', reasonInput),
        el('button', { type: 'submit', text: 'Request more days' }),
      );

  // --- comments -----------------------------------------------------------
  const newComment = el('textarea', { placeholder: 'Write a comment…' });
  const commentsBody = el(
    'div',
    {},
    data.comments.length
      ? data.comments.map((c) =>
          el('div', { class: 'comment' },
            el('div', { class: 'head' },
              el('span', { class: 'author', text: c.authorName }),
              el('span', { class: 'when', text: formatDateTime(c.createdAt) })),
            el('div', { class: 'body', text: c.body })))
      : el('div', { class: 'muted small', text: 'No comments yet.' }),
    el(
      'form',
      {
        style: 'margin-top:12px',
        onsubmit: async (event) => {
          event.preventDefault();
          if (!newComment.value.trim()) return;
          try {
            await api.addComment(task.id, newComment.value.trim());
            toast('Comment added');
            taskDetailView(mount, params, taskId);
          } catch (error) {
            toast(error.message, true);
          }
        },
      },
      newComment,
      el('div', { class: 'row', style: 'margin-top:8px' }, el('button', { type: 'submit', text: 'Add comment' })),
    ),
  );

  const history = card(
    'Activity history',
    el('ul', { class: 'timeline' }, data.history.map(historyLine)),
  );

  // --- the daily outcome log ----------------------------------------------
  const dayLogOutcome = el('input', { type: 'text', placeholder: 'What did today produce?' });
  const dayLogProgress = el('input', { type: 'number', min: '0', max: '100', placeholder: '%' });
  const dayLogErrors = el('div');
  const canLogToday = isDoer && (task.status === 'in_progress' || task.status === 'blocked');

  const dayLogBody = el(
    'div',
    {},
    dayLogs.length === 0
      ? el('div', { class: 'small muted', text: 'Nothing reported yet.' })
      : el('div', { class: 'day-log-list' },
          ...dayLogs.map((log) =>
            el('div', { class: 'day-log-row' },
              el('div', { class: 'small muted' },
                `${formatDate(log.logDate)} · ${log.authorName}` +
                  (log.progress === null ? '' : ` · ${log.progress}%`)),
              el('div', { class: 'small', text: log.outcome }),
              log.blocker ? el('div', { class: 'small flag BLOCKED', text: log.blocker }) : null))),
    dayLogErrors,
    canLogToday
      ? el('form', { style: 'margin-top:10px', onsubmit: async (event) => {
          event.preventDefault();
          try {
            await api.recordDayOutcome(task.id, {
              outcome: dayLogOutcome.value.trim(),
              ...(dayLogProgress.value === '' ? {} : { progress: Number(dayLogProgress.value) }),
            });
            toast('Daily outcome recorded');
            taskDetailView(mount, params, taskId);
          } catch (error) { dayLogErrors.replaceChildren(errorBox(error)); }
        } },
        el('div', { class: 'grid-2' },
          field('Today', dayLogOutcome),
          field('Progress', dayLogProgress, 'Optional — becomes the task progress.')),
        el('div', { class: 'row' },
          el('button', { class: 'primary', type: 'submit', text: 'Record outcome' })))
      : el('div', { class: 'hint' },
          isDoer
            ? 'A daily outcome is recorded while the task is in progress or blocked.'
            : 'Only the owner and supporting members report on a day\u2019s work.'),
  );

  // The delete control is shown only to the named people the server allows
  // (Nikunj and Rani). The server enforces this again on the request itself;
  // this flag only decides whether the icon is drawn.
  const deleteAction = me?.canDeleteTask
    ? el('button', {
        class: 'btn task-delete',
        type: 'button',
        title: `Delete ${task.ref}`,
        'aria-label': `Delete task ${task.ref}`,
        text: '🗑 Delete',
        onclick: async () => {
          const ok = window.confirm(
            `Delete ${task.ref} “${task.title}”?\n\n` +
              'This permanently removes the task and all its comments, daily outcomes, ' +
              'history and dependencies. This cannot be undone.',
          );
          if (!ok) return;
          try {
            await api.deleteTask(task.id);
            toast(`Deleted ${task.ref}`);
            location.hash = '#/tasks';
          } catch (err) {
            toast(err.message || 'Could not delete the task', true);
          }
        },
      })
    : null;

  mount.replaceChildren(
    pageHead(
      task.title,
      // A missing milestone is a legitimate state here, so it must not read "null".
      `${task.ref} · ${[task.projectName, task.workstreamName, task.milestoneName]
        .filter(Boolean)
        .join(' › ')}`,
      [el('a', { class: 'btn', href: '#/tasks', text: '← All tasks' }), deleteAction],
    ),
    el(
      'div',
      { class: 'row', style: 'margin-bottom:14px' },
      task.exceptions.map(flagTag),
      // The count the task list showed, repeated here with a way into the list.
      openClarifications.length
        ? el('button', {
            class: 'flag NEEDS_INFO gap-jump',
            type: 'button',
            title: 'Jump to the unanswered questions on this task',
            text: `${openClarifications.length} GAP${openClarifications.length === 1 ? '' : 'S'}`,
            onclick: () => {
              const first = fieldGaps[0] ?? recordGaps[0];
              const target = first && clarificationField(first.code);
              if (target) revealField(target);
              else document.getElementById('gaps-card')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
            },
          })
        : null,
    ),
    el(
      'div',
      { class: 'detail-grid' },
      el(
        'div',
        {},
        card('Details', el('div', {}, callouts, facts, sourceBox)),
        canDrive ? card('Update this task', updateForm) : null,
        card('Daily outcomes', dayLogBody),
        card('Comments', commentsBody),
        history,
      ),
      el(
        'div',
        {},
        clarificationBox,
        // Setting the schedule is the owner's; asking for more days is a
        // separate conversation, so they are separate cards.
        canSetSchedule ? card(noDeadlineYet ? 'Set the schedule' : 'Schedule', scheduleForm) : null,
        card('Effort budget', deadlineBody),
      ),
    ),
  );
}
