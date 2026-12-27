// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_markdown.dart';

String _prepare(String text) => boldTableHeaders(blankLineBeforeTables(normalizeMath(text)));

class _PreparedReply {
  _PreparedReply(this.source, this.paragraphs);
  final String source;
  final List<MdDocument>? paragraphs;
}

// Never cache contexts, callbacks, linked files or rendered spans. The keys
// are exact sources, so edited rows cannot retrieve the previous rendering.
class BunnyMarkdownCache {
  static const maxEntries = 24;
  static const maxUnits = 65536;
  final _entries = <String, _PreparedReply>{};
  int _units = 0;
  int _hits = 0;

  @visibleForTesting
  int get hits => _hits;
  @visibleForTesting
  int get length => _entries.length;
  @visibleForTesting
  int get units => _units;

  void clear() {
    _entries.clear();
    _units = 0;
  }

  void warm(String text) {
    if (text.length >= 512 && text.length <= 4096 && !_entries.containsKey(text)) _get(text);
  }

  _PreparedReply _get(String text) {
    final cached = _entries.remove(text);
    if (cached != null) {
      _hits++;
      return _entries[text] = cached;
    }
    final source = _prepare(bunnyNormalizeDeliverAssets(text));
    if (text.length < 128 || text.length > 16384 || source.length > 16384) {
      return _PreparedReply(source, null);
    }
    final entry = _PreparedReply(source, _parseProse(source));
    final cost = text.length + source.length;
    while (_entries.length >= maxEntries || _units + cost > maxUnits) {
      final key = _entries.keys.first;
      _units -= key.length + _entries.remove(key)!.source.length;
    }
    _units += cost;
    return _entries[text] = entry;
  }
}

// Use the package's own AST and renderer only for independent paragraphs.
// Keep definitions, links, math, HTML, fences, tables, bidi controls and
// multi-line blocks on the complete document path.
final _complex = RegExp(r'[^a-zA-Z0-9 \n*.,!?，。！？、：\u4e00-\u9fff]');
List<MdDocument>? _parseProse(String source) {
  if (source.length < 512 || _complex.hasMatch(source)) return null;
  final parts = source.trim().split('\n\n');
  if (parts.length > 32) return null;
  final docs = <MdDocument>[];
  for (final part in parts) {
    if (part.isEmpty || part.contains('\n') || part.startsWith(' ')) return null;
    final doc = Plusparse.parse(part);
    if (doc.children.length != 1 || doc.children.first is! MdParagraph) return null;
    docs.add(doc);
  }
  return docs;
}

class _Prose extends StatelessWidget {
  const _Prose(this.docs, this.style);
  final List<MdDocument> docs;
  final TextStyle style;
  @override
  Widget build(BuildContext context) {
    final config = GptMarkdownConfig(style: style, followLinkColor: false);
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      spacing: blockGap(context, config),
      children: [
        for (final doc in docs)
          config.getRich(
            TextSpan(style: style, children: PlusparseRenderer.renderDocument(context, doc, config)),
            isRoot: true,
          ),
      ],
    );
  }
}
