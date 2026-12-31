// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_duplex.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  testWidgets('unsupported Android cannot enable Omni but general stays available', (t) async {
    final calls = <String>[];
    await t.pumpWidget(MaterialApp(home: Scaffold(body: SingleChildScrollView(child:
      BunnyDuplexSettings(general: const Text('normal'), call: (op, args) async {
        calls.add(op);
        return {'supportsOmni': false};
      })))));
    await t.pumpAndSettle();
    expect(find.textContaining('Android 14'), findsOneWidget);
    await t.tap(find.byKey(const Key('duplex.omni')));
    await t.pumpAndSettle();
    expect(calls, ['read']);
    expect(find.text('normal'), findsOneWidget);
    expect(find.byType(TextField), findsNothing);
  });

  for (final size in [const Size(320, 620), const Size(700, 320)]) {
    testWidgets('duplex transaction, external links and restore $size', (t) async {
      t.view.devicePixelRatio = 1;
      t.view.physicalSize = size;
      addTearDown(t.view.reset);
      var state = <String, dynamic>{'version': 'v', 'enabled': false, 'hasKey': false, 'generateAudio': false};
      final methods = <String>[];
      final urls = <String>[];
      Future<Map> call(String op, Map args) async {
        methods.add(op);
        if (op == 'save') {
          expect(args['version'], 'v');
          if (!state['hasKey']) expect(args['key'], 'synthetic');
          state = {...state, 'enabled': true, 'hasKey': true, 'generateAudio': args['generateAudio']};
        }
        if (op == 'enable') state = {...state, 'enabled': true};
        if (op == 'general') state = {...state, 'enabled': false};
        if (op == 'delete') state = {...state, 'enabled': false, 'hasKey': false, 'generateAudio': false};
        return state;
      }

      Widget app() => MaterialApp(
        builder: (c, w) => MediaQuery(
          data: MediaQuery.of(c).copyWith(textScaler: TextScaler.linear(1.45)),
          child: w!,
        ),
        home: Scaffold(
          body: SingleChildScrollView(
            child: BunnyDuplexSettings(
              call: call,
              link: (u) async {
                urls.add(u.toString());
                return true;
              },
              general: const Text('legacy'),
            ),
          ),
        ),
      );
      Future<void> tap(String key) async {
        final f = find.byKey(Key('duplex.$key'));
        await t.ensureVisible(f);
        await t.pumpAndSettle();
        await t.tap(f);
        await t.pumpAndSettle();
      }

      await t.pumpWidget(app());
      await t.pumpAndSettle();
      expect(find.text('legacy'), findsOneWidget);
      await tap('omni');
      expect(find.textContaining('0.45'), findsOneWidget);
      expect(find.textContaining('签到'), findsNothing);
      expect(find.textContaining('邀请码'), findsNothing);
      await tap('keys');
      await tap('login');
      expect(urls, ['https://platform.modelbest.cn/console/keys', 'https://platform.modelbest.cn/console/login']);
      await tap('cancel');
      expect(methods, ['read']);
      await tap('omni');
      final field = find.byType(TextField);
      expect(t.widget<TextField>(field).obscureText, isTrue);
      await t.enterText(field, 'synthetic');
      await tap('show');
      expect(t.widget<TextField>(field).obscureText, isFalse);
      await tap('save');
      expect(state['generateAudio'], false);
      expect(find.text('legacy'), findsNothing);
      await tap('edit');
      expect(t.widget<TextField>(field).controller!.text, isEmpty);
      await tap('generate');
      await tap('save');
      expect(state['generateAudio'], true);
      await tap('general');
      expect(state['hasKey'], true);
      await tap('omni');
      await t.pumpWidget(const SizedBox());
      await t.pumpWidget(app());
      await t.pumpAndSettle();
      expect(find.text('legacy'), findsNothing);
      await tap('edit');
      await tap('delete');
      expect(state['hasKey'], false);
      expect(find.text('legacy'), findsOneWidget);
      final count = methods.length;
      await t.pump(const Duration(minutes: 10));
      expect(methods.length, count);
      expect(methods, isNot(contains('start')));
    });
  }

  testWidgets('secure editor handles keyboard, rotation and failed write without enabling', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(360, 720);
    addTearDown(t.view.reset);
    const channel = MethodChannel('bunny/duplex');
    final log = <String>[];
    final messenger = t.binding.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(channel, (m) async {
      log.add(m.method);
      if (m.method == 'save') throw PlatformException(code: 'stale');
      return {'version': 'one', 'enabled': false};
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));
    await t.pumpWidget(
      MaterialApp(
        theme: ThemeData.dark(),
        home: const Scaffold(
          body: SingleChildScrollView(child: BunnyDuplexSettings(general: Text('legacy'))),
        ),
      ),
    );
    await t.pumpAndSettle();
    Future<void> tap(String k) async {
      final f = find.byKey(Key('duplex.$k'));
      await t.ensureVisible(f);
      await t.pumpAndSettle();
      await t.tap(f);
      await t.pumpAndSettle();
    }

    await tap('omni');
    expect(log, ['read', 'protect']);
    await t.enterText(find.byType(TextField), 'synthetic');
    t.view.viewInsets = const FakeViewPadding(bottom: 200);
    await t.pumpAndSettle();
    await tap('show');
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    t.view.physicalSize = const Size(680, 360);
    t.view.viewInsets = const FakeViewPadding(bottom: 110);
    await t.pumpAndSettle();
    expect(t.widget<TextField>(find.byType(TextField)).obscureText, isTrue);
    await tap('save');
    expect(find.textContaining(RegExp('未更新|Not updated')), findsOneWidget);
    await tap('cancel');
    expect(log, ['read', 'protect', 'save', 'unprotect']);
    expect(find.text('legacy'), findsOneWidget);
    await t.pumpWidget(const SizedBox());
    await t.pumpAndSettle();
    await t.pump(const Duration(minutes: 10));
    expect(log.length, 4);
    expect(t.binding.hasScheduledFrame, isFalse);
  });
}
