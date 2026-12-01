import pg from 'pg';

export const pool = process.env.EXAMS_DATABASE_URL ? new pg.Pool({
  connectionString: process.env.EXAMS_DATABASE_URL, max: 4,
  connectionTimeoutMillis: 10000, statement_timeout: 15000
}) : null;
pool?.on('error', () => console.warn('Se ha cerrado una conexión inactiva a la base de exámenes.'));
