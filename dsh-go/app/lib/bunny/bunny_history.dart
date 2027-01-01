// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

import '../l10n/l10n.dart';
import 'bunny_tasks.dart';
import 'bunny_theme.dart';
import 'bunny_settings.dart';

part 'bunny_history_hub.dart';

typedef _Row = Map<String, dynamic>;
L10n _labels(BuildContext context) => lookupL10n(Localizations.localeOf(context));
DateTime _time(_Row m) => DateTime.fromMillisecondsSinceEpoch(m['at'] as int);
String _stamp(DateTime d) => d.toString().substring(0, 16);
String _size(dynamic bytes) {
  final n = (bytes as num?) ?? 0;
  if (n < 1024) return '$n B';
  if (n < 1048576) return '${(n / 1024).toStringAsFixed(1)} KiB';
  return '${(n / 1048576).toStringAsFixed(1)} MiB';
}

String _actor(L10n l, String? key) => switch (key) {
  'user' => l.bunnyHistoryUser,
  'assistant' => l.bunnyHistoryAssistant,
  'report' => l.bunnyHistoryReport,
  _ => l.bunnyHistoryRole,
};
String _state(L10n l, String? key) => switch (key) {
  'raw' => l.bunnyHistoryRaw,
  'summary' => l.bunnyHistorySummary,
  'outside' => l.bunnyHistoryOutside,
  'unknown' => l.bunnyHistoryUnknown,
  'task' => l.bunnyHistoryProtected,
  'card' => l.bunnyHistoryCard,
  _ => l.bunnyHistoryStatus,
};
String _source(L10n l, _Row m) {
  final title = m['title'] as String?;
  final place = (title?.isNotEmpty ?? false) ? title : m['task'] ?? l.bunnyHistoryMain;
  return '$place · ${_actor(l, m['role'])} · ${_stamp(_time(m))}';
}

TextSpan _highlight(BuildContext context, String text, String query) {
  final words = query.split(RegExp(r'[\s"]+')).where((w) => w.isNotEmpty && w != 'OR').map(RegExp.escape).toList();
  if (words.isEmpty) return TextSpan(text: text);
  final colors = Theme.of(context).colorScheme;
  final spans = <TextSpan>[];
  var start = 0;
  for (final match in RegExp(words.join('|'), caseSensitive: false).allMatches(text).take(250)) {
    spans.add(TextSpan(text: text.substring(start, match.start)));
    spans.add(
      TextSpan(
        text: match[0],
        style: TextStyle(
          backgroundColor: colors.tertiaryContainer,
          color: colors.onTertiaryContainer,
          fontWeight: FontWeight.bold,
        ),
      ),
    );
    start = match.end;
  }
  spans.add(TextSpan(text: text.substring(start)));
  return TextSpan(children: spans);
}

Future<void> openHistorySource(BuildContext context, BunnyTaskCall call, String id, [String query = '']) async {
  late final load = call('recall', {'op': 'read', 'message_id': id});
  await Navigator.of(context).push(
    BunnySlideRoute.nested<void>(context,
      builder: (context) {
        final l = _labels(context);
        return Scaffold(
          appBar: AppBar(title: Text(l.bunnyHistoryRead)),
          body: SafeArea(
            child: FutureBuilder<_Row>(
              future: load,
              builder: (context, snapshot) {
                if (snapshot.hasError) return Center(child: Text(l.bunnyHistoryUnavailable));
                final data = snapshot.data;
                if (data == null) return const Center(child: CircularProgressIndicator());
                final target = data['item'] as _Row;
                Widget bubble(_Row m) {
                  final selected = m['message_id'] == id;
                  final colors = Theme.of(context).colorScheme;
                  return Card(
                    color: selected ? colors.secondaryContainer : colors.surfaceContainerLow,
                    elevation: 0,
                    child: Padding(
                      padding: const EdgeInsets.all(16),
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Text(_source(l, m), style: Theme.of(context).textTheme.labelMedium),
                          const SizedBox(height: 8),
                          SelectableText.rich(
                            _highlight(
                              context,
                              [m['text'], m['file']].whereType<String>().where((s) => s.isNotEmpty).join('\n'),
                              query,
                            ),
                          ),
                        ],
                      ),
                    ),
                  );
                }

                final before = (data['before'] as List).cast<_Row>().reversed.toList();
                final after = [target, ...(data['after'] as List).cast<_Row>()];
                const center = ValueKey('history.target');
                return CustomScrollView(
                  center: center,
                  anchor: before.isEmpty ? 0 : .18,
                  slivers: [
                    SliverList.builder(itemCount: before.length, itemBuilder: (_, i) => bubble(before[i])),
                    SliverList.builder(key: center, itemCount: after.length, itemBuilder: (_, i) => bubble(after[i])),
                  ],
                );
              },
            ),
          ),
        );
      },
    ),
  );
}

