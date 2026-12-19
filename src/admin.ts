import { localized, memberPage, pageContext, signInLink, switchLocale } from './browse-paths.js';
import { Router, urlencoded } from 'express';
import nunjucks from 'nunjucks';
import type { Pool } from 'pg';
import {
  type CollectionPolicySnapshot, requireLevel, AdminError, icons, kinds, loadPolicy, inspectBuild,
} from './administration.js';
import { collectionCreation, recoverAdministration } from './collection-setup.js';
import type { EntryStorage } from './media-publication.js';
import { submitSettings, settingsReview } from './collection-settings.js';
import type { Login } from './login.js';
import { eligibleName } from './partner-lookup.js';
import { inspectMembers, selectAccount } from './member-directory.js';
import { grantReview, proposeGrant } from './grant-review.js';
import { isUuid } from './collections.js';
import { languages, locales, uiContext } from './catalogs/v1/index.js';
import { parseCookie } from 'cookie';
import { cookie, type Challenge } from './auth.js';
import { levels, roles } from './policy.js';
import { digest, interactive, AuthorizationRequired, ConfirmationRequired, SessionEnded, type SessionStore } from './session-store.js';

const templates = nunjucks.configure('views', { autoescape: true, throwOnUndefined: true });

const mediaNotice = '__Host-signpuddle-publication';
const grantNotice = '__Host-signpuddle-grant';

function validFields(form: Record<string, unknown>) {
  return Object.values(form).every(value => typeof value === 'string' && !value.includes('\0'));
}

function validConfirmation(form: Record<string, unknown>, actions: string[]) {
  return typeof form.action === 'string' && actions.includes(form.action) && typeof form.review === 'string' &&
    Object.keys(form).every(key => ['csrf', 'action', 'review'].includes(key));
}

function noticeMarker(session: string, destination: string, action: string) {
  return digest(['notice', session, destination, action].join(':')).toString('base64url');
}

type Registration = { origin: string } & Partial<Pick<Login, 'issuer' | 'isNexus' | 'lookup'>>;

