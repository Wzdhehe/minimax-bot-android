// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_phone.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('Skydive stores pointer settings and blocks only explicitly denied packages', (t) async {
    final messenger = t.binding.defaultBinaryMessenger;
    final denied = <String>{};
    final icons = <String>[];
    var animation = true;
    var speed = 100;
    messenger.setMockMethodCallHandler(BunnyPhone.channel, (c) async {
      if (c.method == 'phoneIcon') {
        icons.add(c.arguments['app']);
        return null;
      }
      if (c.method == 'phoneRestrictions') {
        return [
          for (final id in ['one', 'two', 'locked'])
            {'package': id, 'name': 'Demo', 'locked': id == 'locked', 'blocked': denied.contains(id)},
        ];
      }
      if (c.method == 'phoneBlock') {
        final id = c.arguments['app'] as String;
        if (c.arguments['blocked']) {
          denied.add(id);
        } else {
          denied.remove(id);
        }
      }
      if (c.method == 'phonePointer') {
        animation = c.arguments['animation'];
        speed = c.arguments['speed'];
      }
      return {
        'permitted': ['legacy'],
        'blocked': denied.toList(),
        'pointerAnimation': animation,
        'pointerSpeed': speed,
      };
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
    expect(find.byKey(const Key('skydive.allowed')), findsNothing);
    await tap('phone.restrictions');
    expect(t.widget<SwitchListTile>(find.byKey(const Key('phone.block.one'))).value, isFalse);
    expect(find.byKey(const Key('phone.block.locked')), findsNothing);
    expect(icons, containsAll(['one', 'two']));
    expect(icons, isNot(contains('locked')));
    await tap('phone.block.one');
    expect(
      t.getTopLeft(find.byKey(const Key('phone.block.one'))).dy,
      lessThan(t.getTopLeft(find.byKey(const Key('phone.locked.locked'))).dy),
    );
    await tap('phone.block.two');
    expect(denied, {'one', 'two'});
    await t.enterText(find.byType(TextField), 'ONE');
    await t.pumpAndSettle();
    expect(find.byKey(const Key('phone.block.two')), findsNothing);
    expect(icons, containsAll(['one', 'two']));
    expect(icons, isNot(contains('locked')));
    await tap('phone.block.one');
    expect(denied, {'two'});
    await t.pump(const Duration(minutes: 10));
    expect(icons, unorderedEquals(['one', 'two']));
    await t.pageBack();
    await t.pumpAndSettle();
    expect(find.textContaining('1 manually blocked'), findsOneWidget);
  });
}