class BunnyHistoryPage extends StatefulWidget {
  const BunnyHistoryPage({
    super.key,
    required this.call,
    this.initialScope = 'all',
    this.outsideOnly = false,
    this.task,
    this.onDeleted,
    this.openNotes,
  });
  final BunnyTaskCall call;
  final String initialScope;
  final bool outsideOnly;
  final String? task;
  final Future<void> Function()? onDeleted;
  final Future<void> Function()? openNotes;
  @override
  State<BunnyHistoryPage> createState() => _BunnyHistoryPageState();
}

class _BunnyHistoryPageState extends State<BunnyHistoryPage> {
  final _input = TextEditingController();
  final _scroll = ScrollController();
  final _rows = <_Row>[];
  final _ids = <String>{};
  late String _scope = widget.task == null ? widget.initialScope : 'id:${widget.task}';
  String _role = '', _stateFilter = '', _file = '', _query = '';
  DateTimeRange? _dates;
  String? _cursor;
  List<_Row> _spaces = [], _tasks = [];
  _Row _stats = {};
  bool _loading = false, _failed = false, _select = false, _deleting = false;
  int _seq = 0;
  @override
  void initState() {
    super.initState();
    _search();
  }

  @override
  void dispose() {
    _input.dispose();
    _scroll.dispose();
    super.dispose();
  }

  Future<void> _search({bool more = false}) async {
    final seq = ++_seq;
    if (!more && _scroll.hasClients) _scroll.jumpTo(0);
    setState(() {
      _failed = false;
      _loading = true;
      if (!more) {
        _rows.clear();
        _ids.clear();
        _cursor = null;
        _query = _input.text.trim();
      }
    });
    final end = _dates?.end;
    try {
      final data = await widget.call('recall', {
        'op': 'list',
        'query': _query,
        if (_scope.startsWith('space:')) 'space': _scope.substring(6) else if (_scope.startsWith('id:')) 'task': _scope.substring(3) else 'scope': _scope,
        if (_role != '') 'role': _role,
        if (_stateFilter != '') 'state': _stateFilter,
        if (_file != '') 'file': _file == 'yes',
        if (end != null) ...{
          'since': _dates!.start.millisecondsSinceEpoch,
          'until': DateTime(end.year, end.month, end.day + 1).millisecondsSinceEpoch - 1,
        },
        if (_cursor != null) 'cursor': _cursor,
      });
      if (!mounted || seq != _seq) return;
      setState(() {
        _spaces = (data['spaces'] as List? ?? []).cast<_Row>();
        _tasks = (data['tasks'] as List).cast<_Row>();
        _stats = Map<String, dynamic>.from(data['stats'] as Map);
        for (final item in (data['items'] as List).cast<_Row>()) {
          _rows.add(widget.outsideOnly && item['state'] != 'outside' ? {...item,'lock':item['state'] ?? 'unknown'} : item);
        }
        _cursor = data['next_cursor'];
      });
    } catch (_) {
      if (mounted && seq == _seq) setState(() => _failed = true);
    } finally {
      if (mounted && seq == _seq) setState(() => _loading = false);
    }
  }

