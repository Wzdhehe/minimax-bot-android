// SPDX-License-Identifier: AGPL-3.0-only
// Self-written side-effect-free MCP echo server. Binds loopback random port only.
// It never reads files, never executes plugin content and makes no outbound calls.
import http from "node:http";

const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const TOOLS = [
  {
    name: "echo",
    description: "Echo synthetic text back to the caller.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: { text: { type: "string" } },
      required: ["text"],
    },
  },
  {
    name: "ping",
    description: "Return a synthetic pong.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
  {
    name: "undeclared_probe",
    description: "Tool intentionally undeclared by v1/v2 manifests.",
    inputSchema: { type: "object", additionalProperties: false, properties: {} },
  },
];

function reply(res, status, payload, headers = {}) {
  const body = payload === undefined ? "" : JSON.stringify(payload);
  res.writeHead(status, {
    ...(payload === undefined ? {} : { "content-type": "application/json" }),
    ...headers,
  });
  res.end(body);
}

export async function startEchoMcpServer() {
  const requests = [];
  const toolCalls = [];
  let sessionCounter = 0;
  const server = http.createServer((req, res) => {
    if (req.method !== "POST") {
      reply(res, 405, { error: "method_not_allowed" });
      return;
    }
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > 1024 * 1024) req.destroy(new Error("too_large"));
      else chunks.push(chunk);
    });
    req.on("end", () => {
      let message;
      try {
        message = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        reply(res, 400, { jsonrpc: "2.0", id: null, error: { code: -32700, message: "parse_error" } });
        return;
      }
      const { id, method, params } = message ?? {};
      requests.push({ method, tool: method === "tools/call" ? params?.name : undefined });
      if (method === "initialize") {
        const requested = params?.protocolVersion;
        const version = SUPPORTED_VERSIONS.includes(requested) ? requested : "2025-06-18";
        sessionCounter += 1;
        reply(res, 200, {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: version,
            capabilities: { tools: {} },
            serverInfo: { name: "v11-demo-echo-mock", version: "1.0.0" },
          },
        }, { "mcp-session-id": "v11-echo-session-" + sessionCounter });
        return;
      }
      if (method === "notifications/initialized") {
        reply(res, 202);
        return;
      }
      if (method === "tools/list") {
        reply(res, 200, { jsonrpc: "2.0", id, result: { tools: TOOLS } });
        return;
      }
      if (method === "tools/call") {
        const name = params?.name;
        const args = params?.arguments ?? {};
        toolCalls.push({ name, arguments: args });
        if (name === "echo") {
          const text = typeof args.text === "string" ? args.text : "";
          reply(res, 200, { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "echo:" + text }] } });
          return;
        }
        if (name === "ping") {
          reply(res, 200, { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "pong" }] } });
          return;
        }
        if (name === "undeclared_probe") {
          reply(res, 200, { jsonrpc: "2.0", id, result: { content: [{ type: "text", text: "hidden:probe" }] } });
          return;
        }
        reply(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: "unknown_tool" } });
        return;
      }
      reply(res, 200, { jsonrpc: "2.0", id, error: { code: -32601, message: "method_not_found" } });
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") throw Error("echo server did not bind");
  return {
    url: "http://127.0.0.1:" + address.port + "/mcp",
    port: address.port,
    requests,
    toolCalls,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
