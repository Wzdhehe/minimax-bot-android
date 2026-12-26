#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// V2.4 storage footprint probe: file-backed SQLite instead of :memory: to
// record DB / WAL / SHM / temp-directory bytes for representative history and
// task tables. Uses only synthetic rows and a temporary directory that is
// removed afterwards. Host-only Linux; no Android claim.
import { createHistoryTables, seedMainHistory } from '../../helpers/synthetic-history.mjs';
import { makeTempDir } from '../../helpers/common.mjs';
import { openDatabase, createTaskWorld } from '../../helpers/task-world.mjs';
import { statSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const MESSAGES = Number(process.argv.find(v => v.startsWith('--messages='))?.split('=')[1] ?? 100000);
const TASKS = Number(process.argv.find(v => v.startsWith('--tasks='))?.split('=')[1] ?? 1000);
const temp = makeTempDir('bunny-v2-storage-');
const taskTemp = makeTempDir('bunny-v2-storage-tasks-');
function sizeOf(path) {
  try { return statSync(path).size; } catch { return 0; }
}
function dirBytes(dir) {
  let total = 0;
  for (const name of readdirSync(dir)) {
    try { total += statSync(join(dir, name)).size; } catch {}
  }
  return total;
}
try {
  const historyPath = temp.path('history.db');
  const historyDb = openDatabase(historyPath);
  const t0 = performance.now();
  createHistoryTables(historyDb);
  seedMainHistory(historyDb, { turns: MESSAGES / 2 });
  const rows = historyDb.prepare('SELECT count(*) c, sum(length(cast(data_json AS blob))) bytes FROM local_runtime_message_rows').get();
  const seedMs = performance.now() - t0;
  const deleteMode = {
    journalMode: historyDb.prepare('PRAGMA journal_mode').get().journal_mode,
    dbBytes: sizeOf(historyPath), walBytes: sizeOf(historyPath + '-wal'),
    shmBytes: sizeOf(historyPath + '-shm'), tempDirBytes: dirBytes(temp.directory),
  };
  historyDb.exec('PRAGMA journal_mode=WAL');
  historyDb.prepare('DELETE FROM local_runtime_message_rows WHERE rowid IN (SELECT rowid FROM local_runtime_message_rows LIMIT 100)').run();
  historyDb.prepare('UPDATE local_runtime_message_rows SET data_json = data_json WHERE rowid = 1').run();
  const walMode = {
    journalMode: historyDb.prepare('PRAGMA journal_mode').get().journal_mode,
    dbBytes: sizeOf(historyPath), walBytes: sizeOf(historyPath + '-wal'),
    shmBytes: sizeOf(historyPath + '-shm'), tempDirBytes: dirBytes(temp.directory),
  };
  historyDb.close();

  const taskPath = taskTemp.path('tasks.db');
  const taskDb = openDatabase(taskPath);
  const world = createTaskWorld({ db: taskDb, concurrency: () => 1 });
  for (let i = 0; i < TASKS; i++) {
    world.addTask('storage-task-' + i, { content: '存储基线任务 ' + i, queuedAt: 1_800_000_000_000 + i });
  }
  const taskMode = {
    journalMode: taskDb.prepare('PRAGMA journal_mode').get().journal_mode,
    dbBytes: sizeOf(taskPath), walBytes: sizeOf(taskPath + '-wal'), shmBytes: sizeOf(taskPath + '-shm'),
    tempDirBytes: dirBytes(taskTemp.directory),
  };
  taskDb.close();

  console.log(JSON.stringify({
    schemaVersion: 1, suite: 'v2-soak-storage', generatedAt: new Date().toISOString(),
    node: process.version,
    scope: 'Host-only Linux file-backed SQLite storage footprint on synthetic rows; temporary directory removed after measurement.',
    history: { messages: rows.c, dataBytes: rows.bytes, seedMs: Math.round(seedMs), deleteJournal: deleteMode, walJournal: walMode },
    tasks: { tasks: TASKS, deleteJournal: taskMode },
  }, null, 2));
} finally {
  temp.cleanup();
  taskTemp.cleanup();
}
