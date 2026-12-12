import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canonical, asSwu } from '../dist/signwriting.js';

const sign = 'AS10011L520x520S10000490x490';
const passage = sign + ' R520x520S10011490x490 S38700463x496';

test('explicit SWU conversion preserves sequence, lanes, positions and punctuation', () => {
  assert.equal(asSwu(sign), '𝠀񀀒𝠂𝤚𝤚񀀁𝣼𝣼');
  for (const [field, value] of [['sign', sign], ['signtext', passage]]) {
    assert.equal(canonical(field, value), value);
    assert.equal(canonical(field, asSwu(value), 'SWU'), value);
  }
});

test('rejects partial, mixed, styled, out-of-range and excessive input', () => {
  for (const bad of ['', sign + '\n', sign + '-C', sign + 'junk', 'M500x500',
    'M520x520S10000249x490', 'M750x520S10000490x490', 'M520x520S38b5f490x490',
    'AS38b5f' + sign.slice(7), 'M520x520S10000521x490', 'S10000490x490',
    sign + ' ' + asSwu(sign), 'M520x520' + 'S10000490x490'.repeat(129)]) {
    assert.throws(() => canonical('signtext', bad), RangeError, bad);
  }
  assert.throws(() => canonical('sign', passage));
  assert.throws(() => canonical('sign', sign, 'auto'));
  assert.throws(() => canonical('signtext', asSwu(sign) + ' ' + sign, 'SWU'));
});

test('the core null marker round-trips only inside a sequence', () => {
  const marked = 'AS10011S00000L520x520S10000490x490';
  assert.equal(canonical('sign', asSwu(marked), 'SWU'), marked);
  assert.throws(() => canonical('sign', 'L520x520S00000490x490'));
});
