// SPDX-License-Identifier: AGPL-3.0-only
import {
  MCodeOAuthCore,
  createAuthNamespace,
  HttpOAuthClient,
  resolveMCodeOAuthEndpointConfig,
  TuiDailyCheckinApplication,
  getCurrentSigninStreak,
  validateSigninPanel,
  isSigninPanelClaimedToday,
  isSigninPanelClaimable,
} from "./account-core.generated.mjs";

// Trusted account process only. Never export core, leases, or the credential store over IPC.
export function createCore({ dataDir, region, credentialStore, fetchImpl }) {
  if (
    !credentialStore ||
    !["cn", "en"].includes(region) ||
    !dataDir ||
    !fetchImpl
  )
    throw Error("ACCOUNT_NOT_CONFIGURED");
  const context = { buildEnv: "prod", region };
  return new MCodeOAuthCore({
    namespace: createAuthNamespace({ ...context, dataDir }),
    credentialStore,
    oauthClient: new HttpOAuthClient({
      ...resolveMCodeOAuthEndpointConfig({}, context),
      loginRequestTimeoutMs: 15000,
      fetchImpl: (url, options) =>
        fetchImpl(url, { ...options, redirect: "error" }),
    }),
  });
}
export function accountSession(core, host) {
  let pending,
    epoch = 0,
    claim;
  function login() {
    if (pending) return pending;
    const current = ++epoch;
    pending = Promise.resolve()
      .then(() =>
        core.login({
          onDeviceAuthorization(p) {
            if (current !== epoch) return;
            const url = new URL(p.verificationUriComplete || p.verificationUri);
            if (
              url.protocol !== "https:" ||
              url.username ||
              url.password ||
              !host.allowedOrigins.includes(url.origin)
            )
              throw Error("UNTRUSTED_LOGIN");
            host.openVerification({
              url: url.href,
              userCode: p.userCode,
              expiresAtMs: Date.now() + p.expiresInSec * 1000,
            });
          },
        }),
      )
      .then(() => {
        if (current !== epoch) throw Error("CANCELLED");
      })
      .finally(() => {
        pending = undefined;
      });
    return pending;
  }
  async function cancel() {
    epoch++;
    await core.cancelLogin();
  }
  async function logout() {
    await cancel();
    await core.logout({ revoke: true });
  }
  async function status() {
    const current = epoch;
    if ((await core.getStatus()).status !== "authenticated")
      return { authenticated: false };
    const plan = await host.readPlan().catch(() => null);
    const panel = await host.gateway
      .getSigninPanel()
      .then(validateSigninPanel)
      .catch(() => null);
    if (epoch !== current) throw Error("ACCOUNT_CHANGED");
    return {
      authenticated: true,
      plan: ["token_plan", "mplan", "none"].includes(plan) ? plan : null,
      ...(panel
        ? {
            streak: getCurrentSigninStreak(panel.days),
            claimed: isSigninPanelClaimedToday(panel),
            claimable: isSigninPanelClaimable(panel),
            days: panel.days.map(({ day_no, points, status, is_today }) => ({
              day_no,
              points,
              status,
              is_today,
            })),
          }
        : {}),
    };
  }
  function checkIn() {
    if (claim) return claim;
    const current = epoch;
    const guard = () => {
      if (current !== epoch) throw Error("ACCOUNT_CHANGED");
    };
    const runner = new TuiDailyCheckinApplication({
      async getSigninPanel() {
        if ((await core.getStatus()).status !== "authenticated")
          throw Error("LOGIN_REQUIRED");
        guard();
        return host.gateway.getSigninPanel();
      },
      claimSignin() {
        guard();
        return host.gateway.claimSignin();
      },
    });
    claim = runner
      .run()
      .then(({ status, points, expireAtMs }) => {
        guard();
        return { status, points, expireAtMs };
      })
      .finally(() => {
        claim = undefined;
      });
    return claim;
  }
  async function usage() {
    const before = epoch;
    if ((await core.getStatus()).status !== "authenticated")
      return { signedIn: false };
    const [account, summary] = await Promise.allSettled([
      host.usage.getUsageQuota({ forceRefresh: true }),
      host.usage.getUsageSummary(),
    ]);
    if (before !== epoch || (await core.getStatus()).status !== "authenticated")
      throw Error("ACCOUNT_CHANGED");
    if (account.value?.signedIn === false) return { signedIn: false };
    if (!account.value && !summary.value) throw Error("USAGE_UNAVAILABLE");
    const {
      creditBalance,
      purchasedCredits,
      freeCredits,
      subscriptionType,
      planName,
      quota,
    } = account.value || {};
    return {
      signedIn: true,
      creditBalance,
      purchasedCredits,
      freeCredits,
      subscriptionType,
      planName,
      quota,
      summary: summary.value,
    };
  }
  return { status, login, cancel, logout, checkIn, usage };
}

import {
  UsageQuotaClient,
  DailyCheckinClient,
} from "./account-core.generated.mjs";
export function createAccount(options) {
  const core = createCore(options);
  const { region, fetchImpl, appVersion, allowedOrigins, openVerification } =
    options;
  const common = {
    region,
    buildEnv: "prod",
    fetchImpl: (url, init) => fetchImpl(url, { ...init, redirect: "error" }),
  };
  const tokenProvider = async () => {
    if ((await core.getStatus()).status !== "authenticated") return undefined;
    const { accessToken } = await core.getAccessToken({
      requiredScopes: ["agent.default"],
      minValidityMs: 60000,
    });
    return { accessToken };
  };
  const usage = new UsageQuotaClient({ ...common, tokenProvider });
  const gateway = new DailyCheckinClient({
    ...common,
    appVersion,
    tokenProvider: async () => {
      const token = await tokenProvider();
      if (!token) return;
      const { realUserID } = await usage.resolveAccountIdentity(
        token.accessToken,
      );
      return { ...token, realUserID };
    },
  });
  return {
    authenticated: async () =>
      (await core.getStatus()).status === "authenticated",
    ...accountSession(core, {
      allowedOrigins,
      openVerification,
      usage,
      gateway,
      readPlan: async () => (await usage.getUsageQuota()).subscriptionType,
    }),
  };
}

