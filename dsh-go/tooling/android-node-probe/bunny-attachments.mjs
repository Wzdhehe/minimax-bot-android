// SPDX-License-Identifier: AGPL-3.0-only
// Preview-only local attachment assets. Files uploaded from the phone stay in
// the preview database and are exposed to the model as local references with
// scoped read tools; they are never inlined into a cloud model request unless
// the model supports that media kind.
import { randomUUID } from 'node:crypto';
import { inflateRawSync } from 'node:zlib';

export const MAX_LOCAL_ATTACHMENT_BYTES = 128 * 1024 * 1024;
export const MAX_ZIP_ENTRIES = 200;
export const MAX_ZIP_ENTRY_BYTES = 8 * 1024 * 1024;
export const MAX_ZIP_TOTAL_BYTES = 32 * 1024 * 1024;

// The old ZIP read flow charges only entries selected in this turn. Callers
// pass one shared budget through all read_attachment calls of a turn.
export function createZipBudget() {
  return { used: 0 };
}

function cleanName(value) {
  if (typeof value !== 'string') throw Error('invalid_name');
  const name = value.trim();
  if (!name || name.length > 255 || name === '.' || name === '..' || /[/\\\u0000-\u001f]/.test(name)) {
    throw Error('invalid_name');
  }
  return name;
}

function cleanMime(value) {
  if (typeof value !== 'string') throw Error('invalid_mime');
  const mime = value.trim().toLowerCase();
  if (!mime || mime.length > 100 || !/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/.test(mime)) throw Error('invalid_mime');
  return mime;
}

function safeEntryName(raw) {
  if (typeof raw !== 'string') throw Error('invalid_entry');
  const name = raw.replace(/\\/g, '/');
  if (!name || name.length > 255 || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\0')) {
    throw Error('invalid_entry');
  }
  const parts = name.split('/');
  if (parts.some(part => part === '..')) throw Error('invalid_entry');
  return parts.filter(part => part && part !== '.').join('/');
}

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

function zipDirectory(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 22 || buffer[0] !== 0x50 || buffer[1] !== 0x4b) {
    throw Error('not_zip');
  }
  const min = Math.max(0, buffer.length - 65557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= min; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw Error('invalid_zip');
  const count = buffer.readUInt16LE(eocd + 10);
  const size = buffer.readUInt32LE(eocd + 12);
  const offset = buffer.readUInt32LE(eocd + 16);
  if (count > MAX_ZIP_ENTRIES) throw Error('zip_too_many_entries');
  if (offset + size > buffer.length) throw Error('invalid_zip');
  const entries = [];
  let pos = offset;
  for (let i = 0; i < count; i++) {
    if (pos + 46 > buffer.length || buffer.readUInt32LE(pos) !== 0x02014b50) throw Error('invalid_zip');
    const flags = buffer.readUInt16LE(pos + 8);
    const method = buffer.readUInt16LE(pos + 10);
    const crc = buffer.readUInt32LE(pos + 16);
    const compressed = buffer.readUInt32LE(pos + 20);
    const uncompressed = buffer.readUInt32LE(pos + 24);
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localOffset = buffer.readUInt32LE(pos + 42);
    const end = pos + 46 + nameLen + extraLen + commentLen;
    if (end > buffer.length) throw Error('invalid_zip');
    const rawName = buffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    const dir = rawName.endsWith('/');
    const name = safeEntryName(dir ? rawName.slice(0, -1) : rawName);
    if (flags & 1) throw Error('zip_encrypted');
    if (method !== 0 && method !== 8) throw Error('zip_unsupported_method');
    entries.push({ name, dir, method, crc, compressed, uncompressed, localOffset });
    pos = end;
  }
  return entries;
}

export function listZipEntries(buffer) {
  return zipDirectory(buffer).map(({ name, dir, uncompressed }) => ({ name, dir, size: uncompressed }));
}

