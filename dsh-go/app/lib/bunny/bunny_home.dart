// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'bunny_permission_panel.dart';
import 'bunny_activity.dart';
import 'widgets/message.dart';
import 'plugin_compat/mobile_pages.dart';
import 'plugin_compat/mobile_bridge.dart';
import 'plugin_compat/composer_picker.dart';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'bunny_poll_policy.dart';
import 'bunny_v17_reads.dart';
import 'bunny_chat_recovery.dart';
import 'bunny_mmx.dart';
import 'plugin_compat/mmx_dispatch.dart' show automaticGeneration;
import 'bunny_phone.dart';
import 'bunny_skydive.dart';
import 'bunny_duplex.dart';
import 'bunny_skydive_model.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:mbot_settings/mbot_settings.dart';

import '../bot/bot_providers.dart';
import '../launch/launch_state.dart';
import '../notify/notify_channel.dart';
import '../l10n/l10n.dart';
import '../state/settings_state.dart';
import '../ui/chat/voice/voice_bridge.dart';
import '../ui/theme/app_theme.dart' show dshSystemOverlay;
import '../ui_config/ui_config_state.dart';
import 'bunny_art.dart';
import 'bunny_diagnostics.dart';
import 'bunny_performance.dart';
import 'bunny_ask_card.dart';
import 'bunny_attachments.dart';
import 'bunny_local_files.dart';
import 'bunny_files.dart';
import 'bunny_execution.dart';
import 'bunny_markdown.dart';
import 'bunny_model_sheet.dart';
import 'bunny_schedules.dart';
import 'bunny_notifications.dart';
import 'bunny_notes.dart';
import 'bunny_spaces.dart';
import 'bunny_history.dart';
import 'bunny_settings.dart';
import 'bunny_task_controls.dart';
import 'bunny_task_detail.dart';
import 'bunny_task_sidebar.dart';
import 'bunny_tasks.dart';
import 'bunny_workbench.dart' show BunnyQuoteTask;
import 'bunny_browser.dart';
import 'bunny_search_settings.dart';
import 'ubuntu/ubuntu.dart';
import 'bunny_theme.dart';
import 'bunny_motion.dart';
import 'bunny_timeline.dart';
import 'bunny_chat_interactions.dart';
import 'package:shared_preferences/shared_preferences.dart';

part 'bunny_preferences.dart';
part 'bunny_foreground.dart';
part 'bunny_inbox_view.dart';
part 'bunny_chat_rows.dart';
part 'bunny_main_steering.dart';

typedef BunnyData = Map<String, dynamic>;

// Stable preview action codes surfaced by the server. Everything else stays a
// generic transport failure; these never carry paths, URLs or request data.
const _sendErrorCodes = <String>{
  'task_ref_invalid',
  'task_ref_unavailable',
  'unsupported_file',
  'request_too_large',
  'file_too_large',
  'invalid_file',
  'local_file_unavailable',
  'local_file_revoked',
  'not_seekable',
  'size_unknown',
  'permission_expired',
  'ask_state_changed',
  'context_window_too_small',
};
const _historyBridgeMaxPages = 20;
const _historyBridgeMaxRows = 600;
const _jumpToBottomThreshold = 280.0;

class BunnyClient {
  static const _native = MethodChannel('minimax/bot-runtime');
  final _http = HttpClient()..findProxy = (_) => 'DIRECT';
  final _reads = BunnyReadTransport();
  bool _rediscover = false;
  int get readEpoch => _reads.epoch;
  Uri? _base;
  String? _auth;

  Future<void>? _connecting;
  Timer? _retry;
  Completer<void>? _delay;
  bool _closed = false;

  Future<void> connect() => _connecting ??=
      _trace('connect', _connect).whenComplete(() { _connecting = null; });

  void _checkOpen() {
    if (_closed) throw StateError('Bunny client closed');
  }

  Future<void> _retryDescriptor() async {
    _checkOpen();
    final signal = _delay = Completer<void>();
    _retry = Timer(const Duration(milliseconds: 250), signal.complete);
    await signal.future;
    _delay = null;
    _retry = null;
    _checkOpen();
  }

  Future<T> _trace<T>(String action, Future<T> Function() work) async {
    final clock = Stopwatch()..start();
    var threw = false;
    try {
      final result = await work();
      Object? code = 'ok';
      if (result is Map && action == 'state') {
        bunnyLog.observeState(result);
        code = result['terminal'] ?? 'ok';
      }
      if (result is Map && action == 'task') {
        if (result['task'] is Map) code = result['task']['state'];
        bunnyLog.observeTools(result['events']);
      }
      if (code != 'ok' || !const {'progress','task/inbox','state'}.contains(action)) {
        bunnyLog.record(action, code, ms: clock.elapsedMilliseconds);
      }
      return result;
    } catch (e) {
      threw = true;
      bunnyLog.record(action, switch (e) {
        TimeoutException() => 'timeout',
        SocketException() => 'offline',
        PlatformException() => 'platform',
        FormatException() => 'invalid_response',
        BunnyAttachmentException() => e.code,
        BunnyScheduleError() => e.code,
        BunnyTaskException() => e.code,
        BunnyConflictException() => 'version_conflict',
        _ => 'failed',
      }, ms:clock.elapsedMilliseconds);
      rethrow;
    } finally {
      bunnyLog.request(action, clock.elapsedMilliseconds, failed: threw);
    }
  }

  Future<Object?> _diagnostics() async {
    if (_base == null || _auth == null) return null;
    return call('diagnostics');
  }

  Future<void> _connect() async {
    _checkOpen();
    _reads.reset();
    _base = null;
    _auth = null;
    await _native.invokeMethod<void>('start').timeout(const Duration(seconds: 10));
    _checkOpen();
    // The previous run may still be draining after a provider edit.
    // Wait only on a read. Never replay a message, a probe or a write.
    var service = await _native.invokeMapMethod<String, dynamic>('descriptor').timeout(const Duration(seconds: 10));
    for (var i = 0; service == null && i < 100; i++) {
      _checkOpen();
      final status = await _native.invokeMapMethod<String, dynamic>('status').timeout(const Duration(seconds: 10));
      if (!const {'stopping', 'starting', 'ready'}.contains(status?['phase'])) break;
      await _retryDescriptor();
      service = await _native.invokeMapMethod<String, dynamic>('descriptor').timeout(const Duration(seconds: 10));
    }
    _checkOpen();
    final url = service?['baseUrl'];
    final token = service?['token'];
    if (url is! String ||
        !RegExp(r'^http://127\.0\.0\.1:[0-9]{1,5}$').hasMatch(url) ||
        token is! String ||
        !RegExp(r'^[a-f0-9]{32,64}$').hasMatch(token)) {
      throw const FormatException();
    }
    _base = Uri.parse(url);
    _auth = 'Bearer $token';
    _rediscover = false;
  }

  Future<BunnyData> call(String action, [BunnyData? body]) {
    final read = body == null
        ? const {'state', 'progress', 'task/inbox'}.contains(action)
        : const {'history', 'task'}.contains(action);
    if (!read) return _trace(action, () => _request(action, body));
    final args = body == null ? null : Map<String, dynamic>.of(body);
    return _trace(action, () async {
      _checkOpen();
      final budget = Stopwatch()..start();
      const deadline = Duration(seconds: 11);
      // A failed connection is rediscovered on the next read only. Never
      // replay the previous request, especially a write with unknown outcome.
      if (_rediscover || _connecting != null) {
        await connect().timeout(deadline);
        _checkOpen();
      }
      final epoch = readEpoch;
      try {
        return await _reads.run(action, args, deadline - budget.elapsed,
            (http) => _request(action, args, reader: http, epoch: epoch));
      } on IOException {
        if (epoch == readEpoch) _rediscover = true;
        rethrow;
      }
    });
  }

  Future<BunnyData> _request(String action, BunnyData? body, {HttpClient? reader, int? epoch}) async {
    if (action == 'send' && body != null) {
      try {
        final zone = await const MethodChannel('dsh/app').invokeMethod<String>('getTimeZoneId');
        if (zone != null && zone.isNotEmpty) body = {...body, 'timezone': zone};
      } on PlatformException {
        // Sending ordinary messages does not depend on schedule support.
      } on MissingPluginException {
        // Some hosts have no Android clock bridge.
      }
    }
    // Pair the descriptor and credential before openUrl yields to a reconnect.
    final auth = _auth!;
    final request = await (reader ?? _http)
        .openUrl(body == null ? 'GET' : 'POST', _base!.resolve('/bunny/$action'))
        .timeout(const Duration(seconds: 10));
    if (reader != null && epoch != readEpoch) {
      request.abort();
      throw const HttpException('Stale read');
    }
    request.followRedirects = false;
    request.headers.set('Authorization', auth);
    if (body != null) {
      request.headers.contentType = ContentType.json;
      request.add(utf8.encode(jsonEncode(body)));
    }
    final response = await request.close().timeout(const Duration(seconds: 60));
    final data = await utf8.decoder.bind(response).join().timeout(const Duration(seconds: 10));
    if (response.statusCode != 200) {
      if (reader != null && epoch == readEpoch && (response.statusCode == 401 || response.statusCode == 403)) {
        _rediscover = true;
      }
      Object? code;
      if (response.statusCode != 409) bunnyLog.record(action, 'failed', http: response.statusCode);
      if (response.statusCode == 409) {
        try {
          final error = jsonDecode(data);
          if (error is Map) code = error['error'];
        } catch (_) {}
        bunnyLog.record(action, code, http: response.statusCode);
        if (action == 'schedules' && code is String &&
            const {'version_conflict','invalid_schedule','schedule_uncertain'}.contains(code)) {
          throw BunnyScheduleError(code);
        }
        if (body?['selections'] != null && code is String &&
            (code.startsWith('selection_') || code.startsWith('composer_'))) {
          throw const BunnyAttachmentException('selection_changed');
        }
        if (code == 'version_conflict') throw const BunnyConflictException();
        if (code is String && _sendErrorCodes.contains(code)) {
          throw BunnyAttachmentException(code);
        }
        if (code is String && code.startsWith('bunny_task_')) {
          throw BunnyTaskException(code);
        }
      }
      throw const FormatException();
    }
    return jsonDecode(data) as BunnyData;
  }

  /// Streams a local-only attachment into the guest attachment asset store in
  /// bounded chunks. The file bytes stay on the device; only the asset id is sent.
  Future<String> uploadAttachment(BunnyAttachment attachment) async {
    final declared = attachment.size;
    if (declared <= 0) throw const BunnyAttachmentException('invalid_file');
    if (declared > bunnyLocalUploadMaxBytes) {
      throw const BunnyAttachmentException('file_too_large');
    }
    final bytes = attachment.bytes;
    String? path;
    if (bytes != null) {
      if (bytes.length > bunnyLocalUploadMaxBytes) {
        throw const BunnyAttachmentException('file_too_large');
      }
      if (bytes.length != declared) {
        throw const BunnyAttachmentException('invalid_file');
      }
    } else {
      path = attachment.path;
      if (path == null || path.isEmpty) {
        throw const BunnyAttachmentException('file_invalid');
      }
      final actual = await File(path).length();
      if (actual <= 0) throw const BunnyAttachmentException('invalid_file');
      if (actual > bunnyLocalUploadMaxBytes) {
        throw const BunnyAttachmentException('file_too_large');
      }
      if (actual != declared) {
        throw const BunnyAttachmentException('invalid_file');
      }
    }
    final begin = await call('attachment', {
      'op': 'begin',
      'name': attachment.name,
      'mime': attachment.mime,
      'size': declared,
    });
    final id = begin['id'];
    if (id is! String || id.isEmpty) throw const FormatException();
    const chunkSize = 384 * 1024;
    final pending = <int>[];
    var sequence = 0;
    var received = 0;
    Future<void> flush() async {
      if (pending.isEmpty) return;
      final data = base64Encode(pending);
      pending.clear();
      await call('attachment', {
        'op': 'chunk',
        'id': id,
        'index': sequence++,
        'data': data,
      });
    }

    Future<void> add(List<int> chunk) async {
      received += chunk.length;
      if (received > declared) {
        throw const BunnyAttachmentException('file_too_large');
      }
      var offset = 0;
      while (offset < chunk.length) {
        final take = (chunk.length - offset).clamp(0, chunkSize - pending.length);
        pending.addAll(chunk.sublist(offset, offset + take));
        offset += take;
        if (pending.length >= chunkSize) await flush();
      }
    }

    try {
      if (bytes != null) {
        await add(bytes);
      } else {
        await for (final chunk in File(path!).openRead()) {
          await add(chunk);
        }
      }
      if (received != declared) {
        throw const BunnyAttachmentException('invalid_file');
      }
      await flush();
      await call('attachment', {'op': 'finish', 'id': id});
      return id;
    } catch (_) {
      try {
        await call('attachment', {'op': 'cancel', 'id': id});
      } catch (_) {}
      rethrow;
    }
  }

  void close() {
    _closed = true;
    _retry?.cancel();
    final signal = _delay;
    if (signal != null && !signal.isCompleted) signal.complete();
    _reads.reset();
    _http.close(force: true);
  }
}

/// A task owns its timeline and transport. The conversation widgets, draft,
/// quote selection, attachment picker and voice controls belong to this surface.
class BunnyTaskChat {
  const BunnyTaskChat({
    required this.layout,
    required this.send,
    required this.catalog,
    required this.showTime,
    this.changePermission,
    this.sessionId,
    this.composerCatalog,
    this.unread,
    this.locateMessage,
    this.locateUnread,
    this.onQuoteTask,
    this.onLocateMainMessage,
  });
  // TaskDetail owns its forward scroll controller and event cursor.
  final BunnyUnread? unread;
  final ValueChanged<String>? locateMessage, locateUnread, onLocateMainMessage;
  final BunnyQuoteTask? onQuoteTask;
  final String? sessionId;
  final Future<BunnyData> Function()? composerCatalog;
  final Widget Function(Widget composer, Widget Function(BunnyData) bubble, bool Function(BunnyData?) restore) layout;
  final Future<bool> Function(BunnyData) send;
  final BunnyData catalog;
  final ValueChanged<int> showTime;
  final Future<void> Function(String)? changePermission;
}

class BunnyHome extends StatefulWidget {
  static bool managesGrants(BuildContext context) {
    final home = context.findAncestorStateOfType<BunnyHomeState>();
    return home != null && (home.widget.taskChat == null || home.widget.taskChat!.changePermission != null);
  }

  static Widget grantControls(String id, Widget fallback) => ValueListenableBuilder(
    valueListenable: _grantRevision, child: fallback,
    builder: (_, _, child) => _granting.contains(ApprovalLedger.shared.keyFor(id)) ? const SizedBox.shrink() : child!,
  );

  static String mediaMode(BuildContext context) =>
      context.findAncestorStateOfType<BunnyHomeState>()?.permission ?? 'default';

  const BunnyHome({
    super.key,
    this.client,
    this.picker,
    this.localFiles,
    this.uploader,
    this.voice,
    this.settings,
    this.readFile,
    this.mirror,
    this.taskChat,
    this.notifications,
  });

  final BunnyTaskChat? taskChat;
  final NotifyChannel? notifications;
  final BunnyClient? client;
  final BunnyPicker? picker;
  final BunnyLocalFilePicker? localFiles;
  final BunnyVideoUploader? uploader;
  final VoiceBridge? voice;
  final BunnySettings? settings;
  final Future<Uint8List> Function(String path)? readFile;
  final BunnyDeliverablesMirror? mirror;

  @override
  BunnyHomeState createState() => BunnyHomeState();
}

typedef _BunnyHomeState = BunnyHomeState;

class BunnyHomeState extends State<BunnyHome> with WidgetsBindingObserver {
  late final BunnyClient client = widget.client ?? BunnyClient();
  BunnySkydiveController? _skydive;
  BunnySkydiveController get skydive {
    if (widget.taskChat != null) throw StateError('Main window only');
    return _skydive ??= BunnySkydiveController(call:client.call);
  }
  late final BunnyPicker picker = widget.picker ?? DeviceBunnyPicker(queued: widget.taskChat != null);
  late final BunnyLocalFilePicker? localFiles = widget.localFiles ??
      (widget.picker == null ? const DeviceBunnyLocalFilePicker() : null);
  late final BunnyVideoUploader uploader = widget.uploader ?? const ChannelBunnyVideoUploader();
  late final VoiceBridge voice = widget.voice ?? MethodChannelVoiceBridge();
  late final BunnySettings settings = widget.settings ?? BunnySettings();
  late final BunnyDeliverablesMirror mirror = widget.mirror ?? DeviceBunnyDeliverablesMirror();
  final _widgetDraft = ValueNotifier<String?>(null);
  bool get _widgetsEnabled => (widget.taskChat?.catalog ?? data)?['widgetsEnabled']==true;
  Future<void> _setWidgets(bool enabled) async {
    final result=await _taskCall('widgets',{'enabled':enabled});
    if(result['widgetsEnabled']!=enabled)throw const FormatException();
    if(mounted)setState(()=>data?['widgetsEnabled']=enabled);
  }
  final draft = TextEditingController();
  final _draftText = ValueNotifier('');
  final _draftReady = ValueNotifier(false);

  void _draftChanged() {
    final text = draft.text;
    if (text == _draftText.value) return; // Selection and composing range only.
    _draftText.value = text;
    _draftReady.value = text.trim().isNotEmpty;
  }

  final _draftFocus = FocusNode();
  final _pickerKey = GlobalKey<ComposerPickerState>();
  int _segment = 0;
  String? _mainSession;
  bool _checkingSelection = false;

  Future<BunnyData> _readComposerCatalog() {
    final task = widget.taskChat;
    if (task == null) return client.call('composerCatalog', {});
    if (task.sessionId == null || task.composerCatalog == null) throw StateError('missing session');
    return task.composerCatalog!();
  }

  Future<bool> _checkSelection(ComposerSelection choice) async {
    final picker = _pickerKey.currentState;
    if (_checkingSelection || picker == null) return false;
    _checkingSelection = true;
    try {
      return await picker.validate(choice) && mounted && ready && !waiting && !sending && !uploading && !transcribing;
    } finally {
      _checkingSelection = false;
    }
  }
  final scroll = ScrollController(keepScrollOffset: false);
  final _unread = BunnyUnread();
  final _highlight = ValueNotifier<String?>(null);
  final _quoteLinks = _QuoteLinks();
  final _titles = ValueNotifier<Map<String, String>>({});
  Map<String, String> _references = {};
  String? _pivot;
  int _pivotRevision = 0;
  Timer? _flash;
  int _seek = 0;
  bool _seeking = false;

  /// Workbench callback. Supply the display title separately from the wire ID.
  void quoteTask(String sessionId, String title) {
    if (!mounted || widget.taskChat != null || sending) return;
    _returnToChat();
    if (bunnyTaskLinkTarget('#bunny/task/$sessionId') != sessionId) {
      _showError(_attachmentError('task_ref_invalid'));
      return;
    }
    if (_references.length >= 8 && !_references.containsKey(sessionId)) {
      _showError(label('最多引用 8 个任务', 'Reference up to 8 tasks'));
      return;
    }
    final name = title.trim().isEmpty ? sessionId : title.trim();
    _rememberTitles({sessionId: name});
    setState(() => _references = {..._references, sessionId: name});
    _draftFocus.requestFocus();
  }

  void _returnToChat() {
    final route = ModalRoute.of(context);
    if (route != null && route.isActive && !route.isCurrent) {
      Navigator.of(context).popUntil((candidate) => candidate == route);
    }
    _closeSidebar();
  }

  void _rememberTitles(Map<String, String> names) {
    if (!mounted || names.entries.every((entry) => _titles.value[entry.key] == entry.value)) return;
    final values = {..._titles.value};
    for (final entry in names.entries) {
      values.remove(entry.key);
      values[entry.key] = entry.value;
    }
    while (values.length > 256) {
      values.remove(values.keys.first);
    }
    _titles.value = values;
  }

