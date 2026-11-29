import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { MoodleSession } from './moodle.mjs';

const base = 'https://educacionadistancia.juntadeandalucia.es/centros/sevilla';
const login = base + '/login/index.php?authCAS=CAS';
const cas = 'https://edea.juntadeandalucia.es/cas/login?service=' + encodeURIComponent(login);
const calendar = base + '/calendar/view.php?view=month';

function confirmationFlow(authenticated) {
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
    assert.equal(url.pathname, '/centros/sevilla/lib/ajax/service.php');
    assert.equal(url.searchParams.get('sesskey'), sessionKey);
    assert.equal(options.headers.Cookie, cookie);
    return Response.json(JSON.parse(options.body).map(({ methodname, args: { year, month } }) => {
      assert.equal(methodname, 'core_calendar_get_calendar_monthly_view');
      const days = Array.from({ length: new Date(year, month, 0).getDate() }, (_, i) => ({ mday: i + 1, events: [] }));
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
