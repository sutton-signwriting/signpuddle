import { toolFor, toolPage, searchForm, pageContext, signInLink, switchLocale } from './browse-paths.js';
import { translation, TranslationCorrection } from './translation.js';
import { Router, urlencoded } from 'express';
import { rateLimit } from 'express-rate-limit';
import nunjucks from 'nunjucks';
import type { Pool } from 'pg';
import { reassignment } from './reassignment.js';
import type { EntryStorage } from './media-publication.js';
import { AdminError } from './administration.js';
import { markDeleted, markReassigned, showReassigned, type Challenge } from './auth.js';
import { languages, locales, timestampFor, uiContext } from './catalogs/v1/index.js';
import { entryTopic, isUuid, topicLimit } from './collections.js';
import { preflightCollection, writeCollection } from './write-auth.js';
import { displayTerms } from './entries.js';
import { InvalidField, deleteEntry, entryTerms, publish, validateEntry } from './publication.js';
import { render } from './render.js';
import {
  type Binding, type Fields, checkComparison, compareDraft, deposit, editorFields, fields, issueForm, limits, publishedFields,
  listDrafts, lockPublishedEntry, prepareTarget, recoveries, selectVersion, saveDraft, writerRole,
} from './drafts.js';
import { AuthorizationRequired, ConfirmationRequired, SessionEnded, type SessionStore } from './session-store.js';

const writerActions = ['save', 'publish', 'preview'];
const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });

// A native option collapses whitespace. Keep exact historical names
// distinguishable in the chooser and review without changing the stored name.
function ownerLabel(name: string) {
  return JSON.stringify(name).slice(1, -1).replaceAll('␠', '\\u2420')
    .replace(/ {2,}|^ | $/g, spaces => '␠'.repeat(spaces.length))
    .replace(/[^\S ]/gu, space => '\\u' + space.charCodeAt(0).toString(16).padStart(4, '0'));
}

// Only identifiers and valid choices may travel through a retry. The comparison
// POST checks access and all three revisions again before displaying content.
function comparisonRetry(form: Record<string, string>) {
  const { csrf, draft, revision, base, draftBase } = form;
  if (!isUuid(draft) || ![revision, base, draftBase].every(value => /^[1-9]\d{0,9}$/.test(value))) return;
  const retry: Record<string, string> = { csrf, draft, revision, base, draftBase };
  for (const field of editorFields) {
    const key = 'keep-' + field;
    if (form[key] === 'published' || form[key] === 'draft') retry[key] = form[key];
  }
  return retry;
}

async function previewImages(payload: Pick<Fields, 'sign' | 'signtext'>) {
  const images = [];
  for (const field of ['sign', 'signtext'] as const) {
    const value = payload[field];
    if (value) images.push({ field, value, data: (await render(field, value, 'svg'))?.toString('base64') });
  }
  return images;
}

