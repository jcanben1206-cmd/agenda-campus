import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { validPlan, syncPlan } from './planner.mjs';

const lesson = { kind: 'lesson', id: 'm', title: 'Matemáticas', course: '', room: 'B2',
  day: '2026-03-20', until: '2026-04-06', start: '08:00', end: '09:00', weekday: 1 };
const task = { kind: 'task', id: 'a', title: 'Exposición', course: 'Historia', day: '2026-03-25',
  priority: 'Alta', done: false, steps: [{ text: 'Ensayar', done: false }] };
const grade = { kind: 'grade', id: 'x', title: 'Prueba', course: 'Historia', score: 0, weight: 30 };

test('validates dates, times, distinct ids, grades and checklist entries', () => {
  assert.ok(validPlan([lesson, task, grade]));
  assert.ok(validPlan([]));
  for (const bad of [[task,task], [{ ...task, day: '2026-02-29' }], [{ ...lesson, end: '07:59' }],
    [{ ...lesson, start: '24:00' }], [{ ...grade, weight: 0 }], [{ ...grade, score: 11 }],
    [{ ...task, steps: [{ text: 'x', done: 'true' }] }], [{ ...task, token: 'unexpected' }]]) {
    assert.equal(validPlan(bad), false);
  }
});

test('rejects a stale write and returns the same account’s current revision', async () => {
  const calls = [];
  const pool = { async query(sql, params) {
    calls.push({ sql, params });
    if (sql.startsWith('SELECT')) return { rows: [{ revision: 3, items: [task] }] };
    return { rowCount: 0 };
  } };
  const result = await syncPlan(pool, 'student', { revision: 2, items: [] });
  assert.equal(result.conflict, true);
  assert.equal(result.revision, 3);
  assert.match(calls[1].sql, /WHERE account_id=\$1 AND revision=\$3/);
  assert.deepEqual(calls[1].params, ['student', '[]', 2]);
  assert.deepEqual(calls[2].params, ['student']);
});

const html = readFileSync(new URL('../Web/dist/index.html', import.meta.url), 'utf8');
const source = readFileSync(new URL('../Web/dist/planner.js', import.meta.url), 'utf8');
const ui = vm.createContext({ TextEncoder });
vm.runInContext(html.match(/function dateKey\(date\) \{[^}]+\}/)[0] + '\n' + source, ui);

test('weekly classes keep local time across daylight saving and respect both bounds', () => {
  const result = ui.planEvents([lesson, task, grade], '2026-03-01', '2026-04-30');
  assert.deepEqual(Array.from(result, row => ui.dateKey(row.date)), ['2026-03-23','2026-03-30','2026-04-06','2026-03-25']);
  assert.ok(result.slice(0,3).every(row => row.date.getHours() === 8));
  assert.equal(ui.planEvents([lesson], '2026-04-07', '2026-05-01').length, 0);
});

test('weighted average counts zeros and JSON key order does not cause a conflict', () => {
  assert.equal(ui.gradeAverage([grade, { score: 10, weight: 70 }]), 7);
  assert.ok(ui.samePlan([task], [Object.fromEntries(Object.entries(task).reverse())]));
  assert.ok(!ui.samePlan([task], [{...task, done:true}]));
});

test('calendar export preserves accents, escapes fields, and excludes marks', () => {
  const file = ui.calendarFile([lesson, { ...task, title: 'Árbol, ' + 'é'.repeat(100) }, grade],
    [{ id: 'b', title: 'Final', kind: 'exam', date: new Date('2026-03-24T11:00:00Z') }]);
  assert.ok(file.includes('DTSTART:20260323T080000'));
  assert.ok(file.includes('RRULE:FREQ=WEEKLY;UNTIL=20260406T235959'));
  assert.ok(file.includes('DTSTART:20260324T110000Z'));
  assert.ok(file.includes('Árbol\\,'));
  assert.ok(!file.includes(grade.title));
  assert.ok(file.split('\r\n').every(line => Buffer.byteLength(line) <= 75));
});

