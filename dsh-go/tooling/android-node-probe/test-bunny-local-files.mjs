// SPDX-License-Identifier: AGPL-3.0-only
// P3d local file reference reader checks: synthetic 5 GiB ZIP64 range reads,
// binding provider error mapping, budgets, preview reference sends and UTF-8
// paging. Uses only in-memory synthetic providers; no real files or network.
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import {
  MAX_LOCAL_RANGE_BYTES,
  MAX_LOCAL_READ_BYTES,
  MAX_ZIP_COMPRESSED_BYTES,
  MAX_ZIP_PAGE,
  createLocalReadBudget,
  createBindingLocalFileProvider,
  createLocalFileReader,
} from './bunny-local-files.mjs';
import { MAX_ZIP_ENTRY_BYTES, MAX_ZIP_TOTAL_BYTES } from './bunny-attachments.mjs';
import { coordinate, fileOf, quoteOf } from './bunny-actions.mjs';
import { createPreviewSendController } from './bunny-preview.mjs';

const GIB = 1024 * 1024 * 1024;
const MIB = 1024 * 1024;
const FID = {
  virtual: 'lf_virtualzip000001',
  binding: 'lf_bindingfile0001',
  sequential: 'lf_seqstream000001',
  unknownSize: 'lf_unknownsize0001',
  nonSeekable: 'lf_nonseek00000001',
  buffer: 'lf_bufferfile0001',
  drift: 'lf_sizedrift000001',
  insufficient: 'lf_insufficient001',
  revoke: 'lf_revoke000000001',
  missing: 'lf_missingid000001',
  preview: 'lf_previewref00001',
  bigZip: 'lf_bigzip000000001',
  toolList: 'lf_toollist000001',
  legacy: 'att-legacy-0001',
};
const RAW_URI = 'content://media/external/RAW-PROVIDER-URI-MARKER';
const RAW_PATH = '/storage/emulated/0/RAW-PROVIDER-URI-MARKER';
const RAW_MARKER = 'RAW-PROVIDER-URI-MARKER';
const BIG_CONTENT_MARKER = 'UNSELECTED-BIG-BODY-MARKER-4G';

let passed = 0;
const failures = [];
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log('PASS: ' + name);
  } catch (error) {
    failures.push({ name, error });
    console.log('FAIL: ' + name + ' -> ' + String(error && error.message ? error.message : error));
  }
}

