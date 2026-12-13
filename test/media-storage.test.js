import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { test } from 'node:test';
import { DiskMedia } from '../dist/media-storage.js';
import { sample } from '../support/media.js';

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'media-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, store: new DiskMedia(root), cid: randomUUID() };
}

test('staging verifies image and video content before storing opaque, seekable originals', async t => {
  const { store, cid } = await fixture(t);
  for (const [ext, mime] of [['png','image/png'], ['gif','image/gif'], ['jpg','image/jpeg'], ['mp4','video/mp4']]) {
    const bytes = sample(ext);
    const file = await store.stage(Readable.from([bytes.subarray(0, 1), bytes.subarray(1)]), 'sample.' + ext, mime);
    assert.equal(file.mime, mime);
    assert.equal(file.size, bytes.length);
    assert.match(file.key, /^[a-f0-9-]{36}$/);
    await store.put(cid, file.key);
    assert.deepEqual(await buffer(await store.open(cid, file.key, { start: 2, end: 6 })), bytes.subarray(2, 7));
    await store.delete(cid, file.key);
    await assert.rejects(store.open(cid, file.key));
  }
});

test('forged paths, spoofed types, corrupt payloads and interrupted streams leave no staging bytes', async t => {
  const { root, store, cid } = await fixture(t);
  const png = sample('png');
  const video = sample('mp4');
  for (const [name, type, bytes] of [
    ['../foo.png', 'image/png', png], ['a\\b.png', 'image/png', png],
    ['photo.jpg', 'image/png', png], ['ok.png', 'image/gif', png],
    ['a.jpg', 'image/jpeg', png], ['photo.svg', 'image/svg+xml', '<svg/>'],
    ['bad.png', 'image/png', png.subarray(0, -1)],
    ['bad.png', 'image/png', Buffer.concat([png.subarray(0, 8), Buffer.alloc(50), png.subarray(-12)])],
    ['bad.mp4', 'video/mp4', video.subarray(0, -1)], ['empty.png', 'image/png', Buffer.alloc(0)],
  ]) await assert.rejects(store.stage(Readable.from([bytes]), name, type), { status: 422 }, name);
  await assert.rejects(store.open(cid, '../outside'));
  async function* aborted() { yield png; throw Error('interrupted'); }
  await assert.rejects(store.stage(Readable.from(aborted()), 'sample.png', 'image/png'), /interrupted/);
  assert.deepEqual(await readdir(join(root, 'stage')), []);
});

test('valid JPEG and MP4 files at the byte limits pass, one more streamed byte fails', async t => {
  const { store } = await fixture(t);
  const jpeg = sample('jpg');
  const mp4 = sample('mp4');
  const comments = [];
  for (let remaining = 10_000_000 - jpeg.length; remaining > 0;) {
    const segment = Buffer.alloc(Math.min(remaining, 64000));
    segment.writeUInt16BE(0xfffe);
    segment.writeUInt16BE(segment.length - 2, 2);
    comments.push(segment);
    remaining -= segment.length;
  }
  const free = Buffer.alloc(50_000_000 - mp4.length);
  free.writeUInt32BE(free.length);
  free.write('free', 4);
  for (const [filename, type, parts, limit] of [
    ['a.JPEG', 'image/jpeg', [jpeg.subarray(0,2), ...comments, jpeg.subarray(2)], 10_000_000],
    ['b.mp4', 'video/mp4', [mp4, free], 50_000_000],
  ]) {
    const file = await store.stage(Readable.from(parts), filename, type);
    assert.equal(file.size, limit);
    await store.discard(file.key);
    await assert.rejects(store.stage(Readable.from([...parts, Buffer.of(0)]), filename, type), { status: 413 });
  }
});