  void _notify(String s) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(s)));
  bool _defaultCandidate(_Row m) => m['lock'] == null && m['state'] == 'outside';
  void _mark(Iterable<_Row> rows) {
    final group = rows.where((m) => m['lock'] == null).map((m) => m['message_id'] as String).toSet();
    if (_ids.union(group).length > 100) {
      _notify(_labels(context).bunnyHistoryLimit);
      return;
    }
    setState(() {
      if (_ids.containsAll(group)) {
        _ids.removeAll(group);
      } else {
        _ids.addAll(group);
      }
    });
  }

  Future<void> _preview() async {
    if (_deleting || _ids.isEmpty) return;
    final l = _labels(context);
    setState(() => _deleting = true);
    try {
      final p = await widget.call('recall', {'op': 'preview', 'ids': _ids.toList(),if(widget.outsideOnly)'outsideOnly':true});
      if (!mounted) return;
      var removeCopies = false;
      final copies = (p['copies'] as int?) ?? 0;
      final reset = (p['summaries'] ?? 0) > 0 || (p['derivedNotes'] ?? 0) > 0;
      final ok = await showDialog<bool>(
        context: context,
        builder: (context) => StatefulBuilder(
          builder: (context, update) {
            final bytes = (p['bytes'] as int) + (removeCopies ? p['copyBytes'] as int : 0);
            return AlertDialog(
              title: Text(l.bunnyHistoryDelete),
              scrollable: true,
              content: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    [
                      '${l.bunnyHistoryMessages}  ${p['messages']}',
                      '${l.bunnyHistoryRaw}  ${p['raw']}',
                      '${l.bunnyHistoryAttachments}  ${p['attachments']}',
                      '${l.bunnyHistoryQuotes}  ${p['quotes']}',
                      '${l.bunnyHistorySummary}  ${p['summaries']}',
                      if (reset) '${l.bunnyHistoryDerived}  ${p['derivedNotes'] ?? 0}',
                    ].join('\n'),
                  ),
                  if (reset) Padding(padding: const EdgeInsets.only(top: 10), child: Text(l.bunnyHistoryRebuild)),
                  if (!widget.outsideOnly && copies > 0)
                    CheckboxListTile(
                      key: const Key('history.copies'),
                      contentPadding: EdgeInsets.zero,
                      value: removeCopies,
                      onChanged: (v) => update(() => removeCopies = v == true),
                      title: Text(l.bunnyHistoryCopies),
                      subtitle: Text('$copies · ${_size(p['copyBytes'])}'),
                    ),
                  const SizedBox(height: 10),
                  Text('${l.bunnyHistoryReusable}  ${_size(bytes)}', style: Theme.of(context).textTheme.titleSmall),
                  const SizedBox(height: 10),
                  Text(l.bunnyHistoryWarning),
                  if (widget.openNotes != null)
                    TextButton(
                      onPressed: () {
                        Navigator.pop(context, false);
                        widget.openNotes!();
                      },
                      child: Text(l.bunnyNotesTitle),
                    ),
                ],
              ),
              actions: [
                TextButton(onPressed: () => Navigator.pop(context, false), child: Text(l.bunnyHistoryCancel)),
                FilledButton(
                  style: FilledButton.styleFrom(backgroundColor: Theme.of(context).colorScheme.error),
                  onPressed: () => Navigator.pop(context, true),
                  child: Text(l.bunnyHistoryDelete),
                ),
              ],
            );
          },
        ),
      );
      if (ok != true || !mounted) return;
      await widget.call('recall', {'op': 'delete', 'token': removeCopies ? p['copyToken'] : p['token']});
      await widget.onDeleted?.call();
      if (!mounted) return;
      _ids.clear();
      _select = false;
      await _search();
    } catch (_) {
      if (mounted) {
        _notify(l.bunnyHistoryConflict);
        _ids.clear();
        await _search();
      }
    } finally {
      if (mounted) setState(() => _deleting = false);
    }
  }

  Future<void> _filters() async {
    final l = _labels(context);
    var scope = _scope, role = _role, file = _file, state = _stateFilter;
    var dates = _dates;
    final options = {
      'all': l.bunnyHistoryAll,
      'main': l.bunnyHistoryMain,
      'tasks': l.bunnyHistoryTasks,
      for (final s in _spaces) 'space:${s['id']}': "${l.bunnySpaces} · ${s['name']}",
      for (final t in _tasks) 'id:${t['id']}': '${t['title']} · ${t['id']}',
    };
    final apply = await showModalBottomSheet<bool>(
      context: context,
      useSafeArea: true,
      isScrollControlled: true,
      showDragHandle: true,
      builder: (context) => StatefulBuilder(
        builder: (context, update) {
          Widget menu(String current, Map<String, String> values, void Function(String) change) =>
              DropdownButton<String>(
                isExpanded: true,
                value: current,
                items: values.entries
                    .map(
                      (e) => DropdownMenuItem(
                        value: e.key,
                        child: Text(e.value, maxLines: 1, overflow: TextOverflow.ellipsis),
                      ),
                    )
                    .toList(),
                onChanged: (v) {
                  if (v != null) update(() => change(v));
                },
              );
          return SafeArea(
            child: SingleChildScrollView(
              padding: const EdgeInsets.fromLTRB(24, 0, 24, 18),
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  Text(l.bunnyHistoryStats, style: Theme.of(context).textTheme.titleMedium),
                  Text(
                    '${l.bunnyHistoryMessages}  ${_size(_stats['messages'])}   ·   ${l.bunnyHistoryAttachments}  ${_size(_stats['attachments'])}   ·   ${l.bunnyHistoryMetadata}  ${_size(_stats['metadata'])}\n${l.bunnyHistoryThumbs}  ${_size(_stats['thumbnails'])}',
                  ),
                  const Divider(height: 28),
                  if (widget.task == null && !widget.outsideOnly) menu(scope, options, (v) => scope = v),
                  menu(role, {
                    for (final k in ['', 'user', 'assistant', 'report']) k: _actor(l, k),
                  }, (v) => role = v),
                  menu(file, {
                    '': l.bunnyHistoryAnyFile,
                    'yes': l.bunnyHistoryFile,
                    'no': l.bunnyHistoryNoFile,
                  }, (v) => file = v),
                  menu(state, {
                    for (final k in ['', 'outside', 'raw', 'summary', 'unknown']) k: _state(l, k),
                  }, (v) => state = v),
                  Row(
                    children: [
                      Expanded(
                        child: TextButton.icon(
                          icon: const Icon(Icons.date_range),
                          label: Text(
                            dates == null
                                ? l.bunnyHistoryDate
                                : '${_stamp(dates!.start).substring(0, 10)} – ${_stamp(dates!.end).substring(0, 10)}',
                          ),
                          onPressed: () async {
                            final range = await showDateRangePicker(
                              context: context,
                              initialDateRange: dates,
                              firstDate: DateTime(1970),
                              lastDate: DateTime.now(),
                            );
                            if (context.mounted && range != null) update(() => dates = range);
                          },
                        ),
                      ),
                      if (dates != null)
                        IconButton(icon: const Icon(Icons.clear), onPressed: () => update(() => dates = null)),
                    ],
                  ),
                  FilledButton(onPressed: () => Navigator.pop(context, true), child: Text(l.bunnyHistorySearch)),
                ],
              ),
            ),
          );
        },
      ),
    );
    if (!mounted || apply != true) return;
    _scope = scope;
    _role = role;
    _file = file;
    _dates = dates;
    _stateFilter = state;
    _ids.clear();
    await _search();
  }

  Widget _tile(_Row row, L10n l) {
    final id = row['message_id'] as String;
    final locked = row['lock'] != null;
    final state = row['state'];
    final text = [row['snippet'], row['file']].whereType<String>().where((s) => s.isNotEmpty).join('\n');
    return ListTile(
      key: ValueKey(id),
      leading: !_select
          ? null
          : locked
          ? const Icon(Icons.lock_outline)
          : Checkbox(value: _ids.contains(id), onChanged: (_) => _mark([row])),
      title: Text.rich(_highlight(context, text, _query), maxLines: 4, overflow: TextOverflow.ellipsis),
      subtitle: Text(
        [
          _source(l, row),
          [_state(l, state), if (locked && row['lock'] != state) _state(l, row['lock'])].join(' · '),
        ].join('\n'),
      ),
      onTap: () => openHistorySource(context, widget.call, id, _query),
      trailing: !_select || locked
          ? null
          : PopupMenuButton<String>(
              onSelected: (v) => _mark(
                _rows.where(
                  (m) => v == 'day'
                      ? DateUtils.isSameDay(_time(m), _time(row))
                      : m['session'] == row['session'] && m['turn'] == row['turn'],
                ),
              ),
              itemBuilder: (_) => [
                PopupMenuItem(value: 'day', child: Text(l.bunnyHistoryDay)),
                PopupMenuItem(value: 'turn', child: Text(l.bunnyHistoryTurn)),
              ],
            ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l = _labels(context);
    final scope = switch (_scope) {
      'all' => l.bunnyHistoryAll,
      'main' => l.bunnyHistoryMain,
      'tasks' => l.bunnyHistoryTasks,
      _ when _scope.startsWith('space:') => _spaces.where((s) => 'space:${s['id']}' == _scope).firstOrNull?['name'] as String? ?? l.bunnySpaces,
      _ => _tasks.where((t) => 'id:${t['id']}' == _scope).firstOrNull?['title'] as String? ?? l.bunnyHistoryTasks,
    };
    final summary = [
      scope,
      if (_role.isNotEmpty) _actor(l, _role),
      if (_file.isNotEmpty) _file == 'yes' ? l.bunnyHistoryFile : l.bunnyHistoryNoFile,
      if (_stateFilter.isNotEmpty) _state(l, _stateFilter),
      if (_dates != null) l.bunnyHistoryDate,
    ].join(' · ');
    return PopScope(
      canPop: !_deleting,
      child: Scaffold(
        appBar: AppBar(
          title: Text(widget.outsideOnly ? 'Bunny' : widget.task != null ? scope : l.bunnyHistoryTitle, maxLines:1,overflow:TextOverflow.ellipsis),
          actions: [
            if (widget.onDeleted != null)
              TextButton(
                onPressed: _deleting
                    ? null
                    : () => setState(() {
                        _select = !_select;
                        _ids.clear();
                      }),
                child: Text(_select ? l.bunnyHistoryCancel : l.bunnyHistoryChoose),
              ),
          ],
        ),
        body: SafeArea(
          child: AbsorbPointer(
            absorbing: _deleting,
            child: Center(
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 740),
                child: Column(
                  children: [
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 16),
                      child: TextField(
                        key: const Key('history.query'),
                        controller: _input,
                        maxLength: 200,
                        textInputAction: TextInputAction.search,
                        onSubmitted: (_) => _search(),
                        decoration: InputDecoration(
                          hintText: l.bunnyHistoryHint,
                          counterText: '',
                          border: const OutlineInputBorder(),
                          suffixIcon: IconButton(
                            icon: const Icon(Icons.search),
                            tooltip: l.bunnyHistorySearch,
                            onPressed: () => _search(),
                          ),
                        ),
                      ),
                    ),
                    Padding(
                      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 6),
                      child: Text(l.bunnyHistoryPrivacy, style: Theme.of(context).textTheme.bodySmall),
                    ),
                    Row(
                      children: [
                        Expanded(
                          child: TextButton.icon(
                            key: const Key('history.filters'),
                            icon: const Icon(Icons.tune),
                            label: Text(summary, maxLines: 1, overflow: TextOverflow.ellipsis),
                            onPressed: _filters,
                          ),
                        ),
                        if (_select)
                          IconButton(
                            tooltip: '${l.bunnyHistoryPage} (${_rows.where(_defaultCandidate).length})',
                            icon: const Icon(Icons.select_all),
                            onPressed: () => _mark(_rows.where(_defaultCandidate)),
                          ),
                        IconButton(
                          tooltip: l.bunnyHistoryRefresh,
                          icon: const Icon(Icons.refresh),
                          onPressed: () {
                            _ids.clear();
                            _search();
                          },
                        ),
                      ],
                    ),
                    if (_loading || (_deleting && ModalRoute.isCurrentOf(context) == true))
                      const LinearProgressIndicator(),
                    Expanded(
                      child: ListView.builder(
                        controller: _scroll,
                        keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                        itemCount: _rows.length + 1,
                        itemBuilder: (context, i) {
                          if (i < _rows.length) return _tile(_rows[i], l);
                          if (_loading) return const SizedBox.shrink();
                          if (_failed) {
                            return TextButton(
                              onPressed: () => _search(more: _cursor != null),
                              child: Text(l.bunnyHistoryError),
                            );
                          }
                          if (_cursor != null) {
                            return TextButton(onPressed: () => _search(more: true), child: Text(l.bunnyHistoryMore));
                          }
                          return _rows.isEmpty ? Center(child: Text(l.bunnyHistoryEmpty)) : const SizedBox(height: 12);
                        },
                      ),
                    ),
                    if (_select)
                      Padding(
                        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 6),
                        child: Wrap(
                          crossAxisAlignment: WrapCrossAlignment.center,
                          children: [
                            Text('${l.bunnyHistorySelected} ${_ids.length}'),
                            IconButton(
                              tooltip: l.bunnyHistoryClear,
                              icon: const Icon(Icons.clear),
                              onPressed: () => setState(_ids.clear),
                            ),
                            FilledButton(onPressed: _ids.isEmpty ? null : _preview, child: Text(l.bunnyHistoryPreview)),
                          ],
                        ),
                      ),
                  ],
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