const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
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
    const nameBytes = Buffer.from(spec.name, 'utf8');
    const localNameBytes = spec.localName !== undefined ? Buffer.from(spec.localName, 'utf8') : nameBytes;
    const data = Buffer.isBuffer(spec.data) ? spec.data : Buffer.from(spec.data ?? '', 'utf8');
    const method = spec.method ?? 8;
    const compressed = spec.compressed ?? (method === 8 ? deflateRawSync(data) : data);
    const crc = spec.crc ?? crc32(data);
    const uncompressed = spec.declaredSize ?? data.length;
    const flags = spec.flags ?? (spec.encrypted ? 0x1 : 0);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(45, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(uncompressed, 22);
    local.writeUInt16LE(localNameBytes.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, localNameBytes, compressed);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(45, 4);
    central.writeUInt16LE(45, 6);
    central.writeUInt16LE(flags, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(compressed.length, 20);
    central.writeUInt32LE(uncompressed, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt32LE(0, 36);
    central.writeUInt32LE(spec.symlink ? ((0o120777 << 16) >>> 0) : 0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, nameBytes);
    offset += local.length + localNameBytes.length + compressed.length;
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

function buildVirtualZip() {
  const size = 5 * GIB;
  const base = 4 * GIB;
  const entryOffset = base + 0x1000;
  const dup1Offset = base + 0x3000;
  const dup2Offset = base + 0x4000;
  const bigOffset = base + 0x6000;
  const forbiddenStart = bigOffset;
  const forbiddenEnd = bigOffset + 0x1000;
  const fillerStart = base + 0x10000;
  const cdOffset = base + 0x40000;
  const zip64RecordOffset = base + 0x80000;
  const segments = [];
  const addSegment = (start, bytes) => segments.push({ start, bytes });
  const entryText = '// ENTRY-MARKER-5G-ZIP64-9c1f\n' + 'export const feature = "local reference reader";\n'.repeat(4);
  const entryBytes = Buffer.from(entryText, 'utf8');
  const dup1Text = 'DUP-ONE-MARKER-first copy';
  const dup2Text = 'DUP-TWO-MARKER-second copy';
  const dup1Bytes = Buffer.from(dup1Text, 'utf8');
  const dup2Bytes = Buffer.from(dup2Text, 'utf8');
  const bigUncompressed = 4 * GIB + 123456;
  const bigCompressed = 4 * GIB + 7890;
  const specs = [
    { name: 'src/feature/entry.js', data: entryBytes, method: 8, offset: entryOffset, local: true },
    { name: 'unrelated/big.bin', method: 8, offset: bigOffset, local: false, uncompressed: bigUncompressed, compressedSize: bigCompressed, zip64Sizes: true },
    { name: 'dup.txt', data: dup1Bytes, method: 8, offset: dup1Offset, local: true },
    { name: 'dup.txt', data: dup2Bytes, method: 8, offset: dup2Offset, local: true },
  ];
  let fillerCursor = fillerStart;
  for (let i = 0; i < 110; i += 1) {
    const name = 'pad/file-' + String(i).padStart(3, '0') + '.txt';
    const data = Buffer.from('p' + i, 'utf8');
    specs.push({ name, data, method: 0, offset: fillerCursor, local: true });
    fillerCursor += 30 + Buffer.byteLength(name, 'utf8') + data.length;
  }
  const centralRecords = [];
  const centralPositions = [];
  const entriesMeta = [];
  let cursorCD = cdOffset;
  function addRecord(spec) {
    const nameBytes = Buffer.from(spec.name, 'utf8');
    const data = spec.data ?? Buffer.alloc(0);
    const method = spec.method ?? 8;
    const compressed = method === 8 ? deflateRawSync(data) : data;
    const crc = crc32(data);
    const uncompressed = spec.uncompressed ?? data.length;
    const compressedSize = spec.compressedSize ?? compressed.length;
    if (spec.local) {
      const local = Buffer.alloc(30);
      local.writeUInt32LE(0x04034b50, 0);
      local.writeUInt16LE(45, 4);
      local.writeUInt16LE(0, 6);
      local.writeUInt16LE(method, 8);
      local.writeUInt32LE(crc, 14);
      local.writeUInt32LE(compressedSize, 18);
      local.writeUInt32LE(uncompressed, 22);
      local.writeUInt16LE(nameBytes.length, 26);
      local.writeUInt16LE(0, 28);
      addSegment(spec.offset, Buffer.concat([local, nameBytes, compressed]));
    }
    const zip64Offset = spec.offset > 0xFFFFFFFF;
    const zip64Sizes = spec.zip64Sizes === true;
    const extraPayload = [];
    if (zip64Sizes) {
      const sizes = Buffer.alloc(16);
      sizes.writeBigUInt64LE(BigInt(uncompressed), 0);
      sizes.writeBigUInt64LE(BigInt(compressedSize), 8);
      extraPayload.push(sizes);
    }
    if (zip64Offset) {
      const loc = Buffer.alloc(8);
      loc.writeBigUInt64LE(BigInt(spec.offset), 0);
      extraPayload.push(loc);
    }
    let extra = Buffer.alloc(0);
    if (extraPayload.length) {
      const payload = Buffer.concat(extraPayload);
      extra = Buffer.alloc(4 + payload.length);
      extra.writeUInt16LE(0x0001, 0);
      extra.writeUInt16LE(payload.length, 2);
      payload.copy(extra, 4);
    }
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(45, 4);
    central.writeUInt16LE(45, 6);
    central.writeUInt16LE(0, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(zip64Sizes ? 0xFFFFFFFF : compressedSize, 20);
    central.writeUInt32LE(zip64Sizes ? 0xFFFFFFFF : uncompressed, 24);
    central.writeUInt16LE(nameBytes.length, 28);
    central.writeUInt16LE(extra.length, 30);
    central.writeUInt32LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt32LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(zip64Offset ? 0xFFFFFFFF : spec.offset, 42);
    const record = Buffer.concat([central, nameBytes, extra]);
    centralPositions.push(cursorCD);
    entriesMeta.push({
      name: spec.name, id: 'ze_' + cursorCD.toString(16), centralOffset: cursorCD,
      compressedSize, uncompressedSize: uncompressed,
    });
    centralRecords.push(record);
    cursorCD += record.length;
  }
  for (const spec of specs) addRecord(spec);
  const centralBytes = Buffer.concat(centralRecords);
  addSegment(cdOffset, centralBytes);
  const totalEntries = specs.length;
  const zip64Record = Buffer.alloc(56);
  zip64Record.writeUInt32LE(0x06064b50, 0);
  zip64Record.writeBigUInt64LE(44n, 4);
  zip64Record.writeUInt16LE(45, 12);
  zip64Record.writeUInt16LE(45, 14);
  zip64Record.writeUInt32LE(0, 16);
  zip64Record.writeUInt32LE(0, 20);
  zip64Record.writeBigUInt64LE(BigInt(totalEntries), 24);
  zip64Record.writeBigUInt64LE(BigInt(totalEntries), 32);
  zip64Record.writeBigUInt64LE(BigInt(centralBytes.length), 40);
  zip64Record.writeBigUInt64LE(BigInt(cdOffset), 48);
  addSegment(zip64RecordOffset, zip64Record);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeUInt32LE(0, 4);
  locator.writeBigUInt64LE(BigInt(zip64RecordOffset), 8);
  locator.writeUInt32LE(1, 16);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(0xFFFF, 8);
  eocd.writeUInt16LE(0xFFFF, 10);
  eocd.writeUInt32LE(0xFFFFFFFF, 12);
  eocd.writeUInt32LE(0xFFFFFFFF, 16);
  eocd.writeUInt16LE(0, 20);
  addSegment(size - 42, Buffer.concat([locator, eocd]));
  segments.sort((a, b) => a.start - b.start);
  return {
    size, base, cdOffset, bigOffset, forbiddenStart, forbiddenEnd,
    entryText, entryBytes, dup1Text, dup2Text, dup1Bytes, dup2Bytes,
    bigUncompressed, bigCompressed, segments, entries: entriesMeta,
    entryId: entriesMeta.find(entry => entry.name === 'src/feature/entry.js').id,
    dupIds: entriesMeta.filter(entry => entry.name === 'dup.txt').map(entry => entry.id),
    totalEntries,
    cursorAfter60: String(centralPositions[60]),
    cursorAfter100: String(centralPositions[100]),
  };
}

function createVirtualProvider(layout, fileId) {
  const state = { calls: [], totalBytes: 0, peakReadLength: 0, infoCalls: 0 };
  const provider = {
    RAW_PROVIDER_URI_MARKER: RAW_URI,
    STORAGE_PATH_MARKER: RAW_PATH,
    state,
    async info(id) {
      state.infoCalls += 1;
      if (id !== fileId) throw Error('local_file_unavailable');
      return { size: layout.size, seekable: true };
    },
    async read(id, offset, length) {
      if (id !== fileId) throw Error('local_file_unavailable');
      state.calls.push({ offset, length });
      if (length > state.peakReadLength) state.peakReadLength = length;
      const take = Math.max(0, Math.min(length, layout.size - offset));
      const out = Buffer.alloc(take);
      for (const segment of layout.segments) {
        if (segment.start >= offset + take) break;
        const segEnd = segment.start + segment.bytes.length;
        if (segEnd <= offset) continue;
        const from = Math.max(offset, segment.start);
        const to = Math.min(offset + take, segEnd);
        segment.bytes.copy(out, from - offset, from - segment.start, to - segment.start);
      }
      state.totalBytes += out.byteLength;
      return out;
    },
  };
  return { provider, state };
}

function createBufferProvider(bytes, fileId, options = {}) {
  const calls = [];
  const provider = {
    async info(id) {
      if (id !== fileId) throw Error('local_file_unavailable');
      if (options.info) return options.info();
      return {
        size: options.size !== undefined ? options.size : bytes.length,
        seekable: options.seekable !== undefined ? options.seekable : true,
      };
    },
    async read(id, offset, length) {
      if (id !== fileId) throw Error('local_file_unavailable');
      calls.push({ offset, length });
      if (options.read) return options.read(offset, length);
      return bytes.subarray(offset, Math.min(bytes.length, offset + length));
    },
  };
  return { provider, calls };
}

function anthropicModel() {
  return { providerId: 'p', modelId: 'm', apiFormat: 'anthropic-messages', efforts: [], contextWindow: 4_000_000, maxTokens: 1000 };
}

function textEvents(value) {
  return [
    { type: 'content_block_start', content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', delta: { type: 'text_delta', text: value } },
    { type: 'content_block_stop' },
  ];
}

function toolEvents(name, args, id) {
  return [
    { type: 'content_block_start', content_block: { type: 'tool_use', id, name, input: {} } },
    { type: 'content_block_delta', delta: { type: 'input_json_delta', partial_json: JSON.stringify(args) } },
    { type: 'content_block_stop' },
  ];
}

function scriptedClient(steps, onBeforeStep) {
  return {
    requests: [],
    calls: [],
    uploadCalls: 0,
    async upload() {
      this.uploadCalls += 1;
      throw Error('unexpected_upload');
    },
    async stream({ request, onEvent }) {
      const index = this.calls.length;
      this.calls.push('stream');
      this.requests.push(request);
      if (onBeforeStep) onBeforeStep(index);
      const events = typeof steps[index] === 'function' ? steps[index]() : steps[index];
      assert.ok(events, 'missing scripted response at step ' + index);
      for (const event of events) onEvent(event);
    },
  };
}

function toolResults(request) {
  const results = [];
  for (const message of request.messages) {
    if (Array.isArray(message.content)) {
      for (const block of message.content) if (block?.type === 'tool_result') results.push(block);
    }
  }
  return results;
}

async function runTurn(files, steps, onBeforeStep) {
  const client = scriptedClient(steps, onBeforeStep);
  const run = { id: 'run-local-files', model: anthropicModel(), read: false, worker: null };
  const segments = await coordinate(run, {
    client,
    input: [{ role: 'user', content: '请读取这个文件' }],
    check() {},
    files,
  }, () => {});
  return { client, run, segments };
}

function hasLoneSurrogate(value) {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xD800 && code <= 0xDBFF) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xDC00 && next <= 0xDFFF)) return true;
      i += 1;
    } else if (code >= 0xDC00 && code <= 0xDFFF) {
      return true;
    }
  }
  return false;
}

const VIRTUAL_ZIP = buildVirtualZip();

await test('quote metadata keeps an opaque message ID, strips extra fields and accepts legacy records',()=>{
  const legacy={role:'assistant',text:'source'};
  const quote={...legacy,messageId:'assistant-123-0'};
  assert.deepEqual(quoteOf({...quote,sessionId:'other'}),quote);
  assert.deepEqual(quoteOf(legacy),legacy);
  for(const messageId of ['',42,'a b','x'.repeat(257)]){
    assert.deepEqual(quoteOf({...legacy,messageId}),legacy);
  }
});

