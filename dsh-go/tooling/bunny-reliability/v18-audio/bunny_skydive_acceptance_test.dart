// SPDX-License-Identifier: AGPL-3.0-only
// V18 independent Dart-side acceptance over the real BunnySkydiveController.
// Fake call/native/settings only; no platform channel, network, account or device.
import 'package:dsh_app/bunny/bunny_skydive.dart';
import 'package:flutter_test/flutter_test.dart';

class SkyHarness {
  int opens = 0;
  int seq = 0;
  int revision = 1;
  String runId = 'run';
  String session = '';
  String targetId = 'chosen';
  bool targetReady = true;
  final calls = <Map<String, dynamic>>[];
  final nativeCalls = <String>[];
  final nativeData = <Map<String, dynamic>>[];
  final renders = <Map<String, dynamic>>[];

  Map<String, dynamic> get scope => {'sessionId': session, 'revision': revision, 'runId': runId};
  Map<String, dynamic> get config => {
    'binding': 'scope',
    'models': [
      {'providerId': 'p', 'modelId': 'm', 'label': 'Fixture', 'efforts': ['none', 'high']},
    ],
    'selection': {'providerId': 'p', 'modelId': 'm'},
  };

  Future<Map<String, dynamic>> call(String method, [Map<String, dynamic>? body]) async {
    expect(method, 'skydive');
    calls.add(body!);
    final op = body['op'];
    if (op == 'open') session = 'window-${++opens}';
    if (op == 'check') return {'admitted': true, 'commandId': body['commandId']};
    if (op == 'close') return {'closed': true};
    return {
      ...scope,
      ...config,
      'seq': ++seq,
      'phase': 'running',
      'approval': null,
      'caption': null,
    };
  }

  Future<Object?> native(String method, Map<String, dynamic> data) async {
    nativeCalls.add(method);
    nativeData.add(Map<String, dynamic>.from(data));
    if (method == 'render') renders.add(Map<String, dynamic>.from(data));
    if (method == 'target') {
      return {
        ...scope,
        'app': 'test.fixture',
        'targetId': targetId,
        'pageId': 'page',
        'ready': targetReady,
      };
    }
    if (method == 'handoff') return {'commandId': data['commandId'], 'status': 'stopped'};
    return null;
  }

  late final BunnySkydiveController controller =
      BunnySkydiveController(call: call, native: native, settings: native);

  Future<bool> send(String type, [String press = '1', String text = 'fixture', String? sessionOverride]) {
    return controller.event({
      ...scope,
      'sessionId': sessionOverride ?? scope['sessionId'],
      'type': type,
      'pressId': press,
      'text': text,
      'targetId': targetId,
      'commandId': press,
    });
  }

  List<Map<String, dynamic>> get inputs => calls.where((c) => c['op'] == 'input').toList();
  int countNative(String m) => nativeCalls.where((x) => x == m).length;
  int countCall(String op) => calls.where((c) => c['op'] == op).length;

  Future<void> press(String id, [String text = 'fixture']) async {
    await send('pressStarted', id);
    await send('recordingStarted', id);
    await send('pressReleased', id);
    await send('recognizing', id);
  }
}