export function administration(db: Pool, login: Registration, sessions: SessionStore, start: Challenge, storage: EntryStorage) {
  const routes = Router({ caseSensitive: true, strict: true });
  const parse = urlencoded({ extended: false, limit: '32kb' });
  const paths = ['/:locale/collections/new', '/:locale/collections/:cid/recover',
    '/:locale/collections/:cid/admin', '/:locale/collections/:cid/admin/members',
    '/:locale/collections/:cid/admin/settings/:settingsId',
    '/:locale/collections/:cid/admin/reviews/:reviewId'];
  routes.all(paths, (req, res, next) => {
    const locale = locales.find(tag => tag === req.params.locale);
    if (!locale || !['GET', 'HEAD', 'POST'].includes(req.method)) return next('route');
    res.locals.locale = locale;
    res.set('Cache-Control', 'private, no-store');
    res.set('Referrer-Policy', 'same-origin');
    res.set('Content-Security-Policy', "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self' " + (login.issuer ?? ''));
    parse(req, res, error => {
      if (!error) return next();
      const context = uiContext(locale);
      const large = error.status === 413;
      const message = large ? context.t.formTooLarge : context.t.invalidCollection;
      res.status(large ? 413 : 422).send(templates.render('error.njk', { ...context, message }));
    });
  }, async (req, res) => {
    const locale = res.locals.locale;
    const cid = req.params.cid as string | undefined;
    const reviewId = req.params.reviewId as string | undefined;
    const settingsId = req.params.settingsId as string | undefined;
    const members = req.path.endsWith('/members');
    const recover = req.path.endsWith('/recover');
    const settings = !!cid && !recover;
    const context = pageContext(locale, true);
    const { links, t } = context;
    const write = req.method === 'POST';
    const selection = !cid && !write ? req.query.recover : undefined;
    const recoveryPath = typeof selection === 'string' && isUuid(selection) && Object.keys(req.query).length === 1
      ? links.recover(selection) : undefined;
    const path = !cid ? recoveryPath ?? links.newCollection : reviewId ? links.grantReview(cid, reviewId)
      : settingsId ? links.settingsReview(cid, settingsId) : recover ? links.recover(cid) : links.admin(cid);
    const csrf = sessions.csrfToken(req);
    const fail = (status: number, conflict?: AdminError['conflict'], retryReview?: string) => {
      const messages: Record<number, string> = {
        401: t.signInRequired, 403: t.forbidden, 404: t.missing,
        409: t[conflict ?? 'conflict'], 422: members || reviewId ? t.invalidGrant : t.invalidCollection,
      };
      const message = messages[status] ?? t.unavailable;
      const checkBuild = write && cid && path === links.admin(cid) && req.body?.action === 'refresh' &&
        (status === 409 || status === 503);
      res.status(status).send(templates.render('error.njk', {
        ...context, message,
        recovery: checkBuild ? path + '#downloads' : retryReview ?? (recover && status === 404 ? links.newCollection + '#recover'
          : recover && [409, 422, 503].includes(status) ? './recover'
          : !cid && status === 503 ? path
          : settingsId && cid ? (status === 409 ? links.admin(cid) : [503, 422].includes(status) ? path : undefined)
          : reviewId && (status === 503 || status === 422) ? path
          : members && cid && status === 422 ? links.members(cid) : undefined),
        recoveryLabel: checkBuild ? t.checkBuild : !settings ? (status === 404 ? t.recoverById : t.tryAgain)
          : settingsId || (retryReview && !members) ? t.tryAgain : retryReview || reviewId ? t.reviewGrant : t.members,
        signIn: status === 401 && '/auth/sign-in',
      }));
    };
    if ((settingsId && !isUuid(settingsId)) || (cid && !isUuid(cid)) || (reviewId && !isUuid(reviewId))) return fail(404);
    if (write && (!csrf || req.body?.csrf !== csrf || req.get('origin') !== login.origin)) return fail(403);
    const switchesFor = (destination: string) => locales.map(tag => ({
      tag, name: languages[tag], href: switchLocale({ locale, path: destination }, tag),
    }));
    const showReview = (result: object, status: number, destination: string) =>
      res.status(status).send(templates.render('grant-review.njk', {
        ...context, ...result, roles, csrf, path, local: !login.issuer, switches: switchesFor(destination),
        feedback: status === 409 ? t.staleGrant : status === 422 ? t.invalidGrant : undefined,
      }));
    const continued = !write && req.query.continued === '1';
    const editor = settings && !members && !reviewId;
    if (editor && Object.keys(req.query).some(key => key !== 'continued' || !continued)) return fail(422);
    let actor;
    try {
      actor = await sessions.use(req, continued ? 'background' : undefined);
    } catch {
      return fail(503);
    }
    if (!actor) return fail(401);
    try {
      const searching = members && write && req.body.action === 'search';
      if (searching && (!login.lookup || !validFields(req.body) || typeof req.body.query !== 'string' ||
          Object.keys(req.body).some(key => !['action', 'csrf', 'query', 'page'].includes(key)))) return fail(422);
      if (members && cid && write && !searching) {
        const { action, member: input, level, revision, page: requestedPage } = req.body;
        const { page, member } = memberPage({ member: input, page: requestedPage });
        if (action === 'select') {
          if (!member || !validFields(req.body) || !isUuid(req.body.choice) ||
              Object.keys(req.body).some(key => !['csrf', 'action', 'member', 'choice', 'page'].includes(key))) return fail(422);
          if (!actor.id) throw new AuthorizationRequired();
          const subject = await selectAccount(db, sessions, actor, cid, req.body.choice, member);
          return res.redirect(303, links.members(cid, page, subject));
        }
        if (action !== 'review' || !member || typeof level !== 'string' || !/^[0-5]$/.test(level) ||
            typeof revision !== 'string' || !/^[1-9]\d{0,9}$/.test(revision) || Number(revision) > 2147483647 ||
            Object.keys(req.body).some(key => !['csrf', 'action', 'member', 'level', 'revision', 'page'].includes(key))) return fail(422);
        const result = await proposeGrant(db, sessions, actor, cid, { member, level: Number(level), revision, page },
          login.issuer ? 'oidc' : 'local');
        if ('challenge' in result) {
          const review = links.grantReview(cid, result.id);
          return result.challenge ? start(res, review, result.challenge, actor.sessionId) : fail(503, undefined, review);
        }
        if (result.id) return res.redirect(303, links.grantReview(cid, result.id));
        return showReview(result, result.stale ? 409 : 422, links.members(cid, page, member));
      }
      if (!cid || recover) {
        const showSetup = (status: number, fields: object = {}) =>
          res.status(status).send(templates.render('collection-setup.njk', {
            ...context, csrf, path, cid, roles, levels, kinds, icons, switches: switchesFor(path), ...fields,
          }));
        if (selection !== undefined && !recoveryPath) {
          const correction = typeof selection === 'string' && /^[a-z0-9-]{1,36}$/i.test(selection) ? selection : '';
          return showSetup(422, { correction, selectionError: true });
        }
        if (!recoveryPath && Object.keys(req.query).some(key => key !== 'continued' || !continued)) return fail(422);
        if (recoveryPath || (!actor.recent && (cid || !write || !req.body.review))) {
          if (!actor.id) throw new AuthorizationRequired();
          if (!await sessions.canCreateAndRecover(actor)) return fail(cid ? 404 : 403);
          if (recoveryPath) return res.redirect(recoveryPath);
          if (write) throw new ConfirmationRequired();
          return showSetup(200);
        }
        if (cid) {
          if (!actor.id) throw new AuthorizationRequired();
          if (write && !validConfirmation(req.body, ['recover'])) return fail(422);
          const review = await recoverAdministration(db, sessions, actor, cid, write ? req.body.review : undefined);
          return write ? res.redirect(303, links.collection(cid)) : showSetup(200, { review });
        }
        if (write && !validFields(req.body)) return fail(422);
        const result = await collectionCreation(db, sessions, actor, login.issuer ? 'oidc' : 'local', write ? req.body : undefined);
        if (result.id !== undefined) return res.redirect(303, links.collection(result.id));
        return showSetup(result.status, {
          ...result, feedback: result.status === 409 ? t.confirmCreation : result.status === 422 ? t.invalidCollection : undefined,
        });
      }
      const mode = login.issuer ? 'oidc' : 'local';
      const correct = ({ item, fields, status }: { item: CollectionPolicySnapshot; fields: Record<string, string>; status: number }) =>
        res.status(status).send(templates.render('admin.njk', {
          ...context, csrf, recent: true, roles, levels, kinds, icons, switches: switchesFor(path), path: links.admin(cid), cid,
          item, correction: fields, stale: status === 409, revision: item.policy_revision,
          feedback: status === 409 ? t.staleSettings : status === 422
            ? fields.action === 'alphabet' ? t.invalidMapping : t.invalidCollection
            : t.resumeSettings,
        }));
      if (write && editor && !settingsId) {
        if (!req.body.action && !actor.recent) throw new ConfirmationRequired();
        if (!validFields(req.body) || !/^[1-9]\d{0,9}$/.test(req.body.revision)) return fail(422);
        const result = await submitSettings(storage, sessions, actor, mode, cid, req.body);
        if ('status' in result) return correct(result);
        if ('challenge' in result) {
          const retry = links.settingsReview(cid, result.id);
          return result.challenge ? start(res, retry, result.challenge, actor.sessionId) : fail(503, undefined, retry);
        }
        if (req.body.action === 'refresh') return res.redirect(303, links.admin(cid) + '#downloads');
        if (req.body.action === 'alphabet') return res.redirect(303, links.admin(cid) + '#alphabet');
        return res.redirect(303, result.id ? links.settingsReview(cid, result.id) : links.collection(cid));
      }
      if (!actor.id && !write && !settingsId) return fail(401);
      if (!actor.id) throw new AuthorizationRequired();
      if (settingsId) {
        if (write && !validConfirmation(req.body, ['confirm', 'cancel', 'edit'])) return fail(422);
        const result = await settingsReview(storage, sessions, actor, cid, settingsId, mode, write ? req.body : undefined);
        if ('status' in result) return correct(result);
        if (!write) return res.send(templates.render('settings-review.njk', {
          ...context, ...result, csrf, roles, path, switches: switchesFor(path),
        }));
        if (req.body.action === 'cancel') return res.redirect(303, links.admin(cid));
        if (result.edit) return res.redirect(303, links.settingsReview(cid, result.edit));
        if (result.mediaPending) {
          const destination = links.admin(cid);
          res.cookie(mediaNotice, noticeMarker(actor.sessionId, destination, 'media'), { ...cookie, maxAge: 60_000 });
          return res.redirect(303, destination);
        }
        return res.redirect(303, result.next ? links.collection(cid) : localized(locale, '/'));
      }
      if (reviewId) {
        if (write && !validConfirmation(req.body, ['confirm', 'cancel'])) return fail(422);
        const result = await grantReview(db, sessions, actor, cid, reviewId, write ? req.body : undefined);
        if (write && !result.stale) {
          const destination = links.members(cid, result.proposal.page, result.person.account);
          res.cookie(grantNotice, noticeMarker(actor.sessionId, destination, req.body.action), { ...cookie, maxAge: 60_000 });
          return res.redirect(303, destination);
        }
        return showReview(result, result.stale ? 409 : 200, path);
      }
      if (searching && !actor.recent) throw new ConfirmationRequired();
      if (members && actor.recent) {
        const { page, member, invalid, correction } = memberPage(searching ? { page: req.body.page } : req.query);
        if (searching && invalid) return fail(422);
        const query: string | undefined = searching ? req.body.query.trim() : undefined;
        const inspect = interactive(req) && !['cross-site', 'same-site'].includes(req.get('sec-fetch-site') ?? '');
        const result = await inspectMembers(db, sessions, actor, cid, page, { member, query, inspect });
        const destination = links.members(cid, page, result.selected?.account);
        const marker = parseCookie(req.headers.cookie ?? '')[grantNotice];
        const notice = marker && (marker === noticeMarker(actor.sessionId, destination, 'confirm') ? t.grantUpdated
          : marker === noticeMarker(actor.sessionId, destination, 'cancel') ? t.grantCancelled : undefined);
        if (notice) res.clearCookie(grantNotice, cookie);
        const failure = 'failure' in result ? result.failure : undefined;
        if (failure?.retry) res.set('Retry-After', failure.retry);
        const warning = failure && {
          401: t.lookupExpired, 403: t.lookupDenied, 404: t.lookupMissing,
          422: searching ? t.lookupInvalid : t.lookupPlace,
          429: t.lookupWait.replace('{seconds}', failure.retry ?? ''), 503: t.lookupUnavailable,
        }[failure.status];
        res.status(invalid ? 422 : searching && failure ? failure.status : 200).send(templates.render('members.njk', {
          ...context, ...result, cid, roles, csrf, notice, local: !login.issuer, switches: switchesFor(destination),
          lookup: !!login.lookup, query: eligibleName(query) ? query : '', warning,
          retry: failure?.status === 503 && destination, reauthorize: failure?.status === 401 && signInLink(links.collection(cid)),
          privileges: (login.isNexus || login.lookup) && login.issuer + localized(locale, '/admin/grants'),
          onPage: result.members.some(person => person.account === member),
          page, invalid, correction: result.selected ? '' : correction, missing: member !== undefined && !result.selected,
        }));
        return;
      }
      const previous = await loadPolicy(db, cid, actor.id, !write && actor.recent);
      if (!previous) return fail(404);
      requireLevel(previous, members ? levels.admin : levels.manage);
      const { item, build } = storage.store && previous.public_level && actor.recent
        ? await inspectBuild(sessions, actor, previous) : { item: previous, build: undefined };
      const pending = parseCookie(req.headers.cookie ?? '')[mediaNotice] === noticeMarker(actor.sessionId, path, 'media');
      if (pending) res.clearCookie(mediaNotice, cookie);
      res.send(templates.render('admin.njk', {
        feedback: pending && t.mediaPending,
        ...context, csrf, recent: actor.recent, roles, levels, kinds, icons, switches: switchesFor(path),
        item, path, cid, build, revision: item.policy_revision,
      }));
    } catch (error) {
      if (error instanceof ConfirmationRequired) {
        if (!write && !reviewId && !settingsId) return res.redirect(path);
        return start(res, path, 'step-up', actor.sessionId);
      }
      if (error instanceof AuthorizationRequired) {
        if (continued) return fail(401);
        return start(res, path, 'continue', actor.sessionId);
      }
      if (error instanceof SessionEnded) return fail(401);
      if (error instanceof AdminError) return fail(error.status, error.conflict);
      fail(503);
    }
  });
  return routes;
}
