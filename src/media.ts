import { Router, urlencoded } from 'express';
import { pipeline } from 'node:stream/promises';
import nunjucks from 'nunjucks';
import type { Pool, PoolClient } from 'pg';
import { AdminError, requireLevel } from './administration.js';
import type { Challenge } from './auth.js';
import { locales, uiContext } from './catalogs/v1/index.js';
import { isUuid } from './collections.js';
import { lockTarget, type Target } from './drafts.js';
import { formats, publicPath, type MediaStorage, type Mime, type Projection, type Staged } from './media-storage.js';
import { checkStorage, publishMedia } from './media-publication.js';
import { upload } from './media-upload.js';
import { levels } from './policy.js';
import { checkAuthority, recordChange } from './publication.js';
import { AuthorizationRequired, ConfirmationRequired, SessionEnded, type Authority, type SessionStore } from './session-store.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });
const route = '/:locale/collections/:cid/entries/:eid/media';

function initialAttachment(creator: boolean, revision: number) {
  return creator && revision === 1;
}

export async function attachments(db: Pool, cid: string, eid: string, actor?: string) {
  const { rows } = actor ? await db.query(`
    SELECT m.id, m.mime, m.filename, e.revision, e.created_by=$3 AS creator,
      CASE WHEN c.public_level=1 THEN c.media_generation END AS media_generation
    FROM entries e JOIN collections c ON c.id=e.collection_id JOIN collection_access($3) a ON a.id=c.id
    LEFT JOIN media m ON m.entry_id=e.id AND m.state='ready'
    WHERE c.id=$1 AND e.id=$2 AND e.deleted_at IS NULL AND a.level>=1 ORDER BY m.position`, [cid, eid, actor])
    : await db.query('SELECT * FROM public_media WHERE entry_id=$1 ORDER BY position', [eid]);
  const files = rows.filter(row => row.id).map(row => ({
    id: row.id, filename: row.filename, video: row.mime === 'video/mp4',
    url: row.media_generation && '/media/' + publicPath(cid.toLowerCase(), row),
  }));
  return { files, revision: rows[0]?.revision, initial: initialAttachment(rows[0]?.creator, rows[0]?.revision) };
}

type MediaTarget = Target & { mid?: string };

async function authorize(db: PoolClient, target: MediaTarget) {
  const { entry, item } = await lockTarget(db, target, levels.add);
  const initial = !target.mid && initialAttachment(entry.created_by === target.owner, entry.revision);
  requireLevel(item, initial ? levels.add : levels.edit);
  let prior: Projection | undefined;
  if (target.mid) {
    const result = await db.query<Projection>(`SELECT m.id, m.mime, m.object_key, c.media_generation
      FROM media m JOIN entries e ON e.id=m.entry_id JOIN collections c ON c.id=e.collection_id
      WHERE m.id=$1 AND m.entry_id=$2 AND m.state='ready' FOR UPDATE OF m`, [target.mid, target.eid]);
    prior = result.rows[0];
    if (!prior) throw new AdminError(404);
  }
  return { item, prior, revision: entry.revision, role: initial ? 'add' as const : 'edit' as const };
}

async function changeMedia(db: PoolClient, store: MediaStorage, target: MediaTarget,
  current: Awaited<ReturnType<typeof authorize>>, file?: Staged) {
  const { cid, eid, owner } = target;
  const { prior, item } = current;
  await checkStorage(db, store);
  await store.exclusive(cid, async () => {
    if (file) await store.put(cid, file.key);
    if (prior && item.public_level) {
      await store.withdrawExports(cid);
      await db.query('UPDATE exports SET manifest=NULL WHERE collection_id=$1 AND actor_id IS NULL', [cid]);
      await store.withdraw(cid, prior);
    }
  });
  if (file) {
    const values = [eid, file.key, file.mime, file.size, file.sha256, file.filename, owner];
    if (prior) {
      await db.query(`UPDATE media SET id=gen_random_uuid(), object_key=$2, mime=$3, size=$4, sha256=$5,
        filename=$6, uploader=$7, updated_at=clock_timestamp() WHERE entry_id=$1 AND id=$8`, [...values, prior.id]);
    } else {
      await db.query(`INSERT INTO media(entry_id, object_key, mime, size, sha256, filename, uploader, position)
        SELECT $1,$2,$3,$4,$5,$6,$7,coalesce(max(position),0)+1 FROM media WHERE entry_id=$1`, values);
    }
  } else {
    await db.query("UPDATE media SET state='deleted', updated_at=clock_timestamp() WHERE id=$1", [target.mid]);
  }
  const { rows: [updated] } = await db.query(`UPDATE entries SET revision=revision+1, updated_by=$1, updated_at=clock_timestamp()
    WHERE id=$2 RETURNING id, revision`, [owner, eid]);
  await recordChange(db, target, updated, !file ? 'media-delete' : prior ? 'media-replace' : 'media-attach');
}

function videoRange(header: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/i.exec(header);
  if (!match || (!match[1] && !match[2])) return;
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1;
  if (start <= end) return { start, end };
}

