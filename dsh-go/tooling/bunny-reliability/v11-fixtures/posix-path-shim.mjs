// Test-only Windows compatibility shim: the Android/Linux mobile bundle assumes
// POSIX path semantics for its in-memory /scratch volume (memfs). Redirect ONLY
// node:path imports made by mobile.generated.mjs when running on win32.
import path from "node:path";
const p = path.posix;
export default p;
export const basename = p.basename;
export const dirname = p.dirname;
export const extname = p.extname;
export const isAbsolute = p.isAbsolute;
export const join = p.join;
export const relative = p.relative;
export const resolve = p.resolve;
export const sep = p.sep;
export const posix = p;
export const normalize = p.normalize;