import { subscriptionRouter } from "./subscription-router.mjs";
export { SubscriptionRejected } from "./subscription-router.mjs";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { readFile, mkdir, writeFile, rename } from "node:fs/promises";

// The small profile index contains only opaque IDs and user-chosen aliases.
export async function openAccounts(root, optionsFor) {
  return profileManager(root, (id, dir) =>
    createAccount({ ...optionsFor(id), dataDir: dir }),
  );
}
export async function profileManager(root, make) {
  await mkdir(root, { recursive: true, mode: 0o700 });
  const file = path.join(root, "profiles.json");
  let index = { profiles: [], active: null },
    busy = false,
    revision = 0,
    pending;
  try {
    index = JSON.parse(await readFile(file, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const sessions = new Map();
  function session(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw Error("INVALID_PROFILE");
    if (!sessions.has(id)) sessions.set(id, make(id, path.join(root, id)));
    return sessions.get(id);
  }
  async function save(next) {
    await writeFile(file + ".tmp", JSON.stringify(next), { mode: 0o600 });
    await rename(file + ".tmp", file);
    index = next;
    revision++;
  }
  async function exclusive(fn) {
    if (busy) throw Error("ACCOUNT_BUSY");
    busy = true;
    try {
      return await fn();
    } finally {
      busy = false;
    }
  }
  async function read(method) {
    const v = revision,
      id = index.active;
    const result = id
      ? await session(id)[method]()
      : { authenticated: false, signedIn: false };
    if (v !== revision) throw Error("ACCOUNT_CHANGED");
    return { ...result, ...structuredClone(index) };
  }
  function login(alias) {
    return exclusive(async () => {
      const id = alias ? randomUUID() : index.active || randomUUID();
      const label = alias?.trim() || "MiniMax";
      if (
        label.length > 48 ||
        index.profiles.some((p) => p.label === label && p.id !== id)
      )
        throw Error("INVALID_ALIAS");
      pending = session(id);
      try {
        await pending.login();
        const profiles = index.profiles.some((p) => p.id === id)
          ? index.profiles
          : [...index.profiles, { id, label }];
        await save({ ...index, profiles, active: id });
      } finally {
        pending = undefined;
      }
    });
  }
  return {
    setMediaSource: (source) =>
      exclusive(async () => {
        if (!["account", "custom"].includes(source))
          throw Error("INVALID_MEDIA_SOURCE");
        await save({ ...index, mediaSource: source });
      }),
    // Broker only. Bind each request to a service handle, never a raw key.
    async mediaAccess(kind, broker) {
      if (!["mmx", "asr"].includes(kind)) throw Error("INVALID_SERVICE");
      const v = revision,
        id = index.active;
      const check = () => {
        if (busy || revision !== v) throw Error("ACCOUNT_CHANGED");
      };
      check();
      const custom = await broker.hasCustomKey();
      const source = index.mediaSource ?? (custom ? "custom" : "account");
      let reason;
      if (source === "custom") {
        if (!custom) reason = "KEY_REQUIRED";
      } else if (source === "account") {
        if (!id || !(await session(id).authenticated()))
          reason = "LOGIN_REQUIRED";
        else if ((await broker.supportsAccount(id, kind)) !== true)
          reason = "SERVICE_UNAVAILABLE";
      } else throw Error("INVALID_MEDIA_SOURCE");
      check();
      return {
        source,
        reason,
        available: !reason,
        dispatch: async (payload) => {
          check();
          if (reason) throw Error(reason);
          if (source === "custom") return broker.custom(kind, payload);
          if (!(await session(id).authenticated()))
            throw Error("LOGIN_REQUIRED");
          check();
          return broker.account(id, kind, payload);
        },
      };
    },
    runSubscription: subscriptionRouter(() => ({
      active: index.active,
      routing: index.routing,
      revision,
      busy,
    })),
    configureRouting: (enabled, ids) => {
      const order = Array.isArray(ids) ? [...ids] : [];
      return exclusive(async () => {
        if (
          typeof enabled !== "boolean" ||
          !Array.isArray(ids) ||
          new Set(order).size !== order.length ||
          order.some((id) => !index.profiles.some((p) => p.id === id)) ||
          (enabled && (order.length < 2 || !order.includes(index.active)))
        )
          throw Error("INVALID_ROUTING");
        await save({ ...index, routing: { enabled, order } });
      });
    },
    status: () => read("status"),
    usage: () => read("usage"),
    login,
    cancel: async () => pending?.cancel(),
    select: (id) =>
      exclusive(async () => {
        if (!index.profiles.some((p) => p.id === id))
          throw Error("UNKNOWN_PROFILE");
        await save({ ...index, active: id });
      }),
    checkIn: () =>
      exclusive(async () => {
        if (!index.active) throw Error("LOGIN_REQUIRED");
        return session(index.active).checkIn();
      }),
    logout: () =>
      exclusive(async () => {
        if (!index.active) return;
        await session(index.active).logout();
        sessions.delete(index.active);
        const profiles = index.profiles.filter((p) => p.id !== index.active);
        const order = (index.routing?.order || []).filter(
          (id) => id !== index.active,
        );
        await save({
          profiles,
          active: null,
          routing: {
            order,
            enabled: order.length > 1 && index.routing?.enabled === true,
          },
        });
      }),
  };
}
