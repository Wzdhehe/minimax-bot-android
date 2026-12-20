// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:gpt_markdown/gpt_markdown.dart';
import 'package:path_provider/path_provider.dart';
import 'package:share_plus/share_plus.dart';
import 'package:url_launcher/url_launcher.dart';

import '../l10n/l10n.dart';
import '../ui/chat/render/code_block.dart' show highlightCode;
import '../ui/theme/typography.dart' show AppType;
import 'bunny_theme.dart';

part 'bunny_trash.dart';
part 'bunny_file_actions.dart';

typedef BunnyFilesCall = Future<Map<String, dynamic>> Function(String action, [Map<String, dynamic>? body]);

/// Raised when the host rejects a library mutation because the record changed
/// since it was read. Callers refresh the view and ask the user to confirm again.
class BunnyConflictException implements Exception {
  const BunnyConflictException();
}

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
    required this.version,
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
    version: '${map['version'] ?? ''}',
  );

  final String id, name, folder, mime, type, source, version;
  final int size, createdAt, updatedAt;
  String get path => folder.isEmpty ? name : '$folder/$name';
}

String? bunnyFileSourceTaskId(String source) {
  if (!source.startsWith('task:')) return null;
  final id = source.substring(5).trim();
  if (id.isEmpty || id.length > 160) return null;
  if (RegExp(r'[\s/\\]').hasMatch(id)) return null;
  return id;
}

class BunnyFolderEntry {
  BunnyFolderEntry({
    required this.path,
    required this.name,
    required this.parent,
    required this.createdAt,
    required this.updatedAt,
    this.version = '',
  });

  factory BunnyFolderEntry.fromMap(Map<String, dynamic> map) => BunnyFolderEntry(
    path: '${map['path']}',
    name: '${map['name'] ?? '${map['path']}'.split('/').last}',
    parent: '${map['parent'] ?? ''}',
    createdAt: (map['createdAt'] as num?)?.toInt() ?? 0,
    updatedAt: (map['updatedAt'] as num?)?.toInt() ?? 0,
    version: '${map['version'] ?? ''}',
  );

  final String path, name, parent, version;
  final int createdAt, updatedAt;
}

/// A local mirror of the deliverables library inside the app's own storage,
/// so every file has a real local path (`/Android/data/<pkg>/files/BunnyDeliverables/...`).
/// The SQLite library stays authoritative; this is overwritten on each sync.
abstract class BunnyDeliverablesMirror {
  /// Mirrors every deliverable/folder and returns the local root path, or null
  /// when this device has no usable local directory.
  Future<String?> sync(Map<String, dynamic> export);

  /// Writes one file and returns its local path, or null when unavailable.
  Future<String?> writeFile(String path, String content);
}

class DeviceBunnyDeliverablesMirror implements BunnyDeliverablesMirror {
  DeviceBunnyDeliverablesMirror({Future<Directory> Function()? root}) : _rootProvider = root;
  final Future<Directory> Function()? _rootProvider;
  Future<Directory>? _rootFuture;
  Future<void> _queue = Future<void>.value();

  static Future<Directory> _defaultRoot() async {
    Directory? base;
    try {
      base = await getExternalStorageDirectory();
    } catch (_) {}
    try {
      base ??= await getApplicationDocumentsDirectory();
    } catch (_) {}
    if (base == null) throw StateError('no_local_directory');
    return Directory('${base.path}/BunnyDeliverables');
  }

  Future<Directory?> _ensureRoot() async {
    try {
      final dir = await (_rootFuture ??= (_rootProvider ?? _defaultRoot)());
      if (!await dir.exists()) await dir.create(recursive: true);
      return dir;
    } catch (_) {
      _rootFuture = null;
      return null;
    }
  }

  static bool _safeRelative(String value) {
    if (value.isEmpty || value.startsWith('/') || value.contains('\\') || value.contains('\u0000')) return false;
    return value.split('/').every((part) => part.isNotEmpty && part != '.' && part != '..');
  }

  Future<T> _serialize<T>(Future<T> Function() action) {
    final result = Completer<T>();
    _queue = _queue.then((_) async {
      try {
        result.complete(await action());
      } catch (error, stack) {
        result.completeError(error, stack);
      }
    });
    return result.future;
  }

  @override
  Future<String?> sync(Map<String, dynamic> export) => _serialize(() async {
    final root = await _ensureRoot();
    if (root == null) return null;
    final folders = <String>{};
    for (final item in (export['folders'] as List? ?? const [])) {
      final path = item is Map ? '${item['path'] ?? ''}' : '$item';
      if (_safeRelative(path)) folders.add(path);
    }
    final files = <String, String>{};
    for (final raw in (export['files'] as List? ?? const [])) {
      if (raw is! Map || raw['binary'] == true) continue;
      final map = Map<String, dynamic>.from(raw);
      final folder = '${map['folder'] ?? ''}';
      final name = '${map['name'] ?? ''}';
      final path = map['path'] is String && '${map['path']}'.isNotEmpty
          ? '${map['path']}'
          : (folder.isEmpty ? name : '$folder/$name');
      if (!_safeRelative(path) || files.containsKey(path)) continue;
      final slash = path.lastIndexOf('/');
      if (slash > 0) {
        var prefix = '';
        for (final part in path.substring(0, slash).split('/')) {
          prefix = prefix.isEmpty ? part : '$prefix/$part';
          folders.add(prefix);
        }
      }
      files[path] = '${map['text'] ?? map['content'] ?? ''}';
    }
    for (final folder in folders) {
      await Directory('${root.path}/$folder').create(recursive: true);
    }
    for (final entry in files.entries) {
      await File('${root.path}/${entry.key}').writeAsString(entry.value, flush: true);
    }
    await _prune(root, root, files.keys.toSet(), folders);
    return root.path;
  });

  Future<void> _prune(Directory root, Directory dir, Set<String> keepFiles, Set<String> keepFolders) async {
    if (!await dir.exists()) return;
    final List<FileSystemEntity> entries;
    try {
      entries = await dir.list(followLinks: false).toList();
    } catch (_) {
      return;
    }
    for (final entity in entries) {
      if (!entity.path.startsWith(root.path)) continue;
      final relative = entity.path.substring(root.path.length + 1).replaceAll('\\', '/');
      if (entity is Directory) {
        await _prune(root, entity, keepFiles, keepFolders);
        if (!keepFolders.contains(relative)) {
          try {
            if (await entity.list().isEmpty) await entity.delete();
          } catch (_) {}
        }
      } else if (entity is File && !keepFiles.contains(relative)) {
        try {
          await entity.delete();
        } catch (_) {}
      }
    }
  }

