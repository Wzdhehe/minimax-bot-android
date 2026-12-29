// SPDX-License-Identifier: AGPL-3.0-only
// Redaction, raw-metric extraction and median/range aggregation helpers.
export function redactText(text, replacements = {}) {
  let out = String(text ?? '');
  for (const [from, to] of Object.entries(replacements)) {
    if (!from) continue;
    out = out.split(from).join(to);
  }
  out = out.replace(/(?:GITHUB_PAT|ANYSEARCH_API_KEY|FLYAI_API_KEY|API[_-]?KEY|TOKEN|SECRET|PASSWORD|AUTHORIZATION|BEARER)(\s*[=:]\s*)[^\s"',;]+/gi, '$1<redacted>');
  out = out.replace(/(sk-[A-Za-z0-9_-]{8,})/g, '<redacted-key>');
  out = out.replace(/(Bearer\s+)[A-Za-z0-9._-]{8,}/gi, '$1<redacted>');
  return out;
}

export function extractJsonLines(text, prefix = 'V15FLING ') {
  const rows = [];
  const errors = [];
  for (const rawLine of String(text ?? '').split(/\r?\n/)) {
    const idx = rawLine.indexOf(prefix);
    if (idx < 0) continue;
    const payload = rawLine.slice(idx + prefix.length).trim();
    if (!payload.startsWith('{')) continue;
    try {
      rows.push(JSON.parse(payload));
    } catch (e) {
      errors.push({ line: payload.slice(0, 160), error: String(e && e.message ? e.message : e) });
    }
  }
  return { rows, errors };
}

export function stats(values) {
  const nums = values.filter((v) => typeof v === 'number' && Number.isFinite(v)).sort((a, b) => a - b);
  if (!nums.length) return { n: 0, min: null, median: null, max: null };
  const mid = Math.floor(nums.length / 2);
  const median = nums.length % 2 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  return { n: nums.length, min: nums[0], median, max: nums[nums.length - 1] };
}

function get(obj, path) {
  let cur = obj;
  for (const part of path.split('.')) {
    if (cur == null || typeof cur !== 'object') return undefined;
    cur = cur[part];
  }
  return cur;
}

const RUN_TOP_FIELDS = ['coldHostMs', 'rssDeltaKiB', 'total.bunnyMarkdownBuilds', 'total.gptMarkdownBuilds', 'total.paints', 'total.layoutBuilderBuilds', 'total.distinctBubbleIds', 'total.bubbleBuilds'];
const PHASE_FIELDS = {
  slow: ['wallMs', 'simMs', 'hostMs', 'actualDistance', 'bubbleBuilds', 'gptMarkdownBuilds', 'bunnyMarkdownBuilds', 'firstTimeIds', 'revisitIds'],
  flingFirst: ['wallMs', 'simMs', 'hostMs', 'actualDistance', 'bubbleBuilds', 'gptMarkdownBuilds', 'bunnyMarkdownBuilds', 'firstTimeIds', 'revisitIds'],
  leaveReturn: ['wallMs', 'simMs', 'bubbleBuilds', 'gptMarkdownBuilds', 'firstTimeIds', 'revisitIds', 'disposedCount'],
  samePathSecond: ['wallMs', 'simMs', 'hostMs', 'actualDistance', 'bubbleBuilds', 'gptMarkdownBuilds', 'bunnyMarkdownBuilds', 'firstTimeIds', 'revisitIds'],
  settingsReturn: ['wallMs', 'bubbleBuilds', 'bubbleBuildsDuringSettings', 'modelsVisible'],
  samePathAfterSettings: ['wallMs', 'simMs', 'hostMs', 'actualDistance', 'bubbleBuilds', 'gptMarkdownBuilds', 'bunnyMarkdownBuilds', 'firstTimeIds', 'revisitIds'],
};

export function aggregateRuns(rows) {
  const measured = rows.filter((r) => r && r.kind === 'run' && r.warmup === false);
  const groups = new Map();
  for (const row of measured) {
    const key = [row.scenario, row.page, row.variant, row.scale].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const out = [];
  for (const [key, list] of groups) {
    const [scenario, page, variant, scale] = key.split('|');
    const metrics = {};
    for (const field of RUN_TOP_FIELDS) {
      metrics[field] = stats(list.map((r) => get(r, field)));
    }
    for (const [phase, fields] of Object.entries(PHASE_FIELDS)) {
      for (const field of fields) {
        const vals = list.map((r) => get(r, 'phases.' + phase + '.' + field)).filter((v) => v !== undefined && v !== null && v !== false);
        const s = stats(vals);
        if (s.n > 0) metrics[phase + '.' + field] = s;
      }
    }
    out.push({
      scenario,
      page,
      variant,
      scale: Number(scale),
      warmupRowsExcluded: rows.filter((r) => r && r.kind === 'run' && r.warmup === true && r.scenario === scenario && r.page === page && r.variant === variant && r.scale === Number(scale)).length,
      samples: list.length,
      repeatValues: list.map((r) => r.repeat),
      metrics,
    });
  }
  out.sort((a, b) => (a.scenario + a.page + a.variant).localeCompare(b.scenario + b.page + b.variant) || a.scale - b.scale);
  return { groups: out, measuredRows: measured.length, excludedWarmup: rows.filter((r) => r && r.kind === 'run' && r.warmup === true).length };
}

const PROBE_FIELDS = ['mdInit', 'mdDispose', 'mdActive', 'mdHit', 'mdPlain', 'mdFull', 'mdInvalidateDeps', 'mdInvalidateContent', 'mdInvalidateFiles', 'previewHit', 'previewMiss', 'previewEvict', 'previewCount', 'thumbHit', 'thumbMiss', 'thumbEvict', 'thumbOversize', 'thumbDecodeCalls', 'thumbCount', 'thumbBytes', 'foldHit', 'foldMiss', 'foldLayout', 'foldEvict', 'foldCount', 'anchorInit', 'anchorDispose', 'anchorActive', 'arrivalInit', 'arrivalDispose', 'arrivalActive', 'thumbStateInit', 'thumbStateDispose', 'thumbStateActive', 'cacheClear'];

export function aggregateProbes(rows) {
  const probes = rows.filter((r) => r && String(r.kind || '').startsWith('probe') && r.warmup !== true);
  const groups = new Map();
  for (const row of probes) {
    const key = [row.scenario || row.kind, row.page || '-', row.variant || '-', row.scale || 0].join('|');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const out = [];
  for (const [key, list] of groups) {
    const [scenario, page, variant, scale] = key.split('|');
    const metrics = {};
    for (const snap of ['probeCold', 'probeSlow', 'probeFling', 'probeReturn', 'probeSecond', 'probeUnmount']) {
      for (const field of PROBE_FIELDS) {
        const vals = list.map((r) => get(r, snap + '.' + field));
        const s = stats(vals);
        if (s.n > 0) metrics[snap + '.' + field] = s;
      }
    }
    for (const snap of ['before', 'after']) {
      for (const field of PROBE_FIELDS) {
        const vals = list.map((r) => get(r, snap + '.' + field));
        const s = stats(vals);
        if (s.n > 0) metrics[snap + '.' + field] = s;
      }
    }
    out.push({ scenario, page, variant, scale: Number(scale), samples: list.length, metrics });
  }
  return { groups: out, measuredRows: probes.length };
}

export function summarizeAcceptance(stages) {
  const order = ['PASS', 'FAIL', 'BLOCKED', 'NOT_RUN'];
  const counts = Object.fromEntries(order.map((k) => [k, 0]));
  for (const s of stages) counts[s.status] = (counts[s.status] || 0) + 1;
  return counts;
}