  Future<void> _inspectTask(String id) async {
    try {
      final result = await _taskCall('task', {'sessionId': id}).timeout(const Duration(seconds: 12));
      if (!mounted) return;
      final task = BunnyTaskModel.fromMap(Map<String, dynamic>.from(result['task'] as Map));
      if (task.sessionId != id) throw const FormatException();
      final zh = Localizations.localeOf(context).languageCode == 'zh';
      final title = task.displayTitle(zh);
      final project = task.spaceName;
      final group = project == null || project.isEmpty || project == '内部空间' ? label('未分组', 'Unfiled') : project;
      final add = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
          title: Text(title),
          content: Text('$group · ${bunnyTaskStateLabel(task.state, zh)}'),
          actions: [
            TextButton(onPressed: () => Navigator.pop(context), child: Text(label('关闭', 'Close'))),
            if (widget.taskChat == null && task.state != 'archived')
              FilledButton(onPressed: () => Navigator.pop(context, true), child: Text(label('引用任务', 'Quote task'))),
          ],
        ),
      );
      if (mounted && add == true) quoteTask(id, title);
    } catch (_) {
      if (mounted) _showError(_attachmentError('task_ref_unavailable'));
    }
  }

  Widget _taskTags() => ValueListenableBuilder<Map<String, String>>(
    valueListenable: _titles,
    builder: (_, names, _) => SizedBox(
      height: 48,
      child: ListView(
        scrollDirection: Axis.horizontal,
        children: [
          for (final entry in _references.entries)
            Padding(
              padding: const EdgeInsets.only(right: 6),
              child: InputChip(
                key: ValueKey('bunny.ref.${entry.key}'),
                avatar: const Icon(Icons.chat_bubble_outline, size: 16),
                label: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 180),
                  child: Text(names[entry.key] ?? entry.value, overflow: TextOverflow.ellipsis),
                ),
                onPressed: () => _inspectTask(entry.key),
                onDeleted: sending ? null : () => setState(() => _references = {..._references}..remove(entry.key)),
              ),
            ),
        ],
      ),
    ),
  );

  /// Workbench callback for originMessageId (not the recall history key).
  void locateMessage(String messageId) {
    if (!mounted || messageId.isEmpty || widget.taskChat != null) return;
    _returnToChat();
    unawaited(_locate(messageId, ++_seek));
  }

  Future<void> _locate(String target, int ticket) async {
    final scopeEpoch = _scopeEpoch;
    bool valid() => mounted && ticket == _seek && scopeEpoch == _scopeEpoch;
    _seeking = true;
    try {
      await WidgetsBinding.instance.endOfFrame;
      if (!valid()) return;
      final paging = _paging;
      if (paging != null && !_mountedRows.containsKey(target)) {
        await paging;
        if (!valid()) return;
      }
      final history = _history ??= _ChatHistoryIndex(messages);
      if (!history.positions.containsKey(target) && !_mountedRows.containsKey(target)) {
        final start = nextCursor;
        var cursor = start;
        final visited = <String>{};
        final pages = <List<BunnyData>>[];
        var found = false;
        final clock = Stopwatch()..start();
        final seen = <String>{};
        while (cursor != null && visited.length < 400 && visited.add(cursor) &&
            seen.length < 12000 && clock.elapsed < const Duration(seconds: 30)) {
          if (_pastCursors.contains(cursor)) throw const FormatException();
          final page = await _readPage(cursor, visited, valid);
          if (!valid()) return;
          final rows = (page['messages'] as List).whereType<Map>().map((m) => Map<String, dynamic>.from(m)).toList();
          final before = seen.length;
          seen.addAll(rows.map((row) => row['id']).whereType<String>());
          if (rows.isNotEmpty && seen.length == before) break;
          pages.add(rows);
          cursor = page['nextCursor'] as String?;
          if (rows.any((row) => row['id'] == target)) {
            found = true;
            break;
          }
        }
        if (!found || nextCursor != start) throw const FormatException();
        _pastCursors.addAll(visited);
        final merged = mergeBunnyOlder(
          current: messages,
          older: pages.reversed.expand((p) => p).toList(),
          nextCursor: cursor,
        );
        setState(() {
          messages = merged.messages;
          nextCursor = merged.nextCursor;
        });
      }
      if (!_mountedRows.containsKey(target)) {
        setState(() {
          _pivot = target;
          _pivotRevision++;
        });
        await WidgetsBinding.instance.endOfFrame;
      }
      if (!mounted || ticket != _seek) return;
      final row = _mountedRows[target];
      if (row == null || !row.mounted) throw const FormatException();
      final box = row.findRenderObject();
      final visible = scroll.position.viewportDimension - _composerHeight - kToolbarHeight;
      if (box is RenderBox && box.hasSize && box.size.height > visible) {
        // A tall message should reveal its first line below the floating bar.
        final top = MediaQuery.paddingOf(context).top + kToolbarHeight + 8;
        final position = scroll.position;
        position.jumpTo(
          (position.pixels + top - box.localToGlobal(Offset.zero).dy)
              .clamp(position.minScrollExtent, position.maxScrollExtent)
              .toDouble(),
        );
      } else {
        await Scrollable.ensureVisible(row, alignment: .5);
      }
      if (!valid()) return;
      _flash?.cancel();
      _highlight.value = target;
      _flash = Timer(const Duration(milliseconds: 1600), () => _highlight.value = null);
      if (_unread.boundary.value == target) _unread.count.value = 0;
      if (scroll.hasClients) _showJumpToBottom.value = scroll.position.extentBefore > 1;
    } catch (_) {
      if (valid()) _showError(label('原消息不可用或已删除', 'Original message unavailable'));
    } finally {
      if (valid()) _seeking = false;
    }
  }

  BunnyData? data;
  final _arrivals = BunnyArrivals();
  List<BunnyData> _messages = [];
  _ChatHistoryIndex? _history;
  List<BunnyData> get messages => _messages;
  set messages(List<BunnyData> value) {
    _messages = value;
    _history = null;
  }
  String? nextCursor;
  bool busy = false, failed = false, sending = false, waiting = false, activeRead = false;
  bool loadingOlder = false, uploading = false, recording = false, transcribing = false;
  String? _activeId;
  final _steer = ValueNotifier<_SteerTarget?>(null);
  _SteerAttempt? _steerRetry;
  bool _steerBusy = false;

  void _updateSteer(Object? active) {
    final target = _steerTarget(active);
    if (_steerRetry?.target != target) _steerRetry = null;
    _steer.value = target;
  }
  final _activity = ValueNotifier<BunnyActivity?>(null);
  int _progressCount = 0;
  String? _lastProjectTurn;
  bool _localTurnAuthorized = false;
  String? selectedId;
  BunnyData? replyQuote;
  BunnyAttachment? attachment;
  bool _mmxReady = false;
  bool _showMic = true;
  bool _backgrounded = false;
  ThemeMode _localThemeMode = ThemeMode.system;
  int generation = 0;
  int _localSeq = 0;
  Timer? pollTimer;
  final _progressPace = BunnyPollPace();
  Timer? _taskInboxTimer;
  int _taskInboxSeconds = 4;
  int _confirmedIdle = 0;
  bool _covered = false;
  bool _workersActive=false, _changingMode = false;
  int _grantEpoch=0, _mainApprovalEpoch=0;
  final _stoppingWorkers=<String>{};
  String? _lastDetailRequest;
  Future<void> _webQueue=Future.value();
  final _readGate = BunnyReadGate();
  int _verifiedState = 0;

  Future<BunnyData> _read(String action, [BunnyData? args]) {
    final scope = _scopeEpoch;
    final key = (scope, client.readEpoch, _mainSession, action == 'progress' ? _activeId : null, bunnyReadKey(action, args));
    return _readGate.read(key, () => client.call(action, args));
  }

  bool _progressInFlight = false;
  (int, String?)? _progressDue;
  bool _inboxVisible = true;
  bool _resumeDue = false;
  int? _readingState;

  void _recoverState() {
    if (!_resumeDue || !mounted || (!_canPoll && !_autoMode) || _backgrounded || busy || sending) return;
    _resumeDue = false;
    // An interrupted first load has no active inbox to resume independently.
    unawaited(_load(reconnect: false, refreshInbox: data == null || failed));
  }

  bool _inboxTrailing = false;
  int _visibilityEpoch = 0;

  bool get _canPoll => !_backgrounded && !_covered;
  bool get _canTrackTurn => _canPoll || _localTurnAuthorized || (!_backgrounded && _autoMode && waiting);

  void _cancelLocation() {
    _seek++;
    _seeking = false;
    _flash?.cancel();
    if (_highlight.value != null) {
      final ticket = _seek;
      WidgetsBinding.instance.addPostFrameCallback((_) {
        if (mounted && ticket == _seek) _highlight.value = null;
      });
    }
  }

  void _visibilityChanged(bool covered, bool current) {
    final visible = !covered && current;
    final becameVisible = visible && !_inboxVisible;
    _inboxVisible = visible;
    if (!_trackInbox) {
      _taskInboxTimer?.cancel();
      _taskInboxTimer = null;
    }
    if (covered != _covered) {
      if (covered) {
        _cancelLocation();
        // Keep the grant listener alive across routes. Only visible chat updates its UI.
      } else {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted && _canPoll) _browserChanged();
        });
      }
      _covered = covered;
      if (!_autoMode) _visibilityEpoch++;
      if (covered && !_canTrackTurn) pollTimer?.cancel();
      if (covered && _trackInbox) _scheduleTaskInbox();
      if (_canPoll) {
        if (_resumeDue) WidgetsBinding.instance.addPostFrameCallback((_) => _recoverState());
        if (waiting && !busy && !sending && !failed) _poll(generation, _activeId, immediate: true);
      }
    }
    if (becameVisible && _canPoll && data != null && !failed) {
      _confirmedIdle = 0;
      _taskInboxSeconds = 4;
      _scheduleTaskInbox();
    }
  }
  StreamSubscription<NotifyTap>? _noticeTaps;
  final _pendingNotices = <NotifyTap>[];
  bool _navigatingNotice = false;

  Future<void> _listenNotices() async {
    final channel = widget.notifications ?? NotifyChannel();
    if (!(await channel.status()).native || !mounted) return;
    _noticeTaps = channel.taps.listen((tap) {
      if (!mounted || !tap.host.isLocal || !(tap.kind?.startsWith('bunny.') ?? false)) return;
      if (_pendingNotices.contains(tap)) return;
      if (_pendingNotices.length >= 32) _pendingNotices.removeAt(0);
      _pendingNotices.add(tap);
      _openNoticeWhenReady();
    });
  }

  void _openNoticeWhenReady() {
    if (_pendingNotices.isEmpty || !ready || _navigatingNotice) return;
    _navigatingNotice = true;
    WidgetsBinding.instance.addPostFrameCallback((_) async {
      try {
        while (mounted && ready && _pendingNotices.isNotEmpty) {
          await _dispatchNotice(_pendingNotices.removeAt(0));
        }
      } finally {
        _navigatingNotice = false;
        if (mounted) _openNoticeWhenReady();
      }
    });
    WidgetsBinding.instance.scheduleFrame();
  }

  Future<void> _dispatchNotice(NotifyTap tap) async {
    final kind = tap.kind!;
    if (kind.startsWith('bunny.foreground.')) {
      final text = switch (kind.split('.').last) {
        'reminder' => label('定时提醒已到', 'A reminder is due'),
        'missed' => label('定时任务已错过', 'Scheduled task missed'),
        'scheduleUnknown' => label('请核对定时任务派发结果', 'Check the dispatch result'),
        _ => label('定时任务未能派发', 'Scheduled task could not start'),
      };
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(text),
          action: SnackBarAction(
            label: label('查看计划', 'View plan'),
            onPressed: () {
              if (mounted) unawaited(_openSchedules(tap.sessionId));
            },
          ),
        ),
      );
    } else if (const {
      'bunny.reminder',
      'bunny.missed',
      'bunny.scheduleFailed',
      'bunny.scheduleUnknown',
    }.contains(kind)) {
      unawaited(_openSchedules(tap.sessionId));
    } else if (const {
      'bunny.chat',
      'bunny.mainPermission',
      'bunny.mainAsk',
      'bunny.completed',
      'bunny.failed',
      'bunny.permission',
      'bunny.ask',
    }.contains(kind)) {
      final l = lookupL10n(Localizations.localeOf(context));
      final id = tap.eventId;
      if (id == null || id.isEmpty) return;
      final taskRequest = kind == 'bunny.ask' || kind == 'bunny.permission';
      final category = kind.substring('bunny.'.length);
      BunnyData response;
      try {
        response = await _taskCall(
          'notifications',
          taskRequest ? {} : {'op': 'locate', 'kind': category, 'sessionId': tap.sessionId, 'id': id},
        );
      } catch (_) {
        _showError(l.bunnyNoticesReadError);
        return;
      }
      if (!mounted) return;
      if (taskRequest) {
        final live = (response['pending'] as List? ?? const []).whereType<Map>().any(
          (r) => r['sessionId'] == tap.sessionId && r['id'] == id && r['kind'] == category,
        );
        if (!live || bunnyTaskLinkTarget('#bunny/task/${tap.sessionId}') == null) {
          _showError(l.bunnyNoticesGone);
          return;
        }
        await _openTaskDetail(tap.sessionId, focusRequest: id);
        return;
      }
      final row = response['message'];
      if (row is! BunnyData || row['role'] != 'assistant' || row['id'] is! String) {
        _showError(l.bunnyNoticesGone);
        return;
      }
      final target = _mountedRows[row['id']];
      if (target != null &&
          target.mounted &&
          ModalRoute.isCurrentOf(context) == true &&
          _scaffoldKey.currentState?.isDrawerOpen != true &&
          row['ask'] == null) {
        setState(() => selectedId = row['id']);
        await Scrollable.ensureVisible(target, alignment: .38);
        return;
      }
      // An older message may not be in the loaded page. Preserve the draft,
      // scroll position and any open editor under the detail route.
      await Navigator.of(context).push(
        MaterialPageRoute<void>(
          builder: (route) => Scaffold(
            appBar: AppBar(title: Text(l.bunnyNoticesDetail)),
            body: SafeArea(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(16),
                child: _assistantBubble(row, closeDetail: () => Navigator.pop(route)),
              ),
            ),
          ),
        ),
      );
    }
  }

  final _phonePrompts = BunnyPhonePrompts();
  bool _taskInboxFetching = false;
  List<BunnyTaskInboxEntry> _taskRequests = const [];
  List<Object> _requestViews = const [];
  final Set<String> _handledTaskRequests = {};
  String? _taskReportBaseline;
  Map<String, dynamic>? _lastPayload;
  final Map<String, Map<String, dynamic>> _payloads = {};
  final Set<String> _skipping = {};
  final _rowCache = _ChatRowCache();
  final _mountedRows = <String, BuildContext>{};
  double _composerHeight = 112;
  final _showJumpToBottom = ValueNotifier(false);
  final GlobalKey<ScaffoldState> _scaffoldKey = GlobalKey<ScaffoldState>();
  final GlobalKey<BunnyTaskSidebarState> _sidebarKey = GlobalKey<BunnyTaskSidebarState>();

  void _onComposerSize(Size size) {
    if (!mounted || (size.height - _composerHeight).abs() < 0.5) return;
    setState(() => _composerHeight = size.height);
  }

  String label(String zh, String en) => Localizations.localeOf(context).languageCode == 'zh' ? zh : en;
  bool get ready => data != null && !busy && !failed;
  String get permission => '${data?['permission'] ?? 'default'}';

  @override
  void initState() {
    super.initState();
    draft.addListener(_draftChanged);
    if (widget.taskChat != null) {
      data = widget.taskChat!.catalog;
      _refreshSettings();
      return;
    }
    updateSubscriptionPicker = _syncPicker;
    bunnyLog.watchFrames();
    WidgetsBinding.instance.addObserver(this);
    _browserTask = BunnyBrowser.state.value?['task'] as String?;
    _grantOwner = _browserTask;
    _manualBrowser = BunnyBrowser.state.value?['manual'] == true;
    BunnyBrowser.watch();
    BunnyBrowser.state.addListener(_browserChanged);
    _readyBrowser = BunnyBrowser.readyTurn;
    BunnyBrowser.queue.addListener(_browserQueueChanged);
    final lifecycle = WidgetsBinding.instance.lifecycleState;
    _backgrounded = lifecycle == AppLifecycleState.hidden || lifecycle == AppLifecycleState.paused;
    if (Platform.isAndroid || widget.notifications != null) unawaited(_listenNotices());
    scroll.addListener(_onScroll);
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) LaunchController.active.value?.ready(waitsForEngine: false);
    });
    _refreshSettings();
    _load();
  }

  @override
  void didHaveMemoryPressure() => _rowCache.clear();

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    bunnyLog.record('lifecycle', state.name);
    if (state != AppLifecycleState.resumed) _grantEpoch++;
    if (state == AppLifecycleState.resumed && !_backgrounded) _dispatchPending();
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
      _cancelLocation();
      _backgrounded = true;
      _rowCache.clear();
      _visibilityEpoch++;
      // Authorized turns rely on terminal detection to release local files.
      if (!_localTurnAuthorized) pollTimer?.cancel();
      _taskInboxTimer?.cancel();
      _taskInboxTimer = null;
      return;
    }
    if (state != AppLifecycleState.resumed || !_backgrounded) return;
    _backgrounded = false;
    if (!sending && (data != null || _readingState != null)) _resumeDue = true;
    if (_covered && !_autoMode) {
      if (_trackInbox) unawaited(_refreshTaskInbox());
      return;
    }
    _browserChanged();
    // Coming back may have missed terminal state while the process was paused.
    // Refresh through the merge path so loaded older pages and the anchor stay.
    _recoverState();
    // A slow history read must not hold up task approvals.
    if (mounted && data != null && !failed) {
      _confirmedIdle = 0;
      _taskInboxSeconds = 4;
      unawaited(_refreshTaskInbox());
    }
  }

  BrowserReadyTurn? _readyBrowser;

  void _browserQueueChanged() {
    final turn = BunnyBrowser.readyTurn;
    final previous = _readyBrowser;
    if (turn == previous) return;
    _readyBrowser = turn;
    // Owner release already triggers _browserChanged. A free-to-free
    // transition only notifies the queue, e.g. when a waiter cancels.
    if (turn == null || BunnyBrowser.state.value != null) return;
    if (previous != null && previous.epoch != turn.epoch) return;
    if ((turn.request == null && previous?.request != null) ||
        turn.task == BunnyBrowser.mainOwner ||
        _taskRequests.any((e) =>
            e.request.sessionId == turn.task && e.request.requestId == turn.request)) {
      _dispatchPending();
    }
  }

  String? _browserTask;
  void _browserChanged() {
    bunnyLog.browser(BunnyBrowser.state.value);
    final task = BunnyBrowser.state.value?['task'] as String?;
    if (!mounted) return;
    final manual = BunnyBrowser.state.value?['manual'] == true;
    final returned = (_manualBrowser && !manual) || _grantOwner != task;
    _grantOwner = task;
    _manualBrowser = manual;
    final changed = _canPoll && _browserTask != task;
    if (!changed && !returned) return;
    if (changed) setState(() => _browserTask = task);
    _dispatchPending();
  }

  String? _grantOwner;
  bool _manualBrowser = false;

  @override
  void dispose() {
    if (updateSubscriptionPicker == _syncPicker) updateSubscriptionPicker = null;
    _skydive?.dispose();
    if (widget.taskChat == null) unawaited(DuplexHost.retire());
    bunnyLog.performance.signal(this,null);
    if (widget.taskChat == null) bunnyLog.unwatchFrames();
    BunnyBrowser.queue.removeListener(_browserQueueChanged);
    BunnyBrowser.state.removeListener(_browserChanged);
    WidgetsBinding.instance.removeObserver(this);
    _noticeTaps?.cancel();
    pollTimer?.cancel();
    _taskInboxTimer?.cancel();
    generation++;
    _readGate.reset();
    scroll.removeListener(_onScroll);
    _flash?.cancel();
    _titles.dispose();
    _unread.dispose();
    _highlight.dispose();
    scroll.dispose();
    final current = attachment;
    if (current?.localFileId != null && !(widget.taskChat != null && sending)) {
      unawaited(localFiles?.release(current!.localFileId!) ?? Future<void>.value());
    }
    if (_localTurnAuthorized) {
      _localTurnAuthorized = false;
      unawaited(localFiles?.endTurn() ?? Future<void>.value());
    }
    if (widget.taskChat == null || widget.client == null) client.close();
    _draftFocus.dispose();
    draft.removeListener(_draftChanged);
    _draftText.dispose();
    _draftReady.dispose();
    draft.dispose();
    _mountedRows.clear();
    _rowCache.clear();
    _showJumpToBottom.dispose();
    _steer.dispose();
    _activity.dispose();
    _widgetDraft.dispose();
    super.dispose();
  }

  void _onScroll() {
    if (!scroll.hasClients) return;
    final position = scroll.position;
    if (!_seeking && position.extentBefore <= 1 && _unread.boundary.value != null) _unread.clear();
    if (!_seeking && nextCursor != null && position.maxScrollExtent - position.pixels < 200) _loadOlder();
    if (_showJumpToBottom.value && _unread.count.value == 0 && position.extentBefore <= _jumpToBottomThreshold && mounted) {
      _showJumpToBottom.value = false;
    }
  }

  bool _onScrollNotification(ScrollNotification notification) {
    if (notification.depth != 0 || notification.metrics.axis != Axis.vertical) return false;
    if (notification is! ScrollUpdateNotification) return false;
    final drag = notification.dragDetails;
    if (drag == null || drag.delta.dy == 0) return false;
    if (_seeking) {
      _seek++;
      _seeking = false;
    }
    // Finger up browses toward the newest (lower) content: offer the jump
    // button once away from the bottom. Finger down browses older history:
    // hide it while the user moves back up.
    final show = drag.delta.dy < 0 && notification.metrics.extentBefore > _jumpToBottomThreshold;
    if (mounted) _showJumpToBottom.value = show || _unread.count.value > 0;
    return false;
  }

  void _jumpToBottom() {
    if (!scroll.hasClients) return;
    _seek++;
    _seeking = false;
    _unread.clear();
    if (_pivot != null) {
      setState(() => _pivot = null);
    } else {
      scroll.jumpTo(0);
    }
    if (_showJumpToBottom.value && mounted) _showJumpToBottom.value = false;
  }

  Widget _jumpToBottomButton(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    return ClipOval(
      child: SizedBox(
        width: 38,
        height: 38,
        child: IconButton(
          key: const Key('bunny.jumpBottom'),
          tooltip: label('回到底部', 'Back to bottom'),
          padding: EdgeInsets.zero,
          onPressed: _jumpToBottom,
          icon: const Icon(Icons.arrow_downward_rounded, size: 18),
          style: IconButton.styleFrom(
            backgroundColor: bunnyTopFill(context),
            foregroundColor: colors.onSurface,
            side: BorderSide(color: bunnyGlassHairline(context)),
            minimumSize: const Size(38, 38),
            maximumSize: const Size(38, 38),
            padding: EdgeInsets.zero,
            tapTargetSize: MaterialTapTargetSize.shrinkWrap,
          ),
        ),
      ),
    );
  }

  ({String id, double y})? _captureScrollAnchor() {
    if (!scroll.hasClients || messages.isEmpty) return null;
    final center = MediaQuery.sizeOf(context).height / 2;
    String? bestId;
    double? bestY;
    double? bestDistance;
    for (final entry in _mountedRows.entries) {
      final id = entry.key;
      final render = entry.value.findRenderObject();
      if (render is! RenderBox || !render.attached || !render.hasSize) continue;
      final y = render.localToGlobal(Offset.zero).dy;
      final distance = (y - center).abs();
      if (bestDistance == null || distance < bestDistance) {
        bestId = id;
        bestY = y;
        bestDistance = distance;
      }
    }
    if (bestId == null || bestY == null) return null;
    return (id: bestId, y: bestY);
  }

  Future<void> _refreshSettings() async {
    final (mic, mmx) = await (settings.readShowMic(), BunnyMmx.ready()).wait;
    if (!mounted || (_mmxReady == mmx && _showMic == mic)) return;
    setState(() {
      _mmxReady = mmx;
      _showMic = mic;
    });
  }

  String? _historyScope;
  String? _historyEpoch;
  bool _rotated(BunnyData page) =>
      _historyEpoch != null && page['historyEpoch'] is String && page['historyEpoch'] != _historyEpoch;

  int _scopeEpoch = 0;
  final _pastCursors = <String>{};

  // Keep tracking completion while an old turn drains. Its steering,
  // live widget and read receipt cannot be projected into this profile.
  Object? _visibleRun(Object? active) {
    if (active is Map && ((active['historyEpoch'] is String && _historyEpoch != null &&
        active['historyEpoch'] != _historyEpoch) || (active['sessionId'] is String &&
        _mainSession != null && active['sessionId'] != _mainSession))) {
      return {'id':active['id']};
    }
    return active;
  }

  bool _differentOwner(BunnyData page) {
    final session = page['mainSessionId'];
    final owner = page['historyScope'];
    return (session is String && session.isNotEmpty && _mainSession != null && session != _mainSession) ||
        (owner is String && owner.isNotEmpty && _historyScope != null && owner != _historyScope);
  }

  // Only state and inbox may establish a scope. A page never selects one.
  bool _bindOwner(BunnyData page) {
    final session = page['mainSessionId'];
    final owner = page['historyScope'];
    if (widget.taskChat == null && owner is String && owner.isNotEmpty) {
      ApprovalLedger.shared.bindScope(owner);
    }
    final ownerChanged = _differentOwner(page);
    final changed = ownerChanged || _rotated(page);
    if (changed) unawaited(_skydive?.close());
    if (changed && widget.taskChat == null) unawaited(DuplexHost.retire());
    if (changed) {
      _scopeEpoch++;
      _readGate.reset();
      client._reads.reset();
      _progressDue = null;
      _inboxTrailing = false;
      _mainApprovalEpoch++;
      _grantEpoch++;
      _resetReferences(sessionChanged: true);
      _segment++;
      _pickerKey.currentState?.clear();
      _pastCursors.clear();
      messages = [];
      nextCursor = null;
      loadingOlder = false;
      _paging = null;
      _taskRequests = const [];
      _requestViews = const [];
      _handledTaskRequests.clear();
      _taskReportBaseline = null;
      _lastDetailRequest = null;
      _dispatchProject = null;
      _payloads.clear();
      _lastPayload = null;
      selectedId = null;
      if (ownerChanged) {
        attachment = null;
        draft.clear();
      }
      _lastProjectTurn = null;
      _historyEpoch = null;
      _updateSteer(null);
      _activeId = null;
      _progressCount = 0;
      _widgetDraft.value = null;
      _activity.value = null;
      _showJumpToBottom.value = false;
      _mainSession = null;
      _historyScope = null;
    }
    if (page['historyEpoch'] is String) _historyEpoch = page['historyEpoch'] as String;
    final previous = (_mainSession, _historyScope);
    if (session is String && session.isNotEmpty) _mainSession = session;
    if (owner is String && owner.isNotEmpty) _historyScope = owner;
    if (_mainSession != null && previous != (_mainSession, _historyScope)) {
      final key = _historyScope == null ? _mainSession! : jsonEncode([_mainSession, _historyScope]);
      final epoch = _scopeEpoch;
      unawaited(
        _quoteLinks.load(key).then((loaded) {
          if (mounted && epoch == _scopeEpoch && loaded) setState(() {});
        }),
      );
    }
    return changed;
  }

  Future<BunnyData> _readPage(String cursor, Set<String> visited, bool Function() valid) async {
    for (var attempt = 0; attempt < 2; attempt++) {
      final page = await _read('history', {'before': cursor});
      if (!valid() || _differentOwner(page) || _rotated(page)) throw const FormatException();
      final next = page['nextCursor'];
      final ids = <String>{};
      if ((!page.containsKey('before') || page['before'] == cursor) &&
          (next == null ||
              (next is String &&
                  next.trim().isNotEmpty &&
                  next.length <= 256 &&
                  next != cursor &&
                  !visited.contains(next))) &&
          page['messages'] is List &&
          (page['messages'] as List).every(
            (r) => r is Map && r['id'] is String && (r['id'] as String).isNotEmpty && ids.add(r['id'] as String),
          )) {
        return page;
      }
    }
    throw const FormatException();
  }

  Future<void> _load({bool reconnect = true, bool refreshInbox = true, bool progressOnly = false}) async {
    if (sending) return;
    pollTimer?.cancel();
    final id = ++generation;
    _readingState = id;
    final owner = _scopeEpoch;
    _resumeDue = false;
    final epoch = _visibilityEpoch;
    bool discardRead() {
      if (!mounted || id != generation) return true;
      // A lifecycle/report read can outlive its page. Do not walk history
      // or publish an old approval. Local grants still need terminal cleanup.
      if (!_localTurnAuthorized && (_resumeDue || (!refreshInbox && epoch != _visibilityEpoch))) {
        _resumeDue = true;
        busy = false;
        return true;
      }
      return false;
    }

    final quiet = progressOnly && waiting && ready && !loadingOlder;
    if (!quiet) {
      setState(() {
        busy = true;
        failed = false;
      });
    }
    try {
      if (reconnect) {
        await client.connect();
        if (!mounted || id != generation) return;
      }
      final pickerVersion = _pickerVersion;
      final state = await _read('state');
      if (discardRead()) return;
      if (state['preview'] != true) throw const FormatException();
      final changedScope = _bindOwner(state);
      // The authoritative run has already ended. Optional history repair can
      // wait on many pages and must never extend a local file grant.
      final active = _visibleRun(state['active']);
      final activeId = active is Map ? active['id'] as String? : null;
      final terminal = state['terminal'] as String?;
      if (terminal == 'completed' || terminal == 'aborted') {
        _lastPayload = null;
        _payloads.clear();
      }
      if (_localTurnAuthorized && activeId == null) {
        _localTurnAuthorized = false;
        await localFiles?.endTurn();
        if (!mounted || id != generation) return;
      }
      final incoming = (state['messages'] as List? ?? const [])
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
      final index = _history ??= _ChatHistoryIndex(messages);
      final currentIds = index.committed;
      bool overlaps(List<Map<String, dynamic>> rows) => rows.any(
        (row) =>
            row['_pending'] != true &&
            row['_error'] == null &&
            !'${row['id']}'.startsWith('local-') &&
            currentIds.contains('${row['id']}'),
      );
      var latest = incoming;
      var latestCursor = state['nextCursor'] as String?;
      if (currentIds.isNotEmpty && !overlaps(latest)) {
        final visited = <String>{};
        var pages = 0;
        var cursor = latestCursor;
        while (cursor != null && pages < _historyBridgeMaxPages && !overlaps(latest)) {
          final BunnyData page;
          try {
            page = await _readPage(cursor, visited, () => !discardRead());
          } catch (error) {
            if (error is! FormatException && !bunnyRetryableRead(error)) rethrow;
            if (discardRead()) return;
            // A bad bridge must not suppress a terminal state. Keep the
            // last verified cursor available for manual paging.
            break;
          }
          if (discardRead()) return;
          visited.add(cursor);
          final older = (page['messages'] as List? ?? const [])
              .whereType<Map>()
              .map((e) => Map<String, dynamic>.from(e))
              .toList();
          pages += 1;
          final next = page['nextCursor'] as String?;
          if (older.isEmpty) {
            cursor = next;
            continue;
          }
          final known = latest.map((row) => '${row['id']}').toSet();
          final fresh = <Map<String, dynamic>>[];
          for (final row in older) {
            if (known.add('${row['id']}')) fresh.add(row);
          }
          if (fresh.isEmpty) {
            cursor = next;
            continue;
          }
          if (latest.length + fresh.length > _historyBridgeMaxRows) break;
          latest = [...fresh, ...latest];
          cursor = next;
        }
        latestCursor = cursor;
      }
      final bridgedWithoutOverlap = latest != incoming && !overlaps(latest);
      final followLatest = !_seeking && scroll.hasClients && scroll.position.extentBefore <= 1;
      final overlap = identical(_history, index) ? index.tailOverlap(messages, latest) : null;
      final unchanged = overlap != null && overlap == latest.length;
      final added = overlap == null ? null : latest.skip(overlap);
      final merged = overlap == null
          ? reconcileBunnyWindow(
              current: bridgedWithoutOverlap ? const [] : messages,
              latest: latest,
              currentCursor: nextCursor,
              latestCursor: latestCursor,
            )
          : BunnyHistoryMerge(messages: messages, nextCursor: overlap == messages.length ? latestCursor : nextCursor);
      if (quiet &&
          !sending &&
          unchanged &&
          !changedScope &&
          merged.nextCursor == nextCursor &&
          active is Map &&
          activeId != null &&
          activeId == _activeId &&
          _sameSnapshot(data!, state)) {
        _verifiedState++;
        data = pickerVersion == _pickerVersion ? state : {
          ...state, for (final key in ['models', 'assistant', 'task']) key: data?[key],
        };
        busy = false;
        if (active['progress'] is int) _progressCount = active['progress'] as int;
        _progressPace.observe(changed: true);
        _poll(id, activeId);
        return;
      }
      final nextIndex = overlap == null ? _ChatHistoryIndex(merged.messages) : index;
      if (merged.nextCursor != nextCursor) _pastCursors.clear();
      if (!changedScope && data != null && !reconnect && !unchanged) {
        for (final row in incoming) {
          final rowId = '${row['id']}';
          if (row['role'] != 'user' && !currentIds.contains(rowId)) _arrivals.mark(rowId);
        }
      }
      if (added != null && !unchanged) {
        messages.addAll(added);
        index.append(added);
      }
      _quoteLinks.reconcile(latest, activeId != null);
      if (followLatest) {
        _unread.clear();
      } else if (!changedScope && !unchanged && data != null && scroll.hasClients) {
        final lastKnown = latest.lastIndexWhere((row) => currentIds.contains(row['id']));
        _unread.reconcile(
          added ?? latest.skip(lastKnown + 1),
          added == null ? currentIds : const <String>{},
          reading: lastKnown >= 0 || bridgedWithoutOverlap,
          present: nextIndex.committed,
        );
        if (_unread.count.value > 0) _showJumpToBottom.value = true;
      }
      final anchor = followLatest || unchanged || changedScope ? null : _captureScrollAnchor();
      final position = scroll.hasClients ? scroll.position : null;
      final anchorPixels = position?.pixels;
      final anchorMax = position?.maxScrollExtent;
      setState(() {
        _verifiedState++;
        data = pickerVersion == _pickerVersion ? state : {
          ...state, for (final key in ['models', 'assistant', 'task']) key: data?[key],
        };
        _widgetDraft.value = active is Map ? active['widgetDraft'] as String? : null;
        _messages = merged.messages;
        _history = nextIndex;
        nextCursor = merged.nextCursor;
        waiting = activeId != null;
        activeRead = active is Map && active['read'] == true;
        _activeId = activeId;
        _updateSteer(active);
        _activity.value = activeId != null && active is Map ? bunnyActivity(active['activity']) : null;
        _progressCount = active is Map && active['progress'] is int ? active['progress'] as int : 0;
        sending = false;
        busy = false;
        loadingOlder = false;
        if (activeId == null) selectedId = null;
      });
      _dispatchPending();
      if (followLatest && !unchanged) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (mounted &&
              id == generation &&
              scroll.hasClients &&
              !_seeking &&
              scroll.position.extentBefore <= 1 &&
              !scroll.position.isScrollingNotifier.value) {
            _jumpToBottom();
          }
        });
      } else if (anchor != null) {
        var passes = 0;
        void keepAnchor() {
          if (!mounted ||
              id != generation ||
              _seeking ||
              _pivot != null ||
              !scroll.hasClients ||
              scroll.position.isScrollingNotifier.value) {
            return;
          }
          final current = scroll.position;
          final render = _mountedRows[anchor.id]?.findRenderObject();
          if (render is RenderBox && render.attached && render.hasSize) {
            final renderY = render.localToGlobal(Offset.zero).dy;
            final deltaY = renderY - anchor.y;
            if (deltaY.abs() > 0.5) {
              final target = (current.pixels - deltaY)
                  .clamp(current.minScrollExtent, current.maxScrollExtent)
                  .toDouble();
              if ((current.pixels - target).abs() > 0.5) current.jumpTo(target);
            }
            return;
          }
          if (anchorPixels == null || anchorMax == null) return;
          final target = (anchorPixels + (current.maxScrollExtent - anchorMax))
              .clamp(current.minScrollExtent, current.maxScrollExtent)
              .toDouble();
          if ((current.pixels - target).abs() <= 0.5) return;
          current.jumpTo(target);
          passes += 1;
          if (passes < 5) {
            WidgetsBinding.instance.addPostFrameCallback((_) => keepAnchor());
            WidgetsBinding.instance.scheduleFrame();
          }
        }

        WidgetsBinding.instance.addPostFrameCallback((_) => keepAnchor());
      } else if (!unchanged && !changedScope && anchorPixels != null && anchorMax != null) {
        WidgetsBinding.instance.addPostFrameCallback((_) {
          if (!mounted ||
              id != generation ||
              _seeking ||
              _pivot != null ||
              !scroll.hasClients ||
              scroll.position.isScrollingNotifier.value) {
            return;
          }
          final current = scroll.position;
          final target = (anchorPixels + (current.maxScrollExtent - anchorMax))
              .clamp(current.minScrollExtent, current.maxScrollExtent)
              .toDouble();
          if ((current.pixels - target).abs() > 0.5) current.jumpTo(target);
        });
      }
      _openNoticeWhenReady();
      _progressPace.observe(changed: true);
      if (activeId != null && (!_resumeDue || _localTurnAuthorized)) _poll(id, activeId);
      if (refreshInbox || changedScope) {
        _confirmedIdle = 0;
        _taskInboxSeconds = 4;
        unawaited(_refreshTaskInbox());
      }
    } catch (error) {
      if (mounted && id == generation) {
        // A transport error is not a terminal event. Keep the last verified
        // turn (including its stop target, guidance and local file grant).
        final track = owner == _scopeEpoch && data != null && waiting;
        setState(() {
          busy = false;
          failed = !track;
          loadingOlder = false;
          if (!track) {
            waiting = false;
            _activeId = null;
          }
        });
        if (track) {
          _progressPace.observe(changed: false);
          _poll(id, _activeId);
          if (_taskInboxTimer == null) _scheduleTaskInbox();
        } else if (_canPoll && bunnyRetryableRead(error)) {
          pollTimer = Timer(const Duration(seconds: 4), () {
            if (mounted && _canPoll && id == generation && failed && !sending) {
              unawaited(_load(reconnect: data == null));
            }
          });
        }
      }
    } finally {
      if (_readingState == id) {
        _readingState = null;
        _recoverState();
      }
    }
  }

  Future<void>? _paging;

  Future<void> _loadOlder() async {
    if (_seeking || _paging != null || nextCursor == null || busy || _readingState != null) return;
    final pending = _paging = _fetchOlder();
    try {
      await pending;
    } finally {
      if (identical(_paging, pending)) _paging = null;
    }
  }

  Future<void> _fetchOlder() async {
    final cursor = nextCursor;
    if (cursor == null || loadingOlder || busy) return;
    final id = generation;
    setState(() => loadingOlder = true);
    try {
      final page = await _readPage(cursor, _pastCursors, () => mounted && id == generation && cursor == nextCursor);
      if (!mounted || id != generation) return;
      _pastCursors.add(cursor);
      final older = (page['messages'] as List? ?? const [])
          .whereType<Map>()
          .map((e) => Map<String, dynamic>.from(e))
          .toList();
      final merged = mergeBunnyOlder(
        current: messages,
        older: older,
        nextCursor: page['nextCursor'] as String?,
      );
      setState(() {
        messages = merged.messages;
        nextCursor = merged.nextCursor;
        loadingOlder = false;
      });
    } catch (_) {
      if (mounted && id == generation) setState(() => loadingOlder = false);
    }
  }

  void _poll(int id, String? turnId, {bool immediate = false}) {
    pollTimer?.cancel();
    if (!_canTrackTurn) return;
    final delay = _covered && !_localTurnAuthorized ? const Duration(seconds: 3) : _localTurnAuthorized ? const Duration(milliseconds: 350) : _progressPace.delay(350, 700);
    pollTimer = Timer(immediate ? Duration.zero : delay, () async {
      if (!mounted || id != generation || !_canTrackTurn) return;
      if (_progressInFlight) {
        // One trailing read, released by completion or timeout, never by
        // another retry timer racing the original request.
        _progressDue = (id, turnId);
        return;
      }
      final epoch = _visibilityEpoch;
      _progressInFlight = true;
      try {
        final progress = await _read('progress');
        if (!mounted || id != generation || (!_localTurnAuthorized && epoch != _visibilityEpoch)) return;
        final active = _visibleRun(progress['active']);
        if (active is Map && active['projectCreated'] == true && active['id'] is String &&
            active['id'] != _lastProjectTurn) {
          _lastProjectTurn = active['id'] as String;
          unawaited(_sidebarKey.currentState?.reload());
        }
        if (active == null) {
          unawaited(_sidebarKey.currentState?.reload());
          await _load(reconnect: false);
          return;
        }
        if (turnId != null && active is Map && active['id'] != turnId) {
          await _load(reconnect: false);
          return;
        }
        if (active is Map && active['progress'] is int && active['progress'] > _progressCount) {
          // The inbox already has an independent timer. Never delay it by
          // rearming it for every published bubble.
          await _load(reconnect: false, refreshInbox: false, progressOnly: true);
          return;
        }
        _updateSteer(active);
        _activity.value = active is Map ? bunnyActivity(active['activity']) : null;
        final preview=active is Map ? active['widgetDraft'] as String? : null;
        final hadPreview = _widgetDraft.value?.isNotEmpty == true;
        _widgetDraft.value = preview;
        // Only insertion/removal changes list indices. Subsequent chunks
        // update the draft itself, including its selection and quote payload.
        if (hadPreview != (preview?.isNotEmpty == true)) setState(() {});
        final read = active is Map && active['read'] == true;
        _progressPace.observe(changed: read != activeRead);
        if (read != activeRead) setState(() => activeRead = read);
        _poll(id, turnId);
      } catch (_) {
        if (mounted && id == generation && waiting && (_localTurnAuthorized || epoch == _visibilityEpoch)) {
          // A suspended legacy progress callback cannot signal completion.
          // Check state on the normal turn clock, including local-file turns.
          await _load(reconnect: false, refreshInbox: false, progressOnly: true);
        }
      } finally {
        _progressInFlight = false;
        final due = _progressDue;
        _progressDue = null;
        if (mounted && due != null && due.$1 == generation && _canTrackTurn && waiting && !failed) {
          _poll(due.$1, due.$2, immediate: true);
        }
      }
    });
  }


  void _scheduleTaskInbox({bool immediate = false}) {
    _taskInboxTimer?.cancel();
    _taskInboxTimer = null;
    if (!mounted || !_trackInbox || data == null || failed || _taskInboxFetching) return;
    _taskInboxTimer = Timer(immediate ? Duration.zero : Duration(seconds: _taskInboxSeconds), () {
      if (!mounted) return;
      unawaited(_refreshTaskInbox());
    });
  }

  Future<void> _refreshTaskInbox() async {
    if (!mounted || !_trackInbox || data == null || failed) return;
    if (_taskInboxFetching) {
      _inboxTrailing = true;
      return;
    }
    final epoch = _visibilityEpoch;
    _taskInboxTimer?.cancel();
    final ownerEpoch = _scopeEpoch;
    _taskInboxFetching = true;
    try {
      final response = await _read('task/inbox');
      if (!mounted || ownerEpoch != _scopeEpoch || !_trackInbox || epoch != _visibilityEpoch || data == null || failed) return;
      _workersActive=response['active']==true;
      final inbox = bunnyParseTaskInbox(response);
      if (_bindOwner(response)) {
        generation++;
        pollTimer?.cancel();
        setState(() { waiting = false; busy = false; });
        if (!sending) unawaited(_load(reconnect: false, refreshInbox: false));
      }
      final inboxOwner = _scopeEpoch;
      final signature = '${inbox.reports.total}:${inbox.reports.latestAtMs}:${inbox.reports.replies}';
      final baseline = _taskReportBaseline;
      final changed = baseline != null && baseline != signature;
      final requests = [
        for (final entry in inbox.requests)
          if (!_handledTaskRequests.contains(entry.request.requestId)) entry,
      ];
      // Older runtimes omit active. Only back off after confirmed idle polls.
      final idle = response['active'] == false && inbox.requests.isEmpty && !changed && !busy && !sending;
      _confirmedIdle = idle && baseline != null && !waiting ? _confirmedIdle + 1 : 0;
      _taskInboxSeconds = _confirmedIdle >= 5 ? 30
          : _confirmedIdle >= 2 ? 16
          : _confirmedIdle == 1 ? 8 : 4;
      if (requests.isNotEmpty && baseline != null) {
        final known = _taskRequests.map((entry) => entry.request.requestId).toSet();
        for (final entry in requests) {
          if (!known.contains(entry.request.requestId)) _arrivals.mark('__task_request__${entry.request.requestId}');
        }
      }
      // Refresh action data even when the rendered projection is identical.
      // Queue and card own their one-shot deadline timers.
      final views = requests.map(_entryView).toList(growable: false);
      final redraw = !_sameViews(_requestViews, views);
      _taskRequests = requests;
      _requestViews = views;
      if (redraw) setState(() {});
      _dispatchPending();
      if (baseline == null) {
        _taskReportBaseline = signature;
      } else if (changed && !sending && !busy) {
        // A slow report reconciliation must not hold the approval reader.
        unawaited(_verifyReport(signature, inboxOwner));
      }
    } catch (_) {
      _confirmedIdle = 0;
      _taskInboxSeconds = 4;
      // Keep the last pending cards; the next poll or action retries.
    } finally {
      _taskInboxFetching = false;
      _scheduleTaskInbox(immediate: _inboxTrailing);
      _inboxTrailing = false;
    }
  }

  Future<void> _verifyReport(String signature, int owner) async {
    final before = _verifiedState;
    final ticket = generation + 1;
    await _load(reconnect: false, refreshInbox: false, progressOnly: waiting);
    if (mounted && !failed && owner == _scopeEpoch && generation == ticket && _verifiedState != before) {
      _taskReportBaseline = signature;
    }
  }

  void _removeTaskRequest(String requestId) {
    _handledTaskRequests.add(requestId);
    if (!_taskRequests.any((entry) => entry.request.requestId == requestId)) return;
    setState(() {
      _taskRequests = _taskRequests.where((entry) => entry.request.requestId != requestId).toList(growable: false);
      _requestViews = _taskRequests.map(_entryView).toList(growable: false);
    });
  }

  Future<void> _answerTaskRequest(String requestId, String text) async {
    final ownerEpoch = _scopeEpoch;
    await client.call('task/answer', {'requestId': requestId, 'text': text});
    if (!mounted || ownerEpoch != _scopeEpoch) return;
    _removeTaskRequest(requestId);
    await _refreshTaskInbox();
  }

  Future<void> _resolveTaskPermissionRequest(String requestId, String decision,{String? automaticMode}) async {
    final request = _taskRequests.where((entry) => entry.request.requestId == requestId).firstOrNull?.request;
    if (request == null) throw StateError('permission_closed');
    final ownerEpoch = _scopeEpoch;
    await decideTaskPermission(client.call, request, decision,automaticMode:automaticMode);
    if (!mounted || ownerEpoch != _scopeEpoch) return;
    _removeTaskRequest(requestId);
    unawaited(_refreshTaskInbox());
  }

  void _showError(String text) {
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(duration: const Duration(seconds: 2), content: Text(text)));
  }

  Future<void> _changePermission(String mode) async {
    _changingMode = true;
    _grantEpoch++;
    try {
      await _writeMode(mode);
    } finally {
      _changingMode = false;
      if (mounted && widget.taskChat == null) {
        _dispatchPending();
        _scheduleTaskInbox();
      }
    }
  }

  Future<void> _writeMode(String mode) async {
    final change = widget.taskChat?.changePermission;
    if (change != null) {
      await change(mode);
    } else {
      await client.call('permission', {'mode': mode});
    }
    if (!mounted) return;
    setState(() {
      if (data != null) data!['permission'] = mode;
    });
  }

  Future<void> _choosePermission() async {
    final mode = permission;
    final chosen = await showBunnySheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 10),
              child: Align(
                alignment: Alignment.centerLeft,
                child: Text(
                  label('权限模式', 'Permission mode'),
                  style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
                ),
              ),
            ),
            for (final item in bunnyPermissionModes)
              ListTile(
                key: Key('bunny.permission.option.$item'),
                leading: Icon(bunnyPermissionIcon(item)),
                title: Text(bunnyPermissionTitle(context, item)),
                subtitle: Text(bunnyPermissionDescription(context, item)),
                trailing: mode == item ? const Icon(Icons.check_rounded) : null,
                onTap: () => Navigator.pop(context, item),
              ),
            const SizedBox(height: 12),
          ],
        ),
      ),
    );
    if (chosen == null || chosen == mode || !mounted) return;
    try {
      await _changePermission(chosen);
    } catch (_) {
      _showError(label('权限设置失败', 'Could not update permission'));
    }
  }

  Widget _heading(String title) => Padding(
    padding: const EdgeInsets.fromLTRB(20, 0, 20, 14),
    child: Align(
      alignment: Alignment.centerLeft,
      child: Text(title, style: Theme.of(context).textTheme.titleLarge?.copyWith(fontWeight: FontWeight.w700)),
    ),
  );

  String roleTitle(String role) => role == 'task' ? label('工作模型', 'Work model') : label('助手模型', 'Assistant model');

  String _modelSummary(String role) => bunnyModelSummary(context, data, role);

  Widget _badge(IconData icon) {
    final colors = Theme.of(context).colorScheme;
    return DecoratedBox(
      decoration: BoxDecoration(color: colors.primaryContainer, borderRadius: BorderRadius.circular(14)),
      child: Padding(
        padding: const EdgeInsets.all(11),
        child: Icon(icon, color: colors.primary, size: 21),
      ),
    );
  }

  Future<void> _models() async {
    FocusManager.instance.primaryFocus?.unfocus();
    final models = (data?['models'] as List? ?? const []).whereType<Map>().toList();
    final choice = await showBunnySheet<String>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (context) => SafeArea(
        child: SingleChildScrollView(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              _heading(label('模型设置', 'Models')),
              for (final role in const ['assistant', 'task'])
                ListTile(
                  key: Key('bunny.models.$role'),
                  leading: _badge(role == 'assistant' ? Icons.chat_bubble_outline_rounded : Icons.work_outline_rounded),
                  title: Text(roleTitle(role)),
                  subtitle: Text(_modelSummary(role), maxLines: 1, overflow: TextOverflow.ellipsis),
                  trailing: const Icon(Icons.chevron_right),
                  enabled: models.isNotEmpty && !busy && !failed && !waiting && !sending,
                  onTap: () => Navigator.pop(context, role),
                ),
              const SizedBox(height: 16),
            ],
          ),
        ),
      ),
    );
    if (!mounted || choice == null) return;
    await _pickModel(choice);
  }

  int _pickerVersion = 0;
  Future<void> _syncPicker(bool visible) async {
    final scope = _scopeEpoch;
    final result = await client.call('subscriptionModels', {'visible': visible});
    if (!mounted || scope != _scopeEpoch) return;
    setState(() {
      _pickerVersion++;
      data = {...?data, for (final key in ['models', 'assistant', 'task']) key: result[key]};
    });
  }

  Future<void> _preferences() async {
    FocusManager.instance.primaryFocus?.unfocus();
    await Navigator.of(context).push(BunnySlideRoute<void>.settings(
      builder: (_) => _BunnyPreferences(home: this),
    ));
  }

  Future<void> _setting(String choice) async {
    if (choice == 'notifications') {
      await Navigator.of(context).push(BunnySlideRoute<void>.settings(
        builder: (_) => BunnyNotificationsPage(channel: widget.notifications ?? NotifyChannel()),
      ));
      return;
    }
    if (choice == 'history') return _openHistory('all', fromSettings: true);
    if (choice == 'mmx') {
      await Navigator.of(context).push(BunnySlideRoute<void>.settings(builder: (_) => const BunnyMmxPage()));
      if (mounted) await _refreshSettings();
      return;
    }
    if (choice == 'providers') return _providers();
    if (choice == 'asr') return _openSettings();
    if (choice == 'theme') return _pickTheme();
  }

  ThemeMode get _themeMode {
    try {
      final container = ProviderScope.containerOf(context, listen: false);
      return container.read(uiThemeModeProvider).value;
    } catch (_) {
      return _localThemeMode;
    }
  }

  String _themeModeLabel(ThemeMode mode) => switch (mode) {
    ThemeMode.light => label('浅色', 'Light'),
    ThemeMode.dark => label('深色', 'Dark'),
    ThemeMode.system => label('跟随系统', 'Follow system'),
  };

  Future<void> _pickTheme() async {
    final current = _themeMode;
    final choice = await showBunnySheet<ThemeMode>(
      context: context,
      useSafeArea: true,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            _heading(label('主题', 'Theme')),
            for (final (mode, icon) in const [
              (ThemeMode.system, Icons.brightness_auto_outlined),
              (ThemeMode.light, Icons.light_mode_outlined),
              (ThemeMode.dark, Icons.dark_mode_outlined),
            ])
              ListTile(
                key: Key('bunny.theme.${mode.name}'),
                leading: Icon(icon),
                title: Text(_themeModeLabel(mode)),
                trailing: current == mode ? Icon(Icons.check_circle_rounded, color: Theme.of(context).colorScheme.primary) : null,
                onTap: () => Navigator.pop(context, mode),
              ),
            const SizedBox(height: 12),
          ],
        ),
      ),
    );
    if (!mounted || choice == null) return;
    await _setThemeMode(choice);
  }

  Future<void> _setThemeMode(ThemeMode mode) async {
    if (mode == _themeMode) return;
    setState(() => _localThemeMode = mode);
    try {
      await ProviderScope.containerOf(context, listen: false).read(settingsProvider.notifier).setThemeMode(mode);
    } catch (_) {
      // Widget tests may mount BunnyHome without a ProviderScope.
    }
  }

  String get _asrSummary {
    final ready = _mmxReady;
    return 'MiniMax ASR · asr-1.0 · ${label(ready ? '已配置' : '未配置', ready ? 'configured' : 'not configured')}';
  }

  Map<String, dynamic>? get _toolState {
    final tools = data?['tools'];
    return tools is Map ? Map<String, dynamic>.from(tools) : null;
  }

  Future<void> _pickModel(String role) async {
    final models = (data?['models'] as List? ?? const [])
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .toList();
    if (models.isEmpty) return;
    final selected = data?[role] is Map
        ? Map<String, dynamic>.from(data![role] as Map)
        : <String, dynamic>{};
    final payload = await showBunnySheet<Map<String, dynamic>>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (_) => BunnyModelSheet(role: role, models: models, selected: selected),
    );
    if (!mounted || payload == null) return;
    await _changeModel(payload);
  }

  Future<void> _changeModel(Map<String, dynamic> payload) async {
    if (busy || failed || waiting || sending) return;
    setState(() => busy = true);
    try {
      await client.call('model', payload);
      if (!mounted) return;
      await _load(reconnect: false);
    } catch (_) {
      if (!mounted) return;
      setState(() => busy = false);
      _showError(label('模型设置失败', 'Could not update model'));
    }
  }

  Future<void> _providers() async {
    final port = _SettingsProviderPort();
    await Navigator.of(context).push(
      BunnySlideRoute<void>.settings(
        builder: (_) => MbotProviderSettingsPage(
          route: <T>({required WidgetBuilder builder}) => BunnySlideRoute<T>.settings(builder: builder),
          port: port,
          allowDefault: false,
          testProvider: (provider, model) async {
            // Saving a provider retires the old endpoint. Resolve only when requested.
            final probe = BunnyClient();
            try {
              await probe.connect();
              if (!mounted) return {'ok': false};
              return await probe.call('test', {'providerId': provider, 'modelId': model});
            } finally {
              probe.close();
            }
          },
        ),
      ),
    );
    await port.settled;
    if (mounted && port.changed) {
      await _refreshSettings();
      if (mounted) await _load();
    }
  }

  Future<void> _openSettings() async {
    if (!mounted) return;
    await Navigator.of(context).push(
      BunnySlideRoute<void>.settings(
        builder: (_) => BunnySettingsPage(settings: settings, tools: _toolState, voiceOnly:true),
      ),
    );
    if (mounted) await _refreshSettings();
  }

  bool _askAnswered(String? askId) {
    if (askId == null) return false;
    for (final row in messages) {
      final ask = row['ask'];
      if ('${row['id']}' == askId && ask is Map && ask['status'] == 'answered') return true;
    }
    return false;
  }

  Future<void> _sendComposer() async {
    final original = draft.text;
    final text = original.trim();
    if (_checkingSelection || text.isEmpty || !ready || waiting || sending || uploading || transcribing) return;
    final picker = _pickerKey.currentState;
    final choice = picker?.selection;
    final quoted = replyQuote;
    final refs = _references;
    final attached = attachment;
    final project = _dispatchProject;
    if (choice != null &&
        (!await _checkSelection(choice) || choice != picker?.selection || draft.text != original ||
            refs != _references || quoted != replyQuote || attached != attachment || project != _dispatchProject)) {
      return;
    }
    final payload = <String, dynamic>{
      'text': text,
      if (widget.taskChat == null && refs.isNotEmpty)
        'taskRefs': [for (final id in refs.keys) {'sessionId': id}],
      if (choice != null) 'selections': choice.wire(),
      if (widget.taskChat == null && _dispatchProject != null) 'dispatchProject': _dispatchProject!['id'],
    };
    if (replyQuote != null) payload['quote'] = replyQuote;
    if (attachment != null) {
      try {
        payload['file'] = attachment!.toSend();
      } on BunnyAttachmentException {
        _showError(label('附件无法发送', 'Could not send attachment'));
        return;
      }
    }
    final chat = widget.taskChat;
    if (chat != null) {
      setState(() => sending = true);
      try {
        final accepted = await chat.send(payload);
        if (!mounted) {
          final fileId = attachment?.localFileId;
          if (!accepted && fileId != null) await localFiles?.release(fileId);
          return;
        }
        if (accepted) {
          _pickerKey.currentState?.clear();
          draft.clear();
          setState(() {
            replyQuote = null;
            attachment = null;
            selectedId = null;
          });
        }
      } finally {
        if (mounted) setState(() => sending = false);
      }
      return;
    }
    await _sendPayload(payload, clearComposer: true, choice: choice);
  }

  Future<void> _sendPayload(Map<String, dynamic> payload, {ComposerSelection? choice, bool clearComposer = false, String? replaceId, bool propagateFailure = false}) async {
    if (!ready || sending || waiting) {
      if (propagateFailure) throw StateError('busy');
      return;
    }
    final text = '${payload['text'] ?? ''}';
    if (text.trim().isEmpty) return;
    FocusManager.instance.primaryFocus?.unfocus();
    final localId = 'local-${++_localSeq}';
    final currentAttachment = attachment;
    final currentQuote = replyQuote;
    final currentRefs = _references;
    final originalProject = _dispatchProject;
    final tail = payload['quote'] == null ? null : messages.reversed.where((m) => m['_pending'] != true && m['_error'] == null).firstOrNull?['id'];
    final optimistic = <String, dynamic>{
      'id': localId,
      'role': 'user',
      'text': text,
      '_pending': true,
      if (payload['taskRefs'] is List) 'taskRefs': payload['taskRefs'],
      if (payload['quote'] is Map) 'quote': payload['quote'],
      if (payload['file'] is Map) 'file': payload['file']['name'],
      if (payload['file'] is Map && currentAttachment?.thumbBase64 != null)
        'fileThumb': currentAttachment!.thumbBase64,
      if (payload['file'] is Map)
        'fileKind': currentAttachment?.localFileId != null
            ? 'reference'
            : currentAttachment?.localOnly == true
                ? 'local'
                : switch (currentAttachment?.kind) {
                    BunnyAttachmentKind.image => 'image',
                    BunnyAttachmentKind.video => 'video',
                    _ => 'file',
                  },
      if (payload['file'] is Map && currentAttachment != null && currentAttachment.sizeKnown)
        'fileSize': currentAttachment.size,
      if (payload['askId'] != null) '_askId': payload['askId'],
    };
    final savedPayload = Map<String, dynamic>.from(payload);
    // Only the in-memory retry copy retains the local scope, never the wire payload.
    _payloads[localId] = {...savedPayload, '_localChoice': ?choice};
    _lastPayload = savedPayload;
    setState(() {
      if (replaceId != null) {
        messages.removeWhere((m) => '${m['id']}' == replaceId && m['_pending'] == false && m['_error'] != null);
      }
      _arrivals.mark(localId);
      _history = null;
      messages.add(optimistic);
      selectedId = null;
      sending = true;
      _updateSteer(null);
      _activity.value = null;
      waiting = true;
      activeRead = false;
      _activeId = null;
      if (clearComposer) {
        _references = {};
        _dispatchProject = null;
        _pickerKey.currentState?.clear();
        draft.clear();
        attachment = null;
        replyQuote = null;
      }
    });
    // Sending explicitly returns to the newest row even when reading history.
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) _jumpToBottom();
    });
    try {
      final filePayload = savedPayload['file'];
      final localRefId = filePayload is Map && filePayload['fileId'] is String
          ? filePayload['fileId'] as String
          : null;
      if (localRefId != null) {
        final referencePicker = localFiles;
        if (referencePicker == null) throw const BunnyAttachmentException('local_file_unavailable');
        await referencePicker.authorize([localRefId]);
        _localTurnAuthorized = true;
      }
      final result = await client.call('send', savedPayload);
      if (!mounted) return;
      final turnId = result['id'] as String?;
      final quote = savedPayload['quote'];
      if (quote is Map && quote['messageId'] is String && tail is String) {
        _quoteLinks.pending = (tail: tail, source: quote['messageId'] as String);
      }
      _activeId = turnId;
      optimistic['_pending'] = true;
      setState(() => sending = false);
      final token = ++generation;
      _progressPace.observe(changed: true);
      _poll(token, turnId);
    } catch (error) {
      if (_localTurnAuthorized) {
        _localTurnAuthorized = false;
        unawaited(localFiles?.revokeTurn() ?? Future<void>.value());
      }
      if (!mounted) return;
      final errorCode = error is BunnyAttachmentException ? error.code : null;
      // A retry must acquire a fresh native grant or transfer ownership again.
      // Do not leave a generic retry bubble for either operation.
      if (propagateFailure) {
        setState(() {
          _history = null;
          messages.removeWhere((row) => row['id'] == localId);
          _payloads.remove(localId);
          if (identical(_lastPayload, savedPayload)) _lastPayload = null;
          sending = false;
          waiting = false;
          _activeId = null;
        });
        if (errorCode == 'permission_expired' || errorCode == 'ask_state_changed') {
          unawaited(_load(reconnect: false));
        }
        rethrow;
      }
      final invalidTask = errorCode == 'task_ref_invalid' || errorCode == 'task_ref_unavailable';
      if (invalidTask || errorCode == 'permission_expired' || errorCode == 'ask_state_changed') {
        setState(() {
          _history = null;
          messages.removeWhere((row) => '${row['id']}' == localId);
          _payloads.remove(localId);
          if (_lastPayload == savedPayload) _lastPayload = null;
          sending = false;
          waiting = false;
          _activeId = null;
          if (clearComposer) {
            if (draft.text.isEmpty) {
              draft.text = text;
              _pickerKey.currentState?.restore(choice);
            }
            attachment ??= currentAttachment;
            replyQuote ??= currentQuote;
            _references = {...currentRefs, ..._references};
            _dispatchProject ??= originalProject;
          }
        });
        _showError(_attachmentError(errorCode!));
        if (!invalidTask) await _load(reconnect: false);
        return;
      }
      optimistic['_pending'] = false;
      final uncertain = errorCode == null && !(error is StateError && error.message == 'offline');
      optimistic['_error'] = uncertain ? 'unknown' : 'send_failed';
      if (errorCode != null) optimistic['failure'] = errorCode;
      if (uncertain || savedPayload['askId'] != null || savedPayload['dispatchProject'] != null) {
        optimistic['recovery'] = 'reconcile';
      }
      _payloads[localId] = {...savedPayload, '_localChoice': ?choice};
      setState(() {
        sending = false;
        waiting = false;
        _activeId = null;
        if (clearComposer && !uncertain) {
          if (draft.text.isEmpty) {
            draft.text = text;
            _pickerKey.currentState?.restore(choice);
          }
          attachment ??= currentAttachment;
          replyQuote ??= currentQuote;
          _references = {...currentRefs, ..._references};
          _dispatchProject ??= originalProject;
        }
      });
      if (uncertain) {
        _showError(label('提交结果未知，请先核对会话，避免重复操作', 'Check history before sending again'));
      } else if (errorCode != null) {
        _showError(errorCode == 'selection_changed' ? reselectMessage : _attachmentError(errorCode));
      } else {
        _showError(label('发送失败，已保留输入', 'Could not send; input kept'));
      }
    }
  }

  Map<String, dynamic> _payloadForRow(BunnyData row) {
    final id = '${row['id']}';
    Map<String, dynamic>? payload;
    if (row['_error'] != null && _payloads[id] != null) {
      payload = Map<String, dynamic>.from(_payloads[id]!);
    } else {
      payload = <String, dynamic>{'text': '${row['text'] ?? ''}'};
      final quote = row['quote'];
      if (quote is Map && row['quoteDeleted'] != true) {
        payload['quote'] = {'role': quote['role'], 'text': quote['text'],
          'messageId': ?_quoteLinks.source(quote, id)};
      }
      if (row['taskRefs'] case final List refs) {
        payload['taskRefs'] = [for (final ref in refs.whereType<Map>()) {'sessionId': ref['sessionId']}];
      }
      if (row['dispatchProject'] is String) payload['dispatchProject'] = row['dispatchProject'];
    }
    final askId = payload['askId'];
    if (askId != null && (_askAnswered('$askId') || (row['ask'] is Map && (row['ask'] as Map)['status'] == 'answered'))) {
      payload.remove('askId');
      payload.remove('permission');
    }
    return payload;
  }

  void _retry(BunnyData row) async {
    if (row['permissionDecision'] == true || _payloads['${row['id']}']?['permission'] != null) return;
    if (sending || waiting || !ready) return;
    if (!chatRecovery(row, label).retry) return;
    final payload = _payloadForRow(row);
    if (payload['permission'] != null || payload['askId'] != null || payload['file'] != null) return;
    final choice = payload.remove('_localChoice') as ComposerSelection?;
    if (choice != null && (!await _checkSelection(choice) ||
        _payloads['${row['id']}']?['_localChoice'] != choice)) {
      return;
    }
    final clear = _references.isEmpty && choice != null && choice == _pickerKey.currentState?.selection &&
        draft.text.trim() == payload['text'] && attachment == null && replyQuote == payload['quote'] && _dispatchProject == null;
    await _sendPayload(payload, replaceId: '${row['id']}', choice: choice, clearComposer: clear);
  }

  Future<Map<String,dynamic>> _browserCall(String action,[Map<String,dynamic>? body]) async {
    if (!mounted) throw StateError('closed');
    if (action == 'browserMainStop') {
      await _stop();
    } else if (action == 'browserMainResume') {
      if (!ready || sending || waiting) throw StateError('busy');
      await _sendPayload({'text':body!['text']}, propagateFailure:true);
    } else if (action == 'browserMainCancel') {
      _mainApprovalEpoch++;
      // Close the stale card without starting a separate model turn.
      for (final row in messages.toList().reversed) {
        final ask = row['ask'];
        if (ask is! Map || ask['status'] != 'pending') continue;
        final p = ask['permission'];
        if (p is! Map || p['action'] != 'browser') continue;
        await client.call('skip', {'askId': row['id']});
        if (!mounted) throw StateError('closed');
        setState(() {
          _history = null;
          row['ask'] = {...ask, 'status': 'skipped'};
        });
      }
    } else {
      return _taskCall(action,body);
    }
    return {};
  }

  Future<void> _stop() async {
    final id = _activeId;
    if (id == null) return;
    try {
      _mainApprovalEpoch++;
      await client.call('stop', {'id': id});
    } catch (_) {
      _showError(label('停止失败', 'Could not stop'));
    }
  }

  Future<void> _skipAsk(String id) async {
    if (_skipping.contains(id) || sending || waiting) return;
    _skipping.add(id);
    try {
      await client.call('skip', {'askId': id});
      if (mounted) await _load(reconnect: false);
    } on BunnyAttachmentException catch (error) {
      if (error.code == 'permission_expired' || error.code == 'ask_state_changed') {
        _showError(_attachmentError(error.code));
        if (mounted) await _load(reconnect: false);
      } else {
        _showError(label('跳过失败', 'Could not skip'));
      }
    } catch (_) {
      _showError(label('跳过失败', 'Could not skip'));
    } finally {
      _skipping.remove(id);
    }
  }

  Future<void> _answerAsk(String id, String text) async {
    if (sending || waiting || !ready) return;
    await _sendPayload({'text': text, 'askId': id});
  }

  Future<void> _answerPermission(String id, String decision, BunnyData permission, {String? automaticMode}) async {
    final result = await ApprovalLedger.shared.decide(client.call, 'send', {
      'text': decision == 'allow' ? label('允许', 'Allow') : label('拒绝', 'Deny'),
      'askId': id,
      'permission': permission,
      'acknowledge': true,
      'automaticMode': ?automaticMode,
    }, {'requestId': permission['requestId'], 'askId': id});
    if (result['outcome'] == 'expired') {
      if (mounted) {
        _showError(_attachmentError('permission_expired'));
        unawaited(_load(reconnect: false));
      }
      if (automaticMode != null) throw StateError('permission_expired');
      return;
    }
    if (!mounted) return;
    setState(() {
      _history = null;
      for (final row in messages.where((m) => m['id'] == id)) {
        final ask = row['ask'];
        if (ask is Map && ask['permission']?['requestId'] == permission['requestId']) {
          row['ask'] = {
            ...ask,
            'status': 'answered',
            'permission': {...ask['permission'] as Map, 'decision': result['decision'], 'outcome': result['outcome']},
          };
        }
      }
      _updateSteer(null);
      _activity.value = null;
      waiting = true;
      _activeId ??= result['id'] as String?;
    });
    _poll(++generation, _activeId);
  }

  Widget _mainApproval(BunnyData row) => BunnyAskCard(
    messageId: '${row['id']}',
    panel: true,
    ask: Map<String, dynamic>.from(row['ask'] as Map),
    onSkip: _skipAsk,
    onAnswer: _answerAsk,
    onPermissionDecision: _answerPermission,
  );

  Map<String, dynamic>? _assistantModelEntry() {
    final selected = data?['assistant'];
    if (selected is! Map) return null;
    final models = data?['models'];
    if (models is! List) return null;
    for (final entry in models) {
      if (entry is Map &&
          entry['providerId'] == selected['providerId'] &&
          entry['modelId'] == selected['modelId']) {
        return Map<String, dynamic>.from(entry);
      }
    }
    return null;
  }

  String _attachmentError(String code) {
    if (code == 'task_ref_invalid' || code == 'task_ref_unavailable') {
      return label('引用任务不可用，请检查所属项目或重新选择', 'Task unavailable. Check the project or select again.');
    }
    if (code == 'context_window_too_small') {
      return label(
        '当前内容超出模型上下文窗口，请精简内容、减少附件或切换更大窗口的模型',
        'Request exceeds the model context window; shorten the chat, attach less, or choose a larger model',
      );
    }
    if (code == 'permission_expired') return label('审批已过期，请重新申请', 'Approval expired; request again');
    if (code == 'ask_state_changed') return label('请求状态已变化，请按最新卡片操作', 'Request changed; use the latest card');
    if (code == 'file_too_large') return label('文件过大', 'File is too large');
    if (code == 'camera_unavailable') {
      return label('无法打开相机，请检查相机应用和权限，或从相册选择。', 'Camera unavailable. Check access or choose a gallery image.');
    }
    if (code == 'invalid_image') return label('仅支持 JPG/PNG/GIF/WEBP 图片', 'Only JPG/PNG/GIF/WEBP images are supported');
    if (code == 'invalid_video') return label('仅支持 MP4/MOV/AVI/MKV 视频', 'Only MP4/MOV/AVI/MKV videos are supported');
    if (code == 'invalid_file') return label('文件无效', 'Invalid file');
    if (code == 'unsupported_file' || code == 'unsupported_model') {
      return label('当前模型不支持此文件类型', 'This model does not support this file type');
    }
    if (code == 'unsupported_protocol') {
      return label('当前模型协议不支持视频引用', 'This model protocol does not support video references');
    }
    if (code == 'request_too_large') {
      return label('请求超出大小预算，请精简内容或附件', 'Request exceeds the size budget; shorten the chat or attachment');
    }
    if (code == 'local_file_revoked') {
      return label('文件授权已失效，请重新选择文件', 'File access expired; choose the file again');
    }
    if (code == 'not_seekable') {
      return label('该文件不支持随机读取，请改选本地文件', 'This file cannot be read randomly; choose a local file');
    }
    if (code == 'size_unknown') {
      return label('无法获取文件大小，请改选其他文件', 'Could not determine the file size; choose another file');
    }
    if (code == 'insufficient_space') {
      return label('存储空间不足，请清理空间后重试', 'Not enough storage space');
    }
    if (code == 'local_file_unavailable' || code == 'invalid_selection' || code == 'unavailable') {
      return label('文件不可用，请重新选择', 'File unavailable; choose again');
    }
    if (code == 'local_budget_exceeded') {
      return label('本次读取已达上限，请在新回合继续', 'Read limit reached for this turn');
    }
    if (code.startsWith('zip_') || code == 'invalid_zip' || code == 'invalid_entry' ||
        code == 'entry_not_found' || code == 'ambiguous_entry') {
      return label('压缩包格式不受支持或已损坏', 'Unsupported or damaged archive');
    }
    if (code == 'unsupported_provider') {
      return label('当前模型不支持视频上传', 'This model does not support video upload');
    }
    if (code == 'video_upload_failed' || code.startsWith('upload_')) {
      return label('视频上传失败', 'Video upload failed');
    }
    return label('附件添加失败', 'Could not attach file');
  }

  BunnyData? _dispatchProject;

  Future<void> _chooseDispatchProject() async {
    final l = context.l10n;
    try {
      final data = await _taskCall('spaces', {'op': 'list'});
      if (!mounted) return;
      final projects = (data['spaces'] as List).whereType<BunnyData>().where((s) => s['name'] != '内部空间');
      final choice = await showBunnySheet<BunnyData>(
        context: context,
        isScrollControlled: true,
        useSafeArea: true,
        builder: (c) => SafeArea(child: ListView(shrinkWrap: true, children: [
          ListTile(title: Text(l.bunnyNavPick), subtitle: Text(l.bunnyNavPickHint)),
          if (projects.isEmpty) ListTile(title: Text(l.bunnyNavNoProjects)),
          for (final item in projects)
            ListTile(
              leading: const Icon(Icons.folder_copy_outlined),
              title: Text(item['name']),
              selected: _dispatchProject?['id'] == item['id'],
              onTap: () => Navigator.pop(c, item),
            ),
        ])),
      );
      if (mounted && choice != null) setState(() => _dispatchProject = choice);
    } catch (_) {
      if (mounted) _showError(l.bunnySpaceFailure);
    }
  }

  Future<void> _attachMenu() async {
    if (!ready || waiting || sending || uploading || transcribing) return;
    var camera = false, project = false;
    String? selectionKind;
    _pickerKey.currentState?.close();
    final kind = await showBunnySheet<BunnyAttachmentKind>(
      context: context,
      isScrollControlled: true,
      useSafeArea: true,
      builder: (context) => SafeArea(
        child: ListView(
          shrinkWrap: true,
          children: [
            _heading(label('添加附件', 'Attach')),
            Wrap(children: [
              for (final kind in ['skill', 'plugin'])
                TextButton.icon(
                  key: Key('bunny.attach.$kind'),
                  icon: Icon(kind == 'skill' ? Icons.bolt_outlined : Icons.extension_outlined),
                  label: Text(kind == 'skill' ? label('技能', 'Skills') : label('插件', 'Plugins')),
                  onPressed: () {
                    selectionKind = kind;
                    Navigator.pop(context);
                  },
                ),
            ]),
            if (widget.taskChat == null)
              ListTile(
                key: const Key('bunny.attach.project'),
                leading: _badge(Icons.folder_copy_outlined),
                title: Text(context.l10n.bunnyNavPick),
                onTap: () {
                  project = true;
                  Navigator.pop(context);
                },
              ),
            if (Platform.isAndroid || Platform.isIOS || widget.picker != null)
              ListTile(
                key: const Key('bunny.attach.camera'),
                leading: _badge(Icons.photo_camera_outlined),
                title: Text(label('拍照', 'Take photo')),
                onTap: () {
                  camera = true;
                  Navigator.pop(context, BunnyAttachmentKind.image);
                },
              ),
            ListTile(
              key: const Key('bunny.attach.image'),
              leading: _badge(Icons.image_outlined),
              title: Text(label('图片', 'Image')),
              subtitle: Text(label('JPG/PNG/GIF/WEBP，最大 10MB', 'JPG/PNG/GIF/WEBP, up to 10MB')),
              onTap: () => Navigator.pop(context, BunnyAttachmentKind.image),
            ),
            ListTile(
              key: const Key('bunny.attach.video'),
              leading: _badge(Icons.video_library_outlined),
              title: Text(label('视频', 'Video')),
              subtitle: Text(label('MP4/MOV/AVI/MKV', 'MP4/MOV/AVI/MKV')),
              onTap: () => Navigator.pop(context, BunnyAttachmentKind.video),
            ),
            ListTile(
              key: const Key('bunny.attach.file'),
              leading: _badge(Icons.attach_file_rounded),
              title: Text(label('文件', 'File')),
              subtitle: Text(label('任意文件；由助手按需读取内容', 'Any file; read on demand by the assistant')),
              onTap: () => Navigator.pop(context, BunnyAttachmentKind.file),
            ),
            const SizedBox(height: 12),
          ],
        ),
      ),
    );
    if (mounted && selectionKind != null) await _pickerKey.currentState?.open(selectionKind!);
    if (mounted && project) return _chooseDispatchProject();
    if (kind != null && mounted) await _pickAttachment(kind, camera: camera);
  }

  Future<void> _pickAttachment(BunnyAttachmentKind kind, {bool camera = false}) async {
    if (!ready || waiting || sending || uploading || transcribing) return;
    setState(() => uploading = true);
    try {
      if (kind == BunnyAttachmentKind.file && localFiles != null) {
        final local = await localFiles!.pickFile();
        if (local == null) {
          if (mounted) setState(() => uploading = false);
          return;
        }
        if (!mounted) {
          final id = local.localFileId;
          if (id != null) await localFiles!.release(id);
          return;
        }
        final previous = attachment;
        if (previous?.localFileId != null) await localFiles!.release(previous!.localFileId!);
        if (!mounted) {
          final id = local.localFileId;
          if (id != null) await localFiles!.release(id);
          return;
        }
        setState(() {
          attachment = local;
          uploading = false;
        });
        return;
      }
      BunnyAttachment? picked;
      if (kind == BunnyAttachmentKind.image) {
        picked = await picker.pickImage(camera: camera);
      } else if (kind == BunnyAttachmentKind.video) {
        picked = await picker.pickVideo();
      } else {
        picked = await picker.pickFile();
      }
      if (picked == null) {
        if (mounted) setState(() => uploading = false);
        return;
      }
      if (picked.kind == BunnyAttachmentKind.image &&
          !picked.localOnly &&
          picked.thumb == null &&
          picked.bytes != null) {
        picked = picked.withThumb(await bunnyMakeThumbnail(picked.bytes!));
      }
      if (picked.kind == BunnyAttachmentKind.video && picked.bytes == null && picked.ref == null) {
        final model = data?['assistant'];
        final providerId = model is Map ? model['providerId'] as String? : null;
        final modelId = model is Map ? model['modelId'] as String? : null;
        final modelEntry = _assistantModelEntry();
        final format = modelEntry?['apiFormat'];
        final rawInputs = modelEntry?['inputs'];
        final inputs = rawInputs is List ? rawInputs.whereType<String>().toSet() : null;
        if (inputs != null && !inputs.contains('video')) {
          throw const BunnyAttachmentException('unsupported_model');
        }
        if (format != 'anthropic-messages') {
          // Only anthropic-messages accepts mm_file:// references. Other
          // protocols may inline a small video when the model accepts video.
          if (picked.size <= bunnyVideoInlineFallbackBytes) {
            final path = picked.path;
            if (path == null) throw const BunnyAttachmentException('invalid_video');
            final bytes = await (widget.readFile?.call(path) ?? File(path).readAsBytes());
            picked = picked.withBytes(bytes);
          } else {
            throw const BunnyAttachmentException('unsupported_protocol');
          }
        } else {
          String? ref;
          try {
            final path = picked.path;
            if (path == null) throw const BunnyAttachmentException('invalid_video');
            ref = await uploader.upload(
              path: path,
              name: picked.name,
              mime: picked.mime,
              providerId: providerId,
              modelId: modelId,
            );
          } catch (_) {
            if (picked.size <= bunnyVideoInlineFallbackBytes) {
              final path = picked.path;
              if (path == null) rethrow;
              final bytes = await (widget.readFile?.call(path) ?? File(path).readAsBytes());
              picked = picked.withBytes(bytes);
            } else {
              throw const BunnyAttachmentException('video_upload_failed');
            }
          }
          if (ref != null) picked = picked.withRef(ref);
        }
      }
      if (picked.localOnly) {
        final assetId = await client.uploadAttachment(picked);
        picked = picked.withAssetId(assetId);
      }
      if (!mounted) {
        if (picked.localFileId != null) await localFiles?.release(picked.localFileId!);
        return;
      }
      final replaced = attachment;
      if (replaced?.localFileId != null) {
        await localFiles?.release(replaced!.localFileId!);
      }
      if (!mounted) {
        if (picked.localFileId != null) await localFiles?.release(picked.localFileId!);
        return;
      }
      setState(() {
        attachment = picked;
        uploading = false;
      });
    } on BunnyAttachmentException catch (error) {
      if (!mounted) return;
      setState(() => uploading = false);
      _showError(_attachmentError(error.code));
    } catch (_) {
      if (!mounted) return;
      setState(() => uploading = false);
      _showError(label('附件添加失败', 'Could not attach file'));
    }
  }

  Future<void> _mic() async {
    if (transcribing || uploading) return;
    if (recording) {
      setState(() => recording = false);
      try {
        final bytes = await voice.stop();
        if (bytes == null || bytes.isEmpty) {
          _showError(label('没有录到声音', 'No audio recorded'));
          return;
        }
        if (!_mmxReady) {
          _showError(label('请先配置 MMX CLI 与语音输入', 'Configure MMX CLI and voice input first'));
          return;
        }
        setState(() => transcribing = true);
        final text = await BunnyMmx.transcribe(bytes);
        if (!mounted) return;
        final current = draft.text;
        final selection = draft.selection;
        if (current.isEmpty) {
          draft.text = text;
        } else {
          final at = selection.isValid ? selection.end.clamp(0, current.length) : current.length;
          final prefix = current.substring(0, at);
          final suffix = current.substring(at);
          final glue = prefix.isEmpty || prefix.endsWith(' ') || prefix.endsWith('\n') ? '' : ' ';
          draft.value = TextEditingValue(
            text: '$prefix$glue$text$suffix',
            selection: TextSelection.collapsed(offset: prefix.length + glue.length + text.length),
          );
        }
        setState(() => transcribing = false);
      } catch (_) {
        if (mounted) {
          setState(() => transcribing = false);
          _showError(label('语音转写失败', 'Transcription failed'));
        }
      }
      return;
    }
    if (!_showMic || !_mmxReady) return;
    try {
      final permission = await voice.requestPermission();
      if (permission != VoicePermission.granted) {
        _showError(label('需要麦克风权限', 'Microphone permission needed'));
        return;
      }
      await voice.startRecorder(maxSeconds: 120);
      if (mounted) setState(() => recording = true);
    } catch (_) {
      if (mounted) _showError(label('无法开始录音', 'Could not start recording'));
    }
  }

  Future<Map<String, dynamic>> _filesCall(String action, [Map<String, dynamic>? body]) =>
      client.call(action, body);

  Future<Map<String, dynamic>> _taskCall(String action, [Map<String, dynamic>? body]) async {
    final stopping = action == 'task/stop' ? (body?['sessionId']) : null;
    if (stopping is String) _stoppingWorkers.add(stopping);
    final BunnyData result;
    try {
      final owner = _scopeEpoch;
      result = action == 'task' ? await _read(action, body) : await client.call(action, body);
      if (action == 'task' && (!mounted || owner != _scopeEpoch)) throw const HttpException('Stale task read');
    } on BunnyTaskException catch (error) {
      final id = body?['sessionId'];
      if (mounted && action == 'task' && id is String && error.code == 'bunny_task_not_found') {
        _rememberTitles({id: label('任务已失效', 'Task unavailable')});
      }
      rethrow;
    } finally {
      if (stopping is String) {
        _stoppingWorkers.remove(stopping);
        if(mounted) {
          for(final e in _taskRequests.where((e)=>e.task.sessionId==stopping)) {
            _rememberAttempt(ApprovalLedger.shared.keyFor(e.request.requestId));
          }
          unawaited(_refreshTaskInbox());
        }
      }
    }
    // A task opened from the workbench can reach an approval while the
    // previous idle inbox is still backed off. Re-read its authoritative
    // entry once. Never grant from a timeline event or a detail snapshot.
    if (_foreground && action == 'task' && result['task'] is Map) {
      final pending = result['task']['pendingRequest'];
      if (pending is Map && pending['kind'] == 'permission' && pending['status'] == 'pending' &&
          pending['requestId'] is String && pending['requestId'] != _lastDetailRequest && !_taskInboxFetching &&
          !_handledTaskRequests.contains(pending['requestId']) &&
          !_taskRequests.any((entry) => entry.request.requestId == pending['requestId'])) {
        _lastDetailRequest = pending['requestId'] as String;
        _workersActive = true;
        unawaited(_refreshTaskInbox());
      }
    }
    if (mounted && (action == 'task' || action == 'tasks')) {
      final rows = action == 'tasks' ? result['tasks'] : [result['task']];
      if (rows is List) {
        _rememberTitles({
          for (final row in rows.whereType<Map>())
            if (row['sessionId'] is String && row['title'] is String && row['title'] != '')
              row['sessionId'] as String: row['title'] as String,
        });
      }
    }
    return result;
  }

  void _closeSidebar() {
    final scaffold = _scaffoldKey.currentState;
    if (scaffold != null && scaffold.isDrawerOpen) scaffold.closeDrawer();
  }

  void _openSidebar() {
    if (data == null || failed) return;
    _scaffoldKey.currentState?.openDrawer();
  }

  Future<void> _openTaskFromSidebar(BunnyTaskModel task) async {
    _closeSidebar();
    await _openTaskDetail(task.sessionId, summary: task);
  }

  Future<void> _openTaskFromLink(String taskId, {BunnyTaskModel? summary}) async {
    if (data == null || failed) return;
    if (bunnyTaskLinkTarget('#bunny/task/$taskId') == null) return;
    await _openTaskDetail(taskId, summary: summary);
  }

  Future<void> _openTaskDetail(String sessionId, {BunnyTaskModel? summary, String? focusRequest}) async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => BunnyTaskDetailPage(
          onQuoteTask: widget.taskChat == null ? quoteTask : widget.taskChat?.onQuoteTask,
          onLocateMessage: widget.taskChat == null ? locateMessage : widget.taskChat?.onLocateMainMessage,
          call: _taskCall,
          sessionId: sessionId,
          initialSummary: summary,
          focusRequest: focusRequest,
          client: client,
          picker: widget.picker,
          catalog: {'models': data?['models'], 'permission': permission, 'assistant': data?['task']},
          changePermission: _changePermission,
          settings: settings,
        ),
      ),
    );
    if (!mounted || widget.taskChat != null) return;
    await _reloadMessages();
  }

  Future<void> _showSky() async {
    if (mounted && widget.taskChat == null && !await DuplexHost.openIfSelected(client.call) && mounted) await skydive.open();
  }

  void _openSkydive() {
    _closeSidebar();
    Navigator.push(context, BunnySlideRoute<void>(builder: (_) => BunnySkyLaunch(
      open: _showSky,
      settings: (c) => Navigator.push(c, BunnySlideRoute<void>.settings(
        builder: (_) => _BunnyPreferences(home: this, pane: _Pane.sky),
      )),
    )));
  }

  Future<void> _openPlugins() async {
    _closeSidebar();
    await Navigator.push(context,BunnySlideRoute<void>(builder:(_)=>mobileMarket(MobileAdmin(_taskCall))));
  }

  Future<void> _openSpaces([String? focusId, bool create = false, bool files = false]) async {
    _closeSidebar();
    await Navigator.of(context).push(BunnySlideRoute<void>(builder: (_) => BunnySpacesPage(
      onQuoteTask: quoteTask,
      onLocateMessage: locateMessage,
      focusId: focusId, createOnOpen: create, filesOnly: files,
      call: _taskCall,
      openTask: (id) => _openTaskFromLink(id),
      openFile: (id) async {
        await Navigator.of(context).push(BunnySlideRoute<void>(builder: (_) =>
          BunnyFileViewerPage(call: _filesCall, fileId: id, mirror: mirror,
            onChanged: _reloadMessages, onOpenTask: (taskId) => _openTaskFromLink(taskId))));
      },
    )));
    if (mounted) await _reloadMessages();
    if(mounted) await _sidebarKey.currentState?.reload();
  }

  Future<void> _openNotes({bool fromSettings = false}) async {
    _closeSidebar();
    await Navigator.of(context).push(BunnySlideRoute<void>(fromRight: fromSettings, builder: (_) => BunnyNotesPage(call: _taskCall)));
    if (mounted) await _reloadMessages();
  }

  Future<void> _openSchedules([String? focusId]) async {
    _closeSidebar();
    final create = await Navigator.of(context).push(BunnySlideRoute<bool>(builder: (_) => BunnySchedulesPage(
      call: _taskCall, openTask: (id) => _openTaskFromLink(id), focusId: focusId,
    )));
    if (!mounted) return;
    if (create == true) {
      _draftFocus.requestFocus();
      ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(label(
        '告诉 Bunny 何时做什么，例如「每天早上九点整理科技新闻并向我汇报」',
        'Tell Bunny what to do and when, e.g. “Summarize tech news every day at 9 AM.”',
      ))));
    }
    unawaited(_refreshTaskInbox());
  }

  Future<void> _openLibraryFromSidebar() async {
    _closeSidebar();
    await _openLibrary();
  }

  Future<void> _openLibrary() async {
    await Navigator.of(context).push(
      BunnySlideRoute<void>(builder: (_) => BunnyDeliverablesPage(call: _filesCall, onWorkspace: () => _openSpaces(null, false, true), mirror: mirror, onOpenTask: (taskId) => _openTaskFromLink(taskId))),
    );
    if (mounted) await _reloadMessages();
  }

  Future<void> _openHistory(String scope, {bool fromSettings = false}) async {
    await Navigator.of(context).push(BunnySlideRoute<void>(fromRight: fromSettings, builder: (_) => scope == 'all'
      ? BunnyHistoryHub(call: _taskCall, settings: settings, onDeleted: _afterCleanup, openNotes: () => _openNotes(fromSettings: fromSettings))
      : BunnyHistoryPage(
      outsideOnly: true,
      call: _taskCall,
      initialScope: scope,
      openNotes: () => _openNotes(fromSettings: fromSettings),
      onDeleted: _afterCleanup,
    )));
  }

  void _resetReferences({bool sessionChanged = false}) {
    _cancelLocation();
    _expandedFiles.clear();
    _expandedReplies.clear();
    _expandedOutgoing.clear();
    _rowCache.clear();
    _pivot = null;
    _titles.value = {};
    _references = {};
    _unread.clear();
    _quoteLinks.clear(sessionChanged: sessionChanged);
    replyQuote = null;
  }

  Future<void> _afterCleanup() async {
    if (!mounted) return;
    _resetReferences();
    _pastCursors.clear();
    // Older pages would otherwise reintroduce a deleted message on merge.
    setState(() {
      messages = [];
      nextCursor = null;
      loadingOlder = false;
      replyQuote = null;
      selectedId = null;
      _payloads.clear();
      _lastPayload = null;
    });
    await _reloadMessages();
    if (mounted) await _sidebarKey.currentState?.reload();
  }

  Future<void> _reloadMessages() async {
    if (!mounted || sending) return;
    await _load(reconnect: false);
  }

  Future<void> _openCardFile(BunnyFileEntry file) async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => BunnyFileViewerPage(call: _filesCall, fileId: file.id, mirror: mirror, onChanged: _reloadMessages, onOpenTask: (taskId) => _openTaskFromLink(taskId)),
      ),
    );
    if (mounted) await _reloadMessages();
  }

  Future<void> _renameCardFile(BunnyFileEntry file) async {
    if (await showBunnyRenameFileDialog(context, _filesCall, file, onConflict: _reloadMessages) && mounted) {
      await _reloadMessages();
    }
  }

  Future<void> _moveCardFile(BunnyFileEntry file) async {
    if (await showBunnyMoveFileDialog(context, _filesCall, file, onConflict: _reloadMessages) && mounted) {
      await _reloadMessages();
    }
  }

  Future<void> _deleteCardFile(BunnyFileEntry file) async {
    if (await deleteBunnyFile(context, _filesCall, file, onConflict: _reloadMessages, mirror: mirror) && mounted) {
      await _reloadMessages();
    }
  }

  void _select(BunnyData row) {
    final id = '${row['id']}';
    if (selectedId == id) return;
    setState(() => selectedId = id);
    final time = row['createdAtMs'];
    if (time is int && time > 0) widget.taskChat?.showTime(time);
  }

  Future<void> _copy(BunnyData row) async {
    await Clipboard.setData(ClipboardData(text: '${row['text'] ?? ''}'));
    if (!mounted) return;
    final copied = lookupL10n(Localizations.localeOf(context)).commonCopied;
    _showError(copied);
  }

  void _reply(BunnyData row) {
    final text = '${row['text'] ?? ''}';
    if (text.isEmpty) return;
    setState(() {
      final id = widget.taskChat == null ? row['id'] : row['messageId'];
      replyQuote = {'role': '${row['role']}', 'text': text,
        if (id is String && id.isNotEmpty && !id.startsWith('local-') &&
            row['_stream'] != true && row['_pending'] != true && row['_error'] == null) 'messageId': id,
      };
      selectedId = null;
    });
  }

  Future<void> _freshSegment() async {
    final l = lookupL10n(Localizations.localeOf(context));
    try {
      final state = await _taskCall('spaces', {'op':'list'});
      if (!mounted) return;
      final ok = await showDialog<bool>(context: context, builder: (ctx) => AlertDialog(
        title: Text(l.bunnyChiefFresh),
        content: Text(l.bunnyChiefFreshHint),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx), child: Text(l.bunnySpaceCancel)),
          FilledButton(onPressed: () => Navigator.pop(ctx, true), child: Text(l.bunnyChiefFresh)),
        ],
      ));
      if (!mounted || ok != true) return;
      await _taskCall('spaces', {'op':'fresh','id':state['selected'],'revision':state['revision']});
      if (mounted) {
        setState(() {
          _segment++;
          _references = {};
          _dispatchProject = null;
        });
        _pickerKey.currentState?.clear();
      }
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(l.bunnyChiefSaved)));
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(l.bunnySpaceFailure)));
    }
  }

  Future<void> _bubbleMenu(BunnyData row) async {
    final l = lookupL10n(Localizations.localeOf(context));
    final action = await showBunnySheet<String>(
      context: context,
      builder: (context) => SafeArea(
        child: Column(
          mainAxisSize: MainAxisSize.min,
          children: [
            if (widget.taskChat == null && row['_pending'] != true) ...[
              Wrap(children: [
                for (final emoji in ['👍','👎','❤️','🎉','👀'])
                  IconButton(onPressed: () => Navigator.pop(context, emoji), icon: Text(emoji)),
              ]),
              if (row['file'] is String)
                ListTile(title: Text(l.bunnyChiefCaption), onTap: () => Navigator.pop(context, 'caption')),
            ],
            ListTile(
              key: Key('bunny.menu.copy.${row['id']}'),
              leading: const Icon(Icons.copy_rounded),
              title: Text(label('复制', 'Copy')),
              onTap: () => Navigator.pop(context, 'copy'),
            ),
            ListTile(
              key: Key('bunny.menu.reply.${row['id']}'),
              leading: const Icon(Icons.reply_rounded),
              title: Text(label('回复', 'Reply')),
              onTap: () => Navigator.pop(context, 'reply'),
            ),
            const SizedBox(height: 10),
          ],
        ),
      ),
    );
    if (!mounted) return;
    if (action != null && action != 'copy' && action != 'reply') {
      final caption = action == 'caption';
      String? value = row['reaction'] == action ? '' : action;
      if (caption) {
        var text = row['caption'] as String? ?? '';
        value = await showDialog<String>(context: context, builder: (ctx) => AlertDialog(
          title: Text(l.bunnyChiefCaption),
          content: TextFormField(initialValue: text, maxLength: 180, onChanged: (v) => text = v),
          actions: [TextButton(onPressed: () => Navigator.pop(ctx, text.trim()), child: Text(l.bunnyChiefSave))],
        ));
      }
      if (value == null || !mounted) return;
      try {
        final field = caption ? 'caption' : 'reaction';
        final saved = await _taskCall('recall', {'op': field, 'id': row['id'], 'value': value});
        if (!mounted || saved['ok'] != true) return;
        // State only carries the latest page. Patch the loaded row, including
        // an older page, without reviving a row removed during the request.
        final index = messages.indexWhere((item) => item['id'] == row['id']);
        if (index < 0) return;
        final updated = BunnyData.of(messages[index]);
        if (value.isEmpty) {
          updated.remove(field);
        } else {
          updated[field] = value;
        }
        setState(() => messages = List<BunnyData>.of(messages)..[index] = updated);
      } catch (_) {
        if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(l.bunnySpaceFailure)));
      }
    }
    if (action == 'copy') await _copy(row);
    if (action == 'reply') _reply(row);
  }

  List<BunnyFileEntry> _fileEntries(BunnyData row) {
    final raw = row['files'];
    final out = <BunnyFileEntry>[];
    final seen = <String>{};
    if (raw is List) {
      for (final item in raw) {
        if (item is Map) {
          try {
            final file = BunnyFileEntry.fromMap(Map<String, dynamic>.from(item));
            if (item['id'] is String && file.id.isNotEmpty && seen.add(file.id)) out.add(file);
          } catch (_) {}
        }
      }
    }
    return out;
  }

  Widget _timeSeparator(BuildContext context, BunnyTimeMark mark) {
    final colors = Theme.of(context).colorScheme;
    return Padding(
      key: Key('bunny.time.${mark.id}'),
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Center(
        child: DecoratedBox(
          decoration: BoxDecoration(
            color: colors.surfaceContainerLow.withValues(alpha: .72),
            borderRadius: BorderRadius.circular(999),
            border: Border.all(color: bunnyGlassHairline(context), width: .5),
          ),
          child: Padding(
            padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 3),
            child: Text(
              bunnyFormatTimeMark(context, mark),
              textAlign: TextAlign.center,
              style: TextStyle(fontSize: 11.5, fontWeight: FontWeight.w500, color: colors.onSurfaceVariant),
            ),
          ),
        ),
      ),
    );
  }

  Widget _actions(BunnyData row) {
    final id = '${row['id']}';
    final compact = TextButton.styleFrom(
      visualDensity: VisualDensity.compact,
      padding: const EdgeInsets.symmetric(horizontal: 8),
      minimumSize: const Size(0, 32),
      tapTargetSize: MaterialTapTargetSize.shrinkWrap,
    );
    final created = bunnyMessageCreatedAtMs(row);
    final fullTime = created == null ? null : bunnyFormatFullTime(context, created);
    return Padding(
      padding: const EdgeInsets.only(top: 4),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          TextButton.icon(
            key: Key('bunny.copy.$id'),
            style: compact,
            onPressed: () => _copy(row),
            icon: const Icon(Icons.copy_rounded, size: 15),
            label: Text(label('复制', 'Copy')),
          ),
          const SizedBox(width: 2),
          TextButton.icon(
            key: Key('bunny.reply.$id'),
            style: compact,
            onPressed: () => _reply(row),
            icon: const Icon(Icons.reply_rounded, size: 15),
            label: Text(label('回复', 'Reply')),
          ),
          if (fullTime != null) ...[
            const SizedBox(width: 8),
            Flexible(
              child: Text(
                fullTime,
                key: Key('bunny.fulltime.$id'),
                textAlign: TextAlign.right,
                maxLines: 1,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 11.5, color: Theme.of(context).colorScheme.onSurfaceVariant),
              ),
            ),
          ],
        ],
      ),
    );
  }

  final _expandedReplies = <String>{};
  final _expandedFiles = <String>{};

  Widget _foldReply(String id, String text, Widget Function(String) render) {
    if (text.length <= 1600 && '\n'.allMatches(text).length < 24) return render(text);
    final expanded = _expandedReplies.contains(id);
    // Bound parsing as well as painting. Never split an emoji or a combining
    // sequence. Copy and reply continue to use the original persisted row.
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        SelectionArea(child: render(expanded ? text : _rowCache.preview(text))),
        TextButton.icon(
          key: ValueKey('bunny.fold.$id'),
          onPressed: () => setState(() {
            if (!_expandedReplies.remove(id)) _expandedReplies.add(id);
          }),
          icon: Icon(expanded ? Icons.expand_less : Icons.expand_more),
          label: Text(expanded ? label('收起', 'Show less') : label('展开全文', 'Show more')),
        ),
      ],
    );
  }

  Widget _deliveries(String id, List<BunnyFileEntry> files, {bool report = false}) {
    if (files.isEmpty) return const SizedBox.shrink();
    Widget card(BunnyFileEntry file) => BunnyFileCard(
      key: ValueKey(file.id),
      file: file,
      onOpen: () => _openCardFile(file),
      onRename: () => _renameCardFile(file),
      onMove: () => _moveCardFile(file),
      onShowInLibrary: _openLibrary,
      onDelete: report ? null : () => _deleteCardFile(file),
    );
    if (files.length == 1) return card(files.single);
    final expanded = _expandedFiles.contains(id);
    return Card(
      key: ValueKey('bunny.files.$id'),
      child: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Text(label('${files.length} 个文件', '${files.length} files')),
          ),
          for (final file in files.take(expanded ? files.length : 3)) card(file),
          if (files.length > 3)
            TextButton(
              key: ValueKey('bunny.files.more.$id'),
              onPressed: () => setState(() {
                if (!_expandedFiles.remove(id)) _expandedFiles.add(id);
              }),
              child: Text(expanded ? label('收起', 'Show less') : label('查看更多', 'Show more')),
            ),
        ],
      ),
    );
  }

  Widget _assistantBubble(BunnyData row, {VoidCallback? closeDetail, bool continuation = false}) {
    final id = '${row['id']}';
    final report = bunnyTaskReportFromMap(row['taskReport']);
    // A report is a navigation card, never a second assistant reply. This
    // also suppresses legacy report text in copy, quote and notification UI.
    if (row['taskReport'] != null || row['reportReply'] != null) {
      if (report == null) return const SizedBox.shrink();
      return Padding(
        padding: const EdgeInsets.symmetric(vertical: 8),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          children: [
            BunnyTaskReportCard(report: report, onOpenTask: () => unawaited(_openTaskFromLink(report.taskId))),
            _deliveries(id, _fileEntries(row), report: true),
            if (row['chiefReply'] case final String assessment) ...[
              const SizedBox(height: 8),
              if (row['cronScheduledFor'] is int)
                Text(
                  label('Bunny 定时汇报', 'Scheduled update from Bunny'),
                  style: Theme.of(context).textTheme.labelLarge?.copyWith(color: Theme.of(context).colorScheme.primary),
                ),
              _foldReply(
                id,
                assessment,
                (value) => BunnyMarkdown(
                  text: value,
                  files: _fileEntries(row),
                  onOpenFile: _openCardFile,
                  onOpenTask: _openTaskFromLink,
                  taskTitles: _titles,
                  onInspectTask: _inspectTask,
                ),
              ),
            ],
          ],
        ),
      );
    }
    final text = '${row['text'] ?? ''}';
    final files = _fileEntries(row);
    final colors = Theme.of(context).colorScheme;
    final agent = widget.taskChat != null;
    final maxWidth = agent ? double.infinity : (MediaQuery.sizeOf(context).width.clamp(0, 740) - 40) * .88;
    final selected = selectedId == id;
    final ask = row['ask'];
    String? askQuestion;
    if (ask is Map &&
        ask['steps'] is List &&
        (ask['steps'] as List).isNotEmpty &&
        (ask['steps'] as List).first is Map) {
      askQuestion = '${((ask['steps'] as List).first as Map)['question']}';
    }
    final hideText = (ask is Map && text == askQuestion && files.isEmpty);
    final showBubble = text.isNotEmpty && !hideText;
    final rich =
        row['role'] == 'assistant' &&
        ask == null &&
        row['failure'] == null &&
        (text.contains('<mavis-widget') || row['_stream'] == true);
    final scope = widget.taskChat?.catalog['widgetSession'] ?? 'main';
    Widget render(String content) => WidgetMessage(
      key: ValueKey((scope, id)),
      text: content,
      eligible: rich,
      enabled: _widgetsEnabled,
      streaming: row['_stream'] == true,
      valid: () =>
          mounted &&
          _widgetsEnabled &&
          (widget.taskChat?.catalog['widgetSession'] ?? 'main') == scope &&
          (agent || messages.any((m) => m['id'] == id && m['text'] == text && m['role'] == 'assistant')),
      fill: (value) {
        if (draft.text.isNotEmpty || sending || waiting) return false;
        draft.value = TextEditingValue(
          text: value,
          selection: TextSelection.collapsed(offset: value.length),
        );
        return true;
      },
      markdown: (segment) => BunnyMarkdown(
        text: segment,
        files: files,
        taskTitles: _titles,
        onInspectTask: _inspectTask,
        onOpenFile: _openCardFile,
        onOpenTask: (taskId) => unawaited(_openTaskFromLink(taskId)),
        onOpenSpace: widget.taskChat == null ? _openSpaces : null,
        onOpenSchedule: widget.taskChat == null ? _openSchedules : null,
        style: TextStyle(fontSize: 16, height: 1.55, color: colors.onSurface),
      ),
    );
    return Padding(
      padding: const EdgeInsets.only(top: 10, bottom: 2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          if (showBubble)
            GestureDetector(
              key: Key('bunny.bubble.$id'),
              behavior: HitTestBehavior.opaque,
              onTap: !rich && closeDetail == null ? () => _select(row) : null,
              onLongPress: !rich && closeDetail == null ? () => _bubbleMenu(row) : null,
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  if (!agent && !continuation)
                    Row(
                      mainAxisSize: MainAxisSize.min,
                      children: const [
                        BunnyArt(avatar: true),
                        SizedBox(width: 8),
                        Text('Bunny', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
                      ],
                    ),
                  if (!agent && !continuation) const SizedBox(height: 6),
                  ConstrainedBox(
                    constraints: BoxConstraints(maxWidth: maxWidth),
                    child: Container(
                      padding: agent ? EdgeInsets.zero : const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
                      decoration: agent
                          ? null
                          : BoxDecoration(
                              color: colors.surfaceContainer,
                              borderRadius: const BorderRadius.only(
                                topLeft: Radius.circular(6),
                                topRight: Radius.circular(18),
                                bottomLeft: Radius.circular(18),
                                bottomRight: Radius.circular(18),
                              ),
                            ),
                      child: rich ? render(text) : _foldReply(id, text, render),
                    ),
                  ),
                ],
              ),
            ),
          if (row['reaction'] case final String emoji) Text(emoji),
          if (row['historySources'] case final List sources)
            Wrap(
              children: [
                for (final (index, id) in sources.whereType<String>().indexed)
                  TextButton.icon(
                    icon: const Icon(Icons.history, size: 16),
                    label: Text('${lookupL10n(Localizations.localeOf(context)).bunnyHistorySource} [${index + 1}]'),
                    onPressed: () => openHistorySource(context, _taskCall, id),
                  ),
              ],
            ),
          if (files.isNotEmpty)
            ConstrainedBox(
              constraints: BoxConstraints(maxWidth: maxWidth + 20),
              child: _deliveries(id, files),
            ),
          if (ask is Map && ask['permission'] is Map)
            ApprovalHistory(ask)
          else if (ask is Map)
            BunnyAskCard(
              messageId: id,
              ask: Map<String, dynamic>.from(ask),
              onSkip: (id) {
                closeDetail?.call();
                return _skipAsk(id);
              },
              onAnswer: (id, text) {
                closeDetail?.call();
                return _answerAsk(id, text);
              },
              busy: sending || waiting,
            ),
          // Always reserve the action row so selecting a bubble never changes
          // its height or shifts the bubbles around it.
          if (closeDetail == null) SizedBox(height: 36, child: selected ? _actions(row) : null),
        ],
      ),
    );
  }

  String get _replyAuthor {
    if (widget.taskChat == null) return 'Bunny';
    final model = widget.taskChat?.catalog['assistant'];
    return model is Map && model['modelId'] is String ? bunnyModelName(model) : label('工作模型', 'Agent');
  }

  // Keep each outgoing bubble's choice while polling or recycling rows.
  final _expandedOutgoing = <String>{};

  Widget _outgoingText(String id, String text, Color color) {
    return LayoutBuilder(builder: (ctx, box) {
      final style = Theme.of(ctx).textTheme.bodyLarge!.copyWith(
        inherit: false, fontSize: 16, height: 1.5, color: color, decoration: TextDecoration.none,
      );
      const lines = 8;
      final long = _rowCache.overflows(ctx, text, style, box.maxWidth, lines);
      if (!long) return Text(text, style: style);
      final expanded = _expandedOutgoing.contains(id);
      return Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SelectionArea(child: Text(text, style: style, maxLines: expanded ? null : lines,
            overflow: expanded ? TextOverflow.clip : TextOverflow.ellipsis)),
          TextButton.icon(
            key: Key('bunny.fold.$id'),
            iconAlignment: IconAlignment.end,
            style: TextButton.styleFrom(
              padding: EdgeInsets.zero, foregroundColor: color,
              minimumSize: const Size(44, 36), tapTargetSize: MaterialTapTargetSize.shrinkWrap,
            ),
            onPressed: () => setState(() {
              if (expanded) {
                _expandedOutgoing.remove(id);
              } else {
                _expandedOutgoing.add(id);
              }
            }),
            icon: Icon(expanded ? Icons.keyboard_arrow_up : Icons.keyboard_arrow_down, size: 18),
            label: Text(expanded ? label('收起', 'Show less') : label('显示更多', 'Show more')),
          ),
        ],
      );
    });
  }

  Widget _userBubble(BunnyData row) {
    final id = '${row['id']}';
    final scheme = Theme.of(context).colorScheme;
    final colors = widget.taskChat == null
        ? scheme
        : scheme.copyWith(primary: scheme.surfaceContainerHigh, onPrimary: scheme.onSurface);
    final messageSelected = selectedId == id;
    final quote = row['quote'];
    final read = row['read'] == true || (row['_pending'] == true && waiting && activeRead);
    final turn = row['turn'] as String?;
    final localError = row['_error'] != null;
    final failed = localError || turn == 'failed' || turn == 'unknown';
    final aborted = turn == 'aborted';
    final recovery = failed ? chatRecovery(row, label) : null;
    final maxWidth = (MediaQuery.sizeOf(context).width.clamp(0, 740) - 40) * .87;
    return Padding(
      padding: const EdgeInsets.only(top: 10, bottom: 2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.end,
        children: [
          if (row['segmentStart'] == true)
            Row(children: [
              const Expanded(child: Divider()),
              Padding(padding: const EdgeInsets.all(10), child: Text(lookupL10n(Localizations.localeOf(context)).bunnyChiefFresh)),
              const Expanded(child: Divider()),
            ]),
          GestureDetector(
            key: Key('bunny.bubble.$id'),
            behavior: HitTestBehavior.opaque,
            onTap: () => _select(row),
            onLongPress: () => _bubbleMenu(row),
            child: Align(
              alignment: Alignment.centerRight,
              child: ConstrainedBox(
                constraints: BoxConstraints(maxWidth: maxWidth),
                child: Container(
                  padding: const EdgeInsets.symmetric(horizontal: 15, vertical: 11),
                  decoration: BoxDecoration(
                    color: colors.primary,
                    borderRadius: const BorderRadius.only(
                      topLeft: Radius.circular(18),
                      topRight: Radius.circular(18),
                      bottomLeft: Radius.circular(18),
                      bottomRight: Radius.circular(6),
                    ),
                  ),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      if (row['quoteDeleted'] == true)
                        Text(lookupL10n(Localizations.localeOf(context)).bunnyHistoryDeleted,
                          style: TextStyle(color: colors.onPrimary)),
                      if (quote is Map && row['quoteDeleted'] != true)
                        GestureDetector(
                          key: ValueKey('bunny.quote.$id'),
                          onTap: _quoteTap(quote, id),
                          child: Container(
                            margin: const EdgeInsets.only(bottom: 6),
                            padding: const EdgeInsets.only(left: 8),
                            decoration: BoxDecoration(
                              border: Border(left: BorderSide(color: colors.onPrimary.withValues(alpha: .7), width: 2.5)),
                            ),
                            child: Text(
                              '${quote['role'] == 'user' ? label('你', 'You') : _replyAuthor}: ${quote['text'] ?? ''}',
                              maxLines: 2,
                              overflow: TextOverflow.ellipsis,
                              style: TextStyle(
                                fontSize: 12,
                                color: colors.onPrimary.withValues(alpha: .8),
                              ),
                            ),
                          ),
                        ),
                      if (row['taskRefs'] case final List refs)
                        _sentReferences(refs, colors.onPrimary),
                      _outgoingText(id, '${row['text'] ?? ''}', colors.onPrimary),
                      if (row['file'] is String) _userAttachment(row, colors),
                      if (row['caption'] case final String caption) Text(caption, style: TextStyle(color: colors.onPrimary)),
                      if (row['reaction'] case final String emoji) Text(emoji),
                    ],
                  ),
                ),
              ),
            ),
          ),
          if (row['steering'] case final List additions)
            for (final item in additions.whereType<Map>())
              if (item['text'] is String && item['status'] != 'withdrawn') _guideRow(item),
          if (failed || aborted || read)
            Padding(
              padding: const EdgeInsets.only(top: 4, right: 4),
              child: Wrap(
                alignment: WrapAlignment.end,
                crossAxisAlignment: WrapCrossAlignment.center,
                children: [
                  if (recovery != null) ...[
                    Text(
                      recovery.message,
                      style: TextStyle(fontSize: 12, color: colors.error),
                    ),
                    const SizedBox(width: 6),
                    TextButton(
                      key: Key(recovery.retry ? 'bunny.retry.$id' : 'bunny.check.$id'),
                      style: TextButton.styleFrom(
                        visualDensity: VisualDensity.compact,
                        padding: const EdgeInsets.symmetric(horizontal: 6),
                        minimumSize: const Size(0, 28),
                        tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                      ),
                      onPressed: sending || waiting || !ready ? null : () {
                        if (recovery.retry) {
                          _retry(row);
                        } else {
                          unawaited(_load(reconnect: false));
                        }
                      },
                      child: Text(recovery.retry ? label('重试', 'Retry') : label('核对记录', 'Check history')),
                    ),
                  ] else if (aborted)
                    Text(label('已停止', 'Stopped'), style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant))
                  else
                    Text(
                      label('已读', 'Read'),
                      key: Key('bunny.read.$id'),
                      style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
                    ),
                ],
              ),
            ),
          SizedBox(height: 36, child: messageSelected ? _actions(row) : null),
        ],
      ),
    );
  }

  Widget _userAttachment(BunnyData row, ColorScheme colors) {
    final id = '${row['id']}';
    final name = '${row['file']}';
    final kind = row['fileKind'];
    final local = kind == 'local';
    final reference = kind == 'reference';
    final sizeRaw = row['fileSize'];
    final sizeLabel = sizeRaw is int ? bunnyFileSize(sizeRaw) : label('大小未知', 'Size unknown');
    final textColor = colors.onPrimary.withValues(alpha: .92);
    return Padding(
      padding: const EdgeInsets.only(top: 6),
      child: Container(
        padding: const EdgeInsets.all(4),
        decoration: BoxDecoration(
          color: colors.onPrimary.withValues(alpha: .16),
          borderRadius: BorderRadius.circular(12),
        ),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            _HistoryThumbnail(cache: _rowCache, id: id, raw: row['fileThumb'], local: local, color: textColor),
            const SizedBox(width: 5),
            Flexible(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                mainAxisSize: MainAxisSize.min,
                children: [
                  Text(
                    name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: TextStyle(fontSize: 12, color: textColor),
                  ),
                  Text(
                    sizeLabel,
                    style: TextStyle(fontSize: 10.5, color: textColor.withValues(alpha: .8)),
                  ),
                  if (local)
                    Text(
                      label('本地文件', 'Local file'),
                      style: TextStyle(fontSize: 10.5, color: textColor.withValues(alpha: .8)),
                    ),
                  if (reference)
                    Text(
                      label('引用文件', 'Referenced file'),
                      style: TextStyle(fontSize: 10.5, color: textColor.withValues(alpha: .8)),
                    ),
                ],
              ),
            ),
            const SizedBox(width: 4),
          ],
        ),
      ),
    );
  }

  VoidCallback? _quoteTap(Map quote, String id) {
    final source = _quoteLinks.source(quote, id);
    if (source == null) return null;
    final locate = widget.taskChat == null ? locateMessage : widget.taskChat?.locateMessage;
    return locate == null ? null : () => locate(source);
  }

  Widget _sentReferences(List refs, Color color) => ValueListenableBuilder<Map<String, String>>(
    valueListenable: _titles,
    builder: (_, titles, _) => Wrap(
      spacing: 8,
      children: [
        for (final id in refs.whereType<Map>().map((r) => r['sessionId']).whereType<String>().toSet())
          if (bunnyTaskLinkTarget('#bunny/task/$id') == id)
            GestureDetector(
              onTap: () => _openTaskFromLink(id),
              onLongPress: () => _inspectTask(id),
              child: Text(
                '💬 ${titles[id] ?? label("任务", "Task")}',
                style: TextStyle(color: color, decoration: TextDecoration.underline),
              ),
            ),
      ],
    ),
  );

  Widget _quoteBar(BuildContext context) {
    final quote = replyQuote;
    if (quote == null) return const SizedBox.shrink();
    final colors = Theme.of(context).colorScheme;
    return Container(
      key: const Key('bunny.quote'),
      margin: const EdgeInsets.only(bottom: 4),
      padding: const EdgeInsets.only(left: 8),
      decoration: BoxDecoration(
        border: Border(left: BorderSide(color: colors.primary, width: 3)),
      ),
      child: Row(
        children: [
          Icon(Icons.reply_rounded, size: 16, color: colors.primary),
          const SizedBox(width: 6),
          Expanded(
            child: GestureDetector(
              onTap: _quoteTap(quote, ''),
              child: Text(
                '${quote['role'] == 'user' ? label('你', 'You') : _replyAuthor}: ${quote['text'] ?? ''}',
                maxLines: 2,
                overflow: TextOverflow.ellipsis,
                style: TextStyle(fontSize: 12.5, color: colors.onSurfaceVariant),
              ),
            ),
          ),
          IconButton(
            key: const Key('bunny.quote.close'),
            tooltip: label('取消回复', 'Cancel reply'),
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.close_rounded, size: 16),
            onPressed: () => setState(() => replyQuote = null),
          ),
        ],
      ),
    );
  }

  Future<void> _removeAttachment() async {
    final current = attachment;
    if (current == null || sending) return;
    setState(() => attachment = null);
    final id = current.localFileId;
    if (id != null) await localFiles?.release(id);
  }

  Widget _attachmentChip(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    if (uploading && attachment == null) {
      return Padding(
        key: const Key('bunny.uploading'),
        padding: const EdgeInsets.fromLTRB(8, 0, 8, 6),
        child: Row(
          children: [
            const SizedBox(width: 14, height: 14, child: CircularProgressIndicator(strokeWidth: 2)),
            const SizedBox(width: 8),
            Text(label('准备中...', 'Preparing...'), style: TextStyle(fontSize: 12.5, color: colors.onSurfaceVariant)),
          ],
        ),
      );
    }
    final item = attachment;
    if (item == null) return const SizedBox.shrink();
    final icon = switch (item.kind) {
      BunnyAttachmentKind.image => Icons.image_outlined,
      BunnyAttachmentKind.video => Icons.video_library_outlined,
      BunnyAttachmentKind.file => Icons.insert_drive_file_outlined,
    };
    return Container(
      key: const Key('bunny.attachment'),
      margin: const EdgeInsets.only(bottom: 4),
      padding: const EdgeInsets.fromLTRB(8, 4, 2, 4),
      decoration: BoxDecoration(color: colors.surfaceContainer, borderRadius: BorderRadius.circular(14)),
      child: Row(
        children: [
          if (item.thumb != null)
            ClipRRect(
              key: const Key('bunny.attachment.thumb'),
              borderRadius: BorderRadius.circular(7),
              child: Image.memory(
                item.thumb!,
                width: 28,
                height: 28,
                fit: BoxFit.cover,
                gaplessPlayback: true,
                errorBuilder: (_, _, _) => Icon(icon, size: 17, color: colors.onSurfaceVariant),
              ),
            )
          else
            Icon(icon, size: 17, color: colors.onSurfaceVariant),
          const SizedBox(width: 6),
          Expanded(
            child: Text(
              '${item.name} · ${item.sizeKnown ? bunnyFileSize(item.size) : label('大小未知', 'Size unknown')}${item.localFileId != null ? ' · ${label('引用文件', 'Referenced file')}' : item.localOnly ? ' · ${label('本地文件', 'Local file')}' : ''}',
              maxLines: 1,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 12.5, color: colors.onSurface),
            ),
          ),
          IconButton(
            key: const Key('bunny.attachment.remove'),
            tooltip: label('移除附件', 'Remove attachment'),
            visualDensity: VisualDensity.compact,
            icon: const Icon(Icons.close_rounded, size: 16),
            onPressed: uploading ? null : _removeAttachment,
          ),
        ],
      ),
    );
  }

  Future<void> _expandDraft() async {
    final restoreFocus = _draftFocus.hasFocus;
    final send = await Navigator.of(context).push<bool>(MaterialPageRoute<bool>(
      fullscreenDialog: true,
      builder: (ctx) => Scaffold(
        body: SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(16, 8, 8, 12),
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Expanded(
                  child: TextField(
                    key: const Key('bunny.draft.expanded'),
                    controller: draft,
                    autofocus: true,
                    expands: true,
                    minLines: null,
                    maxLines: null,
                    maxLength: 16000,
                    textAlignVertical: TextAlignVertical.top,
                    decoration: const InputDecoration(border: InputBorder.none, counterText: ''),
                  ),
                ),
                Column(children: [
                  IconButton(
                    key: const Key('bunny.draft.collapse'),
                    tooltip: label('收起输入框', 'Collapse editor'),
                    onPressed: () => Navigator.pop(ctx),
                    icon: const Icon(Icons.close_fullscreen_rounded),
                  ),
                  const Spacer(),
                  ValueListenableBuilder<TextEditingValue>(
                    valueListenable: draft,
                    builder: (_, value, _) => IconButton.filled(
                      key: const Key('bunny.draft.expanded.send'),
                      tooltip: label('发送', 'Send'),
                      onPressed: value.text.trim().isEmpty || !ready || sending || waiting || uploading || transcribing
                          ? null : () => Navigator.pop(ctx, true),
                      icon: const Icon(Icons.arrow_upward_rounded),
                    ),
                  ),
                ]),
              ],
            ),
          ),
        ),
      ),
    ));
    if (!mounted) return;
    if (send == true) {
      await _sendComposer();
    } else if (restoreFocus) {
      _draftFocus.requestFocus();
    }
  }

  Widget _composer(BuildContext context, bool compact) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final disabled = MediaQuery.disableAnimationsOf(context);
    final mode = permission;
    final viewport = MediaQuery.sizeOf(context).height - MediaQuery.viewInsetsOf(context).bottom;
    final maxLines = ((viewport - 240) / (MediaQuery.textScalerOf(context).scale(16) * 1.5)).floor().clamp(1, 6);
    final style = theme.textTheme.bodyLarge!.copyWith(fontSize: 16, height: 1.5);
    final showMic = recording || (_showMic && _mmxReady);
    const radius = BorderRadius.all(Radius.circular(26));
    return Padding(
      padding: EdgeInsets.fromLTRB(14, widget.taskChat == null ? 6 : 0, 14, compact ? 6 : 14),
      child: RepaintBoundary(
        key: const Key('bunny.composer.surface'),
        child: AnimatedContainer(
          duration: disabled ? Duration.zero : const Duration(milliseconds: 180),
          padding: const EdgeInsets.fromLTRB(10, 8, 8, 8),
          decoration: BoxDecoration(
            color: theme.brightness == Brightness.dark ? const Color(0xff303030) : const Color(0xfff4f4f5),
            borderRadius: radius,
            border: Border.all(color: bunnyGlassHairline(context)),
          ),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              if (_references.isNotEmpty) _taskTags(),
              _quoteBar(context),
              _attachmentChip(context),
              if (_dispatchProject != null)
                Align(
                  alignment: Alignment.centerLeft,
                  child: InputChip(
                    key: const Key('bunny.dispatch.project'),
                    avatar: const Icon(Icons.folder_copy_outlined, size: 16),
                    label: Text(_dispatchProject!['name'], maxLines: 1, overflow: TextOverflow.ellipsis),
                    onDeleted: () => setState(() => _dispatchProject = null),
                    onPressed: _chooseDispatchProject,
                  ),
                ),
              ComposerPicker(
                key: _pickerKey,
                draft: draft,
                session: widget.taskChat?.sessionId ?? 'main:$_segment',
                read: _readComposerCatalog,
                child: TextField(
                  key: widget.taskChat == null ? const Key('bunny.draft') : const Key('bunny.task.append.field'),
                  controller: draft,
                  focusNode: _draftFocus,
                  keyboardType: TextInputType.multiline,
                  textInputAction: TextInputAction.newline,
                  style: style,
                  enabled: !busy && (widget.taskChat == null || !sending),
                  minLines: 1,
                  maxLines: maxLines,
                  maxLength: 16000,
                  onTap: () {
                    if (selectedId != null) setState(() => selectedId = null);
                  },
                  decoration: InputDecoration(
                    filled: false,
                    border: InputBorder.none,
                    enabledBorder: InputBorder.none,
                    focusedBorder: InputBorder.none,
                    disabledBorder: InputBorder.none,
                    counterText: '',
                    contentPadding: const EdgeInsets.symmetric(horizontal: 8, vertical: 10),
                    hintMaxLines: 1,
                    hintStyle: TextStyle(color: colors.onSurfaceVariant, fontSize: 16),
                    hintText: widget.taskChat == null
                        ? label('给 Bunny 发消息', 'Message Bunny')
                        : lookupL10n(Localizations.localeOf(context)).bunnyWorkspaceSend,
                  ),
                ),
              ),
              LayoutBuilder(builder: (context, box) => Row(
                children: [
                  IconButton(
                    key: const Key('bunny.attach'),
                    tooltip: label('附件', 'Attach'),
                    onPressed: ready && !waiting && !sending && !uploading && !transcribing ? _attachMenu : null,
                    icon: uploading && attachment == null
                        ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                        : const Icon(Icons.add_rounded),
                  ),
                  Expanded(child: Align(alignment: AlignmentDirectional.centerStart, child: TextButton.icon(
                    key: const Key('bunny.permission'),
                    style: TextButton.styleFrom(
                      foregroundColor: colors.onSurfaceVariant,
                      padding: const EdgeInsets.symmetric(horizontal: 6),
                      minimumSize: const Size(0, 36),
                      tapTargetSize: MaterialTapTargetSize.shrinkWrap,
                    ),
                    onPressed: ready && !waiting && !sending ? _choosePermission : null,
                    icon: Icon(bunnyPermissionIcon(mode), size: 17),
                    label: Text(bunnyPermissionShort(context, mode), maxLines:1, overflow:TextOverflow.ellipsis, style: const TextStyle(fontSize: 12.5)),
                  ))),
                  ValueListenableBuilder<String>(
                    valueListenable: _draftText,
                    builder: (_, value, _) {
                      if (value.isEmpty) return const SizedBox.shrink();
                      final painter = TextPainter(
                        text: TextSpan(text: value, style: style),
                        textDirection: Directionality.of(context),
                        textScaler: MediaQuery.textScalerOf(context),
                        maxLines: maxLines == 1 ? 1 : 2,
                      )..layout(maxWidth: (box.maxWidth - 16).clamp(1.0, double.infinity));
                      final show = painter.didExceedMaxLines;
                      painter.dispose();
                      if (!show) return const SizedBox.shrink();
                      return IconButton(
                        key: const Key('bunny.draft.expand'),
                        tooltip: label('展开输入框', 'Expand editor'),
                        onPressed: busy || sending || transcribing || recording ? null : _expandDraft,
                        icon: const Icon(Icons.open_in_full_rounded, size: 20),
                      );
                    },
                  ),
                  if (showMic)
                    IconButton(
                      key: const Key('bunny.mic'),
                      tooltip: recording ? label('停止录音', 'Stop recording') : label('语音输入', 'Voice input'),
                      style: recording
                          ? IconButton.styleFrom(backgroundColor: colors.primaryContainer, foregroundColor: colors.primary)
                          : null,
                      onPressed: transcribing ? null : _mic,
                      icon: transcribing
                          ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                          : Icon(recording ? Icons.mic_rounded : Icons.mic_none_rounded),
                    ),
                  if (waiting && widget.taskChat == null && _activeId != null) _guideButton(),
                  if (waiting && _activeId != null)
                    IconButton.filled(
                      key: const Key('bunny.stop'),
                      tooltip: label('停止', 'Stop'),
                      onPressed: ready ? _stop : null,
                      icon: const Icon(Icons.stop_rounded),
                    )
                  else
                    ValueListenableBuilder<bool>(
                      valueListenable: _draftReady,
                      builder: (context, value, _) => IconButton.filled(
                        key: widget.taskChat == null ? const Key('bunny.send') : const Key('bunny.task.append.send'),
                        tooltip: label('发送', 'Send'),
                        style: IconButton.styleFrom(
                          backgroundColor: colors.primary,
                          foregroundColor: Colors.white,
                          disabledBackgroundColor: Color(theme.brightness == Brightness.dark ? 0xFF2C2C2E : 0xFFD9D9DE),
                          disabledForegroundColor: Color(theme.brightness == Brightness.dark ? 0xFFA1A1A6 : 0xFF6B6B70),
                        ),
                        onPressed: !ready || sending || waiting || uploading || transcribing || !value
                            ? null
                            : _sendComposer,
                        icon: sending
                            ? const SizedBox(width: 18, height: 18, child: CircularProgressIndicator(strokeWidth: 2))
                            : const Icon(Icons.arrow_upward_rounded),
                      ),
                    ),
                ],
              )),
            ],
          ),
        ),
      ),
    );
  }

  Widget _taskRequestBubble(BunnyTaskInboxEntry entry) {
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final request = entry.request;
    return Padding(
      key: Key('bunny.task.inbox.bubble.${request.requestId}'),
      padding: const EdgeInsets.only(top: 10, bottom: 2),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            mainAxisSize: MainAxisSize.min,
            children: const [
              BunnyArt(avatar: true),
              SizedBox(width: 8),
              Text('Bunny', style: TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
            ],
          ),
          const SizedBox(height: 6),
          if (request.kind == 'permission')
            TextButton(
              onPressed: () => _openTaskDetail(entry.task.sessionId, summary: entry.task, focusRequest: request.requestId),
              child: Text(approvalPreview(entry.task.displayTitle(zh), zh: zh), maxLines: 1, overflow: TextOverflow.ellipsis),
            )
          else BunnyTaskRequestCard(
            key: _ActionKey(request, _scopeEpoch),
            request: request,
            interactive: true,
            pending: true,
            taskTitle: entry.task.displayTitle(zh),
            onAnswer: (text) => _answerTaskRequest(request.requestId, text),
            onPermission: (decision) => _resolveTaskPermissionRequest(request.requestId, decision),
            onOpenTask: () => unawaited(_openTaskFromLink(entry.task.sessionId, summary: entry.task)),
          ),
        ],
      ),
    );
  }

  Widget _topBar(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final topInset = MediaQuery.paddingOf(context).top;
    final actionStyle = bunnyTopButton(context);
    final header = Container(
      key: const Key('bunny.topBar'),
      height: topInset + kToolbarHeight,
      padding: EdgeInsets.only(top: topInset, left: 12, right: 12),
      child: Stack(
        alignment: Alignment.center,
        children: [
          if (MediaQuery.sizeOf(context).width < bunnyTaskSidebarBreakpoint)
            Align(
            alignment: Alignment.centerLeft,
            child: IconButton(
              key: const Key('bunny.files'),
              style: actionStyle,
              tooltip: label('菜单', 'Menu'),
              icon: Builder(
                builder: (context) => SizedBox.square(
                  dimension: 18,
                  child: Column(
                    mainAxisAlignment: MainAxisAlignment.center,
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      for (final width in [18.0, 12.0])
                        Container(
                          width: width,
                          height: 2,
                          margin: const EdgeInsets.symmetric(vertical: 3),
                          decoration: BoxDecoration(
                            color: IconTheme.of(context).color ?? colors.onSurface,
                            borderRadius: BorderRadius.circular(1),
                          ),
                        ),
                    ],
                  ),
                ),
              ),
              onPressed: data != null && !failed ? _openSidebar : null,
            ),
          ),
          InkWell(
            key: const Key('bunny.models'),
            borderRadius: BorderRadius.circular(999),
            onTap: data != null && !failed ? _models : null,
            child: Container(
            padding: const EdgeInsets.fromLTRB(14, 7, 9, 7),
            decoration: BoxDecoration(
              color: bunnyTopFill(context),
              borderRadius: BorderRadius.circular(999),
              border: Border.fromBorderSide(bunnyTopEdge(context)),
            ),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
                Text('Bunny', style: TextStyle(color: colors.onSurface, fontWeight: FontWeight.w800, fontSize: 20, letterSpacing: -.6)),
              Icon(Icons.chevron_right_rounded, size: 20, color: colors.onSurfaceVariant),
            ]),
          )),
          if (widget.taskChat == null)
            Positioned(
              left: 46,
              child: IconButton(
                key: const Key('bunny.fresh'),
                tooltip: lookupL10n(Localizations.localeOf(context)).bunnyChiefFresh,
                style: actionStyle,
                onPressed: busy || failed || waiting || sending ? null : _freshSegment,
                icon: const Icon(Icons.add_comment_outlined),
              ),
            ),
          Positioned(
            right: 46,
            child: IconButton(
              key: const Key('bunny.history'),
              tooltip: lookupL10n(Localizations.localeOf(context)).bunnyHistorySearch,
              style: actionStyle,
              icon: const Icon(Icons.search_rounded, size: 22),
              onPressed: data != null && !failed && !sending ? () => _openHistory('main') : null,
            ),
          ),
          Align(
            alignment: Alignment.centerRight,
            child: IconButton(
              key: const Key('bunny.preferences'),
              tooltip: label('设置', 'Settings'),
              style: actionStyle,
              icon: const Icon(Icons.settings_outlined, size: 21),
              onPressed: _preferences,
            ),
          ),
        ],
      ),
    );
    return BunnyFadingGlassBackdrop(key: const Key('bunny.top.glass'), child: header);
  }

  @override
  Widget build(BuildContext context) {
    final task = widget.taskChat;
    if (task == null && !_backgrounded) {
      final zh = Localizations.localeOf(context).languageCode == 'zh';
      for (final entry in _taskRequests) {
        final request = entry.request;
        _phonePrompts.offer(context, request, entry.task.displayTitle(zh),
            () => _taskRequests.where((e) => e.request.requestId == request.requestId).firstOrNull?.request,
            _resolveTaskPermissionRequest);
      }
    }
    if (task != null) {
      final unread = task.unread;
      final locate = task.locateUnread ?? task.locateMessage;
      final composer = _composer(context, MediaQuery.sizeOf(context).width < 400);
      return task.layout(
        unread == null || locate == null ? composer : Column(mainAxisSize: MainAxisSize.min, children: [
          BunnyUnreadPrompt(unread: unread, locate: locate),
          composer,
        ]),
        (row) {
          final bubble = row['role'] == 'user' ? _userBubble(row) : _assistantBubble(row);
          return unread == null ? bubble : _ChatDecoration('${row['id']}', unread, _highlight, bubble);
        },
        (message) {
          if (message == null) return draft.text.isEmpty && attachment == null && replyQuote == null;
          final text = message['text'] as String;
          draft.value = TextEditingValue(text: draft.text.isEmpty ? text : '$text\n${draft.text}',
              selection: TextSelection.collapsed(offset: text.length));
          if (message['quote'] is Map) replyQuote ??= Map<String,dynamic>.from(message['quote'] as Map);
          setState(() {});
          return true;
        },
      );
    }
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final model = data?['assistant'];
    final hasModel = model is Map && '${model['modelId'] ?? ''}'.isNotEmpty;
    final compact = MediaQuery.sizeOf(context).height - MediaQuery.viewInsetsOf(context).bottom < 420;
    final wide = MediaQuery.sizeOf(context).width >= bunnyTaskSidebarBreakpoint;
    final liveBrowser = BunnyBrowser.state.value?['task'] != null;
    final browserTask = (BunnyBrowser.state.value?['task'] as String?) ??
        (messages.isNotEmpty && BunnyBrowser.summary(BunnyBrowser.mainOwner)!=null ? BunnyBrowser.mainOwner : null);
    // Keep pending approvals at the reachable end even if progress or task
    // notices arrive later. Persisted history remains chronological.
    final history = _history ??= _ChatHistoryIndex(messages);
    final approvals = history.approvals;
    final publicBrowserIds = <String>{};
    if (permission == 'bypassPermissions') {
      void include(BunnyTaskRequest request) {
        if (bunnyBrowserAutomatic(permission, request, request.question ?? '')) {
          publicBrowserIds.add(request.requestId);
        }
      }
      for (final row in approvals) {
        final ask = row['ask'] as Map;
        if (ask['permission']['action'] == 'browser') {
          include(BunnyTaskRequest.fromMap({...Map<String, dynamic>.from(ask), 'expiresAtMs': ask['expiresAt']},
              sessionId: BunnyBrowser.mainOwner));
        }
      }
      for (final entry in _taskRequests) {
        // Versioned worker grants use foreground dispatch even when folded.
        // Older hosts still rely on mounting the dispatch widget.
        if (!liveBrowser || entry.request.version == null || entry.request.sessionId == browserTask) {
          include(entry.request);
        }
      }
    }
    final pendingPermissions = <ApprovalEntry>[
      for (final row in approvals)
        (
          id: '${row['ask']['permission']['requestId'] ?? ''}',
          expires: approvalDeadline(row['ask']),
          child: _mainApproval(row),
        ),
      for (final entry in _taskRequests)
        if ((entry.request.kind == 'permission' || (liveBrowser && entry.request.kind == 'ask')) && entry.request.status == 'pending')
          (
            id: entry.request.requestId,
            expires: entry.request.kind == 'ask' && entry.request.expiresAtMs == 0 ? 0 : taskDeadline(entry.request),
            child: BunnyTaskRequestCard(
              key: _ActionKey(entry.request, _scopeEpoch),
              panel: true, interactive: true, pending: true, request: entry.request,
              taskTitle: entry.task.displayTitle(Localizations.localeOf(context).languageCode == 'zh'),
              onAnswer: (text) => _answerTaskRequest(entry.request.requestId, text),
              onPermission: (decision) => _resolveTaskPermissionRequest(entry.request.requestId, decision),
            ),
          ),
    ];
    final tail = <BunnyData>[
      if (!failed)
        for (final entry in _taskRequests)
          if (!liveBrowser)
            {'id': '__task_request__${entry.request.requestId}', '_taskRequest': entry, 'role': 'assistant'},
      if (waiting && _widgetDraft.value?.isNotEmpty == true)
        {'id':'__draft__$_activeId','role':'assistant','_stream':true},
      if (waiting) {'id': '__thinking__', '_thinking': true, 'role': 'assistant'},
      if (browserTask != null) {'id': '__browser__$browserTask', '_browser': true, 'role': 'assistant'},
      ...approvals,
    ];
    final timeMarks = history.marks;
    final rowCount = history.regular.length + tail.length;
    // Use the preceding chronological row, including across the draft boundary.
    // Keep separate keys, selection, read markers and lazy list construction.
    BunnyData rowAt(int index) => index < history.regular.length
        ? history.regular[index]
        : tail[index - history.regular.length];

    bool continuesReply(int index, BunnyData row) {
      if (index == 0 || row['role'] != 'assistant' || row['ask'] != null ||
          timeMarks.containsKey(row['id']) || row['segmentStart'] == true) return false;
      final previous = rowAt(index - 1);
      if (previous['_stream'] == true) return true;
      return previous['role'] == 'assistant' && previous['ask'] == null &&
          previous['taskReport'] == null && previous['reportReply'] == null &&
          previous['failure'] == null && previous['text'] is String && (previous['text'] as String).isNotEmpty;
    }

    int? locate(Key key) {
      if (key is! ValueKey<String>) return null;
      final position = history.positions[key.value];
      if (position != null) return rowCount - 1 - position;
      final index = tail.indexWhere((row) => '${row['id']}' == key.value);
      return index < 0 ? null : tail.length - 1 - index;
    }
    final empty = browserTask == null && messages.isEmpty && !waiting && _taskRequests.isEmpty;
    final media = MediaQuery.of(context);
    final topInset = media.padding.top + kToolbarHeight;
    final topPad = topInset + 12;
    final bottomPad = _composerHeight + 8;
    final listPadding = EdgeInsets.fromLTRB(16, topPad, 16, bottomPad);
    final surface = ScrollConfiguration(
      behavior: bunnyNoStretchScrollBehavior,
      child: AnnotatedRegion<SystemUiOverlayStyle>(
        value: dshSystemOverlay(theme.brightness),
        child: Scaffold(
          key: _scaffoldKey,
          onDrawerChanged: (open) => bunnyLog.performance.signal(this,open ? Scene.sidebar : null),
          resizeToAvoidBottomInset: true,
          drawer: wide
              ? null
              : Drawer(
                  width: 320,
                  backgroundColor: colors.surface,
                  child: SafeArea(
                    child: BunnyTaskSidebar(
                      onQuoteTask: quoteTask,
                      onLocateMessage: locateMessage,
                      key: _sidebarKey,
                      call: _taskCall,
                      settings: settings,
                      onOpenTask: _openTaskFromSidebar,
                      onOpenLibrary: _openLibraryFromSidebar,
                      onSchedules: _openSchedules,
                      onProject:_openSpaces,
                      onCreate:()=>_openSpaces(null,true),
                      onSettings:(){_closeSidebar();_preferences();},
                      onSkydive:_openSkydive, onPlugins:_openPlugins,
                      onHistory:(){_closeSidebar();_openHistory('all');},
                      onChat:busy||failed||waiting||sending?null:(){_closeSidebar();_freshSegment();},
                      onSpaces: _openSpaces,
                      onHome: _closeSidebar,
                    ),
                  ),
                ),
          body: SafeArea(
            top: false,
            bottom: false,
            child: Row(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                if (wide)
                  SizedBox(
                    width: bunnyTaskSidebarWidth,
                    child: DecoratedBox(
                      decoration: BoxDecoration(
                        border: Border(right: BorderSide(color: colors.outlineVariant)),
                      ),
                      child: SafeArea(
                        child: BunnyTaskSidebar(
                          onQuoteTask: quoteTask,
                          onLocateMessage: locateMessage,
                          key: _sidebarKey,
                          call: _taskCall,
                          settings: settings,
                          onOpenTask: _openTaskFromSidebar,
                          onOpenLibrary: _openLibraryFromSidebar,
                          onSchedules: _openSchedules,
                          onProject:_openSpaces,
                          onCreate:()=>_openSpaces(null,true),
                          onSettings:(){_closeSidebar();_preferences();},
                          onSkydive:_openSkydive, onPlugins:_openPlugins,
                          onHistory:(){_closeSidebar();_openHistory('all');},
                          onChat:busy||failed||waiting||sending?null:(){_closeSidebar();_freshSegment();},
                          onSpaces: _openSpaces,
                        ),
                      ),
                    ),
                  ),
                Expanded(
                  child: Center(
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(maxWidth: 740),
                      child: Stack(
                  fit: StackFit.expand,
                  children: [
                    if (busy && data != null)
                      Positioned(
                        top: topInset,
                        left: 0,
                        right: 0,
                        child: const LinearProgressIndicator(minHeight: 2),
                      ),
                    Positioned.fill(
                      child: data == null && !failed
                          ? Padding(
                              padding: EdgeInsets.only(top: topPad, bottom: bottomPad),
                              child: const SingleChildScrollView(child: MbotSkeleton(rows: 3)),
                            )
                          : data == null && failed
                          ? Padding(
                              padding: EdgeInsets.only(top: topPad, bottom: bottomPad),
                              child: Center(
                                child: Column(
                                  mainAxisSize: MainAxisSize.min,
                                  children: [
                                    Text(label('连接中断，请核对消息后再发送', 'Connection interrupted')),
                                    const SizedBox(height: 8),
                                    FilledButton.tonal(
                                      key: const Key('bunny.reconnect'),
                                      onPressed: busy ? null : () => _load(),
                                      child: Text(label('重试', 'Retry')),
                                    ),
                                    TextButton(
                                      onPressed: () => exportBunnyLog(context, runtimeTrace: client._diagnostics),
                                      child: Text(label('导出诊断日志', 'Export diagnostics')),
                                    ),
                                  ],
                                ),
                              ),
                            )
                          : MbotPaneTransition(
                              identity: empty,
                              child: empty
                                  ? Padding(
                                      padding: EdgeInsets.only(top: topPad, bottom: bottomPad),
                                      child: Center(
                                        child: SingleChildScrollView(
                                          padding: const EdgeInsets.symmetric(horizontal: 20),
                                          child: Column(
                                            children: [
                                              if (!compact) const BunnyArt(),
                                              const SizedBox(height: 14),
                                              Text(
                                                label('今天想做什么？', 'What’s on your mind?'),
                                                textAlign: TextAlign.center,
                                                style: theme.textTheme.headlineSmall?.copyWith(
                                                  fontWeight: FontWeight.w700,
                                                  letterSpacing: -.6,
                                                ),
                                              ),
                                              const SizedBox(height: 16),
                                              if (ready && !hasModel)
                                                FilledButton.tonalIcon(
                                                  key: const Key('bunny.setupModel'),
                                                  onPressed: _preferences,
                                                  icon: const Icon(Icons.tune_rounded, size: 18),
                                                  label: Text(label('设置模型', 'Set up models')),
                                                ),
                                            ],
                                          ),
                                        ),
                                      ),
                                    )
                                  : NotificationListener<ScrollNotification>(
                                      onNotification: _onScrollNotification,
                                      child: BunnyChatList(
                                          key: ValueKey(_pivotRevision),
                                          controller: scroll, pivot: _pivot == null ? null : ValueKey(_pivot!),
                                          padding: listPadding,
                                          findChildIndexCallback: locate,
                                          itemCount: rowCount + (nextCursor != null ? 1 : 0),
                                          itemBuilder: (context, i) {
                                            if (i >= rowCount) {
                                              return Center(
                                                child: loadingOlder
                                                    ? const Padding(
                                                        padding: EdgeInsets.all(8),
                                                        child: SizedBox(
                                                          width: 18,
                                                          height: 18,
                                                          child: CircularProgressIndicator(strokeWidth: 2),
                                                        ),
                                                      )
                                                    : TextButton(
                                                        key: const Key('bunny.loadOlder'),
                                                        onPressed: _loadOlder,
                                                        child: Text(label('加载更早消息', 'Load older')),
                                                      ),
                                              );
                                            }
                                            final index = rowCount - 1 - i;
                                            final row = rowAt(index);
                                            final continuation = continuesReply(index, row);
                                            final id = '${row['id']}';
                                            final requestEntry = row['_taskRequest'];
                                            final Widget child;
                                            if (row['_browser'] == true) {
                                              child = BunnyBrowserCard(task: browserTask!, call: _browserCall, compact: approvals.isNotEmpty || MediaQuery.viewInsetsOf(context).bottom > 0);
                                            } else if (requestEntry is BunnyTaskInboxEntry) {
                                              child = _taskRequestBubble(requestEntry);
                                            } else if (row['_thinking'] == true) {
                                              child = ValueListenableBuilder<BunnyActivity?>(
                                                valueListenable: _activity,
                                                builder: (_, activity, _) => BunnyThinkingBubble(activity: activity, showAvatar: !continuation),
                                              );
                                            } else if (i < tail.length && row['_stream'] == true) {
                                              child = ValueListenableBuilder<String?>(
                                                valueListenable: _widgetDraft,
                                                builder: (_, text, _) => _assistantBubble({...row, 'text': text ?? ''}, continuation: continuation),
                                              );
                                            } else if (row['role'] == 'user') {
                                              child = _userBubble(row);
                                            } else {
                                              child = _assistantBubble(row, continuation: continuation);
                                            }
                                            final mark = timeMarks[id];
                                            final entry = mark == null
                                                ? child
                                                : Column(
                                                    crossAxisAlignment: CrossAxisAlignment.stretch,
                                                    children: [
                                                      _timeSeparator(context, mark),
                                                      child,
                                                    ],
                                                  );
                                            final anchor = (i >= tail.length || i < approvals.length) &&
                                                row['_pending'] != true && row['_error'] == null && !id.startsWith('local-');
                                            final keyed = anchor ? _ChatAnchor(_mountedRows, id, _ChatDecoration(id, _unread, _highlight, entry)) : entry;
                                            return KeyedSubtree(key: ValueKey(id), child: _arrivals.wrap(
                                              id, keyed, outgoing: row['role'] == 'user',
                                            ));
                                          },
                                        ),
                                    ),
                            ),
                    ),
                    if (!failed && data != null)
                      Positioned(
                        left: 0,
                        right: 0,
                        bottom: _composerHeight + 12,
                        child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
                          ValueListenableBuilder<bool>(
                            valueListenable: _showJumpToBottom,
                            builder: (context, show, _) => show
                                ? _jumpToBottomButton(context)
                                : const SizedBox.shrink(),
                          ),
                          Flexible(child: BunnyUnreadPrompt(unread: _unread, locate: locateMessage)),
                        ]),
                      ),
                    Positioned(top: 0, left: 0, right: 0, child: _topBar(context)),
                    Positioned(
                      left: 0,
                      right: 0,
                      bottom: 0,
                      child: _MeasureSize(
                        onChange: _onComposerSize,
                        child: SafeArea(
                          top: false,
                          left: false,
                          right: false,
                          child: Column(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              if (failed && data != null)
                                Padding(
                                  padding: const EdgeInsets.fromLTRB(20, 4, 20, 2),
                                  child: Row(
                                    children: [
                                      Expanded(
                                        child: Text(
                                          label('连接中断，请核对消息后再发送', 'Connection interrupted'),
                                          style: TextStyle(fontSize: 12.5, color: colors.error),
                                        ),
                                      ),
                                      TextButton(
                                        key: const Key('bunny.reconnect'),
                                        onPressed: busy ? null : () => _load(),
                                        child: Text(label('重试', 'Retry')),
                                      ),
                                    ],
                                  ),
                                ),
                              BunnyApprovalQueue(pendingPermissions,
                                backgroundOnly: liveBrowser && approvals.isEmpty,
                                questions: {for (final e in _taskRequests) if (e.request.kind == 'ask') e.request.requestId},
                                publicBrowserIds: publicBrowserIds, call: client.call, composer: _composer(context, compact),
                                onReconciled: () => _load(reconnect: false)),
                            ],
                          ),
                        ),
                      ),
                    ),
                  ],
                ),
              ),
            ),
          ),
        ],
      ),
          ),
        ),
      ),
    );
    return _ChatVisibility(_visibilityChanged, PerformancePage(bunnyLog.performance, Scene.mainChat.bit |
      (waiting ? Scene.thinking.bit : 0) |
      (waiting && _widgetDraft.value?.isNotEmpty == true ? Scene.stream.bit : 0) |
      (busy || loadingOlder ? Scene.history.bit : 0) |
      (pendingPermissions.isNotEmpty ? Scene.approval.bit : 0), child: surface));
  }
}

