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
    const resource = row ? { entry: { cid, eid } } : {};
    assert.deepEqual(target, { locale: undefined, path: current, ...resource });
    const localized = navigation.resolveDestination(target, 'pt-BR');
    assert.equal(localized, '/pt-BR' + current);
    const explicit = navigation.destination(localized);
    assert.deepEqual(explicit, { locale: 'pt-BR', path: localized, ...resource });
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

const search = collection + '/search';

function checkSearch(params, suffix) {
  const page = navigation.searchPage(cid, params);
  assert.equal(page.invalid, false);
  const path = search + suffix;
  assert.equal(page.path(), path);
  const target = navigation.destination(path);
  assert.deepEqual(target, { locale: undefined, path });
  const localized = navigation.resolveDestination(target, 'pt-BR');
  assert.equal(localized, '/pt-BR' + path);
  const link = new URL(navigation.signInLink(localized), 'https://example.org');
  const restored = navigation.destination(link.searchParams.get('returnTo'));
  assert.equal(navigation.resolveDestination(restored, 'en'), localized);
  assert.equal(navigation.switchLocale(restored, 'ar'), '/ar' + path);
  return page;
}

test('word destinations retain original Unicode and literal punctuation through sign-in', () => {
  checkSearch({ q: '木'.repeat(256), mode: 'contains', page: '2', token: 'private' },
    '?q=' + '%E6%9C%A8'.repeat(256) + '&mode=contains&page=2');
  checkSearch({ q: ' A\u0301 +&=?#%/\\', mode: 'prefix' }, '?q=+A%CC%81+%2B%26%3D%3F%23%25%2F%5C&mode=prefix');
  checkSearch({ q: 'Straße' }, '?q=Stra%C3%9Fe&mode=exact');
});

const sign = 'AS10011S00000L520x520S10000490x490';
test('empty forms and submitted searches preserve only options for the selected mode', () => {
  checkSearch({}, '');
  for (const type of ['symbol', 'sign', 'query']) checkSearch({ type }, '?type=' + type);
  checkSearch({ type: 'symbol', q: '100', fill: '1', rotation: '1', part: 'sequence', page: '2' },
    '?type=symbol&q=100&fill=1&rotation=1&part=sequence&page=2');
  checkSearch({ type: 'sign', q: sign, mode: 'exact' }, '?type=sign&q=' + sign + '&mode=exact');
  checkSearch({ type: 'sign', q: sign, mode: 'structural', sequence: '1', variants: '1', locations: '1' },
    '?type=sign&q=' + sign + '&mode=structural&sequence=1&variants=1&locations=1');
  checkSearch({ type: 'query', q: 'QS100uu490x490V5' }, '?type=query&q=QS100uu490x490V5');
});

test('invalid or unrelated search values cannot become sign-in returns', () => {
  for (const query of [
    'q=a&fill=1', 'sequence=1', 'q=a&mode=structural', 'q=a&q=b', 'q=a&token=private',
    'q=' + 'a'.repeat(257), 'q=%xx', 'q=%C0%80', 'type=symbol&q=100&mode=exact',
    'type=sign&q=' + sign + '&variants=0', 'type=sign&q=' + sign + '&mode=contains',
    'type=query&q=QS100uuJUNK', 'type=query&q=QS100uu&part=any', 'type=sign&page=2',
    'q=a&frequency=base&focus=sequence.G101', 'q=a&frequency=group&returnPage=0',
    'q=a&returnSelected=' + cid, 'q=a&frequency=base&returnSelected=bad',
    'q=a&frequency=base&returnSelected=' + cid + '&returnHit=sign-1',
    'type=symbol&q=100&frequency=base&returnHit=sign-1',
    'q=a&frequency=base&returnPage=2&returnPage=3', 'q=a&returnPage=2',
  ]) assert.equal(navigation.destination(search + '?' + query), undefined, query);
  assert.equal(navigation.destination(search + '?q=a%0Db'), undefined);
  assert.equal(navigation.destination(search + '?type=sign&q=' + sign + '&mode=exact&variants=1'), undefined);
  checkSearch({ type: 'sign', q: sign, mode: 'exact', variants: '1' }, '?type=sign&q=' + sign + '&mode=exact');
});

