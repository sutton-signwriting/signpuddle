import { protectedPages, signInLink } from './browse-paths.js';
import { downloadRange } from './download-range.js';
import { parseCookie } from 'cookie';
import { Router, urlencoded, type Response } from 'express';
import { pipeline } from 'node:stream/promises';
import nunjucks from 'nunjucks';
import type { Pool, PoolClient } from 'pg';
import { AdminError, type CollectionPolicySnapshot, requireLevel } from './administration.js';
import { cookie, type Challenge } from './auth.js';
import { locales, uiContext } from './catalogs/v1/index.js';
import { isUuid } from './collections.js';
import { type EntryTarget, preflightCollection, writeCollection } from './write-auth.js';
import { formats, publicPath, type MediaStorage, type Mime, type Projection, type Staged } from './media-storage.js';
import { checkStorage, publishMedia } from './media-publication.js';
import { withdrawExports, type WithdrawnExport } from './static-exports.js';
import { upload } from './media-upload.js';
import { failures } from './monitor.js';
import { levels } from './policy.js';
import { recordRevision } from './entry-history.js';
import { recordChange } from './publication.js';
import { AuthorizationRequired, ConfirmationRequired, digest, SessionEnded, type Actor, type SessionStore } from './session-store.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });
const route = '/:locale/collections/:cid/entries/:eid/media';

const pagePolicy = "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'";
const noticeName = '__Host-signpuddle-media';
const notices = ['mediaAdded', 'mediaReplaced', 'mediaRemoved'] as const;

function notice(session: string, eid: string, revision: number, action: typeof notices[number]) {
  return digest([session, eid.toLowerCase(), revision, action].join(':')).toString('base64url');
}

export function mediaNotice(res: Response, session: string, eid: string, revision: number) {
  const marker = parseCookie(res.req.headers.cookie ?? '')[noticeName];
  if (!marker) return;
  const action = notices.find(key => marker === notice(session, eid, revision, key));
  if (action) res.clearCookie(noticeName, cookie);
  return action;
}

// An imported Entry can already have attachments at revision one. Even a
// damaged attachment counts, though only ready files are shown to readers.
const initialAttachment = `e.created_by=$3 AND e.revision=1
  AND NOT EXISTS (SELECT FROM media WHERE entry_id=e.id)`;

export async function attachments(db: Pool, cid: string, eid: string, actor?: string) {
  const { rows } = actor ? await db.query(`
    SELECT m.id, m.mime, m.filename, e.revision, ${initialAttachment} AS initial,
      CASE WHEN c.public_level=1 THEN c.media_generation END AS media_generation
    FROM entries e JOIN collections c ON c.id=e.collection_id JOIN collection_access($3) a ON a.id=c.id
    LEFT JOIN media m ON m.entry_id=e.id AND m.state='ready'
    WHERE c.id=$1 AND e.id=$2 AND e.deleted_at IS NULL AND a.level>=1 ORDER BY m.position`, [cid, eid, actor])
    : await db.query('SELECT * FROM public_media WHERE entry_id=$1 ORDER BY position', [eid]);
  const files = rows.filter(row => row.id).map(row => ({
    id: row.id, filename: row.filename, video: row.mime === 'video/mp4',
    url: row.media_generation && '/media/' + publicPath(cid.toLowerCase(), row),
  }));
  return { files, revision: rows[0]?.revision, initial: !!rows[0]?.initial };
}

type Attachment = Projection & { filename: string };
type MediaSnapshot = { role: 'add' | 'edit'; revision: number; prior?: Attachment };

