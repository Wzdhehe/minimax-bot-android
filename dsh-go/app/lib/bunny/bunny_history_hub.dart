// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_history.dart';

class BunnyHistoryHub extends StatefulWidget {
  const BunnyHistoryHub({
    super.key,
    required this.call,
    required this.settings,
    required this.onDeleted,
    required this.openNotes,
  });
  final BunnyTaskCall call;
  final BunnySettings settings;
  final Future<void> Function() onDeleted, openNotes;
  @override
  State<BunnyHistoryHub> createState() => _HubState();
}

class _HubState extends State<BunnyHistoryHub> {
  List<_Row> tasks = [];
  int archive = 0, expiry = 0;
  bool busy = false, loaded = false;
  L10n get l => _labels(context);
  @override
  void initState() {
    super.initState();
    run(load);
  }

  Future<_Row> recall(String op, [_Row data = const {}]) => widget.call('recall', {'op': op, ...data});
  Future<void> load() async {
    final days = await widget.settings.archiveDays();
    final data = await recall('directory');
    archive = days;
    expiry = days == 0 ? 0 : data['policy']?['expiry'] ?? 0;
    tasks = (data['tasks'] as List? ?? []).cast<_Row>();
    loaded = true;
  }

  void notify(String text) => ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
  Future<void> run(Future<void> Function() action) async {
    if (busy) return;
    setState(() => busy = true);
    try {
      await action();
    } catch (_) {
      if (mounted) notify(l.bunnyHistoryError);
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Future<bool> confirm(String title, String info, String ok) async =>
      await showDialog<bool>(
        context: context,
        builder: (c) => AlertDialog(
          title: Text(title),
          content: Text(info),
          actions: [
            TextButton(onPressed: () => Navigator.pop(c), child: Text(l.bunnyHistoryCancel)),
            FilledButton(onPressed: () => Navigator.pop(c, true), child: Text(ok)),
          ],
        ),
      ) ??
      false;

  Future<void> clear([String? id]) async {
    final args = <String, dynamic>{
      if (id != null) ...{'scope': 'task', 'task': id},
    };
    final plan = await recall(id == null ? 'outsidePreview' : 'clearPreview', args);
    if (!mounted) return;
    final count = (plan['messages'] as int) + (plan['events'] as int? ?? 0);
    if (count == 0) return notify(l.bunnyHistoryNone);
    final title = id == null ? l.bunnyHistoryOutsideClear : l.bunnyHistoryClearOne;
    if (!await confirm(
          '$title ($count)',
          id == null ? l.bunnyHistoryOutsideHint : l.bunnyPrefClearTaskInfo,
          l.bunnyPrefClear,
        ) ||
        !mounted)
      return;
    await recall(id == null ? 'delete' : 'clearHistory', {...args, 'token': plan['token']});
    if (id == null) await widget.onDeleted();
    if (mounted) await load();
  }

  Future<void> rename(_Row row) async {
    String name = row['title'];
    final result = await showDialog<String>(
      context: context,
      builder: (c) => AlertDialog(
        title: Text(l.bunnyHistoryRename),
        content: TextFormField(initialValue: name, maxLength: 60, autofocus: true, onChanged: (v) => name = v.trim()),
        actions: [
          TextButton(onPressed: () => Navigator.pop(c), child: Text(l.bunnyHistoryCancel)),
          TextButton(
            onPressed: () {
              if (name.isNotEmpty) Navigator.pop(c, name);
            },
            child: Text(MaterialLocalizations.of(c).okButtonLabel),
          ),
        ],
      ),
    );
    if (result == null || !mounted) return;
    await recall('renameTask', {'task': row['id'], 'title': result});
    if (mounted) await load();
  }

  String days(int d) => d == 0 ? l.bunnyPrefOff : '$d ${l.bunnyPrefDay}';
  Future<void> policy(int value) async {
    if (value == expiry) return;
    if (value > 0 &&
        !await confirm(
          '${l.bunnyHistoryExpiry} · ${days(value)}',
          l.bunnyHistoryExpiryHint,
          MaterialLocalizations.of(context).okButtonLabel,
        ))
      return;
    if (!mounted) return;
    await recall('historyPolicy', {'archive': archive, 'expiry': value});
    await load();
  }

  void open({String? task, bool main = false}) async {
    await Navigator.push<void>(
      context,
      BunnySlideRoute.nested<void>(context,
        builder: (_) => BunnyHistoryPage(
          call: widget.call,
          initialScope: main ? 'main' : 'all',
          outsideOnly: main,
          task: task,
          onDeleted: main ? widget.onDeleted : null,
          openNotes: widget.openNotes,
        ),
      ),
    );
    if (mounted) await run(load);
  }

  Widget tile(_Row row) {
    final id = row['id'] as String;
    final ended = row['ended'] == true;
    String date(int ms) => _stamp(DateTime.fromMillisecondsSinceEpoch(ms));
    return ListTile(
      title: Text(row['title'], maxLines: 2, overflow: TextOverflow.ellipsis),
      subtitle: Text(
        [
          if (row['updated'] > 0) date(row['updated']),
          if (!ended) l.bunnyHistoryLive,
          if (row['archived'] == true) l.bunnyHistoryArchivedLabel,
          if (row['expires'] > 0) '${l.bunnyHistoryDue} ${date(row['expires'])}',
        ].join(' · '),
      ),
      onTap: busy ? null : () => open(task: id),
      trailing: PopupMenuButton<String>(
        enabled: !busy,
        onSelected: (v) => run(() => v == 'rename' ? rename(row) : clear(id)),
        itemBuilder: (_) => [
          PopupMenuItem(value: 'rename', child: Text(l.bunnyHistoryRename)),
          PopupMenuItem(value: 'clear', enabled: ended, child: Text(l.bunnyHistoryClearOne)),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(
      title: Text(l.bunnyHistoryTitle),
      actions: [
        IconButton(
          tooltip: l.bunnyHistoryAllSearch,
          onPressed: busy ? null : () => open(),
          icon: const Icon(Icons.search),
        ),
      ],
    ),
    body: SafeArea(
      child: RefreshIndicator(
        onRefresh: () => run(load),
        child: ListView.builder(
          physics: const AlwaysScrollableScrollPhysics(),
          itemCount: tasks.length + 1,
          itemBuilder: (_, i) => i > 0
              ? tile(tasks[i - 1])
              : Column(
                  children: [
                    if (busy && !loaded) const LinearProgressIndicator(),
                    if (!loaded && !busy) TextButton(onPressed: () => run(load), child: Text(l.bunnyHistoryRefresh)),
                    ListTile(
                      leading: const Icon(Icons.chat_outlined),
                      title: const Text('Bunny'),
                      trailing: const Icon(Icons.chevron_right),
                      onTap: busy ? null : () => open(main: true),
                    ),
                    ListTile(
                      title: Text(l.bunnyHistoryOutsideClear),
                      subtitle: Text(l.bunnyHistoryOutsideHint),
                      leading: const Icon(Icons.cleaning_services_outlined),
                      onTap: busy ? null : () => run(clear),
                    ),
                    const Divider(),
                    ListTile(title: Text(l.bunnyHistoryTasksHeading, style: Theme.of(context).textTheme.titleMedium)),
                    ListTile(
                      title: Text(l.bunnyHistoryExpiry),
                      subtitle: Text(archive == 0 ? l.bunnyHistoryArchiveFirst : l.bunnyHistoryExpiryHint),
                      trailing: DropdownButton<int>(
                        value: expiry,
                        items: [
                          for (final v in [0, 1, 3, 7, 14, 30, 60, 90])
                            DropdownMenuItem(value: v, child: Text(days(v))),
                        ],
                        onChanged: busy || archive == 0 ? null : (v) => run(() => policy(v!)),
                      ),
                    ),
                  ],
                ),
        ),
      ),
    ),
  );
}
