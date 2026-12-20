// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_spaces.dart';
import 'package:dsh_app/bunny/bunny_markdown.dart';
import 'package:gpt_markdown/gpt_markdown.dart';
import 'package:dsh_app/bunny/bunny_notes.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  testWidgets('matter and schedule links route to distinct destinations', (tester) async {
    final calls = <String>[];
    await tester.pumpWidget(
      bunnyApp(
        Scaffold(
          body: BunnyMarkdown(
            text: '[Matter](#bunny/space/a) [Schedule](#bunny/cron/b)',
            onOpenSpace: (id) => calls.add('space/$id'),
            onOpenSchedule: (id) => calls.add('cron/$id'),
          ),
        ),
      ),
    );
    final tap = tester.widget<GptMarkdown>(find.byType(GptMarkdown)).onLinkTap!;
    tap('#bunny/space/a', 'Matter');
    tap('#bunny/cron/b', 'Schedule');
    tap('#bunny/space/../other', 'Invalid');
    expect(calls, ['space/a', 'cron/b']);
  });
  testWidgets('brief submits the loaded revision and preserves a stale draft', (tester) async {
    final writes = <Map<String, dynamic>>[];
    await tester.pumpWidget(
      bunnyApp(
        BunnyBriefPage(
          name: 'Alpha',
          id: 'a',
          call: (path, [body]) async {
            expect(path, 'spaces');
            expect(body!['id'], 'a');
            if (body['op'] == 'brief') {
              return {
                'revision': 4,
                'sections': {for (final h in '最新进展|推进建议|约定|已定事项|进展|待定问题|下一步'.split('|')) h: ''},
              };
            }
            writes.add(body);
            throw StateError('version_conflict');
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    await tester.enterText(find.byKey(const Key('bunny.brief.0')), 'Beta');
    await tester.tap(find.text('保存'));
    await tester.pumpAndSettle();
    expect(writes.single['revision'], 4);
    expect(writes.single['op'], 'saveBrief');
    expect((writes.single['sections'] as List).first['content'], 'Beta');
    expect(find.text('Beta'), findsOneWidget);
    expect(find.textContaining('复制草稿'), findsOneWidget);
  });

  testWidgets('memory suggestions wait for explicit adoption', (tester) async {
    final actions = <String>[];
    await tester.pumpWidget(
      bunnyApp(
        BunnyNotesPage(
          call: (path, [data]) async {
            actions.add(data!['op'] as String);
            if (data['op'] == 'adopt') {
              expect(data['version'], 7);
              expect(data['id'], 'original');
            }
            return {
              'enabled': true,
              'items': [],
              'version': 7,
              'candidates': [
                if (actions.length == 1) {'id': 'original', 'text': 'I prefer tables'},
              ],
            };
          },
        ),
      ),
    );
    await tester.pumpAndSettle();
    expect(actions, ['list']);
    expect(find.text('I prefer tables'), findsOneWidget);
    await tester.ensureVisible(find.text('保存为长期记忆'));
    await tester.tap(find.text('保存为长期记忆'));
    await tester.pumpAndSettle();
    expect(actions, ['list', 'adopt']);
    expect(find.text('I prefer tables'), findsNothing);
  });
}