test('frequency paging and drilldown retain the original results page', () => {
  const original = '?q=Flo&mode=prefix';
  const view = '&frequency=group&returnPage=2';
  const start = checkSearch({ q: 'Flo', mode: 'prefix', page: '2' }, original + '&page=2');
  assert.equal(start.frequency.group, search + original + view);
  for (const part of ['spatial', 'sequence']) {
    const focus = part + '.S10011';
    const report = checkSearch({ q: 'Flo', mode: 'prefix', frequency: 'group', returnPage: '2', page: '3', focus },
      original + '&page=3' + view + '&focus=' + focus);
    const links = report.frequency;
    const clear = search + original + view;
    assert.equal(report.path(1), clear + '&focus=' + focus);
    assert.deepEqual(links.crumbs.map(step => step.href),
      ['G100', 'S100', 'S1001', 'S10011'].map(key => clear + '&focus=' + part + '.' + key));
    assert.equal(links.crumbs.at(-1).remove, clear + '&focus=' + part + '.S1001');
    assert.equal(links.clear, clear);
    assert.equal(links.back, search + original + '&page=2');
  }
});

test('invalid submissions cannot supply values to generated search links', () => {
  const page = navigation.searchPage(cid, { q: 'private', frequency: 'base', returnPage: 'bad' });
  assert.equal(page.invalid, true);
  assert.equal(page.path(), search);
  assert.equal(page.frequency.back, search);
  assert.equal(page.frequency.group, search);
});

test('localized tools carry only supported Entry context through ordinary sign-in and locale changes', () => {
  const root = '/pt-BR' + collection;
  for (const name of ['signmaker', 'signtext', 'customize', 'columnmaker', 'translate', 'fingerspell']) {
    const base = root + '/tools/' + name;
    const accepts = !['translate', 'fingerspell'].includes(name);
    for (const id of [undefined, eid]) {
      const path = base + (id && accepts ? '?entry=' + eid : '');
      assert.equal(navigation.toolPage(root, name, id).path, path);
      const link = new URL(navigation.signInLink(path), 'https://example.org');
      const target = navigation.destination(link.searchParams.get('returnTo'));
      assert.deepEqual(target, { locale: 'pt-BR', path });
      assert.equal(navigation.resolveDestination(target, 'en'), path);
      assert.equal(navigation.switchLocale(target, 'ar'), '/ar' + path.slice(6));
    }
    for (const suffix of ['?entry=', '?entry=bad', '?entry=' + eid + '&entry=' + eid,
      '?entry=' + eid + '&returnTo=/en/', '?entry=' + eid + '%26returnTo%3D/en/',
      '?entry=' + eid + '?entry=' + eid, '?value=private', ...accepts ? [] : ['?entry=' + eid]]) {
      assert.equal(navigation.destination(base + suffix), undefined, name + suffix);
    }
    assert.equal(navigation.destination(collection + '/tools/' + name), undefined);
  }
  for (const name of ['unknown', 'constructor', '__proto__']) {
    assert.equal(navigation.toolPage(root, name), undefined);
    assert.equal(navigation.destination(root + '/tools/' + name), undefined);
  }
});

test('translation hands off to the localized new Entry form without carrying tool input', () => {
  const path = navigation.newEntryForm('/pt' + collection);
  assert.equal(path, '/pt' + collection + '/entries/new');
  assert.deepEqual(navigation.destination(path), { locale: 'pt', path });
  assert.equal(navigation.destination(path + '?text=private'), undefined);
});