  @override
  Future<String?> writeFile(String path, String content) => _serialize(() async {
    final root = await _ensureRoot();
    if (root == null || !_safeRelative(path)) return null;
    final file = File('${root.path}/$path');
    await file.parent.create(recursive: true);
    await file.writeAsString(content, flush: true);
    return file.path;
  });
}

String bunnyLogicalAddress(String path) => path.isEmpty ? '/' : '/$path';

String bunnyJoinLocalAddress(String root, String relative) {
  if (relative.isEmpty) return root;
  return root.endsWith('/') ? '$root$relative' : '$root/$relative';
}

String bunnyFileExtension(String name) {
  final dot = name.lastIndexOf('.');
  if (dot <= 0 || dot == name.length - 1) return '';
  return name.substring(dot + 1).toLowerCase();
}

enum BunnyPreviewKind { text, markdown, code, table, unsupported }

const _bunnyCodeExtensions = {
  'js', 'mjs', 'cjs', 'jsx', 'ts', 'tsx', 'py', 'java', 'kt', 'kts', 'go', 'rs', 'c', 'h',
  'cc', 'cpp', 'cxx', 'hpp', 'cs', 'rb', 'php', 'swift', 'scala', 'sh', 'bash', 'zsh', 'sql',
  'css', 'scss', 'less', 'html', 'htm', 'xml', 'svg', 'json', 'yaml', 'yml', 'toml', 'ini',
  'dart', 'vue', 'gradle', 'dockerfile', 'makefile', 'diff', 'patch',
};

const _bunnyTextExtensions = {
  'txt', 'text', 'log', 'rst', 'adoc', 'csv', 'tsv', 'markdown', 'md', 'lock',
};

BunnyPreviewKind bunnyPreviewKind(String name, String mime) {
  final lower = mime.toLowerCase();
  if (lower.startsWith('image/') || lower.startsWith('video/') || lower.startsWith('audio/') ||
      lower == 'application/pdf') {
    return BunnyPreviewKind.unsupported;
  }
  final ext = bunnyFileExtension(name);
  if (ext == 'md' || ext == 'markdown') return BunnyPreviewKind.markdown;
  if (ext == 'csv' || ext == 'tsv') return BunnyPreviewKind.table;
  if (_bunnyCodeExtensions.contains(ext)) return BunnyPreviewKind.code;
  if (_bunnyTextExtensions.contains(ext) || lower.startsWith('text/') ||
      lower == 'application/json' || lower == 'application/xml') {
    return BunnyPreviewKind.text;
  }
  return lower == 'application/octet-stream' ? BunnyPreviewKind.unsupported : BunnyPreviewKind.text;
}

String? bunnyCodeLanguage(String name) => switch (bunnyFileExtension(name)) {
  'js' || 'mjs' || 'cjs' || 'jsx' => 'javascript',
  'ts' || 'tsx' => 'typescript',
  'py' => 'python',
  'kt' || 'kts' => 'kotlin',
  'sh' || 'bash' || 'zsh' => 'bash',
  'html' || 'htm' || 'xml' || 'svg' => 'xml',
  'yml' => 'yaml',
  'c' || 'h' => 'c',
  'cc' || 'cpp' || 'cxx' || 'hpp' => 'cpp',
  '' => null,
  _ => bunnyFileExtension(name),
};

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
    this.onDelete,
  });

  final BunnyFileEntry file;
  final VoidCallback onOpen;
  final VoidCallback onRename;
  final VoidCallback onMove;
  final VoidCallback onShowInLibrary;
  final VoidCallback? onDelete;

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
              if (value == 'delete') onDelete?.call();
            },
            itemBuilder: (context) => [
              PopupMenuItem(value: 'rename', child: Text(zh ? '重命名' : 'Rename')),
              PopupMenuItem(value: 'move', child: Text(zh ? '移动' : 'Move')),
              PopupMenuItem(value: 'library', child: Text(zh ? '在交付物空间查看' : 'Show in deliverables')),
              if (onDelete != null)
                PopupMenuItem(
                  key: Key('bunny.filecard.menu.delete.${file.id}'),
                  value: 'delete',
                  child: Text(_fileLabels(context).bunnyTrashMove, style: TextStyle(color: colors.error)),
                ),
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
  BunnyFileEntry file, {
  Future<void> Function()? onConflict,
}) async {
  final zh = _zh(context);
  final name = await showBunnyDialog<String>(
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
    await call('files', {'op': 'renameFile', 'id': file.id, 'name': name, 'version': file.version});
    return true;
  } catch (error) {
    final conflict = error is BunnyConflictException;
    if (conflict) await onConflict?.call();
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(conflict
            ? (zh ? '文件已更新，请重新确认' : 'File changed; confirm again')
            : (zh ? '重命名失败' : 'Rename failed'))),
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
  final choice = await showBunnySheet<String>(
    context: context,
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
  Future<void> Function()? onConflict,
}) async {
  final zh = _zh(context);
  final target = await pickBunnyFolder(context, call, newFolderParent: newFolderParent);
  if (target == null || target == file.folder) return false;
  try {
    await call('files', {'op': 'moveFile', 'id': file.id, 'folder': target, 'version': file.version});
    return true;
  } catch (error) {
    final conflict = error is BunnyConflictException;
    if (conflict) await onConflict?.call();
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(content: Text(conflict
            ? (zh ? '文件已更新，请重新确认' : 'File changed; confirm again')
            : (zh ? '移动失败' : 'Move failed'))),
      );
    }
    return false;
  }
}

Future<bool> showBunnyDeleteConfirmDialog(
  BuildContext context, {
  required String title,
  required String message,
  String? confirmLabel,
}) async {
  final zh = _zh(context);
  final result = await showBunnyDialog<bool>(
    context: context,
    builder: (context) {
      final colors = Theme.of(context).colorScheme;
      return Column(
        mainAxisSize: MainAxisSize.min,
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Text(title, style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w600)),
          const SizedBox(height: 12),
          Text(message, style: TextStyle(fontSize: 14, height: 1.5, color: colors.onSurfaceVariant)),
          const SizedBox(height: 20),
          Wrap(
            alignment: WrapAlignment.end,
            children: [
              TextButton(
                key: const Key('bunny.files.deleteCancel'),
                onPressed: () => Navigator.pop(context, false),
                child: Text(zh ? '取消' : 'Cancel'),
              ),
              const SizedBox(width: 8),
              FilledButton(
                key: const Key('bunny.files.deleteConfirm'),
                style: FilledButton.styleFrom(backgroundColor: colors.error, foregroundColor: colors.onError),
                onPressed: () => Navigator.pop(context, true),
                child: Text(confirmLabel ?? _fileLabels(context).bunnyTrashMove),
              ),
            ],
          ),
        ],
      );
    },
  );
  return result == true;
}

