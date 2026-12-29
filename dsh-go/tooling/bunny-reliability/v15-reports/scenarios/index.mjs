// SPDX-License-Identifier: AGPL-3.0-only
import staticScenario from './static.mjs';
import {aggregateScenario, rollingScenario, stoppedScenario} from './aggregation.mjs';
import {busyScenario, batchScenario} from './busy-batch.mjs';
import isolationScenario from './isolation.mjs';
import {crashClaimScenario, crashModelScenario, crashAckScenario} from './crash.mjs';
import {staleUngroupedScenario, staleGroupOrphanScenario, autoWakeCrashOrphanScenario,
  autoWakeDisableGuardScenario} from './stale.mjs';
import {officialRuntimeScenario, androidDeviceScenario} from './environment.mjs';

export const scenarios = [
  staticScenario,
  aggregateScenario,
  rollingScenario,
  busyScenario,
  batchScenario,
  stoppedScenario,
  isolationScenario,
  crashClaimScenario,
  crashModelScenario,
  crashAckScenario,
  staleUngroupedScenario,
  staleGroupOrphanScenario,
  autoWakeCrashOrphanScenario,
  autoWakeDisableGuardScenario,
  officialRuntimeScenario,
  androidDeviceScenario,
];

export const ENVIRONMENT_SCENARIOS = new Set(['official-runtime-execution', 'android-arm64-device']);

export const BASELINE_EXPECT = Object.freeze({
  'static-entry-official': 'PASS',
  'aggregate-2s-real-entry': 'PASS',
  'rolling-minute-three-batches': 'FAIL',
  'busy-main-injection-1-5-20': 'PASS',
  'batch-sizes-and-queryable': 'PASS',
  'stopped-report-parity': 'FAIL',
  'isolation-main-project-cron-account': 'PASS',
  'crash-at-claim': 'PASS',
  'crash-at-model-return-and-writeback': 'PASS',
  'crash-before-ack': 'PASS',
  'stale-during-assess-ungrouped': 'FAIL',
  'stale-race-claimed-orphan': 'FAIL',
  'autowake-off-crash-orphan': 'FAIL',
  'auto-wake-disabled-guard': 'PASS',
  'official-runtime-execution': 'BLOCKED',
  'android-arm64-device': 'NOT_RUN',
});
