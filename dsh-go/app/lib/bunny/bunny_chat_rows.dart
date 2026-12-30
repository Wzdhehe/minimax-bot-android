// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_home.dart';

// Compare decoded JSON, including nested approvals, steering and attachments.
// Key order is not semantic. No hash-only equality and no second transcript.
bool _sameValue(Object? a, Object? b) {
  if (identical(a, b)) return true;
  if (a is Map && b is Map) {
    if (a.length != b.length) return false;
    for (final k in a.keys) {
      if (!b.containsKey(k) || !_sameValue(a[k], b[k])) return false;
    }
    return true;
  }
  if (a is List && b is List) {
    if (a.length != b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (!_sameValue(a[i], b[i])) return false;
    }
    return true;
  }
  return a == b;
}

class _ChatHistoryIndex {
  _ChatHistoryIndex(List<BunnyData> messages) {
    append(messages);
  }

  int? _previousMs;
  final marks = <String, BunnyTimeMark>{};
  final committed = <String>{};
  final regular = <BunnyData>[];
  final approvals = <BunnyData>[];
  final positions = <String, int>{};

  // Only a validated, contiguous overlap is eligible. Run before mutating
  // either list, so an awaited cleanup cannot leave a half-applied update.
  int? tailOverlap(List<BunnyData> current, List<BunnyData> page) {
    if (current.isEmpty || committed.length != current.length || page.isEmpty) return null;
    var count = 0;
    final seen = <String>{};
    for (final row in page) {
      final id = row['id'];
      if (id is! String || !seen.add(id) || row['_pending'] == true || row['_error'] != null || id.startsWith('local-'))
        return null;
      if (committed.contains(id)) {
        if (count != seen.length - 1) return null;
        count++;
      }
    }
    if (count == 0) return null;
    for (var i = 0; i < count; i++) {
      if (!_sameValue(current[current.length - count + i], page[i])) return null;
    }
    return count;
  }

