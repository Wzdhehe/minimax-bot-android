#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Offline V16 fixture runner. Deterministic synthetic data only; no network,
// no real account, no Android/Flutter runtime. See README.md for boundaries.
//
// Usage (from any cwd):
//   node dsh-go/tooling/bunny-reliability/v16-dsh-retest/run.mjs \
//     --root /path/to/minimax-bot-android \
//     --repeats 5 --seed 20261230 \
//     --out docs/research/v16-dsh-retest/raw/v16-retest-results.json

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createScenarios } from './lib/scenarios.mjs';
import { summarize, summarizeMetrics, cloneJson, diffMetrics, round3 } from './lib/stats.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '../../../..');