class _MeasureSize extends StatefulWidget {
  const _MeasureSize({required this.child, required this.onChange});

  final Widget child;
  final ValueChanged<Size> onChange;

  @override
  State<_MeasureSize> createState() => _MeasureSizeState();
}

class _MeasureSizeState extends State<_MeasureSize> {
  Size? _last;

  @override
  Widget build(BuildContext context) {
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (!mounted) return;
      final box = context.findRenderObject() as RenderBox?;
      if (box == null || !box.hasSize) return;
      final size = box.size;
      if (_last == size) return;
      _last = size;
      widget.onChange(size);
    });
    return widget.child;
  }
}

class BunnyThinkingBubble extends StatelessWidget {
  const BunnyThinkingBubble({super.key, this.agent = false, this.activity, this.showAvatar = true});
  final bool showAvatar;
  final BunnyActivity? activity;
  final bool agent;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    final text = zh ? (activity?.$1 ?? '正在思考') : (activity?.$2 ?? 'Thinking');
    return Padding(
      key: const Key('bunny.thinking'),
      padding: EdgeInsets.symmetric(vertical: agent ? 10 : 12),
      child: Row(children: [
        if (showAvatar) ...const [
          BunnyArt(key: Key('bunny.thinking.avatar'), avatar: true),
          SizedBox(width: 8),
        ],
        Flexible(child: Text(text, maxLines: 2, overflow: TextOverflow.ellipsis, style: TextStyle(fontSize: 14, color: colors.onSurfaceVariant))),
        const SizedBox(width: 6),
        const BunnyThinkingDots(),
      ]),
    );
  }
}