async function prepareMedia(db: PoolClient, target: EntryTarget, before?: MediaSnapshot): Promise<MediaSnapshot> {
  const { rows: [entry] } = await db.query(`SELECT e.revision, ${initialAttachment} AS initial
    FROM entries e WHERE e.collection_id=$1 AND e.id=$2 AND e.deleted_at IS NULL FOR UPDATE`,
    [target.cid, target.eid, target.owner]);
  if (!entry) throw new AdminError(404);
  const role = !target.mid && entry.initial ? 'add' : 'edit';
  if (before && (entry.revision !== before.revision || role !== before.role)) throw new AdminError(409);
  let prior: Attachment | undefined;
  if (target.mid) {
    const result = await db.query<Attachment>(`SELECT m.id, m.mime, m.object_key, m.filename, c.media_generation
      FROM media m JOIN entries e ON e.id=m.entry_id JOIN collections c ON c.id=e.collection_id
      WHERE m.id=$1 AND m.entry_id=$2 AND m.state='ready' FOR UPDATE OF m`, [target.mid, target.eid]);
    prior = result.rows[0];
    if (!prior) throw new AdminError(404);
    if (before && prior.object_key !== before.prior?.object_key) throw new AdminError(409);
  }
  return { prior, revision: entry.revision, role };
}

async function saveMedia(db: PoolClient, target: EntryTarget, prior?: Projection, file?: Staged) {
  const { eid, owner } = target;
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
  await recordRevision(db, updated, ['media']);
  await recordChange(db, target, updated, !file ? 'media-delete' : prior ? 'media-replace' : 'media-attach');
}

// Storage reconciliation retries any remaining cleanup without masking
// the original denial, challenge or successful commit.
function storageFailure() {
  failures.unavailable++;
}

async function writeMedia(db: Pool, store: MediaStorage, sessions: SessionStore, actor: Actor,
  target: EntryTarget, previous: CollectionPolicySnapshot, before: MediaSnapshot, file?: Staged) {
  const { cid } = target;
  const access = file ? { role: before.role } : { role: 'edit', privileged: true } as const;
  let stored = false;
  let withdrawn: { key: string; restoreExport?: WithdrawnExport } | undefined;
  const { prior, visible } = await writeCollection(sessions, actor, {
    target, previous, ...access,
    prepare: ({ db }) => prepareMedia(db, target, before),
    withLock: work => store.exclusive(cid, work),
    async commit({ db, item, prepared: { prior } }) {
      const visible = !!item.public_level;
      await checkStorage(db, store);
      if (file) {
        await store.put(cid, file.key);
        stored = true;
      }
      if (prior && visible) {
        withdrawn = { key: prior.object_key, restoreExport: await withdrawExports(db, store, cid, true) };
        await store.withdraw(cid, prior);
      }
      await saveMedia(db, target, prior, file);
      return { prior, visible };
    },
  }).catch(async error => {
    // A final adapter check can still roll back after withdrawal. Restore
    // only what is still public under a fresh Collection and storage lock.
    if (withdrawn) await publishMedia(db, store, cid, withdrawn).catch(storageFailure);
    // Session failures guarantee rollback. Leave ambiguous database
    // outcomes to reconciliation rather than deleting a committed object.
    if (file && stored && (error instanceof SessionEnded || error instanceof ConfirmationRequired ||
        error instanceof AuthorizationRequired)) await store.delete(cid, file.key).catch(storageFailure);
    throw error;
  }).finally(async () => {
    if (file) await store.discard(file.key).catch(storageFailure);
  });
  if (withdrawn?.restoreExport) await withdrawn.restoreExport.retire().catch(storageFailure);
  if (prior) await store.delete(cid, prior.object_key).catch(storageFailure);
  if (file && visible) await publishMedia(db, store, cid, { key: file.key });
}

