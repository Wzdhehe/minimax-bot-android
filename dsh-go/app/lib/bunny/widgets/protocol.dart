// SPDX-License-Identifier: AGPL-3.0-only
// Contract: MiniMax-AI/minimax-code packages/shared/src/mavis-widget-types.ts.
// The bunny JSON payload is a mobile profile, not a desktop JS interpreter.
import 'dart:convert';

enum MavisKind { chart, map, dashboard, diagram, interactive, form, mockup }

enum MavisStream { complete, staticMode, htmlFirst }

enum MavisTheme { app, light, dark, isolated }

enum MavisCapability { resize, sendPrompt, openLink, download, submitForm }

enum MavisPolicy { localOnly, inlineOnly, trustedCdn }

class MavisData {
  const MavisData(this.name, this.type, this.content);
  final String name, type, content;
}

class MavisEnvelope {
  MavisEnvelope(this.attributes, this.data, this.fallback)
    : kind = MavisKind.values.byName(attributes['kind']!),
      theme = MavisTheme.values.byName(attributes['theme'] ?? 'app'),
      streaming = const {
        'complete': MavisStream.complete,
        'static': MavisStream.staticMode,
        'html-first': MavisStream.htmlFirst,
      }[attributes['streaming'] ?? 'complete']!,
      policy = const {
        'local-only': MavisPolicy.localOnly,
        'inline-only': MavisPolicy.inlineOnly,
        'trusted-cdn': MavisPolicy.trustedCdn,
      }[attributes['policy'] ?? 'local-only']!,
      capabilities = (attributes['capabilities'] ?? '')
          .split(RegExp('[, ]+'))
          .where((v) => v.isNotEmpty)
          .map(MavisCapability.values.byName)
          .toSet() {
    if (version != '1' ||
        title.trim().isEmpty ||
        RegExp(r'[\x00-\x1f\u202a-\u202e\u2066-\u2069]').hasMatch(title) ||
        (id != null && !RegExp(r'^[a-zA-Z0-9_-]{1,100}$').hasMatch(id!)) ||
        title.length > 90 ||
        data.length != 1 ||
        data.single.name != 'bunny' ||
        data.single.type != 'application/json' ||
        minHeight > maxHeight)
      throw const FormatException();
    for (final key in ['height', 'minHeight', 'maxHeight']) {
      if (attributes.containsKey(key) && int.tryParse(attributes[key]!) == null) throw const FormatException();
    }
  }
  final Map<String, String> attributes;
  final List<MavisData> data;
  final String fallback;
  final MavisKind kind;
  final MavisStream streaming;
  final MavisTheme theme;
  final MavisPolicy policy;
  final Set<MavisCapability> capabilities;
  String get version => attributes['version'] ?? '';
  String get title => attributes['title'] ?? '';
  String? get id => attributes['id'];
  String? get tokenSet => attributes['tokenSet'];
  // Opaque desktop sections are never passed to the renderer.
  // No HTML, CSS, script or metadata interpreter in this capability profile.
  double bound(String key, double value) =>
      (double.tryParse(attributes[key] ?? '') ?? value).clamp(160, 500).toDouble();
  double get minHeight => bound('minHeight', 160);
  double get maxHeight => bound('maxHeight', 500);
  double get height => bound('height', 218).clamp(minHeight, maxHeight).toDouble();
}

class MavisPart {
  const MavisPart(this.text, {this.envelope, this.pending = false, this.plain = false});
  final String text;
  final bool pending, plain;
  final MavisEnvelope? envelope;
}

const _open = '<mavis-widget', _close = '</mavis-widget>';
const _failed = '交互内容不可用 · Visualization unavailable';
final _attribute = RegExp(r'''\s+([A-Za-z][\w-]*)\s*=\s*(?:"([^"<>]*)"|'([^'<>]*)')''');
Map<String, String> _attrs(String src) {
  final result = <String, String>{};
  int i = 0;
  while (i < src.length) {
    final m = _attribute.matchAsPrefix(src, i);
    if (m == null) {
      if (src.substring(i).trim().isEmpty) break;
      throw const FormatException();
    }
    final k = m[1]!;
    if (result.containsKey(k) || result.length >= 16) throw const FormatException();
    result[k] = m[2] ?? m[3]!;
    i = m.end;
  }
  return result;
}

// Consume exactly one JSON value, respecting quoted '<', escaped quotes and
// closing tags in labels. Unknown markup fails closed for the remaining block.
int _jsonEnd(String s, int start) {
  var quoted = false, escape = false, depth = 0;
  for (int i = start; i < s.length && i - start <= 32768; i++) {
    final c = s[i];
    if (quoted) {
      if (escape) {
        escape = false;
      } else if (c == '\\') {
        escape = true;
      } else if (c == '"') {
        quoted = false;
      }
    } else if (c == '"') {
      quoted = true;
    } else if (c == '{' || c == '[') {
      if (++depth > 12) throw const FormatException();
    } else if (c == '}' || c == ']') {
      if (--depth == 0) return i + 1;
    } else if (c == '<') {
      throw const FormatException();
    }
  }
  return -1;
}

// Resume only immediately after a complete, top-level widget. At that
// boundary inline and fence state are neutral. Preserve duplicate IDs and
// the eight-card budget across appends, including malformed cards.
class MavisStreamCursor {
  String _prefix = '';
  List<MavisPart> _parts = const [];
  Set<String> _seen = const {};
  int _count = 0;

