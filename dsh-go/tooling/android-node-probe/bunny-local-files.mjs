// SPDX-License-Identifier: AGPL-3.0-only
// On-demand reads for SAF-backed local file references. The provider only
// exposes opaque file ids and bounded ranges; host paths, URIs and descriptors
// never enter this layer or the model context.
import { inflateRawSync } from 'node:zlib';
import { createZipBudget, MAX_ZIP_ENTRY_BYTES, MAX_ZIP_TOTAL_BYTES } from './bunny-attachments.mjs';

export const MAX_LOCAL_RANGE_BYTES = 64 * 1024;
export const MAX_LOCAL_READ_BYTES = 64 * 1024 * 1024;
export const MAX_ZIP_COMPRESSED_BYTES = 16 * 1024 * 1024;
export const MAX_ZIP_PAGE = 100;

const FILE_ID = /^lf_[A-Za-z0-9_-]{8,120}$/;
const KNOWN_ERRORS = new Set([
  'local_file_unavailable', 'local_file_revoked', 'not_seekable', 'size_unknown',
  'source_changed', 'local_budget_exceeded', 'insufficient_space', 'zip_encrypted',
  'zip_unsupported_method', 'zip_entry_too_large', 'zip_total_too_large', 'invalid_zip',
  'invalid_entry', 'entry_not_found', 'ambiguous_entry', 'attachment_not_found',
]);

export function createLocalReadBudget() {
  return { used: 0 };
}

function mappedError(error, fallback = 'local_file_unavailable') {
  const code = error && typeof error === 'object' && typeof error.code === 'string'
    ? error.code
    : (error && typeof error === 'object' && typeof error.message === 'string' ? error.message : '');
  return Error(KNOWN_ERRORS.has(code) ? code : fallback);
}

function requireFileId(fileId) {
  if (typeof fileId !== 'string' || !FILE_ID.test(fileId)) throw Error('invalid_file');
  return fileId;
}

function normalizeInfo(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('local_file_unavailable');
  const size = value.size === null || value.size === undefined ? null : value.size;
  if (size !== null && (!Number.isSafeInteger(size) || size < 0)) throw Error('local_file_unavailable');
  return { size, seekable: value.seekable === true };
}

function safeZipName(raw) {
  if (typeof raw !== 'string') throw Error('invalid_entry');
  const name = raw.replace(/\\/g, '/');
  if (!name || name.length > 255 || name.startsWith('/') || /^[A-Za-z]:/.test(name) || name.includes('\0')) {
    throw Error('invalid_entry');
  }
  const parts = name.split('/');
  if (parts.some(part => part === '..')) throw Error('invalid_entry');
  const clean = parts.filter(part => part && part !== '.').join('/');
  if (!clean) throw Error('invalid_entry');
  return clean;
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

function uint64(buffer, offset) {
  const value = buffer.readBigUInt64LE(offset);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('invalid_zip');
  return Number(value);
}

function decodeUtf8Prefix(bytes, limit) {
  for (let trim = 0; trim <= 3 && trim < bytes.length; trim++) {
    const slice = bytes.subarray(0, bytes.length - trim);
    if (slice.includes(0)) return { binary: true };
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(slice);
      if (text.length > limit) {
        let clipped = text.slice(0, limit);
        if (/[\uD800-\uDBFF]$/.test(clipped)) clipped = clipped.slice(0, -1);
        if (!clipped) clipped = text.slice(0, 2);
        return { text: clipped, consumed: Buffer.byteLength(clipped, 'utf8'), truncated: true };
      }
      return { text, consumed: slice.length, truncated: trim > 0 };
    } catch {
      // Try trimming up to three bytes of an incomplete trailing code point.
    }
  }
  return { binary: true };
}

