// SPDX-License-Identifier: AGPL-3.0-only
// V12 100-cycle enter/exit memory probe with Dart VM Service: explicit GC
// allocation profiles, heap snapshots and retaining paths. Synthetic host only.
// Requires: flutter test --enable-vmservice --concurrency=1 ...
import 'dart:async';
import 'dart:convert';
import 'dart:developer' as dev;
import 'dart:io';

import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/performance/performance_state.dart';
import 'package:dsh_app/pets/pet_sheets.dart';
import 'package:dsh_app/state/locale_state.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:vm_service/vm_service.dart';
import 'package:vm_service/vm_service_io.dart';

import '../../../../app/test/support/quiet_performance.dart';
import '../../../../app/test/support/test_fonts.dart';
import 'market_render_bench_test.dart' as bench;

class VmProbe {
  VmProbe(this.service, this.isolate);
  final VmService service;
  final IsolateRef isolate;
  String get isolateId => isolate.id!;

  static Future<VmProbe> connect() async {
    final info = await dev.Service.controlWebServer(enable: true, silenceOutput: true);
    final uri = info.serverUri;
    if (uri == null) throw StateError('VM service serverUri unavailable');
    final ws = uri.replace(scheme: 'ws', path: uri.path + 'ws').toString();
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
      '_Market', 'BunnyMarketPage', 'MarketPluginList', 'MarketProjection',
      '_Skills', '_SkillsState', 'MaterialPageRoute', '_RouteEntry', 'ModalRoute', 'Timer',
      '_Timer', 'StatefulElement', 'StatelessElement', 'OverlayEntry', '_OverlayEntryWidget',
      'NavigatorState', 'ChangeNotifier', 'PluginInfo',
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

const _keyClasses = [
  '_Market', 'BunnyMarketPage', 'MarketPluginList', 'MarketProjection',
  '_Skills', 'TextEditingController', '_TextFieldState', 'EditableTextState', 'ScrollController',
  'ScrollableState', 'StatefulElement', 'StatelessElement', '_RenderObjectSemantics',
  'MaterialPageRoute', '_RouteEntry', 'OverlayEntry', 'FocusNode', 'ImageStreamCompleter',
  'MemoryImage', 'Timer', '_Timer', 'PluginInfo',
];

Map<String, int?> _pick(Map<String, dynamic>? selected) => {
      for (final k in _keyClasses)
        k: (selected?[k] is Map) ? (selected![k]['count'] as int?) : (selected?[k] as int?),
    };

Map<String, dynamic> _slimProfile(Map<String, dynamic> p) {
  final one = p['oneGc'];
  return {
    'heapUsage': p['heapUsage'],
    'heapCapacity': p['heapCapacity'],
    'externalUsage': p['externalUsage'],
    'selected': _pick(p['selected'] as Map<String, dynamic>?),
    'oneGc': one is Map
        ? {
            'heapUsage': one['heapUsage'],
            'selected': _pick((one['selected'] as Map?)?.cast<String, dynamic>()),
          }
        : null,
    'topByCount': (p['topByCount'] as List?)?.take(15).toList(),
    'retainingPaths': (p['retainingPaths'] as List?)?.map((e) => {
          ...(e as Map).cast<String, dynamic>(),
          'elements': ((e['elements'] as List?) ?? const [])
              .take(6)
              .toList(),
        }).toList(),
  };
}

Map<String, dynamic> _slimHeap(Map<String, dynamic>? h) {
  if (h == null) return <String, dynamic>{};
  return {
    'objects': h['objects'],
    'classes': h['classes'],
    'shallowSize': h['shallowSize'],
    'externalSize': h['externalSize'],
    'snapshotMs': h['snapshotMs'],
    'rssAtStart': h['rssAtStart'],
    'rssAtBuild': h['rssAtBuild'],
    'selected': _pick(h['selected'] as Map<String, dynamic>?),
    'topByCount': (h['topByCount'] as List?)?.take(15).toList(),
  };
}

void main() {
  final binding = AutomatedTestWidgetsFlutterBinding.ensureInitialized();
  final fixture = Platform.environment['V12_FIXTURE'] ?? 'normal';
  final outPath = Platform.environment['V12_MEMORY_OUT'] ?? '';
  final results = <String, dynamic>{
    'variant': 'v12-market-render-memory-100-cycles',
    'fixture': fixture,
    'env': {
      'pid': pid,
      'gitSha': Platform.environment['V12_GIT_SHA'],
      'platform': Platform.operatingSystem,
      'osVersion': Platform.operatingSystemVersion,
      'dartVersion': Platform.version,
      'requestedHeapSnapshotsAt': [0, 100],
      'segmentsEvery': 20,
      'gcMethod': 'before every checkpoint: pump + 2 explicit GCs inside runAsync, then pump in fake-async zone (releases queued route teardown callbacks); measurement runAsync then performs 3 getAllocationProfile(gc:true) calls with one read after the first GC (oneGc) and one settled read after all 3; retaining paths only on settled profile',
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
    bench.resume(t);
    final host = bench.BenchmarkHost(fixture);
    bench.installChannels(t, host);
    final nav = GlobalKey<NavigatorState>();
    await t.pumpWidget(bench.chatShell(nav, host));
    await t.pumpAndSettle();

    Future<void> cycle() async {
      await t.tap(find.byKey(const Key('v12.chat.open')));
      await t.pumpAndSettle();
      final live = find.text('联网加载插件目录');
      if (live.evaluate().isNotEmpty) {
        await t.tap(live.first);
        await t.pumpAndSettle();
      }
      nav.currentState!.pop();
      await t.pumpAndSettle();
    }

    await cycle();
    await cycle();
    final osBefore = await t.runAsync(bench.osStats);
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
          'cycle': cycleNo,
          'rssPreGc': rssPreGc,
          'rssPostGc': rssPreGc,
          'heapUsage': null,
          'oneGcHeapUsage': null,
          'selected': _pick(null),
          'oneGcSelected': _pick(null),
          'retainingPaths': null,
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
          await p.service.getAllocationProfile(p.isolateId, gc: true);
          rssAfterSnapGc = ProcessInfo.currentRss;
        }
        final slim = _slimProfile(prof);
        return <String, dynamic>{
          'cycle': cycleNo,
          'rssPreGc': rssBefore,
          'rssPostGc': rssAfterGc,
          'heapUsage': slim['heapUsage'],
          'oneGcHeapUsage': slim['oneGc']?['heapUsage'],
          'selected': slim['selected'],
          'oneGcSelected': slim['oneGc']?['selected'],
          'gcRounds': prof['gcRounds'],
          'retainingPaths': slim['retainingPaths'],
          'heap': heap == null ? null : _slimHeap(heap),
          'rssAfterSnapGc': rssAfterSnapGc,
        };
      }))!;
    }

    final cp0 = await measure(0, snap: true, retain: false);
    checkpoints.add(cp0);
    final heapStart = cp0['heap'] as Map<String, dynamic>?;

    for (int i = 0; i < 100; i++) {
      final sw = Stopwatch()..start();
      final c0 = host.snapshot();
      await cycle();
      sw.stop();
      cycleMs.add(double.parse((sw.elapsedMicroseconds / 1000.0).toStringAsFixed(3)));
      final delta = bench.BenchmarkHost.diff(c0, host.snapshot());
      delta.forEach((k, v) => cycleOps[k] = (cycleOps[k] ?? 0) + v);
      final done = i + 1;
      if (done % 20 == 0) {
        checkpoints.add(await measure(done, snap: false, retain: done == 100));
      }
    }

    // Idle after 100 exits: 10 virtual seconds must not schedule frames/host calls.
    final cIdle0 = host.snapshot();
    final fIdle0 = binding.transientCallbackCount;
    for (int i = 0; i < 100; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    final idleHostDelta = bench.BenchmarkHost.diff(cIdle0, host.snapshot());
    await flushFakeAsync();
    final osAfter = await t.runAsync(bench.osStats);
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
          return {'heap': h, 'profile': _slimProfile(prof), 'rssAfterSnapGc': ProcessInfo.currentRss};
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
      'cycleSummary': bench.summarize(cycleMs),
      'cycleMs': cycleMs,
      'rssWarmup': rssWarmup,
      'rssAfter': ProcessInfo.currentRss,
      'rssDelta': ProcessInfo.currentRss - rssWarmup,
      'checkpoints': checkpoints,
      'heapSnapshotStart': heapStart == null ? null : _slimHeap(heapStart),
      'heapSnapshotEnd': endHeap == null ? null : _slimHeap(endHeap),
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
    expect(find.byKey(const Key('v12.chat.open')), findsOneWidget);
    expect(idleHostDelta, isEmpty);
    await t.pumpWidget(const SizedBox());
    await t.pump();
  }, timeout: const Timeout(Duration(minutes: 20)));
}
