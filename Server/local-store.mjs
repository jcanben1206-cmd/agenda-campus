import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

export function openLocalStore(directory = join(process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'), 'agenda-campus')) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, 'agenda.sqlite'));
  db.exec(`
    PRAGMA busy_timeout = 3000;
    CREATE TABLE IF NOT EXISTS plans (
      account TEXT PRIMARY KEY, revision INTEGER NOT NULL, items TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS exams (
      account TEXT NOT NULL, id TEXT NOT NULL, title TEXT, course TEXT, due TEXT,
      PRIMARY KEY (account, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS exams_by_date ON exams(account, due, id) WHERE due IS NOT NULL;
  `);
  const readPlan = db.prepare('SELECT revision, items FROM plans WHERE account=?');
  const createPlan = db.prepare('INSERT INTO plans VALUES (?,1,?) ON CONFLICT DO NOTHING');
  const updatePlan = db.prepare('UPDATE plans SET items=?,revision=revision+1 WHERE account=? AND revision=?');
  const addExam = db.prepare('INSERT INTO exams VALUES (?,?,?,?,?) ON CONFLICT DO NOTHING');
  // A deleted id stays reserved so that replaying an offline creation cannot restore it.
  const removeExam = db.prepare(`INSERT INTO exams(account,id) VALUES (?,?)
    ON CONFLICT(account,id) DO UPDATE SET title=NULL,course=NULL,due=NULL`);
  const readExams = db.prepare(`SELECT id,title,course,due AS date,'exam' AS kind FROM exams
    WHERE account=? AND due IS NOT NULL ORDER BY due,id`);

  function plan(account, { revision, items }) {
    if (items) {
      const json = JSON.stringify(items);
      const result = revision === 0 ? createPlan.run(account, json) : updatePlan.run(json, account, revision);
      if (result.changes) return { revision: revision + 1 };
    }
    const row = readPlan.get(account);
    return { revision: row?.revision ?? 0, items: row ? JSON.parse(row.items) : [], conflict: !!items };
  }

  function exams(account, changes) {
    if (!changes.length) return readExams.all(account);
    db.exec('BEGIN IMMEDIATE');
    try {
      for (const change of changes) {
        if (change.removed === true) removeExam.run(account, change.id);
        else addExam.run(account, change.id, change.title.trim(), change.course.trim(), change.date);
      }
      const result = readExams.all(account);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return { plan, exams, close: () => db.close() };
}