/** Adapter for the product's fixed native binding (bunnyInfo/bunnyRead). */
export function createBindingLocalFileProvider(binding) {
  if (typeof binding?.bunnyInfo !== 'function' || typeof binding?.bunnyRead !== 'function') return null;
  return Object.freeze({
    async info(fileId) {
      requireFileId(fileId);
      try {
        const raw = await binding.bunnyInfo(fileId);
        const value = typeof raw === 'string' ? JSON.parse(raw) : raw;
        return normalizeInfo(value);
      } catch (error) {
        throw mappedError(error);
      }
    },
    async read(fileId, offset, length) {
      requireFileId(fileId);
      if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(length) || length < 1 || length > MAX_LOCAL_RANGE_BYTES) {
        throw Error('invalid_request');
      }
      try {
        const value = await binding.bunnyRead(fileId, offset, length);
        if (value instanceof Uint8Array) return value;
        if (value instanceof ArrayBuffer) return new Uint8Array(value);
        throw Error('local_file_unavailable');
      } catch (error) {
        throw mappedError(error);
      }
    },
  });
}

export function createLocalFileReader({
  provider,
  maxReadBytes = MAX_LOCAL_READ_BYTES,
  maxZipTotalBytes = MAX_ZIP_TOTAL_BYTES,
  maxZipEntryBytes = MAX_ZIP_ENTRY_BYTES,
} = {}) {
  if (typeof provider?.info !== 'function' || typeof provider?.read !== 'function') {
    throw new TypeError('local_file_provider_required');
  }
  if (!Number.isSafeInteger(maxReadBytes) || maxReadBytes < 1 || !Number.isSafeInteger(maxZipTotalBytes) || maxZipTotalBytes < 1 ||
      !Number.isSafeInteger(maxZipEntryBytes) || maxZipEntryBytes < 1) throw new TypeError('local_file_limits_invalid');
  const readBudget = createLocalReadBudget();
  const zipBudget = createZipBudget();
  const infos = new Map();
  const directories = new Map();
  const sequential = new Map();

  async function stableInfo(fileId) {
    requireFileId(fileId);
    let info;
    try {
      info = normalizeInfo(await provider.info(fileId));
    } catch (error) {
      throw mappedError(error);
    }
    const previous = infos.get(fileId);
    if (previous) {
      if ((previous.size !== null && info.size !== null && previous.size !== info.size) ||
          previous.seekable !== info.seekable) throw Error('source_changed');
      if (previous.size !== null && info.size === null) throw Error('source_changed');
    }
    infos.set(fileId, info);
    return info;
  }

  async function readSequentialRange(fileId, offset, length) {
    let state = sequential.get(fileId);
    if (!state) {
      state = { base: 0, buffer: Buffer.alloc(0), eof: false };
      sequential.set(fileId, state);
    }
    if (offset < state.base) throw Error('not_seekable');
    if (offset > state.base) {
      const drop = offset - state.base;
      if (drop > state.buffer.length) throw Error('not_seekable');
      state.buffer = state.buffer.subarray(drop);
      state.base = offset;
    }
    while (state.buffer.length < length && !state.eof) {
      const need = length - state.buffer.length;
      if (readBudget.used + need > maxReadBytes) throw Error('local_budget_exceeded');
      // A non-seekable provider only accepts offsets at the end of the bytes
      // it has already returned; buffered bytes absorb UTF-8 tail trimming and
      // over-read so the caller can page by logical offsets without rewinding.
      const providerOffset = state.base + state.buffer.length;
      let value;
      try {
        value = await provider.read(fileId, providerOffset, need);
      } catch (error) {
        throw mappedError(error);
      }
      if (!(value instanceof Uint8Array) || value.byteLength > need) throw Error('local_file_unavailable');
      if (value.byteLength === 0) { state.eof = true; break; }
      readBudget.used += value.byteLength;
      const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength);
      state.buffer = state.buffer.length ? Buffer.concat([state.buffer, chunk]) : Buffer.from(chunk);
    }
    return Buffer.from(state.buffer.subarray(0, Math.min(length, state.buffer.length)));
  }

  async function readRangeBytes(fileId, offset, length) {
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(offset + length)) throw Error('invalid_request');
    if (!Number.isInteger(length) || length < 1 || length > MAX_LOCAL_RANGE_BYTES) throw Error('invalid_request');
    if (infos.get(fileId)?.seekable === false) return await readSequentialRange(fileId, offset, length);
    if (readBudget.used + length > maxReadBytes) throw Error('local_budget_exceeded');
    let value;
    try {
      value = await provider.read(fileId, offset, length);
    } catch (error) {
      throw mappedError(error);
    }
    if (!(value instanceof Uint8Array) || value.byteLength > length) throw Error('local_file_unavailable');
    readBudget.used += value.byteLength;
    return Buffer.from(value.buffer, value.byteOffset, value.byteLength);
  }

  async function readExact(fileId, offset, length) {
    if (length === 0) return Buffer.alloc(0);
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(length) || length < 0) throw Error('invalid_request');
    const parts = [];
    let done = 0;
    while (done < length) {
      const take = Math.min(MAX_LOCAL_RANGE_BYTES, length - done);
      const part = await readRangeBytes(fileId, offset + done, take);
      if (!part.length) throw Error('source_changed');
      parts.push(part);
      done += part.length;
    }
    return parts.length === 1 ? parts[0] : Buffer.concat(parts, length);
  }

  async function readText(fileId, { offset = 0, limit = 32000 } = {}) {
    if (!Number.isSafeInteger(offset) || offset < 0) throw Error('invalid_request');
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 32000) throw Error('invalid_request');
    const info = await stableInfo(fileId);
    if (info.size !== null && offset >= info.size) {
      return { offset, nextOffset: offset, text: '', truncated: false, binary: false, size: info.size };
    }
    const maxBytes = Math.min(64 * 1024, 4 * limit + 3);
    const length = info.size === null ? maxBytes : Math.min(maxBytes, info.size - offset);
    if (length <= 0) return { offset, nextOffset: offset, text: '', truncated: false, binary: false, size: info.size };
    const bytes = await readRangeBytes(fileId, offset, length);
    if (!bytes.length) {
      await stableInfo(fileId);
      return { offset, nextOffset: offset, text: '', truncated: false, binary: false, size: info.size };
    }
    const decoded = decodeUtf8Prefix(bytes, limit);
    if (decoded.binary) {
      await stableInfo(fileId);
      return { offset, nextOffset: offset, text: '', truncated: false, binary: true, size: info.size, bytes: bytes.length };
    }
    const nextOffset = offset + decoded.consumed;
    const truncated = decoded.truncated || (info.size === null ? bytes.length === length : nextOffset < info.size);
    await stableInfo(fileId);
    return { offset, nextOffset, text: decoded.text, truncated, binary: false, size: info.size };
  }

  async function parseZip64Extra(extra, needed) {
    const values = {};
    let pos = 0;
    while (pos + 4 <= extra.length) {
      const id = extra.readUInt16LE(pos);
      const len = extra.readUInt16LE(pos + 2);
      pos += 4;
      if (pos + len > extra.length) throw Error('invalid_zip');
      if (id === 0x0001) {
        let inner = pos;
        const end = pos + len;
        const next64 = () => {
          if (inner + 8 > end) throw Error('invalid_zip');
          const value = uint64(extra, inner);
          inner += 8;
          return value;
        };
        if (needed.uncompressed) values.uncompressed = next64();
        if (needed.compressed) values.compressed = next64();
        if (needed.offset) values.offset = next64();
        if (needed.disk) {
          if (inner + 4 > end) throw Error('invalid_zip');
          values.disk = extra.readUInt32LE(inner);
        }
      }
      pos += len;
    }
    if ((needed.uncompressed && values.uncompressed === undefined) ||
        (needed.compressed && values.compressed === undefined) ||
        (needed.offset && values.offset === undefined) ||
        (needed.disk && values.disk === undefined)) throw Error('invalid_zip');
    return values;
  }

  async function parseCentralAt(fileId, pos, dir) {
    if (pos < dir.cdOffset || pos >= dir.cdEnd || pos + 46 > dir.cdEnd) throw Error('invalid_zip');
    const fixed = await readExact(fileId, pos, 46);
    if (fixed.readUInt32LE(0) !== 0x02014b50) throw Error('invalid_zip');
    const flags = fixed.readUInt16LE(8);
    const method = fixed.readUInt16LE(10);
    const crc = fixed.readUInt32LE(16);
    const compressed32 = fixed.readUInt32LE(20);
    const uncompressed32 = fixed.readUInt32LE(24);
    const nameLen = fixed.readUInt16LE(28);
    const extraLen = fixed.readUInt16LE(30);
    const commentLen = fixed.readUInt16LE(32);
    const diskStart16 = fixed.readUInt16LE(34);
    const offset32 = fixed.readUInt32LE(42);
    const unixMode = (fixed.readUInt32LE(38) >>> 16) & 0xffff;
    const symlink = (unixMode & 0o170000) === 0o120000;
    const variable = nameLen + extraLen + commentLen;
    if (variable > 200_000 || pos + 46 + variable > dir.cdEnd) throw Error('invalid_zip');
    const rest = variable ? await readExact(fileId, pos + 46, variable) : Buffer.alloc(0);
    const rawNameBytes = rest.subarray(0, nameLen);
    const rawName = rawNameBytes.toString('utf8');
    const extra = rest.subarray(nameLen, nameLen + extraLen);
    const needed = {
      uncompressed: uncompressed32 === 0xFFFFFFFF,
      compressed: compressed32 === 0xFFFFFFFF,
      offset: offset32 === 0xFFFFFFFF,
      disk: diskStart16 === 0xFFFF,
    };
    const zip64 = Object.values(needed).some(Boolean) ? await parseZip64Extra(extra, needed) : {};
    const uncompressed = needed.uncompressed ? zip64.uncompressed : uncompressed32;
    const compressed = needed.compressed ? zip64.compressed : compressed32;
    const localOffset = needed.offset ? zip64.offset : offset32;
    const diskStart = needed.disk ? zip64.disk : diskStart16;
    if (diskStart !== 0 || !Number.isSafeInteger(uncompressed) || !Number.isSafeInteger(compressed) ||
        !Number.isSafeInteger(localOffset) || uncompressed < 0 || compressed < 0 || localOffset < 0 ||
        localOffset >= dir.size) throw Error('invalid_zip');
    const dirEntry = rawName.endsWith('/');
    const name = safeZipName(dirEntry ? rawName.slice(0, -1) : rawName);
    return {
      id: 'ze_' + pos.toString(16),
      offset: pos,
      name,
      dir: dirEntry,
      symlink,
      rawName: rawNameBytes,
      flags,
      method,
      crc,
      compressedSize: compressed,
      uncompressedSize: uncompressed,
      localOffset,
      next: pos + 46 + variable,
    };
  }

  async function directoryInfo(fileId, info) {
    if (!info.seekable) throw Error('not_seekable');
    if (info.size === null) throw Error('size_unknown');
    const cached = directories.get(fileId);
    if (cached && cached.size === info.size) return cached;
    const size = info.size;
    if (size < 22) throw Error('invalid_zip');
    const tailLength = Math.min(size, 65557 + 20);
    const tailStart = size - tailLength;
    const tail = await readExact(fileId, tailStart, tailLength);
    let eocdIndex = -1;
    const lowest = Math.max(0, tail.length - 65557);
    for (let i = tail.length - 22; i >= lowest; i--) {
      if (tail.readUInt32LE(i) === 0x06054b50 && tail.readUInt16LE(i + 20) === tail.length - (i + 22)) {
        eocdIndex = i;
        break;
      }
    }
    if (eocdIndex < 0) throw Error('invalid_zip');
    const eocdAbsolute = tailStart + eocdIndex;
    let disk = tail.readUInt16LE(eocdIndex + 4);
    let cdDisk = tail.readUInt16LE(eocdIndex + 6);
    let count = tail.readUInt16LE(eocdIndex + 10);
    let cdSize = tail.readUInt32LE(eocdIndex + 12);
    let cdOffset = tail.readUInt32LE(eocdIndex + 16);
    let zip64 = false;
    if (eocdAbsolute >= 20) {
      let locator;
      if (eocdIndex >= 20) locator = tail.subarray(eocdIndex - 20, eocdIndex);
      else locator = await readExact(fileId, eocdAbsolute - 20, 20);
      if (locator.readUInt32LE(0) === 0x07064b50) {
        if (locator.readUInt32LE(4) !== 0 || locator.readUInt32LE(16) !== 1) throw Error('invalid_zip');
        const recordOffset = uint64(locator, 8);
        if (recordOffset + 56 > size) throw Error('invalid_zip');
        const record = await readExact(fileId, recordOffset, 56);
        if (record.readUInt32LE(0) !== 0x06064b50) throw Error('invalid_zip');
        disk = record.readUInt32LE(16);
        cdDisk = record.readUInt32LE(20);
        const countDisk = uint64(record, 24);
        count = uint64(record, 32);
        if (countDisk !== count) throw Error('invalid_zip');
        cdSize = uint64(record, 40);
        cdOffset = uint64(record, 48);
        zip64 = true;
      }
    }
    if (!zip64 && (disk !== 0 || cdDisk !== 0)) throw Error('invalid_zip');
    if (zip64 && (disk !== 0 || cdDisk !== 0)) throw Error('invalid_zip');
    if ((!zip64 && (count === 0xFFFF || cdSize === 0xFFFFFFFF || cdOffset === 0xFFFFFFFF)) ||
        cdOffset + cdSize > size || cdOffset > size) throw Error('invalid_zip');
    const infoResult = {
      size, cdOffset, cdSize, cdEnd: cdOffset + cdSize, totalEntries: count, zip64,
    };
    directories.set(fileId, infoResult);
    return infoResult;
  }

  async function listZip(fileId, { cursor, limit = 50 } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_ZIP_PAGE) throw Error('invalid_request');
    const info = await stableInfo(fileId);
    const dir = await directoryInfo(fileId, info);
    let pos;
    if (cursor === undefined || cursor === null || cursor === '') pos = dir.cdOffset;
    else {
      if (typeof cursor !== 'string' || !/^[0-9]{1,16}$/.test(cursor)) throw Error('invalid_request');
      pos = Number(cursor);
      if (!Number.isSafeInteger(pos) || pos < dir.cdOffset || pos > dir.cdEnd) throw Error('invalid_request');
    }
    const entries = [];
    while (pos < dir.cdEnd && entries.length < limit) {
      const entry = await parseCentralAt(fileId, pos, dir);
      entries.push({
        id: entry.id, name: entry.name, dir: entry.dir, size: entry.uncompressedSize,
        compressedSize: entry.compressedSize, method: entry.method,
        ...(entry.flags & 0x41 ? { encrypted: true } : {}),
        ...(entry.symlink ? { symlink: true } : {}),
      });
      pos = entry.next;
    }
    await stableInfo(fileId);
    return { entries, nextCursor: pos < dir.cdEnd ? String(pos) : null, totalEntries: dir.totalEntries };
  }

  async function findEntry(fileId, selector, dir, info) {
    if (typeof selector !== 'string' || !selector) throw Error('invalid_request');
    if (/^ze_[0-9a-f]+$/.test(selector)) {
      const pos = parseInt(selector.slice(3), 16);
      if (!Number.isSafeInteger(pos)) throw Error('entry_not_found');
      const entry = await parseCentralAt(fileId, pos, dir);
      if (entry.id !== selector) throw Error('entry_not_found');
      return entry;
    }
    const wanted = safeZipName(selector);
    let found = null;
    let pos = dir.cdOffset;
    while (pos < dir.cdEnd) {
      const entry = await parseCentralAt(fileId, pos, dir);
      if (!entry.dir && entry.name === wanted) {
        if (found) throw Error('ambiguous_entry');
        found = entry;
      }
      pos = entry.next;
    }
    if (!found) throw Error('entry_not_found');
    return found;
  }

  async function readZipEntry(fileId, selector, budget = zipBudget) {
    const info = await stableInfo(fileId);
    const dir = await directoryInfo(fileId, info);
    const entry = await findEntry(fileId, selector, dir, info);
    if (entry.dir) throw Error('entry_not_found');
    if (entry.symlink) throw Error('invalid_entry');
    if (entry.flags & 0x41) throw Error('zip_encrypted');
    if (entry.method !== 0 && entry.method !== 8) throw Error('zip_unsupported_method');
    const remaining = Math.max(0, maxZipTotalBytes - budget.used);
    if (entry.uncompressedSize > maxZipEntryBytes) throw Error('zip_entry_too_large');
    if (entry.uncompressedSize > remaining) throw Error('zip_total_too_large');
    if (entry.compressedSize > MAX_ZIP_COMPRESSED_BYTES) throw Error('zip_entry_too_large');
    if (entry.localOffset + 30 > info.size) throw Error('invalid_zip');
    const local = await readExact(fileId, entry.localOffset, 30);
    if (local.readUInt32LE(0) !== 0x04034b50) throw Error('invalid_zip');
    if (local.readUInt16LE(6) & 0x41) throw Error('zip_encrypted');
    if (local.readUInt16LE(8) !== entry.method) throw Error('invalid_zip');
    const nameLen = local.readUInt16LE(26);
    const extraLen = local.readUInt16LE(28);
    if (nameLen !== entry.rawName.length || entry.localOffset + 30 + nameLen + extraLen > info.size) throw Error('invalid_zip');
    if (nameLen && !(await readExact(fileId, entry.localOffset + 30, nameLen)).equals(entry.rawName)) throw Error('invalid_zip');
    const dataStart = entry.localOffset + 30 + nameLen + extraLen;
    if (dataStart + entry.compressedSize > info.size) throw Error('invalid_zip');
    const charge = bytes => {
      budget.used = Math.min(maxZipTotalBytes, budget.used + bytes);
    };
    let out;
    if (entry.method === 0) {
      if (entry.compressedSize !== entry.uncompressedSize) throw Error('invalid_zip');
      out = entry.uncompressedSize ? await readExact(fileId, dataStart, entry.uncompressedSize) : Buffer.alloc(0);
      charge(out.length);
    } else {
      const compressed = entry.compressedSize ? await readExact(fileId, dataStart, entry.compressedSize) : Buffer.alloc(0);
      const limit = Math.min(maxZipEntryBytes, remaining);
      try {
        out = inflateRawSync(compressed, { maxOutputLength: limit });
      } catch (error) {
        if (error?.code === 'ERR_BUFFER_TOO_LARGE') {
          charge(limit + 1);
          throw Error(remaining <= maxZipEntryBytes ? 'zip_total_too_large' : 'zip_entry_too_large');
        }
        throw Error('invalid_zip');
      }
      charge(out.length);
    }
    if (out.length !== entry.uncompressedSize) throw Error('invalid_zip');
    if (crc32(out) !== entry.crc) throw Error('invalid_zip');
    await stableInfo(fileId);
    return out;
  }

  return Object.freeze({
    info: stableInfo,
    readText,
    listZip,
    readZipEntry,
    stats() { return { readBytes: readBudget.used, zipBytes: zipBudget.used }; },
  });
}
