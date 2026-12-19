// SPDX-License-Identifier: AGPL-3.0-only

import 'package:dsh_app/bunny/bunny_settings.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'bunny_test_support.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('mic visibility defaults on and persists independently of credentials', () async {
    final settings = await memorySettings();
    expect(await settings.readShowMic(), isTrue);
    await settings.writeShowMic(false);
    expect(await settings.readShowMic(), isFalse);
  });

  testWidgets('tool capability section shows role conditions read-only from state catalog', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final settings = BunnySettings(prefs: () async => prefs);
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

  testWidgets('Voice settings use MMX and persist microphone visibility', (tester) async {
    SharedPreferences.setMockInitialValues({});
    final prefs = await SharedPreferences.getInstance();
    final settings = BunnySettings(prefs: () async => prefs);
    await tester.pumpWidget(bunnyApp(BunnySettingsPage(settings: settings)));
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('bunny.mic')), findsNothing);
    expect(find.byKey(const Key('bunny.settings.permission')), findsNothing);
    expect(find.text('权限模式'), findsNothing);
    expect(find.byType(TextField), findsNothing);
    expect(find.textContaining('MMX CLI 和语音输入共用'), findsOneWidget);
    await tester.tap(find.byKey(const Key('bunny.settings.mic')));
    await tester.pumpAndSettle();
    expect(prefs.getBool('bunny_asr_mic'), isFalse);
  });
}
