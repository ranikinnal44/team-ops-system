/**
 * Deleting a task.
 *
 * Deletion is NOT a role capability — it is a named allowlist (Nikunj and Rani
 * by default). These tests pin both halves: the pure allowlist check, and the
 * service guard that refuses anyone off the list while letting an allowlisted
 * person remove a task and everything that hangs off it.
 */
import { test, describe, before } from 'node:test';
import assert from 'node:assert/strict';
import type { Database } from '../src/db/connection.ts';
import { autoDockDb } from './helpers.ts';
import * as tasks from '../src/services/task.service.ts';
import * as taskRepo from '../src/repositories/task.repo.ts';
import * as userRepo from '../src/repositories/user.repo.ts';
import { isTaskDeleter } from '../src/domain/permissions.ts';
import { config } from '../src/config/index.ts';

type Actor = { id: string; name: string; role: ReturnType<typeof userRepo.listUsers>[number]['role'] };

// Runtime override hook: the config object is a plain singleton, so a test may
// swap the allowlist and restore it. Typed narrowly to keep the cast honest.
const withAllowlist = <T>(emails: readonly string[], fn: () => T): T => {
  const saved = config.taskDeleterEmails;
  (config as { taskDeleterEmails: readonly string[] }).taskDeleterEmails = emails;
  try {
    return fn();
  } finally {
    (config as { taskDeleterEmails: readonly string[] }).taskDeleterEmails = saved;
  }
};

describe('isTaskDeleter (pure allowlist)', () => {
  const allow = ['nikunj@vegam.co', 'rani@vegam.co'];
  test('allows an address on the list, ignoring case', () => {
    assert.equal(isTaskDeleter('rani@vegam.co', allow), true);
    assert.equal(isTaskDeleter('RANI@VEGAM.CO', allow), true);
  });
  test('denies an address that is not on the list', () => {
    assert.equal(isTaskDeleter('firaz@vegam.co', allow), false);
  });
  test('denies a missing or empty address, or an empty list', () => {
    assert.equal(isTaskDeleter(null, allow), false);
    assert.equal(isTaskDeleter(undefined, allow), false);
    assert.equal(isTaskDeleter('', allow), false);
    assert.equal(isTaskDeleter('rani@vegam.co', []), false);
  });
});

describe('deleteTask authorization and cascade', () => {
  let db: Database;
  let user: ReturnType<typeof userRepo.listUsers>[number];
  const actor = (): Actor => ({ id: user.id, name: user.name, role: user.role });

  const firstTask = (): ReturnType<typeof taskRepo.listTasks>[number] => {
    const t = taskRepo.listTasks(db)[0];
    if (!t) throw new Error('expected at least one seeded task');
    return t;
  };

  before(() => {
    db = autoDockDb();
    const u = userRepo.listUsers(db, { activeOnly: true })[0];
    if (!u) throw new Error('expected at least one seeded user');
    user = u;
  });

  test('a caller who is not on the allowlist is refused, and the task survives', () => {
    const target = firstTask();
    // Default allowlist is Nikunj/Rani at vegam.co; the seeded user is not on it.
    assert.throws(() => tasks.deleteTask(db, actor(), target.id), /not permitted to delete/i);
    assert.ok(taskRepo.findTaskById(db, target.id), 'the task must still exist after a refusal');
  });

  test('an allowlisted caller deletes the task and its children cascade away', () => {
    const target = firstTask();
    withAllowlist([user.email], () => {
      const res = tasks.deleteTask(db, actor(), target.id);
      assert.equal(res.ok, true);
      assert.equal(res.ref, target.ref);
    });
    assert.equal(taskRepo.findTaskById(db, target.id), null, 'the task is gone');
    // A row in a cascading child table no longer references it.
    const orphanComments = db
      .prepare('SELECT COUNT(*) AS n FROM comments WHERE task_id = ?')
      .get(target.id) as { n: number };
    assert.equal(orphanComments.n, 0, 'comments cascaded with the task');
  });

  test('deleting a task that does not exist is a not-found, not a silent success', () => {
    withAllowlist([user.email], () => {
      assert.throws(() => tasks.deleteTask(db, actor(), 'no-such-task-id'), /not found|task/i);
    });
  });
});
