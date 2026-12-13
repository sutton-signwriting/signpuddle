import { administration } from './admin.js';
import type { Withdraw } from './administration.js';
import { backchannelLogout } from './backchannel.js';
import { browse } from './browse.js';
import { configureLogin, localOrigin } from './login.js';
import { authentication } from './auth.js';
import { localAuthentication } from './local-auth.js';
import { LocalSessions } from './local-sessions.js';
import { Sessions } from './sessions.js';
import express from 'express';
import type { Pool } from 'pg';

// No static Collection files exist until the media and export publishers are installed.
export function createApp(db: Pool, env: NodeJS.ProcessEnv, withdraw: Withdraw = async () => {}) {
  const app = express();

  app.set('trust proxy', '127.0.0.1');
  app.disable('etag');

  app.get('/healthz', async (_request, response) => {
    response.set('Cache-Control', 'no-store');
    try {
      await db.query('SELECT 1');
    } catch {
      response.status(503).json({ status: 'unavailable' });
      return;
    }
    response.status(200).json({ status: 'ok' });
  });

  app.use('/assets', express.static('public'));
  const origin = localOrigin(env);
  if (origin) {
    const sessions = new LocalSessions(db);
    const auth = localAuthentication(origin, sessions);
    app.use(auth.routes);
    app.use(administration(db, { origin }, sessions, auth.challenge, withdraw));
    app.use(browse(db, sessions, auth.challenge));
  } else {
    const registration = configureLogin(env);
    const sessions = registration && new Sessions(db, registration);
    const auth = registration && sessions && authentication(db, registration, sessions);
    if (registration && sessions && auth) {
      void sessions.retryClosures();
      app.use(backchannelLogout(registration, sessions));
      app.use(auth.routes);
      app.use(administration(db, registration, sessions, auth.challenge, withdraw));
    }
    app.use(browse(db, sessions, auth?.challenge));
  }
  app.use((_error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    res.status(503).send("Service unavailable");
  });
  return app;
}
