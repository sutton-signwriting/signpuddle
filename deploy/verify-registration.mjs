import { readFileSync } from 'node:fs';
import { configureLogin } from '../dist/login.js';

// Read just this partner's proposed registration. Never print the input or
// parser errors, which can include credentials. No discovery or DB access.
try {
  const login = configureLogin(process.env);
  const { issuer, client } = JSON.parse(readFileSync(0, 'utf8'));
  const expected = {
    id: login.clientId, secret: process.env.OIDC_CLIENT_SECRET, site: login.site,
    redirectUri: login.callback, postLogoutUri: login.signedOut,
    backchannelLogoutUri: `http://127.0.0.1:${login.logoutPort}/oidc/backchannel-logout`,
  };
  // Verify the pre-activation registration before opening delivery in Login.
  if (!login.isNexus || issuer !== login.issuer || expected.secret.length < 32 ||
      Object.entries(expected).some(([key, value]) => client[key] !== value) ||
      (client.receiveClaims !== undefined && client.receiveClaims !== false)) throw Error();
  console.log('Login registration matches. Claim delivery disabled.');
} catch {
  console.error('Invalid Login registration. Check the selected instance, credentials, URIs and claim delivery.');
  process.exitCode = 1;
}