await test('exports and virtual ZIP layout limits', async () => {
  assert.equal(MAX_LOCAL_RANGE_BYTES, 64 * 1024);
  assert.equal(MAX_LOCAL_READ_BYTES, 64 * MIB);
  assert.equal(MAX_ZIP_COMPRESSED_BYTES, 16 * MIB);
  assert.equal(MAX_ZIP_PAGE, 100);
  assert.equal(MAX_ZIP_ENTRY_BYTES, 8 * MIB);
  assert.equal(MAX_ZIP_TOTAL_BYTES, 32 * MIB);
  assert.deepEqual(createLocalReadBudget(), { used: 0 });
  assert.equal(VIRTUAL_ZIP.size, 5 * GIB);
  assert.equal(VIRTUAL_ZIP.totalEntries, 114);
});

await test('5 GiB ZIP64 listZip pagination, unread huge entry, cursor validation', async () => {
  const layout = VIRTUAL_ZIP;
  const { provider } = createVirtualProvider(layout, FID.virtual);
  const reader = createLocalFileReader({ provider });
  await assert.rejects(reader.listZip(FID.virtual, { limit: MAX_ZIP_PAGE + 1 }), /invalid_request/);
  await assert.rejects(reader.listZip(FID.virtual, { limit: 0 }), /invalid_request/);
  await assert.rejects(reader.listZip(FID.virtual, { cursor: 'not-a-number' }), /invalid_request/);
  const page1 = await reader.listZip(FID.virtual, { limit: 100 });
  assert.equal(page1.entries.length, 100);
  assert.equal(page1.totalEntries, layout.totalEntries);
  assert.equal(page1.nextCursor, layout.cursorAfter100);
  assert.equal(typeof page1.nextCursor, 'string');
  const page2 = await reader.listZip(FID.virtual, { cursor: page1.nextCursor, limit: 100 });
  assert.equal(page2.entries.length, 14);
  assert.equal(page2.nextCursor, null);
  assert.equal(page2.totalEntries, layout.totalEntries);
  const entries = [...page1.entries, ...page2.entries];
  assert.equal(entries.length, 114);
  assert.equal(new Set(entries.map(entry => entry.id)).size, 114);
  const entry = entries.find(item => item.name === 'src/feature/entry.js');
  assert.ok(entry && entry.id.startsWith('ze_'));
  assert.equal(entry.size, layout.entryBytes.length);
  assert.equal(entry.method, 8);
  const big = entries.find(item => item.name === 'unrelated/big.bin');
  assert.ok(big);
  assert.equal(big.size, layout.bigUncompressed);
  assert.equal(big.compressedSize, layout.bigCompressed);
  assert.ok(big.size > 4 * GIB && big.compressedSize > 4 * GIB);
  const dups = entries.filter(item => item.name === 'dup.txt');
  assert.equal(dups.length, 2);
  assert.notEqual(dups[0].id, dups[1].id);
  assert.equal(entries.filter(item => item.name.startsWith('pad/file-')).length, 110);
});

await test('5 GiB ZIP64 readZipEntry by id/name/duplicates with bounded provider ranges', async () => {
  const layout = VIRTUAL_ZIP;
  const { provider, state } = createVirtualProvider(layout, FID.virtual);
  const heapBefore = process.memoryUsage().heapUsed;
  const reader = createLocalFileReader({ provider });
  const byId = await reader.readZipEntry(FID.virtual, layout.entryId);
  assert.equal(byId.toString('utf8'), layout.entryText);
  const byName = await reader.readZipEntry(FID.virtual, 'src/feature/entry.js');
  assert.equal(byName.toString('utf8'), layout.entryText);
  await assert.rejects(reader.readZipEntry(FID.virtual, 'dup.txt'), /ambiguous_entry/);
  assert.equal(layout.dupIds.length, 2);
  const dupA = await reader.readZipEntry(FID.virtual, layout.dupIds[0]);
  const dupB = await reader.readZipEntry(FID.virtual, layout.dupIds[1]);
  assert.equal(dupA.toString('utf8'), layout.dup1Text);
  assert.equal(dupB.toString('utf8'), layout.dup2Text);
  assert.notEqual(dupA.toString('utf8'), dupB.toString('utf8'));
  const heapAfter = process.memoryUsage().heapUsed;
  const heapDelta = heapAfter - heapBefore;
  const stats = reader.stats();
  assert.equal(stats.readBytes, state.totalBytes);
  assert.equal(stats.zipBytes, 2 * layout.entryBytes.length + layout.dup1Bytes.length + layout.dup2Bytes.length);
  assert.ok(stats.zipBytes > 0 && stats.zipBytes < 64 * 1024);
  assert.ok(state.calls.length > 0);
  assert.equal(state.peakReadLength, MAX_LOCAL_RANGE_BYTES);
  for (const call of state.calls) {
    assert.ok(call.length >= 1 && call.length <= MAX_LOCAL_RANGE_BYTES);
    assert.ok(call.offset >= 0 && call.offset + call.length <= layout.size);
    assert.ok(!(call.offset < layout.forbiddenEnd && call.offset + call.length > layout.forbiddenStart), 'read touched unselected big region');
  }
  assert.ok(state.totalBytes < 4 * MIB);
  assert.ok(heapDelta < 64 * MIB, 'heap delta too large: ' + heapDelta);
  console.log('INFO: virtual-zip calls=' + state.calls.length + ' peak=' + state.peakReadLength + ' totalBytes=' + state.totalBytes + ' heapDelta=' + heapDelta + ' stats=' + JSON.stringify(stats));
});

await test('coordinate reference ZIP turn uses bounded reads and leaks no raw URI or unselected data', async () => {
  const layout = VIRTUAL_ZIP;
  const { provider, state } = createVirtualProvider(layout, FID.virtual);
  const item = { id: FID.virtual, name: 'project.zip', mime: 'application/zip', size: layout.size, seekable: true, kind: 'reference' };
  const steps = [
    toolEvents('list_attachments', {}, 'call-list'),
    toolEvents('read_attachment', { id: item.id, limit: 60 }, 'call-page1'),
    toolEvents('read_attachment', { id: item.id, cursor: layout.cursorAfter60, limit: 60 }, 'call-page2'),
    toolEvents('read_attachment', { id: item.id, entry: layout.entryId }, 'call-entry'),
    textEvents('最终完成：已读取入口'),
  ];
  const { client, segments } = await runTurn({ attachments: { items: [item], provider } }, steps);
  assert.deepEqual(segments, ['最终完成：已读取入口']);
  assert.equal(client.requests.length, 5);
  assert.deepEqual(client.calls, ['stream', 'stream', 'stream', 'stream', 'stream']);
  assert.equal(client.uploadCalls, 0);
  const results = toolResults(client.requests.at(-1));
  assert.equal(results.length, 4);
  const byId = new Map(results.map(block => [block.tool_use_id, block]));
  const list = JSON.parse(byId.get('call-list').content);
  assert.equal(list.ok, true);
  assert.equal(list.total, 1);
  assert.deepEqual(list.attachments, [{ id: item.id, name: 'project.zip', mime: 'application/zip', size: layout.size, reference: true }]);
  assert.equal('path' in list.attachments[0], false);
  const page1 = JSON.parse(byId.get('call-page1').content);
  assert.equal(page1.ok, true);
  assert.equal(page1.zip, true);
  assert.equal(page1.entries.length, 60);
  assert.equal(page1.nextCursor, layout.cursorAfter60);
  assert.equal(page1.totalEntries, layout.totalEntries);
  assert.equal(page1.truncated, true);
  const page2 = JSON.parse(byId.get('call-page2').content);
  assert.equal(page2.ok, true);
  assert.equal(page2.entries.length, 54);
  assert.equal(page2.nextCursor, null);
  assert.equal(page2.truncated, false);
  const names = [...page1.entries, ...page2.entries].map(entry => entry.name);
  assert.equal(names.filter(name => name === 'dup.txt').length, 2);
  assert.ok(names.includes('src/feature/entry.js'));
  assert.ok(names.includes('unrelated/big.bin'));
  const entryResult = JSON.parse(byId.get('call-entry').content);
  assert.equal(entryResult.ok, true);
  assert.equal(entryResult.entry, layout.entryId);
  assert.equal(entryResult.truncated, false);
  assert.ok(entryResult.text.includes('ENTRY-MARKER-5G-ZIP64-9c1f'));
  assert.equal(entryResult.size, layout.entryBytes.length);
  const serialized = client.requests.map(request => JSON.stringify(request));
  const all = serialized.join('\n');
  assert.ok(!all.includes('content://'));
  assert.ok(!all.includes('/storage/'));
  assert.ok(!all.includes(RAW_MARKER));
  assert.ok(!all.includes(BIG_CONTENT_MARKER));
  assert.ok(!all.includes('UEsDB'));
  const requestBytes = serialized.reduce((sum, text) => sum + Buffer.byteLength(text, 'utf8'), 0);
  assert.ok(requestBytes < 200 * 1024, 'request bytes too large: ' + requestBytes);
  assert.ok(state.totalBytes < 4 * MIB);
  assert.equal(state.peakReadLength, MAX_LOCAL_RANGE_BYTES);
  for (const call of state.calls) {
    assert.ok(call.length <= MAX_LOCAL_RANGE_BYTES);
    assert.ok(!(call.offset < layout.forbiddenEnd && call.offset + call.length > layout.forbiddenStart));
  }
  console.log('INFO: coordinate-zip requests=' + client.requests.length + ' requestBytes=' + requestBytes + ' providerCalls=' + state.calls.length + ' providerBytes=' + state.totalBytes);
});

