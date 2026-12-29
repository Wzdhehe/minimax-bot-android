// SPDX-License-Identifier: AGPL-3.0-only
// Deterministic virtual clock + fake setTimeout for real wakeRuntime/chiefWake.
// Only setTimeout/clearTimeout are replaced; setImmediate stays real for microtask draining.
export function createVirtualClock(start = 1_700_000_000_000) {
  let mono = 0;
  const base = start;
  const timers = new Map();
  let seq = 1;
  let installed = false;
  let installedCount = 0;
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const errors = [];
  let fired = 0;

  function fakeSetTimeout(fn, delay = 0, ...args) {
    const id = seq++;
    const at = mono + Math.max(0, Number(delay) || 0);
    timers.set(id, {id, at, fn, args});
    return {
      id,
      unref() { return this; },
      ref() { return this; },
      hasRef() { return false; },
      [Symbol.toPrimitive]() { return id; },
    };
  }
  function fakeClearTimeout(handle) {
    if (handle === null || handle === undefined) return;
    const id = typeof handle === 'object' ? handle.id : handle;
    timers.delete(id);
  }
  function install() {
    installedCount++;
    if (installed) return;
    globalThis.setTimeout = fakeSetTimeout;
    globalThis.clearTimeout = fakeClearTimeout;
    installed = true;
  }
  function restore() {
    installedCount = Math.max(0, installedCount - 1);
    if (!installed || installedCount > 0) return;
    globalThis.setTimeout = realSetTimeout;
    globalThis.clearTimeout = realClearTimeout;
    installed = false;
  }
  async function flush(turns = 2) {
    for (let i = 0; i < turns; i++) await new Promise((resolve) => realSetTimeout(resolve, 0));
  }
  function now() { return base + mono; }
  function monotonic() { return mono; }
  async function advance(ms) {
    const target = mono + Math.max(0, Number(ms) || 0);
    let guard = 0;
    while (true) {
      let pick = null;
      for (const timer of timers.values()) {
        if (timer.at <= target && (!pick || timer.at < pick.at || (timer.at === pick.at && timer.id < pick.id))) pick = timer;
      }
      if (!pick) break;
      timers.delete(pick.id);
      if (pick.at > mono) mono = pick.at;
      fired++;
      try { pick.fn(...pick.args); } catch (error) { errors.push(error); }
      await flush(1);
      if (++guard > 20000) throw new Error('virtual_timer_loop');
    }
    mono = target;
    await flush(2);
  }
  return {
    install, restore, now, monotonic, advance, flush,
    pending: () => timers.size,
    nextAt: () => {
      let min = Infinity;
      for (const timer of timers.values()) min = Math.min(min, timer.at);
      return Number.isFinite(min) ? min : null;
    },
    stats: () => ({fired, pending: timers.size, errors: errors.length}),
    takeErrors: () => errors.splice(0),
    real: {setTimeout: realSetTimeout, clearTimeout: realClearTimeout},
  };
}
