import { Pool } from 'pg';
import { activityRegistration, reportActivity } from './activity.js';

try {
  const registration = activityRegistration(process.env);
  if (registration) {
    if (!process.env.DATABASE_URL) throw Error();
    const pool = new Pool({ max: 1, connectionString: process.env.DATABASE_URL });
    try {
      const summary = await reportActivity(pool, registration);
      console.log(JSON.stringify(summary));
      if (Object.keys(summary.failures).length) process.exitCode = 1;
    } finally {
      await pool.end();
    }
  }
} catch {
  console.error('Activity reporting failed. Check registration, token file and database.');
  process.exitCode = 1;
}
