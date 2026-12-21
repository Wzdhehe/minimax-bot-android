// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:typed_data';

import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_pages.dart';
import 'package:dsh_app/bunny/plugin_compat/plugins_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

class Fixture extends MobileAdmin {
  Fixture(super.call);
  @override
  Future<Uint8List> pick(bool skill) async => Uint8List.fromList([1, 2]);
}

void main() {
  testWidgets('scoped import is explicit and bound to the selected role', (t) async {
    final calls = <PluginInfo>[];
    final admin = Fixture((path, [fields]) async {
      calls.add(fields!);
      return {'items': [], 'broken': []};
    });
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(body: MobileSkills(admin: admin)),
      ),
    );
    await t.pumpAndSettle();
    await t.tap(find.text('导入 SKILL.md'));
    await t.pump();
    await t.pump(const Duration(milliseconds: 350));
    expect(calls.where((c) => c['op'] == 'install'), isEmpty);
    await t.tap(find.text('仅任务会话'));
    await t.pumpAndSettle();
    expect(calls.singleWhere((c) => c['op'] == 'install')['scope'], 'task');
  });

  testWidgets('update compares the chosen archive before mutation and supports cancellation', (t) async {
    final calls = <PluginInfo>[];
    final admin = Fixture((path, [fields]) async {
      calls.add(fields!);
      return {
        'previous': '1.0.0',
        'version': '2.0.0',
        'revision': 'old',
        'added': ['demo:sheet'],
        'removed': ['demo:doc'],
        'dependencies': ['Ubuntu'],
        'unsupported': ['hooks'],
      };
    });
    await t.pumpWidget(const MaterialApp(home: Scaffold()));
    final context = t.element(find.byType(Scaffold));
    for (final approve in [false, true]) {
      calls.clear();
      final result = admin.reviewUpdate('demo', '1.0.0', true, (plan) => confirmPluginUpdate(context, plan));
      await t.pumpAndSettle();
      expect(calls.single['op'], 'previewUpdate');
      expect(find.textContaining('demo:sheet'), findsOneWidget);
      expect(find.textContaining('demo:doc'), findsOneWidget);
      await t.tap(find.text(approve ? '确认更新' : '取消'));
      await t.pumpAndSettle();
      expect(await result, approve);
      expect(calls.length, approve ? 2 : 1);
      if (approve) {
        expect(calls.last['bytes'], calls.first['bytes']);
        expect(calls.last['expectedRevision'], 'old');
      }
    }
  });
}