await test('binding provider parses info JSON/object, reads Uint8Array/ArrayBuffer and maps errors', async () => {
  assert.equal(createBindingLocalFileProvider(null), null);
  assert.equal(createBindingLocalFileProvider({}), null);
  let infoId = null;
  const binding = {
    async bunnyInfo(id) { infoId = id; return JSON.stringify({ size: 1234, seekable: true }); },
    async bunnyRead() { return new Uint8Array([1, 2, 3]); },
  };
  const provider = createBindingLocalFileProvider(binding);
  assert.deepEqual(await provider.info(FID.binding), { size: 1234, seekable: true });
  assert.equal(infoId, FID.binding);
  const bytes = await provider.read(FID.binding, 5, 3);
  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual(Array.from(bytes), [1, 2, 3]);

  const objectProvider = createBindingLocalFileProvider({
    async bunnyInfo() { return { size: 7, seekable: false }; },
    async bunnyRead(id, offset, length) {
      assert.equal(id, FID.binding);
      assert.equal(offset, 0);
      assert.equal(length, 4);
      return new Uint8Array([9, 8, 7, 6]).buffer;
    },
  });
  assert.deepEqual(await objectProvider.info(FID.binding), { size: 7, seekable: false });
  const fromArrayBuffer = await objectProvider.read(FID.binding, 0, 4);
  assert.ok(fromArrayBuffer instanceof Uint8Array);
  assert.deepEqual(Array.from(fromArrayBuffer), [9, 8, 7, 6]);

  const missingSizeProvider = createBindingLocalFileProvider({
    async bunnyInfo() { return JSON.stringify({ seekable: true }); },
    async bunnyRead() { return new Uint8Array(0); },
  });
  assert.deepEqual(await missingSizeProvider.info(FID.binding), { size: null, seekable: true });

  const badReturn = createBindingLocalFileProvider({
    async bunnyInfo() { return { size: 1, seekable: true }; },
    async bunnyRead() { return 'not bytes'; },
  });
  await assert.rejects(badReturn.read(FID.binding, 0, 1), /local_file_unavailable/);
  const badInfo = createBindingLocalFileProvider({
    async bunnyInfo() { return JSON.stringify({ size: -1, seekable: true }); },
    async bunnyRead() { return new Uint8Array(0); },
  });
  await assert.rejects(badInfo.info(FID.binding), /local_file_unavailable/);
  const brokenJson = createBindingLocalFileProvider({
    async bunnyInfo() { return '{not-json'; },
    async bunnyRead() { return new Uint8Array(0); },
  });
  await assert.rejects(brokenJson.info(FID.binding), /local_file_unavailable/);

  const revokedInfo = createBindingLocalFileProvider({
    async bunnyInfo() { throw Object.assign(Error('permission revoked at ' + RAW_PATH), { code: 'local_file_revoked' }); },
    async bunnyRead() { return new Uint8Array(0); },
  });
  const revokedInfoErr = await revokedInfo.info(FID.binding).then(() => null, error => error);
  assert.ok(revokedInfoErr);
  assert.equal(revokedInfoErr.message, 'local_file_revoked');
  assert.ok(!revokedInfoErr.message.includes(RAW_PATH) && !revokedInfoErr.message.includes('/storage/'));

  const sensitiveInfo = createBindingLocalFileProvider({
    async bunnyInfo() { throw Error('open failed: ' + RAW_PATH + ' token=secret'); },
    async bunnyRead() { return new Uint8Array(0); },
  });
  const sensitiveInfoErr = await sensitiveInfo.info(FID.binding).then(() => null, error => error);
  assert.ok(sensitiveInfoErr);
  assert.equal(sensitiveInfoErr.message, 'local_file_unavailable');
  assert.ok(!sensitiveInfoErr.message.includes('storage') && !sensitiveInfoErr.message.includes('secret'));

  const sensitiveRead = createBindingLocalFileProvider({
    async bunnyInfo() { return { size: 10, seekable: true }; },
    async bunnyRead() { throw Object.assign(Error('EACCES ' + RAW_PATH), { code: 'EACCES' }); },
  });
  const sensitiveReadErr = await sensitiveRead.read(FID.binding, 0, 1).then(() => null, error => error);
  assert.ok(sensitiveReadErr);
  assert.equal(sensitiveReadErr.message, 'local_file_unavailable');
  assert.ok(!sensitiveReadErr.message.includes('storage'));
  const revokedRead = createBindingLocalFileProvider({
    async bunnyInfo() { return { size: 10, seekable: true }; },
    async bunnyRead() { throw Error('local_file_revoked'); },
  });
  const revokedReadErr = await revokedRead.read(FID.binding, 0, 1).then(() => null, error => error);
  assert.ok(revokedReadErr);
  assert.equal(revokedReadErr.message, 'local_file_revoked');

  let captured = null;
  const okProvider = createBindingLocalFileProvider({
    async bunnyInfo() { return { size: 100000, seekable: true }; },
    async bunnyRead(id, offset, length) { captured = { id, offset, length }; return new Uint8Array(1); },
  });
  await assert.rejects(okProvider.read(FID.binding, 0, MAX_LOCAL_RANGE_BYTES + 1), /invalid_request/);
  await assert.rejects(okProvider.read(FID.binding, 0, 0), /invalid_request/);
  await assert.rejects(okProvider.read(FID.binding, -1, 10), /invalid_request/);
  await assert.rejects(okProvider.read(FID.binding, 1.5, 10), /invalid_request/);
  await assert.rejects(okProvider.read('bad_id', 0, 10), /invalid_file/);
  await assert.rejects(okProvider.info('bad_id'), /invalid_file/);
  assert.equal(captured, null);
  const boundary = await okProvider.read(FID.binding, 0, MAX_LOCAL_RANGE_BYTES);
  assert.equal(boundary.byteLength, 1);
  assert.deepEqual(captured, { id: FID.binding, offset: 0, length: MAX_LOCAL_RANGE_BYTES });
});

