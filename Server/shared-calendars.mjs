import { createHash, randomUUID } from 'node:crypto';
import { pool } from './database.mjs';

export const moodleAccountKey = username => createHash('sha256')
  .update('moodle-sevilla:' + username.trim().toLowerCase()).digest('hex');

export class CalendarError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

let schema;
const setup = `CREATE TABLE IF NOT EXISTS agenda_groups (
  id uuid PRIMARY KEY, title text NOT NULL, owner_id text NOT NULL, owner_name text NOT NULL
);
CREATE INDEX IF NOT EXISTS agenda_groups_owner ON agenda_groups(owner_id);
CREATE TABLE IF NOT EXISTS agenda_group_members (
  group_id uuid REFERENCES agenda_groups ON DELETE CASCADE, account_id text NOT NULL,
  accepted boolean NOT NULL DEFAULT false, PRIMARY KEY (group_id, account_id)
);
CREATE INDEX IF NOT EXISTS agenda_member_account ON agenda_group_members(account_id);
CREATE TABLE IF NOT EXISTS agenda_group_events (
  id uuid PRIMARY KEY, group_id uuid NOT NULL REFERENCES agenda_groups ON DELETE CASCADE,
  title text NOT NULL, due timestamptz NOT NULL
);
ALTER TABLE agenda_group_events ADD COLUMN IF NOT EXISTS author_id text;
CREATE INDEX IF NOT EXISTS agenda_event_group ON agenda_group_events(group_id, due)`;

function field(value, limit, message) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit) throw new CalendarError(400, message);
  return value.trim();
}

export async function prepareSharedCalendars() {
  if (!pool) throw new Error('Falta la conexión PostgreSQL');
  schema ??= pool.query(setup).catch(error => { schema = undefined; throw error; });
  await schema;
}

export async function sharedCalendars(account, username, input) {
  await prepareSharedCalendars();
  const action = input?.action;
  if (action === 'create') {
    const title = field(input.title, 100, 'Escribe un nombre de hasta 100 caracteres.');
    const id = randomUUID();
    await pool.query('INSERT INTO agenda_groups (id,title,owner_id,owner_name) VALUES ($1,$2,$3,$4)', [id, title, account, username]);
    return { ok: true, id };
  } else if (action !== 'list') {
    const id = input?.id;
    if (typeof id !== 'string' || !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) throw new CalendarError(400, 'Calendario no válido.');
    let result;
    if (action === 'invite') {
      const recipient = moodleAccountKey(field(input.username, 254, 'Introduce el usuario de EducaAnd de tu amigo.'));
      if (recipient === account) throw new CalendarError(400, 'Ya formas parte de este calendario.');
      result = await pool.query(`INSERT INTO agenda_group_members(group_id,account_id)
        SELECT id,$3 FROM agenda_groups WHERE id=$1 AND owner_id=$2
        ON CONFLICT DO NOTHING`, [id,account,recipient]);
      if (!result.rowCount) throw new CalendarError(409, 'No se pudo invitar. Comprueba si ya tiene acceso o una invitación pendiente.');
    } else if (action === 'accept' || action === 'decline') {
      const query = action === 'accept' ? 'UPDATE agenda_group_members SET accepted=true' : 'DELETE FROM agenda_group_members';
      result = await pool.query(query + ' WHERE group_id=$1 AND account_id=$2 AND NOT accepted', [id,account]);
    } else if (action === 'event') {
      const title = field(input.title, 100, 'Escribe un título de hasta 100 caracteres.');
      if (typeof input.date !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(input.date) ||
          !Number.isFinite(Date.parse(input.date)) || new Date(input.date).toISOString() !== input.date) throw new CalendarError(400, 'Introduce una fecha y una hora válidas.');
      result = await pool.query(`INSERT INTO agenda_group_events(id,group_id,title,due,author_id)
        SELECT $3,g.id,$4,$5,$2 FROM agenda_groups g WHERE g.id=$1 AND (g.owner_id=$2 OR EXISTS
        (SELECT 1 FROM agenda_group_members m WHERE m.group_id=g.id AND m.account_id=$2 AND accepted))`,
        [id,account,randomUUID(),title,input.date]);
    } else if (action === 'removeEvent') {
      if (typeof input.eventId !== 'string' || !/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(input.eventId)) {
        throw new CalendarError(400, 'Actividad no válida.');
      }
      result = await pool.query(`DELETE FROM agenda_group_events e USING agenda_groups g
        WHERE e.id=$3 AND e.group_id=$1 AND g.id=e.group_id AND (g.owner_id=$2 OR
          (e.author_id=$2 AND EXISTS (SELECT 1 FROM agenda_group_members m
            WHERE m.group_id=g.id AND m.account_id=$2 AND m.accepted)))`, [id,account,input.eventId]);
    } else throw new CalendarError(400, 'Acción desconocida.');
    if (!result.rowCount) throw new CalendarError(403, 'No tienes acceso a esta acción.');
  }
  if (action !== 'list') return { ok: true };
  const result = await pool.query(`SELECT g.id,g.title,g.owner_name AS creator,g.owner_id=$1 AS owner,
    (g.owner_id=$1 OR m.accepted) AS joined,
    COALESCE((SELECT json_agg(json_build_object('id',e.id,'title',e.title,'date',e.due,
      'canDelete',g.owner_id=$1 OR coalesce(e.author_id=$1,false)) ORDER BY e.due,e.id)
      FROM agenda_group_events e WHERE e.group_id=g.id AND (g.owner_id=$1 OR m.accepted)), '[]') AS events
    FROM agenda_groups g LEFT JOIN agenda_group_members m ON m.group_id=g.id AND m.account_id=$1
    WHERE g.owner_id=$1 OR m.account_id=$1 ORDER BY g.title,g.id`, [account]);
  return { calendars: result.rows };
}
