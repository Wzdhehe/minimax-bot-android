// SPDX-License-Identifier: AGPL-3.0-only
// Independent V11 regression: MobileAdmin Git update follows the V11 revision contract.
import 'package:dsh_app/bunny/plugin_compat/git_import.dart';
import 'package:dsh_app/bunny/plugin_compat/git_source.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../app/test/support/test_fonts.dart';

class RepoAdmin extends MobileAdmin {
  RepoAdmin(super.call, this.snapshot);
  final RepoSnapshot snapshot;
  int fetches = 0;
  @override
  Future<RepoSnapshot> fetchGit(GitSource source) async {
    fetches++;
    return snapshot;
  }
}

class FakeGitServer {
  String version = '1.0.0';
  String revision = 'state-rev-1';
  String change = 'change-1';
  bool installed = true;
  bool enabled = true;
  String? planRevisionOverride;
  bool rejectConfirm = false;
  int updates = 0;
  final calls = <Map<String, dynamic>>[];

  String digestFor(String candidateVersion) =>
      'digest:$version:$revision:$change:$candidateVersion';

  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic>? args]) async {
    expect(action, 'plugins');
    final body = Map<String, dynamic>.from(args!);
    calls.add(body);
    switch (body['op']) {
      case 'list':
        final item = <String, dynamic>{
          'name': 'demo',
          'title': 'Demo',
          'description': 'desc',
          'version': version,
          'source': 'local',
          'enabled': enabled,
          'revision': revision,
          'skills': <String>['demo:review'],
          'servers': <String>[],
          'unsupported': <String>[],
          'scriptCount': 0,
          'git': <String, dynamic>{
            'host': 'github.com',
            'repo': 'owner/demo',
            'ref': 'HEAD',
            'commit': 'a' * 40,
            'subdir': '',
            'selected': 'plugins/demo',
            'path': 'plugins/demo',
          },
        };
        return <String, dynamic>{
          'remote': false,
          'items': <Map<String, dynamic>>[if (installed) item],
        };
      case 'repository':
        if (body['confirm'] == null) {
          if (!installed) return {'pluginError': 'CONFLICT'};
          return {
            'name': 'demo',
            'previous': version,
            'version': '2.0.0',
            'revision': planRevisionOverride ?? revision,
            'digest': digestFor('2.0.0'),
            'added': <String>[],
            'removed': <String>[],
            'dependencies': <String>[],
            'unsupported': <String>[],
          };
        }
        if (rejectConfirm ||
            body['confirm'] != digestFor('2.0.0') ||
            body['expectedRevision'] != revision) {
          return {'pluginError': 'CONFLICT'};
        }
        updates++;
        version = '2.0.0';
        revision = 'state-rev-2';
        change = 'change-2';
        enabled = false;
        return {'id': 'plugin:demo'};
      default:
        throw StateError('unexpected ' + (body['op'] as String));
    }
  }
}

