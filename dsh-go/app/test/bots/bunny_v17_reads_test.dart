// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/bunny_attachments.dart';

import 'bunny_local_files_test.dart' show FakeLocalFiles;

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_task_detail.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_performance_test.dart' show count, mount, visibility, page, pending;
import 'bunny_test_support.dart';

void main() {
  testWidgets('inbox held for sixty seconds has one unresolved read then recovers', (t) async {
    final c = FakeBunnyClient();
    final hold = Completer<BunnyData>();
    int pending = 0, peak = 0;
    c.handler = (a, b) async {
      if (a == 'task/inbox' && !hold.isCompleted) {
        pending++;
        if (pending > peak) peak = pending;
        try {
          return await hold.future;
        } finally {
          pending--;
        }
      }
      return {};
    };
    await mount(t, c);
    for (int i = 0; i < 60; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    debugPrint('inbox60 peak=$peak outstanding=$pending');
    final before = count(c, 'task/inbox');
    hold.complete({});
    await t.pump();
    for (int i = 0; i < 5; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    expect(peak, 1);
    expect(count(c, 'task/inbox'), greaterThan(before));
    expect(c.sentBodies, isEmpty);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('progress transport failure keeps active turn and draft until verified terminal', (t) async {
    final c = FakeBunnyClient()..state['active'] = {'id': 'run-1', 'progress': 0};
    await mount(t, c);
    final home = t.state<BunnyHomeState>(find.byType(BunnyHome));
    home.draft.text = 'synthetic';
    c.failAction = 'progress';
    await t.pump(const Duration(milliseconds: 400));
    await t.pump();
    expect(home.failed, isFalse);
    expect(home.waiting, isTrue);
    expect(home.draft.text, 'synthetic');
    c.state['active'] = null;
    for (int i = 0; i < 6; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    expect(home.waiting, isFalse);
    expect(home.draft.text, 'synthetic');
    expect(c.sentBodies, isEmpty);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('tail timeout, ten resumes, terminal and late running cannot restart polling', (t) async {
    int calls = 0, pending = 0, peak = 0;
    final hold = Completer<void>();
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'job',
          call: (a, [b]) async {
            if (a != 'task') return {};
            final n = ++calls;
            pending++;
            if (pending > peak) peak = pending;
            if (n == 2) await hold.future;
            pending--;
            final p = page('job');
            if (n > 2) p['task']['state'] = 'completed';
            return p;
          },
        ),
      ),
    );
    await t.pump();
    await t.pump(const Duration(milliseconds: 650));
    for (int i = 0; i < 10; i++) {
      visibility(t, false);
      visibility(t, true);
      await t.pump();
    }
    for (int i = 0; i < 30; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    debugPrint('tail30 peak=$peak calls=$calls');
    hold.complete();
    await t.pump();
    for (int i = 0; i < 5; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    expect(peak, 1);
    expect(calls, 3);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('failed progress and state preserve controls; a late read cannot resurrect ended turn', (t) async {
    final c = FakeBunnyClient();
    final active = {'id': 'a', 'sessionId': 'main', 'canSteer': true, 'read': true};
    c.state['active'] = active;
    c.state['messages'] = [
      {'id': 'u', 'role': 'user', 'text': 'original'},
    ];
    await mount(t, c);
    final h = t.state<BunnyHomeState>(find.byType(BunnyHome));
    h.draft.text = 'synthetic';
    final hold = Completer<BunnyData>();
    var offline = true;
    c.handler = (a, b) async {
      if (a == 'progress') return hold.future;
      if (a == 'state' && offline) throw TimeoutException('test');
      return {};
    };
    await t.pump(const Duration(milliseconds: 400));
    await t.pump(const Duration(seconds: 12));
    await t.pump();
    expect(h.ready, isTrue);
    expect(h.messages.single['id'], 'u');
    expect(find.byKey(const Key('bunny.steer')), findsOneWidget);
    expect(find.byKey(const Key('bunny.stop')), findsOneWidget);
    await t.tap(find.byKey(const Key('bunny.stop')));
    await t.pump();
    offline = false;
    c.state['active'] = null;
    for (int i = 0; i < 4; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    expect(h.waiting, isFalse);
    hold.complete({'__handled__': true, 'active': active});
    await t.pump();
    expect(h.waiting, isFalse);
    expect(count(c, 'stop'), 1);
    expect(c.sentBodies, isEmpty);
    expect(h.draft.text, 'synthetic');
    await t.pumpWidget(const SizedBox());
  });
  testWidgets('verified terminal releases local grant before suspended history bridge', (t) async {
    final c = FakeBunnyClient();
    final local = FakeLocalFiles()
      ..pickQueue.add(
        BunnyAttachment(
          name: 'report.pdf',
          mime: 'application/pdf',
          kind: BunnyAttachmentKind.file,
          size: 2048,
          localFileId: 'lf_Abcdefgh_1234',
          seekable: true,
        ),
      );
    c.state['messages'] = [
      {'id': 'first', 'role': 'assistant', 'text': 'initial'},
    ];
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, localFiles: local, settings: await memorySettings())));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.attach')));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.attach.file')));
    await t.pumpAndSettle();
    await t.enterText(find.byKey(const Key('bunny.draft')), 'sample');
    await t.pump();
    await t.tap(find.byKey(const Key('bunny.send')));
    await t.pump();
    await t.pump();
    expect(c.sentBodies.length, 1);
    final history = Completer<BunnyData>();
    c.handler = (a, b) async => a == 'history' ? history.future : {};
    c.state.addAll({
      'active': null,
      'terminal': 'completed',
      'messages': [
        {'id': 'last', 'role': 'assistant', 'text': 'done'},
      ],
      'nextCursor': 'older',
    });
    c.failAction = 'progress';
    await t.pump(const Duration(milliseconds: 400));
    await t.pump();
    expect(count(c, 'history'), 1);
    expect(local.calls.where((x) => x.$1 == 'endTurn').length, 1);
    history.complete({'__handled__': true, 'messages': [], 'nextCursor': null});
    await t.pump();
    await t.pumpWidget(const SizedBox());
    expect(local.calls.where((x) => x.$1 == 'endTurn').length, 1);
    expect(c.sentBodies.length, 1);
  });

  testWidgets('initial task timeout recovers on screen then stops at terminal', (t) async {
    int reads = 0;
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'job',
          call: (a, [b]) async {
            if (a != 'task') return {};
            if (++reads == 1) throw TimeoutException('synthetic');
            final p = page('job');
            p['task']['state'] = 'completed';
            return p;
          },
        ),
      ),
    );
    await t.pump();
    await t.pump(const Duration(seconds: 3));
    await t.pump();
    await t.pump(const Duration(seconds: 30));
    expect(reads, 2);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('uncancellable old host permits replacement after bounded isolation and ignores late owner', (t) async {
    final c = FakeBunnyClient()..state['historyScope'] = 'current';
    final old = Completer<BunnyData>();
    int reads = 0;
    c.handler = (a, b) async {
      if (a == 'task/inbox' && ++reads == 1) return old.future;
      return {};
    };
    await mount(t, c);
    final home = t.state<BunnyHomeState>(find.byType(BunnyHome));
    home.draft.text = 'new';
    for (int i = 0; i < 73; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    expect(reads, 2);
    old.complete({'__handled__': true, 'historyScope': 'old', 'requests': []});
    await t.pump();
    expect(home.draft.text, 'new');
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 90));
    expect(reads, 2);
  });
  testWidgets('a slow report state read cannot hold the approval reader', (t) async {
    final c = FakeBunnyClient();
    await mount(t, c);
    final slow = Completer<void>();
    c.handler = (a, b) async {
      if (a == 'state') await slow.future;
      return {};
    };
    c.state['inbox']['reports']['total'] = 1;
    await t.pump(const Duration(seconds: 4));
    await t.pump();
    expect(count(c, 'state'), 2);
    c.state['inbox'] = pending(1);
    await t.pump(const Duration(seconds: 4));
    await t.pump();
    expect(find.byKey(const Key('bunny.task.request.allow.p0')), findsOneWidget);
    slow.complete();
    await t.pump();
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('a full terminal snapshot invalidates an earlier tail after cursor zero', (t) async {
    int reads = 0;
    final old = Completer<BunnyData>();
    await t.pumpWidget(
      bunnyApp(
        BunnyTaskDetailPage(
          sessionId: 'job',
          call: (a, [b]) async {
            if (a != 'task') return {};
            if (++reads == 2) return old.future;
            final p = page('job');
            if (reads > 2) p['task']['state'] = 'completed';
            return p;
          },
        ),
      ),
    );
    await t.pump();
    await t.pump(const Duration(milliseconds: 650));
    expect(reads, 2);
    final refresh = t.widget<RefreshIndicator>(find.byType(RefreshIndicator).first);
    unawaited(refresh.onRefresh());
    await t.pump();
    expect(reads, 3);
    old.complete(page('job'));
    await t.pump();
    for (int i = 0; i < 5; i++) {
      await t.pump(const Duration(seconds: 1));
    }
    expect(reads, 3);
    await t.pumpWidget(const SizedBox());
  });
}
