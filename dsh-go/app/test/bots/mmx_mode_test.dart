// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_mmx.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets(
    'Full access grants MMX once through Main and submits the bound decision',
    (tester) async {
      final client = FakeBunnyClient();
      const id = 'perm_test-mmx-1001';
      const question =
          'MMX · image generate\nBlue sky\n将发送至 MiniMax，可能计费。是否允许？';
      final digest = 'a' * 64;
      final now = DateTime.now().millisecondsSinceEpoch;
      client.state['permission'] = 'bypassPermissions';
      client.state['messages'] = [
        {
          'role': 'assistant',
          'id': 'a1',
          'text': question,
          'ask': {
            'createdAt': now,
            'status': 'pending',
            'steps': [
              {
                'question': question,
                'options': [
                  {'label': 'allow'},
                  {'label': 'deny'},
                ],
              },
            ],
            'permission': {
              'action': 'mmx',
              'schemaVersion': 1,
              'requestId': id,
              'digest': digest,
              'targetVersion': null,
              'params': {'command': 'image generate', 'prompt': 'Blue sky'},
              'expiresAt': now + 60000,
            },
          },
        },
      ];
      final messenger = tester.binding.defaultBinaryMessenger;
      final grants = <Map>[];
      messenger.setMockMethodCallHandler(BunnyMmx.channel, (call) async {
        if (call.method == 'mmxState') return {'ready': true};
        if (call.method == 'mmxApprove') grants.add(call.arguments as Map);
        return true;
      });
      addTearDown(
        () => messenger.setMockMethodCallHandler(BunnyMmx.channel, null),
      );
      await tester.pumpWidget(
        bunnyApp(BunnyHome(client: client, settings: await memorySettings())),
      );
      await pumpUntil(tester, () => client.sentBodies.isNotEmpty);
      expect(grants.single['question'], question);
      final permission = client.sentBodies.single['permission'] as Map;
      expect(permission['requestId'], id);
      expect(permission['digest'], digest);
      expect(permission['decision'], 'allow');
      await tester.pumpWidget(const SizedBox());
    },
  );
}