await test('unknown-size non-seekable stream pages readText and maps out-of-order offset to not_seekable', async () => {
  const text = '顺序流分页内容:-' + '0123456789中文测试'.repeat(20);
  const source = Buffer.from(text, 'utf8');
  function seqProvider() {
    const state = { buffered: Buffer.alloc(0), calls: [] };
    const provider = {
      async info(id) {
        if (id !== FID.sequential) throw Error('local_file_unavailable');
        return { size: null, seekable: false };
      },
      async read(id, offset, length) {
        if (id !== FID.sequential) throw Error('local_file_unavailable');
        state.calls.push({ offset, length });
        if (offset > state.buffered.length) throw Error('not_seekable');
        const end = Math.min(source.length, offset + length);
        if (end > state.buffered.length) {
          state.buffered = Buffer.concat([state.buffered, source.subarray(state.buffered.length, end)]);
        }
        return state.buffered.subarray(offset, Math.min(end, state.buffered.length));
      },
    };
    return { provider, state };
  }
  const { provider } = seqProvider();
  const reader = createLocalFileReader({ provider });
  let cursor = 0;
  let collected = '';
  let chunks = 0;
  let finished = false;
  for (let i = 0; i < 200; i += 1) {
    const res = await reader.readText(FID.sequential, { offset: cursor, limit: 20 });
    assert.equal(res.offset, cursor);
    assert.equal(res.binary, false);
    assert.equal(res.size, null);
    assert.equal(res.nextOffset, cursor + Buffer.byteLength(res.text, 'utf8'));
    collected += res.text;
    chunks += 1;
    if (!res.truncated) {
      finished = true;
      break;
    }
    assert.ok(res.nextOffset > cursor, 'nextOffset must advance');
    cursor = res.nextOffset;
  }
  assert.equal(finished, true);
  assert.equal(collected, text);
  assert.ok(chunks > 1);

  const { provider: jumpProvider } = seqProvider();
  const jumpReader = createLocalFileReader({ provider: jumpProvider });
  const jumpErr = await jumpReader.readText(FID.sequential, { offset: 50, limit: 10 }).then(() => null, error => error);
  assert.ok(jumpErr);
  assert.equal(jumpErr.message, 'not_seekable');
});

await test('size_unknown and not_seekable guards for ZIP listing', async () => {
  const bytes = Buffer.from('not really a zip');
  const unknown = createLocalFileReader({
    provider: createBufferProvider(bytes, FID.unknownSize, { info: () => ({ size: null, seekable: true }) }).provider,
  });
  await assert.rejects(unknown.listZip(FID.unknownSize), /size_unknown/);
  await assert.rejects(unknown.readZipEntry(FID.unknownSize, 'a.txt'), /size_unknown/);
  const nonSeekable = createLocalFileReader({
    provider: createBufferProvider(bytes, FID.nonSeekable, { seekable: false }).provider,
  });
  await assert.rejects(nonSeekable.listZip(FID.nonSeekable), /not_seekable/);
  await assert.rejects(nonSeekable.readZipEntry(FID.nonSeekable, 'a.txt'), /not_seekable/);
});

await test('insufficient_space maps through reader and read_attachment tool', async () => {
  const provider = {
    async info() { return { size: 10, seekable: true }; },
    async read() { throw Object.assign(Error('no space on device ' + RAW_PATH), { code: 'insufficient_space' }); },
  };
  const reader = createLocalFileReader({ provider });
  const err = await reader.readText(FID.insufficient, { offset: 0, limit: 5 }).then(() => null, error => error);
  assert.ok(err);
  assert.equal(err.message, 'insufficient_space');
  assert.ok(!err.message.includes('/storage/'));
  const item = { id: FID.insufficient, name: 'note.txt', mime: 'text/plain', size: 10, seekable: true, kind: 'reference' };
  const steps = [toolEvents('read_attachment', { id: item.id }, 'c1'), textEvents('空间不足后仍可回复')];
  const { client, segments } = await runTurn({ attachments: { items: [item], provider } }, steps);
  assert.deepEqual(segments, ['空间不足后仍可回复']);
  const results = toolResults(client.requests.at(-1));
  assert.equal(results.length, 1);
  assert.deepEqual(JSON.parse(results[0].content), { ok: false, error: 'insufficient_space' });
});

await test('local_file_revoked hides content and coordinate still finishes the chat turn', async () => {
  const fileId = FID.revoke;
  const content = Buffer.from('P3D-REVOKED-CONTENT-MARKER');
  let revoked = false;
  const provider = {
    async info(id) {
      if (id !== fileId) throw Error('local_file_unavailable');
      if (revoked) throw Error('local_file_revoked');
      return { size: content.length, seekable: false };
    },
    async read(id, offset, length) {
      if (id !== fileId) throw Error('local_file_unavailable');
      if (revoked) throw Error('local_file_revoked');
      return content.subarray(offset, Math.min(content.length, offset + length));
    },
  };
  const item = { id: fileId, name: 'revoke.txt', mime: 'text/plain', size: content.length, seekable: false, kind: 'reference' };
  const steps = [
    toolEvents('read_attachment', { id: fileId }, 'c1'),
    toolEvents('read_attachment', { id: fileId }, 'c2'),
    textEvents('撤销后仍可继续聊天'),
  ];
  const { client, segments } = await runTurn({ attachments: { items: [item], provider } }, steps, index => {
    if (index === 1) revoked = true;
  });
  assert.deepEqual(segments, ['撤销后仍可继续聊天']);
  const results = toolResults(client.requests.at(-1));
  assert.equal(results.length, 2);
  const first = JSON.parse(results.find(block => block.tool_use_id === 'c1').content);
  const second = JSON.parse(results.find(block => block.tool_use_id === 'c2').content);
  assert.equal(first.ok, true);
  assert.ok(first.text.includes('P3D-REVOKED-CONTENT-MARKER'));
  assert.deepEqual(second, { ok: false, error: 'local_file_revoked' });
  assert.equal('text' in second, false);
  assert.ok(!JSON.stringify(second).includes('P3D-REVOKED-CONTENT-MARKER'));
});

await test('read_attachment with an id outside current items returns attachment_not_found', async () => {
  const item = { id: FID.toolList, name: 'other.txt', mime: 'text/plain', size: 3, seekable: false, kind: 'reference' };
  const steps = [
    toolEvents('read_attachment', { id: FID.missing }, 'c1'),
    textEvents('完成后继续'),
  ];
  const { client, segments } = await runTurn({ attachments: { items: [item] } }, steps);
  assert.deepEqual(segments, ['完成后继续']);
  const results = toolResults(client.requests.at(-1));
  assert.equal(results.length, 1);
  assert.deepEqual(JSON.parse(results[0].content), { ok: false, error: 'attachment_not_found' });
});

