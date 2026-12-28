// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_home.dart';

// Only structural changes and permission transitions invalidate the index.
// Browser, draft and thinking rows belong to the separately built live tail.
class _ChatHistoryIndex {
  _ChatHistoryIndex(List<BunnyData> messages) : marks = bunnyTimelineMarks(messages) {
    for (final row in messages) {
      final ask = row['ask'];
      if (ask is Map && ask['permission'] is Map && ask['status'] == 'pending') {
        approvals.add(row);
      } else if (row['permissionDecision'] != true) {
        positions['${row['id']}'] = regular.length;
        regular.add(row);
      }
    }
  }
  final Map<String, BunnyTimeMark> marks;
  final regular = <BunnyData>[];
  final approvals = <BunnyData>[];
  final positions = <String, int>{};
}

// Track render anchors only for mounted rows. No GlobalKey for every message
// ever scrolled through, and no need to walk the transcript to find a box.
class _ChatAnchor extends StatefulWidget {
  const _ChatAnchor(this.registry, this.id, this.child);
  final Map<String, BuildContext> registry;
  final String id;
  final Widget child;
  @override
  State<_ChatAnchor> createState() => _ChatAnchorState();
}

class _ChatAnchorState extends State<_ChatAnchor> {
  @override
  void initState() {
    super.initState();
    widget.registry[widget.id] = context;
  }

  @override
  void dispose() {
    if (identical(widget.registry[widget.id], context)) widget.registry.remove(widget.id);
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}

// Keep MemoryImage's byte identity stable for the lifetime of this tile.
// Only the small metadata thumbnail is used, never the original attachment.
class _HistoryThumbnail extends StatefulWidget {
  final _ChatRowCache cache;
  const _HistoryThumbnail({required this.cache, required this.id, required this.raw, required this.local, required this.color});
  final String id;
  final Object? raw;
  final bool local;
  final Color color;

  @override
  State<_HistoryThumbnail> createState() => _HistoryThumbnailState();
}

class _HistoryThumbnailState extends State<_HistoryThumbnail> {
  Uint8List? _decode() => widget.cache.thumbnail(widget.raw);

  late Uint8List? _thumb = _decode();

  @override
  void didUpdateWidget(_HistoryThumbnail oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (widget.raw != oldWidget.raw) _thumb = _decode();
  }

  @override
  Widget build(BuildContext context) {
    final bytes = _thumb;
    if (bytes == null) {
      return Padding(
        padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 4),
        child: Icon(
          widget.local ? Icons.insert_drive_file_outlined : Icons.attach_file_rounded,
          size: 16,
          color: widget.color,
        ),
      );
    }
    return ClipRRect(
      key: Key('bunny.user.thumb.${widget.id}'),
      borderRadius: BorderRadius.circular(8),
      child: Image.memory(
        bytes,
        width: 48,
        height: 48,
        fit: BoxFit.cover,
        gaplessPlayback: true,
        errorBuilder: (_, _, _) =>
            SizedBox(width: 48, height: 48, child: Icon(Icons.image_outlined, size: 19, color: widget.color)),
      ),
    );
  }
}

// Route-local LRU. Retain neither paragraphs nor full-resolution files.
// MemoryImage keys compare byte identity, including after tile eviction.
class _ChatRowCache {
  final _thumbs = <String, Uint8List>{};
  int _bytes = 0;
  final _folds = <(String, TextStyle, double, int, TextDirection, TextScaler, Locale), bool>{};

  void clear() {
    _thumbs.clear();
    _bytes = 0;
    _folds.clear();
  }

  Uint8List? thumbnail(Object? raw) {
    if (raw is! String || raw.isEmpty) return null;
    final hit = _thumbs.remove(raw);
    if (hit != null) return _thumbs[raw] = hit;
    try {
      final bytes = base64Decode(raw);
      final cost = bytes.length + raw.length * 2;
      const limit = 512 * 1024;
      if (cost > limit) return bytes;
      while (_thumbs.length >= 32 || _bytes + cost > limit) {
        final key = _thumbs.keys.first;
        _bytes -= _thumbs.remove(key)!.length + key.length * 2;
      }
      _bytes += cost;
      return _thumbs[raw] = bytes;
    } on FormatException {
      return null;
    }
  }

  bool overflows(BuildContext context, String text, TextStyle style, double width, int lines) {
    final direction = Directionality.of(context);
    final scaler = MediaQuery.textScalerOf(context);
    final locale = Localizations.localeOf(context);
    final key = (text, style, width, lines, direction, scaler, locale);
    final cacheable = text.length <= 4096;
    final hit = cacheable ? _folds.remove(key) : null;
    if (hit != null) return _folds[key] = hit;
    final painter = TextPainter(text: TextSpan(text: text, style: style),
        textDirection: direction, textScaler: scaler, locale: locale, maxLines: lines);
    try {
      painter.layout(maxWidth: width);
      final value = painter.didExceedMaxLines;
      if (cacheable) {
        if (_folds.length >= 128) _folds.remove(_folds.keys.first);
        _folds[key] = value;
      }
      return value;
    } finally {
      painter.dispose();
    }
  }
}
