// SPDX-License-Identifier: AGPL-3.0-only
import { createHash } from 'node:crypto';
export class RuntimeError extends Error {}
export function ensure(ok, code = 'invalid_request') {
  if (!ok) throw new RuntimeError(code);
}
export const keyOf = (...values) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
export const plain = (v) =>
  v && typeof v === 'object' && !Array.isArray(v) && Object.getPrototypeOf(v) === Object.prototype;
export const id = (v) => typeof v === 'string' && /^[a-zA-Z0-9_.-]{1,128}$/.test(v);
export function copy(value, limit = 32768) {
  const raw = JSON.stringify(value);
  ensure(raw && Buffer.byteLength(raw) <= limit, 'size_limit');
  return JSON.parse(raw, (k, v) => {
    ensure(!['__proto__', 'prototype', 'constructor'].includes(k), 'invalid_data');
    return v;
  });
}
export function endpoint(raw, test = false) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    ensure(false, 'invalid_url');
  }
  ensure(
    !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      (url.protocol === 'https:' ||
        (test && url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname))),
    'invalid_url',
  );
  return url.href;
}
export function withAbort(work, signal) {
  signal.throwIfAborted();
  let stop;
  const aborted = new Promise((_, reject) => {
    stop = () => reject(signal.reason);
    signal.addEventListener('abort', stop, { once: true });
  });
  return Promise.race([
    Promise.resolve().then(() => {
      signal.throwIfAborted();
      return work();
    }),
    aborted,
  ]).finally(() => signal.removeEventListener('abort', stop));
}
export async function* chunks(response, signal, max = 262144) {
  const reader = response.body?.getReader();
  ensure(reader, 'empty_response');
  let n = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  try {
    while (true) {
      const { done, value } = await withAbort(() => reader.read(), signal);
      if (done) break;
      n += value.byteLength;
      ensure(n <= max, 'size_limit');
      yield decoder.decode(value, { stream: true });
    }
    yield decoder.decode();
  } finally {
    reader.cancel().catch(() => {});
  }
}
export async function jsonBody(response, signal, max) {
  let data = '';
  for await (const t of chunks(response, signal, max)) data += t;
  try {
    return JSON.parse(data);
  } catch {
    ensure(false, 'bad_json');
  }
}
export async function send(url, init, io) {
  await io.guard();
  io.signal.throwIfAborted();
  const response = await withAbort(
    () =>
      io.request(url, {
        ...init,
        signal: io.signal,
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store',
      }),
    io.signal,
  );
  if (
    response.redirected ||
    (response.url && response.url !== url) ||
    (response.status >= 300 && response.status < 400)
  ) {
    response.body?.cancel().catch(() => {});
    ensure(false, 'redirect_denied');
  }
  return response;
}
