import assert from 'node:assert/strict';
import { test } from 'node:test';
import { siteGrants, covers } from '../dist/policy.js';

test('Site Grants require the registered site or wildcard, exact role and matching stored geography', () => {
  const grants = siteGrants([
    { site: 'other.test', scope: 'global', role: 'admin' },
    { site: '*', scope: 'global', role: 'add' },
    { site: 'puddle.test', scope: 'country', role: 'manage', country: 'US' },
    { site: '*', scope: 'region', role: 'admin', country: 'US', region: 'US-CA' },
  ], 'puddle.test');
  const california = { country: 'US', region: 'US-CA' };
  assert.ok(covers(grants, 'add'));
  assert.ok(covers(grants, 'manage', california));
  assert.ok(covers(grants, 'admin', california));
  assert.ok(!covers(grants, 'edit', california));
  assert.ok(!covers(grants, 'admin'));
  assert.ok(!covers(grants, 'admin', { country: 'US', region: null }));
  assert.ok(!covers(grants, 'admin', { country: 'US', region: 'US-NY' }));
  assert.ok(!covers(grants, 'manage', { country: 'BR', region: 'BR-SP' }));
  assert.ok(!covers(siteGrants([], 'puddle.test'), 'view', california));
});

test('one malformed grant invalidates the entire UserInfo array, even for other sites', () => {
  const good = { site: '*', scope: 'global', role: 'admin' };
  for (const bad of [
    { site: '' }, { role: 'owner' }, { role: ['admin'] }, { scope: 'local' }, { country: 'US' },
    { scope: 'country', country: 'US', region: null }, { scope: 'country', country: 'ZZ' },
    { scope: 'region', country: 'US', region: 'BR-SP' }, { scope: 'region', country: 'US', region: 'US-XX' },
    { site: 'other.test', scope: 'region', country: 'US' },
  ]) assert.throws(() => siteGrants([good, { ...good, ...bad }], 'puddle.test'));
  for (const invalid of [undefined, {}, [null], [false]]) assert.throws(() => siteGrants(invalid, 'puddle.test'));
});
