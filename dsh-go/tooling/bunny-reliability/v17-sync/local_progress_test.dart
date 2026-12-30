// SPDX-License-Identifier: AGPL-3.0-only
// Phase 2: local-file authorization release and _progressPace activity effect.
import 'dart:async';

import 'package:dsh_app/bunny/bunny_activity.dart';
import 'package:dsh_app/bunny/bunny_attachments.dart';
import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../app/test/bots/bunny_local_files_test.dart' show FakeLocalFiles;
import '../../../app/test/bots/bunny_test_support.dart';
import 'v17_support.dart';

BunnyAttachment _localReference() => const BunnyAttachment(
  name: 'report.pdf',
  mime: 'application/pdf',
  kind: BunnyAttachmentKind.file,
  size: 2048,
  sizeKnown: true,
  localFileId: 'lf_V17Local_1234',
  seekable: true,
);

class _PaceClient extends FakeBunnyClient {
  _PaceClient(this.clock, this.tools);
  final DateTime Function() clock;
  final List<String> tools;
  final List<DateTime> progressCalls = [];
  int progressIndex = 0;

  @override
  Future<BunnyData> call(String action, [BunnyData? body]) async {
    if (action == 'progress') {
      final index = progressIndex++;
      progressCalls.add(clock());
      final tool = tools[index % tools.length];
      return {
        'active': {
          'id': 'turn-pace',
          'sessionId': 'main',
          'canSteer': true,
          'read': index < 10,
          'progress': 0,
          'activity': {'tool': tool, 'title': 'pace'},
        },
      };
    }
    if (action == 'task/inbox') {
      return {
        'requests': [],
        'reports': {'total': 0, 'latestAtMs': 0, 'replies': 0},
        'active': true,
      };
    }
    return super.call(action, body);
  }
}