export function mediaRoutes(db: Pool, store: MediaStorage, login: { origin: string; issuer?: string }, sessions: SessionStore, start: Challenge) {
  const routes = Router({ strict: true, caseSensitive: true });
  routes.get(`${route}/:mid`, async (req, res) => {
    const { eid, mid } = req.params;
    const cid = req.params.cid.toLowerCase();
    res.set('Cache-Control', 'private, no-store');
    if (!locales.some(tag => tag === req.params.locale) || ![cid, eid, mid].every(isUuid)) return res.status(404).end();
    const actor = await sessions.use(req, 'background');
    if (!actor?.id) return res.status(404).end();
    const { rows: [file] } = await db.query(`SELECT m.mime, m.size, m.object_key
      FROM media m JOIN active_entries e ON e.id=m.entry_id JOIN collections c ON c.id=e.collection_id
      JOIN collection_access($1) a ON a.id=c.id
      WHERE c.id=$2 AND e.id=$3 AND m.id=$4 AND c.public_level=0 AND a.level>=1 AND m.state='ready'`,
      [actor.id, cid, eid, mid]);
    if (!file) return res.status(404).end();
    let range;
    if (file.mime === 'video/mp4') {
      res.set('Accept-Ranges', 'bytes');
      const header = req.get('range');
      if (req.method === 'GET' && header !== undefined && !req.get('if-range')) {
        range = videoRange(header, file.size);
        if (!range) return res.status(416).set('Content-Range', 'bytes */' + file.size).end();
        res.status(206).set('Content-Range', `bytes ${range.start}-${range.end}/${file.size}`);
      }
    }
    const stream = req.method === 'HEAD' ? null : await store.open(cid, file.object_key, range);
    const ext = formats[file.mime as Mime].ext;
    res.set({
      'Content-Type': file.mime, 'Content-Length': String(range ? range.end - range.start + 1 : file.size),
      'Content-Disposition': 'inline; filename="attachment.' + ext + '"',
      'X-Content-Type-Options': 'nosniff', 'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    if (!stream) return res.end();
    await pipeline(stream, res);
  });

  routes.post([route, route + '/:mid/replace', route + '/:mid/delete'], async (req, res) => {
    const { eid, mid } = req.params as Record<string, string>;
    const cid = String(req.params.cid).toLowerCase();
    const deleting = req.path.endsWith('/delete');
    const locale = locales.find(tag => tag === req.params.locale);
    res.set('Cache-Control', 'private, no-store');
    if (!locale || !isUuid(cid) || !isUuid(eid) || (mid && !isUuid(mid))) return res.status(404).end();
    const path = '/' + locale + '/collections/' + cid + '/entries/' + eid;
    res.locals.locale = locale;
    res.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' " + (login.issuer ?? ''));
    const context = uiContext(locale);
    const { t } = context;
    const csrf = sessions.csrfToken(req);
    let actor, file: Staged | undefined;
    try {
      if (!csrf || req.get('origin') !== login.origin) throw new AdminError(403);
      actor = await sessions.use(req);
      if (!actor) throw new SessionEnded();
      if (!actor.id) throw new AuthorizationRequired();
      const target = { cid, eid, mid, owner: actor.id };
      const before = await sessions.write(actor, 'ordinary', client => authorize(client, target));
      const reauthorize = async (client: PoolClient, authority: Authority) => {
        const current = await authorize(client, target);
        checkAuthority(before.item, current.item, authority, current.role);
        if (current.revision !== before.revision) throw new AdminError(409);
        return current;
      };
      if (!deleting && before.item.require_site_grant) await sessions.write(actor, 'site', reauthorize);
      if (deleting) {
        const parse = urlencoded({ extended: false, limit: '1kb' });
        await new Promise<void>((resolve, reject) => parse(req, res, error =>
          error ? reject(new AdminError(error.status === 413 ? 413 : 422)) : resolve()));
        if (req.body?.csrf !== csrf || req.body.confirm !== 'yes') throw new AdminError(403);
        if (req.body.revision !== String(before.revision)) throw new AdminError(409);
      } else file = await upload(req, store, csrf, before.revision);
      const check = deleting ? 'privileged' : before.item.require_site_grant ? 'site' : 'ordinary';
      await sessions.write(actor, check, async (client, authority, recheck) => {
        const current = await reauthorize(client, authority);
        await recheck();
        await changeMedia(client, store, target, current, file);
      });
      if (before.prior) await store.delete(cid, before.prior.object_key);
      if (file && before.item.public_level) await publishMedia(db, store, cid, { key: file.key });
      res.redirect(303, path);
    } catch (error) {
      if (actor && error instanceof ConfirmationRequired) return start(res, path, 'step-up', actor.sessionId);
      if (actor && error instanceof AuthorizationRequired) return start(res, path, 'continue', actor.sessionId);
      const status = error instanceof AdminError ? error.status : error instanceof SessionEnded ? 401 : 503;
      const messages: Record<number, string> = {
        401: t.signInRequired, 403: t.forbidden, 404: t.missing, 409: t.conflict,
        413: t.formTooLarge, 422: t.invalidMedia,
      };
      res.status(status).send(templates.render('error.njk', {
        ...context, message: messages[status] ?? t.unavailable, signIn: status === 401 && '/auth/sign-in',
        retry: status !== 404 && path,
      }));
    } finally {
      if (file) await store.discard(file.key);
    }
  });
  return routes;
}
