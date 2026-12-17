import { calendarSession, payload, sync } from './calendar-sync.mjs';
import { validPlan, syncPlan } from './planner.mjs';
import { pool } from './database.mjs';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { loginFailure, MoodleLoginRequired, MoodleSession } from './moodle.mjs';
import { isScheduledRequest, moodleBackground } from './background.mjs';
import { syncExams, validExamChanges } from './exams.mjs';
import { CalendarError, moodleAccountKey, prepareSharedCalendars, sharedCalendars } from './shared-calendars.mjs';

const local = process.argv.includes('--local');
let localStore;
if (local && !pool) {
  try {
    const { openLocalStore } = await import('./local-store.mjs');
    localStore = openLocalStore();
  } catch {
    console.warn('No se pudo abrir SQLite. El navegador conservará los cambios pendientes.');
  }
}
if (!local) prepareSharedCalendars().then(
  () => console.info('Agendas compartidas: almacenamiento preparado.'),
  () => console.warn('Agendas compartidas: almacenamiento pendiente. Se reintentará al abrir una agenda.')
);
const localOrigin = 'http://127.0.0.1:8772';
const { AGENDA_ACCESS_KEY, MOODLE_USERNAME, MOODLE_PASSWORD } = process.env;
const agendaOrigin = local ? localOrigin : process.env.AGENDA_ORIGIN;
if (!local && (!agendaOrigin || !AGENDA_ACCESS_KEY || AGENDA_ACCESS_KEY.length < 24 || !MOODLE_USERNAME || !MOODLE_PASSWORD)) {
  throw new Error('Faltan los ajustes privados del servidor.');
}

const hash = value => createHash('sha256').update(value).digest();
const digest = local ? null : hash('Bearer ' + AGENDA_ACCESS_KEY);
const owner = local ? null : calendarSession(new MoodleSession(MOODLE_USERNAME, MOODLE_PASSWORD, undefined, true));
const background = local ? null : moodleBackground(AGENDA_ACCESS_KEY, MOODLE_USERNAME.trim().toLowerCase());
const accounts = new Map();
const loginAttempts = new Map();
const sessionLifetime = 12 * 60 * 60 * 1000;
const loginWindow = 15 * 60 * 1000;
let activeLogins = 0;

function prune(now) {
  for (const [key, session] of accounts) if (session.expires <= now) accounts.delete(key);
  for (const [key, attempt] of loginAttempts) if (attempt.expires <= now) loginAttempts.delete(key);
}

function countAttempt(key, limit, now) {
  const attempt = loginAttempts.get(key) || { count: 0, expires: now + loginWindow };
  loginAttempts.set(key, attempt);
  return ++attempt.count <= limit;
}

async function readJson(request, limit) {
  if (request.headers['content-type']?.split(';')[0] !== 'application/json') return null;
  if (Number(request.headers['content-length']) > limit) return null;
  let body = '';
  request.setEncoding('utf8');
  for await (const chunk of request) {
    body += chunk;
    if (Buffer.byteLength(body) > limit) return null;
  }
  try { return JSON.parse(body); } catch { return null; }
}

async function credentials(request) {
  try {
    const { username, password, remember } = await readJson(request, 4096);
    if (typeof username !== 'string' || typeof password !== 'string' ||
        !username.trim() || username.length > 254 || !password || password.length > 512) return null;
    return { username: username.trim(), password, remember: remember === true };
  } catch {
    return null;
  }
}

