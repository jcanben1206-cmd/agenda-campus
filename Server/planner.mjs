const date = value => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/.test(value) &&
  Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
const time = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const bounded = (value, limit) => typeof value === 'string' && value.length <= limit && !value.includes('\0');
const fields = {
  task: ['day', 'priority', 'done', 'steps', 'note', 'time', 'minutes', 'source'],
  lesson: ['weekday', 'start', 'end', 'room', 'day', 'until'],
  grade: ['score', 'weight']
};

export function validPlan(items) {
  if (!Array.isArray(items) || items.length > 1000 || Buffer.byteLength(JSON.stringify(items)) > 450000) return false;
  const ids = new Set();
  return items.every(item => {
    if (!item || typeof item.kind !== 'string' || !Object.hasOwn(fields, item.kind)) return false;
    const allowed = ['id', 'kind', 'title', 'course', ...fields[item.kind]];
    if (Object.keys(item).some(key => !allowed.includes(key)) || typeof item.id !== 'string' ||
        !/^[a-zA-Z0-9_-]{1,80}$/.test(item.id) || ids.has(item.id)) return false;
    ids.add(item.id);
    if (!bounded(item.title, 120) || !item.title.trim() || !bounded(item.course, 80)) return false;
    if (item.kind === 'grade') return !!item.course.trim() && Number.isFinite(item.score) &&
      item.score >= 0 && item.score <= 10 && Number.isFinite(item.weight) && item.weight > 0 && item.weight <= 100;
    if (!date(item.day)) return false;
    if (item.kind === 'lesson') {
      if (!Number.isInteger(item.weekday) || item.weekday < 0 || item.weekday > 6 ||
          !time(item.start) || !time(item.end) || item.start >= item.end || !bounded(item.room, 80) ||
          !date(item.until)) return false;
      const offset = (item.weekday - new Date(item.day).getUTCDay() + 7) % 7;
      return Date.parse(item.day) + offset * 86400000 <= Date.parse(item.until);
    }
    if (item.note !== undefined && !bounded(item.note, 1600)) return false;
    if (item.time !== undefined && !time(item.time)) return false;
    if (item.minutes !== undefined && (!Number.isInteger(item.minutes) || item.minutes < 1 || item.minutes > 1440)) return false;
    if (item.source !== undefined && (!bounded(item.source, 100) ||
        !/^(moodle:[0-9]{1,18}|exam:[a-zA-Z0-9_-]{1,80}:[0-3])$/.test(item.source))) return false;
    return ['Alta', 'Normal', 'Baja'].includes(item.priority) && typeof item.done === 'boolean' &&
      Array.isArray(item.steps) && item.steps.length <= 30 && item.steps.every(step =>
        bounded(step?.text, 150) && !!step.text.trim() && typeof step.done === 'boolean' && Object.keys(step).length === 2);
  });
}

let schema;
export async function syncPlan(pool, account, input) {
  if (!pool) throw new Error('Falta PostgreSQL');
  schema ??= pool.query(`CREATE TABLE IF NOT EXISTS agenda_plans (
    account_id text PRIMARY KEY, revision bigint NOT NULL CHECK (revision > 0),
    items jsonb NOT NULL CHECK (jsonb_typeof(items) = 'array'),
    updated_at timestamptz NOT NULL DEFAULT now()
  )`).catch(error => { schema = undefined; throw error; });
  await schema;
  if (input.items) {
    // Separate first insert from updates so a stale client cannot recreate a missing plan.
    const result = input.revision === 0
      ? await pool.query(`INSERT INTO agenda_plans(account_id, revision, items) VALUES ($1,1,$2)
          ON CONFLICT DO NOTHING RETURNING revision::int`, [account, JSON.stringify(input.items)])
      : await pool.query(`UPDATE agenda_plans SET items=$2, revision=revision+1, updated_at=now()
          WHERE account_id=$1 AND revision=$3 RETURNING revision::int`, [account, JSON.stringify(input.items), input.revision]);
    if (result.rowCount) return result.rows[0];
  }
  const result = await pool.query('SELECT revision::int, items FROM agenda_plans WHERE account_id=$1', [account]);
  return { ...(result.rows[0] ?? { revision: 0, items: [] }), conflict: !!input.items };
}
