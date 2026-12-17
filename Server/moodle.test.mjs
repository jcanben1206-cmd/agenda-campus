import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { MoodleSession } from './moodle.mjs';

const base = 'https://educacionadistancia.juntadeandalucia.es/centros/sevilla';
const login = base + '/login/index.php?authCAS=CAS';
const cas = 'https://edea.juntadeandalucia.es/cas/login?service=' + encodeURIComponent(login);
const calendar = base + '/calendar/view.php?view=month';

function confirmationFlow(authenticated, incompatible = false, sampleDeadline = false) {
  const sessionKey = randomUUID();
  const cookie = 'MoodleSession=' + randomUUID();
  let calendarReads = 0;
  const session = new MoodleSession('estudiante', randomUUID(), async (url, options) => {
    if (url.href === login) return Response.redirect(cas);
    if (url.href === cas && options.method === 'GET') {
      return new Response('<form method="post"><input name="username"><input type="password" name="password"></form>');
    }
    if (url.href === cas && options.method === 'POST') return Response.redirect(base + '/login/index.php');
    if (url.href === base + '/login/index.php') {
      return new Response('Registro confirmado', { headers: { 'Set-Cookie': cookie + '; Path=/centros/sevilla; Secure' } });
    }
    if (url.href === calendar) {
      calendarReads++;
      assert.equal(options.headers.Cookie, cookie);
      return new Response(authenticated
        ? '<a href="' + base + '/login/logout.php?sesskey=' + sessionKey + '">Salir</a>'
        : 'Identifícate');
    }
    if (incompatible && url.href.startsWith(calendar + '&time=')) {
      assert.equal(options.headers.Cookie, cookie);
      calendarReads++;
      const date = new Date(Number(url.searchParams.get('time')) * 1000);
      const year = date.getFullYear();
      const month = date.getMonth() + 1;
      const cells = Array.from({ length: new Date(year, month, 0).getDate() },
        (_, index) => '<td data-region="day" data-day="' + (index + 1) + '"></td>');
      return new Response(`<a href="/login/logout.php">Salir</a><main id="region-main">
        <div class="calendarwrapper" data-year="${year}" data-month="${month}">
        <table id="month-detailed-test"><tr>${cells.join('')}</tr></table></div></main>`);
    }
    if (sampleDeadline && url.href === base + '/mod/assign/view.php?id=412') {
      return new Response('<div class="submissionstatustable"><div class="submissionstatusnew"></div></div>');
    }
    assert.equal(url.pathname, '/centros/sevilla/lib/ajax/service.php');
    assert.equal(url.searchParams.get('sesskey'), sessionKey);
    assert.equal(options.headers.Cookie, cookie);
    if (incompatible) return Response.json([]);
    return Response.json(JSON.parse(options.body).map(({ methodname, args: { year, month } }) => {
      assert.equal(methodname, 'core_calendar_get_calendar_monthly_view');
      const days = Array.from({ length: new Date(year, month, 0).getDate() }, (_, i) => ({ mday: i + 1, events: [] }));
      if (sampleDeadline) {
        const assignment = { name: 'Problemas', url: base + '/mod/assign/view.php?id=412', course: { fullname: 'Física' } };
        days[1].events.push({ ...assignment, id: 1, eventtype: 'open' });
        days[3].events.push({ ...assignment, id: 2, eventtype: 'due', timestart: Date.UTC(year, month - 1, 4, 17, 30) / 1000 });
      }
      return { error: false, data: { date: { year, mon: month }, weeks: [{ days }] } };
    }));
  }, true);
  return { session, calendarReads: () => calendarReads };
}

test('reads both API months after CAS finishes on the Moodle login page', async () => {
  const flow = confirmationFlow(true);
  await flow.session.authenticate();
  flow.session.forgetCredentials();
  const result = await flow.session.snapshot();
  assert.equal(flow.calendarReads(), 1);
  assert.equal(new Set(result.months.map(entry => entry.month)).size, 2);
});

test('rejects the confirmation when the calendar still requires login', async () => {
  const flow = confirmationFlow(false);
  await assert.rejects(flow.session.authenticate(), /verificar la sesión/);
  assert.equal(flow.calendarReads(), 1);
});

test('uses the existing Moodle session for both monthly pages after an incompatible API response', async () => {
  const flow = confirmationFlow(true, true);
  await flow.session.authenticate();
  flow.session.forgetCredentials();
  const result = await flow.session.snapshot();
  assert.equal(flow.calendarReads(), 3);
  assert.equal(result.months.length, 2);
});

test('keeps deadlines distinct from opening events and exposes course and time in the preview', async () => {
  const { session } = confirmationFlow(true, false, true);
  await session.authenticate();
  session.forgetCredentials();
  let first;
  const result = await session.snapshot({}, {}, months => { first = months[0].events; });
  assert.equal(first[0].assignmentId, null);
  assert.equal(first[1].assignmentId, '412');
  assert.equal(first[1].course, 'Física');
  assert.equal(new Date(first[1].startsAt).toISOString().slice(11, 16), '17:30');
  assert.equal(result.assignments['412'], 'pending');
});
