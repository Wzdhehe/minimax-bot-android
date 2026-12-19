// SPDX-License-Identifier: AGPL-3.0-only
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { SSEClientTransport } from "@modelcontextprotocol/sdk/client/sse.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { check } from "./archive.mjs";
import { pluginMcpNameKey } from "./official.generated.mjs";

export async function discover(pkg, server, host, names, signal) {
  const { transport: t } = server.resolvedServer;
  const url = new URL(t.url);
  check(
    url.protocol === "https:" &&
      !url.username &&
      !url.password &&
      !url.hash &&
      !url.search &&
      !Object.keys(t.headers ?? {}).length,
    "UNSUPPORTED_TRANSPORT",
  );
  check(typeof host.request === "function", "NO_NETWORK_BROKER");
  const key = pluginMcpNameKey("LOCAL_MINIMAX", pkg.name, server.name);
  const lifetime = new AbortController();
  const stop = AbortSignal.any([signal, lifetime.signal]);
  const identity = {
    plugin: pkg.name,
    version: pkg.version,
    server: server.name,
    endpoint: url.href,
  };
  async function approve(action, detail = {}) {
    stop.throwIfAborted();
    const id = randomUUID();
    const result = await host.approve?.(
      { ...identity, ...detail, action, id },
      stop,
    );
    stop.throwIfAborted();
    check(result?.id === id && result.allow === true, "DENIED");
  }
  await approve("connect");
  // Native broker is mandatory. No ambient fetch, cookies, plugin headers or redirects.
  const fetch = async (input, init = {}) => {
    stop.throwIfAborted();
    const target = new URL(input);
    check(
      target.origin === url.origin &&
        !target.username &&
        !target.password &&
        (t.type === "sse" || target.href === url.href),
      "ENDPOINT_CHANGED",
    );
    const headers = {};
    for (const [k, v] of new Headers(init.headers)) {
      if (
        [
          "accept",
          "content-type",
          "mcp-protocol-version",
          "mcp-session-id",
          "last-event-id",
        ].includes(k)
      )
        headers[k] = v;
    }
    const response = await host.request(target.href, {
      method: init.method || "GET",
      body: init.body,
      headers,
      redirect: "error",
      credentials: "omit",
      signal: AbortSignal.any([stop, init.signal].filter(Boolean)),
    });
    check(
      !response.redirected &&
        !(response.status >= 300 && response.status < 400),
      "REDIRECT",
    );
    return response;
  };
  const transport =
    t.type === "sse"
      ? new SSEClientTransport(url, { fetch })
      : new StreamableHTTPClientTransport(url, { fetch });
  const client = new Client(
    { name: "bunny-android", version: "1.0.0" },
    { capabilities: {} },
  );
  const close = () => {
    signal.removeEventListener("abort", close);
    lifetime.abort();
    return client.close().catch(() => {});
  };
  signal.addEventListener("abort", close, { once: true });
  const timer = setTimeout(close, 30000);
  try {
    const opts = { signal: stop, timeout: 15000 };
    await client.connect(transport, opts);
    const found = new Map();
    let cursor;
    for (let page = 0; page < 8; page++) {
      const result = await client.listTools(cursor ? { cursor } : {}, opts);
      for (const tool of result.tools) {
        check(
          !found.has(tool.name) &&
            found.size < 128 &&
            JSON.stringify(tool).length <= 32768,
          "INVALID_INVENTORY",
        );
        found.set(tool.name, tool);
      }
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    check(!cursor, "TOO_MANY_PAGES");
    const declared = new Set(server.declaredTools.map((x) => x.name));
    const raw = [...found.keys()].filter(
      (n) => !declared.size || declared.has(n),
    );
    names.assignServers([{ key, name: server.name }]);
    const allocation = names.assignTools(key, raw);
    check(!allocation.errors.size, "NAME_COLLISION");
    const tools = raw.map((n) => {
      const tool = found.get(n);
      return {
        name: allocation.names.get(n),
        description: tool.description?.slice(0, 1024) || n,
        parameters: tool.inputSchema,
        async execute(input, cancel, context = {}) {
          cancel?.throwIfAborted();
          const args = JSON.stringify(input);
          check(
            input &&
              typeof input === "object" &&
              !Array.isArray(input) &&
              args.length <= 32768,
          );
          await approve("call", {
            sessionId: context.sessionId,
            turnId: context.turnId,
            tool: n,
            arguments: JSON.parse(args),
          });
          const active = AbortSignal.any([stop, cancel].filter(Boolean));
          active.throwIfAborted();
          const result = await client.callTool(
            { name: n, arguments: JSON.parse(args) },
            undefined,
            { signal: active, timeout: 30000 },
          );
          active.throwIfAborted();
          check(JSON.stringify(result).length <= 131072, "RESULT_TOO_LARGE");
          return result;
        },
      };
    });
    stop.throwIfAborted();
    return { tools, close };
  } catch (error) {
    await close();
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