async function login(request, response) {
  const now = Date.now();
  prune(now);
  const client = request.headers['x-forwarded-for']?.split(',').at(-1)?.trim() || request.socket.remoteAddress;
  if (activeLogins >= 3 || accounts.size >= 30 || loginAttempts.size >= 1000 ||
      !countAttempt('client:' + client, 16, now)) {
    return send(response, 429, { error: 'Hay demasiados accesos en este momento. Vuelve a intentarlo más tarde.' });
  }
  const entry = await credentials(request);
  if (!entry) return send(response, 400, { error: 'Introduce tu usuario y contraseña de Moodle.' });
  const accountId = local ? hash('agenda-local:' + entry.username.toLowerCase()).toString('hex')
    : createHmac('sha256', AGENDA_ACCESS_KEY).update(entry.username.toLowerCase()).digest('hex');
  if (activeLogins >= 3 || accounts.size >= 30 || !countAttempt('account:' + accountId, 5, now)) {
    return send(response, 429, { error: 'Hay demasiados accesos en este momento. Vuelve a intentarlo más tarde.' });
  }
  const session = calendarSession(new MoodleSession(entry.username, entry.password, undefined, true));
  activeLogins++;
  try {
    await session.moodle.authenticate();
    session.username = entry.username;
    session.examOwner = moodleAccountKey(entry.username);
    const token = randomBytes(32).toString('base64url');
    session.backgroundOwner = !local && entry.username.toLowerCase() === MOODLE_USERNAME.trim().toLowerCase();
    session.expires = Date.now() + (entry.remember ? 30 * 86400000 : sessionLifetime);
    accounts.set(hash('Bearer ' + token).toString('hex'), session);
    return send(response, 200, { accountId, token, expires: session.expires, backgroundOwner: session.backgroundOwner, localOnly: local && !pool,
      calendar: session.backgroundOwner && owner.lastCheck ? payload(owner) : undefined });
  } catch (error) {
    const [status, reason, message] = loginFailure(error);
    console.warn('moodle_login_failed', reason);
    return send(response, status, { error: message });
  } finally {
    session.moodle.forgetCredentials();
    activeLogins--;
  }
}

function send(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  response.end(JSON.stringify(body));
}