await test('ZIP entry errors: CRC, encryption, unsupported method, oversized entry', async () => {
  const badCrc = zipBuffer([{ name: 'bad.txt', data: Buffer.from('hello'), crc: 12345 }]);
  const crcReader = createLocalFileReader({ provider: createBufferProvider(badCrc, FID.buffer).provider });
  await assert.rejects(crcReader.readZipEntry(FID.buffer, 'bad.txt'), /invalid_zip/);

  const encrypted = zipBuffer([{ name: 'enc.txt', data: Buffer.from('secret'), encrypted: true }]);
  const encReader = createLocalFileReader({ provider: createBufferProvider(encrypted, FID.buffer).provider });
  const encList = await encReader.listZip(FID.buffer, { limit: 10 });
  assert.equal(encList.entries.length, 1);
  assert.equal(encList.entries[0].encrypted, true);
  await assert.rejects(encReader.readZipEntry(FID.buffer, 'enc.txt'), /zip_encrypted/);

  const method = zipBuffer([{ name: 'm.txt', data: Buffer.from('abc'), method: 12 }]);
  const methodReader = createLocalFileReader({ provider: createBufferProvider(method, FID.buffer).provider });
  const methodList = await methodReader.listZip(FID.buffer, { limit: 10 });
  assert.equal(methodList.entries[0].method, 12);
  await assert.rejects(methodReader.readZipEntry(FID.buffer, 'm.txt'), /zip_unsupported_method/);

  const oversized = zipBuffer([{ name: 'huge.txt', data: Buffer.from('x'), declaredSize: MAX_ZIP_ENTRY_BYTES + 1 }]);
  const oversizeReader = createLocalFileReader({ provider: createBufferProvider(oversized, FID.buffer).provider });
  const oversizeList = await oversizeReader.listZip(FID.buffer, { limit: 10 });
  assert.equal(oversizeList.entries[0].size, MAX_ZIP_ENTRY_BYTES + 1);
  await assert.rejects(oversizeReader.readZipEntry(FID.buffer, 'huge.txt'), /zip_entry_too_large/);
});

await test('ZIP entry guards: local name mismatch, traversal, symlink, missing entry', async () => {
  const mismatch = zipBuffer([{ name: 'ok.txt', localName: 'evil.txt', data: Buffer.from('hi') }]);
  const mismatchReader = createLocalFileReader({ provider: createBufferProvider(mismatch, FID.buffer).provider });
  await assert.rejects(mismatchReader.readZipEntry(FID.buffer, 'ok.txt'), /invalid_zip/);

  const traversal = zipBuffer([{ name: '../evil.txt', data: Buffer.from('x') }]);
  const traversalReader = createLocalFileReader({ provider: createBufferProvider(traversal, FID.buffer).provider });
  await assert.rejects(traversalReader.listZip(FID.buffer), /invalid_entry/);
  await assert.rejects(traversalReader.readZipEntry(FID.buffer, '../evil.txt'), /invalid_entry/);

  const nestedTraversal = zipBuffer([{ name: 'a/../b.txt', data: Buffer.from('x') }]);
  const nestedReader = createLocalFileReader({ provider: createBufferProvider(nestedTraversal, FID.buffer).provider });
  await assert.rejects(nestedReader.listZip(FID.buffer), /invalid_entry/);

  const symlink = zipBuffer([{ name: 'link.txt', data: Buffer.from('/etc/passwd'), symlink: true }]);
  const symlinkReader = createLocalFileReader({ provider: createBufferProvider(symlink, FID.buffer).provider });
  const symlinkList = await symlinkReader.listZip(FID.buffer);
  assert.equal(symlinkList.entries.length, 1);
  assert.equal(symlinkList.entries[0].symlink, true);
  await assert.rejects(symlinkReader.readZipEntry(FID.buffer, 'link.txt'), /invalid_entry/);

  const valid = zipBuffer([{ name: 'safe.txt', data: Buffer.from('safe') }]);
  const validReader = createLocalFileReader({ provider: createBufferProvider(valid, FID.buffer).provider });
  await assert.rejects(validReader.readZipEntry(FID.buffer, 'missing.txt'), /entry_not_found/);
  await assert.rejects(validReader.readZipEntry(FID.buffer, 'a/../safe.txt'), /invalid_entry/);
});

await test('source_changed when provider info size changes mid-read', async () => {
  let infoCalls = 0;
  const provider = {
    async info() { infoCalls += 1; return { size: infoCalls === 1 ? 10 : 11, seekable: true }; },
    async read(id, offset, length) { return Buffer.from('helloworld').subarray(offset, offset + length); },
  };
  const reader = createLocalFileReader({ provider });
  await assert.rejects(reader.readText(FID.drift, { offset: 0, limit: 5 }), /source_changed/);
});

await test('reader-level repeated readText hits local_budget_exceeded', async () => {
  const content = Buffer.from('a'.repeat(500));
  const { provider, calls } = createBufferProvider(content, FID.buffer);
  const reader = createLocalFileReader({ provider, maxReadBytes: 150 });
  let cursor = 0;
  let successes = 0;
  let caught = null;
  for (let i = 0; i < 10; i += 1) {
    try {
      const res = await reader.readText(FID.buffer, { offset: cursor, limit: 10 });
      successes += 1;
      cursor = res.nextOffset;
    } catch (error) {
      caught = error;
      break;
    }
  }
  assert.ok(caught);
  assert.equal(caught.message, 'local_budget_exceeded');
  assert.equal(successes, 3);
  assert.equal(calls.length, 3);
  assert.equal(reader.stats().readBytes, 129);
  assert.equal(reader.stats().zipBytes, 0);
});

await test('tool-level shared zip budget: four 8 MiB entries succeed, fifth returns zip_total_too_large', async () => {
  const zeros = Buffer.alloc(8 * MIB);
  const compressedZeros = deflateRawSync(zeros);
  const zerosCrc = crc32(zeros);
  const names = ['a.bin', 'b.bin', 'c.bin', 'd.bin'];
  const archive = zipBuffer(names.map(name => ({
    name, data: Buffer.alloc(0), method: 8, compressed: compressedZeros, crc: zerosCrc, declaredSize: 8 * MIB,
  })));
  const item = { id: FID.bigZip, name: 'big.zip', mime: 'application/zip', size: archive.length, seekable: true, kind: 'reference' };
  const { provider } = createBufferProvider(archive, FID.bigZip);
  const steps = [
    ...names.map((name, index) => toolEvents('read_attachment', { id: item.id, entry: name }, 'budget-' + index)),
    toolEvents('read_attachment', { id: item.id, entry: names[0] }, 'budget-overflow'),
    textEvents('预算用尽后完成'),
  ];
  const { client, segments } = await runTurn({ attachments: { items: [item], provider } }, steps);
  assert.deepEqual(segments, ['预算用尽后完成']);
  assert.equal(client.requests.length, 6);
  const results = toolResults(client.requests.at(-1));
  assert.equal(results.length, 5);
  for (let i = 0; i < 4; i += 1) {
    const block = results.find(entry => entry.tool_use_id === 'budget-' + i);
    assert.ok(block, 'missing result ' + i);
    const parsed = JSON.parse(block.content);
    assert.equal(parsed.ok, true, 'entry ' + i);
    assert.equal(parsed.size, 8 * MIB);
    assert.equal(parsed.text.length, 32000);
  }
  const overflow = JSON.parse(results.find(entry => entry.tool_use_id === 'budget-overflow').content);
  assert.deepEqual(overflow, { ok: false, error: 'zip_total_too_large' });
});

function previewHarness({ localProvider = null, asset = null } = {}) {
  const submissions = [];
  const runs = [];
  const finishes = [];
  const model = anthropicModel();
  const controller = createPreviewSendController({
    now: () => 1_800_000_000_000,
    timeoutMs: 60_000,
    meta: () => ({}),
    patch: () => {},
    selection: async role => (role === 'assistant' ? model : null),
    permissionMode: () => 'default',
    attachments: { get: id => (asset && id === asset.id ? asset : undefined) },
    localProvider,
    quoteOf,
    fileOf,
    permissions: undefined,
    source: () => ({ kind: 'main', sessionId: 's1' }),
    submitText: async (text, id) => {
      submissions.push({ text, id });
      return { stop: async () => 'accepted', completion: Promise.resolve({ status: 'completed' }) };
    },
    onStart: run => { runs.push(run); },
    onFinish: (run, status) => { finishes.push({ id: run.id, status }); },
    createId: () => 'run-preview-' + (runs.length + 1),
  });
  return { controller, submissions, runs, finishes };
}