Future<bool> deleteBunnyFile(
  BuildContext context,
  BunnyFilesCall call,
  BunnyFileEntry file, {
  Future<void> Function()? onConflict,
  BunnyDeliverablesMirror? mirror,
}) async {
  final zh = _zh(context);
  final confirmed = await showBunnyDeleteConfirmDialog(
    context,
    title: _fileLabels(context).bunnyTrashMove,
    message: '/${file.path}\n${_fileLabels(context).bunnyTrashMoveFile}',
  );
  if (!confirmed || !context.mounted) return false;
  try {
    await call('files', {'op': 'trashFile', 'id': file.id, 'version': file.version});
    // A card or viewer may be open without a library page to refresh its mirror.
    if (mirror != null) {
      try {
        await mirror.sync(await call('files', {'op': 'export'}));
      } catch (_) {
        // The database already committed. Opening the library retries sync.
      }
    }
    return true;
  } catch (error) {
    final conflict = error is BunnyConflictException;
    if (conflict) await onConflict?.call();
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            conflict ? (zh ? '文件已更新，请重新确认' : 'File changed; confirm again') : (zh ? '删除失败' : 'Delete failed'),
          ),
        ),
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
}) => showBunnyDialog<String>(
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
    return Column(
      mainAxisSize: MainAxisSize.min,
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Text(
          widget.title,
          style: Theme.of(context).textTheme.headlineSmall?.copyWith(fontWeight: FontWeight.w600),
        ),
        const SizedBox(height: 16),
        TextField(
          key: widget.fieldKey,
          controller: _controller,
          autofocus: true,
          maxLength: widget.maxLength,
          decoration: InputDecoration(hintText: widget.hint),
        ),
        const SizedBox(height: 8),
        Row(
          mainAxisAlignment: MainAxisAlignment.end,
          children: [
            TextButton(onPressed: () => Navigator.pop(context), child: Text(zh ? '取消' : 'Cancel')),
            const SizedBox(width: 8),
            FilledButton(
              key: widget.confirmKey,
              onPressed: () => Navigator.pop(context, _controller.text.trim()),
              child: Text(zh ? '确定' : 'OK'),
            ),
          ],
        ),
      ],
    );
  }
}

class BunnyFileViewerPage extends StatefulWidget {
  const BunnyFileViewerPage({super.key, required this.call, required this.fileId, this.mirror, this.onChanged, this.onOpenTask});
  final BunnyFilesCall call;
  final String fileId;
  final BunnyDeliverablesMirror? mirror;
  final Future<void> Function()? onChanged;
  final Future<void> Function(String taskId)? onOpenTask;

  @override
  State<BunnyFileViewerPage> createState() => _BunnyFileViewerPageState();
}

class _BunnyFileViewerPageState extends State<BunnyFileViewerPage> {
  BunnyFileEntry? _file;
  String? _text;
  bool _binary = false;
  String? _localRoot;
  bool _loading = true, _failed = false;

  @override
  void initState() {
    super.initState();
    _load();
  }

  String get _address {
    final file = _file;
    if (file == null) return '';
    return _localRoot != null
        ? bunnyJoinLocalAddress(_localRoot!, file.path)
        : bunnyLogicalAddress(file.path);
  }

  Future<void> _load() async {
    setState(() {
      _loading = true;
      _failed = false;
    });
    try {
      final result = await widget.call('files', {'op': 'read', 'id': widget.fileId});
      if (!mounted) return;
      final file = BunnyFileEntry.fromMap(result);
      final text = result['text'] as String? ?? '';
      setState(() {
        _file = file;
        _text = text;
        _binary = result['binary'] == true;
        _loading = false;
      });
      if (!_binary) await _syncMirror(file, text);
    } catch (_) {
      if (mounted) {
        setState(() {
          _loading = false;
          _failed = true;
        });
      }
    }
  }

  Future<void> _syncMirror(BunnyFileEntry file, String text) async {
    final mirror = widget.mirror;
    if (mirror == null) return;
    String? root;
    try {
      final export = await widget.call('files', {'op': 'export'});
      root = await mirror.sync(export);
    } catch (_) {}
    if (root == null) {
      try {
        root = await mirror.writeFile(file.path, text);
      } catch (_) {}
    }
    if (mounted && root != null) setState(() => _localRoot = root);
  }

  Future<void> _changed() async {
    await _load();
    await widget.onChanged?.call();
  }