  void append(Iterable<BunnyData> rows) {
    for (final row in rows) {
      final id = '${row['id']}';
      final time = bunnyMessageCreatedAtMs(row);
      if (time != null) {
        if (bunnyStartsTimeGroup(_previousMs, time)) {
          marks[id] = BunnyTimeMark(id: id, createdAtMs: time, previousMs: _previousMs);
        }
        _previousMs = time;
      }
      if (row['_pending'] != true && row['_error'] == null && !id.startsWith('local-')) committed.add(id);
      final ask = row['ask'];
      if (ask is Map && ask['permission'] is Map && ask['status'] == 'pending') {
        approvals.add(row);
      } else if (row['permissionDecision'] != true) {
        positions[id] = regular.length;
        regular.add(row);
      }
    }
  }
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
  void didUpdateWidget(_ChatAnchor oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (identical(oldWidget.registry[oldWidget.id], context)) oldWidget.registry.remove(oldWidget.id);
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
  final _previews = <String, String>{};

  String preview(String text) {
    final cacheable = text.length <= 16384;
    final hit = cacheable ? _previews.remove(text) : null;
    if (hit != null) return _previews[text] = hit;
    final lines = text.characters.take(720).toString().split('\n');
    final result = "${lines.take(12).join('\n')}…";
    if (cacheable) {
      if (_previews.length >= 24) _previews.remove(_previews.keys.first);
      _previews[text] = result;
    }
    return result;
  }

  final _thumbs = <String, Uint8List>{};
  int _bytes = 0;
  final _folds = <(String, TextStyle, double, int, TextDirection, TextScaler, Locale), bool>{};

  void clear() {
    _previews.clear();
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

// V11 strips quote.messageId. Bind the acknowledged send only when the
// single-writer main timeline has one new user row after the known tail.
// Never use message contents, timestamps, or a turn ID as a message ID.
class _QuoteLinks {
  String _key = '';
  int _revision = 0;
  final _links = <String, String>{};
  ({String tail, String source})? pending;
  SharedPreferences? _prefs;

  Future<bool> load(String session) async {
    final revision = ++_revision;
    final key = _key = 'bunny.chat.quoteIds.v1.$session';
    try {
      final prefs = await SharedPreferences.getInstance();
      if (revision != _revision) return false;
      final saved = prefs.getString(key);
      if (saved != null) {
        final values = Map<String, String>.from(jsonDecode(saved) as Map);
        _links.addAll({...values, ..._links});
      }
      _prefs = prefs;
      return _links.isNotEmpty;
    } catch (_) {
      // A missing local index must not prevent history loading.
      return false;
    }
  }

  String? source(Map quote, String id) {
    final source = quote['messageId'] ?? quote['id'] ?? _links[id];
    return source is String && source.isNotEmpty ? source : null;
  }

  void reconcile(List<BunnyData> page, bool active) {
    final send = pending;
    if (send == null) return;
    final tail = page.lastIndexWhere((row) => row['id'] == send.tail);
    final added = page
        .skip(tail + 1)
        .where((row) => row['role'] == 'user' && row['permissionDecision'] != true)
        .toList();
    if (!active || added.isNotEmpty) pending = null;
    if (tail < 0 || added.length != 1 || added.single['quote'] is! Map || added.single['quoteDeleted'] == true) {
      return;
    }
    final target = added.single['id'];
    if (target is! String || target.isEmpty) return;
    if (added.single['quote']['messageId'] != null) return;
    _links[target] = send.source;
    while (_links.length > 2048) {
      _links.remove(_links.keys.first);
    }
    unawaited(_prefs?.setString(_key, jsonEncode(_links)).catchError((_) => false));
  }

  void clear({required bool sessionChanged}) {
    _revision++;
    pending = null;
    _links.clear();
    if (sessionChanged) _prefs=null;
    if (!sessionChanged && _key.isNotEmpty) {
      unawaited(_prefs?.remove(_key).catchError((_) => false));
    }
  }
}

class _ChatDecoration extends StatelessWidget {
  const _ChatDecoration(this.id, this.unread, this.highlight, this.child);
  final String id;
  final BunnyUnread unread;
  final ValueNotifier<String?> highlight;
  final Widget child;

  @override
  Widget build(BuildContext context) => ValueListenableBuilder<String?>(
    valueListenable: unread.boundary,
    child: ValueListenableBuilder<String?>(
      valueListenable: highlight,
      child: child,
      builder: (context, value, child) => ColoredBox(
        key: value == id ? ValueKey('bunny.highlight.$id') : null,
        color: value == id ? Theme.of(context).colorScheme.primary.withValues(alpha: .14) : Colors.transparent,
        child: child!,
      ),
    ),
    builder: (_, first, child) => first == id
        ? Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [const BunnyUnreadLine(), child!])
        : child!,
  );
}

// Keep route transitions out of the chat's inherited dependencies.
class _ChatVisibility extends StatelessWidget {
  const _ChatVisibility(this.changed, this.child);
  final void Function(bool, bool) changed;
  final Widget child;

  @override
  Widget build(BuildContext context) {
    changed(!TickerMode.valuesOf(context).enabled, ModalRoute.isCurrentOf(context) ?? true);
    return child;
  }
}

// The history and cursor have already been checked. Only progress is
// bookkeeping. A changed approval, read flag, activity or setting must render.
bool _sameSnapshot(BunnyData previous, BunnyData next) {
  if (previous.length != next.length) return false;
  for (final key in previous.keys) {
    if (!next.containsKey(key)) return false;
    if (key == 'messages') continue;
    final a = previous[key], b = next[key];
    if (key == 'active' && a is Map && b is Map) {
      if (!_sameValue(Map.of(a)..remove('progress'), Map.of(b)..remove('progress'))) return false;
    } else if (!_sameValue(a, b)) {
      return false;
    }
  }
  return true;
}
