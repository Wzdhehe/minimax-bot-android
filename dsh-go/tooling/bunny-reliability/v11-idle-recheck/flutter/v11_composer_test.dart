// SPDX-License-Identifier: AGPL-3.0-only
// V11 composer/picker resource & interaction benchmark. Synthetic data only.
// Run from dsh-go/app with:
//   flutter test --no-pub -r expanded --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true
//     ../tooling/bunny-reliability/v11-idle-recheck/flutter/v11_composer_test.dart
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/plugin_compat/composer_picker.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/performance/performance_state.dart';
import 'package:dsh_app/pets/pet_sheets.dart';
import 'package:dsh_app/state/locale_state.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../../app/test/bots/bunny_test_support.dart';
import '../../../../app/test/support/quiet_performance.dart';
import '../../../../app/test/support/test_fonts.dart';

class _Frames extends AutomatedTestWidgetsFlutterBinding {
  int requests = 0;
  @override
  void scheduleFrame() {
    final pending = hasScheduledFrame;
    super.scheduleFrame();
    if (!pending && hasScheduledFrame) requests++;
  }
}

class _TrackedTimer implements Timer {
  _TrackedTimer(this._inner, this._owner);
  final Timer _inner;
  final _TimerTracker _owner;
  bool _done = false;
  void finish() {
    if (!_done) {
      _done = true;
      _owner.active--;
    }
  }

  @override
  void cancel() {
    if (!_done) {
      _done = true;
      _owner.active--;
      _owner.cancelled++;
    }
    _inner.cancel();
  }

  @override
  bool get isActive => !_done && _inner.isActive;
  @override
  int get tick => _inner.tick;
}

class _TimerTracker {
  int created = 0, cancelled = 0, fired = 0, active = 0;
  final List<String> labels = [];
  ZoneSpecification spec() => ZoneSpecification(
        createTimer: (self, parent, zone, duration, f) {
          created++;
          labels.add('T' + created.toString() + '@' + duration.inMilliseconds.toString() + 'ms');
          late _TrackedTimer w;
          final inner = parent.createTimer(zone, duration, () {
            if (!w._done) {
              w._done = true;
              active--;
              fired++;
            }
            f();
          });
          w = _TrackedTimer(inner, this);
          active++;
          return w;
        },
        createPeriodicTimer: (self, parent, zone, period, f) {
          created++;
          labels.add('P' + created.toString() + '@' + period.inMilliseconds.toString() + 'ms');
          late _TrackedTimer w;
          final inner = parent.createPeriodicTimer(zone, period, (Timer _) {
            if (!w._done) {
              fired++;
              f(w);
            }
          });
          w = _TrackedTimer(inner, this);
          active++;
          return w;
        },
      );
  Map<String, dynamic> toJson() => {
        'created': created,
        'cancelled': cancelled,
        'fired': fired,
        'active': active,
        'labelsSample': labels.take(12).toList(),
      };
}

class ChannelCounts {
  final Map<String, int> calls = {};
  String epoch = 'epoch-v11';
  void note(String k) => calls[k] = (calls[k] ?? 0) + 1;
  int get(String k) => calls[k] ?? 0;
  Map<String, int> snapshot() => Map<String, int>.from(calls);
  static Map<String, int> diff(Map<String, int> a, Map<String, int> b) {
    final out = <String, int>{};
    for (final k in {...a.keys, ...b.keys}) {
      final d = (b[k] ?? 0) - (a[k] ?? 0);
      if (d != 0) out[k] = d;
    }
    return out;
  }
}

void installProbeChannels(WidgetTester t, ChannelCounts counts) {
  final messenger = t.binding.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(const MethodChannel('minimax/bot-settings'), (call) async {
    final args = (call.arguments as Map?)?.cast<String, dynamic>() ?? const <String, dynamic>{};
    if (call.method == 'bunnyAccount') {
      final op = args['op'] as String? ?? '';
      counts.note('account.' + op);
      if (op == 'status') return {'epoch': counts.epoch, 'active': 'test', 'authenticated': true};
      return <String, dynamic>{};
    }
    counts.note('settings.' + call.method);
    return null;
  });
  messenger.setMockMethodCallHandler(const MethodChannel('bunny/ubuntu'), (call) async {
    counts.note('ubuntu.' + call.method);
    if (call.method == 'status') return {'available': false};
    return <String, dynamic>{};
  });
  addTearDown(() {
    messenger.setMockMethodCallHandler(const MethodChannel('minimax/bot-settings'), null);
    messenger.setMockMethodCallHandler(const MethodChannel('bunny/ubuntu'), null);
  });
}

