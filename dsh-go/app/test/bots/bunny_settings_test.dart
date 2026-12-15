// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:convert';
import 'dart:typed_data';

import 'package:dsh_app/bunny/bunny_settings.dart';
import 'package:dsh_app/remote/secret_store.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'bunny_test_support.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('settings store encrypts ASR key via SecretStore and persists mic toggle', () async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final store = MemorySecretStore();
    final settings = BunnySettings(store: store, prefs: () async => prefs);
    expect(await settings.readAsrKey(), isNull);
    expect(await settings.readShowMic(), isTrue);
    await settings.writeAsrKey('asr-secret');
    expect(store.values['bunny_asr'], 'asr-secret');
    expect(await settings.readAsrKey(), 'asr-secret');
    await settings.writeShowMic(false);
    expect(prefs.getBool('bunny_asr_mic'), isFalse);
    expect(await settings.readShowMic(), isFalse);
    await settings.clearAsrKey();
    expect(await settings.readAsrKey(), isNull);
  });

  test('ASR posts multipart audio to MiniMax speech_to_text and parses text', () async {
    late http.BaseRequest seen;
    String? bodyText;
    final client = MockClient((request) async {
      seen = request;
      bodyText = latin1.decode(request.bodyBytes);
      return http.Response.bytes(utf8.encode(jsonEncode({'text': '你好世界'})), 200, headers: {'content-type': 'application/json; charset=utf-8'});
    });
    final asr = BunnyAsr(client: client);
    final text = await asr.transcribe(
      key: 'test-asr-key',
      wav: Uint8List.fromList(utf8.encode('RIFFxxxxWAVE')),
    );
    expect(text, '你好世界');
    expect(seen.url.toString(), 'https://api.minimax.cn/v1/speech_to_text');
    expect(seen.headers['Authorization'], 'Bearer test-asr-key');
    expect(seen.headers['content-type'], contains('multipart/form-data'));
    expect(bodyText, contains('name="model"'));
    expect(bodyText, contains('asr-1.0'));
    expect(bodyText, contains('name="file"'));
    expect(bodyText, contains('speech.wav'));

    final failing = BunnyAsr(client: MockClient((request) async => http.Response('denied test-asr-key', 401)));
    try {
      await failing.transcribe(key: 'test-asr-key', wav: Uint8List(8));
      fail('accepted failing ASR');
    } on BunnyAsrException catch (error) {
      expect(error.toString().contains('test-asr-key'), isFalse);
    }
    asr.close();
    failing.close();
  });

  testWidgets('settings page saves ASR key, toggles microphone and permission mode', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final store = MemorySecretStore();
    final settings = BunnySettings(store: store, prefs: () async => prefs);
    final permissions = <String>[];
    await tester.pumpWidget(bunnyApp(BunnySettingsPage(
      settings: settings,
      permission: 'default',
      onPermission: (mode) async => permissions.add(mode),
    )));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.mic')), findsNothing);
    await tester.enterText(find.byKey(const Key('bunny.settings.asrKey')), 'asr-key-1');
    await tester.tap(find.byKey(const Key('bunny.settings.saveKey')));
    await tester.pumpAndSettle();
    expect(store.values['bunny_asr'], 'asr-key-1');
    expect(find.text('已保存'), findsWidgets);
    await tester.tap(find.byKey(const Key('bunny.settings.mic')));
    await tester.pumpAndSettle();
    expect(prefs.getBool('bunny_asr_mic'), isFalse);
    await tester.tap(find.byKey(const Key('bunny.settings.permission')));
    await tester.pumpAndSettle();
    expect(find.text('跟随全局'), findsNothing);
    expect(find.byKey(const Key('bunny.permission.option.follow')), findsNothing);
    await tester.tap(find.byKey(const Key('bunny.permission.option.auto')));
    await tester.pumpAndSettle();
    expect(permissions, ['auto']);
    expect(find.text('仅高风险时询问'), findsOneWidget);
  });
}
