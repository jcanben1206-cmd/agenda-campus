import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openLocalStore } from './local-store.mjs';

test('local storage survives restart, isolates accounts and rejects stale changes', t => {
  const directory = mkdtempSync(join(tmpdir(), 'agenda-test-'));
  let store = openLocalStore(directory);
  t.after(() => {
    store.close();
    rmSync(directory, { recursive: true });
  });
  const exam = { id: 'm', title: 'Álgebra', course: 'Matemáticas', date: '2027-01-08T09:00:00.000Z' };
  const items = [{ title: 'Estudiar' }];
  assert.equal(store.plan('a', { revision: 0, items }).revision, 1);
  store.exams('a', [exam]);
  store.close();
  store = openLocalStore(directory);
  assert.deepEqual(store.plan('a', { revision: 0, items: [] }), { revision: 1, items, conflict: true });
  assert.equal(store.plan('a', { revision: 1, items: [] }).revision, 2);
  assert.equal(store.plan('b', {}).revision, 0);
  assert.equal(store.exams('a', [exam]).length, 1);
  assert.deepEqual(store.exams('b', []), []);
  assert.throws(() => store.exams('a', [{ id: 'm', removed: true }, { id: 'bad' }]));
  assert.equal(store.exams('a', [])[0].title, exam.title);
  store.exams('a', [{ id: 'm', removed: true }]);
  assert.deepEqual(store.exams('a', [exam]), []);
});
