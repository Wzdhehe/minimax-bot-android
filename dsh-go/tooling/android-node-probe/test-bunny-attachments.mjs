// SPDX-License-Identifier: AGPL-3.0-only
// P3a legacy copy-import checks: 128 MiB precheck plus actual byte
// verification, and the old ZIP read flow charging only selected entries while
// verifying the 32 MiB cumulative boundary and one extra byte.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { deflateRawSync } from 'node:zlib';
import {
  MAX_LOCAL_ATTACHMENT_BYTES,
  MAX_ZIP_ENTRIES,
  MAX_ZIP_ENTRY_BYTES,
  MAX_ZIP_TOTAL_BYTES,
  createAttachmentStore,
  createZipBudget,
  listZipEntries,
  readZipEntry,
} from './bunny-attachments.mjs';
import { coordinate } from './bunny-actions.mjs';

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[i] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = -1;
  for (const byte of buffer) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ byte) & 0xff];
  return (crc ^ -1) >>> 0;
}

function zipBuffer(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const spec of entries) {
    const name = Buffer.from(spec.name, 'utf8');
    const data = Buffer.isBuffer(spec.data) ? spec.data : Buffer.from(spec.data ?? '', 'utf8');
    const method = spec.method ?? 8;
    const compressed = method === 8 ? deflateRawSync(data) : data;
    const crc = spec.crc ?? crc32(data);
    const declared = spec.declaredSize ?? data.length;
    const flags = spec.encrypted ? 1 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(declared, 22);
    local.writeUInt16LE(name.length, 26);
    localParts.push(local, name, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(declared, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const central = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8);
  eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(central.length, 12);
  eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, central, eocd]);
}

// --- Legacy copy-import attachment store: precheck + actual byte check ----
{
  const db = new DatabaseSync(':memory:');
  const store = createAttachmentStore({ db });
  assert.equal(MAX_LOCAL_ATTACHMENT_BYTES, 128 * 1024 * 1024);
  const begin = (size, name = 'a.zip') => store.begin({ name, mime: 'application/zip', size });

  for (const bad of [0, -1, 1.5, MAX_LOCAL_ATTACHMENT_BYTES + 1, '4', undefined]) {
    assert.throws(() => begin(bad), /file_too_large/, String(bad));
  }
  const exactMax = begin(MAX_LOCAL_ATTACHMENT_BYTES, 'exact.bin');
  assert.ok(exactMax.id);
  store.cancel({ id: exactMax.id });

  // Fewer actual bytes than declared: chunk accepted, finish rejects.
  const short = begin(4);
  const shortChunk = store.chunk({ id: short.id, data: Buffer.from('abc').toString('base64') });
  assert.equal(shortChunk.received, 3);
  assert.throws(() => store.finish({ id: short.id }), /invalid_upload/);
  assert.equal(store.get(short.id), undefined);

  // More actual bytes than declared: rejected before buffering overflow.
  const long = begin(4);
  assert.throws(
    () => store.chunk({ id: long.id, data: Buffer.from('abcde').toString('base64') }),
    /file_too_large/,
  );
  store.cancel({ id: long.id });

  // Non-canonical base64 is rejected.
  const bad = begin(4);
  assert.throws(() => store.chunk({ id: bad.id, data: 'YWJ' }), /invalid_chunk/);
  assert.throws(() => store.chunk({ id: bad.id, data: '!!!!' }), /invalid_chunk/);
  assert.throws(
    () => store.chunk({ id: bad.id, data: 'A'.repeat(1_400_001) }),
    /invalid_chunk/,
  );
  store.cancel({ id: bad.id });

  // Exact declared bytes succeed and expose only the virtual path.
  const good = begin(4, 'note.txt');
  assert.equal(store.chunk({ id: good.id, data: Buffer.from('abc').toString('base64') }).received, 3);
  assert.equal(store.chunk({ id: good.id, data: Buffer.from('d').toString('base64') }).received, 4);
  const meta = store.finish({ id: good.id });
  assert.equal(meta.size, 4);
  assert.equal(meta.path, `/attachments/${meta.id}/note.txt`);
  assert.equal(store.read(meta.id).data.toString(), 'abcd');
  assert.deepEqual(store.get(meta.id), meta);
  assert.equal(store.get('missing'), undefined);
  assert.throws(() => store.read('missing'), /attachment_not_found/);
}

