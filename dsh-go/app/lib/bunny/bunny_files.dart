// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:flutter/material.dart';

import 'bunny_theme.dart';

typedef BunnyFilesCall = Future<Map<String, dynamic>> Function(String action, [Map<String, dynamic>? body]);

class BunnyFileEntry {
  BunnyFileEntry({
    required this.id,
    required this.name,
    required this.folder,
    required this.mime,
    required this.size,
    required this.type,
    required this.createdAt,
    required this.updatedAt,
    required this.source,
  });

  factory BunnyFileEntry.fromMap(Map<String, dynamic> map) => BunnyFileEntry(
    id: '${map['id']}',
    name: '${map['name']}',
    folder: '${map['folder'] ?? ''}',
    mime: '${map['mime'] ?? 'application/octet-stream'}',
    size: (map['size'] as num?)?.toInt() ?? 0,
    type: '${map['type'] ?? 'other'}',
    createdAt: (map['createdAt'] as num?)?.toInt() ?? 0,
    updatedAt: (map['updatedAt'] as num?)?.toInt() ?? 0,
    source: '${map['source'] ?? 'agent'}',
  );

  final String id, name, folder, mime, type, source;
  final int size, createdAt, updatedAt;
  String get path => folder.isEmpty ? name : '$folder/$name';
}

class BunnyFolderEntry {
  BunnyFolderEntry({
    required this.path,
    required this.name,
    required this.parent,
    required this.createdAt,
    required this.updatedAt,
  });

  factory BunnyFolderEntry.fromMap(Map<String, dynamic> map) => BunnyFolderEntry(
    path: '${map['path']}',
    name: '${map['name'] ?? '${map['path']}'.split('/').last}',
    parent: '${map['parent'] ?? ''}',
    createdAt: (map['createdAt'] as num?)?.toInt() ?? 0,
    updatedAt: (map['updatedAt'] as num?)?.toInt() ?? 0,
  );

  final String path, name, parent;
  final int createdAt, updatedAt;
}

bool _zh(BuildContext context) => Localizations.localeOf(context).languageCode == 'zh';

String bunnyFileTypeLabel(BuildContext context, String type) {
  final zh = _zh(context);
  return switch (type) {
    'doc' => zh ? '文档' : 'Document',
    'code' => zh ? '代码' : 'Code',
    'image' => zh ? '图片' : 'Image',
    'video' => zh ? '视频' : 'Video',
    _ => zh ? '其他' : 'Other',
  };
}

String bunnyFileTypeTag(BuildContext context, String type, String name) {
  final dot = name.lastIndexOf('.');
  final ext = dot < 0 ? '' : name.substring(dot + 1).toUpperCase();
  if (ext.isNotEmpty && ext.length <= 6) return ext;
  return switch (type) {
    'doc' => 'DOC',
    'code' => 'CODE',
    'image' => 'IMG',
    'video' => 'VIDEO',
    _ => 'FILE',
  };
}

IconData bunnyFileIcon(String type) => switch (type) {
  'doc' => Icons.article_outlined,
  'code' => Icons.code_rounded,
  'image' => Icons.image_outlined,
  'video' => Icons.video_library_outlined,
  _ => Icons.insert_drive_file_outlined,
};

String bunnyFileSize(int bytes) {
  if (bytes < 1024) return '$bytes B';
  if (bytes < 1024 * 1024) return '${(bytes / 1024).toStringAsFixed(1)} KB';
  return '${(bytes / (1024 * 1024)).toStringAsFixed(1)} MB';
}

String bunnyFileDate(int ms) {
  final d = DateTime.fromMillisecondsSinceEpoch(ms);
  String two(int n) => n.toString().padLeft(2, '0');
  return '${d.year}-${two(d.month)}-${two(d.day)} ${two(d.hour)}:${two(d.minute)}';
}

String bunnyTimeLabel(BuildContext context, int ms) {
  final diff = DateTime.now().difference(DateTime.fromMillisecondsSinceEpoch(ms));
  final zh = _zh(context);
  if (diff.inSeconds < 60) return zh ? '刚刚' : 'just now';
  if (diff.inMinutes < 60) return zh ? '${diff.inMinutes}分钟前' : '${diff.inMinutes}m ago';
  if (diff.inHours < 24) return zh ? '${diff.inHours}小时前' : '${diff.inHours}h ago';
  if (diff.inDays < 30) return zh ? '${diff.inDays}天前' : '${diff.inDays}d ago';
  return bunnyFileDate(ms);
}

