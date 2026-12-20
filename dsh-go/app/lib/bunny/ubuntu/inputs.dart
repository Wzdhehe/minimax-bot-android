// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:convert';

import 'package:file_picker/file_picker.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../l10n/l10n.dart';
import '../bunny_tasks.dart';

class UbuntuInputs extends StatefulWidget {
  const UbuntuInputs({super.key, required this.call, required this.session});
  final BunnyTaskCall call;
  final String session;
  @override
  State<UbuntuInputs> createState() => _InputsState();
}

class _InputsState extends State<UbuntuInputs> {
  final chosen = <String, Map<String, dynamic>>{};
  final local = <PlatformFile>[];
  List<Map<String, dynamic>> files = [];
  bool unavailable = false;
  bool ready = false, busy = false, failed = false;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<Map<String, dynamic>> request(Map<String, dynamic> body) =>
      widget.call('files', {'sessionId': widget.session, ...body});
  Future<void> load() async {
    try {
      final info = await const MethodChannel('bunny/ubuntu').invokeMapMethod<String, dynamic>('status');
      if (info?['available'] != true) {
        unavailable = true;
        throw StateError('unavailable');
      }
      final result = await request({'op': 'ubuntuInputs'});
      final all = await widget.call('files', {'op': 'list'});
      if (!mounted) return;
      files = (all['files'] as List).cast<Map<String, dynamic>>();
      for (final item in result['items'] as List) {
        chosen[item['id'] as String] = Map<String, dynamic>.from(item as Map);
      }
      ready = true;
    } catch (_) {
      failed = true;
    }
    if (mounted) setState(() {});
  }

  Future<void> pick() async {
    try {
      setState(() {
        busy = true;
        failed = false;
      });
      final list = await FilePicker.pickFiles();
      if (chosen.length + local.length + list.length > 16) throw StateError('limit');
      local.addAll(list);
    } catch (_) {
      failed = true;
    }
    if (mounted) {
      setState(() {
        busy = false;
      });
    }
  }

  Future<void> save() async {
    final staged = <String>[];
    setState(() {
      busy = true;
      failed = false;
    });
    try {
      if (chosen.length + local.length > 16) throw StateError('limit');
      final selection = chosen.values.toList();
      for (final file in local) {
        final size = await file.length();
        if (size == null || size <= 0 || size > 64 * 1024 * 1024) throw StateError('size');
        final started = await request({'op': 'ubuntuStage', 'action': 'start', 'name': file.name, 'size': size});
        final id = started['id'] as String;
        staged.add(id);
        const block = 384 * 1024;
        final buffer = Uint8List(block);
        int sent = 0, used = 0;
        await for (final chunk in file.readAsByteStream()) {
          if (!mounted || sent + used + chunk.length > size) throw StateError('changed');
          for (int pos = 0; pos < chunk.length;) {
            final n = (chunk.length - pos).clamp(0, block - used);
            buffer.setRange(used, used + n, chunk, pos);
            used += n;
            pos += n;
            if (used == block || sent + used == size) {
              await request({
                'op': 'ubuntuStage',
                'action': 'chunk',
                'id': id,
                'offset': sent,
                'data': base64Encode(Uint8List.sublistView(buffer, 0, used)),
              });
              sent += used;
              used = 0;
            }
          }
        }
        if (sent != size) throw StateError('changed');
        selection.add({'kind': 'picked', 'id': id});
      }
      await request({'op': 'ubuntuInputs', 'items': selection});
      if (mounted) {
        setState(() => busy = false);
        Navigator.pop(context, true);
      }
    } catch (_) {
      for (final id in staged) {
        try {
          await request({'op': 'ubuntuStage', 'action': 'discard', 'id': id});
        } catch (_) {}
      }
      if (mounted) {
        setState(() {
          busy = false;
          failed = true;
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l = context.l10n;
    return PopScope(
      canPop: !busy,
      child: Scaffold(
        appBar: AppBar(
          title: Text(l.ubuntuInputs),
          actions: [TextButton(onPressed: ready && !busy ? save : null, child: Text(l.ubuntuSave))],
        ),
        body: SafeArea(
          child: ListView(
            padding: const EdgeInsets.all(16),
            children: [
              Text(l.ubuntuInputsHelp),
              if (busy || (!ready && !failed)) const LinearProgressIndicator(),
              if (failed)
                Text(
                  unavailable ? l.ubuntuRequirements : l.ubuntuInputsError,
                  style: TextStyle(color: Theme.of(context).colorScheme.error),
                ),
              if (ready) ...[
                OutlinedButton.icon(
                  icon: const Icon(Icons.attach_file),
                  onPressed: busy ? null : pick,
                  label: Text(l.ubuntuChoose),
                ),
                for (final f in local)
                  ListTile(
                    title: Text(f.name),
                    trailing: IconButton(
                      icon: const Icon(Icons.close),
                      onPressed: busy ? null : () => setState(() => local.remove(f)),
                    ),
                  ),
                for (final e in chosen.entries.where(
                  (e) => e.value['kind'] == 'picked' || !files.any((f) => f['id'] == e.key),
                ))
                  ListTile(
                    title: Text(e.value['name'] as String? ?? l.ubuntuInputsError),
                    trailing: IconButton(
                      icon: const Icon(Icons.close),
                      onPressed: busy ? null : () => setState(() => chosen.remove(e.key)),
                    ),
                  ),
                Text(l.ubuntuLibrary, style: Theme.of(context).textTheme.titleMedium),
                for (final f in files)
                  CheckboxListTile(
                    title: Text(f['path'] as String),
                    subtitle: Text('${f["size"]} B'),
                    value: chosen.containsKey(f['id']),
                    onChanged: busy
                        ? null
                        : (v) => setState(() {
                            final id = f['id'] as String;
                            if (v == true) {
                              chosen[id] = {'kind': 'library', 'id': id, 'version': f['version']};
                            } else {
                              chosen.remove(id);
                            }
                          }),
                  ),
              ],
            ],
          ),
        ),
      ),
    );
  }
}
