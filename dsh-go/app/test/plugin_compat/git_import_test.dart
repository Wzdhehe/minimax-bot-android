// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/plugin_compat/git_import.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  test('limits Git URLs to public GitHub and parses tree links', () {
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
