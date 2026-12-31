// SPDX-License-Identifier: AGPL-3.0-only
// Independent V20.1 Flutter widget checks for Android-effective UI copy in
// both English and Chinese locales. Synthetic channels and data only.
import 'package:dsh_app/bunny/bunny_duplex.dart';
import 'package:dsh_app/bunny/bunny_phone.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_test/flutter_test.dart';

Widget localizedApp(String locale, Widget home) => MaterialApp(
  locale: Locale(locale),
  supportedLocales: const [Locale('en'), Locale('zh')],
  localizationsDelegates: GlobalMaterialLocalizations.delegates,
  home: home,
);

void main() {
  for (final locale in const ['en', 'zh']) {
    final zh = locale == 'zh';

    testWidgets('V20.1 UI [$locale]: general/duplex mode switch and requirement copy', (t) async {
      final ops = <String>[];
      var state = <String, dynamic>{
        'version': 'v1',
        'enabled': false,
        'hasKey': true,
        'generateAudio': true,
        'supportsOmni': true,
      };
      Future<Map> call(String op, Map args) async {
        ops.add(op);
        if (op == 'enable') {
          state = {...state, 'version': 'v2', 'enabled': true};
        } else if (op == 'general') {
          state = {...state, 'version': 'v3', 'enabled': false};
        }
        return state;
      }

      await t.pumpWidget(
        localizedApp(
          locale,
          Scaffold(
            body: BunnyDuplexSettings(
              call: call,
              general: const Directionality(
                textDirection: TextDirection.ltr,
                child: Text('GENERAL-BODY'),
              ),
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text(zh ? '交互模式' : 'Interaction mode'), findsOneWidget);
      expect(find.text(zh ? '通用模式' : 'General'), findsOneWidget);
      expect(find.text(zh ? '全双工模式' : 'Full duplex'), findsOneWidget);
      expect(
        find.text(
          zh
              ? '需 Android 14 及以上、无障碍安全窗口截图能力和麦克风权限。'
              : 'Requires Android 14+, accessibility with secure window capture, and microphone access.',
        ),
        findsOneWidget,
      );
      expect(find.text('GENERAL-BODY'), findsOneWidget);
      expect(find.textContaining('赠送'), findsNothing);
      expect(find.textContaining('签到'), findsNothing);

      await t.tap(find.byKey(const Key('duplex.omni')));
      await t.pumpAndSettle();
      expect(ops, contains('enable'));
      expect(find.text('GENERAL-BODY'), findsNothing);
      expect(find.text(zh ? 'MiniCPM-o 5.5 配置' : 'MiniCPM-o 5.5 settings'), findsOneWidget);

      await t.tap(find.byKey(const Key('duplex.general')));
      await t.pumpAndSettle();
      expect(ops, contains('general'));
      expect(find.text('GENERAL-BODY'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('V20.1 UI [$locale]: failed mode switch shows localized retry copy and keeps mode', (t) async {
      final ops = <String>[];
      Future<Map> call(String op, Map args) async {
        ops.add(op);
        if (op == 'enable') throw Exception('overlay_open');
        return {
          'version': 'v1',
          'enabled': false,
          'hasKey': true,
          'generateAudio': false,
          'supportsOmni': true,
        };
      }

      await t.pumpWidget(
        localizedApp(
          locale,
          Scaffold(
            body: BunnyDuplexSettings(
              call: call,
              general: const Directionality(
                textDirection: TextDirection.ltr,
                child: Text('GENERAL-BODY'),
              ),
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('duplex.omni')));
      await t.pumpAndSettle();
      final retry = zh
          ? '请先结束悬浮窗会话或检查配置，点按重试'
          : 'Close the overlay or check settings, then retry';
      expect(find.text(retry), findsOneWidget);
      expect(find.text('GENERAL-BODY'), findsOneWidget);
      final count = ops.length;
      await t.tap(find.text(retry));
      await t.pumpAndSettle();
      expect(ops.length, greaterThan(count));
      expect(ops.last, 'read');
      expect(find.text('GENERAL-BODY'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('V20.1 UI [$locale]: supportsOmni=false disables duplex and editor save', (t) async {
      final ops = <String>[];
      Future<Map> call(String op, Map args) async {
        ops.add(op);
        return {
          'version': 'v1',
          'enabled': false,
          'hasKey': true,
          'generateAudio': true,
          'supportsOmni': false,
        };
      }

      await t.pumpWidget(
        localizedApp(
          locale,
          Scaffold(
            body: BunnyDuplexSettings(
              call: call,
              link: (_) async => true,
              general: const Directionality(
                textDirection: TextDirection.ltr,
                child: Text('GENERAL-BODY'),
              ),
            ),
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(
        find.text(
          zh ? '当前系统不支持全双工，请使用通用模式。' : 'Duplex unavailable on this device. Use general mode.',
        ),
        findsOneWidget,
      );
      await t.tap(find.byKey(const Key('duplex.omni')));
      await t.pumpAndSettle();
      expect(ops.where((o) => o == 'enable').isEmpty, isTrue);
      expect(find.text('GENERAL-BODY'), findsOneWidget);

      await t.tap(find.byKey(const Key('duplex.edit')));
      await t.pumpAndSettle();
      expect(find.text('MiniCPM-o 5.5'), findsOneWidget);
      expect(
        find.text(
          zh
              ? '需 Android 14 及以上、无障碍安全窗口截图能力和麦克风权限。'
              : 'Requires Android 14+, accessibility with secure window capture, and microphone access.',
        ),
        findsOneWidget,
      );
      final FilledButton save = t.widget<FilledButton>(find.byKey(const Key('duplex.save')));
      expect(save.onPressed, isNull, reason: 'save must be disabled when Omni is unsupported');
      expect(find.text(zh ? '保存并启用' : 'Save and enable'), findsOneWidget);
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('V20.1 UI [$locale]: launch needs no selected target and keeps en/zh copy', (t) async {
      final messenger = t.binding.defaultBinaryMessenger;
      var opens = 0;
      final methods = <String>[];
      messenger.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
        methods.add(call.method);
        if (call.method == 'phoneState') {
          return {
            'version': '1.3.0',
            'enabled': true,
            'connected': true,
            'overlayOpen': false,
            'duplex': false,
            'permitted': <String>[],
            'blocked': <String>[],
          };
        }
        throw StateError('unexpected channel call ' + call.method);
      });
      addTearDown(() => messenger.setMockMethodCallHandler(BunnyPhone.channel, null));

      await t.pumpWidget(
        localizedApp(
          locale,
          BunnySkyLaunch(
            open: () async {
              opens++;
            },
            settings: (_) async {
              fail('settings must not open when enabled and connected');
            },
          ),
        ),
      );
      await t.pumpAndSettle();
      expect(find.text(zh ? '打开悬浮窗' : 'Open overlay'), findsOneWidget);
      expect(find.textContaining('Choose one app'), findsNothing);
      expect(find.textContaining('Allowed app'), findsNothing);
      expect(
        find.text(
          zh
              ? '开窗不会开启麦克风。禁止使用的应用和系统保护页面不可操作。'
              : 'Opening keeps the microphone off. Blocked apps and protected screens are off limits.',
        ),
        findsOneWidget,
      );
      await t.tap(find.byKey(const Key('sky.launch.open')));
      await t.pumpAndSettle();
      expect(opens, 1);
      expect(methods, ['phoneState', 'phoneState']);
      await t.pumpWidget(const SizedBox());
    });

    testWidgets('V20.1 UI [$locale]: blocked app search, toggles, locked rows and protection groups', (t) async {
      final messenger = t.binding.defaultBinaryMessenger;
      final blocked = <String>{'qa.blocked'};
      final writes = <Map<String, dynamic>>[];
      final icons = <String>[];
      messenger.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
        switch (call.method) {
          case 'phoneState':
            return {
              'version': '1.3.0',
              'enabled': true,
              'connected': true,
              'overlayOpen': false,
              'permitted': <String>[],
              'blocked': blocked.toList(),
              'pointerAnimation': false,
              'pointerSpeed': 100,
            };
          case 'phoneRestrictions':
            return [
              {
                'package': 'qa.safe',
                'name': 'Synthetic Notes',
                'locked': false,
                'blocked': blocked.contains('qa.safe'),
              },
              {
                'package': 'qa.blocked',
                'name': 'Synthetic Blocked',
                'locked': false,
                'blocked': blocked.contains('qa.blocked'),
              },
              {
                'package': 'qa.locked',
                'name': 'Synthetic Bank',
                'locked': true,
                'blocked': blocked.contains('qa.locked'),
              },
            ];
          case 'phoneBlock':
            final app = call.arguments['app'] as String;
            final deny = call.arguments['blocked'] as bool;
            writes.add({'app': app, 'blocked': deny});
            if (deny) {
              blocked.add(app);
            } else {
              blocked.remove(app);
            }
            return {'blocked': blocked.toList()};
          case 'phoneIcon':
            icons.add(call.arguments['app'] as String);
            return null;
          default:
            throw StateError('unexpected channel call ' + call.method);
        }
      });
      addTearDown(() => messenger.setMockMethodCallHandler(BunnyPhone.channel, null));

      await t.pumpWidget(
        localizedApp(
          locale,
          Scaffold(body: ListView(children: const [BunnyPluginsPage(embedded: true)])),
        ),
      );
      await t.pumpAndSettle();
      await t.tap(find.byKey(const Key('phone.restrictions')));
      await t.pumpAndSettle();

      expect(find.text(zh ? '已禁止 · 1' : 'Blocked by you · 1'), findsOneWidget);
      expect(find.text(zh ? '系统保护 · 不可关闭 · 1' : 'Always blocked · 1'), findsOneWidget);
      expect(find.text(zh ? '普通应用 · 1' : 'Other apps · 1'), findsOneWidget);
      expect(
        find.textContaining(zh ? '系统保护不可关闭' : 'System protections cannot be disabled'),
        findsOneWidget,
      );
      expect(find.byKey(const Key('phone.locked.qa.locked')), findsOneWidget);
      expect(
        find.byKey(const Key('phone.block.qa.locked')),
        findsNothing,
        reason: 'locked app must not expose a switch',
      );

      await t.enterText(find.byKey(const Key('phone.block.search')), 'qa.blocked');
      await t.pumpAndSettle();
      expect(find.byKey(const Key('phone.block.qa.blocked')), findsOneWidget);
      expect(find.byKey(const Key('phone.block.qa.safe')), findsNothing);
      expect(find.byKey(const Key('phone.locked.qa.locked')), findsNothing);
      await t.enterText(find.byKey(const Key('phone.block.search')), 'Synthetic Notes');
      await t.pumpAndSettle();
      expect(find.byKey(const Key('phone.block.qa.safe')), findsOneWidget);
      await t.enterText(find.byKey(const Key('phone.block.search')), '');
      await t.pumpAndSettle();

      await t.tap(find.byKey(const Key('phone.block.qa.safe')));
      await t.pumpAndSettle();
      expect(writes, [
        {'app': 'qa.safe', 'blocked': true},
      ]);
      expect(find.text(zh ? '已禁止 · 2' : 'Blocked by you · 2'), findsOneWidget);
      expect(find.text(zh ? '普通应用 · 0' : 'Other apps · 0'), findsNothing);
      expect(writes.any((w) => w['app'] == 'qa.locked'), isFalse);
      expect(icons, isNot(contains('qa.locked')));
      await t.pumpWidget(const SizedBox());
    });

    for (final duplex in const [false, true]) {
      for (final voiceOk in const [false, true]) {
        testWidgets('V20.1 UI [$locale] prepareVoice duplex=$duplex ok=$voiceOk copy', (t) async {
          final messenger = t.binding.defaultBinaryMessenger;
          final calls = <String>[];
          final payloads = <Map<dynamic, dynamic>>[];
          messenger.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
            calls.add(call.method);
            if (call.method == 'phoneState') {
              return {
                'version': '1.3.0',
                'enabled': true,
                'connected': true,
                'overlayOpen': true,
                'overlaySession': 'qa-overlay-session',
                'duplex': duplex,
                'permitted': <String>[],
                'blocked': <String>[],
              };
            }
            throw StateError('unexpected channel call ' + call.method);
          });
          const sky = MethodChannel('bunny/skydive');
          messenger.setMockMethodCallHandler(sky, (call) async {
            if (call.method == 'prepareVoice') {
              payloads.add(Map<dynamic, dynamic>.from(call.arguments as Map));
              return voiceOk;
            }
            throw StateError('unexpected skydive call ' + call.method);
          });
          addTearDown(() {
            messenger.setMockMethodCallHandler(BunnyPhone.channel, null);
            messenger.setMockMethodCallHandler(sky, null);
          });

          await t.pumpWidget(
            localizedApp(
              locale,
              BunnySkyLaunch(open: () async {}, settings: (_) async {}),
            ),
          );
          await t.pumpAndSettle();
          final key = Key(duplex ? 'sky.launch.duplexPermission' : 'sky.launch.prepareVoice');
          expect(find.byKey(key), findsOneWidget);
          await t.tap(find.byKey(key));
          await t.pumpAndSettle();
          expect(payloads.single['sessionId'], 'qa-overlay-session');
          final expected = duplex
              ? (voiceOk
                    ? (zh ? '请在 30 秒内点击开始全双工会话' : 'Start within 30 seconds.')
                    : (zh ? '请授权麦克风后重新准备' : 'Grant microphone access and prepare again.'))
              : (voiceOk
                    ? (zh ? '请在 15 秒内按住说话' : 'Hold to talk within 15 seconds.')
                    : (zh ? '请检查麦克风授权后重试，或使用文字' : 'Check microphone access and retry, or type instead.'));
          expect(find.text(expected), findsOneWidget);
          expect(calls.contains('phoneState'), isTrue);
          await t.pumpWidget(const SizedBox());
        });
      }
    }
  }
}