// --- Old ZIP flow: only selected entries count toward the 32 MiB budget ----
{
  assert.throws(() => listZipEntries(Buffer.from('not-a-zip')), /not_zip/);
  assert.throws(() => listZipEntries(Buffer.alloc(22)), /not_zip|invalid_zip/);

  const small = zipBuffer([
    { name: 'a.txt', data: Buffer.from('hello') },
    { name: 'dir/', data: Buffer.alloc(0), method: 0 },
    { name: 'stored.txt', data: Buffer.from('stored'), method: 0 },
  ]);
  assert.deepEqual(listZipEntries(small), [
    { name: 'a.txt', dir: false, size: 5 },
    { name: 'dir', dir: true, size: 0 },
    { name: 'stored.txt', dir: false, size: 6 },
  ]);
  assert.equal(readZipEntry(small, 'a.txt').toString(), 'hello');
  assert.equal(readZipEntry(small, 'stored.txt').toString(), 'stored');
  assert.throws(() => readZipEntry(small, 'missing.txt'), /entry_not_found/);

  assert.throws(
    () => listZipEntries(zipBuffer([{ name: '../evil.txt', data: Buffer.from('x') }])),
    /invalid_entry/,
  );
  assert.throws(
    () => listZipEntries(zipBuffer([{ name: 'enc.txt', data: Buffer.from('x'), encrypted: true }])),
    /zip_encrypted/,
  );
  assert.throws(
    () => listZipEntries(zipBuffer([{ name: 'm.txt', data: Buffer.from('x'), method: 4 }])),
    /zip_unsupported_method/,
  );
  assert.throws(
    () => readZipEntry(zipBuffer([{ name: 'c.txt', data: Buffer.from('x'), crc: 123 }]), 'c.txt'),
    /invalid_zip/,
  );

  // Per-entry declared size above 8 MiB is rejected only when selected.
  const declaredTooLarge = zipBuffer([
    { name: 'huge.txt', data: Buffer.from('x'), declaredSize: MAX_ZIP_ENTRY_BYTES + 1 },
    { name: 'ok.txt', data: Buffer.from('ok') },
  ]);
  assert.equal(listZipEntries(declaredTooLarge)[0].size, MAX_ZIP_ENTRY_BYTES + 1);
  const entryBudget = createZipBudget();
  assert.throws(() => readZipEntry(declaredTooLarge, 'huge.txt', entryBudget), /zip_entry_too_large/);
  assert.equal(entryBudget.used, 0);
  assert.equal(readZipEntry(declaredTooLarge, 'ok.txt', entryBudget).toString(), 'ok');
  assert.equal(entryBudget.used, 2);

  // 200 entries allowed, 201 rejected.
  const many = Array.from({ length: MAX_ZIP_ENTRIES + 1 }, (_, i) => ({ name: `f${i}.txt`, data: Buffer.from('x') }));
  assert.throws(() => listZipEntries(zipBuffer(many)), /zip_too_many_entries/);
  assert.equal(listZipEntries(zipBuffer(many.slice(0, MAX_ZIP_ENTRIES))).length, MAX_ZIP_ENTRIES);
}

// --- 32 MiB boundary and one extra byte across selected entries -------------
{
  const eightMiB = Buffer.alloc(MAX_ZIP_ENTRY_BYTES, 0x61);
  const names = ['a.bin', 'b.bin', 'c.bin', 'd.bin'];
  const archive = zipBuffer([
    ...names.map(name => ({ name, data: eightMiB })),
    { name: 'tiny.txt', data: Buffer.from('z') },
  ]);
  assert.equal(MAX_ZIP_TOTAL_BYTES, 4 * MAX_ZIP_ENTRY_BYTES);
  // Archive declared total is 32 MiB + 1 byte; listing or selecting a small
  // entry must not apply that total to the archive or to unread entries.
  const listed = listZipEntries(archive);
  assert.equal(listed.length, 5);
  assert.equal(listed.reduce((sum, item) => sum + item.size, 0), MAX_ZIP_TOTAL_BYTES + 1);

  const fresh = createZipBudget();
  assert.equal(readZipEntry(archive, 'tiny.txt', fresh).toString(), 'z');
  assert.equal(fresh.used, 1);

  const budget = createZipBudget();
  for (let i = 0; i < names.length; i++) {
    const out = readZipEntry(archive, names[i], budget);
    assert.equal(out.length, MAX_ZIP_ENTRY_BYTES);
    assert.equal(out[0], 0x61);
    assert.equal(budget.used, (i + 1) * MAX_ZIP_ENTRY_BYTES);
  }
  assert.equal(budget.used, MAX_ZIP_TOTAL_BYTES);
  // Exactly 32 MiB was accepted above; one more byte must fail without
  // decompressing the extra selected entry.
  assert.throws(() => readZipEntry(archive, 'tiny.txt', budget), /zip_total_too_large/);
  assert.equal(budget.used, MAX_ZIP_TOTAL_BYTES);
  assert.throws(() => readZipEntry(archive, names[0], budget), /zip_total_too_large/);
  assert.equal(budget.used, MAX_ZIP_TOTAL_BYTES);
}

