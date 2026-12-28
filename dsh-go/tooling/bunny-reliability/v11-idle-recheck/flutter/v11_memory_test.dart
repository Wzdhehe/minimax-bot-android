// SPDX-License-Identifier: AGPL-3.0-only
// V11 100-cycle enter/exit memory investigation with Dart VM Service:
// explicit GC allocation profiles, heap snapshots (HeapSnapshotGraph) and
// object liveness/retaining paths. Synthetic data only.
// Requires: flutter test --enable-vmservice ... v11_memory_test.dart
import 'dart:async';
import 'dart:convert';
import 'dart:developer' as dev;
import 'dart:io';

import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_pages.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/performance/performance_state.dart';
import 'package:dsh_app/pets/pet_sheets.dart';
import 'package:dsh_app/state/locale_state.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vm_service/vm_service.dart';
import 'package:vm_service/vm_service_io.dart';

import '../../../../app/test/support/quiet_performance.dart';
import '../../../../app/test/support/test_fonts.dart';
import 'plugin_idle_test.dart' as base;

class VmProbe {
  VmProbe(this.service, this.isolate);
  final VmService service;
  final IsolateRef isolate;
  String get isolateId => isolate.id!;

  static Future<VmProbe> connect() async {
    final info = await dev.Service.controlWebServer(enable: true, silenceOutput: true);
    final uri = info.serverUri;
    if (uri == null) throw StateError('VM service serverUri unavailable');
    final ws = uri.replace(scheme: 'ws', path: '${uri.path}ws').toString();
    final service = await vmServiceConnectUri(ws, pingInterval: null);
    final vm = await service.getVM();
    final isolate = vm.isolates!.firstWhere((i) => i.name == 'main', orElse: () => vm.isolates!.first);
    return VmProbe(service, isolate);
  }

  static final RegExp _selectedPatterns = RegExp(
    r'Controller|FocusNode|FocusScopeNode|Listener|Image|Route|Composer|Market|Plugin|Element|Closure|Timer|Completer|Stream|TextEditing|Overlay|Navigator|Selection|Snapshot|Future|State$|BuildOwner|PipelineOwner|RenderObject',
  );

  Map<String, Map<String, int>> _selectedFrom(AllocationProfile p, {int limit = 140}) {
    final selected = <String, Map<String, int>>{};
    for (final m in p.members ?? const <ClassHeapStats>[]) {
      final name = m.classRef?.name ?? '';
      final n = m.instancesCurrent ?? 0;
      final bytes = m.bytesCurrent ?? 0;
      if (name.isEmpty || n <= 0 || !_selectedPatterns.hasMatch(name)) continue;
      final prev = selected[name];
      selected[name] = {
        'count': (prev?['count'] ?? 0) + n,
        'bytes': (prev?['bytes'] ?? 0) + bytes,
      };
    }
    final sorted = selected.entries.toList()
      ..sort((a, b) => (b.value['count'] ?? 0).compareTo(a.value['count'] ?? 0));
    return {for (final e in sorted.take(limit)) e.key: e.value};
  }

  /// Runs [gcRounds] explicit GCs and returns the settled allocation profile.
  /// When [captureOneGc] is set, the profile after only the first GC is kept
  /// under 'oneGc' so GC-lag artifacts can be separated from real retention.
  Future<Map<String, dynamic>> profile({int gcRounds = 3, bool retain = false, bool captureOneGc = false}) async {
    await service.getAllocationProfile(isolateId, gc: true);
    Map<String, dynamic>? oneGc;
    if (captureOneGc) {
      final p1 = await service.getAllocationProfile(isolateId, gc: false);
      oneGc = {
        'heapUsage': p1.memoryUsage?.heapUsage,
        'selected': _selectedFrom(p1, limit: 80),
      };
    }
    for (int i = 1; i < gcRounds; i++) {
      await service.getAllocationProfile(isolateId, gc: true);
    }
    final p = await service.getAllocationProfile(isolateId, gc: false);
    final all = <Map<String, dynamic>>[];
    for (final m in p.members ?? const <ClassHeapStats>[]) {
      final name = m.classRef?.name ?? '';
      final n = m.instancesCurrent ?? 0;
      final bytes = m.bytesCurrent ?? 0;
      if (name.isEmpty) continue;
      all.add({'name': name, 'id': m.classRef?.id, 'count': n, 'bytes': bytes});
    }
    all.sort((a, b) => (b['count'] as int).compareTo(a['count'] as int));
    final byCount = all.take(30).toList();
    final byBytes = [...all]..sort((a, b) => (b['bytes'] as int).compareTo(a['bytes'] as int));
    final selected = _selectedFrom(p);
    final out = <String, dynamic>{
      'gcRounds': gcRounds,
      'heapUsage': p.memoryUsage?.heapUsage,
      'heapCapacity': p.memoryUsage?.heapCapacity,
      'externalUsage': p.memoryUsage?.externalUsage,
      'topByCount': byCount.take(30).map((e) => {'name': e['name'], 'count': e['count'], 'bytes': e['bytes']}).toList(),
      'topByBytes': byBytes.take(25).map((e) => {'name': e['name'], 'count': e['count'], 'bytes': e['bytes']}).toList(),
      'selected': selected,
      'selectedClassCount': selected.length,
    };
    if (oneGc != null) out['oneGc'] = oneGc;
    if (retain) {
      out['retainingPaths'] = await _retainingPaths(p.members ?? const <ClassHeapStats>[]);
    }
    return out;
  }

