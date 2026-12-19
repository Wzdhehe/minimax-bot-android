// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:dsh_app/bunny/plugin_compat/plugins_page.dart';

class Fake implements PluginAdmin {
  bool installed = false, enabled = false, connected = false;
  @override
  Future<List<PluginInfo>> list() async => [
    if (installed)
      {
        'name': 'demo',
        'title': 'Demo',
        'description': 'Sample',
        'version': '1.0.0',
        'skills': ['demo:check'],
        'servers': ['remote'],
        'enabled': enabled,
        'connected': [if (connected) 'remote'],
      },
  ];
  @override
  Future<void> pickAndInstall() async {
    installed = true;
  }

  @override
  Future<void> enable(String name, bool value) async {
    enabled = value;
  }

  @override
  Future<void> uninstall(String name) async {
    installed = false;
  }

  @override
  Future<void> connect(String name, String server) async {
    connected = true;
  }
}

void main() {
  testWidgets('install, enable, connect and confirm uninstall', (t) async {
    final admin = Fake();
    await t.pumpWidget(MaterialApp(home: BunnyPluginsPage(admin: admin)));
    await t.pumpAndSettle();
    Future<void> press(Finder f) async {
      await t.ensureVisible(f);
      await t.tap(f);
      await t.pumpAndSettle();
    }

    await press(find.text('Install local ZIP'));
    expect(find.text('demo:check'), findsOneWidget);
    expect(
      t
          .widget<TextButton>(find.widgetWithText(TextButton, 'Connect'))
          .onPressed,
      isNull,
    );
    await press(find.byType(Switch));
    await press(find.text('Connect'));
    expect(admin.connected, isTrue);
    await press(find.text('Uninstall'));
    await press(find.text('Cancel'));
    expect(admin.installed, isTrue);
    await press(find.text('Uninstall'));
    await press(find.widgetWithText(FilledButton, 'Uninstall'));
    expect(find.text('No plugins installed'), findsOneWidget);
  });
}
