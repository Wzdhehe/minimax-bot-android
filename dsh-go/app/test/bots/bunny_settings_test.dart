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

  testWidgets('tool capability section shows role conditions read-only from state catalog', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final settings = BunnySettings(store: MemorySecretStore(), prefs: () async => prefs);
    Map<String, dynamic> availability(bool exposed, String? reason) => {
      'exposed': exposed,
      'reason': reason,
    };
    final tools = {
      'assistantSelected': true,
      'workerSelected': false,
      'hasAttachments': false,
      'greeting': false,
      'items': [
        {
          'name': 'ask_user',
          'description': 'Ask the user for a decision in an interactive card.',
          'category': 'interaction',
          'risk': 'none',
          'roles': ['assistant'],
          'requires': {'assistant': ['model']},
          'inputs': ['steps'],
          'resultFormat': 'ask-card',
          'errors': ['invalid_steps'],
          'availability': {'assistant': availability(true, null)},
        },
        {
          'name': 'background_task',
          'description': 'Delegate work.',
          'category': 'delegation',
          'risk': 'none',
          'roles': ['assistant'],
          'requires': {'assistant': ['model', 'worker-model']},
          'inputs': ['prompt'],
          'resultFormat': 'delegated text',
          'errors': ['unexpected_action'],
          'availability': {'assistant': availability(false, 'worker-model-required')},
        },
        {
          'name': 'deliver_file',
          'description': 'Save a file.',
          'category': 'deliverables',
          'risk': 'write',
          'roles': ['assistant', 'worker'],
          'requires': {'assistant': ['model', 'not-greeting'], 'worker': ['model', 'worker-model']},
          'inputs': ['name', 'content', 'folder'],
          'resultFormat': 'json',
          'errors': ['invalid_request'],
          'availability': {
            'assistant': availability(true, null),
            'worker': availability(false, 'worker-model-required'),
          },
        },
        {
          'name': 'list_attachments',
          'description': 'List local files.',
          'category': 'attachments',
          'risk': 'none',
          'roles': ['assistant', 'worker'],
          'requires': {'assistant': ['model', 'not-greeting', 'current-attachment'], 'worker': ['model', 'worker-model', 'current-attachment']},
          'inputs': [],
          'resultFormat': 'json',
          'errors': [],
          'availability': {
            'assistant': availability(false, 'current-attachment-required'),
            'worker': availability(false, 'worker-model-required'),
          },
        },
      ],
    };
    await tester.pumpWidget(bunnyApp(BunnySettingsPage(settings: settings, tools: tools)));
    await tester.pumpAndSettle();
    await tester.scrollUntilVisible(find.byKey(const Key('bunny.settings.tools')), 240, scrollable: find.byType(Scrollable).first);
    expect(find.text('工具与能力'), findsOneWidget);
    expect(find.textContaining('不会每条消息发送全部工具'), findsOneWidget);
    expect(find.byKey(const Key('bunny.settings.tool.ask_user')), findsOneWidget);
    expect(find.textContaining('未选择工作模型'), findsWidgets);
    expect(find.textContaining('可用（普通请求）'), findsWidgets);
    await tester.scrollUntilVisible(find.byKey(const Key('bunny.settings.tool.list_attachments')), 240, scrollable: find.byType(Scrollable).first);
    expect(find.byKey(const Key('bunny.settings.tool.list_attachments')), findsOneWidget);
    expect(find.textContaining('需要本轮本地附件'), findsWidgets);
    expect(find.byKey(const Key('bunny.settings.permission')), findsNothing);
    expect(find.text('权限模式'), findsNothing);
  });

  testWidgets('ASR settings page saves key and microphone toggle only', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final store = MemorySecretStore();
    final settings = BunnySettings(store: store, prefs: () async => prefs);
    await tester.pumpWidget(bunnyApp(BunnySettingsPage(settings: settings)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.mic')), findsNothing);
    expect(find.byKey(const Key('bunny.settings.permission')), findsNothing);
    expect(find.text('权限模式'), findsNothing);
    await tester.enterText(find.byKey(const Key('bunny.settings.asrKey')), 'asr-key-1');
    await tester.tap(find.byKey(const Key('bunny.settings.saveKey')));
    await tester.pumpAndSettle();
    expect(store.values['bunny_asr'], 'asr-key-1');
    expect(find.text('已保存'), findsWidgets);
    await tester.tap(find.byKey(const Key('bunny.settings.mic')));
    await tester.pumpAndSettle();
    expect(prefs.getBool('bunny_asr_mic'), isFalse);
  });
}