test('ordinary sign-in and step-up share localized pages but allow different returns', () => {
  const pages = navigation.protectedPages('pt-BR');
  for (const [path, route, signIn, stepUp] of [
    [pages.drafts, '/drafts', true, false],
    [pages.newCollection, '/collections/new', false, true],
    [pages.admin(cid), collection + '/admin', false, true],
    [pages.grantReview(cid, eid), collection + '/admin/reviews/' + eid, false, true],
    [pages.settingsReview(cid, eid), collection + '/admin/settings/' + eid, false, true],
    [pages.recover(cid), collection + '/recover', false, true],
    [pages.imports(cid), collection + '/imports', true, false],
    [pages.imports(cid, eid), collection + '/imports/' + eid, true, true],
    [pages.newEntry(cid), collection + '/entries/new', true, false],
    [pages.entry(cid, eid), entry, true, true],
    [pages.edit(cid, eid), entry + '/edit', true, false],
    [pages.reassign(cid), collection + '/reassign', true, true],
    [pages.reassign(cid, eid), entry + '/reassign', true, true],
    [pages.delete(cid, eid), entry + '/delete', true, true],
  ]) {
    assert.equal(path, '/pt-BR' + route);
    const target = { locale: 'pt-BR', path };
    const ordinary = route === entry ? { ...target, entry: { cid, eid } } : target;
    assert.deepEqual(navigation.destination(path), signIn ? ordinary : undefined, path);
    assert.deepEqual(navigation.destination(path, 'step-up'), stepUp ? target : undefined, path);
    assert.equal(navigation.destination(route, 'step-up'), undefined);
    if (route !== entry) assert.equal(navigation.destination(route), undefined);
    assert.equal(navigation.switchLocale(target, 'ar'), '/ar' + route);
  }
  const session = { path: '/auth/session', locale: undefined };
  assert.deepEqual(navigation.destination(undefined, 'step-up'), session);
  assert.deepEqual(navigation.destination(session.path, 'step-up'), session);
  for (const path of ['/en/', '/en' + collection, '/en' + search, '/en' + collection + '/tools/signtext']) {
    assert.equal(navigation.destination(path, 'step-up'), undefined);
  }
});

test('silent continuation accepts only session, filtered lists and localized workflow pages', () => {
  const root = '/pt' + collection;
  const detail = '/pt' + entry;
  const filtered = '/pt/?country=BR&language=A+%26+B&page=2';
  for (const path of [filtered, '/pt/', '/pt/drafts', '/pt/collections/new', root + '/admin', root + '/admin/reviews/' + eid, root + '/admin/settings/' + eid, root + '/recover',
    root + '/reassign', detail + '/reassign', root + '/entries/new', detail, detail + '/edit', detail + '/delete', root + '/imports', root + '/imports/' + eid]) {
    assert.deepEqual(navigation.destination(path, 'continue'), { locale: 'pt', path });
  }
  assert.deepEqual(navigation.destination('/auth/session', 'continue'), { locale: undefined, path: '/auth/session' });
  for (const path of [root, entry, '/pt' + search, root + '/tools/signmaker', '/?country=BR', filtered + '&continued=1']) {
    assert.equal(navigation.destination(path, 'continue'), undefined, path);
  }
});

test('all return intents reject malformed protected routes and injected state', () => {
  const root = '/pt' + collection;
  const detail = '/pt' + entry;
  for (const intent of ['sign-in', 'step-up', 'continue']) {
    for (const path of ['/auth/callback', '/auth/session?', '/auth/session?continued=1', '/fr' + entry,
      '/pt/collections/bad/admin', '/pt/collections/bad/recover', '/pt/collections/new/extra',
      root + '/admin/reviews/bad', root + '/admin/reviews/' + eid + '/confirm',
      root + '/admin/settings/bad', root + '/admin/settings/' + eid + '?action=confirm',
      root + '/admin/reviews/' + eid + '?level=5', root + '/admin/reviews/' + eid + '#confirm',
      root + '/imports/bad', root + '/imports/' + eid + '/approve', root + '/entries/bad/delete',
      root + '/reassign?account=' + eid, root + '/reassign/', root + '/reassign#confirm', detail + '/reassign?review=yes',
      detail + '/delete/', detail + '/media', detail + '/sign.png', detail + '/delete?confirm=yes',
      detail + '/delete#confirm', detail + '%2Fdelete', detail + '/delete\n', detail + '\\delete',
      root + '/admin?returnTo=//example.org', '//example.org' + detail, 'https://example.org' + detail,
      [detail, detail]]) {
      assert.equal(navigation.destination(path, intent), undefined, intent + ' ' + path);
    }
  }
});

