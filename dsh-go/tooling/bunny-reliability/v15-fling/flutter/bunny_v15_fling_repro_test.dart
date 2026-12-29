// SPDX-License-Identifier: AGPL-3.0-only
// Expected-RED defect reproduction on fixed V14 f411d72. Not counted as PASS.
// Each test asserts the expected behavior; a failure is evidence for the
// corresponding finding in docs/research/v15-fling/findings.md.
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:gpt_markdown/gpt_markdown.dart';

import 'bunny_test_support.dart';
import 'bunny_v15_fling_fixture.dart';
import 'bunny_v15_fling_harness.dart';

void main() {
  setUpAll(v15LoadFonts);

  testWidgets('repro V15F-01 folded plain long reply should skip GptMarkdown', (t) async {
    await v15PrepareView(t);
    final c = FakeBunnyClient();
    c.state['messages'] = [
      {'id': 'plainFold', 'role': 'assistant', 'text': 'a' * 1601, 'createdAtMs': 1700000000000},
    ];
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pump();
    await t.pump();
    final rows = find.byType(GptMarkdown, skipOffstage: false).evaluate().length;
    debugPrint('V15FLING ' + '{"kind":"repro","id":"V15F-01","gptMarkdownMounted":' + rows.toString() + '}');
    expect(rows, 0, reason: 'folded plain reply preview (721 chars) should use the plain Text fast path');
    await v15Unmount(t);
  });

  testWidgets('repro V15F-03 task payload thumbnail should render', (t) async {
    await v15PrepareView(t);
    final response = buildTaskResponse(12, variant: V15Variant.mixed);
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'job',
          settings: await memorySettings(),
          call: (action, [body]) async => action == 'task' ? response : <String, dynamic>{},
        ),
      ),
    );
    await t.pump();
    await t.pump();
    await t.pump();
    await t.pump();
    final thumb = find.byKey(const Key('bunny.user.thumb.job:6'), skipOffstage: false).evaluate().length;
    debugPrint('V15FLING ' + '{"kind":"repro","id":"V15F-03","taskThumbMounted":' + thumb.toString() + '}');
    expect(thumb, greaterThanOrEqualTo(1), reason: 'message.user payload with fileThumb should render a thumbnail on task page');
    await v15Unmount(t);
  });
}