List<Map<String, dynamic>> composerRows({int skills = 1000, int plugins = 20}) => [
      for (int i = 0; i < skills; i++)
        {
          'kind': 'skill',
          'id': 'plugin:sample0',
          'name': 'sample0:item' + i.toString(),
          'revision': 'rev-s' + i.toString(),
          'label': i == 0 ? '大纲' : '技能 ' + i.toString(),
          'description': i == 0 ? '整理章节' : '合成技能 ' + i.toString(),
          'source': 'sample0',
        },
      for (int i = 0; i < plugins; i++)
        {
          'kind': 'plugin',
          'id': 'plugin:sample' + i.toString(),
          'revision': 'rev-p' + i.toString(),
          'label': i == 0 ? '无技能插件' : '插件 ' + i.toString(),
          'description': '合成插件 ' + i.toString(),
          'source': 'sample' + i.toString(),
        },
    ];

Map<String, dynamic> summarize(List<num> values) {
  if (values.isEmpty) return {'n': 0};
  final s = [...values]..sort((a, b) => a.compareTo(b));
  num q(double p) => s[((s.length - 1) * p).round()];
  return {
    'n': s.length,
    'min': double.parse(s.first.toStringAsFixed(3)),
    'median': double.parse(q(0.5).toStringAsFixed(3)),
    'p95': double.parse(q(0.95).toStringAsFixed(3)),
    'max': double.parse(s.last.toStringAsFixed(3)),
    'total': double.parse(s.fold<num>(0, (a, b) => a + b).toStringAsFixed(3)),
  };
}

class PickerProbe extends StatefulWidget {
  const PickerProbe({super.key, required this.read, this.session = 'task-1'});
  final Future<Map<String, dynamic>> Function() read;
  final String session;
  @override
  State<PickerProbe> createState() => _PickerProbeState();
}

class _PickerProbeState extends State<PickerProbe> {
  final controller = TextEditingController();
  final key = GlobalKey<ComposerPickerState>();
  @override
  void dispose() {
    controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        appBar: AppBar(title: const Text('probe')),
        body: SafeArea(
          child: Align(
            alignment: Alignment.bottomCenter,
            child: ComposerPicker(
              key: key,
              draft: controller,
              session: widget.session,
              read: widget.read,
              child: Row(
                children: [
                  Expanded(child: TextField(key: const Key('probe.field'), controller: controller)),
                  IconButton(
                    key: const Key('probe.open'),
                    icon: const Icon(Icons.add),
                    onPressed: () => key.currentState?.open('skill'),
                  ),
                ],
              ),
            ),
          ),
        ),
      );
}