class BunnyFileCard extends StatelessWidget {
  const BunnyFileCard({
    super.key,
    required this.file,
    required this.onOpen,
    required this.onRename,
    required this.onMove,
    required this.onShowInLibrary,
  });

  final BunnyFileEntry file;
  final VoidCallback onOpen;
  final VoidCallback onRename;
  final VoidCallback onMove;
  final VoidCallback onShowInLibrary;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final zh = _zh(context);
    return Container(
      key: Key('bunny.filecard.${file.id}'),
      margin: const EdgeInsets.only(top: 8),
      padding: const EdgeInsets.fromLTRB(12, 10, 6, 10),
      decoration: BoxDecoration(
        color: colors.surfaceContainerLow,
        borderRadius: BorderRadius.circular(16),
        border: Border.all(color: colors.outlineVariant),
      ),
      child: Row(
        children: [
          Container(
            width: 38,
            height: 38,
            decoration: BoxDecoration(color: colors.primaryContainer, borderRadius: BorderRadius.circular(11)),
            child: Icon(bunnyFileIcon(file.type), color: colors.primary, size: 20),
          ),
          const SizedBox(width: 10),
          Expanded(
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(
                  file.name,
                  maxLines: 1,
                  overflow: TextOverflow.ellipsis,
                  style: TextStyle(fontSize: 14, fontWeight: FontWeight.w600, color: colors.onSurface),
                ),
                const SizedBox(height: 2),
                Text(
                  '${bunnyFileTypeTag(context, file.type, file.name)} · ${bunnyFileSize(file.size)}',
                  style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant),
                ),
              ],
            ),
          ),
          TextButton(
            key: Key('bunny.filecard.open.${file.id}'),
            onPressed: onOpen,
            child: Text(zh ? '打开文件' : 'Open'),
          ),
          PopupMenuButton<String>(
            key: Key('bunny.filecard.menu.${file.id}'),
            tooltip: zh ? '更多操作' : 'More',
            onSelected: (value) {
              if (value == 'rename') onRename();
              if (value == 'move') onMove();
              if (value == 'library') onShowInLibrary();
            },
            itemBuilder: (context) => [
              PopupMenuItem(value: 'rename', child: Text(zh ? '重命名' : 'Rename')),
              PopupMenuItem(value: 'move', child: Text(zh ? '移动' : 'Move')),
              PopupMenuItem(value: 'library', child: Text(zh ? '在交付物空间查看' : 'Show in deliverables')),
            ],
          ),
        ],
      ),
    );
  }
}

Future<bool> showBunnyRenameFileDialog(
  BuildContext context,
  BunnyFilesCall call,
  BunnyFileEntry file,
) async {
  final zh = _zh(context);
  final name = await showDialog<String>(
    context: context,
    builder: (context) => _BunnyPromptDialog(
      title: zh ? '重命名' : 'Rename',
      hint: zh ? '文件名' : 'File name',
      initial: file.name,
      fieldKey: const Key('bunny.files.renameField'),
      confirmKey: const Key('bunny.files.renameConfirm'),
      maxLength: 200,
    ),
  );
  if (name == null || name.isEmpty || name == file.name) return false;
  try {
    await call('files', {'op': 'renameFile', 'id': file.id, 'name': name});
    return true;
  } catch (_) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(zh ? '重命名失败' : 'Rename failed')),
      );
    }
    return false;
  }
}

Future<List<BunnyFolderEntry>> _allFolders(BunnyFilesCall call) async {
  final result = await call('files', {'op': 'list'});
  return (result['folders'] as List? ?? const [])
      .whereType<Map>()
      .map((e) => BunnyFolderEntry.fromMap(Map<String, dynamic>.from(e)))
      .toList();
}