test('offline shell intercepts only public assets and falls back when disconnected', async () => {
  const handlers = {};
  const scope = 'https://example.org/agenda-campus/';
  const cache = { match: async () => 'cached' };
  const worker = readFileSync(new URL('../Web/dist/moodle-push.js', import.meta.url), 'utf8');
  vm.runInNewContext(worker, {
    URL, self: { registration: { scope }, addEventListener(name, callback) { handlers[name] = callback; } },
    caches: { open: async () => cache }, fetch: async () => { throw new Error('offline'); }
  });
  function read(method, url) {
    let response;
    handlers.fetch({ request: { method, url }, respondWith(result) { response = result; } });
    return response;
  }
  assert.equal(await read('GET', scope + 'planner.js'), 'cached');
  assert.equal(await read('GET', scope), 'cached');
  assert.equal(read('POST', scope), undefined);
  assert.equal(read('GET', scope + 'api/planner'), undefined);
  assert.equal(read('GET', 'https://example.org/other/'), undefined);
});

test('timed tasks preserve deadlines, duration and validated external references', () => {
  const timed = { ...task, time: '09:35', minutes: 45, note: 'Ensayo', source: 'moodle:123' };
  assert.ok(validPlan([timed]));
  assert.ok(validPlan([{ ...timed, source: 'exam:e_2:3' }]));
  for (const patch of [{ time:'25:00' }, { minutes:0 }, { minutes:1.5 }, { note:'x'.repeat(1601) },
    { source:'exam:x:4' }, { source:'moodle:abc' }]) assert.equal(validPlan([{ ...timed, ...patch }]), false);
  const [event] = ui.planEvents([timed], timed.day, timed.day);
  assert.equal(event.date.getHours(), 9);
  assert.equal(event.date.getMinutes(), 35);
  assert.equal(event.allDay, false);
  assert.match(ui.calendarFile([timed], []), /DTSTART:20260325T093500/);
});

test('review suggestions use local dates across DST, keep identifiers and exclude past days', () => {
  const exam = { id: 'm', date: new Date('2026-04-04T09:00') };
  const full = ui.reviewSchedule(exam, new Date('2026-03-19T15:00'));
  assert.deepEqual(Array.from(full, step => step.day), ['2026-03-21','2026-03-28','2026-04-01','2026-04-03']);
  const short = ui.reviewSchedule(exam, new Date('2026-04-01T22:00'));
  assert.equal(short.length, 2);
  assert.equal(short[0].source, full[2].source);
  assert.equal(ui.reviewSchedule(exam, new Date('2026-04-04T08:00'))[0].day, '2026-04-04');
  assert.equal(ui.reviewSchedule(exam, new Date('2026-04-04T10:00')).length, 0);
});

test('goal rounds up and distinguishes impossible and already secured grades', () => {
  assert.equal(ui.requiredGrade([grade], 5, 30), 10);
  assert.ok(ui.requiredGrade([grade], 5, 10) > 10);
  assert.equal(ui.requiredGrade([{ score: 4, weight: 1 }], 5, 3), 5.34);
  assert.ok(ui.requiredGrade([{ score: 9, weight: 2 }], 5, 1) < 0);
});

test('task filters distinguish brief, overdue, completed and upcoming work', () => {
  const now = new Date('2026-03-25T10:00');
  const matches = (filter, patch = {}) => ui.taskMatches({ ...task, ...patch }, filter, now);
  assert.ok(matches('high'));
  assert.ok(matches('today'));
  assert.ok(matches('late', { time:'09:30' }));
  assert.ok(!matches('soon', { time:'09:30' }));
  assert.ok(matches('soon', { day:'2026-03-31' }));
  assert.ok(!matches('soon', { day:'2026-04-01' }));
  assert.ok(!matches('short'));
  assert.ok(matches('short', { minutes:25 }));
  assert.ok(!matches('short', { minutes:20, done:true }));
});
