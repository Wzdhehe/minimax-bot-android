// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_phone.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('Skydive stores pointer settings and selects only explicit packages', (t) async {
    final messenger = t.binding.defaultBinaryMessenger;
    final selected = <String>{};
    var animation = true;
    var speed = 100;
    messenger.setMockMethodCallHandler(BunnyPhone.channel, (c) async {
      if (c.method == 'phoneIcon') return null;
      if (c.method == 'phoneRestrictions')
        return [
          for (final id in ['one', 'two', 'locked'])
            {'package': id, 'name': 'Demo', 'locked': id == 'locked', 'permitted': selected.contains(id)},
        ];
      if (c.method == 'phoneAllow') {
        final id = c.arguments['app'] as String;
        if (c.arguments['allowed']) {
          selected.add(id);
        } else {
          selected.remove(id);
        }
      }
      if (c.method == 'phonePointer') {
        animation = c.arguments['animation'];
        speed = c.arguments['speed'];
      }
      return {'permitted': selected.toList(), 'pointerAnimation': animation, 'pointerSpeed': speed};
    });
    addTearDown(() => messenger.setMockMethodCallHandler(BunnyPhone.channel, null));
    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(body: ListView(children: const [BunnyPluginsPage(embedded: true)])),
      ),
    );
    await t.pumpAndSettle();
    Future<void> tap(String key) async {
      final f = find.byKey(Key(key));
      await t.ensureVisible(f);
      await t.tap(f);
      await t.pumpAndSettle();
    }

    await tap('skydive.pointer.speed');
    await t.tap(find.text('2×').last);
    await t.pumpAndSettle();
    expect(speed, 200);
    await tap('skydive.pointer.animation');
    expect(animation, false);
    await tap('skydive.allowed');
    expect(find.byKey(const Key('skydive.allow.locked')), findsNothing);
    await tap('skydive.allow.one');
    await tap('skydive.allow.two');
    expect(selected, {'one', 'two'});
    await t.enterText(find.byType(TextField), 'one');
    await t.pumpAndSettle();
    expect(find.byKey(const Key('skydive.allow.two')), findsNothing);
    await tap('skydive.allow.one');
    expect(selected, {'two'});
    await t.pageBack();
    await t.pumpAndSettle();
    expect(find.textContaining('1 added'), findsOneWidget);
  });
}