Future<String?> pickBunnyFolder(
  BuildContext context,
  BunnyFilesCall call, {
  String? exclude,
  String newFolderParent = '',
}) async {
  final zh = _zh(context);
  List<BunnyFolderEntry> folders;
  try {
    folders = await _allFolders(call);
  } catch (_) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(zh ? '无法读取文件夹' : 'Could not load folders')),
      );
    }
    return null;
  }
  if (!context.mounted) return null;
  final usable = folders.where((f) {
    if (exclude == null || exclude.isEmpty) return true;
    return f.path != exclude && !f.path.startsWith('$exclude/');
  }).toList();
  final choice = await showModalBottomSheet<String>(
    context: context,
    showDragHandle: true,
    isScrollControlled: true,
    builder: (context) => SafeArea(
      child: ConstrainedBox(
        constraints: BoxConstraints(maxHeight: MediaQuery.sizeOf(context).height * .7),
        child: ListView(
          shrinkWrap: true,
          padding: const EdgeInsets.only(bottom: 16),
          children: [
            Padding(
              padding: const EdgeInsets.fromLTRB(20, 0, 20, 10),
              child: Text(
                zh ? '选择文件夹' : 'Choose folder',
                style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
              ),
            ),
            ListTile(
              key: const Key('bunny.folder.pick.root'),
              leading: const Icon(Icons.home_outlined),
              title: Text(zh ? '全部文件' : 'All files'),
              onTap: () => Navigator.pop(context, ''),
            ),
            for (final folder in usable)
              ListTile(
                key: Key('bunny.folder.pick.${folder.path}'),
                leading: const Icon(Icons.folder_outlined),
                title: Text(folder.path, maxLines: 2, overflow: TextOverflow.ellipsis),
                onTap: () => Navigator.pop(context, folder.path),
              ),
            ListTile(
              key: const Key('bunny.folder.pick.new'),
              leading: const Icon(Icons.create_new_folder_outlined),
              title: Text(zh ? '新建文件夹' : 'New folder'),
              onTap: () => Navigator.pop(context, '__new__'),
            ),
          ],
        ),
      ),
    ),
  );
  if (choice == null || !context.mounted) return null;
  if (choice != '__new__') return choice;
  final name = await promptBunnyName(
    context,
    title: zh ? '新建文件夹' : 'New folder',
    hint: zh ? '文件夹名称' : 'Folder name',
  );
  if (name == null || name.isEmpty || !context.mounted) return null;
  try {
    final result = await call('files', {'op': 'mkdir', 'parent': newFolderParent, 'name': name});
    return '${result['folder']?['path'] ?? name}';
  } catch (_) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(zh ? '创建文件夹失败' : 'Could not create folder')),
      );
    }
    return null;
  }
}

Future<bool> showBunnyMoveFileDialog(
  BuildContext context,
  BunnyFilesCall call,
  BunnyFileEntry file, {
  String newFolderParent = '',
}) async {
  final zh = _zh(context);
  final target = await pickBunnyFolder(context, call, newFolderParent: newFolderParent);
  if (target == null || target == file.folder) return false;
  try {
    await call('files', {'op': 'moveFile', 'id': file.id, 'folder': target});
    return true;
  } catch (_) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(zh ? '移动失败' : 'Move failed')),
      );
    }
    return false;
  }
}

Future<String?> promptBunnyName(
  BuildContext context, {
  required String title,
  required String hint,
  String initial = '',
}) => showDialog<String>(
  context: context,
  builder: (context) => _BunnyPromptDialog(
    title: title,
    hint: hint,
    initial: initial,
    fieldKey: const Key('bunny.files.nameField'),
    confirmKey: const Key('bunny.files.nameConfirm'),
    maxLength: 80,
  ),
);

class _BunnyPromptDialog extends StatefulWidget {
  const _BunnyPromptDialog({
    required this.title,
    required this.hint,
    required this.initial,
    required this.fieldKey,
    required this.confirmKey,
    required this.maxLength,
  });

  final String title, hint, initial;
  final Key fieldKey, confirmKey;
  final int maxLength;

  @override
  State<_BunnyPromptDialog> createState() => _BunnyPromptDialogState();
}

