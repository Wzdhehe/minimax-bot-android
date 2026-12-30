// SPDX-License-Identifier: AGPL-3.0-only
// Counting SQLite facade over node:sqlite. Real host modules keep using the
// same prepared statements; only execution calls are counted.
function verbOf(sql) {
  const s = String(sql).trim().replace(/^\/\*[\s\S]*?\*\//, '').trim().toUpperCase();
  if (s.startsWith('SELECT') || s.startsWith('PRAGMA') || s.startsWith('WITH')) return 'read';
  if (s.startsWith('INSERT') || s.startsWith('UPDATE') || s.startsWith('DELETE') || s.startsWith('REPLACE')) return 'write';
  return 'other';
}

export function countingDb(raw) {
  const stats = {
    prepare: 0, exec: 0, get: 0, all: 0, run: 0,
    read: 0, write: 0, other: 0,
    byVerb: { read: 0, write: 0, other: 0 },
    statements: new Map(),
  };
  const bump = (sql, kind, method) => {
    stats[method]++;
    const verb = verbOf(sql);
    stats[verb]++;
    stats.byVerb[verb]++;
    const key = verb + ':' + String(sql).replace(/\s+/g, ' ').slice(0, 120);
    stats.statements.set(key, (stats.statements.get(key) || 0) + 1);
  };
  const wrap = (st, sql) => new Proxy(st, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, target);
      if (prop === 'get' || prop === 'all' || prop === 'run') {
        return (...args) => { bump(sql, prop, prop); return value.apply(target, args); };
      }
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const facade = new Proxy(raw, {
    get(target, prop) {
      if (prop === '__stats') return stats;
      if (prop === '__raw') return raw;
      if (prop === 'prepare') return (sql) => { stats.prepare++; return wrap(target.prepare(sql), sql); };
      if (prop === 'exec') return (sql) => { stats.exec++; bump(sql, 'exec', 'exec'); return target.exec(sql); };
      const value = Reflect.get(target, prop, target);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { db: facade, stats, raw };
}

export function snapshotDbStats(stats) {
  return {
    prepare: stats.prepare, exec: stats.exec, get: stats.get, all: stats.all, run: stats.run,
    read: stats.read, write: stats.write, other: stats.other,
  };
}
export function diffDbStats(before, stats) {
  const after = snapshotDbStats(stats);
  const out = {};
  for (const key of Object.keys(after)) out[key] = after[key] - before[key];
  return out;
}
