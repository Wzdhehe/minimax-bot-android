// SPDX-License-Identifier: AGPL-3.0-only
// Deterministic fixture zip generator/verifier. Source fixtures are the truth;
// committed zips are byte-identical artifacts checked by run-v11-fixtures.mjs.
import { buildAllZips } from "./fixtures-lib.mjs";

const write = process.argv.includes("--write");
const jsonOnly = process.argv.includes("--json");
const manifest = buildAllZips({ write });
if (jsonOnly) {
  console.log(JSON.stringify(manifest));
} else {
  if (!write) console.log(JSON.stringify(manifest, null, 2));
  else console.log("wrote " + manifest.length + " fixture zips");
  for (const row of manifest) console.log(row.status.padEnd(9) + " " + row.sha256.slice(0, 16) + " " + String(row.bytes).padStart(5) + " " + row.name);
}
