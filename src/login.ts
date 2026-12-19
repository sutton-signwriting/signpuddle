import { partnerLookup } from './partner-lookup.js';
import { createHash } from 'node:crypto';
import { partnerKey } from './credentials.js';
import { isUuid } from './collections.js';
import { createRemoteJWKSet, customFetch, errors } from 'jose';
import * as oidc from 'openid-client';

const nexus = new Map([
  ['https://www.signpuddle.org', { issuer: 'https://login.signwriting.org', clientId: 'signpuddle-www', logoutPort: 3200 }],
  ['https://signpuddle.org', { issuer: 'https://login.signwriting.org', clientId: 'signpuddle', logoutPort: 3200 }],
  ['https://test.signpuddle.org', { issuer: 'https://login-test.signwriting.org', clientId: 'signpuddle-test', logoutPort: 3201 }],
]);

export function httpsOrigin(value: string | undefined): value is string {
  return !!value && value.startsWith('https://') && URL.canParse(value) && new URL(value).origin === value;
}

function nexusHost(origin: string) {
  return nexus.has('https://' + new URL(origin).hostname.replace(/\.+$/, ''));
}

export function localOrigin(env: NodeJS.ProcessEnv) {
  if (env.AUTH_MODE === undefined || env.AUTH_MODE === 'oidc') return;
  if (env.AUTH_MODE !== 'local') throw Error('Invalid AUTH_MODE');
  const origin = env.SIGNPUDDLE_ORIGIN;
  if (!httpsOrigin(origin) || nexusHost(origin)) {
    throw Error('Local accounts require an independent HTTPS origin');
  }
  return origin;
}

export function stagingAccess(env: NodeJS.ProcessEnv) {
  const { CF_ACCESS_CLIENT_ID: id, CF_ACCESS_CLIENT_SECRET: secret } = env;
  if (id === undefined && secret === undefined && env.CF_ACCESS_REQUIRED !== '1') return;
  if (env.SIGNPUDDLE_ORIGIN !== 'https://test.signpuddle.org' || !id?.trim() || !secret?.trim() ||
      secret === env.OIDC_CLIENT_SECRET) {
    throw Error('Invalid staging Access configuration');
  }
  return { id, secret };
}

function nexusRegistration(origin: string, env: NodeJS.ProcessEnv) {
  const preset = nexus.get(origin);
  const site = new URL(origin).hostname;
  if (!preset) {
    if (nexusHost(origin) || nexus.has('https://' + env.OIDC_SITE)) throw Error('Invalid Login registration');
    return;
  }
  if ((env.OIDC_SITE ?? site) !== site || (env.OIDC_ISSUER ?? preset.issuer) !== preset.issuer ||
      (env.OIDC_CLIENT_ID ?? preset.clientId) !== preset.clientId) {
    throw Error('Invalid Login registration');
  }
  const logoutPort = Number(env.SIGNPUDDLE_PORT || preset.logoutPort);
  if (!Number.isInteger(logoutPort) || logoutPort < 1 || logoutPort > 65535) throw Error('Invalid Nexus logout port');
  return { ...preset, logoutPort, site };
}

export function activityDestination(env: NodeJS.ProcessEnv) {
  const origin = env.SIGNPUDDLE_ORIGIN;
  const preset = httpsOrigin(origin) && nexusRegistration(origin, env);
  if (!preset) throw Error('Invalid activity registration');
  return { issuer: preset.issuer, site: preset.site };
}

