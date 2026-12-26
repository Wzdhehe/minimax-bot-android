// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/plugin_compat/git_import.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

class UpdateAdmin extends MobileAdmin {
  UpdateAdmin(super.call);
  @override
  Future<RepoSnapshot> fetchGit(GitSource source) async {
    expect(source.repo, 'a/b');
    expect(source.ref, 'stable');
    return (sha: 'a' * 40, bytes: 'YWJj', subdir: '');
  }
}

void main() {
  test('Git update requires reviewed commit, revision and source directory', () async {
    final calls = <Map>[];
    final admin = UpdateAdmin((_, [args]) async {
      calls.add(args!);
      return {'name': 'demo', 'previous': '1.0.0', 'revision': 'old', 'digest': 'digest'};
    });
    final item = {
      'name': 'demo',
      'version': '1.0.0',
      'revision': 'old',
      'git': {'host': 'gitlab.com', 'repo': 'a/b', 'ref': 'stable', 'subdir': 'test', 'selected': 'tool'},
    };
    await admin.updateRepository(item, (_) async => false);
    expect(calls.length, 1);
    await admin.updateRepository(item, (plan) async => plan['commit'] == 'a' * 40);
    expect(calls.length, 3);
    expect(calls.last['expectedRevision'], 'old');
    expect(calls.last['path'], 'tool');
    expect(calls.last['subdir'], 'test');
    expect(calls.last['confirm'], 'digest');
    await expectLater(admin.updateRepository({...item, 'revision': 'other'}, (_) async => true), throwsStateError);
  });

  test('GitLab groups stay inside a single API path segment', () {
    final s = GitSource.parse('https://gitlab.com/group/team/repo/-/tree/main/examples/plugin');
    expect(s.commitUri.toString(), 'https://gitlab.com/api/v4/projects/group%2Fteam%2Frepo/repository/commits/main');
    expect(s.archiveUri('abc').query, 'sha=abc');
    expect(s.subdir, 'examples/plugin');
    expect(GitSource.parse('https://gitlab.com/group/repo.git').repo, 'group/repo');
    for (final v in [
      'https://gitlab.com/foo/../repo',
      'https://gitlab.com/foo/bar/-/blob/main/readme',
      'https://gitlab.com.evil/a/b',
    ]) {
      expect(() => GitSource.parse(v), throwsFormatException);
    }
  });
  test('limits Git URLs to public hosts and parses tree links', () {
    expect(GitSource.parse('https://github.com/a/b.git').repo, 'a/b');
    final src = GitSource.parse('https://github.com/a/b/tree/main/plugins/demo');
    expect(src.ref, 'main');
    expect(src.subdir, 'plugins/demo');
    for (final link in [
      'http://github.com/a/b',
      'https://github.com.evil.test/a/b',
      'https://user@github.com/a/b',
      'https://github.com/a/b?token=abc',
      'https://github.com/a/b/tree/main/%2e%2e/x',
    ]) {
      expect(() => GitSource.parse(link), throwsFormatException);
    }
  });
  for (final mode in ['market', 'skill', 'plugin']) {
    testWidgets('select and confirm a pinned $mode entry', (tester) async {
      SharedPreferences.setMockInitialValues({});
      final calls = <Map>[];
      final admin = MobileAdmin((action, [args]) async {
        calls.add(args!);
        if (args['path'] == null)
          return {
            'items': ['tool'],
          };
        return {
          'digest': 'abc',
          'name': 'Demo',
          'skills': ['demo'],
          'version': '1.0.0',
        };
      });
      await tester.pumpWidget(
        MaterialApp(
          home: GitImportPage(
            admin: admin,
            mode: mode,
            fetch: (_) async => (sha: '0123456789', bytes: 'YWJj', subdir: ''),
          ),
        ),
      );
      await tester.pumpAndSettle();
      await tester.enterText(find.byType(TextField), 'https://github.com/a/b');
      await tester.tap(find.text(mode == 'market' ? '添加插件市场' : '读取仓库'));
      await tester.pumpAndSettle();
      await tester.tap(find.text('tool'));
      await tester.pumpAndSettle();
      expect(calls.last['confirm'], isNull);
      await tester.tap(find.text('确认导入'));
      await tester.pumpAndSettle();
      expect(calls.last['confirm'], 'abc');
      expect(calls.last['kind'], mode == 'skill' ? 'user' : 'local');
      expect(calls.last['bytes'], calls.first['bytes']);
    });
  }
}
