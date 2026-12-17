import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarSession, sync } from './calendar-sync.mjs';

const months = [{ month: '2026-12', events: [{ title: 'Trabajo', assignmentId: '23', day: '2026-12-19' }] }];

test('the list appears before delivery details, and concurrent requests share one read', async () => {
  const details = Promise.withResolvers();
  let requests = 0;
  const session = calendarSession({
    async snapshot(assignments, taskDetails, report) {
      requests++;
      report(months);
      return details.promise;
    }
  });
  const first = await sync(session, true, true);
  assert.equal(first.refresh.status, 'preview');
  assert.equal(first.months[0].events[0].title, 'Trabajo');
  assert.equal(session.lastCheck, 0);
  assert.deepEqual(session.cache.months, []);
  const second = sync(session, true);
  assert.equal(await sync(session, true, true), first);
  const background = sync(session, false);
  details.resolve({ months, assignments: { 23: 'submitted' }, taskDetails: {} });
  const complete = await second;
  assert.equal(complete.refresh.status, 'ok');
  assert.equal((await background).assignments[23], 'submitted');
  assert.deepEqual(await sync(session, true, true), complete);
  assert.equal(requests, 1);
});

test('a failed read leaves the previous complete calendar intact and can be retried', async () => {
  const gate = Promise.withResolvers();
  const session = calendarSession({
    async snapshot(assignments, taskDetails, report) {
      report(months);
      return gate.promise;
    }
  });
  const saved = session.cache;
  await sync(session, true, true);
  const final = sync(session, true);
  gate.reject(new Error('offline'));
  await assert.rejects(final, /offline/);
  assert.equal(session.cache, saved);
  assert.equal(session.lastCheck, 0);
  session.moodle.snapshot = async () => ({ months: [], assignments: {}, taskDetails: {} });
  assert.equal((await sync(session, true, true)).refresh.status, 'ok');
});