  List<MavisPart> append(String source) {
    if (!source.startsWith(_prefix) || source.length > 131072) {
      _prefix = '';
      _parts = const [];
      _seen = const {};
      _count = 0;
    }
    return _splitMavis(source, true, this);
  }
}

List<MavisPart> splitMavis(String s, {bool streaming = false}) => _splitMavis(s, streaming, null);

List<MavisPart> _splitMavis(String s, bool streaming, MavisStreamCursor? stream) {
  if (!s.contains('<')) return [MavisPart(s)];
  if (s.length > 131072) return [const MavisPart(_failed, plain: true)];
  final parts = <MavisPart>[...?stream?._parts], seen = <String>{...?stream?._seen};
  int i = stream?._prefix.length ?? 0;
  int from = i, count = stream?._count ?? 0;
  String fence = '';
  var inline = 0;
  void emit(int end) {
    if (end > from) parts.add(MavisPart(s.substring(from, end)));
  }

  void broken() {
    parts.add(MavisPart(_failed, pending: streaming, plain: true));
  }

  while (i < s.length) {
    final lineEnd = s.indexOf('\n', i);
    final next = lineEnd < 0 ? s.length : lineEnd + 1;
    final line = s.substring(i, next).trimRight();
    final trimmed = line.trimLeft();
    final indent = line.length - trimmed.length;
    final fm = RegExp(r'^(?:`{3,}|~{3,})').firstMatch(trimmed);
    if (fence.isNotEmpty) {
      if (fm != null && fm[0]!.startsWith(fence) && fm.end == trimmed.length) fence = '';
      i = next;
      continue;
    }
    if (indent < 4 && inline == 0 && fm != null) {
      fence = fm[0]!;
      i = next;
      continue;
    }
    if (indent > 3 || line.startsWith('\t') || inline != 0 || !trimmed.startsWith(_open)) {
      if (streaming && inline == 0 && next == s.length && trimmed.isNotEmpty && _open.startsWith(trimmed)) {
        emit(i);
        broken();
        return parts;
      }
      for (final m in RegExp(r'`+').allMatches(line)) {
        if (inline == 0)
          inline = m[0]!.length;
        else if (inline == m[0]!.length)
          inline = 0;
      }
      if (trimmed.isEmpty) inline = 0;
      i = next;
      continue;
    }
    emit(i);
    if (++count > 8) {
      parts.add(const MavisPart(_failed, plain: true));
      return parts;
    }
    final start = i + indent;
    int pos = start;
    void space() {
      while (pos < s.length && s.codeUnitAt(pos) <= 32) {
        pos++;
      }
    }

    Map<String, String> tag(String name) {
      if (!s.startsWith(name, pos)) throw const FormatException();
      final end = s.indexOf('>', pos);
      if (end < 0 || end - pos > 1024) throw const FormatException();
      final a = _attrs(s.substring(pos + name.length, end));
      pos = end + 1;
      space();
      return a;
    }

    try {
      final a = tag(_open);
      final data = <MavisData>[];
      String fallback = '';
      while (!s.startsWith(_close, pos)) {
        if (s.startsWith('<mavis-data', pos) && data.isEmpty) {
          final d = tag('<mavis-data');
          if (pos >= s.length || s[pos] != '{') throw const FormatException();
          final end = _jsonEnd(s, pos);
          if (end < 0) throw const FormatException();
          data.add(MavisData(d['name'] ?? '', d['type'] ?? '', s.substring(pos, end)));
          pos = end;
          space();
          const close = '</mavis-data>';
          if (!s.startsWith(close, pos)) throw const FormatException();
          pos += close.length;
          space();
        } else if (s.startsWith('<mavis-fallback>', pos) && fallback.isEmpty) {
          pos += '<mavis-fallback>'.length;
          final end = s.indexOf('</mavis-fallback>', pos);
          if (end < 0 || end - pos > 1024) throw const FormatException();
          fallback = s.substring(pos, end).trim();
          if (fallback.contains('<') || fallback.isEmpty) throw const FormatException();
          pos = end + '</mavis-fallback>'.length;
          space();
        } else {
          // Opaque desktop HTML/script: never resume scanning inside an unknown
          // language. Only extract bounded inert fallback text, never nested cards.
          final at = s.lastIndexOf('<mavis-fallback>');
          final end = at < pos ? -1 : s.indexOf('</mavis-fallback>', at);
          if (end > at + 16 && end - at <= 1040 && s.indexOf(_close, end) > 0) {
            parts.add(MavisPart(s.substring(at + 16, end), plain: true));
          } else {
            broken();
          }
          return parts;
        }
      }
      pos += _close.length;
      final raw = s.substring(start, pos);
      final identity = a['id'] ?? raw;
      if (seen.add(identity)) {
        final label = fallback.isEmpty ? _failed : fallback;
        try {
          final envelope = MavisEnvelope(a, data, label);
          if (fallback.isEmpty || envelope.kind == MavisKind.map || envelope.policy == MavisPolicy.trustedCdn)
            throw const FormatException();
          jsonDecode(data.single.content) as Map<String, dynamic>;
          parts.add(MavisPart(label, envelope: envelope));
        } catch (_) {
          parts.add(MavisPart(label, plain: true));
        }
      }
      from = i = pos;
      if (stream != null) {
        stream._prefix = s.substring(0, pos);
        stream._seen = Set.of(seen);
        stream._parts = List.of(parts);
        stream._count = count;
      }
    } catch (_) {
      broken();
      return parts;
    }
  }
  emit(s.length);
  return parts;
}
