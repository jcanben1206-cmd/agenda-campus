import test from 'node:test';
import assert from 'node:assert/strict';
import { Server } from 'node:http';
import { Readable } from 'node:stream';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MoodleSession } from './moodle.mjs';

test('local HTTP handler serves the app, previews Moodle and keeps plans private', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'agenda-api-'));
  const env = process.env;
  process.env = { ...env, XDG_DATA_HOME: temp, EXAMS_DATABASE_URL: '' };
  process.argv.push('--local');
  t.after(() => {
    process.env = env;
    process.argv.pop();
    rmSync(temp, { recursive: true, force: true });
  });
  let handle;
  t.mock.method(Server.prototype, 'listen', function () {
    [handle] = this.listeners('request');
    return this;
  });
  t.mock.method(MoodleSession.prototype, 'authenticate', async () => {});
  const finish = Promise.withResolvers();
  let reads = 0;
  t.mock.method(MoodleSession.prototype, 'snapshot', async (_, details, preview) => {
    reads++;
    const months = [{ month: '2027-01', events: [{ assignmentId: '4', title: 'Trabajo' }] }];
    preview(months);
    await finish.promise;
    return { months, assignments: { '4': 'pending' }, taskDetails: details };
  });
  await import('./server.mjs');
  async function request(url, body, token, accept) {
    const req = Readable.from(body ? [JSON.stringify(body)] : []);
    Object.assign(req, { url, method: body ? 'POST' : 'GET', socket: { remoteAddress: '127.0.0.1' },
      headers: { host: '127.0.0.1:8772', origin: 'http://127.0.0.1:8772', accept,
        'content-type': 'application/json', authorization: 'Bearer ' + token } });
    const res = { setHeader() {}, writeHead(status) { this.status = status; },
      end(data) { this.body = Buffer.isBuffer(data) ? data.toString() : JSON.parse(data); } };
    await handle(req, res);
    return res;
  }
  assert.match((await request('/')).body, /id="plan-dialog"/);
  assert.match((await request('/planner.js')).body, /function createPlanner/);
  const login = async username => (await request('/api/login', { username, password:'fixture' })).body;
  const a = await login('alice');
  const b = await login('bob');
  assert.equal(a.localOnly, true);
  assert.ok(a.token && b.token && a.token !== b.token);
  const preview = await request('/api/auto-sync', {}, a.token, 'application/vnd.agenda.preview+json');
  assert.equal(preview.status, 202);
  finish.resolve();
  assert.equal((await request('/api/auto-sync', {}, a.token)).body.refresh.status, 'ok');
  assert.equal((await request('/api/auto-sync', {}, a.token)).body.assignments['4'], 'pending');
  assert.equal(reads, 1);
  const items = [{ id:'x', kind:'grade', score:7, weight:1, title:'Final', course:'Historia' }];
  const plan = (token, input) => request('/api/planner', { revision:0, ...input }, token);
  assert.equal((await plan(a.token, { items })).body.revision, 1);
  assert.equal((await plan(a.token, { items:[] })).status, 409);
  assert.deepEqual((await plan(b.token)).body.items, []);
  const changes = [{ id:'m', title:'Final', course:'Historia', date:'2027-01-08T09:00:00.000Z' }];
  assert.equal((await request('/api/exams', { changes }, a.token)).body.exams.length, 1);
  assert.deepEqual((await request('/api/exams', { changes:[] }, b.token)).body.exams, []);
  assert.equal((await request('/api/logout', {}, a.token)).status, 200);
  assert.equal((await plan(a.token)).status, 401);
  assert.deepEqual((await plan((await login('alice')).token)).body.items, items);
});