test('media forms use the localized Entry but only the Entry itself is a return destination', () => {
  const mid = '00000000-0000-4000-8000-000000000003';
  const media = navigation.protectedPages('ar').media(cid, eid);
  const base = '/ar' + entry + '/media';
  assert.equal(media.upload, base);
  const file = media.file(mid);
  assert.deepEqual(file, { url: base + '/' + mid, replace: base + '/' + mid + '/replace', remove: base + '/' + mid + '/delete' });
  for (const path of [media.upload, file.url, file.replace, file.remove]) {
    for (const intent of ['sign-in', 'step-up', 'continue']) assert.equal(navigation.destination(path, intent), undefined);
  }
});

test('Cards keep a chosen term language and Entry through locale changes and sign-in', () => {
  const path = collection + '?spoken=pt-BR&selected=' + eid + '&page=2';
  const target = navigation.destination('/en' + path);
  assert.deepEqual(target, { locale: 'en', path: '/en' + path });
  assert.equal(navigation.switchLocale(target, 'ar'), '/ar' + path);
  assert.equal(navigation.browsePage({ cid, params: { spoken: 'pt-BR', selected: eid, page: '2' } }).path(3),
    collection + '?spoken=pt-BR&page=3');
  for (const query of ['spoken=en&spoken=ar', 'spoken=bad_tag', 'spoken=//host', 'selected=12',
    'selected=' + eid + '&selected=' + eid, 'spoken=en&returnTo=/']) {
    assert.equal(navigation.destination(collection + '?' + query), undefined);
  }
  for (const path of ['/', entry, collection + '/search', collection + '/tools/signmaker']) {
    assert.equal(navigation.destination(path + '?spoken=en'), undefined);
  }
});

test('reading layouts and Split return through localized destinations with validated context', () => {
  const options = 'spoken=pt&selected=' + eid + '&page=2&layout=reader';
  for (const suffix of [collection + '?' + options,
    search + '?q=Flor&mode=prefix&selected=' + eid + '&page=2&layout=columns',
    entry + '?from=browse&spoken=pt&page=2&layout=reader',
    entry + '?from=search&type=symbol&q=100&hit=signtext-64',
    entry + '?from=search&type=symbol&q=100&page=2&layout=columns&hit=signtext-2']) {
    const path = '/pt-BR' + suffix;
    const target = navigation.destination(path);
    const hit = suffix.split('&hit=')[1];
    const resource = suffix.startsWith(entry) ? { entry: { cid, eid, hit } } : {};
    assert.deepEqual(target, { locale: 'pt-BR', path, ...resource });
    assert.equal(navigation.switchLocale(target, 'ar'), '/ar' + suffix);
    assert.equal(navigation.destination(new URL(navigation.signInLink(path), 'https://example.org').searchParams.get('returnTo')).path, path);
  }
  for (const path of [collection + '?layout=other', collection + '?layout=reader&layout=cards',
    search + '?selected=' + eid, entry + '?from=browse&q=x', entry + '?from=search',
    entry + '?from=search&q=x&hit=sign-0',
    entry + '?from=search&type=symbol&q=100&hit=sign-2', entry + '?from=search&type=symbol&q=100&hit=signtext-65',
    entry + '?from=browse&switch=ar', search + '?type=symbol&q=100&hit=sign-1', entry + '?from=browse&selected=' + cid,
    entry + '?from=https://example.org', entry + '?from=browse&returnTo=/']) {
    assert.equal(navigation.destination(path), undefined, path);
  }
});

test('Collection topics and sorting survive paging, language switches, Split and sign-in', () => {
  const options = 'spoken=pt&topic=Ch%C3%A1+%26+caf%C3%A9&sort=desc';
  const cards = navigation.browsePage({ cid, params: { spoken: 'pt', topic: 'Chá & café', sort: 'desc' } });
  assert.equal(cards.path(2), collection + '?' + options + '&page=2');
  for (const path of ['/ar' + cards.path(2), '/ar' + entry + '?from=browse&' + options + '&page=2&layout=reader']) {
    const afterLogin = new URL(navigation.signInLink(path), 'https://example.org').searchParams.get('returnTo');
    const target = navigation.destination(afterLogin);
    const resource = path.startsWith('/ar' + entry) ? { entry: { cid, eid, hit: undefined } } : {};
    assert.deepEqual(target, { locale: 'ar', path, ...resource });
    assert.equal(navigation.switchLocale(target, 'pt-BR'), '/pt-BR' + path.slice(3));
  }
  for (const query of ['sort=bad', 'sort=asc&sort=desc', 'topic=bird&topic=tree', 'topic=%0A', 'topic=' + 'a'.repeat(101)]) {
    assert.equal(navigation.destination(collection + '?' + query), undefined);
  }
  for (const path of ['/', entry, collection + '/tools/signmaker']) {
    assert.equal(navigation.destination(path + '?topic=Birds'), undefined);
  }
});

