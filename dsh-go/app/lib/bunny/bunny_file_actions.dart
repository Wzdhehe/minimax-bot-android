// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_files.dart';

Future<Directory> _exportRoot() async => Directory('${(await getTemporaryDirectory()).path}/artifacts/bunny');

Future<void> clearBunnyExportCache() async {
  final root = await _exportRoot();
  if (await root.exists()) await root.delete(recursive: true);
  PaintingBinding.instance.imageCache.clear();
}

// Always export a checked snapshot, never a stale or editable mirror path.
Future<void> _exportFiles(BuildContext context, BunnyFilesCall call, List<BunnyFileEntry> files, String action) async {
  final l = _fileLabels(context);
  if (files.isEmpty || (action == 'external' && files.length != 1)) return;
  try {
    final root = await _exportRoot();
    await root.create(recursive: true);
    final dir = await root.createTemp('out-');
    final output = <XFile>[];
    for (final file in files) {
      final data = await call('files', {'op': 'read', 'id': file.id});
      if (data['version'] != file.version ||
          data['id'] != file.id ||
          data['name'] != file.name ||
          data['text'] is! String ||
          file.name.isEmpty ||
          file.name == '.' ||
          file.name == '..' ||
          RegExp(r'[/\\\x00]').hasMatch(file.name)) {
        throw const BunnyConflictException();
      }
      final path = '${dir.path}/${file.name}';
      await File(path).writeAsString(data['text'] as String, flush: true);
      output.add(XFile(path, mimeType: file.mime, name: file.name));
    }
    if (!context.mounted) return;
    if (action == 'external') {
      await const MethodChannel('dsh/files').invokeMethod('open', {
        'path': output.single.path,
        'mime': files.single.mime,
        'name': files.single.name,
        'chooser': true,
      });
    } else {
      final box = context.findRenderObject() as RenderBox;
      await SharePlus.instance.share(
        ShareParams(
          files: output,
          fileNameOverrides: files.map((e) => e.name).toList(),
          sharePositionOrigin: box.localToGlobal(Offset.zero) & box.size,
        ),
      );
    }
  } catch (error) {
    if (!context.mounted) return;
    ScaffoldMessenger.of(context).showSnackBar(
      SnackBar(
        content: Text(error is PlatformException && error.code == 'no_app' ? l.bunnyPrefNoApp : l.bunnyPrefExportError),
      ),
    );
  }
}

List<PopupMenuEntry<String>> _exportMenu(BuildContext context) => [
  PopupMenuItem(value: 'external', child: Text(_fileLabels(context).bunnyPrefExternal)),
  PopupMenuItem(value: 'share', child: Text(_fileLabels(context).bunnyPrefShare)),
];