void main() {
  testWidgets('v17-s2-12 local file authorize ends turn while paused, endTurn once no revoke', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final c = ControlledBunnyClient(now: () => t.binding.clock.now());
    c.turnId = 'turn-local-1';
    final local = FakeLocalFiles()..pickQueue.add(_localReference());
    await t.pumpWidget(
      bunnyApp(BunnyHome(client: c, localFiles: local, settings: await memorySettings())),
    );
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.attach')));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.attach.file')));
    await t.pumpAndSettle();
    expect(local.calls.where((entry) => entry.$1 == 'pick').length, 1);
    await t.enterText(find.byKey(const Key('bunny.draft')), '读取本地文件');
    await t.pump();
    await t.tap(find.byKey(const Key('bunny.send')));
    await t.pump();
    await t.pump();
    expect(local.calls.where((entry) => entry.$1 == 'authorize').length, 1);
    expect(local.authorized, ['lf_V17Local_1234']);
    expect(c.sentBodies.length, 1);
    final wireFile = Map<String, dynamic>.from(c.sentBodies.single['file'] as Map);
    expect(wireFile, {
      'name': 'report.pdf',
      'mime': 'application/pdf',
      'local': true,
      'fileId': 'lf_V17Local_1234',
      'size': 2048,
    });

    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump();
    final prog1 = c.defer('progress');
    await t.pump(const Duration(milliseconds: 350));
    expect(c.started.where((entry) => entry.action == 'progress').length, 1);
    final prog2 = c.defer('progress');
    prog1.complete({
      'active': {
        'id': 'turn-local-1',
        'sessionId': 'main',
        'read': true,
        'canSteer': true,
        'progress': 0,
      },
    });
    await t.pump();
    await t.pump();
    expect(local.calls.where((entry) => entry.$1 == 'endTurn'), isEmpty);
    await t.pump(const Duration(milliseconds: 350));
    expect(c.started.where((entry) => entry.action == 'progress').length, 2);
    c.state['active'] = null;
    c.state['messages'] = [
      {'id': 'u-local', 'role': 'user', 'text': '读取本地文件'},
    ];
    prog2.complete({'active': null});
    for (var i = 0; i < 8 && local.calls.where((entry) => entry.$1 == 'endTurn').isEmpty; i++) {
      await t.pump();
    }
    expect(local.calls.where((entry) => entry.$1 == 'endTurn').length, 1);
    expect(local.calls.where((entry) => entry.$1 == 'revokeTurn'), isEmpty);
    expect(local.calls.where((entry) => entry.$1 == 'release'), isEmpty);

    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pump();
    await t.pump();
    expect(local.calls.where((entry) => entry.$1 == 'endTurn').length, 1);
    await t.pumpWidget(const SizedBox());
    expect(local.calls.where((entry) => entry.$1 == 'endTurn').length, 1);
    v17Emit('phase2_local_file_release', {
      'clock': 'virtual',
      'localAuthorizeCalls': local.calls.where((entry) => entry.$1 == 'authorize').length,
      'localProgressPollsWhilePaused': 2,
      'endTurnCalls': local.calls.where((entry) => entry.$1 == 'endTurn').length,
      'revokeTurnCalls': local.calls.where((entry) => entry.$1 == 'revokeTurn').length,
      'releaseCalls': local.calls.where((entry) => entry.$1 == 'release').length,
      'wireFile': wireFile,
    });
  });

  testWidgets('v17-s2-13 _progressPace backs off on constant read although activity changes every poll; read toggle resets to 350ms', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final tools = <String>[
      'browser',
      'web_search',
      'web_fetch',
      'phone_flow',
      'search_files',
      'read_attachment',
      'read_deliverable',
      'run_code',
      'mmx',
      'cron_create',
      'work_ledger',
      'remember',
      'bunny_task_space_create',
      'ubuntu_exec',
    ];
    final c = _PaceClient(() => t.binding.clock.now(), tools);
    c.state.addAll({
      'mainSessionId': 'main',
      'historyScope': 'acct-a',
      'historyEpoch': 'e1',
      'permission': 'default',
      'messages': [
        {'id': 'm0', 'role': 'assistant', 'text': 'working'},
      ],
      'active': {
        'id': 'turn-pace',
        'sessionId': 'main',
        'historyEpoch': 'e1',
        'canSteer': true,
        'read': true,
        'progress': 0,
        'activity': {'tool': 'browser', 'title': 'pace'},
      },
    });
    await t.pumpWidget(bunnyApp(BunnyHome(client: c, settings: await memorySettings())));
    await t.pump();
    await t.pump();
    await t.pump();
    expect(c.progressCalls, isEmpty);
    final start = t.binding.clock.now();
    final uiMatches = <bool>[];
    var seen = 0;
    for (var step = 0; step < 400 && c.progressCalls.length < 13; step++) {
      await t.pump(const Duration(milliseconds: 25));
      await t.pump();
      if (c.progressCalls.length > seen) {
        final index = c.progressCalls.length - 1;
        final expected = bunnyActivity({'tool': tools[index % tools.length], 'title': 'pace'})!.$1;
        final visible = find.text(expected, skipOffstage: false).evaluate().isNotEmpty;
        uiMatches.add(visible);
        seen = c.progressCalls.length;
      }
    }
    expect(c.progressCalls.length, 13);
    final times = c.progressCalls.map((at) => at.difference(start).inMilliseconds).toList();
    final intervals = <int>[];
    for (var i = 1; i < times.length; i++) {
      intervals.add(times[i] - times[i - 1]);
    }
    expect(intervals, [350, 350, 350, 525, 525, 525, 525, 700, 700, 700, 350, 350]);
    expect(uiMatches.length, 13);
    expect(uiMatches.every((matched) => matched), isTrue);
    final latestLabel = bunnyActivity({'tool': tools[12 % tools.length], 'title': 'pace'})!.$1;
    expect(find.text(latestLabel, skipOffstage: false), findsOneWidget);
    v17Emit('phase2_progress_pace', {
      'clock': 'virtual',
      'pollSamples': times.length,
      'pollTimesMs': times,
      'intervalsMs': intervals,
      'steadyMaxIntervalMs': 700,
      'initialIntervalMs': 350,
      'readChangedAtPoll': 11,
      'postReadToggleIntervalsMs': [intervals[10], intervals[11]],
      'activityToolEveryPoll': tools.take(13).toList(),
      'uiMatchedLatestActivityEachPoll': uiMatches,
      'activityStillUpdatedWhileBackedOff': uiMatches.every((matched) => matched),
      'activityPollingSlowed': intervals[8] == 700 && intervals[9] == 700,
    });
    await t.pumpWidget(const SizedBox());
  });
}