export function mediaRoutes(db: Pool, store: MediaStorage, login: { origin: string; issuer?: string }, sessions: SessionStore, start: Challenge) {
  const routes = Router({ strict: true, caseSensitive: true });
  // nginx rejected the request before it could reach the upload form.
  // Offer a fresh Entry read without disclosing whether the target exists.
  routes.get(`${route}/too-large`, (req, res) => {
    const { cid, eid } = req.params;
    const locale = locales.find(tag => tag === req.params.locale);
    res.set('Cache-Control', 'private, no-store');
    if (!locale || !isUuid(cid) || !isUuid(eid)) return res.status(404).end();
    const context = uiContext(locale);
    res.set('Content-Security-Policy', pagePolicy);
    res.status(413).send(templates.render('error.njk', {
      ...context, message: context.t.mediaTooLarge + ' ' + context.t.mediaHint,
      recovery: protectedPages(locale).entry(cid, eid), recoveryLabel: context.t.entry,
    }));
  });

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
    const range = file.mime === 'video/mp4' ? downloadRange(req, res, file.size) : undefined;
    if (range === null) return res.end();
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
    const pages = protectedPages(locale);
    const path = pages.entry(cid, eid);
    res.locals.locale = locale;
    res.set('Content-Security-Policy', login.issuer ? pagePolicy + ' ' + login.issuer : pagePolicy);
    const context = uiContext(locale);
    const { t } = context;
    const csrf = sessions.csrfToken(req);
    let sessionId;
    try {
      if (!csrf || req.get('origin') !== login.origin) throw new AdminError(403);
      const actor = await sessions.use(req);
      if (!actor) throw new SessionEnded();
      sessionId = actor.sessionId;
      if (!actor.id) throw new AuthorizationRequired();
      const target = { cid, eid, mid, owner: actor.id };
      const { item, prepared: before } = await preflightCollection(sessions, actor, target,
        mid ? 'edit' : 'add', prepareMedia);
      requireLevel(item, levels[before.role]);
      let file: Staged | undefined;
      if (deleting) {
        const parse = urlencoded({ extended: false, limit: '1kb' });
        await new Promise<void>((resolve, reject) => parse(req, res, error =>
          error ? reject(new AdminError(error.status === 413 ? 413 : 422)) : resolve()));
        if (req.body?.csrf !== csrf || req.body.confirm !== 'yes') throw new AdminError(403);
        if (req.body.revision !== String(before.revision)) throw new AdminError(409);
      } else {
        const checkUpload = () => preflightCollection(sessions, actor, target, before.role,
          db => prepareMedia(db, target, before), item);
        if (item.require_site_grant) await checkUpload();
        try {
          file = await upload(req, store, csrf, before.revision);
        } catch (error) {
          if (!(error instanceof AdminError) || ![413, 422].includes(error.status)) throw error;
          // The failed stream can outlive access to the original or its revision.
          const { prepared } = await checkUpload();
          const actions = pages.media(cid, eid);
          return res.status(error.status).send(templates.render('media-retry.njk', {
            ...context, path, csrf, revision: before.revision, filename: prepared.prior?.filename,
            action: mid ? actions.file(mid).replace : actions.upload,
            message: error.status === 413 ? t.mediaTooLarge : t.invalidMedia,
          }));
        }
      }
      await writeMedia(db, store, sessions, actor, target, item, before, file);
      const action = deleting ? 'mediaRemoved' : mid ? 'mediaReplaced' : 'mediaAdded';
      res.cookie(noticeName, notice(actor.sessionId, eid, before.revision + 1, action), { ...cookie, maxAge: 60_000 });
      res.redirect(303, path);
    } catch (error) {
      if (sessionId && error instanceof ConfirmationRequired) return start(res, path, 'step-up', sessionId);
      if (sessionId && error instanceof AuthorizationRequired) return start(res, path, 'continue', sessionId);
      const status = error instanceof AdminError ? error.status : error instanceof SessionEnded ? 401 : 503;
      const messages: Record<number, string> = {
        401: t.signInRequired, 403: t.forbidden, 404: t.missing, 409: t.conflict,
        413: t.formTooLarge, 422: t.confirmMedia,
      };
      res.status(status).send(templates.render('error.njk', {
        ...context, message: messages[status] ?? t.unavailable, signIn: status === 401 && signInLink(path),
        recovery: status !== 404 && path, recoveryLabel: t.entry,
      }));
    }
  });
  return routes;
}