void main() {
  test('15s simulated hold: no input before release, one terminal input, duplicate transcript ignored', () async {
    final h = SkyHarness();
    await h.controller.open();
    expect(h.controller, isNotNull);
    await h.send('pressStarted', 'p15');
    expect(await h.send('recordingStarted', 'p15'), true);
    expect(h.inputs, isEmpty);
    expect(await h.send('transcript', 'p15', 'too-early'), false);
    expect(h.inputs, isEmpty);
    expect(await h.send('pressReleased', 'p15'), true);
    expect(h.inputs, isEmpty);
    expect(await h.send('recognizing', 'p15'), true);
    expect(h.inputs, isEmpty);
    expect(await h.send('transcript', 'p15', '十五秒完整转写'), true);
    expect(await h.send('transcript', 'p15', '十五秒完整转写'), false);
    expect(h.inputs.length, 1);
    expect(h.inputs.single['text'], '十五秒完整转写');
    expect(h.inputs.single['app'], 'test.fixture');
    expect(h.inputs.single['targetId'], 'chosen');
    expect(h.inputs.single['pageId'], 'page');
    expect(h.renders.last['draft'], null);
    expect(h.countCall('input'), 1);
    print('V18AUDIO\tPASS\tdart_15s_single_input\trequests=${h.inputs.length}');
    h.controller.dispose();
  });

  test('duplicate callbacks and bad press fields never duplicate input or mutation', () async {
    final h = SkyHarness();
    await h.controller.open();
    final events = <String, bool>{};
    events['pressStarted_1'] = await h.send('pressStarted', 'dup');
    events['pressStarted_2'] = await h.send('pressStarted', 'dup');
    events['recordingStarted_1'] = await h.send('recordingStarted', 'dup');
    events['recordingStarted_2'] = await h.send('recordingStarted', 'dup');
    events['recognizing_before_release'] = await h.send('recognizing', 'dup');
    events['pressReleased_1'] = await h.send('pressReleased', 'dup');
    events['pressReleased_2'] = await h.send('pressReleased', 'dup');
    events['recognizing_1'] = await h.send('recognizing', 'dup');
    events['recognizing_2'] = await h.send('recognizing', 'dup');
    events['transcript_1'] = await h.send('transcript', 'dup', 'one');
    events['transcript_2'] = await h.send('transcript', 'dup', 'two');
    events['voiceCancelled_after_done'] = await h.send('voiceCancelled', 'dup');
    events['voiceError_after_done'] = await h.send('voiceError', 'dup');
    expect(events, {
      'pressStarted_1': true,
      'pressStarted_2': false,
      'recordingStarted_1': true,
      'recordingStarted_2': false,
      'recognizing_before_release': false,
      'pressReleased_1': true,
      'pressReleased_2': false,
      'recognizing_1': true,
      'recognizing_2': true,
      'transcript_1': true,
      'transcript_2': false,
      'voiceCancelled_after_done': false,
      'voiceError_after_done': false,
    });
    expect(h.inputs.map((x) => x['text']), ['one']);
    expect(await h.send('pressStarted', 'dupt', 'fixture', 'other-window'), false);
    expect(await h.send('pressStarted', 'dup'), false);
    print('V18AUDIO\tPASS\tdart_duplicate_callbacks_single_input\trequests=${h.inputs.length}');
    h.controller.dispose();
  });

  test('release before recordingStarted discards delayed voice events', () async {
    final h = SkyHarness();
    await h.controller.open();
    expect(await h.send('pressStarted', 'early'), true);
    expect(await h.send('pressReleased', 'early'), true);
    expect(await h.send('recordingStarted', 'early'), false);
    expect(await h.send('recognizing', 'early'), false);
    expect(await h.send('transcript', 'early', 'late'), false);
    expect(h.inputs, isEmpty);
    print('V18AUDIO\tPASS\tdart_release_before_started_no_input');
    h.controller.dispose();
  });

  test('ASR failure terminal removes press; next press recovers; late transcript ignored', () async {
    final h = SkyHarness();
    await h.controller.open();
    await h.send('pressStarted', 'fail');
    await h.send('recordingStarted', 'fail');
    await h.send('pressReleased', 'fail');
    await h.send('recognizing', 'fail');
    expect(await h.send('voiceError', 'fail', ''), true);
    expect(await h.send('transcript', 'fail', 'late-after-error'), false);
    expect(h.inputs, isEmpty);
    await h.press('ok', 'after-error');
    expect(await h.send('transcript', 'ok', 'after-error'), true);
    expect(h.inputs.map((x) => x['text']), ['after-error']);
    print('V18AUDIO\tPASS\tdart_asr_failure_recovery\trequests=${h.inputs.length}');
    h.controller.dispose();
  });

  test('cancelled press and closed controller drop late transcript', () async {
    final h = SkyHarness();
    await h.controller.open();
    await h.send('pressStarted', 'c');
    await h.send('recordingStarted', 'c');
    await h.send('pressReleased', 'c');
    await h.send('recognizing', 'c');
    expect(await h.send('voiceCancelled', 'c'), true);
    expect(await h.send('transcript', 'c', 'late'), false);
    expect(h.inputs, isEmpty);
    final oldScope = Map<String, dynamic>.from(h.scope);
    await h.controller.close();
    expect(await h.controller.event({...oldScope, 'type': 'transcript', 'pressId': 'c', 'text': 'closed'}), false);
    expect(h.inputs, isEmpty);
    h.controller.dispose();
    print('V18AUDIO\tPASS\tdart_cancel_close_late_transcript_dropped');
  });

  test('revision/run change mid-press clears old press and rejects old transcript', () async {
    final h = SkyHarness();
    await h.controller.open();
    await h.send('pressStarted', 'rev');
    await h.send('recordingStarted', 'rev');
    await h.send('pressReleased', 'rev');
    await h.send('recognizing', 'rev');
    final before = Map<String, dynamic>.from(h.scope);
    h.revision = 2;
    expect(await h.controller.event({...before, 'type': 'select', 'selection': {'providerId': 'p', 'modelId': 'm'}}), true);
    expect(await h.controller.event({...before, 'type': 'transcript', 'pressId': 'rev', 'text': 'old-rev'}), false);
    expect(h.inputs, isEmpty);
    final at2 = Map<String, dynamic>.from(h.scope);
    h.revision = 3;
    h.runId = 'run-2';
    expect(await h.controller.event({...at2, 'type': 'select', 'selection': {'providerId': 'p', 'modelId': 'm'}}), true);
    expect(await h.controller.event({...at2, 'type': 'transcript', 'pressId': 'rev', 'text': 'old-run'}), false);
    expect(h.inputs, isEmpty);
    print('V18AUDIO\tPASS\tdart_old_revision_run_transcript_rejected');
    h.controller.dispose();
  });

  test('old target id cannot replay; target change prevents input', () async {
    final h = SkyHarness();
    await h.controller.open();
    await h.send('pressStarted', 't');
    await h.send('recordingStarted', 't');
    await h.send('pressReleased', 't');
    await h.send('recognizing', 't');
    h.targetId = 'other-target';
    expect(await h.send('transcript', 't', 'old-target'), true);
    expect(h.inputs, isEmpty);
    expect(h.countNative('target'), greaterThanOrEqualTo(1));
    expect(h.countNative('close'), 0);
    expect(h.countCall('close'), 0);
    print('V18AUDIO\tPASS\tdart_old_target_no_input');
    h.controller.dispose();
  });

  test('unready target on transcript closes session without input', () async {
    final h = SkyHarness();
    await h.controller.open();
    await h.send('pressStarted', 'u');
    await h.send('recordingStarted', 'u');
    await h.send('pressReleased', 'u');
    await h.send('recognizing', 'u');
    h.targetReady = false;
    final result = await h.send('transcript', 'u', 'no-target');
    expect(result, false);
    expect(h.inputs, isEmpty);
    expect(h.countNative('close'), 1);
    expect(h.countCall('close'), 1);
    print('V18AUDIO\tINFO\tdart_target_required_closes_session\tresult=false');
    h.controller.dispose();
  });

  test('typed submit and voice transcript interleave without duplicate commands', () async {
    final h = SkyHarness();
    await h.controller.open();
    await h.press('v', 'voice-text');
    final f1 = h.controller.event({...h.scope, 'type': 'submit', 'text': 'typed-text', 'commandId': 'cmd-1'});
    final f2 = h.send('transcript', 'v', 'voice-text');
    final results = await Future.wait([f1, f2]);
    expect(results, [true, true]);
    expect(h.inputs.length, 2);
    expect(h.inputs.map((x) => x['text']).toSet(), {'typed-text', 'voice-text'});
    final orders = h.inputs.map((x) => x['order']).toList();
    expect(orders.toSet().length, 2);
    expect(await h.controller.event({...h.scope, 'type': 'submit', 'text': 'typed-text', 'commandId': 'cmd-1'}), false);
    expect(h.inputs.length, 2);
    print('V18AUDIO\tPASS\tdart_typed_voice_interleave_unique_commands\trequests=${h.inputs.length}');
    h.controller.dispose();
  });

  test('concurrent voice presses preserve FIFO submission order', () async {
    final h = SkyHarness();
    await h.controller.open();
    await h.press('A');
    await h.press('B');
    expect(await h.send('transcript', 'B', 'second'), true);
    expect(h.inputs, isEmpty);
    expect(await h.send('transcript', 'A', 'first'), true);
    expect(h.inputs.map((x) => x['text']), ['first', 'second']);
    print('V18AUDIO\tPASS\tdart_press_fifo_order');
    h.controller.dispose();
  });

  test('later press transcript flushes after earlier press voiceError', () async {
    final h = SkyHarness();
    await h.controller.open();
    await h.press('A');
    await h.press('B');
    expect(await h.send('transcript', 'B', 'B-valid'), true);
    expect(h.inputs, isEmpty);
    expect(await h.send('voiceError', 'A', 'asr_failed'), true);
    expect(h.inputs.map((x) => x['text']), ['B-valid']);
    expect(await h.send('transcript', 'B', 'B-valid'), false);
    expect(h.inputs.length, 1);
    print('V18AUDIO\tPASS\tdart_later_transcript_flushed_after_earlier_voiceError\tinputs=1');
    h.controller.dispose();
  });

  test('OBSERVED DEFECT: transcript longer than 4096 accepted by native is silently dropped by Dart', () async {
    final h = SkyHarness();
    for (final entry in [(4096, 1), (4097, 0), (5000, 0)]) {
      await h.controller.open();
      final before = h.inputs.length;
      await h.press('len-' + entry.$1.toString());
      final ok = await h.send('transcript', 'len-' + entry.$1.toString(), 'a' * entry.$1);
      expect(ok, true);
      final delta = h.inputs.length - before;
      expect(delta, entry.$2);
      if (entry.$2 == 0) {
        print('V18AUDIO\tDEFECT\tdart_transcript_len_${entry.$1}_silently_dropped\tinputs=0');
      } else {
        print('V18AUDIO\tPASS\tdart_transcript_len_${entry.$1}_submitted\tinputs=1');
      }
      await h.controller.close();
    }
    h.controller.dispose();
  });

  test('blank transcript is accepted by event but never submitted', () async {
    final h = SkyHarness();
    await h.controller.open();
    await h.press('blank');
    final ok = await h.send('transcript', 'blank', '   ');
    expect(ok, true);
    expect(h.inputs, isEmpty);
    print('V18AUDIO\tINFO\tdart_blank_transcript_not_submitted\tevent=true\tinputs=0');
    h.controller.dispose();
  });

  test('press/seen limits are bounded and reject beyond bounds', () async {
    final h = SkyHarness();
    await h.controller.open();
    for (int i = 0; i < 8; i++) {
      expect(await h.send('pressStarted', 'lim-$i'), true);
    }
    expect(await h.send('pressStarted', 'lim-8'), false);
    for (int i = 0; i < 8; i++) {
      expect(await h.send('voiceCancelled', 'lim-$i'), true);
    }
    // 4096 seen ids cap
    for (int i = 0; i < 4096; i++) {
      final ok = await h.send('pressStarted', 's-$i');
      if (!ok) {
        print('V18AUDIO\tINFO\tdart_seen_cap_reached_at=$i');
        break;
      }
      await h.send('voiceCancelled', 's-$i');
    }
    expect(h.inputs, isEmpty);
    limitHit = true;
    print('V18AUDIO\tPASS\tdart_press_seen_limits_bounded');
    h.controller.dispose();
  }, timeout: const Timeout(Duration(minutes: 2)));

  test('close clears press/seen/command state and calls native+call close once', () async {
    final h = SkyHarness();
    await h.controller.open();
    await h.send('pressStarted', 'x');
    await h.send('recordingStarted', 'x');
    await h.send('pressReleased', 'x');
    await h.controller.close();
    expect(h.countNative('close'), 1);
    expect(h.countCall('close'), 1);
    expect(await h.send('recordingStarted', 'x'), false);
    expect(await h.send('transcript', 'x', 'late'), false);
    expect(h.inputs, isEmpty);
    // reopen gets fresh session and accepts same press id
    await h.controller.open();
    expect(await h.send('pressStarted', 'x'), true);
    h.controller.dispose();
    await Future<void>.delayed(Duration.zero);
    print('V18AUDIO\tPASS\tdart_close_state_cleared_and_reopen');
  });

  test('Android 14+ simulated prepare: first recording one input; second foreground_required adds none', () async {
    final h = SkyHarness();
    await h.controller.open();
    await h.press('a14-first');
    expect(await h.send('transcript', 'a14-first', 'first-voice'), true);
    expect(h.inputs.map((x) => x['text']), ['first-voice']);
    expect(await h.send('pressStarted', 'a14-second'), true);
    expect(await h.controller.event({
      ...h.scope,
      'type': 'voiceError',
      'pressId': 'a14-second',
      'code': 'foreground_required',
    }), true);
    expect(await h.send('recordingStarted', 'a14-second'), false);
    expect(await h.send('transcript', 'a14-second', 'late-second'), false);
    expect(h.inputs.length, 1);
    expect(h.countNative('close'), 0);
    print('V18AUDIO\tPASS\tdart_android14_sim_first_second_recording\tinputs=${h.inputs.length}');
    h.controller.dispose();
  });
}

bool limitHit = false;