  Future<void> _copyAddress() async {
    final address = _address;
    if (address.isEmpty) return;
    await Clipboard.setData(ClipboardData(text: address));
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(
        duration: const Duration(seconds: 2),
        content: Text(_zh(context) ? '已复制地址' : 'Address copied'),
      ));
  }

  Widget _previewBody(BuildContext context, BunnyFileEntry file, String text) {
    if (_binary) return Text(context.l10n.ubuntuBinary);
    final colors = Theme.of(context).colorScheme;
    final zh = _zh(context);
    if (text.isEmpty) {
      return Text(
        zh ? '（空文件）' : '(empty file)',
        style: TextStyle(fontSize: 15, height: 1.6, color: colors.onSurface),
      );
    }
    switch (bunnyPreviewKind(file.name, file.mime)) {
      case BunnyPreviewKind.markdown:
        return KeyedSubtree(
          key: const Key('bunny.viewer.markdown'),
          child: _BunnyMarkdownView(text: text),
        );
      case BunnyPreviewKind.table:
        return KeyedSubtree(
          key: const Key('bunny.viewer.table'),
          child: _BunnyTableView(text: text, name: file.name),
        );
      case BunnyPreviewKind.code:
        var source = text;
        String? language = bunnyCodeLanguage(file.name);
        if (bunnyFileExtension(file.name) == 'json') {
          try {
            source = const JsonEncoder.withIndent('  ').convert(jsonDecode(text));
            language = 'json';
          } catch (_) {}
        }
        final span = highlightCode(
          source,
          language,
          Theme.of(context).brightness,
          style: AppType.mono(color: colors.onSurface, size: 13),
        );
        return KeyedSubtree(
          key: const Key('bunny.viewer.code'),
          child: SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            child: SelectableText.rich(span),
          ),
        );
      case BunnyPreviewKind.unsupported:
        return Text(
          zh
              ? '该格式暂不支持应用内预览。当前支持 TXT、Markdown、代码/JSON、CSV/TSV。'
              : 'This format cannot be previewed in the app yet. TXT, Markdown, code/JSON and CSV/TSV are supported.',
          style: TextStyle(fontSize: 14, height: 1.6, color: colors.onSurfaceVariant),
        );
      case BunnyPreviewKind.text:
        return SelectableText(
          text,
          style: TextStyle(fontSize: 15, height: 1.6, color: colors.onSurface),
        );
    }
  }

  @override
  Widget build(BuildContext context) {
    final zh = _zh(context);
    final colors = Theme.of(context).colorScheme;
    final file = _file;
    final taskSourceId = file == null ? null : bunnyFileSourceTaskId(file.source);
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
                  if (value == 'external' || value == 'share') {
                    await _exportFiles(context, widget.call, [file], value);
                  } else if (value == 'rename') {
                    if (await showBunnyRenameFileDialog(context, widget.call, file, onConflict: _changed)) {
                      await _changed();
                    }
                  } else if (value == 'move') {
                    if (await showBunnyMoveFileDialog(context, widget.call, file, onConflict: _changed)) {
                      await _changed();
                    }
                  } else if (value == 'delete') {
                    final deleted = await deleteBunnyFile(
                      context,
                      widget.call,
                      file,
                      onConflict: _changed,
                      mirror: widget.mirror,
                    );
                    if (deleted && mounted) {
                      await widget.onChanged?.call();
                      if (mounted) Navigator.of(this.context).pop();
                    }
                  } else if (value == 'copyPath') {
                    await _copyAddress();
                  }
                },
                itemBuilder: (context) => [
                  ..._exportMenu(context),
                  PopupMenuItem(value: 'rename', child: Text(zh ? '重命名' : 'Rename')),
                  PopupMenuItem(value: 'move', child: Text(zh ? '移动' : 'Move')),
                  PopupMenuItem(
                    key: const Key('bunny.viewer.menu.delete'),
                    value: 'delete',
                    child: Text(_fileLabels(context).bunnyTrashMove, style: TextStyle(color: colors.error)),
                  ),
                  PopupMenuItem(value: 'copyPath', child: Text(zh ? '复制地址' : 'Copy address')),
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
                            if (taskSourceId != null && widget.onOpenTask != null)
                              ActionChip(
                                key: const Key('bunny.viewer.openTask'),
                                avatar: const Icon(Icons.task_alt_rounded, size: 16),
                                label: Text(zh ? '来自任务 · 查看任务' : 'From task · View task'),
                                onPressed: () => unawaited(widget.onOpenTask!(taskSourceId)),
                              )
                            else if (taskSourceId != null)
                              Chip(
                                key: const Key('bunny.viewer.taskSource'),
                                avatar: const Icon(Icons.task_alt_rounded, size: 16),
                                label: Text(zh ? '来自任务' : 'From task'),
                              ),
                          ],
                        ),
                        const SizedBox(height: 12),
                        Container(
                          key: const Key('bunny.viewer.addressBar'),
                          padding: const EdgeInsets.only(left: 12, right: 2),
                          decoration: BoxDecoration(
                            color: colors.surfaceContainerLow,
                            borderRadius: BorderRadius.circular(14),
                            border: Border.all(color: colors.outlineVariant),
                          ),
                          child: Row(
                            children: [
                              Icon(Icons.link_rounded, size: 17, color: colors.onSurfaceVariant),
                              const SizedBox(width: 8),
                              Expanded(
                                child: SelectableText(
                                  _address,
                                  key: const Key('bunny.viewer.address'),
                                  style: TextStyle(fontSize: 12, height: 1.35, color: colors.onSurfaceVariant),
                                ),
                              ),
                              IconButton(
                                key: const Key('bunny.viewer.copyAddress'),
                                tooltip: zh ? '复制地址' : 'Copy address',
                                icon: const Icon(Icons.copy_rounded, size: 17),
                                onPressed: _copyAddress,
                              ),
                            ],
                          ),
                        ),
                        const SizedBox(height: 14),
                        Container(
                          padding: const EdgeInsets.all(14),
                          decoration: BoxDecoration(
                            color: colors.surfaceContainerLow,
                            borderRadius: BorderRadius.circular(16),
                            border: Border.all(color: colors.outlineVariant),
                          ),
                          child: _previewBody(context, file, _text ?? ''),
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

class _BunnyMarkdownView extends StatelessWidget {
  const _BunnyMarkdownView({required this.text});
  final String text;

  Future<void> _openLink(String url) async {
    final uri = Uri.tryParse(url);
    if (uri == null || (uri.scheme != 'http' && uri.scheme != 'https')) return;
    try {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    } catch (_) {}
  }

  @override
  Widget build(BuildContext context) {
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final style = TextStyle(fontSize: 15, height: 1.6, color: colors.onSurface);
    return GptMarkdownTheme(
      gptThemeData: GptMarkdownThemeData(
        brightness: theme.brightness,
        linkColor: colors.primary,
        linkHoverColor: colors.primary,
      ),
      child: SelectionArea(
        child: GptMarkdown(
          text,
          isStreaming: false,
          style: style,
          onLinkTap: (url, _) => unawaited(_openLink(url)),
          imageBuilder: (_, url, _, _) => Text(url, style: style),
        ),
      ),
    );
  }
}

class _BunnyTableView extends StatelessWidget {
  const _BunnyTableView({required this.text, required this.name});
  final String text;
  final String name;

  List<List<String>>? _parse() {
    final tsv = bunnyFileExtension(name) == 'tsv';
    final delimiter = tsv ? '\t' : ',';
    final rows = <List<String>>[];
    var row = <String>[];
    final field = StringBuffer();
    var quoted = false;
    for (var i = 0; i < text.length && rows.length < 300; i++) {
      final char = text[i];
      if (quoted) {
        if (char == '"') {
          if (i + 1 < text.length && text[i + 1] == '"') {
            field.write('"');
            i++;
          } else {
            quoted = false;
          }
        } else {
          field.write(char);
        }
      } else if (char == '"') {
        quoted = true;
      } else if (char == delimiter) {
        row.add(field.toString());
        field.clear();
      } else if (char == '\r') {
        continue;
      } else if (char == '\n') {
        row.add(field.toString());
        field.clear();
        rows.add(row);
        row = <String>[];
      } else {
        field.write(char);
      }
    }
    if (field.isNotEmpty || row.isNotEmpty) {
      row.add(field.toString());
      rows.add(row);
    }
    return rows.isEmpty ? null : rows;
  }

  @override
  Widget build(BuildContext context) {
    final rows = _parse();
    if (rows == null) return SelectableText(text);
    final columns = rows.fold<int>(0, (max, row) => row.length > max ? row.length : max).clamp(1, 30);
    final header = rows.length > 1;
    final dataRows = header ? rows.skip(1).toList() : rows;
    final colors = Theme.of(context).colorScheme;
    Widget cell(String value, {bool bold = false}) => ConstrainedBox(
      constraints: const BoxConstraints(maxWidth: 220),
      child: Text(
        value,
        maxLines: 4,
        overflow: TextOverflow.ellipsis,
        style: TextStyle(fontSize: 13, fontWeight: bold ? FontWeight.w600 : null, color: colors.onSurface),
      ),
    );
    return SingleChildScrollView(
      scrollDirection: Axis.horizontal,
      child: DataTable(
        dataRowMinHeight: 34,
        dataRowMaxHeight: 86,
        columnSpacing: 18,
        horizontalMargin: 8,
        headingRowHeight: 38,
        columns: [
          for (var i = 0; i < columns; i++)
            DataColumn(label: cell(header && i < rows.first.length ? rows.first[i] : '${i + 1}', bold: true)),
        ],
        rows: [
          for (final row in dataRows)
            DataRow(
              cells: [
                for (var i = 0; i < columns; i++) DataCell(cell(i < row.length ? row[i] : '')),
              ],
            ),
        ],
      ),
    );
  }
}

class BunnyDeliverablesPage extends StatefulWidget {
  const BunnyDeliverablesPage({super.key, required this.call, this.mirror, this.onOpenTask, this.onWorkspace});
  final VoidCallback? onWorkspace;
  final BunnyFilesCall call;
  final BunnyDeliverablesMirror? mirror;
  final Future<void> Function(String taskId)? onOpenTask;

  @override
  State<BunnyDeliverablesPage> createState() => _BunnyDeliverablesPageState();
}

class _BunnyDeliverablesPageState extends State<BunnyDeliverablesPage> {
  final _selected = <String>{};
  bool _selecting = false;
  void _toggleFile(BunnyFileEntry file) => setState(() {
    _selecting = true;
    if (!_selected.add(file.id)) _selected.remove(file.id);
  });

  void _endSelection() => setState(() {
    _selected.clear();
    _selecting = false;
  });

  Future<void> _batchTrash(List<BunnyFileEntry> files) async {
    final labels = _fileLabels(context);
    final confirmed = await showBunnyDeleteConfirmDialog(context,
      title: '${labels.bunnyTrashMove} · ${files.length}', message: labels.bunnyPrefBatch);
    if (!mounted || !confirmed) return;
    try {
      await widget.call('files', {'op':'trashFiles','items':[
        for(final file in files) {'id':file.id,'version':file.version},
      ]});
    } catch (_) {
      if (mounted) ScaffoldMessenger.of(context).showSnackBar(SnackBar(content:Text(labels.bunnyPrefExportError)));
    }
    if (!mounted) return;
    _endSelection();
    await _load();
  }

  Widget _selectionBar() {
    final l = _fileLabels(context);
    final files = _files.where((f) => _selected.contains(f.id)).toList();
    return Row(mainAxisAlignment:MainAxisAlignment.spaceEvenly, children:[
      IconButton(key:const Key('bunny.batch.external'),tooltip:l.bunnyPrefExternal,
        onPressed:files.length==1 ? ()=>_exportFiles(context,widget.call,files,'external'):null,icon:const Icon(Icons.open_in_new_rounded)),
      IconButton(key:const Key('bunny.batch.share'),tooltip:l.bunnyPrefShare,
        onPressed:files.isEmpty?null:()=>_exportFiles(context,widget.call,files,'share'),icon:const Icon(Icons.share_outlined)),
      IconButton(key:const Key('bunny.batch.trash'),tooltip:l.bunnyTrashMove,
        onPressed:files.isEmpty?null:()=>_batchTrash(files),icon:const Icon(Icons.delete_outline_rounded)),
    ]);
  }

  final _search = TextEditingController();
  Timer? _debounce;
  String _folder = '';
  String _query = '';
  String _type = 'all';
  String _sort = 'time_desc';
  List<BunnyFileEntry> _files = [];
  List<BunnyFolderEntry> _folders = [];
  String? _localRoot;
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
        _selected.removeWhere((id)=>!files.any((f)=>f.id==id && _files.any((old)=>old.id==id && old.version==f.version)));
        _files = files;
        _folders = folders;
        _loaded = true;
        _loading = false;
      });
      await _syncMirror();
    } catch (_) {
      if (mounted && id == _generation) {
        setState(() {
          _loading = false;
          _failed = true;
        });
      }
    }
  }

  Future<void> _syncMirror() async {
    final mirror = widget.mirror;
    if (mirror == null) return;
    try {
      final export = await widget.call('files', {'op': 'export'});
      final root = await mirror.sync(export);
      if (mounted && root != null) setState(() => _localRoot = root);
    } catch (_) {}
  }

  String _addressFor(String relative) {
    if (_localRoot != null) return bunnyJoinLocalAddress(_localRoot!, relative);
    final base = _zh ? '/交付物空间' : '/Deliverables';
    return relative.isEmpty ? base : '$base/$relative';
  }

  Future<void> _copyAddress(String address) async {
    await Clipboard.setData(ClipboardData(text: address));
    if (!mounted) return;
    ScaffoldMessenger.of(context)
      ..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(
        duration: const Duration(seconds: 2),
        content: Text(_label('已复制地址', 'Address copied')),
      ));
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
      if (mounted) _resetFilters();
    } catch (_) {
      if (mounted) {
        ScaffoldMessenger.of(context)
            .showSnackBar(SnackBar(content: Text(_label('创建文件夹失败', 'Could not create folder'))));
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
      final result = await widget.call('files', {'op': 'renameFolder', 'path': folder.path, 'name': name, 'version': folder.version});
      final next = '${result['folder']?['path'] ?? folder.path}';
      if (mounted) {
        if (_folder == folder.path) {
          _folder = next;
        } else if (_folder.startsWith('${folder.path}/')) {
          _folder = next + _folder.substring(folder.path.length);
        }
      }
      await _load();
    } catch (error) {
      final conflict = error is BunnyConflictException;
      if (conflict) await _load();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(conflict
              ? _label('内容已更新，请重新确认', 'Content changed; confirm again')
              : _label('重命名失败', 'Rename failed'))),
        );
      }
    }
  }

  Future<void> _moveFolder(BunnyFolderEntry folder) async {
    final target = await pickBunnyFolder(context, widget.call, exclude: folder.path, newFolderParent: '');
    if (target == null || target == folder.parent || !mounted) return;
    try {
      final result = await widget.call('files', {'op': 'moveFolder', 'path': folder.path, 'parent': target, 'version': folder.version});
      final next = '${result['folder']?['path'] ?? folder.path}';
      if (mounted) {
        if (_folder == folder.path) {
          _folder = next;
        } else if (_folder.startsWith('${folder.path}/')) {
          _folder = next + _folder.substring(folder.path.length);
        }
      }
      await _load();
    } catch (error) {
      final conflict = error is BunnyConflictException;
      if (conflict) await _load();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(conflict
              ? _label('内容已更新，请重新确认', 'Content changed; confirm again')
              : _label('移动失败', 'Move failed'))),
        );
      }
    }
  }

  Future<void> _deleteFolder(BunnyFolderEntry folder) async {
    final confirmed = await showBunnyDeleteConfirmDialog(
      context,
      title: _fileLabels(context).bunnyTrashMove,
      message: '/${folder.path}\n${_fileLabels(context).bunnyTrashMoveFolder}',
    );
    if (!confirmed || !mounted) return;
    try {
      await widget.call('files', {'op': 'trashFolder', 'path': folder.path, 'version': folder.version});
      if (mounted && (_folder == folder.path || _folder.startsWith('${folder.path}/'))) {
        _folder = '';
      }
      await _load();
    } catch (error) {
      final conflict = error is BunnyConflictException;
      if (conflict) await _load();
      if (mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text(conflict
              ? _label('内容已更新，请重新确认', 'Content changed; confirm again')
              : _label('删除失败', 'Delete failed'))),
        );
      }
    }
  }

  Future<void> _deleteFile(BunnyFileEntry file) async {
    final deleted = await deleteBunnyFile(context, widget.call, file, onConflict: _load);
    if (deleted && mounted) await _load();
  }

  Future<void> _openFile(BunnyFileEntry file) async {
    await Navigator.of(context).push(
      MaterialPageRoute<void>(
        builder: (_) => BunnyFileViewerPage(
          call: widget.call,
          fileId: file.id,
          mirror: widget.mirror,
          onChanged: _load,
          onOpenTask: widget.onOpenTask,
        ),
      ),
    );
    if (mounted) await _load();
  }

  Future<void> _renameFile(BunnyFileEntry file) async {
    final changed = await showBunnyRenameFileDialog(context, widget.call, file, onConflict: _load);
    if (changed && mounted) await _load();
  }

  Future<void> _moveFile(BunnyFileEntry file) async {
    final changed = await showBunnyMoveFileDialog(context, widget.call, file,
        newFolderParent: _folder, onConflict: _load);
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
                    _folder = '';
                    _resetFilters();
                  },
            style: TextButton.styleFrom(disabledForegroundColor: colors.onSurface),
            child: Text(_label('全部文件', 'All files')),
          ),
          for (var i = 0; i < parts.length; i++) ...[
            Icon(Icons.chevron_right_rounded, size: 18, color: colors.onSurfaceVariant),
            TextButton(
              key: Key('bunny.files.crumb.${parts.take(i + 1).join('/')}'),
              onPressed: i == parts.length - 1
                  ? null
                  : () {
                      _folder = parts.take(i + 1).join('/');
                      _resetFilters();
                    },
              style: TextButton.styleFrom(disabledForegroundColor: colors.onSurface),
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
      tooltip: options[_sort],
      initialValue: _sort,
      onSelected: (value) {
        setState(() => _sort = value);
        _load();
      },
      itemBuilder: (context) => [
        for (final entry in options.entries)
          PopupMenuItem(key: Key('bunny.files.sort.${entry.key}'), value: entry.key, child: Text(entry.value)),
      ],
      child: Padding(
        padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 12),
        child: Row(
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(
              options[_sort]!.split(RegExp('[：:]')).first,
              style: const TextStyle(fontSize: 13, fontWeight: FontWeight.w500),
            ),
            const SizedBox(width: 3),
            Icon(_sort.endsWith('desc') ? Icons.south_rounded : Icons.north_rounded, size: 16),
          ],
        ),
      ),
    );
  }

  void _resetFilters() {
    _debounce?.cancel();
    _search.clear();
    _query = '';
    _type = 'all';
    FocusScope.of(context).unfocus();
    _load();
  }

  Widget _toolbar() {
    final colors = Theme.of(context).colorScheme;
    final border = OutlineInputBorder(borderSide: BorderSide.none, borderRadius: BorderRadius.circular(15));
    return Column(
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(16, 6, 16, 0),
          child: TextField(
            key: const Key('bunny.files.search'),
            controller: _search,
            onChanged: _searchChanged,
            textInputAction: TextInputAction.search,
            style: const TextStyle(fontSize: 15),
            decoration: InputDecoration(
              filled: true,
              fillColor: colors.surfaceContainer,
              isDense: true,
              enabledBorder: border,
              border: border,
              focusedBorder: border.copyWith(borderSide: BorderSide(color: colors.primary)),
              prefixIcon: const Icon(Icons.search_rounded, size: 22),
              hintText: _fileLabels(context).bunnyWorkspaceSearch,
              suffixIcon: ValueListenableBuilder(
                valueListenable: _search,
                builder: (context, value, _) => value.text.isEmpty
                    ? const SizedBox.shrink()
                    : IconButton(
                        key: const Key('bunny.files.clear'),
                        tooltip: MaterialLocalizations.of(context).clearButtonTooltip,
                        icon: const Icon(Icons.cancel_rounded, size: 19),
                        onPressed: () {
                          _debounce?.cancel();
                          _search.clear();
                          _query = '';
                          _load();
                        },
                      ),
              ),
            ),
          ),
        ),
        SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          padding: const EdgeInsets.fromLTRB(16, 6, 8, 0),
          child: Row(
            children: [
              for (final (key, zh, en) in const [
                ('all', '全部', 'All'),
                ('doc', '文档', 'Docs'),
                ('code', '代码', 'Code'),
                ('image', '图片', 'Images'),
                ('video', '视频', 'Video'),
                ('other', '其他', 'Other'),
              ])
                Padding(
                  padding: const EdgeInsets.only(right: 7),
                  child: ChoiceChip(
                    key: Key('bunny.files.type.$key'),
                    label: Text(_label(zh, en)),
                    labelStyle: TextStyle(
                      fontSize: 13,
                      fontWeight: FontWeight.w600,
                      color: _type == key ? colors.onPrimaryContainer : colors.onSurfaceVariant,
                    ),
                    selected: _type == key,
                    selectedColor: colors.primaryContainer,
                    backgroundColor: colors.surfaceContainer,
                    shape: const StadiumBorder(),
                    side: BorderSide.none,
                    showCheckmark: false,
                    padding: const EdgeInsets.symmetric(horizontal: 5, vertical: 4),
                    onSelected: (_) {
                      _type = key;
                      _load();
                    },
                  ),
                ),
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 6),
          child: Row(
            children: [
              Expanded(child: _breadcrumbs()),
              _sortMenu(),
              IconButton(
                key: const Key('bunny.files.newFolder'),
                tooltip: _label('新建文件夹', 'New folder'),
                icon: const Icon(Icons.create_new_folder_outlined),
                onPressed: _newFolder,
              ),
            ],
          ),
        ),
        if (_loading) const LinearProgressIndicator(minHeight: 1) else Divider(height: 1, color: colors.outlineVariant),
      ],
    );
  }

  Widget _section(String title, int count, {int? bytes}) {
    final colors = Theme.of(context).colorScheme;
    return SliverToBoxAdapter(
      child: Padding(
        padding: const EdgeInsets.fromLTRB(18, 14, 18, 5),
        child: Row(
          children: [
            Text(title, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
            const SizedBox(width: 7),
            Text('$count', style: TextStyle(fontSize: 13, color: colors.onSurfaceVariant)),
            if (bytes != null) ...[
              const Spacer(),
              Text(bunnyFileSize(bytes), style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant)),
            ],
          ],
        ),
      ),
    );
  }

  Widget _entry({
    required Key key,
    required String type,
    required String name,
    required String path,
    required Key pathKey,
    required VoidCallback open,
    VoidCallback? longPress,
    required Widget actions,
    String? metadata,
  }) {
    final colors = Theme.of(context).colorScheme;
    final secondary = TextStyle(fontSize: 12, height: 1.4, color: colors.onSurfaceVariant);
    return InkWell(
      key: key,
      onTap: open,
      onLongPress: longPress,
      child: Padding(
        padding: const EdgeInsets.fromLTRB(16, 8, 4, 8),
        child: Row(
          children: [
            _LibraryIcon(type),
            const SizedBox(width: 12),
            Expanded(
              child: Column(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  Text(
                    name,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                    style: const TextStyle(fontSize: 15, fontWeight: FontWeight.w600),
                  ),
                  const SizedBox(height: 2),
                  if (metadata != null) Text(metadata, style: secondary, maxLines: 1, overflow: TextOverflow.ellipsis),
                  Text('/$path', key: pathKey, maxLines: 1, overflow: TextOverflow.ellipsis, style: secondary),
                ],
              ),
            ),
            IconTheme(
              data: IconThemeData(color: colors.onSurfaceVariant, size: 21),
              child: actions,
            ),
          ],
        ),
      ),
    );
  }

  Widget _folderRow(BunnyFolderEntry folder) {
    final colors = Theme.of(context).colorScheme;
    return _entry(
      key: Key('bunny.folder.${folder.path}'),
      type: 'folder',
      name: folder.name,
      path: folder.path,
      pathKey: Key('bunny.folder.path.${folder.path}'),
      open: () {
        _folder = folder.path;
        _resetFilters();
      },
      actions: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          IconButton(
            key: Key('bunny.folder.trash.${folder.path}'),
            tooltip: _fileLabels(context).bunnyTrashMove,
            icon: const Icon(Icons.delete_outline_rounded, size: 21),
            onPressed: () => _deleteFolder(folder),
          ),
          PopupMenuButton<String>(
            key: Key('bunny.folder.menu.${folder.path}'),
            tooltip: _label('文件夹操作', 'Folder actions'),
            onSelected: (value) {
              if (value == 'rename') _renameFolder(folder);
              if (value == 'move') _moveFolder(folder);
              if (value == 'copyPath') _copyAddress(_addressFor(folder.path));
              if (value == 'delete') _deleteFolder(folder);
            },
            itemBuilder: (context) => [
              PopupMenuItem(value: 'rename', child: Text(_label('重命名', 'Rename'))),
              PopupMenuItem(value: 'move', child: Text(_label('移动', 'Move'))),
              PopupMenuItem(value: 'copyPath', child: Text(_label('复制地址', 'Copy address'))),
              PopupMenuItem(
                key: Key('bunny.folder.menu.delete.${folder.path}'),
                value: 'delete',
                child: Text(_fileLabels(context).bunnyTrashMove, style: TextStyle(color: colors.error)),
              ),
            ],
          ),
        ],
      ),
    );
  }

  String _modified(int stamp) {
    final now = DateTime.now();
    final date = DateTime.fromMillisecondsSinceEpoch(stamp);
    final full = bunnyFileDate(stamp);
    if (DateUtils.isSameDay(now, date)) return full.substring(11);
    return full.substring(0, 10);
  }

  Widget _fileRow(BunnyFileEntry file) {
    final colors = Theme.of(context).colorScheme;
    return _entry(
      key: Key('bunny.file.${file.id}'),
      type: file.type,
      name: file.name,
      path: file.path,
      pathKey: Key('bunny.file.path.${file.id}'),
      metadata: '${bunnyFileSize(file.size)} · ${_modified(file.updatedAt)}',
      open: () => _selecting ? _toggleFile(file) : _openFile(file),
      longPress: () => _toggleFile(file),
      actions: _selecting ? Checkbox(value:_selected.contains(file.id),onChanged:(_)=>_toggleFile(file)) : Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          IconButton(
            key: Key('bunny.file.trash.${file.id}'),
            tooltip: _fileLabels(context).bunnyTrashMove,
            icon: const Icon(Icons.delete_outline_rounded, size: 21),
            onPressed: () => _deleteFile(file),
          ),
          PopupMenuButton<String>(
            key: Key('bunny.file.menu.${file.id}'),
            tooltip: _label('文件操作', 'File actions'),
            onSelected: (value) {
              if (value == 'external' || value == 'share') _exportFiles(context,widget.call,[file],value);
              if (value == 'open') _openFile(file);
              if (value == 'rename') _renameFile(file);
              if (value == 'move') _moveFile(file);
              if (value == 'copyPath') _copyAddress(_addressFor(file.path));
              if (value == 'delete') _deleteFile(file);
            },
            itemBuilder: (context) => [
              PopupMenuItem(value: 'open', child: Text(_label('打开', 'Open'))),
              ..._exportMenu(context),
              PopupMenuItem(value: 'rename', child: Text(_label('重命名', 'Rename'))),
              PopupMenuItem(value: 'move', child: Text(_label('移动', 'Move'))),
              PopupMenuItem(value: 'copyPath', child: Text(_label('复制地址', 'Copy address'))),
              PopupMenuItem(
                key: Key('bunny.file.menu.delete.${file.id}'),
                value: 'delete',
                child: Text(_fileLabels(context).bunnyTrashMove, style: TextStyle(color: colors.error)),
              ),
            ],
          ),
        ],
      ),
    );
  }

  Widget _empty() {
    final filtered = _query.isNotEmpty || _type != 'all';
    final colors = Theme.of(context).colorScheme;
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: 52, horizontal: 18),
      child: Column(
        children: [
          Icon(
            _failed
                ? Icons.sync_problem_rounded
                : filtered
                ? Icons.search_off_rounded
                : Icons.folder_open_rounded,
            size: 46,
            color: colors.onSurfaceVariant,
          ),
          const SizedBox(height: 14),
          Text(
            _failed
                ? _label('无法读取交付物', 'Could not load deliverables')
                : filtered
                ? _fileLabels(context).bunnyWorkspaceNone
                : _label('这里还没有文件', 'No files here yet'),
            style: const TextStyle(fontSize: 16, fontWeight: FontWeight.w600),
          ),
          if (_failed)
            TextButton(onPressed: _load, child: Text(_label('重试', 'Retry')))
          else if (filtered)
            TextButton(
              key: const Key('bunny.files.reset'),
              onPressed: _resetFilters,
              child: Text(_fileLabels(context).bunnyWorkspaceReset),
            )
          else
            TextButton.icon(
              onPressed: _newFolder,
              icon: const Icon(Icons.create_new_folder_outlined),
              label: Text(_label('新建文件夹', 'New folder')),
            ),
        ],
      ),
    );
  }

  Widget _addressBar() {
    final colors = Theme.of(context).colorScheme;
    return Container(
      key: const Key('bunny.files.addressBar'),
      padding: const EdgeInsets.only(left: 18, right: 6),
      decoration: BoxDecoration(
        border: Border(top: BorderSide(color: colors.outlineVariant)),
      ),
      child: Row(
        children: [
          Icon(Icons.link_rounded, size: 18, color: colors.onSurfaceVariant),
          const SizedBox(width: 9),
          Expanded(
            child: Text(
              _addressFor(_folder),
              key: const Key('bunny.files.address'),
              maxLines: 2,
              overflow: TextOverflow.ellipsis,
              style: TextStyle(fontSize: 12, height: 1.35, color: colors.onSurfaceVariant),
            ),
          ),
          IconButton(
            key: const Key('bunny.files.copyAddress'),
            tooltip: _label('复制地址', 'Copy address'),
            icon: const Icon(Icons.copy_rounded, size: 18),
            onPressed: () => _copyAddress(_addressFor(_folder)),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final needle = _query.toLowerCase();
    final children = _folders
        .where((folder) => _type == 'all' && folder.parent == _folder && folder.name.toLowerCase().contains(needle))
        .toList();
    return ScrollConfiguration(
      behavior: bunnyNoStretchScrollBehavior,
      child: Scaffold(
        appBar: AppBar(
          leading: _selecting ? CloseButton(onPressed:_endSelection) : null,
          title: Text(_selecting ? '${_selected.length} / ${_files.length}' : _label('交付物空间', 'Deliverables'), maxLines: 1, overflow: TextOverflow.ellipsis),
          actions: _selecting ? [
            TextButton(onPressed:()=>setState((){
              if(_selected.length==_files.length){_selected.clear();}else{_selected.addAll(_files.map((f)=>f.id));}
            }),child:Text(_selected.length==_files.length?_fileLabels(context).bunnyPrefUnselect:_fileLabels(context).bunnyPrefAll)),
          ] : [
            if(_files.isNotEmpty) IconButton(key:const Key('bunny.files.select'),tooltip:_fileLabels(context).bunnyPrefSelect,
                icon:const Icon(Icons.checklist_rounded),onPressed:()=>setState(()=>_selecting=true)),
            TextButton.icon(
              key: const Key('bunny.files.trash'),
              icon: const Icon(Icons.delete_outline_rounded, size: 19),
              label: Text(_fileLabels(context).bunnyTrashTitle),
              onPressed: () async {
                await Navigator.of(context).push(MaterialPageRoute<void>(builder: (_) => _BunnyTrashPage(widget.call)));
                if (mounted) await _load();
              },
            ),
            const SizedBox(width: 4),
          ],
        ),
        body: SafeArea(
          child: Center(
            child: ConstrainedBox(
              constraints: const BoxConstraints(maxWidth: 740),
              child: Column(
                children: [
                  Expanded(
                    child: RefreshIndicator(
                      onRefresh: _load,
                      child: CustomScrollView(
                        key: const Key('bunny.files.list'),
                        keyboardDismissBehavior: ScrollViewKeyboardDismissBehavior.onDrag,
                        physics: const AlwaysScrollableScrollPhysics(parent: ClampingScrollPhysics()),
                        slivers: [
                          if (!_selecting && widget.onWorkspace != null && _folder.isEmpty)
                            SliverToBoxAdapter(child: ListTile(
                              leading: const Icon(Icons.folder_copy_outlined),
                              title: Text(_fileLabels(context).bunnyNavWorkspace),
                              trailing: const Icon(Icons.chevron_right_rounded),
                              onTap: widget.onWorkspace,
                            )),
                          if (!_selecting) SliverToBoxAdapter(child: _toolbar()),
                          if (!_loaded && _loading)
                            const SliverToBoxAdapter(
                              child: Padding(
                                padding: EdgeInsets.all(48),
                                child: Center(child: CircularProgressIndicator()),
                              ),
                            )
                          else if (_failed || (children.isEmpty && _files.isEmpty))
                            SliverToBoxAdapter(child: _empty())
                          else ...[
                            if (!_selecting && children.isNotEmpty) ...[
                              _section(_fileLabels(context).bunnyWorkspaceFolders, children.length),
                              SliverList.builder(
                                itemCount: children.length,
                                itemBuilder: (_, i) => _folderRow(children[i]),
                              ),
                            ],
                            if (_files.isNotEmpty) ...[
                              _section(
                                _fileLabels(context).bunnyWorkspaceFiles,
                                _files.length,
                                bytes: _files.fold<int>(0, (n, f) => n + f.size),
                              ),
                              SliverList.separated(
                                itemCount: _files.length,
                                separatorBuilder: (_, _) => const Divider(height: 1, indent: 70, endIndent: 16),
                                itemBuilder: (_, i) => _fileRow(_files[i]),
                              ),
                            ],
                          ],
                          const SliverToBoxAdapter(child: SizedBox(height: 24)),
                        ],
                      ),
                    ),
                  ),
                  if (_selecting) _selectionBar() else if (MediaQuery.viewInsetsOf(context).bottom == 0) _addressBar(),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _LibraryIcon extends StatelessWidget {
  const _LibraryIcon(this.type);
  final String type;

  @override
  Widget build(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final ink = switch (type) {
      'folder' => const Color(0xffe59a20),
      'doc' => const Color(0xff227ada),
      'code' => const Color(0xff805ad5),
      'image' => const Color(0xff14866b),
      'video' => const Color(0xffd45266),
      _ => colors.onSurfaceVariant,
    };
    final tint = colors.brightness == Brightness.dark ? Color.lerp(ink, Colors.white, .32)! : ink;
    return Container(
      width: 42,
      height: 42,
      decoration: BoxDecoration(color: tint.withValues(alpha: .12), borderRadius: BorderRadius.circular(13)),
      child: Icon(type == 'folder' ? Icons.folder_rounded : bunnyFileIcon(type), size: 24, color: tint),
    );
  }
}