class _BunnyPromptDialogState extends State<_BunnyPromptDialog> {
  late final TextEditingController _controller = TextEditingController(text: widget.initial);

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final zh = _zh(context);
    return AlertDialog(
      title: Text(widget.title),
      content: TextField(
        key: widget.fieldKey,
        controller: _controller,
        autofocus: true,
        maxLength: widget.maxLength,
        decoration: InputDecoration(hintText: widget.hint),
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: Text(zh ? '取消' : 'Cancel')),
        FilledButton(
          key: widget.confirmKey,
          onPressed: () => Navigator.pop(context, _controller.text.trim()),
          child: Text(zh ? '确定' : 'OK'),
        ),
      ],
    );
  }
}

class BunnyFileViewerPage extends StatefulWidget {
  const BunnyFileViewerPage({super.key, required this.call, required this.fileId, this.onChanged});
  final BunnyFilesCall call;
  final String fileId;
  final Future<void> Function()? onChanged;

  @override
  State<BunnyFileViewerPage> createState() => _BunnyFileViewerPageState();
}

class _BunnyFileViewerPageState extends State<BunnyFileViewerPage> {
  BunnyFileEntry? _file;
  String? _text;
  bool _loading = true, _failed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _failed = false;
    });
    try {
      final result = await widget.call('files', {'op': 'read', 'id': widget.fileId});
      if (!mounted) return;
      setState(() {
        _file = BunnyFileEntry.fromMap(result);
        _text = result['text'] as String? ?? '';
        _loading = false;
      });
    } catch (_) {
      if (mounted) {
        setState(() {
          _loading = false;
          _failed = true;
        });
      }
    }
  }

  Future<void> _changed() async {
    await _load();
    await widget.onChanged?.call();
  }

  @override
  Widget build(BuildContext context) {
    final zh = _zh(context);
    final colors = Theme.of(context).colorScheme;
    final file = _file;
    return ScrollConfiguration(
      behavior: bunnyNoStretchScrollBehavior,
      child: Scaffold(
        appBar: AppBar(
          title: Text(file?.name ?? (zh ? '打开文件' : 'Open file'), maxLines: 1, overflow: TextOverflow.ellipsis),
          actions: [
            if (file != null)
              PopupMenuButton<String>(
                key: const Key('bunny.viewer.menu'),
                tooltip: zh ? '更多操作' : 'More',
                onSelected: (value) async {
                  if (value == 'rename') {
                    if (await showBunnyRenameFileDialog(context, widget.call, file)) await _changed();
                  } else if (value == 'move') {
                    if (await showBunnyMoveFileDialog(context, widget.call, file)) await _changed();
                  }
                },
                itemBuilder: (context) => [
                  PopupMenuItem(value: 'rename', child: Text(zh ? '重命名' : 'Rename')),
                  PopupMenuItem(value: 'move', child: Text(zh ? '移动' : 'Move')),
                ],
              ),
          ],
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 740),
              child: _loading
                  ? const Center(child: CircularProgressIndicator())
                  : _failed || file == null
                  ? Center(
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        children: [
                          Text(zh ? '无法打开文件' : 'Could not open file'),
                          const SizedBox(height: 8),
                          TextButton(onPressed: _load, child: Text(zh ? '重试' : 'Retry')),
                        ],
                      ),
                    )
                  : ListView(
                      padding: const EdgeInsets.fromLTRB(20, 12, 20, 28),
                      children: [
                        Wrap(
                          spacing: 8,
                          runSpacing: 8,
                          children: [
                            Chip(label: Text(bunnyFileTypeLabel(context, file.type))),
                            Chip(label: Text(bunnyFileSize(file.size))),
                            if (file.folder.isNotEmpty) Chip(label: Text(file.folder)),
                            Chip(label: Text(bunnyFileDate(file.updatedAt))),
                          ],
                        ),
                        const SizedBox(height: 14),
                        Container(
                          padding: const EdgeInsets.all(14),
                          decoration: BoxDecoration(
                            color: colors.surfaceContainerLow,
                            borderRadius: BorderRadius.circular(16),
                            border: Border.all(color: colors.outlineVariant),
                          ),
                          child: SelectableText(
                            (_text ?? '').isEmpty ? (zh ? '（空文件）' : '(empty file)') : _text!,
                            style: TextStyle(fontSize: 15, height: 1.6, color: colors.onSurface),
                          ),
                        ),
                      ],
                    ),
            ),
          ),
        ),
      ),
    );
  }
}

