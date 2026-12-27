// SPDX-License-Identifier: AGPL-3.0-only
// Stage 4 fault-injection evidence recorder. Each scenario runs its trials
// against real product modules and appends one JSONL row to
// results/s4-faults.jsonl; failures keep the first error for triage.
import fs from 'node:fs';
import path from 'node:path';
import { resultsDir } from './env.mjs';

export async function runFault(id, name, trials, fn) {
  const started = Date.now();
  let passed = 0;
  let firstError = null;
  for (let i = 0; i < trials; i++) {
    try { await fn(i, trials); passed++; }
    catch (error) { if (!firstError) firstError = String(error?.stack ?? error).slice(0, 900); }
  }
  const row = {
    id, name, trials, passed, ms: Date.now() - started,
    at: new Date().toISOString(),
    ...(firstError ? { firstError } : {}),
  };
  fs.appendFileSync(path.join(resultsDir(), 's4-faults.jsonl'), JSON.stringify(row) + '\n');
  if (firstError) throw new Error('fault ' + id + ' failed after ' + passed + '/' + trials + ': ' + firstError);
  return row;
}

export function faultNote(id, fields) {
  fs.appendFileSync(path.join(resultsDir(), 's4-faults.jsonl'),
    JSON.stringify({ id, at: new Date().toISOString(), ...fields }) + '\n');
}
