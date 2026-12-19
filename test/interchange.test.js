import assert from 'node:assert/strict';
import test from 'node:test';
import { csvHeader, csvRow, interchange } from '../dist/interchange.js';

const sign = 'L520x520S10000490x490';
test('v1 CSV quotes and reversibly escapes spreadsheet text while preserving ordered terms', async () => {
  const entry = { sign, terms: ['Árvore', '"B",\nC', 'Árvore'], text: '=SUM(1,2)\r\n"س"', source: "'@hello", detail: '+3' };
  const csv = csvHeader + csvRow(entry);
  assert.ok(csv.includes(`"'=SUM(1,2)\r\n""س"""`));
  assert.ok(csv.includes(`"''@hello","'+3"`));
  const rows = await Array.fromAsync(interchange([Buffer.from(csv)], { format: 'csv', encoding: 'FSW', mode: 'create' }));
  assert.deepEqual(rows, [{ ...entry, signtext: '', attribution: '' }]);
});

const swu = '𝠂𝤚𝤚񀀁𝣼𝣼';
const decode = (entries, options = {}, header = {}) => {
  const input = Buffer.from(JSON.stringify({ entries, version: 1, collection: 'synthetic', encoding: 'SWU', ...header }));
  return Array.fromAsync(interchange([input.subarray(0, 24), input.subarray(24)], {
    format: 'json', encoding: 'SWU', mode: 'create', ...options,
  }));
};

test('only labeled SWU sign fields convert, and web create drops identity and attachment metadata', async () => {
  const entries = [{ sign: swu, terms: [swu], source: swu, id: '10000000-0000-4000-8000-000000000001',
    legacy_sid: 42, media: [{ path: '/ignored' }], created_at: '2020-01-01T00:00:00Z' }];
  assert.deepEqual(await decode(entries), [{ sign, signtext: '', terms: [swu], text: '', source: swu, detail: '', attribution: '' }]);
  for (const claim of [{ owner: 'spoof' }, { level: 5 }]) {
    await assert.rejects(decode([{ ...entries[0], ...claim }]), { field: 'entry', row: 1 });
  }
  await assert.rejects(decode(entries, { encoding: 'FSW' }), { field: 'sign', row: 1 });
  await assert.rejects(decode(entries, {}, { version: 2 }), { field: 'version' });
  await assert.rejects(decode(entries, {}, { encoding: 'FSW' }), { field: 'encoding' });
});

test('invalid v1 fields and malformed UTF-8 identify the failing row without reflecting values', async () => {
  const entry = { sign: swu, terms: [] };
  for (const [field, value] of Object.entries({
    terms: ['  '], signtext: false, source: 'x'.repeat(2001), text: '\0', detail: ['bad'], media: ['private'],
    created_at: '2020-02-31T00:00:00Z', legacy_sid: -1, id: 'bad',
  })) await assert.rejects(decode([entry, { ...entry, [field]: value }]), { row: 2, field });
  await assert.rejects(Array.fromAsync(interchange([Buffer.from([255])], { format: 'csv', encoding: 'FSW', mode: 'create' })),
    { field: 'csv' });
});

test('updates require distinct Entry IDs', async () => {
  const id = '10000000-0000-4000-8000-0000000000ab';
  const entry = { sign: swu, terms: [], id };
  const update = { mode: 'update' };
  await assert.rejects(decode([{ ...entry, id: null }], update), { row: 1, field: 'id' });
  await assert.rejects(decode([entry, { ...entry, id: id.toUpperCase() }], update), { row: 2, field: 'id' });
  assert.equal((await decode([entry], update))[0].id, id);
});

test('the JSON Entry size bound counts UTF-8 bytes independently of metadata order', async () => {
  const entry = { sign: swu, terms: [], media: [{ filename: '🌿'.repeat(34000) }] };
  await assert.rejects(decode([entry]), { field: 'entry', row: 1 });
  const ok = { ...entry, media: [{ filename: 'A'.repeat(130950) }] };
  const data = JSON.stringify({ version: 1, collection: 'B'.repeat(500), encoding: 'SWU', entries: [ok] });
  const options = { format: 'json', encoding: 'SWU', mode: 'create' };
  assert.equal((await Array.fromAsync(interchange([Buffer.from(data)], options))).length, 1);
});
