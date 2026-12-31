// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_phone.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  for (final duplex in [false, true]) {
    testWidgets('no target required, permissions on demand, duplex=$duplex', (t) async {
      final messenger = t.binding.defaultBinaryMessenger;
      var connected = false;
      var opens = 0;
      var permissions = 0;
      messenger.setMockMethodCallHandler(BunnyPhone.channel, (c) async {
        if (c.method == 'phoneAccess') {
          permissions++;
          connected = true;
          return null;
        }
        expect(c.method, 'phoneState');
        return {
          'enabled': true,
          'connected': connected,
          'duplex': duplex,
          'overlayOpen': opens > 0,
          if (opens > 0) 'overlaySession': 's',
        };
      });
      addTearDown(() {
        BunnyPhone.overlayVisible = false;
        messenger.setMockMethodCallHandler(BunnyPhone.channel, null);
      });
      await t.pumpWidget(
        MaterialApp(
          home: BunnySkyLaunch(
            open: () async {
              opens++;
            },
            settings: (_) async => fail('no selection required'),
          ),
        ),
      );
      await t.pumpAndSettle();
      await t.tap(find.text('Open accessibility settings'));
      await t.pumpAndSettle();
      expect(opens, 0);
      await t.tap(find.text('Open overlay'));
      await t.pumpAndSettle();
      expect(opens, 1);
      expect(permissions, 1);
      expect(find.byKey(Key(duplex ? 'sky.launch.duplexPermission' : 'sky.launch.prepareVoice')), findsOneWidget);
    });
  }
  testWidgets('drawer opens a quiet launch page and keeps access controls in one place', (t) async {
    final calls = <String>[];
    final m = t.binding.defaultBinaryMessenger;
    m.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
      calls.add(call.method);
      return {'version': '1', 'enabled': true, 'connected': false, 'permitted': <String>[]};
    });
    addTearDown(() => m.setMockMethodCallHandler(BunnyPhone.channel, null));
    await t.pumpWidget(bunnyApp(BunnyHome(client: FakeBunnyClient(), settings: await memorySettings())));
    await t.pumpAndSettle();
    final scaffold = t.state<ScaffoldState>(find.byType(Scaffold).first);
    if (scaffold.hasDrawer) scaffold.openDrawer();
    await t.pumpAndSettle();
    Future<void> tap(String key) async {
      final f = find.byKey(Key(key));
      expect(f, findsOneWidget);
      await t.ensureVisible(f);
      await t.tap(f);
      await t.pumpAndSettle();
    }

    await tap('bunny.drawer.skydive');
    expect(find.byKey(const Key('sky.launch.open')), findsOneWidget);
    expect(calls.where((m) => m.startsWith('phone')), ['phoneState']);
    await tap('sky.launch.settings');
    expect(find.byKey(const Key('bunny.preferences.skydive')), findsOneWidget);
    expect(find.byKey(const Key('phone.restrictions')), findsOneWidget);
    expect(find.byKey(const Key('bunny.settings.plugins')), findsNothing);
    expect(find.byKey(const Key('sky.ocr')), findsOneWidget);
    expect(calls, isNot(contains('phoneEnable')));
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('existing overlay reopens and collapses with its session', (t) async {
    final calls = <String>[];
    final m = t.binding.defaultBinaryMessenger;
    const sky = MethodChannel('bunny/skydive');
    m.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
      expect(call.method, 'phoneState');
      return {'enabled': true, 'connected': true, 'overlayOpen': true, 'overlaySession': 's'};
    });
    m.setMockMethodCallHandler(sky, (call) async {
      expect(call.arguments, {'sessionId': 's'});
      calls.add(call.method);
      return true;
    });
    addTearDown(() {
      BunnyPhone.overlayVisible = false;
      m.setMockMethodCallHandler(BunnyPhone.channel, null);
      m.setMockMethodCallHandler(sky, null);
    });
    await t.pumpWidget(
      MaterialApp(
        home: BunnySkyLaunch(
          settings: (_) async {
            fail('unexpected settings');
          },
          open: () async {
            calls.add('open');
          },
        ),
      ),
    );
    await t.pumpAndSettle();
    await t.tap(find.text('Return to overlay'));
    await t.pumpAndSettle();
    expect(calls, ['open']);
    await t.tap(find.byKey(const Key('sky.launch.prepareVoice')));
    await t.pumpAndSettle();
    await t.tap(find.text('Collapse overlay'));
    await t.pumpAndSettle();
    expect(calls, ['open', 'prepareVoice', 'collapse']);
    expect(await BunnyPhone.ownsOverlay(), isTrue);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('model and effort use the bound session only', (t) async {
    final calls = <String>[];
    final m = t.binding.defaultBinaryMessenger;
    const option = {'providerId': 'provider', 'modelId': 'model', 'label': 'Demo', 'effort': 'none'};
    m.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
      calls.add(call.method);
      if (call.method == 'phoneSkySelect') expect(call.arguments, {'sessionId': 's', 'option': option});
      return {
        'overlaySession': 's',
        'skyOptions': [option],
        'skyModel': 'Demo',
      };
    });
    addTearDown(() => m.setMockMethodCallHandler(BunnyPhone.channel, null));
    await t.pumpWidget(const MaterialApp(home: BunnyPluginsPage()));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('sky.model')));
    await t.pumpAndSettle();
    await t.tap(find.text('none'));
    await t.pumpAndSettle();
    expect(calls, ['phoneState', 'phoneSkySelect']);
    await t.pumpWidget(const SizedBox());
  });
}
