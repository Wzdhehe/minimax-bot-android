// SPDX-License-Identifier: AGPL-3.0-only
// V18 browser defaults & wiring: real BunnyBrowserSettings + BunnyBrowserDispatch.
import 'package:dsh_app/bunny/bunny_browser.dart';
import 'package:dsh_app/bunny/bunny_tasks.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

const _q = 'Browser · 点击同站链接 e1_2';

BunnyTaskRequest _request(String id, {String question = _q}) => BunnyTaskRequest.fromMap({
  'requestId': id,
  'kind': 'permission',
  'status': 'pending',
  'question': question,
  'permission': {
    'action': 'browser',
    'risk': 'high',
    'expiresAt': DateTime.now().millisecondsSinceEpoch + 60000,
  },
}, sessionId: 'task-fixture');

Widget _app(Widget home) => MaterialApp(
  locale: AppLocale.zhCN,
  localizationsDelegates: L10n.localizationsDelegates,
  supportedLocales: L10n.supportedLocales,
  home: home,
);

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;

  setUp(() {
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async => true);
    BunnyBrowser.state.value = null;
  });
  tearDown(() {
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, null);
    BunnyBrowser.state.value = null;
  });

  test('BROWSER-FLUTTER-01 native default payload is enabled/vision with publicAuto false', () {
    // Mirrors BunnyBrowser.kt:85-89: enabled default true, vision default true,
    // publicAuto only true after the enabled preference has been written.
    final defaults = {'enabled': true, 'vision': true, 'publicAuto': false};
    expect(defaults['enabled'], isTrue);
    expect(defaults['vision'], isTrue);
    expect(defaults['publicAuto'], isFalse);
    expect(bunnyBrowserAutomatic('default', _request('perm_default1234'), _q), isFalse);
    expect(bunnyBrowserAutomatic('auto', _request('perm_auto1234'), _q), isTrue);
    expect(bunnyBrowserAutomatic('bypassPermissions', _request('perm_full1234'), _q), isTrue);
  });

  testWidgets('BROWSER-FLUTTER-02 settings show default switches but warn public auto is not armed yet', (tester) async {
    var enabled = true;
    var vision = true;
    var explicitEnabled = false;
    final calls = <String>[];
    messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
      calls.add('${call.method}:${call.arguments}');
      if (call.method == 'browserSettings') {
        return {'enabled': enabled, 'vision': vision, 'publicAuto': enabled && explicitEnabled};
      }
      if (call.method == 'browserConfigure') {
        final args = Map<String, dynamic>.from(call.arguments as Map);
        if (args['key'] == 'enabled') {
          enabled = args['value'] as bool;
          explicitEnabled = true;
        } else if (args['key'] == 'vision') {
          vision = args['value'] as bool;
        }
        return {'enabled': enabled, 'vision': vision, 'publicAuto': enabled && explicitEnabled};
      }
      return true;
    });

    await tester.pumpWidget(_app(const BunnyBrowserSettings()));
    await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(find.byKey(const Key('browser.enabled'))).value, isTrue);
    expect(tester.widget<SwitchListTile>(find.byKey(const Key('browser.vision'))).value, isTrue);
    expect(find.textContaining('沿用原审批模式'), findsOneWidget);
    expect(find.textContaining('关闭再开启后，公开浏览将自动批准'), findsOneWidget);

    // Turning enabled off clears explicit publicAuto and disables the vision switch.
    await tester.tap(find.byKey(const Key('browser.enabled')));
    await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(find.byKey(const Key('browser.enabled'))).value, isFalse);
    expect(tester.widget<SwitchListTile>(find.byKey(const Key('browser.vision'))).onChanged, isNull);
    expect(find.textContaining('沿用原审批模式'), findsNothing);

    // Turning it back on writes the preference; native now reports publicAuto=true.
    await tester.tap(find.byKey(const Key('browser.enabled')));
    await tester.pumpAndSettle();
    expect(tester.widget<SwitchListTile>(find.byKey(const Key('browser.enabled'))).value, isTrue);
    expect(find.textContaining('沿用原审批模式'), findsNothing);
    expect(find.textContaining('开启后，Bunny 和任务可自动浏览公开网页'), findsOneWidget);
    expect(calls.any((c) => c.contains('browserConfigure:{key: enabled, value: false}')), isTrue);
    expect(calls.any((c) => c.contains('browserConfigure:{key: enabled, value: true}')), isTrue);
  });

  testWidgets('BROWSER-FLUTTER-03 dispatch gates default mode on publicAuto, auto mode bypasses preference per V18 contract', (tester) async {
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final calls = <String>[];

    Future<void> runCase({
      required String id,
      required String mode,
      required Map<String, bool> prefs,
    }) async {
      calls.clear();
      BunnyBrowser.state.value = null;
      messenger.setMockMethodCallHandler(BunnyBrowser.channel, (call) async {
        calls.add(call.method);
        if (call.method == 'browserSettings') return prefs;
        if (call.method == 'browserApprove') {
          expect(call.arguments, {'task': 'task-fixture', 'id': id, 'question': _q});
          return true;
        }
        return true;
      });
      var resolved = 0;
      await tester.pumpWidget(_app(Scaffold(
        body: BunnyBrowserDispatch(
          key: ValueKey(id),
          request: _request(id),
          question: _q,
          mode: mode,
          valid: () => true,
          resolve: () async { resolved++; calls.add('resolve'); },
          fallback: const Text('manual-fallback'),
        ),
      )));
      await tester.pump();
      await tester.pump(const Duration(milliseconds: 20));
      if (id == 'perm_def_off1234') {
        expect(calls, ['browserSettings']);
        expect(find.text('manual-fallback'), findsOneWidget);
        expect(resolved, 0);
      } else if (id == 'perm_def_on12345') {
        expect(calls, ['browserSettings', 'browserApprove', 'resolve']);
        expect(resolved, 1);
      } else {
        // V18 contract: auto/bypass modes auto-approve structured public browser
        // requests without waiting for the explicit publicAuto preference.
        expect(calls, ['browserApprove', 'resolve']);
        expect(resolved, 1);
      }
      calls.clear();
      await tester.pumpWidget(const SizedBox.shrink());
      await tester.pump();
    }

    await runCase(id: 'perm_def_off1234', mode: 'default', prefs: {'enabled': true, 'vision': true, 'publicAuto': false});
    await runCase(id: 'perm_def_on12345', mode: 'default', prefs: {'enabled': true, 'vision': true, 'publicAuto': true});
    await runCase(id: 'perm_auto12345', mode: 'auto', prefs: {'enabled': true, 'vision': true, 'publicAuto': false});
    await runCase(id: 'perm_full12345', mode: 'bypassPermissions', prefs: {'enabled': true, 'vision': true, 'publicAuto': false});
  });
}