export function configureLogin(env: NodeJS.ProcessEnv) {
  const { SIGNPUDDLE_ORIGIN: origin, OIDC_CLIENT_SECRET: secret } = env;
  if (!env.AUTH_MODE && !origin && !Object.keys(env).some(key => key.startsWith('OIDC_'))) return;
  if (!httpsOrigin(origin) || !secret?.trim()) throw Error('Missing or invalid Login registration');
  const preset = nexusRegistration(origin, env);
  const issuer = env.OIDC_ISSUER ?? preset?.issuer;
  const clientId = env.OIDC_CLIENT_ID ?? preset?.clientId;
  const site = env.OIDC_SITE ?? new URL(origin).hostname;
  if (!httpsOrigin(issuer) || !clientId?.trim() || !site || site !== site.trim() || site === '*') {
    throw Error('Invalid Login registration');
  }
  const access = stagingAccess(env);
  // openid-client also passes this transport to token verification. The
  // back-channel verifier reuses it for its own JWKS cache.
  const request: oidc.CustomFetch | undefined = access && (async (url, options) => {
    if (new URL(url).origin !== issuer) throw Error('Unexpected staging Login endpoint');
    const headers = new Headers(options.headers);
    headers.set('CF-Access-Client-Id', access.id);
    headers.set('CF-Access-Client-Secret', access.secret);
    const body = options.body instanceof Uint8Array ? Buffer.from(options.body) : options.body;
    return fetch(url, { ...options, headers, body, redirect: 'manual' });
  });
  const paired = preset ? site !== 'signpuddle.org'
    : new URL(origin).hostname === '127.0.0.1' && new URL(issuer).hostname === '127.0.0.2';
  const lookup = paired && env.OIDC_PARTNER_LOOKUP === 'true'
    ? partnerLookup(issuer, site, clientId, secret, request) : undefined;
  const allowRenewal = env.OIDC_ALLOW_RENEWAL === 'true';
  const tokenKey = partnerKey(env, allowRenewal);
  if (access && tokenKey?.toString('base64url') === access.secret) throw Error('Invalid staging Access configuration');
  const callback = origin + '/auth/callback';
  const signedOut = origin + '/signed-out';
  let pending: Promise<oidc.Configuration> | undefined;
  const discover = async () => {
    const config = await oidc.discovery(new URL(issuer), clientId, {
      site, token_endpoint_auth_method: 'client_secret_basic', redirect_uris: [callback], post_logout_redirect_uris: [signedOut],
      id_token_signed_response_alg: 'RS256', require_auth_time: true, [oidc.clockTolerance]: 0,
    }, oidc.ClientSecretBasic(secret), { [oidc.customFetch]: request, timeout: 5, execute: [oidc.enableNonRepudiationChecks] });
    const metadata = config.serverMetadata();
    const push = metadata.pushed_authorization_request_endpoint;
    const endpoints = [metadata.authorization_endpoint, metadata.token_endpoint, metadata.userinfo_endpoint,
      metadata.jwks_uri, metadata.end_session_endpoint, metadata.revocation_endpoint];
    if (preset && push !== undefined) endpoints.push(push);
    if (metadata.issuer !== issuer || endpoints.some(endpoint => !endpoint || new URL(endpoint).origin !== issuer)) {
      throw Error('Invalid Login discovery');
    }
    // openid-client copies authorization endpoint parameters into both the push and browser URL.
    if (preset && /[?#]/.test(metadata.authorization_endpoint!)) throw Error('Invalid Login discovery');
    return config;
  };
  return {
    isNexus: !!preset, lookup,
    site, issuer, clientId, origin, callback, signedOut, allowRenewal, tokenKey,
    logoutPort: preset ? preset.logoutPort : Number(env.PORT) || undefined,
    configuration: () => pending ??= discover().catch(error => {
      pending = undefined;
      throw error;
    }),
  };
}

export type Login = NonNullable<ReturnType<typeof configureLogin>>;

// Use the issuer-checked discovery document and the same Access transport
// for signed service requests. Each listener keeps its own rotating cache.
export function signingKeys(login: Login) {
  let keys: ReturnType<typeof createRemoteJWKSet> | undefined;
  return async () => {
    const config = await login.configuration();
    const request = config[oidc.customFetch];
    return keys ??= createRemoteJWKSet(new URL(config.serverMetadata().jwks_uri!), request && {
      [customFetch]: (url, init) => request(url, { ...init, headers: Object.fromEntries(init.headers), body: undefined }),
    });
  };
}

export function invalidProof(error: unknown) {
  return error instanceof errors.JOSEError && error.code !== 'ERR_JOSE_GENERIC' &&
    !(error instanceof errors.JWKSTimeout || error instanceof errors.JWKSInvalid || error instanceof errors.JWKInvalid);
}

// For RS256 OIDC bindings the claim is the base64url-encoded left half of SHA-256.
function bound(claim: unknown, value: string) {
  return claim === undefined || claim === createHash('sha256').update(value).digest().subarray(0, 16).toString('base64url');
}

export type Intent = 'sign-in' | 'continue' | 'step-up';
export const recentAge = 900;
export const defaultLimits = { absolute: 8 * 3600, idle: 2 * 3600 };
export const rememberedLimits = { absolute: 7 * 24 * 3600, idle: 24 * 3600 };

export async function exchange(login: Login, url: URL, nonce: string, verifier: string, intent: Intent) {
  const config = await login.configuration();
  const tokens = await oidc.authorizationCodeGrant(config, url, {
    ...(intent === 'step-up' ? { maxAge: recentAge } : {}),
    expectedState: url.searchParams.get('state')!, expectedNonce: nonce,
    pkceCodeVerifier: verifier, idTokenExpected: true,
  });
  const authorization = verifyTokens(login, tokens);
  const claims = tokens.claims()!;
  if (!bound(claims.c_hash, url.searchParams.get('code')!) || !bound(claims.s_hash, url.searchParams.get('state')!)) {
    throw Error('Invalid Login bindings');
  }
  const scopes = tokens.scope?.split(' ') ?? [];
  const remembered = intent === 'sign-in' && scopes.includes('remember_session');
  const absolute = authorization.authTime + (remembered ? rememberedLimits : defaultLimits).absolute;
  const renewable = intent === 'sign-in' && login.allowRenewal && scopes.includes('offline_access');
  const refreshToken = renewable ? tokens.refresh_token : undefined;
  const profile = await oidc.fetchUserInfo(config, tokens.access_token, authorization.sub);
  const now = Date.now() / 1000;
  if (authorization.expiresAt <= now || (intent === 'sign-in' && absolute <= now)) {
    throw Error('Expired Login authorization');
  }
  return { ...authorization, intent, remembered, absolute, refreshToken, locale: profile.locale };
}

function verifyTokens(login: Login, tokens: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers) {
  const claims = tokens.claims();
  if (!claims) throw Error('Missing Login ID token');
  const { iss, sub, sid, auth_time, iat, exp } = claims;
  const now = Math.floor(Date.now() / 1000);
  if ((claims.azp !== undefined && claims.azp !== login.clientId) ||
      !bound(claims.at_hash, tokens.access_token) ||
      typeof auth_time !== 'number' || !Number.isSafeInteger(auth_time) || auth_time > iat ||
      typeof sid !== 'string' || !sid.trim() || !isUuid(sub) || iss !== login.issuer ||
      !Number.isSafeInteger(iat) || iat > now || !Number.isSafeInteger(exp) || exp <= now ||
      !tokens.expires_in || !Number.isSafeInteger(tokens.expires_in) || tokens.expires_in < 0 ||
      tokens.token_type !== 'bearer') {
    throw Error('Invalid Login claims');
  }
  const expiresAt = Math.min(exp, now + tokens.expires_in);
  return { sub, sid, authTime: auth_time, accessToken: tokens.access_token, expiresAt };
}

type ActivityReport = { first_activity?: string; last_activity: string; user_active: '0' | '1' };

export async function renew(login: Login, token: string, activity: ActivityReport) {
  // Discovery can be retried safely. Once dispatched, a failed exchange
  // may have consumed the credential even if no response arrived.
  const config = await login.configuration();
  try {
    const tokens = await oidc.refreshTokenGrant(config, token, activity);
    const authorization = verifyTokens(login, tokens);
    if (!tokens.refresh_token?.trim() || tokens.refresh_token === token) return;
    return { ...authorization, refreshToken: tokens.refresh_token };
  } catch {
    return;
  }
}
