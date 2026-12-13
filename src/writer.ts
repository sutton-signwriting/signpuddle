import { isTranslationTool } from './browse-paths.js';
import { passage, translation } from './translation.js';
import { Router, urlencoded } from 'express';
import { rateLimit } from 'express-rate-limit';
import nunjucks from 'nunjucks';
import type { Pool } from 'pg';
import { AdminError, type Withdraw } from './administration.js';
import type { Challenge } from './auth.js';
import { locales, uiContext } from './catalogs/v1/index.js';
import { isUuid } from './collections.js';
import { levels } from './policy.js';
import { InvalidField, deleteEntry, publish, validateEntry } from './publication.js';
import { render } from './render.js';
import {
  type Binding, type Fields, checkRevision, deposit, fields, issueForm, limits,
  listDrafts, lockTarget, recoveries, selectVersion, saveDraft,
} from './drafts.js';
import { AuthorizationRequired, ConfirmationRequired, SessionEnded, type SessionStore } from './session-store.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });

export function writing(db: Pool, login: { origin: string; issuer?: string }, sessions: SessionStore, start: Challenge, withdraw: Withdraw) {
  const routes = Router({ strict: true, caseSensitive: true });
  const parse = urlencoded({ extended: false, limit: '128kb', parameterLimit: 80 });
  const throttle = rateLimit({
    limit: 90, windowMs: 60_000,
    handler: (_req, res) => {
      const context = uiContext(res.locals.locale);
      res.status(429).send(templates.render('error.njk', { ...context, message: context.t.tooManyRequests }));
    },
  });
  const root = '/:locale/collections/:cid/entries';
  routes.all(['/:locale/drafts', root + '/new', root + '/:eid/edit', root + '/:eid/delete'], (req, res, next) => {
    const locale = locales.find(tag => tag === req.params.locale);
    if (!locale || !['GET', 'HEAD', 'POST'].includes(req.method)) return next('route');
    res.locals.locale = locale;
    res.set('Cache-Control', 'private, no-store');
    res.set('Referrer-Policy', 'same-origin');
    res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self' " + (login.issuer ?? ''));
    throttle(req, res, next);
  }, async (req, res) => {
    const locale = res.locals.locale;
    const context = uiContext(locale);
    const { t } = context;
    const cid = req.params.cid as string | undefined;
    const eid = (req.params.eid as string | undefined) ?? null;
    const collection = '/' + locale + '/collections/' + cid;
    const cancel = collection + (eid ? '/entries/' + eid : '');
    const path = req.path;
    const deleting = path.endsWith('/delete');
    const post = req.method === 'POST';
    const csrf = sessions.csrfToken(req);
    let held = false;
    const fail = (status: number) => {
      const messages: Record<number, string> = {
        401: t.writerLogin, 403: t.forbidden, 404: t.missing, 409: t.draftConflict,
        413: t.formTooLarge, 422: t.invalidEntry,
      };
      res.status(status).send(templates.render('error.njk', {
        ...context, message: messages[status] ?? t.unavailable, signIn: status === 401 && '/auth/sign-in?returnTo=' + encodeURIComponent(path),
        held, retry: !deleting && (status === 409 || (held && [403, 503].includes(status))) && path,
      }));
    };
    if ((cid && !isUuid(cid)) || (eid && !isUuid(eid))) return fail(404);
    let actor;
    let autosave = false;
    let transfer = false;
    try {
      let submission: { binding: Binding; payload: Fields; action: string } | undefined;
      if (post) {
        if (!cid || req.get('origin') !== login.origin) return fail(403);
        await new Promise<void>((resolve, reject) => parse(req, res, error =>
          error ? reject(new AdminError(error.status === 413 ? 413 : 422)) : resolve()));
        const body = req.body;
        if (!body || Object.values(body).some(value => typeof value !== 'string') ||
            !body.csrf) return fail(403);
        if (deleting) {
          if (body.csrf !== csrf) return fail(403);
          if (body.action !== 'confirm' && (body.action !== 'delete' || body.confirm !== 'yes' ||
              !/^[1-9]\d{0,9}$/.test(body.revision))) return fail(422);
        } else if (!eid && body.action === 'transfer') {
          if (body.csrf !== csrf) return fail(403);
          if (!isTranslationTool(body.tool)) return fail(422);
          transfer = true;
        } else if (body.action === 'restore' || body.action === 'discard') {
          if (body.csrf !== csrf || (body.action === 'discard' && body.confirm !== 'yes')) return fail(403);
          if ((body.action === 'restore' || body.recovery) && !isUuid(body.recovery)) return fail(422);
        } else {
          if (!body.binding) return fail(403);
          autosave = body.action === 'autosave';
          if (!autosave && !['save', 'publish', 'preview', 'reconcile'].includes(body.action)) return fail(422);
          const payload = fields(body);
          const binding = await deposit(db, cid, eid, body.csrf, body.binding, payload);
          held = true;
          // The browser may have signed in again, even as another account.
          // Only the original form binding authorizes the deposit above.
          if (body.csrf !== csrf) return fail(401);
          submission = { binding, payload, action: body.action };
        }
      }
      actor = await sessions.use(req, autosave || req.query.continued === '1' ? 'background' : undefined);
      if (!actor || !csrf) return fail(401);
      if (!actor.id) throw new AuthorizationRequired();
      const owner = actor.id;
      if (!cid) {
        const drafts = await listDrafts(db, owner);
        return res.send(templates.render('drafts.njk', { ...context, signedIn: true, drafts }));
      }
      const target = { owner, cid, eid };
      if (deleting) {
        const { item, entry } = await sessions.write(actor, 'ordinary', client => lockTarget(client, target, levels.manage));
        if (!post) {
          return res.send(templates.render('delete.njk', {
            ...context, signedIn: true, path, csrf, cancel, entry, item, recent: actor.recent,
          }));
        }
        if (!actor.recent) throw new ConfirmationRequired();
        if (req.body.action === 'confirm') return res.redirect(303, path);
        await sessions.privileged(actor, (client, authority, recheck) =>
          deleteEntry(client, target, item, authority, req.body.revision, recheck, withdraw));
        return res.redirect(303, collection);
      }
      if (post && !submission && !transfer) {
        await sessions.write(actor, 'ordinary', client => selectVersion(client, target, req.body));
        return res.redirect(303, req.body.action === 'discard' && !req.body.recovery ? cancel : path);
      }
      const preview = submission?.action === 'preview';
      let invalid: string | undefined;
      function checkFields(payload: Fields) {
        try { validateEntry(payload); } catch (error) {
          if (!(error instanceof InvalidField)) throw error;
          invalid = error.field;
        }
      }
      if (submission && submission.binding.owner_id !== owner) return fail(403);
      if (submission && !preview) {
        const { binding, payload } = submission;
        if (autosave) {
          const next = await sessions.write(actor, 'ordinary', async client => {
            const { saved } = await saveDraft(client, target, binding, payload);
            const bindingToken = await issueForm(client, target, csrf, saved.base_revision, saved);
            return { binding: bindingToken, draft: saved.id, revision: saved.revision };
          });
          return res.json(next);
        }
        const { saved, item } = await sessions.write(actor, 'ordinary',
          client => saveDraft(client, target, binding, payload, submission.action === 'reconcile'));
        if (submission.action !== 'publish') return res.redirect(303, path);
        checkFields(saved.payload);
        if (!invalid) {
          const id = await sessions.write(actor, item.require_site_grant ? 'site' : 'ordinary',
            (client, authority, recheck) => publish(client, target, saved, item, authority, recheck));
          return res.redirect(303, collection + '/entries/' + id);
        }
      }
      const editor = await sessions.write(actor, 'ordinary', async client => {
        const { item, draft, entry } = await lockTarget(client, target);
        if (submission && preview) {
          const prior = submission.binding;
          checkRevision(prior, draft, entry);
          await client.query('DELETE FROM draft_recoveries WHERE id=$1', [prior.id]);
          checkFields(submission.payload);
        }
        const binding = await issueForm(client, target, csrf, entry?.revision ?? null, draft);
        const payload = submission && preview ? submission.payload : draft?.payload ?? fields(entry ?? {});
        if (transfer) {
          const value = passage(await translation(client, cid, req.body.tool, req.body, owner));
          payload.signtext = [payload.signtext, value].filter(Boolean).join(' ');
          if (payload.signtext.length > limits.signtext) throw new AdminError(422);
        }
        const copies = await recoveries(client, target);
        const stale = draft && draft.base_revision !== (entry?.revision ?? null);
        const changed = stale || copies.some(copy => copy.base_revision !== (entry?.revision ?? null));
        return { item, draft, binding, payload, base: entry?.revision, copies, stale, changed };
      });
      const images = [];
      if (preview && !invalid) {
        for (const field of ['sign', 'signtext'] as const) {
          const value = editor.payload[field];
          if (value) images.push({ field, value, data: (await render(field, value, 'svg'))?.toString('base64') });
        }
      }
      res.status(invalid ? 422 : 200).send(templates.render('writer.njk', {
        ...context, ...editor, root: collection, path, limits, csrf, signedIn: true, cancel, eid, images, preview, transfer, invalid,
      }));
    } catch (error) {
      if (actor && error instanceof ConfirmationRequired) return start(res, path, 'step-up', actor.sessionId);
      if (!autosave && error instanceof AuthorizationRequired && actor && req.query.continued !== '1') {
        return start(res, path, 'continue', actor.sessionId);
      }
      if (error instanceof SessionEnded || error instanceof AuthorizationRequired) return fail(401);
      fail(error instanceof AdminError ? error.status : 503);
    }
  });
  return routes;
}