void main() {
  final binding = _Frames();
  final outPath = Platform.environment['V11_COMPOSER_OUT'] ?? '';
  final results = <String, dynamic>{
    'variant': 'v11-composer-recheck',
    'env': {
      'pid': pid,
      'platform': Platform.operatingSystem,
      'osVersion': Platform.operatingSystemVersion,
    },
  };

  setUpAll(() async {
    await loadTestFonts();
    PetSheets.enabled = false;
    PerformanceChannel.create = QuietPerformanceChannel.new;
    AppLanguageController.initial = AppLanguage.zh;
    AppLocale.use(AppLocale.zhCN);
  });

  tearDownAll(() {
    if (outPath.isNotEmpty) {
      results['finishedAt'] = DateTime.now().toUtc().toIso8601String();
      File(outPath).writeAsStringSync(const JsonEncoder.withIndent('  ').convert(results));
    }
  });

  testWidgets('composer picker 500 directory reads', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final counts = ChannelCounts();
    installProbeChannels(t, counts);
    final rows = composerRows();
    int reads = 0;
    final tracker = _TimerTracker();
    await t.pumpWidget(MaterialApp(
      theme: ThemeData(brightness: Brightness.light),
      home: PickerProbe(read: () async {
        reads++;
        return {'items': rows};
      }),
    ));
    await t.pumpAndSettle();
    final f0 = binding.requests;
    final samples = <double>[];
    await runZoned(() async {
      for (int i = 0; i < 500; i++) {
        final sw = Stopwatch()..start();
        await t.tap(find.byKey(const Key('probe.open')));
        await t.pumpAndSettle();
        await t.tap(find.byTooltip('关闭选择').last);
        await t.pumpAndSettle();
        sw.stop();
        samples.add(sw.elapsedMicroseconds / 1000.0);
      }
    }, zoneSpecification: tracker.spec());
    final summary = summarize(samples);
    results['composer_500_reads'] = {
      'reads': reads,
      'summary': summary,
      'samples': [for (final v in samples) double.parse(v.toStringAsFixed(3))],
      'hostCalls': counts.snapshot(),
      'guestOps': counts.calls.entries.where((e) => e.key.startsWith('ubuntu.')).fold<int>(0, (a, e) => a + e.value),
      'timers': tracker.toJson(),
      'frames': binding.requests - f0,
      'listItemsVisibleAtEnd': find.byType(ListTile).evaluate().length,
    };
    expect(reads, 500);
    expect(counts.get('account.status'), 1000);
    expect(counts.calls.keys.where((k) => k.startsWith('ubuntu.')).fold<int>(0, (a, k) => a + counts.calls[k]!), 0);
    expect(tracker.active, 0);
    expect(find.text('关闭选择'), findsNothing);
    await t.pumpWidget(const SizedBox());
    await t.pump();
  }, timeout: const Timeout(Duration(minutes: 8)));

  testWidgets('composer picker 30 enter exit and background restore', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final counts = ChannelCounts();
    installProbeChannels(t, counts);
    final rows = composerRows(skills: 20, plugins: 5);
    int reads = 0;
    final tracker = _TimerTracker();
    final nav = GlobalKey<NavigatorState>();
    await t.pumpWidget(MaterialApp(
      theme: ThemeData(brightness: Brightness.light),
      home: Navigator(
        key: nav,
        onGenerateRoute: (_) => MaterialPageRoute<void>(
          builder: (_) => Scaffold(
            body: Center(
              child: ElevatedButton(
                key: const Key('probe.enter'),
                onPressed: () => nav.currentState!.push(MaterialPageRoute<void>(
                  builder: (_) => PickerProbe(
                    read: () async {
                      reads++;
                      return {'items': rows};
                    },
                  ),
                )),
                child: const Text('进入'),
              ),
            ),
          ),
        ),
      ),
    ));
    await t.pumpAndSettle();
    final rssStart = ProcessInfo.currentRss;
    final rssCheckpoints = <int>[];
    final samples = <double>[];
    await runZoned(() async {
      for (int i = 0; i < 30; i++) {
        final sw = Stopwatch()..start();
        await t.tap(find.byKey(const Key('probe.enter')));
        await t.pumpAndSettle();
        await t.tap(find.byKey(const Key('probe.open')));
        await t.pumpAndSettle();
        await t.tap(find.byTooltip('关闭选择').last);
        await t.pumpAndSettle();
        nav.currentState!.pop();
        await t.pumpAndSettle();
        sw.stop();
        samples.add(sw.elapsedMicroseconds / 1000.0);
        if ((i + 1) % 10 == 0) rssCheckpoints.add(ProcessInfo.currentRss);
      }
    }, zoneSpecification: tracker.spec());
    final afterCycles = {
      'reads': reads,
      'summary': summarize(samples),
      'hostCalls': counts.snapshot(),
      'rssStart': rssStart,
      'rssCheckpoints': rssCheckpoints,
      'rssAfter': ProcessInfo.currentRss,
      'rssDelta': ProcessInfo.currentRss - rssStart,
      'timers': tracker.toJson(),
      'frames': binding.requests,
    };

    // Background / resume with an active selection chip: must keep selection, no host calls, no frames, no timers.
    await t.tap(find.byKey(const Key('probe.enter')));
    await t.pumpAndSettle();
    final c0 = counts.snapshot();
    final readsBefore = reads;
    await t.tap(find.byKey(const Key('probe.open')));
    await t.pumpAndSettle();
    await t.tap(find.text('大纲'));
    await t.pumpAndSettle();
    expect(find.byType(InputChip), findsOneWidget);
    final cSel = counts.snapshot();
    final readsSel = reads;
    final f0 = binding.requests;
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump();
    for (int i = 0; i < 100; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    final bgFrames = binding.requests - f0;
    final cBg = counts.snapshot();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pumpAndSettle();
    final chipStillThere = find.byType(InputChip).evaluate().isNotEmpty;
    final cRes = counts.snapshot();
    final bgReads = reads - readsSel;
    results['composer_30_cycles_and_background'] = {
      'cycles': {...afterCycles, 'readsBeforeBackground': readsBefore, 'selectionHostDelta': ChannelCounts.diff(c0, cSel), 'selectionReadsDelta': readsSel - readsBefore},
      'background': {
        'frames': bgFrames,
        'hostDelta': ChannelCounts.diff(cSel, cBg),
        'timers': tracker.toJson(),
        'chipStillThere': chipStillThere,
        'resumeHostDelta': ChannelCounts.diff(cBg, cRes),
        'readsDuringBackground': bgReads,
        'framesTotal': binding.requests,
      },
    };
    expect(chipStillThere, isTrue);
    expect(bgReads, 0);
    expect(ChannelCounts.diff(cSel, cBg), isEmpty);
    expect(tracker.active, 0);
    await t.tap(find.byIcon(Icons.cancel).last);
    await t.pump();
    expect(find.byType(InputChip), findsNothing);
    nav.currentState!.pop();
    await t.pumpAndSettle();
    expect(find.byKey(const Key('probe.enter')), findsOneWidget);
    await t.pumpWidget(const SizedBox());
    await t.pump();
  }, timeout: const Timeout(Duration(minutes: 5)));

  testWidgets('BunnyHome V11 composer interactions and pre-send validation', (t) async {
    await loadTestFonts();
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final counts = ChannelCounts();
    installProbeChannels(t, counts);
    final client = FakeBunnyClient();
    final reads = <Map<String, dynamic>>[];
    final baseRows = composerRows(skills: 12, plugins: 4);
    var items = [...baseRows];
    client.handler = (action, body) async {
      if (action == 'composerCatalog') {
        reads.add(body ?? <String, dynamic>{});
        return {'__handled__': true, 'items': items};
      }
      return <String, dynamic>{};
    };
    final settings = await memorySettings();
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await t.pumpAndSettle();
    expect(reads, isEmpty);
    Future<void> tapKey(String key) async {
      await t.tap(find.byKey(Key(key)));
      await t.pumpAndSettle();
    }

    // 1) plus menu shows skill and plugin entries.
    await tapKey('bunny.attach');
    expect(find.byKey(const Key('bunny.attach.skill')), findsOneWidget);
    expect(find.byKey(const Key('bunny.attach.plugin')), findsOneWidget);
    await tapKey('bunny.attach.skill');
    expect(reads.length, 1);
    expect(counts.get('account.status'), 2);
    expect(find.text('大纲'), findsOneWidget);
    expect(find.byKey(const Key('composer.search')), findsOneWidget);

    // 2) consecutive search filters locally without extra host reads.
    await t.enterText(find.byKey(const Key('composer.search')), '整');
    await t.pump();
    expect(find.text('大纲'), findsOneWidget);
    await t.enterText(find.byKey(const Key('composer.search')), '整理章节');
    await t.pump();
    expect(find.text('大纲'), findsOneWidget);
    expect(reads.length, 1);
    expect(counts.get('account.status'), 2);

    // 3) cancel sheet: no selection, no extra host requests.
    await t.tap(find.byTooltip('关闭选择'));
    await t.pumpAndSettle();
    expect(find.text('大纲'), findsNothing);
    expect(find.byType(InputChip), findsNothing);
    expect(reads.length, 1);

    // 4) plugin list and select, then remove chip.
    await tapKey('bunny.attach');
    await tapKey('bunny.attach.plugin');
    expect(reads.length, 2);
    expect(counts.get('account.status'), 4);
    expect(find.text('无技能插件'), findsOneWidget);
    expect(find.text('大纲'), findsNothing);
    await t.tap(find.text('无技能插件'));
    await t.pumpAndSettle();
    expect(find.byType(InputChip), findsOneWidget);
    expect(reads.length, 2);
    await t.tap(find.byIcon(Icons.cancel).last);
    await t.pump();
    expect(find.byType(InputChip), findsNothing);

    // 5) slash input opens overlay; consecutive query edits stay local; back cancels; reselect.
    final field = find.byKey(const Key('bunny.draft'));
    await t.showKeyboard(field);
    t.testTextInput.updateEditingValue(const TextEditingValue(text: '/', selection: TextSelection.collapsed(offset: 1)));
    await t.pumpAndSettle();
    expect(reads.length, 3);
    expect(counts.get('account.status'), 6);
    expect(find.text('大纲'), findsOneWidget);
    t.testTextInput.updateEditingValue(const TextEditingValue(text: '/大', selection: TextSelection.collapsed(offset: 2)));
    await t.pump();
    expect(find.text('大纲'), findsOneWidget);
    expect(reads.length, 3);
    t.testTextInput.updateEditingValue(const TextEditingValue(text: '/大纲', selection: TextSelection.collapsed(offset: 3)));
    await t.pump();
    expect(reads.length, 3);
    expect(counts.get('account.status'), 6);
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    expect(find.text('大纲'), findsNothing);
    t.testTextInput.updateEditingValue(const TextEditingValue(text: '', selection: TextSelection.collapsed(offset: 0)));
    await t.pump();
    t.testTextInput.updateEditingValue(const TextEditingValue(text: '/大', selection: TextSelection.collapsed(offset: 2)));
    await t.pumpAndSettle();
    expect(reads.length, 4);
    await t.tap(find.text('大纲'));
    await t.pumpAndSettle();
    expect(find.byType(InputChip), findsOneWidget);
    final draft = t.widget<TextField>(field).controller!;
    expect(draft.text, '');
    expect(reads.length, 4);

    // 6) pre-send validation rejects stale catalogue without sending, then succeeds after restore.
    await t.enterText(field, '请整理');
    await t.pump();
    items = [for (final row in baseRows) if (row['label'] != '大纲') row];
    final sendBefore = client.sentBodies.length;
    await t.tap(find.byKey(const Key('bunny.send')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
    expect(client.sentBodies.length, sendBefore);
    expect(find.text(reselectMessage), findsOneWidget);
    expect(reads.length, 5);
    expect(find.byType(InputChip), findsOneWidget);
    items = [...baseRows];
    await t.tap(find.byKey(const Key('bunny.send')));
    await t.pump();
    await t.pump(const Duration(milliseconds: 300));
    expect(client.sentBodies.length, sendBefore + 1);
    expect(reads.length, 6);
    final sent = client.sentBodies.last;
    expect(sent['text'], '请整理');
    expect(sent['selections'], [
      {'kind': 'skill', 'id': 'plugin:sample0', 'name': 'sample0:item0', 'revision': 'rev-s0'},
    ]);
    expect(find.byType(InputChip), findsNothing);

    final clientCalls = <String, int>{};
    for (final c in client.calls) {
      clientCalls[c.$1] = (clientCalls[c.$1] ?? 0) + 1;
    }
    results['bunnyhome_composer_flow'] = {
      'reads': reads.length,
      'readBodies': reads,
      'hostCalls': counts.snapshot(),
      'clientCalls': clientCalls,
      'guestOps': counts.calls.entries.where((e) => e.key.startsWith('ubuntu.')).fold<int>(0, (a, e) => a + e.value),
      'sentSelections': sent['selections'],
      'sentBodiesCount': client.sentBodies.length,
      'validationFailureMessageFound': true,
      'frames': binding.requests,
    };
    await t.pumpWidget(const SizedBox());
    await t.pump();
  }, timeout: const Timeout(Duration(minutes: 5)));

  testWidgets('BunnyHome background and resume keeps composer selection', (t) async {
    await loadTestFonts();
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final counts = ChannelCounts();
    installProbeChannels(t, counts);
    final client = FakeBunnyClient();
    final rows = composerRows(skills: 12, plugins: 4);
    int reads = 0;
    client.handler = (action, body) async {
      if (action == 'composerCatalog') {
        reads++;
        return {'__handled__': true, 'items': rows};
      }
      return <String, dynamic>{};
    };
    final settings = await memorySettings();
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.attach')));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.attach.skill')));
    await t.pumpAndSettle();
    await t.tap(find.text('大纲'));
    await t.pumpAndSettle();
    expect(find.byType(InputChip), findsOneWidget);
    final readsBefore = reads;
    final c0 = counts.snapshot();
    final f0 = binding.requests;
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump();
    for (int i = 0; i < 100; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    final bgFrames = binding.requests - f0;
    final c1 = counts.snapshot();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pumpAndSettle();
    final chip = find.byType(InputChip).evaluate().isNotEmpty;
    final readsAfter = reads;
    final c2 = counts.snapshot();
    results['bunnyhome_background_restore'] = {
      'chipPreserved': chip,
      'readsBefore': readsBefore,
      'readsAfter': readsAfter,
      'hostDeltaBackground': ChannelCounts.diff(c0, c1),
      'hostDeltaResume': ChannelCounts.diff(c1, c2),
      'framesDuringBackground': bgFrames,
      'hostCallsTotal': counts.snapshot(),
      'guestOps': counts.calls.entries.where((e) => e.key.startsWith('ubuntu.')).fold<int>(0, (a, e) => a + e.value),
    };
    expect(chip, isTrue);
    expect(readsAfter, readsBefore);
    expect(ChannelCounts.diff(c0, c1), isEmpty);
    await t.pumpWidget(const SizedBox());
    await t.pump();
  }, timeout: const Timeout(Duration(minutes: 5)));
}