test('All search modes accept topic and ordering on results and Split returns', () => {
  const options = 'q=tea&mode=prefix&spoken=pt&topic=Tea+%26+coffee&sort=asc&page=2&layout=columns';
  for (const query of [options, 'type=sign&q=' + sign + '&mode=structural&sequence=1&topic=Tea&sort=asc', 'type=symbol&q=100&sort=asc', 'type=query&q=QS100uu&topic=Tea']) {
    for (const path of [search + '?' + query, entry + '?from=search&' + query]) {
      assert.equal(navigation.destination(path).path, path);
    }
  }
  for (const query of ['sort=asc', 'topic=Tea', 'q=tea&topic=A&topic=B', 'q=tea&sort=featured&sort=asc',
    'q=tea&topic=%0A', 'q=tea&sort=wrong', 'type=sign&q=' + sign + '&sort=bad', 'type=symbol&q=100&sort=bad', 'type=query&q=QS100uu&topic=A&topic=B']) {
    for (const path of [search + '?' + query, entry + '?from=search&' + query]) {
      assert.equal(navigation.destination(path), undefined, path);
    }
  }
});

test('the session can resume in an explicit UI language only after continuation or confirmation', () => {
  const path = '/auth/session?locale=pt-BR';
  assert.equal(navigation.destination(path), undefined);
  for (const intent of ['continue', 'step-up']) {
    assert.deepEqual(navigation.destination(path, intent), { locale: 'pt-BR', path });
    for (const extra of ['&locale=en', '&continued=1', '&next=/en/', '#fragment']) {
      assert.equal(navigation.destination(path + extra, intent), undefined);
    }
    assert.equal(navigation.destination('/auth/session?locale=fr', intent), undefined);
  }
});

test('Saved preserves a localized search hit through Split without becoming an account save', () => {
  const options = 'type=symbol&q=100&topic=Tea&sort=desc&list=saved';
  const path = search + '?' + options + '&selected=' + eid + '&page=2&layout=reader&hit=signtext-2';
  const split = entry + '?from=search&' + options + '&page=2&layout=reader&hit=signtext-2';
  for (const prefix of ['', '/pt-BR']) {
    const target = navigation.destination(prefix + path);
    assert.equal(navigation.switchLocale(target, 'ar'), '/ar' + path);
    assert.equal(navigation.signedInDestination(target, 'en'), (prefix || '/en') + split.replace('list=saved', 'list=visit') + '#signtext-2');
  }
  assert.equal(navigation.destination(split).path, split);
  for (const invalid of ['/?list=saved', collection + '?list=saved&list=saved', entry + '?list=saved',
    search + '?q=x&list=invalid', split + '&list=saved']) {
    assert.equal(navigation.destination(invalid), undefined, invalid);
  }
});

test('signing in from a Saved report or Split keeps both positions in the visit', () => {
  const report = 'type=symbol&q=100&list=saved&frequency=base&returnPage=2';
  const previous = '&returnSelected=' + eid + '&returnHit=sign-1';
  const focus = '&focus=spatial.S100';
  for (const prefix of ['/en' + search + '?', '/en' + entry + '?from=search&']) {
    const target = navigation.destination(prefix + report + previous + focus);
    assert.equal(navigation.signedInDestination(target, 'pt'), prefix + report.replace('list=saved', 'list=visit') + previous + focus);
    assert.equal(navigation.resolveDestination(target, 'pt'), prefix + report + previous + focus);
  }
});
