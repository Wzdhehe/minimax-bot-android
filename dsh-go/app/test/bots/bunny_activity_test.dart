// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_activity.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  test('concurrent calls, completion, round changes and unknown tools', () {
    Map<String, dynamic> event(String id, String tool, [String phase = 'started']) => {
      'type': 'tool.$phase',
      'payload': {'name': tool, 'toolCallId': id, 'args': 'private'},
    };
    final events = [event('a', 'read_attachment'), event('b', 'browser'), event('b', 'browser', 'finished')];
    expect(bunnyTaskActivity(events)?.$1, '正在读取附件');
    expect(
      bunnyTaskActivity([
        ...events,
        {'type': 'round.ended'},
      ]),
      isNull,
    );
    expect(bunnyTaskActivity([...events, event('a', 'read_attachment', 'finished')]), isNull);
    expect(bunnyTaskActivity([event('a', 'private')])?.$2, 'Handling a tool request');
  });
  test('task shows public action description without using arguments', () {
    final events = [
      {
        'type': 'tool.started',
        'payload': {'toolCallId': '1', 'name': 'run_code', 'description': '核对\n第三章', 'args': 'private'},
      },
    ];
    expect(bunnyTaskActivity(events)?.$1, '核对 第三章');
  });

  testWidgets('main status follows progress and falls back without an activity', (tester) async {
    final client = FakeBunnyClient();
    final active = {
      'id': 'run-1',
      'read': true,
      'activity': {'tool': 'assignment_stop', 'title': '检查资料'},
    };
    client.state['active'] = active;
    client.progressQueue.add({
      'active': {
        ...active,
        'activity': {'tool': 'assignment_stop', 'title': '检查资料', 'done': true},
      },
    });
    client.progressQueue.add({
      'active': {...active, 'activity': null},
    });
    await tester.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await tester.pump();
    await tester.pump();
    expect(find.text('正在暂停《检查资料》'), findsOneWidget);
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pump();
    expect(find.text('已暂停《检查资料》'), findsOneWidget);
    client.state['active'] = {...active, 'activity': null};
    await tester.pump(const Duration(milliseconds: 400));
    await tester.pump();
    expect(find.text('正在思考'), findsOneWidget);
    await tester.pumpWidget(const SizedBox());
  });
}
