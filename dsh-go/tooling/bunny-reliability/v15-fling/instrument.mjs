#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Applies anchored counter instrumentation to a TEMP COPY only and writes a
// reproducible unified diff. Fails if any anchor is missing or ambiguous.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync, existsSync, mkdtempSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
function arg(name, fallback = null) {
  const i = args.indexOf('--' + name);
  return i >= 0 && i + 1 < args.length ? args[i + 1] : fallback;
}
const appDir = resolve(arg('app', ''));
const outDiff = arg('diff', '');
if (!appDir || !existsSync(appDir)) {
  console.error('instrument: --app <temp app dir> is required and must exist');
  process.exit(2);
}
const probeSrc = join(here, 'probe/v15_fling_probe.dart');

function replaceOnce(rel, label, find, replace) {
  const p = join(appDir, rel);
  const src = readFileSync(p, 'utf8');
  const first = src.indexOf(find);
  if (first < 0) throw new Error('anchor missing: ' + rel + ' [' + label + ']');
  if (src.indexOf(find, first + find.length) >= 0) throw new Error('anchor ambiguous: ' + rel + ' [' + label + ']');
  const next = src.slice(0, first) + replace + src.slice(first + find.length);
  writeFileSync(p, next);
}

const originals = new Map();
const touched = [];
function remember(rel) {
  if (!originals.has(rel)) originals.set(rel, readFileSync(join(appDir, rel), 'utf8'));
  if (!touched.includes(rel)) touched.push(rel);
}

// --- bunny_markdown.dart ---
let rel = 'lib/bunny/bunny_markdown.dart';
remember(rel);
replaceOnce(rel, 'import probe', "import 'bunny_tasks.dart';", "import 'bunny_tasks.dart';\nimport 'v15_fling_probe.dart';");
replaceOnce(rel, 'state fields',
  "  Widget? _rendered;\n  List<(String, String)> _links = const [];",
  "  Widget? _rendered;\n  List<(String, String)> _links = const [];\n\n  @override\n  void initState() {\n    super.initState();\n    V15Probe.markdownInit();\n  }\n\n  @override\n  void dispose() {\n    V15Probe.markdownDispose();\n    super.dispose();\n  }");
replaceOnce(rel, 'didChangeDependencies',
  "  void didChangeDependencies() {\n    super.didChangeDependencies();\n    _rendered = null;\n  }",
  "  void didChangeDependencies() {\n    super.didChangeDependencies();\n    if (_rendered != null) V15Probe.markdownInvalidate('dependencies');\n    _rendered = null;\n  }");
replaceOnce(rel, 'didUpdateWidget block',
  "    if (oldWidget.taskTitles != widget.taskTitles || oldWidget.text != widget.text || oldWidget.style != widget.style ||\n        widget.files.length != _links.length) {\n      _rendered = null;\n      return;\n    }",
  "    if (oldWidget.taskTitles != widget.taskTitles || oldWidget.text != widget.text || oldWidget.style != widget.style ||\n        widget.files.length != _links.length) {\n      V15Probe.markdownInvalidate('content');\n      _rendered = null;\n      return;\n    }");
replaceOnce(rel, 'didUpdateWidget loop',
  "      if (_links[i] != (file.name, file.id)) {\n        _rendered = null;\n        break;\n      }",
  "      if (_links[i] != (file.name, file.id)) {\n        V15Probe.markdownInvalidate('files');\n        _rendered = null;\n        break;\n      }");
replaceOnce(rel, 'build cached',
  "    if (_rendered case final cached?) return cached;",
  "    if (_rendered case final cached?) {\n      V15Probe.markdownHit();\n      return cached;\n    }");
replaceOnce(rel, 'plain branch',
  "    if (_links.isEmpty && widget.text.length <= 512 && _plain.hasMatch(widget.text)) {\n      return _rendered = Text(widget.text, style: body);\n    }",
  "    if (_links.isEmpty && widget.text.length <= 512 && _plain.hasMatch(widget.text)) {\n      V15Probe.markdownPlain();\n      return _rendered = Text(widget.text, style: body);\n    }");
