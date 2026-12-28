// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:dsh_app/bunny/plugin_compat/plugins_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('only a reviewed backup can be restored and the restored plugin stays off', (t) async {
    var restored = false;
    final writes = <PluginInfo>[];
    final admin = MobileAdmin((action, [body]) async {
      expect(action, 'plugins');
      switch (body!['op']) {
        case 'list':
          return {
            'items': [
              <String, dynamic>{
                'name': 'demo',
                'title': 'Demo',
                'description': 'Example',
                'source': 'local',
                'enabled': !restored,
                'version': restored ? '1.0.0' : '2.0.0',
                'skills': ['demo:notes'],
                'servers': [],
                'unsupported': [],
                'canRollback': !restored,
              },
            ],
          };
        case 'previewRollback':
          expect(body['id'], 'plugin:demo');
          return {
            'revision': 'reviewed',
            'previous': '2.0.0',
            'version': '1.0.0',
            'added': ['demo:notes'],
            'removed': [],
            'dependencies': [],
            'unsupported': [],
          };
        case 'rollback':
          writes.add(body);
          restored = true;
          return {};
        default:
          throw StateError('unexpected call');
      }
    });
    await t.pumpWidget(MaterialApp(home: BunnyPluginsPage(admin: admin)));
    await t.pumpAndSettle();
    final restore = find.text('Restore previous version');
    for (final choice in ['Cancel', 'Confirm rollback']) {
      await t.ensureVisible(restore);
      await t.tap(restore);
      await t.pumpAndSettle();
      expect(find.text('demo · 2.0.0 → 1.0.0'), findsOneWidget);
      expect(writes, isEmpty);
      await t.tap(find.text(choice));
      await t.pumpAndSettle();
    }
    expect(writes.single, {'op': 'rollback', 'id': 'plugin:demo', 'expectedRevision': 'reviewed'});
    expect(restore, findsNothing);
    expect(t.widget<SwitchListTile>(find.byType(SwitchListTile)).value, isFalse);
  });
}