createServer(async (request, response) => {
  const { method, url, headers } = request;
  if (local) {
    if (headers.host !== '127.0.0.1:8772') return send(response, 403, { error: 'Dirección local incorrecta.' });
    if (url.startsWith('/api/background/')) return send(response, 404, { error: 'Función no disponible en local.' });
    const files = new Map([['/', ['index.html', 'text/html; charset=utf-8']],
      ['/privacidad.html', ['privacidad.html', 'text/html; charset=utf-8']],
      ['/condiciones.html', ['condiciones.html', 'text/html; charset=utf-8']],
      ...[32,180,192,512].map(size => {
        const icon = 'icons/agenda-campus-' + size + '.png';
        return ['/' + icon, [icon, 'image/png']];
      }),
      ['/planner.js', ['planner.js', 'text/javascript; charset=utf-8']],
      ['/manifest.webmanifest', ['manifest.webmanifest', 'application/manifest+json']]]);
    if (method === 'GET' && files.has(url)) {
      const [name, type] = files.get(url);
      try {
        const content = await readFile(new URL('../Web/dist/' + name, import.meta.url));
        response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store', 'Content-Security-Policy': "form-action 'self'; frame-ancestors 'none'" });
        return response.end(content);
      } catch { return send(response, 500, { error: 'No se pudo abrir Agenda Campus.' }); }
    }
  }
  if (method === 'GET' && url === '/health') {
    return send(response, 200, { ok: true, revision: process.env.RENDER_GIT_COMMIT || null, calendarApi: true, localAgenda: local });
  }
  if (method === 'POST' && url === '/api/background/sync') {
    if (!await isScheduledRequest(headers.authorization)) return send(response, 401, { error: 'Comprobación no autorizada.' });
    try {
      const input = await readJson(request, 4 * 1024 * 1024);
      if (!input || !(input.state === null || typeof input.state === 'string')) {
        return send(response, 400, { error: 'Estado de comprobación inválido.' });
      }
      const saved = background.restore(input.state);
      if (saved?.refresh?.checkedAt > owner.lastCheck && !owner.running) {
        owner.cache = { months: saved.months, assignments: saved.assignments, taskDetails: saved.taskDetails };
        owner.lastCheck = saved.refresh.checkedAt;
      }
      return send(response, 200, await background.check(await sync(owner, false)));
    } catch {
      return send(response, 502, { error: 'No se pudo comprobar Moodle.' });
    }
  }
  if (!['/api/calendar', '/api/sync', '/api/auto-sync', '/api/login', '/api/logout', '/api/exams',
    '/api/planner', '/api/shared-calendars', '/api/background/key', '/api/background/subscribe'].includes(url)) {
    return send(response, 404, { error: 'Ruta desconocida.' });
  }
  if (headers.origin !== agendaOrigin && !(local && method === 'GET' && !headers.origin)) return send(response, 403, { error: 'Origen no autorizado.' });
  response.setHeader('Access-Control-Allow-Origin', agendaOrigin);
  response.setHeader('Vary', 'Origin');
  if (method === 'OPTIONS') {
    response.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    response.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    return response.writeHead(204).end();
  }
  if (url === '/api/login') {
    if (method !== 'POST') return send(response, 405, { error: 'Método no permitido.' });
    try { return await login(request, response); }
    catch { if (!response.destroyed) return send(response, 400, { error: 'No se pudo leer la solicitud.' }); }
    return;
  }
  const supplied = hash(headers.authorization || '');
  const accountKey = supplied.toString('hex');
  const isOwner = !local && timingSafeEqual(supplied, digest);
  prune(Date.now());
  const account = accounts.get(accountKey);
  if (url === '/api/planner') {
    if (!account) return send(response, 401, { error: 'Inicia sesión con Moodle.' });
    if (method !== 'POST') return send(response, 405, { error: 'Método no permitido.' });
    try {
      const input = await readJson(request, 524288);
      if (!input || !Number.isSafeInteger(input.revision) || input.revision < 0 ||
          ('items' in input && !validPlan(input.items))) {
        return send(response, 400, { error: 'Plan no válido.' });
      }
      const result = localStore ? localStore.plan(account.examOwner, input)
        : await syncPlan(pool, account.examOwner, input);
      return send(response, result.conflict ? 409 : 200, result);
    } catch { return send(response, 503, { error: 'Planificador sin conexión.' }); }
  }
  if (url === '/api/shared-calendars') {
    if (!account) return send(response, 401, { error: 'Entra con Moodle para usar los calendarios conjuntos.' });
    if (method !== 'POST') return send(response, 405, { error: 'Método no permitido.' });
    try {
      const input = await readJson(request, 4096);
      if (!input) return send(response, 400, { error: 'Solicitud no válida.' });
      return send(response, 200, await sharedCalendars(account.examOwner, account.username, input));
    } catch (error) {
      return send(response, error instanceof CalendarError ? error.status : 503,
        { error: error instanceof CalendarError ? error.message : 'No se pudo conectar con los calendarios conjuntos.' });
    }
  }
  if (url === '/api/exams') {
    if (!account) return send(response, 401, { error: 'Inicia sesión en EducaAnd para sincronizar tus exámenes.' });
    if (method !== 'POST') return send(response, 405, { error: 'Método no permitido.' });
    try {
      const input = await readJson(request, 131072);
      if (!validExamChanges(input?.changes)) return send(response, 400, { error: 'Datos de examen no válidos.' });
      const exams = localStore ? localStore.exams(account.examOwner, input.changes)
        : await syncExams(account.examOwner, input.changes);
      return send(response, 200, { exams, localOnly: Boolean(localStore) });
    } catch { return send(response, 503, { error: 'No se pudo sincronizar el calendario de exámenes.' }); }
  }
  if (url === '/api/background/key' || url === '/api/background/subscribe') {
    if (!isOwner && !account?.backgroundOwner) return send(response, 401, { error: 'Usa la conexión del propietario para activar los avisos.' });
    if (url.endsWith('/key') && method === 'GET') return send(response, 200, { key: background.publicKey });
    if (url.endsWith('/subscribe') && method === 'POST') {
      try {
        if (background.subscribe(await readJson(request, 4096))) return send(response, 200, { ok: true });
      } catch {}
      return send(response, 400, { error: 'Suscripción push no admitida.' });
    }
    return send(response, 405, { error: 'Método no permitido.' });
  }
  const session = isOwner || account?.backgroundOwner ? owner : account;
  if (!session) return send(response, 401, { error: 'La sesión ha caducado o la clave no es correcta.' });
  if (url === '/api/logout') {
    if (method !== 'POST' || isOwner) return send(response, 405, { error: 'Método no permitido.' });
    accounts.delete(accountKey);
    return send(response, 200, { ok: true });
  }
  if (method === 'GET' && url === '/api/calendar') return send(response, 200, payload(session));
  if (method !== 'POST' || url === '/api/calendar') return send(response, 405, { error: 'Método no permitido.' });
  try {
    const result = await sync(session, url === '/api/auto-sync', headers.accept === 'application/vnd.agenda.preview+json');
    return send(response, result.refresh.status === 'preview' ? 202 : 200, result);
  } catch (error) {
    if (!isOwner && error instanceof MoodleLoginRequired) {
      accounts.delete(accountKey);
      return send(response, 401, { error: 'La sesión de Moodle ha caducado.' });
    }
    return send(response, 502, { error: 'El servidor no pudo consultar Moodle. Se conservan los datos de la última lectura.' });
  }
}).listen(local ? 8772 : Number(process.env.PORT || 10000), local ? '127.0.0.1' : '0.0.0.0');