replaceOnce(rel, 'full pipeline',
  "    final source = boldTableHeaders(blankLineBeforeTables(normalizeMath(",
  "    V15Probe.markdownFull();\n    final source = boldTableHeaders(blankLineBeforeTables(normalizeMath(");

// --- bunny_chat_rows.dart ---
rel = 'lib/bunny/bunny_chat_rows.dart';
remember(rel);
replaceOnce(rel, 'anchor init',
  "  void initState() {\n    super.initState();\n    widget.registry[widget.id] = context;\n  }",
  "  void initState() {\n    super.initState();\n    V15Probe.anchorInit();\n    widget.registry[widget.id] = context;\n  }");
replaceOnce(rel, 'anchor dispose',
  "  void dispose() {\n    if (identical(widget.registry[widget.id], context)) widget.registry.remove(widget.id);\n    super.dispose();\n  }",
  "  void dispose() {\n    V15Probe.anchorDispose();\n    if (identical(widget.registry[widget.id], context)) widget.registry.remove(widget.id);\n    super.dispose();\n  }");
replaceOnce(rel, 'thumbnail state',
  "  Uint8List? _decode() => widget.cache.thumbnail(widget.raw);\n\n  late Uint8List? _thumb = _decode();",
  "  Uint8List? _decode() {\n    V15Probe.thumbDecode();\n    return widget.cache.thumbnail(widget.raw);\n  }\n\n  late Uint8List? _thumb = _decode();\n\n  @override\n  void initState() {\n    super.initState();\n    V15Probe.thumbStateInit();\n  }\n\n  @override\n  void dispose() {\n    V15Probe.thumbStateDispose();\n    super.dispose();\n  }");
replaceOnce(rel, 'cache clear',
  "  void clear() {\n    _previews.clear();\n    _thumbs.clear();\n    _bytes = 0;\n    _folds.clear();\n  }",
  "  void clear() {\n    V15Probe.cacheClear();\n    V15Probe.sizes(preview: 0, thumbCountValue: 0, thumbBytesValue: 0, fold: 0);\n    _previews.clear();\n    _thumbs.clear();\n    _bytes = 0;\n    _folds.clear();\n  }");
replaceOnce(rel, 'preview hit',
  "    final hit = cacheable ? _previews.remove(text) : null;\n    if (hit != null) return _previews[text] = hit;",
  "    final hit = cacheable ? _previews.remove(text) : null;\n    if (hit != null) {\n      V15Probe.previewHit();\n      final value = _previews[text] = hit;\n      V15Probe.sizes(preview: _previews.length);\n      return value;\n    }\n    V15Probe.previewMiss();");
replaceOnce(rel, 'preview evict',
  "      if (_previews.length >= 24) _previews.remove(_previews.keys.first);",
  "      if (_previews.length >= 24) {\n        V15Probe.previewEvict();\n        _previews.remove(_previews.keys.first);\n      }");
replaceOnce(rel, 'preview tail',
  "      _previews[text] = result;\n    }\n    return result;",
  "      _previews[text] = result;\n    }\n    V15Probe.sizes(preview: _previews.length);\n    return result;");
replaceOnce(rel, 'thumb hit',
  "    final hit = _thumbs.remove(raw);\n    if (hit != null) return _thumbs[raw] = hit;",
  "    final hit = _thumbs.remove(raw);\n    if (hit != null) {\n      V15Probe.thumbHit();\n      final value = _thumbs[raw] = hit;\n      V15Probe.sizes(thumbCountValue: _thumbs.length, thumbBytesValue: _bytes);\n      return value;\n    }");
replaceOnce(rel, 'thumb miss',
  "      final bytes = base64Decode(raw);",
  "      V15Probe.thumbMiss();\n      final bytes = base64Decode(raw);");