export function readZipEntry(buffer, entryName, budget = createZipBudget()) {
  const wanted = safeEntryName(entryName);
  const entries = zipDirectory(buffer);
  const entry = entries.find(item => item.name === wanted && !item.dir);
  if (!entry) throw Error('entry_not_found');
  const remaining = Math.max(0, MAX_ZIP_TOTAL_BYTES - budget.used);
  // Precheck only the selected entry. Unread entries and the archive's total
  // declared size never consume or trigger this decompression budget.
  if (entry.uncompressed > MAX_ZIP_ENTRY_BYTES) throw Error('zip_entry_too_large');
  if (entry.uncompressed > remaining) throw Error('zip_total_too_large');
  const charge = bytes => {
    budget.used = Math.min(MAX_ZIP_TOTAL_BYTES, budget.used + bytes);
  };
  const overflow = () => remaining <= MAX_ZIP_ENTRY_BYTES ? 'zip_total_too_large' : 'zip_entry_too_large';
  const p = entry.localOffset;
  if (p + 30 > buffer.length || buffer.readUInt32LE(p) !== 0x04034b50) throw Error('invalid_zip');
  const nameLen = buffer.readUInt16LE(p + 26);
  const extraLen = buffer.readUInt16LE(p + 28);
  const start = p + 30 + nameLen + extraLen;
  const end = start + entry.compressed;
  if (end > buffer.length) throw Error('invalid_zip');
  const data = buffer.subarray(start, end);
  let out;
  if (entry.method === 0) {
    if (data.length !== entry.uncompressed) {
      if (data.length > MAX_ZIP_ENTRY_BYTES || data.length > remaining) {
        charge(data.length);
        throw Error(data.length > remaining ? overflow() : 'zip_entry_too_large');
      }
      charge(data.length);
      throw Error('invalid_zip');
    }
    out = Buffer.from(data);
    charge(out.length);
  } else {
    const limit = Math.min(MAX_ZIP_ENTRY_BYTES, remaining);
    try {
      out = inflateRawSync(data, { maxOutputLength: limit });
    } catch (error) {
      if (error?.code === 'ERR_BUFFER_TOO_LARGE') {
        charge(limit + 1);
        throw Error(overflow());
      }
      throw Error('invalid_zip');
    }
    charge(out.length);
  }
  if (out.length !== entry.uncompressed) throw Error('invalid_zip');
  if (crc32(out) !== entry.crc) throw Error('invalid_zip');
  return out;
}

export function createAttachmentStore({ db }) {
  db.exec(`CREATE TABLE IF NOT EXISTS preview_attachments (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, mime TEXT NOT NULL,
    size INTEGER NOT NULL, data BLOB NOT NULL, created_at INTEGER NOT NULL)`);
  const insert = db.prepare('INSERT INTO preview_attachments (id,name,mime,size,data,created_at) VALUES (?,?,?,?,?,?)');
  const select = db.prepare('SELECT id,name,mime,size,data FROM preview_attachments WHERE id=?');
  const info = db.prepare('SELECT id,name,mime,size FROM preview_attachments WHERE id=?');
  const part = db.prepare('SELECT substr(data,?,?) AS data FROM preview_attachments WHERE id=?');
  function range(id,offset,length) {
    if (!Number.isSafeInteger(offset)||offset<0||!Number.isInteger(length)||length<1||length>65536)
      throw Error('invalid_request');
    const row=part.get(offset+1,length,id);
    if (!row) throw Error('attachment_not_found');
    return Buffer.from(row.data);
  }
  const uploads = new Map();

  function metaOf(row) {
    return {
      id: row.id,
      name: row.name,
      mime: row.mime,
      size: row.size,
      path: `/attachments/${row.id}/${row.name}`,
    };
  }

  function begin(input) {
    const name = cleanName(input?.name);
    const mime = cleanMime(input?.mime);
    const size = input?.size;
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_LOCAL_ATTACHMENT_BYTES) throw Error('file_too_large');
    const id = randomUUID();
    uploads.set(id, { id, name, mime, size, chunks: [], received: 0 });
    return { id };
  }

  function chunk(input) {
    const upload = uploads.get(input?.id);
    if (!upload || typeof input?.data !== 'string' || !input.data) throw Error('invalid_chunk');
    if (input.data.length > 1_400_000) throw Error('invalid_chunk');
    const bytes = Buffer.from(input.data, 'base64');
    if (!bytes.length || bytes.toString('base64') !== input.data) throw Error('invalid_chunk');
    if (upload.received + bytes.length > upload.size) throw Error('file_too_large');
    upload.chunks.push(bytes);
    upload.received += bytes.length;
    return { received: upload.received };
  }

  function finish(input) {
    const upload = uploads.get(input?.id);
    if (!upload) throw Error('invalid_upload');
    if (upload.received !== upload.size) throw Error('invalid_upload');
    const data = Buffer.concat(upload.chunks, upload.received);
    uploads.delete(upload.id);
    insert.run(upload.id, upload.name, upload.mime, upload.size, data, Date.now());
    return metaOf({ ...upload });
  }

  function cancel(input) {
    if (typeof input?.id === 'string') uploads.delete(input.id);
    return {};
  }

  function get(id) {
    if (typeof id !== 'string' || !id) return undefined;
    const row = info.get(id);
    return row ? metaOf(row) : undefined;
  }

  function read(id) {
    if (typeof id !== 'string' || !id) throw Error('attachment_not_found');
    const row = select.get(id);
    if (!row) throw Error('attachment_not_found');
    return { ...metaOf(row), data: Buffer.from(row.data) };
  }

  return { begin, chunk, finish, cancel, get, read, range, metaOf };
}