export function writing(db: Pool, login: { origin: string; issuer?: string }, sessions: SessionStore, start: Challenge, storage: EntryStorage) {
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
  routes.all(['/:locale/drafts', '/:locale/collections/:cid/reassign', root + '/new', root + '/:eid/edit', root + '/:eid/delete', root + '/:eid/reassign'], (req, res, next) => {
    const locale = locales.find(tag => tag === req.params.locale);
    if (!locale || !['GET', 'HEAD', 'POST'].includes(req.method)) return next('route');
    res.locals.locale = locale;
    res.set('Cache-Control', 'private, no-store');
    res.set('Referrer-Policy', 'same-origin');
    res.set('Content-Security-Policy', "default-src 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'self' " + (login.issuer ?? ''));
    throttle(req, res, next);
  }, async (req, res) => {
    const locale = res.locals.locale;
    const context = pageContext(locale, true);
    const { links, t } = context;
    const cid = req.params.cid as string | undefined;
    const eid = (req.params.eid as string | undefined) ?? null;
    const assigning = req.path.endsWith('/reassign');
    const bulk = assigning && !eid;
    const deleting = req.path.endsWith('/delete');
    const path = !cid ? links.drafts : assigning ? links.reassign(cid, eid ?? undefined)
      : !eid ? links.newEntry(cid) : deleting ? links.delete(cid, eid) : links.edit(cid, eid);
    const post = req.method === 'POST';
    const csrf = sessions.csrfToken(req);
    let held = false;
    let comparison: 'compare' | 'reconcile' | undefined;
    const fail = (status: number) => {
      const messages: Record<number, string> = {
        401: t.writerLogin, 403: t.forbidden, 404: t.missing, 409: bulk ? t.contributionConflict : assigning ? t.assignmentConflict : t.draftConflict,
        413: t.formTooLarge, 422: assigning ? t.invalidRecipient : comparison ? t.chooseFields : t.invalidEntry,
      };
      if (deleting && cid && eid && [409, 413, 422, 503].includes(status)) {
        const conflict = status === 409;
        const message = conflict ? t.deleteConflict : status === 422 ? t.deleteInvalid : messages[status] ?? t.unavailable;
        return res.status(status).send(templates.render('error.njk', {
          ...context, message, recovery: conflict ? links.entry(cid, eid) : path,
          recoveryLabel: conflict ? t.currentEntry : t.reviewDeletion,
        }));
      }
      const recovery = assigning && [409, 422, 503].includes(status) && path;
      const retryAccount = recovery && post &&
        csrf && req.body?.csrf === csrf && isUuid(req.body.account) && req.body.account;
      res.status(status).send(templates.render('error.njk', {
        ...context, message: messages[status] ?? t.unavailable, signIn: status === 401 && signInLink(path),
        comparisonRetry: comparison && [422, 503].includes(status) && comparisonRetry(req.body),
        recovery, recoveryLabel: bulk ? t.reassignContributions : t.reassignEntry,
        assignmentRetry: retryAccount && { account: retryAccount, csrf, contributor: bulk && req.body.contributor },
        held, retry: !assigning && !deleting && (status === 409 || (held && [403, 503].includes(status)) ||
          (comparison && [422, 503].includes(status))) && path,
      }));
    };
    if ((cid && !isUuid(cid)) || (eid && !isUuid(eid))) return fail(404);
    let actor;
    let autosave = false;
    let transfer = false;
    try {
      let invalidTopic: string | undefined;
      let submission: { binding: Binding; action: string } | undefined;
      if (post) {
        if (!cid || req.get('origin') !== login.origin) return fail(403);
        await new Promise<void>((resolve, reject) => parse(req, res, error =>
          error ? reject(new AdminError(error.status === 413 ? 413 : 422)) : resolve()));
        const body = req.body;
        if (!body || Object.values(body).some(value => typeof value !== 'string') ||
            !body.csrf) return fail(403);
        if (assigning) {
          if (body.csrf !== csrf) return fail(403);
          if (!['confirm', 'review', 'reassign'].includes(body.action) ||
              (body.action === 'reassign' && !body.review)) return fail(422);
        } else if (deleting) {
          if (body.csrf !== csrf) return fail(403);
          if (body.action !== 'confirm' && (body.action !== 'delete' || body.confirm !== 'yes' ||
              !/^[1-9]\d{0,9}$/.test(body.revision))) return fail(422);
        } else if (!eid && body.action === 'transfer') {
          if (body.csrf !== csrf) return fail(403);
          if (toolFor(body.tool)?.kind !== 'translation') return fail(422);
          transfer = true;
        } else if (body.action === 'reconcile' || body.action === 'compare') {
          if (body.csrf !== csrf) return fail(403);
          comparison = body.action;
        } else if (body.action === 'restore' || body.action === 'discard') {
          if (body.csrf !== csrf || (body.action === 'discard' && body.confirm !== 'yes')) return fail(403);
          if ((body.action === 'restore' || body.recovery) && !isUuid(body.recovery)) return fail(422);
        } else {
          if (!body.binding) return fail(403);
          autosave = body.action === 'autosave';
          if (!autosave && body.action !== 'language' && !writerActions.includes(body.action)) return fail(422);
          const payload = fields(body);
          if (eid && body.editCredit !== undefined) {
            if (body.editCredit.length > limits.attribution || body.editCredit.includes('\0')) return fail(422);
            payload.editCredit = body.editCredit;
          }
          if (body.topic !== undefined) {
            payload.topic = entryTopic(body.topic);
            if (payload.topic === undefined) {
              // Leave the binding usable for a corrected autosave. Ordinary forms
              // use preview authorization and redisplay the invalid value only here.
              if (autosave) return res.status(422).json({ invalid: 'topic' });
              invalidTopic = body.topic.replaceAll('\0', '');
              // Keep correctable input through a challenge, within the same field limit.
              if (invalidTopic && invalidTopic.length <= topicLimit) payload.topic = invalidTopic;
            }
          }
          const binding = await deposit(db, cid, eid, body.csrf, body.binding, payload);
          held = true;
          // The browser may have signed in again, even as another account.
          // Only the original form binding authorizes the deposit above.
          if (body.csrf !== csrf) return fail(401);
          submission = { binding, action: body.action };
        }
      }
      actor = await sessions.use(req, autosave || req.query.continued === '1' ? 'background' : undefined);
      if (!actor || !csrf) return fail(401);
      if (!actor.id) throw new AuthorizationRequired();
      const owner = actor.id;
      const switches = locales.map(tag => ({ tag, name: languages[tag], href: switchLocale({ locale, path }, tag) }));
      const timestamp = timestampFor(locale);
      if (!cid) {
        const drafts = await sessions.write(actor, 'ordinary', client => listDrafts(client, owner));
        return res.send(templates.render('drafts.njk', { ...context, drafts, switches, timestamp }));
      }
      const target = { owner, cid, eid, ownerRevision: submission?.binding.owner_revision };
      const collection = links.collection(cid);
      const cancel = eid ? links.entry(cid, eid) : collection;
      if (assigning) {
        const result = await reassignment(db, sessions, actor, target, req.body);
        if (typeof result === 'number') {
          markReassigned(res, actor.sessionId, eid ?? path, result);
          return res.redirect(303, eid ? cancel : path);
        }
        const status = 'staleContributor' in result && result.staleContributor ? 409
          : 'invalid' in result && result.invalid ? 422 : 200;
        return res.status(status).send(templates.render('reassign.njk', {
          ...context, ...result, path, csrf, cancel, switches, bulk, ownerLabel,
          completed: bulk && !post && result.item && showReassigned(res, actor.sessionId, path),
        }));
      }
      if (deleting) {
        const { item, prepared: entry } = await preflightCollection(sessions, actor, target, 'manage', lockPublishedEntry);
        if (!post) {
          return res.send(templates.render('delete.njk', {
            ...context, path, csrf, cancel, switches, item, recent: actor.recent,
            payload: entry, meaning: displayTerms(entry.terms, locale), images: await previewImages(entry),
          }));
        }
        if (!actor.recent) throw new ConfirmationRequired();
        if (req.body.action === 'confirm') return res.redirect(303, path);
        await deleteEntry(sessions, actor, target, item, req.body.revision, storage);
        markDeleted(res, actor.sessionId, cid);
        return res.redirect(303, collection);
      }
      if (post && !submission && !transfer && comparison !== 'compare') {
        await selectVersion(sessions, actor, target, req.body);
        return res.redirect(303, req.body.action === 'discard' && !req.body.recovery ? cancel : path);
      }
      // A language switch may repeat validation for feedback, never a save or publication.
      const switching = submission?.action === 'language';
      const redisplay = switching || submission?.action === 'preview' || invalidTopic !== undefined;
      const attempt = switching && writerActions.includes(req.body.attempt)
        ? req.body.attempt : submission?.action;
      let invalid: string | undefined;
      let feedback: string | undefined;
      function checkFields(payload: Fields) {
        try { return validateEntry(payload); } catch (error) {
          if (!(error instanceof InvalidField)) throw error;
          invalid = error.field;
          feedback = t[error.messageKey];
        }
      }
      if (submission && submission.binding.owner_id !== owner) return fail(403);
      if (submission && !redisplay) {
        const { saved, item, token } = await saveDraft(sessions, actor, target, submission.binding, autosave ? csrf : undefined);
        if (autosave) return res.json({ binding: token, draft: saved.id, revision: saved.revision, topic: saved.payload.topic });
        if (submission.action !== 'publish') return res.redirect(303, path);
        checkFields(saved.payload);
        if (!invalid) {
          const id = await publish(sessions, actor, target, saved, item);
          return res.redirect(303, links.entry(cid, id));
        }
      }
      const editor = await writeCollection(sessions, actor, {
        target, role: writerRole(target),
        async prepare({ db }) {
          const prepared = await prepareTarget(db, target, redisplay ? submission?.binding : undefined);
          if (comparison) checkComparison(req.body, prepared.draft, prepared.entry);
          return prepared;
        },
        async commit({ db, item, prepared: { draft, entry, copy } }) {
          let terms;
          if (copy) {
            await db.query('DELETE FROM draft_recoveries WHERE id=$1', [copy.id]);
            if (invalidTopic !== undefined) {
              invalid = 'topic';
              feedback = t.invalidTopic;
              copy.payload.topic = invalidTopic;
            } else if (attempt === 'preview' || attempt === 'publish') terms = checkFields(copy.payload);
          }
          const stale = draft && entry && draft.base_revision !== entry.revision;
          const binding = !stale && await issueForm(db, target, csrf, entry?.revision ?? null, draft, entry?.term_context);
          const payload = { ...(copy?.payload ?? draft?.payload ?? fields(entry ?? {})) };
          const copies = await recoveries(db, target);
          // As on publication, an omitted topic keeps the Entry topic. An empty one clears it.
          for (const values of [payload, draft?.payload, ...copies.map(version => version.payload)]) {
            if (values) values.topic ??= entry?.topic ?? '';
          }
          if (transfer) {
            const result = await translation(db, cid, req.body.tool, req.body, owner);
            if (!('passage' in result)) throw new AdminError(422);
            payload.signtext = [payload.signtext, result.passage].filter(Boolean).join(' ');
            if (payload.signtext.length > limits.signtext) throw new TranslationCorrection(422, result, req.body);
          }
          const changed = stale || copies.some(copy => copy.base_revision !== (entry?.revision ?? null));
          const saved = draft && !transfer && Object.entries(payload).every(
            ([key, value]) => value === (draft.payload[key as keyof Fields] ?? ''));
          const meaning = terms && displayTerms(await entryTerms(db, eid, terms, copy?.term_context ?? draft?.term_context), locale);
          const comparisonFields = stale ? compareDraft(draft, entry)
            : { published: changed && entry && publishedFields(entry) };
          return { item, draft, binding, payload, saved, meaning, base: entry?.revision, copies, stale, changed, ...comparisonFields };
        },
      });
      const images = attempt === 'preview' && !invalid ? await previewImages(editor.payload) : [];
      res.status(invalid ? 422 : 200).send(templates.render('writer.njk', {
        ...context, ...editor, switches, timestamp, searchForm, root: collection, path, limits, topicLimit, csrf, cancel, eid,
        images, invalid, feedback, attempt, editorFields, choices: comparison ? req.body : {},
      }));
    } catch (error) {
      if (cid && error instanceof TranslationCorrection) {
        const root = links.collection(cid);
        const destination = toolPage(root, error.state.tool)!.path;
        return res.status(error.status).send(templates.render('translate.njk', {
          ...context, ...error.state, root, destination, error: t[error.messageKey], retained: error.retained,
          switches: locales.map(tag => ({ tag, name: languages[tag], href: switchLocale({ locale, path: destination }, tag) })),
        }));
      }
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