replaceOnce(rel, 'thumb oversize',
  "      if (cost > limit) return bytes;",
  "      if (cost > limit) {\n        V15Probe.thumbOversize();\n        return bytes;\n      }");
replaceOnce(rel, 'thumb evict',
  "      while (_thumbs.length >= 32 || _bytes + cost > limit) {\n        final key = _thumbs.keys.first;\n        _bytes -= _thumbs.remove(key)!.length + key.length * 2;\n      }",
  "      while (_thumbs.length >= 32 || _bytes + cost > limit) {\n        V15Probe.thumbEvict();\n        final key = _thumbs.keys.first;\n        _bytes -= _thumbs.remove(key)!.length + key.length * 2;\n      }");
replaceOnce(rel, 'thumb tail',
  "      _bytes += cost;\n      return _thumbs[raw] = bytes;",
  "      _bytes += cost;\n      final stored = _thumbs[raw] = bytes;\n      V15Probe.sizes(thumbCountValue: _thumbs.length, thumbBytesValue: _bytes);\n      return stored;");
replaceOnce(rel, 'fold hit',
  "    final hit = cacheable ? _folds.remove(key) : null;\n    if (hit != null) return _folds[key] = hit;",
  "    final hit = cacheable ? _folds.remove(key) : null;\n    if (hit != null) {\n      V15Probe.foldHit();\n      final value = _folds[key] = hit;\n      V15Probe.sizes(fold: _folds.length);\n      return value;\n    }\n    V15Probe.foldMiss();\n    V15Probe.foldLayout();");
replaceOnce(rel, 'fold evict',
  "        if (_folds.length >= 128) _folds.remove(_folds.keys.first);\n        _folds[key] = value;\n      }\n      return value;",
  "        if (_folds.length >= 128) {\n          V15Probe.foldEvict();\n          _folds.remove(_folds.keys.first);\n        }\n        _folds[key] = value;\n      }\n      V15Probe.sizes(fold: _folds.length);\n      return value;");

// --- bunny_motion.dart ---
rel = 'lib/bunny/bunny_motion.dart';
remember(rel);
replaceOnce(rel, 'motion import',
  "import 'bunny_motion_visibility.dart';",
  "import 'bunny_motion_visibility.dart';\nimport 'v15_fling_probe.dart';");
replaceOnce(rel, 'arrival lifecycle',
  "  late bool _animate = widget.fresh;",
  "  late bool _animate = widget.fresh;\n\n  @override\n  void initState() {\n    super.initState();\n    V15Probe.arrivalInit();\n  }\n\n  @override\n  void dispose() {\n    V15Probe.arrivalDispose();\n    super.dispose();\n  }");

// Probe implementation file copied into temp copy only.
writeFileSync(join(appDir, 'lib/bunny/v15_fling_probe.dart'), readFileSync(probeSrc, 'utf8'));

if (outDiff) {
  const tmp = mkdtempSync(join(tmpdir(), 'v15-probe-'));
  const a = join(tmp, 'a');
  const b = join(tmp, 'b');
  for (const f of touched) {
    mkdirSync(dirname(join(a, f)), { recursive: true });
    mkdirSync(dirname(join(b, f)), { recursive: true });
    writeFileSync(join(a, f), originals.get(f));
    writeFileSync(join(b, f), readFileSync(join(appDir, f), 'utf8'));
  }
  let diff = '';
  try {
    diff = execFileSync('diff', ['-ruN', a, b], { encoding: 'utf8' });
  } catch (e) {
    diff = (e.stdout || '').toString();
  }
  diff = diff.split(a).join('a').split(b).join('b').split(tmp).join('<TEMP>');
  mkdirSync(dirname(resolve(outDiff)), { recursive: true });
  writeFileSync(outDiff, diff);
  rmSync(tmp, { recursive: true, force: true });
}
console.log('V15FLING instrumented temp copy: patched=' + touched.join(',') + ' diff=' + (outDiff || 'none'));
