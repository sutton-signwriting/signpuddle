import { apexBookmarks, bookmarks, bookmarkFont } from './bookmarks.js';
import { privateExports } from './private-exports.js';
import { imports } from './imports.js';
import { publishMedia, withdrawal } from './media-publication.js';
import { DiskMedia } from './media-storage.js';
import { mediaRoutes } from './media.js';
import { inventory } from './signwriting.js';
import { writing } from './writer.js';
import { administration } from './admin.js';
import type { Withdraw } from './administration.js';
import { backchannelLogout } from './backchannel.js';
import { browse, localizedMissingPage } from './browse.js';
import { configureLogin, localOrigin } from './login.js';
import { authentication } from './auth.js';
import { localAuthentication } from './local-auth.js';
import { LocalSessions } from './local-sessions.js';
import { Sessions } from './sessions.js';
import express from 'express';
import type { Pool } from 'pg';

export function createApp(db: Pool, env: NodeJS.ProcessEnv, additional: Withdraw = async () => {}) {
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

  app.use('/assets', express.static('public', {
    setHeaders(res, path) {
      if (path.endsWith('/' + bookmarkFont)) res.setHeader('Access-Control-Allow-Origin', '*');
    },
  }));
  app.use('/assets/fonts', express.static('node_modules/@sutton-signwriting/font-ttf/font'));
  app.get('/assets/fsw.mjs', (_req, res) => res.sendFile('node_modules/@sutton-signwriting/core/fsw/fsw.min.mjs', { root: '.' }));
  const sizes = Object.fromEntries(inventory.map(row => [row.symkey, [row.width, row.height]]));
  app.get('/assets/symbols.json', (_req, res) => res.json(sizes));
  const auth = configureAuthentication(db, env);
  if (auth) app.use(bookmarks(db, auth.registration.origin, !!env.MEDIA_ROOT, env.LEGACY_REDIRECT_STATUS));
  const media = env.MEDIA_ROOT ? new DiskMedia(env.MEDIA_ROOT) : undefined;
  const withdraw = withdrawal(media, additional);
  const publishCollectionMedia = async (cid: string) => {
    if (media) await publishMedia(db, media, cid);
  };
  if (auth) {
    app.use(auth.routes);
    if (env.MEDIA_ROOT) app.use(privateExports(db, auth.sessions, auth.registration.origin, env.MEDIA_ROOT));
    app.use(imports(db, auth.registration, auth.sessions, auth.challenge));
    if (media) app.use(mediaRoutes(db, media, auth.registration, auth.sessions, auth.challenge));
    app.use(writing(db, auth.registration, auth.sessions, auth.challenge, { pool: db, store: media, additional }));
    app.use(administration(db, auth.registration, auth.sessions, auth.challenge, withdraw, publishCollectionMedia, !!media));
  }
  app.use(browse(db, auth?.sessions, auth?.challenge, !!media, auth?.registration));
  app.use((error: unknown, req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (res.headersSent) return res.destroy();
    const unavailable = () => res.status(503).send("Service unavailable");
    if (error instanceof URIError && 'status' in error && error.status === 400) {
      return localizedMissingPage(req, res, unavailable);
    }
    unavailable();
  });
  return app;
}

function configureAuthentication(db: Pool, env: NodeJS.ProcessEnv) {
  const origin = localOrigin(env);
  if (origin) {
    const sessions = new LocalSessions(db);
    return { registration: { origin }, sessions, ...localAuthentication(origin, sessions) };
  }

  const registration = configureLogin(env);
  if (!registration) return;
  const sessions = new Sessions(db, registration);
  const auth = authentication(db, registration, sessions);
  void sessions.retryClosures();
  const routes = express.Router().use(backchannelLogout(registration, sessions));
  if (registration.isNexus) {
    if (registration.site === 'www.signpuddle.org') routes.use(apexBookmarks(db, registration.origin));
    routes.use((req, res, next) => {
      if (req.headers.host !== registration.site) return res.status(421).end();
      next();
    });
  }
  routes.use(auth.routes);
  return { registration, sessions, routes, challenge: auth.challenge };
}
