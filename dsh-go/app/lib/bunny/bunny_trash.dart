// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_files.dart';

L10n _fileLabels(BuildContext context) => lookupL10n(Localizations.localeOf(context));

class _BunnyTrashPage extends StatefulWidget {
  const _BunnyTrashPage(this.call);
  final BunnyFilesCall call;
  @override
  State<_BunnyTrashPage> createState() => _BunnyTrashPageState();
}

class _BunnyTrashPageState extends State<_BunnyTrashPage> {
  List<Map<String, dynamic>> _items = [];
  String? _version;
  bool _loading = true, _acting = false, _failed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() => _loading = true);
    try {
      final snapshot = await widget.call('files', {'op': 'listTrash'});
      if (!mounted) return;
      _items = (snapshot['items'] as List).cast<Map<String, dynamic>>();
      _version = snapshot['version'] as String;
      _failed = false;
    } catch (_) {
      _failed = true;
    } finally {
      if (mounted) setState(() => _loading = false);
    }
  }

  Future<void> _change(String op, [Map<String, dynamic>? item]) async {
    if (_loading || _acting || _failed) return;
    final l = _fileLabels(context);
    final version = item?['version'] ?? _version;
    if (op != 'restoreTrash') {
      final title = item == null ? l.bunnyTrashClear : l.bunnyTrashPurge;
      final selected = item == null ? _items : [item];
      final files = selected.fold<int>(0, (n, e) => n + (e['files'] as int));
      final confirmed = await showBunnyDeleteConfirmDialog(
        context,
        title: title,
        confirmLabel: title,
        message: [
          if (item != null) '/${item['path']}',
          '${l.bunnyTrashCount}  ${selected.length}   ·   ${l.bunnyTrashFiles}  $files',
          l.bunnyTrashIrreversible,
        ].join('\n'),
      );
      if (!mounted || !confirmed) return;
    }
    setState(() => _acting = true);
    try {
      final result = await widget.call('files', {'op': op, if (item != null) 'id': item['id'], 'version': version});
      if (mounted && op == 'restoreTrash') {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text('${l.bunnyTrashRestored} /${result['path']}')));
      }
    } catch (e) {
      if (mounted) {
        ScaffoldMessenger.of(
          context,
        ).showSnackBar(SnackBar(content: Text(e is BunnyConflictException ? l.bunnyTrashStale : l.bunnyTrashFailed)));
      }
    } finally {
      if (mounted) {
        setState(() => _acting = false);
        await _load();
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = _fileLabels(context);
    final colors = Theme.of(context).colorScheme;
    final total = _items.fold<int>(0, (n, e) => n + (e['bytes'] as int));
    return PopScope(
      canPop: !_acting,
      child: Scaffold(
        appBar: AppBar(
          title: Text(l.bunnyTrashTitle),
          actions: [
            TextButton(
              key: const Key('bunny.trash.empty'),
              onPressed: _items.isEmpty || _loading || _failed || _acting ? null : () => _change('emptyTrash'),
              style: TextButton.styleFrom(foregroundColor: colors.error),
              child: Text(l.bunnyTrashClear),
            ),
          ],
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 740),
              child: _loading
                  ? const Center(child: CircularProgressIndicator())
                  : _failed
                  ? Center(
                      child: TextButton(onPressed: _load, child: Text(l.bunnyTrashRetry)),
                    )
                  : _items.isEmpty
                  ? Center(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Icon(Icons.delete_outline_rounded, size: 48, color: colors.onSurfaceVariant),
                          const SizedBox(height: 12),
                          Text(l.bunnyTrashEmpty, style: Theme.of(context).textTheme.titleMedium),
                        ],
                      ),
                    )
                  : ListView.builder(
                      itemCount: _items.length + 1,
                      itemBuilder: (context, i) {
                        if (i == 0) {
                          return Container(
                            margin: const EdgeInsets.fromLTRB(16, 12, 16, 10),
                            decoration: BoxDecoration(
                              color: colors.surfaceContainer,
                              borderRadius: BorderRadius.circular(18),
                            ),
                            padding: const EdgeInsets.all(16),
                            child: Column(
                              crossAxisAlignment: CrossAxisAlignment.start,
                              children: [
                                Text(
                                  '${l.bunnyTrashCount}  ${_items.length}  ·  ${bunnyFileSize(total)}',
                                  style: Theme.of(context).textTheme.titleMedium,
                                ),
                                const SizedBox(height: 6),
                                Text(l.bunnyTrashHint, style: TextStyle(color: colors.onSurfaceVariant)),
                              ],
                            ),
                          );
                        }
                        final e = _items[i - 1];
                        final path = e['path'] as String;
                        final folder = e['kind'] == 'folder';
                        final count = folder ? ' · ${l.bunnyTrashFiles} ${e['files']}' : '';
                        return ListTile(
                          key: ValueKey(e['id']),
                          leading: _LibraryIcon(folder ? 'folder' : 'other'),
                          contentPadding: const EdgeInsets.only(left: 16, right: 4),
                          minLeadingWidth: 42,
                          horizontalTitleGap: 12,
                          title: Text(path.split('/').last, maxLines: 2, overflow: TextOverflow.ellipsis),
                          subtitle: Text(
                            '/$path\n${bunnyFileDate(e['deletedAt'])} · ${bunnyFileSize(e['bytes'])}$count',
                            style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
                          ),
                          trailing: Row(
                            mainAxisSize: MainAxisSize.min,
                            children: [
                              IconButton(
                                key: Key("bunny.trash.restore.${e['id']}"),
                                tooltip: l.bunnyTrashRestore,
                                onPressed: _acting ? null : () => _change('restoreTrash', e),
                                icon: const Icon(Icons.restore),
                              ),
                              IconButton(
                                key: Key("bunny.trash.purge.${e['id']}"),
                                tooltip: l.bunnyTrashPurge,
                                onPressed: _acting ? null : () => _change('purgeTrash', e),
                                icon: Icon(Icons.delete_forever_outlined, color: colors.error),
                              ),
                            ],
                          ),
                        );
                      },
                    ),
            ),
          ),
        ),
      ),
    );
  }
}
