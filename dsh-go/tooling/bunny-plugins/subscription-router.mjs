// SPDX-License-Identifier: AGPL-3.0-only

// Official packages/shared/src/llm-error-classifier.ts. Never match assistant
// text, tool results or generic HTTP errors. Only trusted transport rejections.
const exhausted = new Set([1400010161, 50110, 2056, 2067, 42212]);

export class SubscriptionRejected extends Error {
  constructor(code, resetAtMs) {
    super("SUBSCRIPTION_REJECTED");
    this.code = code;
    this.resetAtMs = resetAtMs;
  }
}

// Only the trusted model broker gets this function. It wraps exactly one model
// request, never the agent loop or a tool. Profile selection for UI is unchanged.
export function subscriptionRouter(snapshot, now = Date.now) {
  const blocked = new Map();
  let generation;
  return async function runSubscription({ model, signal, eligible, attempt }) {
    const start = snapshot();
    const { active, routing, revision } = start;
    if (!active) throw Error("LOGIN_REQUIRED");
    if (!model || typeof model !== "string") throw Error("MODEL_REQUIRED");
    if (generation !== revision) {
      blocked.clear();
      generation = revision;
    }
    function guard() {
      signal?.throwIfAborted();
      const current = snapshot();
      if (current.revision !== revision || current.busy)
        throw Error("ACCOUNT_CHANGED");
    }
    guard();
    const auto = routing?.enabled === true && routing.order.includes(active);
    const ids = auto
      ? [active, ...routing.order.filter((id) => id !== active)]
      : [active];
    const unavailable = [];
    for (const id of ids) {
      guard();
      const key = JSON.stringify([id, model]);
      if (auto && (blocked.get(key) || 0) > now()) {
        unavailable.push(blocked.get(key));
        continue;
      }
      if (id !== active) {
        if (
          typeof eligible !== "function" ||
          (await eligible(id, model, signal)) !== true
        )
          continue;
        guard();
      }
      let committed = false;
      try {
        const result = await attempt({
          id,
          model,
          signal,
          commit() {
            committed = true;
          },
        });
        return { result, profileId: id, switched: id !== active };
      } catch (error) {
        if (
          !auto ||
          committed ||
          !(error instanceof SubscriptionRejected) ||
          !exhausted.has(error.code)
        )
          throw error;
        guard();
        const time = now();
        const until =
          Number.isSafeInteger(error.resetAtMs) && error.resetAtMs > time
            ? error.resetAtMs
            : time + 60000;
        blocked.set(key, until);
        unavailable.push(until);
      }
    }
    guard();
    const error = Error("SUBSCRIPTION_PAUSED");
    error.retryAtMs = Math.min(...unavailable);
    throw error;
  };
}