class BunnyDeliverablesPage extends StatefulWidget {
  const BunnyDeliverablesPage({super.key, required this.call});
  final BunnyFilesCall call;

  @override
  State<BunnyDeliverablesPage> createState() => _BunnyDeliverablesPageState();
}

class _BunnyDeliverablesPageState extends State<BunnyDeliverablesPage> {
  final _search = TextEditingController();
  Timer? _debounce;
  String _folder = '';
  String _query = '';
  String _type = 'all';
  String _sort = 'time_desc';
  List<BunnyFileEntry> _files = [];
  List<BunnyFolderEntry> _folders = [];
  bool _loading = false, _loaded = false, _failed = false;
  int _generation = 0;

  bool get _zh => _zhContext(context);
  bool _zhContext(BuildContext context) => Localizations.localeOf(context).languageCode == 'zh';
  String _label(String zh, String en) => _zh ? zh : en;

  @override
  void initState() {
    super.initState();
    _load();
  }

  @override
  void dispose() {
    _debounce?.cancel();
    _search.dispose();
    super.dispose();
  }

  Future<void> _load() async {
    final id = ++_generation;
    setState(() {
      _loading = true;
      _failed = false;
    });
    try {
      final result = await widget.call('files', {
        'op': 'list',
        'folder': _folder,
        'query': _query,
        'type': _type,
        'sort': _sort,
      });
      if (!mounted || id != _generation) return;
      final files = (result['files'] as List? ?? const [])
          .whereType<Map>()
          .map((e) => BunnyFileEntry.fromMap(Map<String, dynamic>.from(e)))
          .toList();
      final folders = (result['folders'] as List? ?? const [])
          .whereType<Map>()
          .map((e) => BunnyFolderEntry.fromMap(Map<String, dynamic>.from(e)))
          .toList();
      setState(() {
        _files = files;
        _folders = folders;
        _loaded = true;
        _loading = false;
      });
    } catch (_) {
      if (mounted && id == _generation) {
        setState(() {
          _loading = false;
          _failed = true;
        });
      }
    }
  }

