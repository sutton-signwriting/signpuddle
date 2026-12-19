import { randomInt, randomUUID } from 'node:crypto';
import express from 'express';
import { parseCookie } from 'cookie';

const emailInput = '<label>Email <input type="email" name="email"></label>';
const passwordInput = '<label>Password <input type="password" name="password"></label>';

const loginSession = req => parseCookie(req.headers.cookie ?? '')['__Host-login-session'];

// Only Login sees credentials or mail. Each form advances the same pushed
// request, and only consent can release an authorization code.
export function loginInteractions(app, issuer, defaultSubject, approve) {
  const prompts = new Map();
  const mail = [];
  let now = 0;
  const links = new Map();
  const accounts = new Map();
  const matches = new Map();
  app.get('/login', (_req, res) => res.send(
    `<form method="post">${emailInput}${passwordInput}<button>Sign in</button></form>`));
  app.post('/login', express.urlencoded({ extended: false }), (req, res) => {
    const account = accounts.get(req.body.email);
    if (!account || account.password !== req.body.password) return res.sendStatus(403);
    res.cookie('__Host-login-session', randomUUID(), { secure: true, httpOnly: true, sameSite: 'lax' });
    res.send('Signed in');
  });

  app.get('/reset/:token', (req, res) => {
    const reset = links.get(req.params.token);
    if (!reset) return res.sendStatus(422);
    reset(res);
  });

  app.post('/decision/:id', express.urlencoded({ extended: false }), (req, res) => {
    const next = prompts.get(req.params.id);
    if (!next) return res.sendStatus(400);
    prompts.delete(req.params.id);
    next(res, req.body);
  });

  function start(res, params) {
    const initialSession = loginSession(res.req);
    const deadline = now + 600;
    let finished = false;
    const name = '__Host-interaction-' + randomUUID();
    const binding = randomUUID();
    res.cookie(name, binding, { secure: true, httpOnly: true, sameSite: 'lax', maxAge: 600_000 });
    const active = req => !finished && now < deadline && parseCookie(req.headers.cookie ?? '')[name] === binding;
    let current;
    const context = params.signpuddle ? 'Entry ' + params.signpuddle.split(':')[1] + ' · ' + new URL(params.redirect_uri).host : '';

    function prompt(res, fields, next, { reset = false } = {}) {
      if (active(res.req) && loginSession(res.req) !== initialSession) return res.sendStatus(403);
      const standalone = reset && !active(res.req);
      if (params.signpuddle) res.set({
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Content-Security-Policy': "default-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      });
      res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
      const id = randomUUID();
      if (!standalone) {
        prompts.delete(current);
        current = id;
      }
      prompts.set(id, (res, body) => {
        if (standalone) return next(res, body, true);
        if (!active(res.req)) {
          if (reset) return res.status(422).send('<p role="alert">Open your email link again to reset your password.</p>');
          return res.sendStatus(403);
        }
        if (loginSession(res.req) !== initialSession) return res.sendStatus(403);
        if (body.action === 'cancel') {
          finished = true;
          const query = new URLSearchParams({ state: params.state, iss: issuer, error: 'access_denied' });
          return res.redirect(303, params.redirect_uri + '?' + query);
        }
        next(res, body);
      });
      const cancel = '<button name="action" value="cancel" formnovalidate>Cancel</button>';
      res.send(`<form action="/decision/${id}" method="post">${standalone ? '' : context}
        ${fields}${standalone ? '' : cancel}</form>`);
    }

    function consent(res, sub) {
      prompt(res, '<button>Allow</button>', res => {
        finished = true;
        approve(res, params, sub);
      });
    }

    function offerLinking(res, account) {
      if (!account.deferred.length) return consent(res, account.sub);
      const choices = account.deferred.map((name, i) =>
        `<label><input type="checkbox" name="link${i}">${name}</label>`).join('');
      prompt(res, choices + '<button>Confirm choices</button><button name="action" value="skip">Skip for now</button>',
        (res, body) => {
          if (body.action !== 'skip') {
            account.linked = account.deferred.filter((_, i) => body['link' + i]);
            account.deferred = account.deferred.filter(name => !account.linked.includes(name));
          }
          consent(res, account.sub);
        });
    }

    function register(res) {
      prompt(res, emailInput + passwordInput + '<button>Create account</button>', (res, { email, password }) => {
        const code = String(randomInt(100000, 1000000));
        mail.push({ to: email, text: 'Verification code ' + code });
        function verify(res) {
          prompt(res, '<label>Verification code <input name="code"></label><button>Verify email</button>', (res, body) => {
            if (body.code !== code) return verify(res.status(422));
            if (accounts.has(email)) return res.sendStatus(409);
            const account = { sub: randomUUID(), password, linked: [], deferred: matches.get(email) ?? [] };
            accounts.set(email, account);
            offerLinking(res, account);
          });
        }
        verify(res);
      });
    }

    function signIn(res, account) {
      const error = res.statusCode === 422 ? '<p role="alert">Sign in failed</p>' : '';
      prompt(res, error + emailInput + passwordInput + '<button>Sign in</button>', (res, { email, password }) => {
        if (accounts.get(email) !== account || account.password !== password) {
          return signIn(res.status(422), account);
        }
        consent(res, account.sub);
      });
    }

    function sendLink(res, email) {
      const account = accounts.get(email);
      if (account) {
        links.delete(account.token);
        const token = randomUUID();
        account.token = token;
        mail.push({ to: email, text: issuer + '/reset/' + token });
        const expires = now + 1800;
        links.set(token, res => {
          if (now >= expires) return res.sendStatus(422);
          prompt(res, passwordInput + '<button>Reset password</button>', (res, { password }, standalone) => {
            if (!links.delete(token) || now >= expires) return res.sendStatus(422);
            account.password = password;
            const status = '<p role="status">Password reset</p>';
            if (standalone) return res.send(status + '<a href="/login">Sign in</a>');
            prompt(res, status + '<button>Sign in</button>', res => signIn(res, account));
          }, { reset: true });
        });
      }
      prompt(res, '<p role="status">Check your email</p><button name="action" value="resend">Resend link</button><button>Sign in</button>',
        (res, body) => body.action === 'resend' ? sendLink(res, email) : begin(res));
    }

    function begin(res) {
      prompt(res, `<button>Continue</button><button name="action" value="register">Create account</button>
        <button name="action" value="recover">Request a password reset</button>`, (res, body) => {
        if (body.action === 'register') return register(res);
        if (body.action === 'recover') {
          return prompt(res, emailInput + '<button>Request a password reset</button>', (res, { email }) => sendLink(res, email));
        }
        consent(res, defaultSubject);
      });
    }
    begin(res);
  }

  return { start, mail, accounts, matches, advance(seconds) { now += seconds; } };
}
