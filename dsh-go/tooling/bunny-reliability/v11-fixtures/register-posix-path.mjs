// Test-only preload for win32: maps node:path -> POSIX path for the bundled
// Android mobile loader only. No product file is modified; Linux needs no shim.
import { registerHooks } from "node:module";
import { pathToFileURL } from "node:url";
import path from "node:path";

if (process.platform === "win32") {
  const shim = pathToFileURL(path.join(path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, "$1")), "posix-path-shim.mjs")).href;
  registerHooks({
    resolve(specifier, context, nextResolve) {
      if (
        specifier === "node:path" &&
        context.parentURL &&
        /mobile\.generated\.mjs$/.test(context.parentURL) &&
        !context.parentURL.includes("posix-path-shim")
      ) {
        return { url: shim, shortCircuit: true };
      }
      return nextResolve(specifier, context);
    },
  });
}