// --- Actual decompressed bytes are charged, including lying headers --------
{
  const budget = createZipBudget();
  const liar = zipBuffer([{ name: 'liar.txt', data: Buffer.from('ab'), declaredSize: 1 }]);
  assert.equal(listZipEntries(liar)[0].size, 1);
  assert.throws(() => readZipEntry(liar, 'liar.txt', budget), /invalid_zip/);
  assert.equal(budget.used, 2);

  // If actual output crosses the remaining 32 MiB budget, report total overflow.
  const near = { used: MAX_ZIP_TOTAL_BYTES - 1 };
  assert.throws(() => readZipEntry(liar, 'liar.txt', near), /zip_total_too_large/);
  assert.equal(near.used, MAX_ZIP_TOTAL_BYTES);

  // Actual output above 8 MiB is rejected even with a lying small header.
  const nineMiB = Buffer.alloc(MAX_ZIP_ENTRY_BYTES + 1, 0x62);
  const liarBig = zipBuffer([{ name: 'big.txt', data: nineMiB, declaredSize: 1 }]);
  const bigBudget = createZipBudget();
  assert.throws(() => readZipEntry(liarBig, 'big.txt', bigBudget), /zip_entry_too_large/);
  assert.ok(bigBudget.used > MAX_ZIP_ENTRY_BYTES);
}

// --- coordinate shares one per-turn ZIP budget across read_attachment calls -
{
  const eightMiB = Buffer.alloc(MAX_ZIP_ENTRY_BYTES, 0x61);
  const archive = zipBuffer([
    ...['a.bin', 'b.bin', 'c.bin', 'd.bin'].map(name => ({ name, data: eightMiB })),
    { name: 'tiny.txt', data: Buffer.from('z') },
  ]);
  const item = {
    id: 'att-1', name: 'big.zip', mime: 'application/zip', size: archive.length,
    path: '/attachments/att-1/big.zip',
  };
  const attachments = {
    items: [item],
    store: { read: id => {
      if (id !== item.id) throw Error('attachment_not_found');
      return { ...item, data: archive };
    } },
  };
  const model = { providerId: 'p', modelId: 'm', apiFormat: 'anthropic-messages', efforts: [], contextWindow: 200000, maxTokens: 1000 };
  const textEvents = value => [
    { type: 'content_block_start', content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: value } },
    { type: 'content_block_stop' },
  ];
  const toolEvents = (name, args, id) => [
    { type: 'content_block_start', content_block: { type: 'tool_use', id, name, input: {} } },
    { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: JSON.stringify(args) } },
    { type: 'content_block_stop' },
  ];
  const steps = [
    toolEvents('read_attachment', { id: 'att-1', entry: 'a.bin' }, 'r1'),
    toolEvents('read_attachment', { id: 'att-1', entry: 'b.bin' }, 'r2'),
    toolEvents('read_attachment', { id: 'att-1', entry: 'c.bin' }, 'r3'),
    toolEvents('read_attachment', { id: 'att-1', entry: 'd.bin' }, 'r4'),
    toolEvents('read_attachment', { id: 'att-1', entry: 'tiny.txt' }, 'r5'),
    textEvents('done'),
  ];
  const client = {
    requests: [],
    async stream({ request, onEvent }) {
      this.requests.push(request);
      const events = steps.shift();
      assert.ok(events, 'missing scripted response');
      for (const event of events) onEvent(event);
    },
  };
  const run = { id: 'r-zip', model, read: false, worker: null };
  const segments = await coordinate(run, {
    client,
    input: [{ role: 'user', content: 'read' }],
    check() {},
    files: { attachments },
  }, () => {});
  assert.deepEqual(segments, ['done']);
  assert.equal(client.requests.length, 6);
  const last = client.requests.at(-1);
  const results = [];
  for (const message of last.messages) {
    if (Array.isArray(message.content)) {
      for (const block of message.content) {
        if (block?.type === 'tool_result') results.push(block);
      }
    }
  }
  assert.equal(results.length, 5);
  for (const id of ['r1', 'r2', 'r3', 'r4']) {
    const result = results.find(block => block.tool_use_id === id);
    const parsed = JSON.parse(result.content);
    assert.equal(parsed.ok, true, id);
    assert.equal(parsed.size, MAX_ZIP_ENTRY_BYTES, id);
  }
  const overflow = JSON.parse(results.find(block => block.tool_use_id === 'r5').content);
  assert.equal(overflow.ok, false);
  assert.equal(overflow.error, 'zip_total_too_large');
}

console.log('PASS: P3a legacy copy precheck (128 MiB + actual bytes), selected-entry ZIP budget (32 MiB boundary and +1), no archive/unread limit');
