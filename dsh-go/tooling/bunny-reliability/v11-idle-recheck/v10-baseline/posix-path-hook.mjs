// SPDX-License-Identifier: AGPL-3.0-only
// Host-only shim for running the bundled mobile plugin store on Windows.
// The generated bundle inlines memfs (POSIX paths like "/scratch/...") while
// bundled upstream SkillRegistry compares against node:path.sep ("\\" on
// Windows), so skill discovery reports skill_outside_root and init throws
// INVALID_SKILL. Android/Linux use "/" and are unaffected. This hook rewrites
// only ESM imports of node:path inside mobile.generated.mjs to path.posix.
// The generated module bytes are not modified. Do not use on Android builds.
import { registerHooks } from "node:module";
const shim = "data:text/javascript," + encodeURIComponent(
  'import real from "node:path"; const p = real.posix; export default p; export const { sep, delimiter, resolve, normalize, isAbsolute, join, relative, dirname, basename, extname, parse, format, toNamespacedPath, win32, posix } = p;'
);
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (
      specifier === "node:path" &&
      typeof context.parentURL === "string" &&
      context.parentURL.endsWith("/mobile.generated.mjs") &&
      Array.isArray(context.conditions) &&
      context.conditions.includes("import")
    ) {
      return { url: shim, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});
