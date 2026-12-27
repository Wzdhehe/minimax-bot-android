// SPDX-License-Identifier: AGPL-3.0-only
// Crash fixture for S4-18: repeatedly commits context compaction checkpoints
// (summary + one note per version, one transaction each) against a real SQLite
// file so the parent can SIGKILL it mid-transaction and verify atomic recovery.
import { DatabaseSync } from 'node:sqlite';
import { createContextStore } from '../../../../runtime/minimax-bot-host/bunny-context-store.mjs';

const [dbFile] = process.argv.slice(2);
if (!dbFile) throw Error('db path required');
const db = new DatabaseSync(dbFile);
db.exec('PRAGMA journal_mode=WAL');
db.exec('PRAGMA synchronous=NORMAL');
const store = createContextStore({ db, now: () => Date.now() });
let version = 0;
for (let k = 1; k <= 400; k++) {
  const res = store.commitCompaction({
    sessionId: 'sess-1', expectedVersion: version, expectedCutoffMsgId: null, cutoffMsgId: null, cutoffTurnId: null,
    coveredTurns: ['turn-' + k], summaryText: '摘要 v' + k + ' ' + 'x'.repeat(120),
    sourceFingerprint: 'fp-synthetic', summaryModel: 'synthetic-model', summaryBudgetTokens: 1000,
    notes: [{ op: 'add', kind: 'decision', text: 'note v' + k }], nowMs: 1700000000000 + k,
  });
  if (res.status !== 'committed') throw Error('commit ' + k + ' ' + res.status);
  version++;
  process.stdout.write('v' + version + '\n');
}
db.close();