  Future<List<Map<String, dynamic>>> _retainingPaths(List<ClassHeapStats> members) async {
    const wanted = {
      'ComposerPickerState', 'TextEditingController', 'ScrollController', 'FocusNode',
      'MemoryImage', 'NetworkImage', 'AssetImage', 'ImageStreamCompleter', 'ImageStream',
      '_Market', 'BunnyMarketPage', 'MaterialPageRoute', '_RouteEntry', 'ModalRoute',
      'Timer', '_Timer', 'StatefulElement', 'StatelessElement', 'OverlayEntry',
      '_OverlayEntryWidget', 'NavigatorState', 'ChangeNotifier', 'PluginInfo',
    };
    final result = <Map<String, dynamic>>[];
    for (final m in members) {
      final name = m.classRef?.name ?? '';
      final count = m.instancesCurrent ?? 0;
      final cid = m.classRef?.id;
      if (!wanted.contains(name) || count <= 0 || cid == null) continue;
      final entry = <String, dynamic>{'className': name, 'count': count};
      try {
        final inst = await service.getInstances(isolateId, cid, 2);
        entry['totalCount'] = inst.totalCount;
        final first = (inst.instances != null && inst.instances!.isNotEmpty) ? inst.instances!.first : null;
        if (first?.id != null) {
          final path = await service.getRetainingPath(isolateId, first!.id!, 18);
          entry['pathLength'] = path.elements?.length;
          entry['gcRootType'] = path.gcRootType;
          entry['elements'] = [
            for (final e in (path.elements ?? const <RetainingObject>[]).take(10))
              {
                'type': e.value?.type,
                'class': e.value is InstanceRef ? (e.value as InstanceRef).classRef?.name : null,
                'field': e.parentField?.toString(),
                'parentIndex': e.parentListIndex,
              },
          ];
        }
      } catch (err) {
        entry['error'] = err.toString();
      }
      result.add(entry);
    }
    return result;
  }
}

Future<Map<String, dynamic>> _heapStats(VmService service, IsolateRef isolate) async {
  final sw = Stopwatch()..start();
  final rssAtStart = ProcessInfo.currentRss;
  final graph = await HeapSnapshotGraph.getSnapshot(
    service,
    isolate,
    calculateReferrers: false,
    decodeObjectData: false,
    decodeExternalProperties: false,
    decodeIdentityHashCodes: false,
  );
  final snapshotMs = sw.elapsedMicroseconds / 1000.0;
  final rssAtBuild = ProcessInfo.currentRss;
  final objects = graph.objects;
  final classes = graph.classes;
  final countByClass = List<int>.filled(classes.length, 0);
  final sizeByClass = List<int>.filled(classes.length, 0);
  for (int i = 1; i < objects.length; i++) {
    final o = objects[i];
    final cid = o.classId;
    if (cid > 0 && cid < countByClass.length) {
      countByClass[cid]++;
      sizeByClass[cid] += o.shallowSize;
    }
  }
  final byName = <String, List<int>>{};
  for (int cid = 1; cid < classes.length; cid++) {
    final count = countByClass[cid];
    if (count == 0) continue;
    final name = classes[cid].name;
    if (name.isEmpty) continue;
    final prev = byName[name];
    if (prev == null) {
      byName[name] = [count, sizeByClass[cid]];
    } else {
      prev[0] += count;
      prev[1] += sizeByClass[cid];
    }
  }
  final patterns = RegExp(
    r'Controller|FocusNode|Listener|Image|Route|Composer|Market|Plugin|Element|Closure|Timer|Completer|Stream|TextEditing|Overlay|Navigator|Selection|Function|State$|Future|Snapshot',
  );
  final sorted = byName.entries.toList()..sort((a, b) => b.value[0].compareTo(a.value[0]));
  final selected = <String, Map<String, int>>{
    for (final e in sorted.where((e) => patterns.hasMatch(e.key)).take(120))
      e.key: {'count': e.value[0], 'bytes': e.value[1]},
  };
  return {
    'objects': objects.length - 1,
    'classes': classes.length - 1,
    'shallowSize': graph.shallowSize,
    'externalSize': graph.externalSize,
    'snapshotMs': double.parse(snapshotMs.toStringAsFixed(3)),
    'rssAtStart': rssAtStart,
    'rssAtBuild': rssAtBuild,
    'topByCount': [
      for (final e in sorted.take(35)) {'name': e.key, 'count': e.value[0], 'bytes': e.value[1]},
    ],
    'selected': selected,
  };
}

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