await test('preview send with fileId reference resolves provider info and keeps old fields out', async () => {
  const infoProvider = {
    async info(id) {
      assert.equal(id, FID.preview);
      return { size: 12345, seekable: true };
    },
    async read() { throw Error('unexpected_read'); },
  };
  const harness = previewHarness({ localProvider: infoProvider });
  assert.equal(typeof harness.controller, 'function');
  const result = await harness.controller({
    text: '  读取这个文件  ',
    file: { name: 'project.zip', mime: 'application/zip', local: true, fileId: FID.preview },
  });
  assert.deepEqual(result, { id: 'run-preview-1' });
  assert.equal(harness.submissions.length, 1);
  assert.deepEqual(harness.submissions[0], { text: '读取这个文件', id: 'run-preview-1' });
  assert.equal(harness.runs.length, 1);
  const run = harness.runs[0];
  assert.equal(run.file.name, 'project.zip');
  assert.equal(run.file.mime, 'application/zip');
  assert.equal(run.file.local, true);
  assert.equal(run.file.kind, 'reference');
  assert.equal(run.file.localFileId, FID.preview);
  assert.equal(run.file.size, 12345);
  assert.equal('fileId' in run.file, false);
  assert.equal('assetId' in run.file, false);
  assert.equal('path' in run.file, false);
  assert.deepEqual(run.attachments, [{
    id: FID.preview, name: 'project.zip', mime: 'application/zip', size: 12345, seekable: true, kind: 'reference',
  }]);
});

await test('preview send rejects reference when provider info fails or provider is missing', async () => {
  const bindingProvider = createBindingLocalFileProvider({
    async bunnyInfo() { throw Error('failed ' + RAW_PATH + ' token=secret'); },
    async bunnyRead() { return new Uint8Array(0); },
  });
  const failing = previewHarness({ localProvider: bindingProvider });
  const err = await failing.controller({
    text: '读', file: { name: 'a.zip', mime: 'application/zip', local: true, fileId: FID.preview },
  }).then(() => null, error => error);
  assert.ok(err);
  assert.equal(err.message, 'local_file_unavailable');
  assert.ok(!err.message.includes('storage') && !err.message.includes('secret'));
  assert.equal(failing.submissions.length, 0);
  assert.equal(failing.runs.length, 0);

  const revokedProvider = createBindingLocalFileProvider({
    async bunnyInfo() { throw Error('local_file_revoked'); },
    async bunnyRead() { return new Uint8Array(0); },
  });
  const revoked = previewHarness({ localProvider: revokedProvider });
  const revokedErr = await revoked.controller({
    text: '读', file: { name: 'a.zip', mime: 'application/zip', local: true, fileId: FID.preview },
  }).then(() => null, error => error);
  assert.ok(revokedErr);
  assert.equal(revokedErr.message, 'local_file_revoked');
  assert.equal(revoked.submissions.length, 0);

  const missing = previewHarness({ localProvider: null });
  await assert.rejects(missing.controller({
    text: '读', file: { name: 'a.zip', mime: 'application/zip', local: true, fileId: FID.preview },
  }), /local_file_unavailable/);
  assert.equal(missing.submissions.length, 0);
  assert.equal(missing.runs.length, 0);

  const both = previewHarness({
    localProvider: {
      async info() { return { size: 1, seekable: true }; },
      async read() { return new Uint8Array(1); },
    },
  });
  await assert.rejects(both.controller({
    text: '读',
    file: { name: 'a.zip', mime: 'application/zip', local: true, fileId: FID.preview, attachmentId: FID.legacy },
  }), /invalid_file/);
  assert.equal(both.submissions.length, 0);
});

await test('preview send legacy attachmentId flow remains intact', async () => {
  const asset = { id: FID.legacy, name: 'note.txt', mime: 'text/plain', size: 4, path: '/attachments/' + FID.legacy + '/note.txt' };
  const harness = previewHarness({ asset });
  const result = await harness.controller({ text: '看旧附件', file: { attachmentId: asset.id } });
  assert.deepEqual(result, { id: 'run-preview-1' });
  assert.equal(harness.submissions.length, 1);
  assert.equal(harness.runs.length, 1);
  const run = harness.runs[0];
  assert.equal(run.file.name, 'note.txt');
  assert.equal(run.file.mime, 'text/plain');
  assert.equal(run.file.local, true);
  assert.equal(run.file.size, 4);
  assert.equal(run.file.assetId, asset.id);
  assert.equal(run.file.path, asset.path);
  assert.equal(run.attachments.length, 1);
  assert.deepEqual(run.attachments[0], asset);
});

await test('list_attachments reports reference items without path', async () => {
  const refItem = { id: FID.toolList, name: 'ref.zip', mime: 'application/zip', size: 99, seekable: true, kind: 'reference' };
  const legacy = { id: FID.legacy, name: 'note.txt', mime: 'text/plain', size: 4, path: '/attachments/' + FID.legacy + '/note.txt' };
  const steps = [toolEvents('list_attachments', {}, 'list-1'), textEvents('已列出')];
  const { client, segments } = await runTurn({ attachments: { items: [refItem, legacy] } }, steps);
  assert.deepEqual(segments, ['已列出']);
  const results = toolResults(client.requests.at(-1));
  assert.equal(results.length, 1);
  const parsed = JSON.parse(results[0].content);
  assert.equal(parsed.ok, true);
  assert.equal(parsed.total, 2);
  assert.deepEqual(parsed.attachments[0], { id: refItem.id, name: 'ref.zip', mime: 'application/zip', size: 99, reference: true });
  assert.equal('path' in parsed.attachments[0], false);
  assert.deepEqual(parsed.attachments[1], { id: legacy.id, name: 'note.txt', mime: 'text/plain', size: 4, path: legacy.path });
});

await test('readText trims trailing invalid UTF-8 without empty-success progress loops', async () => {
  for (const options of [{}, { size: null }]) {
    const { provider } = createBufferProvider(Buffer.from([0x61, 0xE4]), FID.buffer, options);
    const reader = createLocalFileReader({ provider });
    const first = await reader.readText(FID.buffer, { offset: 0, limit: 100 });
    assert.equal(first.binary, false);
    assert.equal(first.text, 'a');
    assert.equal(first.offset, 0);
    assert.equal(first.nextOffset, 1);
    assert.equal(first.truncated, true);
    const second = await reader.readText(FID.buffer, { offset: first.nextOffset, limit: 100 });
    assert.equal(second.binary, true);
    assert.equal(second.text, '');
    assert.equal(second.offset, 1);
    assert.equal(second.nextOffset, 1);
  }
  for (const bytes of [[0xE4], [0xC3], [0x80], [0xFF], [0xE4, 0xBD], [0xF0, 0x9F, 0x98]]) {
    for (const options of [{}, { size: null }]) {
      const { provider } = createBufferProvider(Buffer.from(bytes), FID.buffer, options);
      const reader = createLocalFileReader({ provider });
      const result = await reader.readText(FID.buffer, { offset: 0, limit: 100 });
      assert.equal(result.binary, true, 'invalid UTF-8 must be binary: ' + bytes.join(','));
      assert.equal(result.text, '');
      assert.equal(result.offset, 0);
      assert.equal(result.nextOffset, 0);
    }
  }
});

