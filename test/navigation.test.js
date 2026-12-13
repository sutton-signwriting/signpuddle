import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as navigation from '../dist/browse-paths.js';

const cid = '00000000-0000-4000-8000-000000000001';
const eid = '00000000-0000-4000-8000-000000000002';
const collection = '/collections/' + cid;
const entry = collection + '/entries/' + eid;

test('browse destinations retain only their own state across paging, locale changes and sign-in', () => {
  const params = { country: 'BR', region: 'BR-SP', language: 'A & B+', kind: 'dictionary', page: '2', token: 'private' };
  const list = '/?country=BR&region=BR-SP&language=A+%26+B%2B&kind=dictionary';
  for (const [id, row, first, current] of [
    [undefined, undefined, list, list + '&page=2'],
    [cid, undefined, collection, collection + '?page=2'],
    [cid, eid, entry, entry],
  ]) {
    const page = navigation.browsePage({ cid: id, eid: row, params });
    assert.equal(page.path(1), first);
    assert.equal(page.path(), current);
    const target = navigation.destination(current);
    assert.deepEqual(target, { locale: undefined, path: current });
    const localized = navigation.resolveDestination(target, 'pt-BR');
    assert.equal(localized, '/pt-BR' + current);
    const explicit = navigation.destination(localized);
    assert.deepEqual(explicit, { locale: 'pt-BR', path: localized });
    assert.equal(navigation.resolveDestination(explicit, 'en'), localized);
    assert.equal(navigation.switchLocale(explicit, 'ar'), '/ar' + current);
  }
  assert.equal(navigation.signInLink('/pt/?language=A+%26+B%2B'),
    '/auth/sign-in?returnTo=%2Fpt%2F%3Flanguage%3DA%2B%2526%2BB%252B');
});

test('ordinary returns reject malformed targets and keys belonging to other pages', () => {
  for (const path of [
    '/collections/bad', collection + '/entries/bad', '/fr/', '/en/unknown', '/auth/session',
    'https://example.org/', '//example.org', '/en%2Fcollections/' + cid, '/en/\\evil',
    '/en/#anchor', '/en/\0', '/?language=%0D%0A', '/?language=%5C', '/?language=a?b',
    '/?', '/??country=BR', '/?country=BR&', '/?country=BR&&page=2', '/?country=BR&page=2&page=3',
    '/?unknown=x', '/?page=0', '/?kind=bad', collection + '?country=BR', entry + '?page=1',
    entry + '?language=en', '/?' + 'country=BR&'.repeat(200), '/?language=' + 'a'.repeat(2048),
    collection + '/search?q=word?ignored', '/pt' + collection + '/admin', '/pt' + entry + '/preview',
  ]) assert.equal(navigation.destination(path), undefined, path);
  assert.deepEqual(navigation.destination('/en' + collection + '?page=1'), { locale: 'en', path: '/en' + collection });
  const search = collection + '/search?q=%3F%23%26%2F%5C&mode=exact';
  assert.equal(navigation.destination(search).path, search);
});

test('browse rejects backslashes before linking and encoded tabs stay in search words', () => {
  assert.equal(navigation.browsePage({ params: { language: 'A\\B' } }).invalid, true);
  const word = navigation.searchQuery({ q: 'a\tb' });
  assert.equal(word.invalid, false);
  const path = '/pt' + collection + '/search?q=a%09b&mode=exact';
  assert.equal('/pt' + collection + '/search' + word.query(1), path);
  assert.deepEqual(navigation.destination(path), { locale: 'pt', path });
  assert.equal(navigation.destination(collection + '/search?q=a%0D%0Ab'), undefined);
});