void main() {
  final binding = AutomatedTestWidgetsFlutterBinding.ensureInitialized();
  final n = int.parse(Platform.environment['V11_N'] ?? '100');
  final outPath = Platform.environment['V11_MEMORY_OUT'] ?? '';
  final results = <String, dynamic>{
    'variant': 'v11-memory-100-cycles',
    'fixture': n,
    'env': {
      'pid': pid,
      'platform': Platform.operatingSystem,
      'osVersion': Platform.operatingSystemVersion,
      'requestedHeapSnapshotsAt': [0, 100],
      'segmentsEvery': 20,
      'gcMethod': 'before every checkpoint: pump + 2 explicit GCs inside runAsync, then pump in fake-async zone (releases queued route teardown callbacks); measurement runAsync then performs 3 getAllocationProfile(gc:true) calls with one read after the first GC (oneGc) and one settled read after all 3; retaining paths only on settled profile',
      'segment0RssSource': 'rssAfterSnapGc (after warm-up heap snapshot + GC)'
      ,'segmentNote': '20/40/60/80/100 checkpoints are recorded after explicit GC with no heap snapshot allocated in the test isolate; the end heap snapshot runs after osAfter so it cannot pollute cycle RSS segments',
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

  testWidgets('100 enter exit cycles with VM Service GC and heap snapshots', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    base.resume(t);
    final host = base.FakeHost(n);
    base.installChannels(t, host);
    final nav = GlobalKey<NavigatorState>();
    await t.pumpWidget(base.appShell(Navigator(
      key: nav,
      onGenerateRoute: (_) => MaterialPageRoute<void>(
        builder: (_) => Scaffold(
          body: Center(
            child: ElevatedButton(
              key: const Key('mem.chat.open'),
              onPressed: () => nav.currentState!.push(MaterialPageRoute<void>(
                builder: (_) => mobileMarket(MobileAdmin(host.call)),
              )),
              child: const Text('打开插件'),
            ),
          ),
        ),
      ),
    )));
    await t.pumpAndSettle();

    Future<void> cycle() async {
      await t.tap(find.byKey(const Key('mem.chat.open')));
      await t.pumpAndSettle();
      await base.tapLiveLoad(t);
      nav.currentState!.pop();
      await t.pumpAndSettle();
    }

    // Warm-up: renderer/font caches and route machinery are already hot before checkpoints.
    await cycle();
    await cycle();
    final osBefore = await t.runAsync(base.osStats);
    final rssWarmup = ProcessInfo.currentRss;
    VmProbe? probe;
    Map<String, dynamic>? vmError;
    try {
      probe = await t.runAsync(VmProbe.connect);
    } catch (e) {
      vmError = {'error': e.toString()};
    }
    results['vmService'] = {'available': probe != null, 'error': vmError};

    final checkpoints = <Map<String, dynamic>>[];
    final cycleMs = <double>[];
    final cycleOps = <String, int>{};
    final hostStart = host.snapshot();

    // Measurement hygiene: while the test body is suspended inside a runAsync
    // block, the widget tester's fake-async zone still holds queued route
    // teardown callbacks, so the most recent popped market trees are genuinely
    // reachable (confirmed by heap snapshot + retaining path). A GC inside
    // runAsync followed by a pump back in the fake-async zone releases those
    // callbacks; the next runAsync GC then collects the trees. Skipping this
    // phase makes checkpoints show N-recent pages as "live" (measurement
    // artifact, not accumulation; see report methodology + diagnostics JSON).
    Future<void> flushFakeAsync() async {
      await t.pump();
      final p0 = probe;
      if (p0 != null) {
        await t.runAsync(() async {
          await p0.service.getAllocationProfile(p0.isolateId, gc: true);
          await p0.service.getAllocationProfile(p0.isolateId, gc: true);
        });
      }
      await t.pump(const Duration(milliseconds: 50));
    }

    Future<Map<String, dynamic>> measure(int cycleNo, {required bool snap, required bool retain}) async {
      await flushFakeAsync();
      final rssPreGc = ProcessInfo.currentRss;
      final p = probe;
      if (p == null) {
        return {
          'cycle': cycleNo, 'rssPreGc': rssPreGc, 'rssPostGc': rssPreGc,
          'heapUsage': null, 'heapCapacity': null, 'externalUsage': null,
          'heap': null, 'retainingPaths': null,
        };
      }
      return (await t.runAsync(() async {
        final rssBefore = ProcessInfo.currentRss;
        final prof = await p.profile(gcRounds: 3, retain: retain, captureOneGc: true);
        final rssAfterGc = ProcessInfo.currentRss;
        Map<String, dynamic>? heap;
        int? rssAfterSnapGc;
        if (snap) {
          heap = await _heapStats(p.service, p.isolate);
          // _heapStats returned only plain maps; its graph is unreachable now.
          await p.service.getAllocationProfile(p.isolateId, gc: true);
          rssAfterSnapGc = ProcessInfo.currentRss;
        }
        return {
          'cycle': cycleNo,
          'rssPreGc': rssBefore,
          'rssPostGc': rssAfterGc,
          'heapUsage': prof['heapUsage'],
          'heapCapacity': prof['heapCapacity'],
          'externalUsage': prof['externalUsage'],
          'oneGc': prof['oneGc'],
          'gcRounds': prof['gcRounds'],
          'profile': prof,
          'heap': heap,
          'rssAfterSnapGc': rssAfterSnapGc,
        };
      }))!;
    }

    // Baseline checkpoint (0 cycles after warm-up).
    final cp0 = await measure(0, snap: true, retain: false);
    checkpoints.add(cp0);

    for (int i = 0; i < 100; i++) {
      final sw = Stopwatch()..start();
      final c0 = host.snapshot();
      await cycle();
      sw.stop();
      cycleMs.add(sw.elapsedMicroseconds / 1000.0);
      final delta = base.FakeHost.diff(c0, host.snapshot());
      delta.forEach((k, v) => cycleOps[k] = (cycleOps[k] ?? 0) + v);
      final done = i + 1;
      if (done % 20 == 0) {
        final snap = false;
        final retain = done == 100;
        checkpoints.add(await measure(done, snap: snap, retain: retain));
      }
    }

    // Idle after 100 exits: 10 virtual seconds must not schedule frames or host calls.
    final cIdle0 = host.snapshot();
    final fIdle0 = binding.transientCallbackCount;
    for (int i = 0; i < 100; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    final idleHostDelta = base.FakeHost.diff(cIdle0, host.snapshot());
    await flushFakeAsync();
    final osAfter = await t.runAsync(base.osStats);
    Map<String, dynamic>? endHeap;
    Map<String, dynamic>? endProfile;
    int? rssAfterEndSnapGc;
    final pEnd = probe;
    if (pEnd != null) {
      try {
        final endSnap = await t.runAsync(() async {
          final prof = await pEnd.profile(gcRounds: 3, retain: true, captureOneGc: true);
          final h = await _heapStats(pEnd.service, pEnd.isolate);
          await pEnd.service.getAllocationProfile(pEnd.isolateId, gc: true);
          return {'heap': h, 'profile': prof, 'rssAfterSnapGc': ProcessInfo.currentRss};
        });
        endHeap = endSnap?['heap'] as Map<String, dynamic>?;
        endProfile = endSnap?['profile'] as Map<String, dynamic>?;
        rssAfterEndSnapGc = endSnap?['rssAfterSnapGc'] as int?;
      } catch (e) {
        results['endHeapError'] = e.toString();
      }
      try {
        await t.runAsync(() => pEnd.service.dispose());
      } catch (_) {}
    }
    results['enter_exit_100'] = {
      'cycleSummary': summarize(cycleMs),
      'cycleMs': cycleMs,
      'rssWarmup': rssWarmup,
      'checkpoints': checkpoints,
      'heapSnapshotStart': cp0['heap'],
      'heapSnapshotEnd': endHeap,
      'endProfile': endProfile,
      'rssAfterEndSnapGc': rssAfterEndSnapGc,
      'hostOpsTotalDuringCycles': cycleOps,
      'hostOpsStart': hostStart,
      'hostOpsAfter': host.snapshot(),
      'postIdle10s': {
        'hostDelta': idleHostDelta,
        'hasScheduledFrame': t.binding.hasScheduledFrame,
        'transientCallbacksBefore': fIdle0,
        'transientCallbacksAfter': t.binding.transientCallbackCount,
      },
      'osBefore': osBefore,
      'osAfter': osAfter,
    };
    expect(find.byKey(const Key('mem.chat.open')), findsOneWidget);
    expect(idleHostDelta, isEmpty);
    await t.pumpWidget(const SizedBox());
    await t.pump();
  }, timeout: const Timeout(Duration(minutes: 20)));
}