void main() {
  setUpAll(() async => loadTestFonts());
  final snapshot = (sha: 'a' * 40, bytes: 'c3ludGhldGljLXppcA==', subdir: '');

  test('P1 Flutter: V11 preview revision equals list revision; cancel/bad confirm/state change fail closed', () async {
    final server = FakeGitServer();
    final admin = RepoAdmin(server.call, snapshot);
    final item = (await admin.list()).single;
    expect(item['revision'], 'state-rev-1');
    expect(item['git']['selected'], 'plugins/demo');

    // Cancel after preview sends no confirm request and leaves installed state intact.
    Map<String, dynamic>? shown;
    await admin.updateRepository(item, (plan) async {
      shown = plan;
      return false;
    });
    expect(shown, isNotNull);
    expect(shown!['revision'], item['revision']);
    expect(server.calls.where((c) => c['op'] == 'repository'), hasLength(1));
    expect(server.calls.last.containsKey('confirm'), isFalse);
    expect(server.updates, 0);
    expect((await admin.list()).single['version'], '1.0.0');

    // Normal upgrade sends digest + installed revision, then reload sees the new disabled row.
    server.calls.clear();
    final before = (await admin.list()).single;
    Map<String, dynamic>? reviewed;
    await admin.updateRepository(before, (plan) async {
      reviewed = plan;
      return true;
    });
    expect(reviewed, isNotNull);
    expect(reviewed!['revision'], 'state-rev-1');
    expect(reviewed!['previous'], '1.0.0');
    expect(reviewed!['version'], '2.0.0');
    final calls = server.calls.where((c) => c['op'] == 'repository').toList();
    expect(calls, hasLength(2));
    final preview = calls.first;
    final confirm = calls.last;
    expect(preview.containsKey('confirm'), isFalse);
    expect(confirm['confirm'], reviewed!['digest']);
    expect(confirm['expectedRevision'], 'state-rev-1');
    expect(confirm['path'], 'plugins/demo');
    expect(confirm['subdir'], '');
    expect(confirm['commit'], 'a' * 40);
    expect(confirm['host'], 'github.com');
    expect(confirm['repo'], 'owner/demo');
    expect(confirm['ref'], 'HEAD');
    expect(confirm['kind'], 'local');
    final updated = (await admin.list()).single;
    expect(updated['version'], '2.0.0');
    expect(updated['enabled'], false);
    expect(updated['revision'], 'state-rev-2');

    // Preview then state mutation (same installed revision, rotated private changeId):
    // the server rejects the stale digest and it propagates as CONFLICT.
    final s2 = FakeGitServer();
    final a2 = RepoAdmin(s2.call, snapshot);
    final row2 = (await a2.list()).single;
    Object? error;
    try {
      await a2.updateRepository(row2, (plan) async {
        s2.change = 'change-after-preview';
        return true;
      });
    } catch (e) {
      error = e;
    }
    expect(error, isA<StateError>());
    expect((error as StateError).message, 'CONFLICT');
    expect(s2.updates, 0);
    expect((await a2.list()).single['version'], '1.0.0');

    // Preview revision mismatch (old client/server skew) still fails before deciding.
    final s3 = FakeGitServer()..planRevisionOverride = 'state-rev-0';
    final a3 = RepoAdmin(s3.call, snapshot);
    final row3 = (await a3.list()).single;
    var decided = false;
    Object? mismatch;
    try {
      await a3.updateRepository(row3, (plan) async {
        decided = true;
        return true;
      });
    } catch (e) {
      mismatch = e;
    }
    expect(mismatch, isA<StateError>());
    expect((mismatch as StateError).message, 'CONFLICT');
    expect(decided, false);
    expect(s3.calls.where((c) => c['op'] == 'repository'), hasLength(1));
    expect(s3.calls.last.containsKey('confirm'), isFalse);
    expect((await a3.list()).single['version'], '1.0.0');
  });

  testWidgets('P1 Flutter: Git import update path sends preview digest and installed revision', (t) async {
    final calls = <Map<String, dynamic>>[];
    final admin = MobileAdmin((action, [args]) async {
      expect(action, 'plugins');
      final body = Map<String, dynamic>.from(args!);
      calls.add(body);
      if (body['op'] != 'repository') throw StateError('unexpected ' + (body['op'] as String));
      if (body['path'] == null) return {'items': ['plugins/demo']};
      if (body['confirm'] == null) {
        return {
          'name': 'demo',
          'previous': '1.0.0',
          'version': '2.0.0',
          'revision': 'state-rev-1',
          'digest': 'preview-digest',
          'skills': <String>['demo:review'],
          'added': <String>[],
          'removed': <String>[],
          'unsupported': <String>[],
        };
      }
      return {'id': 'plugin:demo'};
    });
    await t.pumpWidget(
      MaterialApp(
        home: GitImportPage(
          admin: admin,
          mode: 'plugin',
          fetch: (_) async => (sha: 'a' * 40, bytes: 'c3ludGhldGlj', subdir: ''),
        ),
      ),
    );
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextField), 'https://github.com/owner/demo');
    await t.tap(find.text('读取仓库'));
    await t.pumpAndSettle();
    await t.tap(find.text('plugins/demo'));
    await t.pumpAndSettle();
    expect(find.text('更新 demo？'), findsOneWidget);
    expect(find.textContaining('当前版本 1.0.0'), findsOneWidget);
    await t.tap(find.text('确认更新'));
    await t.pumpAndSettle();
    final confirm = calls.last;
    expect(confirm['confirm'], 'preview-digest');
    expect(confirm['expectedRevision'], 'state-rev-1');
    expect(confirm['path'], 'plugins/demo');
    expect(calls.where((c) => c['op'] == 'repository'), hasLength(3));
  });
}