  void _searchChanged(String value) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(milliseconds: 300), () {
      if (!mounted) return;
      _query = value.trim();
      _load();
    });
  }

  Future<void> _newFolder() async {
    final name = await promptBunnyName(
      context,
      title: _label('新建文件夹', 'New folder'),
      hint: _label('文件夹名称', 'Folder name'),
    );
    if (name == null || name.isEmpty || !mounted) return;
    try {
      await widget.call('files', {'op': 'mkdir', 'parent': _folder, 'name': name});
      await _load();
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(_label('创建文件夹失败', 'Could not create folder'))),
        );
      }
    }
  }

  Future<void> _renameFolder(BunnyFolderEntry folder) async {
    final name = await promptBunnyName(
      context,
      title: _label('重命名文件夹', 'Rename folder'),
      hint: _label('文件夹名称', 'Folder name'),
      initial: folder.name,
    );
    if (name == null || name.isEmpty || name == folder.name || !mounted) return;
    try {
      final result = await widget.call('files', {'op': 'renameFolder', 'path': folder.path, 'name': name});
      final next = '${result['folder']?['path'] ?? folder.path}';
      if (mounted) {
        if (_folder == folder.path) {
          _folder = next;
        } else if (_folder.startsWith('${folder.path}/')) {
          _folder = next + _folder.substring(folder.path.length);
        }
      }
      await _load();
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(_label('重命名失败', 'Rename failed'))),
        );
      }
    }
  }

  Future<void> _moveFolder(BunnyFolderEntry folder) async {
    final target = await pickBunnyFolder(context, widget.call, exclude: folder.path, newFolderParent: '');
    if (target == null || target == folder.parent || !mounted) return;
    try {
      final result = await widget.call('files', {'op': 'moveFolder', 'path': folder.path, 'parent': target});
      final next = '${result['folder']?['path'] ?? folder.path}';
      if (mounted) {
        if (_folder == folder.path) {
          _folder = next;
        } else if (_folder.startsWith('${folder.path}/')) {
          _folder = next + _folder.substring(folder.path.length);
        }
      }
      await _load();
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(_label('移动失败', 'Move failed'))),
        );
      }
    }
  }

  Future<void> _openFile(BunnyFileEntry file) async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => BunnyFileViewerPage(call: widget.call, fileId: file.id, onChanged: _load),
      ),
    );
    if (mounted) await _load();
  }

  Future<void> _renameFile(BunnyFileEntry file) async {
    final changed = await showBunnyRenameFileDialog(context, widget.call, file);
    if (changed && mounted) await _load();
  }

  Future<void> _moveFile(BunnyFileEntry file) async {
    final changed = await showBunnyMoveFileDialog(context, widget.call, file, newFolderParent: _folder);
    if (changed && mounted) await _load();
  }

  Widget _breadcrumbs() {
    final parts = _folder.isEmpty ? <String>[] : _folder.split('/');
    final colors = Theme.of(context).colorScheme;
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: Row(
        children: [
          TextButton(
            key: const Key('bunny.files.crumb.root'),
            onPressed: _folder.isEmpty
                ? null
                : () {
                    setState(() => _folder = '');
                    _load();
                  },
            child: Text(_label('全部文件', 'All files')),
          ),
          for (var i = 0; i < parts.length; i++) ...[
            Icon(Icons.chevron_right_rounded, size: 18, color: colors.onSurfaceVariant),
            TextButton(
              key: Key('bunny.files.crumb.${parts.take(i + 1).join('/')}'),
              onPressed: i == parts.length - 1
                  ? null
                  : () {
                      setState(() => _folder = parts.take(i + 1).join('/'));
                      _load();
                    },
              child: Text(parts[i]),
            ),
          ],
        ],
      ),
    );
  }

  Widget _sortMenu() {
    final options = <String, String>{
      'time_desc': _label('时间：新到旧', 'Time: newest'),
      'time_asc': _label('时间：旧到新', 'Time: oldest'),
      'size_desc': _label('大小：大到小', 'Size: largest'),
      'size_asc': _label('大小：小到大', 'Size: smallest'),
      'name_asc': _label('名称', 'Name'),
    };
    return PopupMenuButton<String>(
      key: const Key('bunny.files.sort'),
      tooltip: _label('排序', 'Sort'),
      icon: const Icon(Icons.swap_vert_rounded),
      initialValue: _sort,
      onSelected: (value) {
        setState(() => _sort = value);
        _load();
      },
      itemBuilder: (context) => [
        for (final entry in options.entries)
          PopupMenuItem(key: Key('bunny.files.sort.${entry.key}'), value: entry.key, child: Text(entry.value)),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final children = _folders.where((folder) => folder.parent == _folder).toList();
    return ScrollConfiguration(
      behavior: bunnyNoStretchScrollBehavior,
      child: Scaffold(
        appBar: AppBar(
          title: Text(_label('交付物空间', 'Deliverables')),
          actions: [
            _sortMenu(),
            IconButton(
              key: const Key('bunny.files.newFolder'),
              tooltip: _label('新建文件夹', 'New folder'),
              icon: const Icon(Icons.create_new_folder_outlined),
              onPressed: _newFolder,
            ),
          ],
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 740),
              child: Column(
                children: [
                  Padding(
                    padding: const EdgeInsets.fromLTRB(16, 8, 16, 0),
                    child: TextField(
                      key: const Key('bunny.files.search'),
                      controller: _search,
                      onChanged: _searchChanged,
                      decoration: InputDecoration(
                        isDense: true,
                        prefixIcon: const Icon(Icons.search_rounded),
                        hintText: _label('搜索文件名或内容', 'Search names or content'),
                      ),
                    ),
                  ),
                  SizedBox(
                    height: 44,
                    child: ListView(
                      scrollDirection: Axis.horizontal,
                      padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 4),
                      children: [
                        for (final entry in const [
                          ('all', '全部', 'All'),
                          ('doc', '文档', 'Docs'),
                          ('code', '代码', 'Code'),
                          ('image', '图片', 'Images'),
                          ('video', '视频', 'Video'),
                          ('other', '其他', 'Other'),
                        ])
                          Padding(
                            padding: const EdgeInsets.only(right: 8),
                            child: ChoiceChip(
                              key: Key('bunny.files.type.${entry.$1}'),
                              label: Text(_label(entry.$2, entry.$3)),
                              selected: _type == entry.$1,
                              onSelected: (_) {
                                setState(() => _type = entry.$1);
                                _load();
                              },
                            ),
                          ),
                      ],
                    ),
                  ),
                  _breadcrumbs(),
                  if (_loading && !_loaded) const LinearProgressIndicator(minHeight: 2),
                  Expanded(
                    child: !_loaded && _loading
                        ? const Center(child: CircularProgressIndicator())
                        : _failed
                        ? Center(
                            child: Column(
                              mainAxisSize: MainAxisSize.min,
                              children: [
                                Text(_label('无法读取交付物', 'Could not load deliverables')),
                                const SizedBox(height: 8),
                                TextButton(onPressed: _load, child: Text(_label('重试', 'Retry'))),
                              ],
                            ),
                          )
                        : RefreshIndicator(
                            onRefresh: _load,
                            child: ListView(
                              key: const Key('bunny.files.list'),
                              physics: const AlwaysScrollableScrollPhysics(parent: ClampingScrollPhysics()),
                              padding: const EdgeInsets.fromLTRB(12, 4, 12, 24),
                              children: [
                                if (children.isEmpty && _files.isEmpty)
                                  Padding(
                                    padding: const EdgeInsets.fromLTRB(20, 60, 20, 20),
                                    child: Column(
                                      children: [
                                        Icon(Icons.folder_off_outlined, size: 40, color: colors.onSurfaceVariant),
                                        const SizedBox(height: 12),
                                        Text(
                                          _label('这里还没有文件', 'No files here yet'),
                                          style: TextStyle(color: colors.onSurfaceVariant),
                                        ),
                                      ],
                                    ),
                                  ),
                                for (final folder in children)
                                  ListTile(
                                    key: Key('bunny.folder.${folder.path}'),
                                    leading: Icon(Icons.folder_outlined, color: colors.primary),
                                    title: Text(folder.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                                    subtitle: Text(_label('文件夹', 'Folder')),
                                    onTap: () {
                                      setState(() => _folder = folder.path);
                                      _load();
                                    },
                                    trailing: PopupMenuButton<String>(
                                      key: Key('bunny.folder.menu.${folder.path}'),
                                      tooltip: _label('文件夹操作', 'Folder actions'),
                                      onSelected: (value) {
                                        if (value == 'rename') _renameFolder(folder);
                                        if (value == 'move') _moveFolder(folder);
                                      },
                                      itemBuilder: (context) => [
                                        PopupMenuItem(value: 'rename', child: Text(_label('重命名', 'Rename'))),
                                        PopupMenuItem(value: 'move', child: Text(_label('移动', 'Move'))),
                                      ],
                                    ),
                                  ),
                                for (final file in _files)
                                  ListTile(
                                    key: Key('bunny.file.${file.id}'),
                                    leading: Icon(bunnyFileIcon(file.type), color: colors.onSurfaceVariant),
                                    title: Text(file.name, maxLines: 1, overflow: TextOverflow.ellipsis),
                                    subtitle: Text(
                                      '${bunnyFileTypeLabel(context, file.type)} · ${bunnyFileSize(file.size)} · ${bunnyFileDate(file.updatedAt)}',
                                      maxLines: 1,
                                      overflow: TextOverflow.ellipsis,
                                    ),
                                    onTap: () => _openFile(file),
                                    trailing: PopupMenuButton<String>(
                                      key: Key('bunny.file.menu.${file.id}'),
                                      tooltip: _label('文件操作', 'File actions'),
                                      onSelected: (value) {
                                        if (value == 'open') _openFile(file);
                                        if (value == 'rename') _renameFile(file);
                                        if (value == 'move') _moveFile(file);
                                      },
                                      itemBuilder: (context) => [
                                        PopupMenuItem(value: 'open', child: Text(_label('打开', 'Open'))),
                                        PopupMenuItem(value: 'rename', child: Text(_label('重命名', 'Rename'))),
                                        PopupMenuItem(value: 'move', child: Text(_label('移动', 'Move'))),
                                      ],
                                    ),
                                  ),
                              ],
                            ),
                          ),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}