await test('readText UTF-8 pagination keeps characters whole and NUL marks binary', async () => {
  const text = '😀你好🚀世界abc中文测试结束🎉📦';
  const bytes = Buffer.from(text, 'utf8');
  const { provider } = createBufferProvider(bytes, FID.buffer);
  const reader = createLocalFileReader({ provider });
  for (const limit of [1, 3, 5]) {
    let cursor = 0;
    let collected = '';
    let finished = false;
    let chunks = 0;
    for (let i = 0; i < 500; i += 1) {
      const res = await reader.readText(FID.buffer, { offset: cursor, limit });
      assert.equal(res.binary, false);
      assert.equal(res.offset, cursor);
      assert.equal(res.nextOffset, cursor + Buffer.byteLength(res.text, 'utf8'));
      assert.equal(res.text.includes('\uFFFD'), false);
      assert.equal(hasLoneSurrogate(res.text), false, 'lone surrogate with limit ' + limit);
      collected += res.text;
      chunks += 1;
      if (!res.truncated) {
        finished = true;
        break;
      }
      assert.ok(res.nextOffset > cursor, 'must advance');
      cursor = res.nextOffset;
    }
    assert.equal(finished, true, 'pagination finished for limit ' + limit);
    assert.equal(collected, text, 'roundtrip for limit ' + limit);
    assert.ok(chunks > 1);
  }
  const binaryBytes = Buffer.from('hello\u0000world', 'utf8');
  const binaryReader = createLocalFileReader({
    provider: createBufferProvider(binaryBytes, FID.buffer).provider,
  });
  const binary = await binaryReader.readText(FID.buffer, { offset: 0, limit: 20 });
  assert.equal(binary.binary, true);
  assert.equal(binary.text, '');
  assert.equal(binary.size, binaryBytes.length);
  assert.equal(binary.offset, 0);
});

await test('strict sequential provider pages ASCII with default limit without offset drift or double charge', async () => {
  const source = Buffer.from('A'.repeat(40000), 'utf8');
  let consumed = 0;
  const calls = [];
  const provider = {
    async info(id) {
      if (id !== FID.sequential) throw Error('local_file_unavailable');
      return { size: null, seekable: false };
    },
    async read(id, offset, length) {
      if (id !== FID.sequential) throw Error('local_file_unavailable');
      calls.push({ offset, length });
      if (offset !== consumed) throw Error('not_seekable');
      const end = Math.min(source.length, offset + length);
      const out = Buffer.from(source.subarray(offset, end));
      consumed = end;
      return out;
    },
  };
  const reader = createLocalFileReader({ provider });
  const first = await reader.readText(FID.sequential, { offset: 0 });
  assert.equal(first.text.length, 32000);
  assert.equal(first.nextOffset, 32000);
  assert.equal(first.truncated, true);
  const second = await reader.readText(FID.sequential, { offset: first.nextOffset });
  assert.equal(second.text.length, 8000);
  assert.equal(second.nextOffset, 40000);
  assert.equal(second.truncated, false);
  assert.equal(first.text + second.text, 'A'.repeat(40000));
  assert.deepEqual(calls.map(call => call.offset), [0, 40000]);
  assert.equal(calls.reduce((sum, call) => sum + Math.min(source.length, call.offset + call.length) - call.offset, 0), 40000);
  assert.equal(reader.stats().readBytes, 40000);
});

await test('strict sequential provider keeps a 4-byte UTF-8 character split across the 64 KiB read boundary', async () => {
  const source = Buffer.from('😀'.repeat(16383) + 'ab' + '🚀' + 'cd' + '🎉'.repeat(100), 'utf8');
  let consumed = 0;
  const calls = [];
  const provider = {
    async info(id) {
      if (id !== FID.sequential) throw Error('local_file_unavailable');
      return { size: null, seekable: false };
    },
    async read(id, offset, length) {
      if (id !== FID.sequential) throw Error('local_file_unavailable');
      calls.push({ offset, length });
      if (offset !== consumed) throw Error('not_seekable');
      const end = Math.min(source.length, offset + length);
      const out = Buffer.from(source.subarray(offset, end));
      consumed = end;
      return out;
    },
  };
  const reader = createLocalFileReader({ provider });
  const first = await reader.readText(FID.sequential, { offset: 0 });
  assert.equal(first.binary, false);
  assert.equal(first.offset, 0);
  assert.equal(first.nextOffset, 64000);
  assert.equal(first.text, '😀'.repeat(16000));
  assert.equal(hasLoneSurrogate(first.text), false);
  assert.equal(first.text.includes('\uFFFD'), false);
  assert.equal(first.truncated, true);
  const second = await reader.readText(FID.sequential, { offset: first.nextOffset });
  assert.equal(second.binary, false);
  assert.equal(second.offset, 64000);
  assert.equal(second.text, '😀'.repeat(383) + 'ab' + '🚀' + 'cd' + '🎉'.repeat(100));
  assert.equal(second.truncated, false);
  assert.equal(second.nextOffset, source.length);
  assert.equal(first.text + second.text, source.toString('utf8'));
  assert.equal(hasLoneSurrogate(second.text), false);
  assert.equal(calls[0].offset, 0);
  assert.equal(calls[0].length, 65536);
  assert.equal(calls[1].offset, 65536);
  for (let i = 1; i < calls.length; i += 1) assert.ok(calls[i].offset > calls[i - 1].offset);
  assert.equal(consumed, source.length);
  assert.equal(reader.stats().readBytes, source.length);
});

await test('read_attachment pages a strict sequential text reference across tool calls without duplicate reads', async () => {
  const source = Buffer.from('B'.repeat(40000), 'utf8');
  let consumed = 0;
  const calls = [];
  const provider = {
    async info(id) {
      if (id !== FID.sequential) throw Error('local_file_unavailable');
      return { size: null, seekable: false };
    },
    async read(id, offset, length) {
      if (id !== FID.sequential) throw Error('local_file_unavailable');
      calls.push({ offset, length });
      if (offset !== consumed) throw Error('not_seekable');
      const end = Math.min(source.length, offset + length);
      const out = Buffer.from(source.subarray(offset, end));
      consumed = end;
      return out;
    },
  };
  const item = { id: FID.sequential, name: 'seq.txt', mime: 'text/plain', size: null, seekable: false, kind: 'reference' };
  const steps = [
    toolEvents('read_attachment', { id: FID.sequential, offset: 0, limit: 32000 }, 'c1'),
    toolEvents('read_attachment', { id: FID.sequential, offset: 32000, limit: 32000 }, 'c2'),
    textEvents('顺序读取完成'),
  ];
  const { client, segments } = await runTurn({ attachments: { items: [item], provider } }, steps);
  assert.deepEqual(segments, ['顺序读取完成']);
  const results = toolResults(client.requests.at(-1));
  const first = JSON.parse(results.find(block => block.tool_use_id === 'c1').content);
  const second = JSON.parse(results.find(block => block.tool_use_id === 'c2').content);
  assert.equal(first.ok, true);
  assert.equal(first.text.length, 32000);
  assert.equal(first.nextOffset, 32000);
  assert.equal(first.truncated, true);
  assert.equal(second.ok, true);
  assert.equal(second.text.length, 8000);
  assert.equal(second.truncated, false);
  assert.equal(first.text + second.text, 'B'.repeat(40000));
  assert.deepEqual(calls.map(call => call.offset), [0, 40000]);
  assert.equal(providerReadBytes(calls, 40000), 40000);
});

function providerReadBytes(calls, total) {
  let sum = 0;
  let previous = 0;
  for (const call of calls) {
    const returned = Math.max(0, Math.min(total, call.offset + call.length) - call.offset);
    assert.ok(call.offset >= previous);
    sum += returned;
    previous = call.offset + returned;
  }
  return sum;
}

if (failures.length) {
  for (const failure of failures) {
    console.error('DETAIL: ' + failure.name);
    console.error(String(failure.error && failure.error.stack ? failure.error.stack : failure.error));
  }
  console.log('SUMMARY: ' + passed + ' passed, ' + failures.length + ' failed');
  process.exitCode = 1;
} else {
  console.log('SUMMARY: ' + passed + ' passed, 0 failed');
}
