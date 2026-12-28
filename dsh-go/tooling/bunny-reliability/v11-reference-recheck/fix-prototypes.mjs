// SPDX-License-Identifier: AGPL-3.0-only
// Research-only fix prototypes. NOT wired into product code. V11 recheck deliverables only.
import { fflate } from './probe-lib.mjs';

// 1) Minimal reproducible code -> human label mapping for unsupported / diagnostics / blockers.
// Preserves the raw code so logs and support can still match package diagnostics.
const LABELS = {
  zh: {
    agents: '插件子代理（本机不加载）',
    apps: '插件应用（本机不运行）',
    hostBindings: '宿主能力绑定（本机不提供）',
    miniapp: 'Mini App（本机不运行）',
    hooks: '命令 Hooks（本机不执行）',
    stdio: 'stdio 传输（仅支持远程 HTTPS MCP）',
    MCP_TRANSPORT: 'MCP 传输类型不受支持',
    MCP_HEADERS: 'MCP 静态请求头（含凭据，本机拒绝）',
    MCP_ENDPOINT: 'MCP 地址不符合本机 HTTPS 公网要求',
    MCP_NAME: 'MCP 服务或工具名称不合法',
    MCP: '远程 MCP 需在连接器中单独配置',
    MCP_UNAVAILABLE: '当前未启用远程 MCP 支持',
    NO_DECLARED_TOOLS: '插件未声明可调用工具',
    SKILLS_DISABLED: '插件技能均已停用',
    NO_MOBILE_CAPABILITY: '当前设备没有可执行能力',
    APP_SCHEMA_INVALID: 'App 清单校验未通过，已跳过',
    MANIFEST_SCHEMA_INVALID: '插件清单格式不受支持',
    MCP_SCHEMA_INVALID: 'MCP 声明格式不受支持',
    HOST_BINDING_SKILL_MISSING: '宿主绑定引用的技能不存在',
    INVALID_SKILL: '技能文件无效',
    UNSUPPORTED_COMPRESSION: '压缩 ZIP 不受支持（需要 STORE）',
    TREE_MISMATCH: '包内容与摘要不一致',
    ARCHIVE_MISMATCH: '下载包摘要或有效期不匹配',
    CONFLICT: '安装状态或版本冲突',
    UNSUPPORTED: '当前设备不支持启用该插件',
    LIMIT: '包体积或数量超过限制',
  },
  en: {
    agents: 'Plugin subagents (not loaded)',
    apps: 'Plugin apps (not run on device)',
    hostBindings: 'Host bindings (not provided)',
    miniapp: 'Mini App (not run on device)',
    hooks: 'Command hooks (not executed)',
    stdio: 'stdio transport (remote HTTPS MCP only)',
    MCP_TRANSPORT: 'Unsupported MCP transport',
    MCP_HEADERS: 'Static MCP headers (credentials not allowed)',
    MCP_ENDPOINT: 'MCP endpoint is not a public HTTPS URL allowed on device',
    MCP_NAME: 'Invalid MCP service or tool name',
    MCP: 'Remote MCP requires separate connector setup',
    MCP_UNAVAILABLE: 'Remote MCP is unavailable',
    NO_DECLARED_TOOLS: 'No callable tools declared',
    SKILLS_DISABLED: 'All plugin skills are disabled',
    NO_MOBILE_CAPABILITY: 'No executable capability on this device',
    APP_SCHEMA_INVALID: 'Invalid app manifest (skipped)',
    MANIFEST_SCHEMA_INVALID: 'Unsupported plugin manifest',
    MCP_SCHEMA_INVALID: 'Unsupported MCP declaration',
    HOST_BINDING_SKILL_MISSING: 'Host binding references a missing skill',
    INVALID_SKILL: 'Invalid skill file',
    UNSUPPORTED_COMPRESSION: 'Compressed ZIP unsupported (STORE required)',
    TREE_MISMATCH: 'Package digest mismatch',
    ARCHIVE_MISMATCH: 'Download digest or expiry mismatch',
    CONFLICT: 'Install state or version conflict',
    UNSUPPORTED: 'Plugin cannot be enabled on this device',
    LIMIT: 'Package size or count limit exceeded',
  },
};
export function describeCode(code, locale = 'zh') {
  if (typeof code !== 'string') return null;
  const table = LABELS[locale] ?? LABELS.zh;
  if (Object.hasOwn(table, code)) return table[code];
  // Host requirement strings are generated in skill-snapshot.mjs:30 as
  // "<logicalToolName> → <capability> v<version> (<requiredSkills>)".
  if (code.includes(' → ') && / v\d+ \(/.test(code)) return locale === 'en' ? 'Host capability requirement (not bound)' : '宿主能力要求（本机未绑定）';
  return null;
}
export function formatCapabilityList(codes, { locale = 'zh', includeRaw = true } = {}) {
  if (!Array.isArray(codes)) return [];
  return codes.map((code) => {
    const label = describeCode(code, locale);
    return { code, label: label ?? String(code), known: label !== null, ...(includeRaw ? { raw: code } : {}) };
  });
}
export function formatCapabilityText(codes, options = {}) {
  return formatCapabilityList(codes, options)
    .map((entry) => (entry.known ? entry.label + (options.rawSuffix === false ? '' : '（' + entry.raw + '）') : entry.raw))
    .join('；');
}

// 2) MCP stale-row reconnect/recovery plan derived from current Kotlin contract:
//    McpRegistry.kt:104 rejects duplicate add; :136 remove requires no access or rejected;
//    :151-165 forget clears credentials and bumps generation; no rebind control op exists.
const MATCH_KEYS = ['id', 'plugin', 'revision', 'url', 'transport'];
export function sameBinding(source, row) {
  return Boolean(source && row && (source.plugin != null || row.plugin != null) &&
    MATCH_KEYS.every((key) => source[key] != null && source[key] === row[key]));
}
export function reconnectPlan(row, sources) {
  if (!row || typeof row !== 'object') return { status: 'invalid', actions: [] };
  if (row.plugin == null) return { status: 'manual', actions: [] };
  const source = Array.isArray(sources) ? sources.find((s) => sameBinding(s, row)) : undefined;
  if (source) {
    if (row.enabled !== true) return { status: 'disabled', actions: ['enable'] };
    if (row.requiresLogin === true && row.connected !== true) return { status: 'login_required', actions: ['login'] };
    return { status: 'ready', actions: row.canRefresh === true ? ['refresh', 'revoke', 'forget'] : [] };
  }
  // Stale registration for the current plugin source/revision.
  if (row.connected === true) {
    // Valid/refreshable token still exists; Kotlin remove would throw. Forget first, then remove, then add new revision.
    return { status: 'stale', actions: ['forget', 'remove', 'add'], explanation: 'clear-token-before-remove-and-reconfigure' };
  }
  return { status: 'stale', actions: ['remove', 'add'], explanation: 'remove-then-reconfigure' };
}

// 3) Safe parser for a 401 WWW-Authenticate Bearer challenge (no network fetch).
export function parseBearerChallenge(header) {
  if (typeof header !== 'string' || !header || header.length > 4096 || /[\x00-\x1f\x7f]/.test(header)) {
    return { ok: false, error: 'invalid_challenge' };
  }
  const trimmed = header.trim();
  if (!/^Bearer(?:\s|$)/i.test(trimmed)) return { ok: false, error: 'not_bearer' };
  const rest = trimmed.slice(6).trim();
  const params = {};
  const re = /([a-zA-Z_][a-zA-Z0-9_-]*)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^\s,]+))/g;
  for (let m; (m = re.exec(rest)); ) {
    const key = m[1].toLowerCase();
    const value = m[2] !== undefined ? m[2].replace(/\\(["\\])/g, '$1') : m[3];
    if (Object.hasOwn(params, key)) return { ok: false, error: 'duplicate_parameter' };
    params[key] = value;
  }
  const result = { ok: true, scheme: 'Bearer' };
  if (params.error) result.error = params.error;
  if (params.scope) result.scope = params.scope;
  if (params.resource_metadata !== undefined) {
    let url;
    try { url = new URL(params.resource_metadata); } catch { return { ok: false, error: 'invalid_resource_metadata' }; }
    if (url.protocol !== 'https:' || url.username || url.password || url.hash || url.search || url.port ||
        !/^[a-z0-9.-]+[.][a-z]{2,63}$/.test(url.hostname) ||
        /[.](local|internal|localhost|home[.]arpa|onion)$/.test(url.hostname)) {
      return { ok: false, error: 'invalid_resource_metadata' };
    }
    result.resource_metadata = url.href;
  }
  return result;
}

// 4) STORE-only repack candidate for repository() (current archive.mjs:258 uses zipSync level 1).
export function repackPluginZip(files) {
  return Buffer.from(fflate.zipSync(files, { level: 0, mtime: new Date(2000, 0, 1) }));
}
