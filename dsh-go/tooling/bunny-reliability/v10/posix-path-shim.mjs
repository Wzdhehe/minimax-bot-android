// Test-only Windows host shim: product runtime targets POSIX (Android/Linux).
// memfs scratch paths and SkillRegistry location URIs use POSIX paths; Node's
// win32 path/url helpers would resolve "/scratch/..." to "D:\\scratch\\..." or
// reject "file:///scratch/..." with ERR_INVALID_FILE_URL_PATH.
import path from 'node:path';
import url from 'node:url';
import { syncBuiltinESMExports } from 'node:module';
const posix = path.posix;
const wrap = (name) => {
  const original = path[name];
  path[name] = function (...args) {
    const first = args.find((a) => typeof a === 'string');
    const usePosix = typeof first === 'string' && first.startsWith('/') &&
      args.every((a) => typeof a !== 'string' || !/^[A-Za-z]:|\\/.test(a));
    return (usePosix ? posix[name] : original).apply(usePosix ? posix : path, args);
  };
};
for (const name of ['resolve', 'join', 'dirname', 'basename', 'normalize', 'relative', 'extname', 'parse', 'format']) wrap(name);
try {
  Object.defineProperty(path, 'sep', { value: '/', configurable: true, writable: true });
  Object.defineProperty(path, 'delimiter', { value: ':', configurable: true, writable: true });
} catch (error) {
  console.error('posix-path-shim: failed to set sep', error);
}
const isPosixAbsolute = (value) => typeof value === 'string' && value.startsWith('/') && !/^\/[A-Za-z]:/.test(value) && !value.includes('\\');
const originalFileURLToPath = url.fileURLToPath;
const originalPathToFileURL = url.pathToFileURL;
url.fileURLToPath = function (input, options) {
  const value = typeof input === 'string' ? input : input?.href;
  if (typeof value === 'string' && value.startsWith('file:///')) {
    const pathname = value.replace(/^file:\/\//, '').split(/[?#]/)[0];
    if (pathname.startsWith('/') && !/^\/[A-Za-z]:/.test(pathname)) return decodeURIComponent(pathname);
  }
  return originalFileURLToPath.call(url, input, options);
};
url.pathToFileURL = function (value, options) {
  if (isPosixAbsolute(value)) {
    const encoded = value.split('/').map((part) => encodeURIComponent(part).replace(/%2F/gi, '/')).join('/');
    return new URL('file://' + encoded);
  }
  return originalPathToFileURL.call(url, value, options);
};
syncBuiltinESMExports();
