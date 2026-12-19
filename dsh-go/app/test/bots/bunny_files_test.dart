// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_files.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  FakeBunnyClient seeded() {
    final client = FakeBunnyClient();
    client.folders.addAll(['工作', '归档/旧']);
    client.files['f1'] = {...fileRow('f1', name: 'joke.txt'), 'content': '冷笑话内容'};
    client.files['f2'] = {...fileRow('f2', name: 'main.dart', type: 'code', size: 500), 'content': 'void main() {}'};
    client.files['f3'] = {...fileRow('f3', name: 'cat.png', folder: '工作', type: 'image', size: 2048), 'content': 'png'};
    return client;
  }

  testWidgets('long press selects files, batch trash checks all versions and needs confirmation', (tester) async {
    final client = seeded();
    final batches = <List>[];
    await tester.pumpWidget(bunnyApp(BunnyDeliverablesPage(call: (action, [body]) async {
      if (body?['op'] == 'trashFiles') {
        batches.add(body!['items'] as List);
        return {'moved': 2};
      }
      return client.call(action, body);
    })));
    await tester.pumpAndSettle();
    await tester.longPress(find.byKey(const Key('bunny.file.f1')));
    await tester.pumpAndSettle();
    expect(tester.widget<IconButton>(find.byKey(const Key('bunny.batch.external'))).onPressed, isNotNull);
    await tester.tap(find.text('全选'));
    await tester.pumpAndSettle();
    expect(tester.widget<IconButton>(find.byKey(const Key('bunny.batch.external'))).onPressed, isNull);
    expect(tester.widget<IconButton>(find.byKey(const Key('bunny.batch.share'))).onPressed, isNotNull);
    await tester.tap(find.byKey(const Key('bunny.batch.trash')));
    await tester.pumpAndSettle();
    expect(batches, isEmpty);
    await tester.tap(find.byKey(const Key('bunny.files.deleteConfirm')));
    await tester.pumpAndSettle();
    expect(batches.single.map((e)=>e['id']), unorderedEquals(['f1','f2']));
    expect(batches.single.every((e)=>e['version'] is String), isTrue);
  });

  testWidgets('visible trash controls, restore, purge cancellation and snapshot confirmation', (tester) async {
    final client = seeded();
    final items = [
      for (final id in ['one', 'two', 'three'])
        <String, dynamic>{
          'id': id,
          'path': 'work/$id.txt',
          'kind': 'file',
          'bytes': 6,
          'files': 1,
          'deletedAt': 1704000000000,
          'version': 'v-$id',
        },
    ];
    final actions = <String>[];
    Future<Map<String, dynamic>> call(String action, [Map<String, dynamic>? body]) async {
      final op = body?['op'];
      if (op == 'listTrash') {
        return {
          'items': [...items],
          'version': 'snapshot-${items.length}',
        };
      }
      if (op == 'emptyTrash') {
        expect(body?['version'], 'snapshot-1');
        items.clear();
        return {'purged': 1};
      }
      if (op == 'restoreTrash' || op == 'purgeTrash') {
        expect(body?['version'], 'v-${body?['id']}');
        actions.add(op);
        items.removeWhere((e) => e['id'] == body?['id']);
        return {'path': 'work/restored.txt'};
      }
      return client.call(action, body);
    }

    await tester.pumpWidget(bunnyApp(BunnyDeliverablesPage(call: call)));
    await tester.pumpAndSettle();
    Future<void> tap(String key) async {
      await tester.tap(find.byKey(Key(key)));
      await tester.pumpAndSettle();
    }

    expect(find.byKey(const Key('bunny.folder.trash.工作')), findsOneWidget);
    await tap('bunny.file.trash.f1');
    await tap('bunny.files.deleteCancel');
    expect(client.files.containsKey('f1'), isTrue);
    await tap('bunny.files.trash');
    await tap('bunny.trash.restore.one');
    await tap('bunny.trash.purge.two');
    await tap('bunny.files.deleteCancel');
    expect(actions, ['restoreTrash']);
    await tap('bunny.trash.purge.two');
    await tap('bunny.files.deleteConfirm');
    expect(actions, ['restoreTrash', 'purgeTrash']);
    await tap('bunny.trash.empty');
    await tap('bunny.files.deleteConfirm');
    expect(items, isEmpty);
    expect(find.text('回收站为空'), findsOneWidget);
    await tester.binding.handlePopRoute();
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.files.trash')), findsOneWidget);
  });

  testWidgets('narrow dark library filters folder names and resets an empty search with keyboard', (tester) async {
    tester.view.physicalSize = const Size(320, 640);
    tester.view.devicePixelRatio = 1;
    addTearDown(tester.view.reset);
    final api = seeded();
    await tester.pumpWidget(bunnyApp(BunnyDeliverablesPage(call: api.call), dark: true));
    await tester.pumpAndSettle();
    final search = find.byKey(const Key('bunny.files.search'));
    await tester.enterText(search, '工作');
    await tester.pump(const Duration(milliseconds: 350));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.folder.工作')), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.files.clear')));
    await tester.pumpAndSettle();
    expect(find.text('joke.txt'), findsOneWidget);
    tester.view.viewInsets = const FakeViewPadding(bottom: 300);
    await tester.enterText(search, 'missing-example');
    await tester.pump(const Duration(milliseconds: 350));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.folder.工作')), findsNothing);
    final reset = find.byKey(const Key('bunny.files.reset'));
    await tester.ensureVisible(reset);
    await tester.pumpAndSettle();
    await tester.tap(reset);
    tester.view.resetViewInsets();
    await tester.pumpAndSettle();
    expect(find.text('joke.txt'), findsOneWidget);
    expect(find.byKey(const Key('bunny.folder.工作')), findsOneWidget);
    expect(tester.takeException(), isNull);
  });

  testWidgets('deliverables page searches, filters by type, sorts, and browses folders', (tester) async {
    final client = seeded();
    final mirror = FakeMirror();
    await tester.pumpWidget(bunnyApp(BunnyDeliverablesPage(call: client.call, mirror: mirror)));
    await tester.pumpAndSettle();
    expect(find.text('交付物空间'), findsOneWidget);
    expect(find.text('joke.txt'), findsOneWidget);
    expect(find.text('main.dart'), findsOneWidget);
    expect(find.byKey(const Key('bunny.folder.工作')), findsOneWidget);
    expect(find.text('/joke.txt'), findsOneWidget);
    expect(find.text('/main.dart'), findsOneWidget);
    expect(
      tester.widget<Text>(find.byKey(const Key('bunny.files.address'))).data,
      '/data/user/0/app/files/BunnyDeliverables',
    );
    expect(mirror.written['工作/cat.png'], 'png');

    await tester.tap(find.byKey(const Key('bunny.folder.工作')));
    await tester.pumpAndSettle();
    expect(find.text('cat.png'), findsOneWidget);
    expect(find.text('/工作/cat.png'), findsOneWidget);
    expect(find.text('joke.txt'), findsNothing);
    expect(
      tester.widget<Text>(find.byKey(const Key('bunny.files.address'))).data,
      '/data/user/0/app/files/BunnyDeliverables/工作',
    );
    await tester.tap(find.byKey(const Key('bunny.files.crumb.root')));
    await tester.pumpAndSettle();
    expect(find.text('joke.txt'), findsOneWidget);

    await tester.enterText(find.byKey(const Key('bunny.files.search')), 'main');
    await tester.pump(const Duration(milliseconds: 350));
    await tester.pumpAndSettle();
    expect(find.text('main.dart'), findsOneWidget);
    expect(find.text('joke.txt'), findsNothing);
    expect(client.fileOps.lastWhere((op) => op['op'] == 'list')['query'], 'main');

    await tester.enterText(find.byKey(const Key('bunny.files.search')), '');
    await tester.pump(const Duration(milliseconds: 350));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.files.type.code')));
    await tester.pumpAndSettle();
    expect(find.text('main.dart'), findsOneWidget);
    expect(find.text('joke.txt'), findsNothing);

    await tester.tap(find.byKey(const Key('bunny.files.type.all')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.files.sort')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.files.sort.size_desc')));
    await tester.pumpAndSettle();
    expect(client.fileOps.lastWhere((op) => op['op'] == 'list')['sort'], 'size_desc');
  });

  testWidgets('deliverables page creates/renames/moves folders and renames/moves files', (tester) async {
    final client = seeded();
    await tester.pumpWidget(bunnyApp(BunnyDeliverablesPage(call: client.call)));
    await tester.pumpAndSettle();

    await tester.tap(find.byKey(const Key('bunny.files.newFolder')));
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.files.nameField')), '资料');
    await tester.tap(find.byKey(const Key('bunny.files.nameConfirm')));
    await tester.pumpAndSettle();
    expect(client.folders, contains('资料'));
    expect(find.byKey(const Key('bunny.folder.资料')), findsOneWidget);

    await tester.tap(find.byKey(const Key('bunny.file.menu.f1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('重命名').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.files.renameField')), 'new.txt');
    await tester.tap(find.byKey(const Key('bunny.files.renameConfirm')));
    await tester.pumpAndSettle();
    expect(client.files['f1']!['name'], 'new.txt');
    expect(find.text('new.txt'), findsOneWidget);
    expect(client.fileOps.lastWhere((op) => op['op'] == 'renameFile')['version'], 'file-version-f1');

    await tester.tap(find.byKey(const Key('bunny.file.menu.f1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('移动').last);
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.folder.pick.工作')));
    await tester.pumpAndSettle();
    expect(client.files['f1']!['folder'], '工作');
    expect(find.text('new.txt'), findsNothing);
    expect(client.fileOps.lastWhere((op) => op['op'] == 'moveFile')['version'], 'file-version-f1');

    await tester.tap(find.byKey(const Key('bunny.folder.menu.工作')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('重命名').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.files.nameField')), '项目');
    await tester.tap(find.byKey(const Key('bunny.files.nameConfirm')));
    await tester.pumpAndSettle();
    expect(client.folders, contains('项目'));
    expect(find.byKey(const Key('bunny.folder.项目')), findsOneWidget);
    expect(client.fileOps.lastWhere((op) => op['op'] == 'renameFolder')['version'], 'fv-工作');
  });

  testWidgets('deliverables page deletes a file and a folder after confirmation', (tester) async {
    final client = seeded();
    await tester.pumpWidget(bunnyApp(BunnyDeliverablesPage(call: client.call)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.file.menu.f1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.file.menu.delete.f1')));
    await tester.pumpAndSettle();
    expect(find.textContaining('回收站还原'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.files.deleteCancel')));
    await tester.pumpAndSettle();
    expect(client.files.containsKey('f1'), isTrue);
    await tester.tap(find.byKey(const Key('bunny.file.menu.f1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.file.menu.delete.f1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.files.deleteConfirm')));
    await tester.pumpAndSettle();
    expect(client.files.containsKey('f1'), isFalse);
    expect(find.text('joke.txt'), findsNothing);
    expect(client.fileOps.lastWhere((op) => op['op'] == 'trashFile')['version'], 'file-version-f1');

    await tester.tap(find.byKey(const Key('bunny.folder.menu.工作')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.folder.menu.delete.工作')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.files.deleteConfirm')));
    await tester.pumpAndSettle();
    expect(client.files.containsKey('f3'), isFalse);
    expect(client.folders.contains('工作'), isFalse);
    expect(client.fileOps.lastWhere((op) => op['op'] == 'trashFolder')['version'], 'fv-工作');
  });

  testWidgets('file viewer reads content, shows address, and renames/moves from its menu', (tester) async {
    final client = seeded();
    final mirror = FakeMirror();
    final copied = mockClipboard(tester);
    await tester.pumpWidget(bunnyApp(BunnyFileViewerPage(call: client.call, fileId: 'f1', mirror: mirror)));
    await tester.pumpAndSettle();
    expect(find.text('冷笑话内容'), findsOneWidget);
    expect(find.text('joke.txt'), findsOneWidget);
    expect(
      tester.widget<SelectableText>(find.byKey(const Key('bunny.viewer.address'))).data,
      '/data/user/0/app/files/BunnyDeliverables/joke.txt',
    );
    await tester.tap(find.byKey(const Key('bunny.viewer.copyAddress')));
    await tester.pump();
    expect(copied.last, '/data/user/0/app/files/BunnyDeliverables/joke.txt');
    await tester.tap(find.byKey(const Key('bunny.viewer.menu')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('重命名').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.files.renameField')), 'renamed.txt');
    await tester.tap(find.byKey(const Key('bunny.files.renameConfirm')));
    await tester.pumpAndSettle();
    expect(client.files['f1']!['name'], 'renamed.txt');
    expect(find.text('renamed.txt'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.viewer.menu')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.viewer.menu.delete')), findsOneWidget);
  });

  testWidgets('file viewer renders markdown, highlighted code and CSV tables by format', (tester) async {
    final client = seeded();
    client.files['md'] = {...fileRow('md', name: 'notes.md'), 'content': '# 标题\n\n**粗体**'};
    client.files['csv'] = {...fileRow('csv', name: 'data.csv'), 'content': 'name,score\nAlice,90\nBob,80'};
    await tester.pumpWidget(bunnyApp(BunnyFileViewerPage(call: client.call, fileId: 'md')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.viewer.markdown')), findsOneWidget);
    expect(find.textContaining('标题'), findsOneWidget);
    await tester.pumpWidget(bunnyApp(BunnyFileViewerPage(key: UniqueKey(), call: client.call, fileId: 'f2')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.viewer.code')), findsOneWidget);
    expect(find.textContaining('void main'), findsOneWidget);
    await tester.pumpWidget(bunnyApp(BunnyFileViewerPage(key: UniqueKey(), call: client.call, fileId: 'csv')));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.viewer.table')), findsOneWidget);
    expect(find.text('Alice'), findsOneWidget);
    expect(find.text('Bob'), findsOneWidget);
  });

  testWidgets('file card opens and exposes rename/move/menu actions', (tester) async {
    final opened = <String>[];
    final file = BunnyFileEntry.fromMap(fileRow('f1', name: 'joke.txt'));
    await tester.pumpWidget(
      bunnyApp(
        Scaffold(
          body: BunnyFileCard(
            file: file,
            onOpen: () => opened.add('open'),
            onRename: () => opened.add('rename'),
            onMove: () => opened.add('move'),
            onShowInLibrary: () => opened.add('library'),
            onDelete: () => opened.add('delete'),
          ),
        ),
      ),
    );
    expect(find.text('joke.txt'), findsOneWidget);
    expect(find.text('TXT · 120 B'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.filecard.open.f1')));
    await tester.tap(find.byKey(const Key('bunny.filecard.menu.f1')));
    await tester.pumpAndSettle();
    expect(find.text('在交付物空间查看'), findsOneWidget);
    await tester.tap(find.text('移动'));
    await tester.pumpAndSettle();
    expect(opened, ['open', 'move']);
    await tester.tap(find.byKey(const Key('bunny.filecard.menu.f1')));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const Key('bunny.filecard.menu.delete.f1')));
    await tester.pumpAndSettle();
    expect(opened, ['open', 'move', 'delete']);
  });

  testWidgets('library conflict refreshes content and asks to confirm again', (tester) async {
    final client = seeded();
    var listCalls = 0;
    var conflict = false;
    Future<Map<String, dynamic>> call(String action, [Map<String, dynamic>? body]) async {
      if (action == 'files' && body?['op'] == 'list') listCalls++;
      if (conflict && action == 'files' && body?['op'] == 'renameFile') {
        client.files['f1']!['name'] = 'latest.txt';
        throw const BunnyConflictException();
      }
      return client.call(action, body);
    }

    await tester.pumpWidget(bunnyApp(BunnyDeliverablesPage(call: call)));
    await tester.pumpAndSettle();
    final before = listCalls;
    conflict = true;
    await tester.tap(find.byKey(const Key('bunny.file.menu.f1')));
    await tester.pumpAndSettle();
    await tester.tap(find.text('重命名').last);
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.files.renameField')), 'stale-name.txt');
    await tester.tap(find.byKey(const Key('bunny.files.renameConfirm')));
    await tester.pumpAndSettle();
    expect(listCalls, greaterThan(before));
    expect(find.text('latest.txt'), findsOneWidget);
    expect(find.text('文件已更新，请重新确认'), findsOneWidget);
    expect(client.files['f1']!['name'], 'latest.txt');
  });
}
