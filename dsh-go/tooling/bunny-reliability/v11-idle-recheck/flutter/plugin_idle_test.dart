// SPDX-License-Identifier: AGPL-3.0-only
// V11 idle/resource Preview widget benchmark (V11 recheck). Synthetic host data only.
// Run from dsh-go/app with flutter test (see docs/research/v11-idle-recheck).
// V11 mobileMarket is localFirst: seeded cache is measured separately from the
// explicit '联网加载插件目录' live path; legacy UI workload tests open the live path.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_theme.dart';
import 'package:dsh_app/bunny/plugin_compat/market_page.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_pages.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/performance/performance_state.dart';
import 'package:dsh_app/pets/pet_sheets.dart';
import 'package:dsh_app/state/locale_state.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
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
        'labels': labels.take(20).toList(),
      };
}

class FakeHost {
  FakeHost(this.n);
  final int n;
  int get packages => n == 0 ? 0 : n == 10 ? 1 : n == 100 ? 2 : 20;
  int get perPackage => n == 0 ? 0 : n == 10 ? 10 : 50;
  final Map<String, Map<String, dynamic>> cache = {};
  final Map<String, int> counts = {};

  void note(String k, [int by = 1]) => counts[k] = (counts[k] ?? 0) + by;
  Map<String, int> snapshot() => Map<String, int>.from(counts);

  static Map<String, int> diff(Map<String, int> a, Map<String, int> b) {
    final out = <String, int>{};
    for (final k in {...a.keys, ...b.keys}) {
      final d = (b[k] ?? 0) - (a[k] ?? 0);
      if (d != 0) out[k] = d;
    }
    return out;
  }

  Map<String, dynamic> catalogRaw(String cursor) {
    const per = 50;
    final total = n == 0 ? 0 : (n + per - 1) ~/ per;
    final index = cursor.isEmpty ? 0 : int.parse(cursor.substring(1));
    if (index >= total) {
      return {'plugins': <Object>[], 'has_more': false, 'next_cursor': ''};
    }
    final start = index * per;
    final count = (n - start) < per ? (n - start) : per;
    final hasMore = index + 1 < total;
    final next = index + 1;
    return {
      'plugins': [
        for (int i = 0; i < count; i++)
          {
            'name': 'cat' + (start + i).toString(),
            'version': '1.0.0',
            'display_name': 'Catalog ' + (start + i).toString(),
            'author': 'Test',
            'description': 'Synthetic catalogue entry ' + (start + i).toString(),
            'capabilities': {'skill_count': 1},
          },
      ],
      'has_more': hasMore,
      'next_cursor': hasMore ? 'p' + next.toString() : '',
    };
  }

  bool installedName(String name) {
    for (int i = 0; i < packages; i++) {
      if ('cat' + i.toString() == name) return true;
    }
    return false;
  }

  // V11 localFirst: pre-seed the allowlisted local market cache with the same
  // synthetic pages that the live catalogue would return. The page payload is
  // the already-allowlisted shape stored by MobileAdmin.page(cached: true).
  void seedCache() {
    cache[''] = {'plugins': <Object>[], 'has_more': false, 'next_cursor': ''};
    final total = n == 0 ? 0 : (n + 49) ~/ 50;
    for (int index = 0; index < total; index++) {
      final raw = catalogRaw(index == 0 ? '' : 'p' + index.toString());
      final cursor = index == 0 ? '' : 'p' + index.toString();
      cache[cursor] = {
        'plugins': [
          for (final p in raw['plugins'] as List)
            {
              for (final k in ['name', 'version', 'display_name', 'author', 'description', 'capabilities']) k: (p as Map)[k],
            },
        ],
        'has_more': raw['has_more'] == true,
        'next_cursor': raw['next_cursor'] as String? ?? '',
      };
    }
  }

  List<Map<String, dynamic>> installedRows() => [
        for (int i = 0; i < packages; i++)
          {
            'name': 'cat' + i.toString(),
            'title': 'Catalog ' + i.toString(),
            'description': 'Synthetic package ' + i.toString(),
            'version': '1.0.0',
            'skills': [for (int j = 0; j < perPackage; j++) 'cat' + i.toString() + ':item' + j.toString()],
            'servers': <String>[],
            'enabled': true,
            'source': 'local',
            'revision': 'rev' + i.toString(),
            'mobile': true,
            'unsupported': <String>[],
            'added': <String>[],
            'scriptCount': i == 0 ? 1 : 0,
          },
      ];

  List<Map<String, dynamic>> skillRows() => [
        {
          'id': 'skill:code-review',
          'name': 'code-review',
          'description': 'Synthetic builtin review skill',
          'source': 'builtin',
          'enabled': false,
          'parentEnabled': false,
          'scope': 'global',
        },
        for (int i = 0; i < packages; i++)
          for (int j = 0; j < perPackage; j++)
            {
              'id': 'plugin:cat' + i.toString(),
              'name': 'cat' + i.toString() + ':item' + j.toString(),
              'description': 'Synthetic skill ' + j.toString() + ' of package ' + i.toString(),
              'source': 'local',
              'enabled': true,
              'parentEnabled': true,
              'scope': 'global',
            },
      ];

  List<Map<String, dynamic>> serviceRows() => [
        for (int i = 0; i < packages; i++)
          {
            'id': 'cat' + i.toString() + '.api',
            'plugin': 'cat' + i.toString(),
            'revision': 'rev' + i.toString(),
            'url': 'https://example.invalid/mcp',
            'transport': 'streamable-http',
            'enabled': true,
            'requiresLogin': false,
            'connected': false,
            'pending': false,
            'canRefresh': false,
            'canRevoke': false,
          },
      ];

  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic>? body]) async {
    final op = body?['op'] as String? ?? '';
    note('plugins.' + op);
    switch (op) {
      case 'list':
        return {'remote': true, 'items': installedRows(), 'broken': <String>[]};
      case 'skills':
        return {'items': skillRows(), 'broken': <String>[]};
      case 'versions':
        final entries = (body!['entries'] as List).cast<Map>();
        return {
          'remote': true,
          'items': [
            for (final e in entries)
              {'action': installedName(e['name'] as String) ? 'installed' : 'install'},
          ],
        };
      case 'marketPage':
        final cursor = body?['cursor'] as String? ?? '';
        if (body != null && body['page'] != null) {
          cache[cursor] = Map<String, dynamic>.from(body['page'] as Map);
          return {};
        }
        final page = cache[cursor];
        return page == null ? <String, dynamic>{} : {'page': page, 'updated': 123};
      case 'mcpSources':
        return {'items': serviceRows()};
      case 'view':
        return {'content': 'Synthetic skill body for ' + (body?['name']?.toString() ?? '')};
      default:
        return <String, dynamic>{};
    }
  }
}

class Recorder {
  late int _f0;
  int frames = 0, builds = 0, paints = 0;
  final Stopwatch sw = Stopwatch();
  void Function(Element, bool)? _prevBuild;
  void Function(RenderObject)? _prevPaint;

  void start() {
    final binding = WidgetsBinding.instance as _Frames;
    _f0 = binding.requests;
    builds = 0;
    paints = 0;
    _prevBuild = debugOnRebuildDirtyWidget;
    _prevPaint = debugOnProfilePaint;
    debugOnRebuildDirtyWidget = (e, b) {
      builds++;
      _prevBuild?.call(e, b);
    };
    debugOnProfilePaint = (r) {
      paints++;
      _prevPaint?.call(r);
    };
    sw
      ..reset()
      ..start();
  }

  Map<String, dynamic> stop() {
    sw.stop();
    final binding = WidgetsBinding.instance as _Frames;
    frames = binding.requests - _f0;
    debugOnRebuildDirtyWidget = _prevBuild;
    debugOnProfilePaint = _prevPaint;
    return {
      'ms': double.parse((sw.elapsedMicroseconds / 1000.0).toStringAsFixed(3)),
      'frames': frames,
      'builds': builds,
      'paints': paints,
    };
  }
}

double msOf(Stopwatch sw) => double.parse((sw.elapsedMicroseconds / 1000.0).toStringAsFixed(3));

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
    'samples': [for (final v in values) double.parse(v.toStringAsFixed(3))],
  };
}

Map<String, dynamic> summarizeMaps(List<Map<String, dynamic>> maps) {
  final out = <String, dynamic>{};
  if (maps.isEmpty) return out;
  for (final key in maps.first.keys) {
    final vals = maps.map((m) => m[key]).whereType<num>().toList();
    if (vals.length == maps.length) out[key] = summarize(vals);
  }
  return out;
}

Future<Map<String, dynamic>> osStats() async {
  final cmd = r'$p=Get-Process -Id ' +
      pid.toString() +
      r'; $l=(Get-CimInstance Win32_Processor | Measure-Object -Property LoadPercentage -Average).Average; [pscustomobject]@{cpu=$p.CPU;rss=$p.WorkingSet64;priv=$p.PrivateMemorySize64;handles=$p.HandleCount;sysLoad=$l}|ConvertTo-Json -Compress';
  try {
    final r = await Process.run('powershell', ['-NoProfile', '-NonInteractive', '-Command', cmd]);
    if (r.exitCode != 0) return {'error': 'exit ' + r.exitCode.toString()};
    return jsonDecode((r.stdout as String).trim()) as Map<String, dynamic>;
  } catch (e) {
    return {'error': e.toString()};
  }
}

Widget appShell(Widget home) => MaterialApp(
      locale: const Locale('zh', 'CN'),
      localizationsDelegates: L10n.localizationsDelegates,
      supportedLocales: L10n.supportedLocales,
      theme: bunnyTheme(ThemeData(brightness: Brightness.light)),
      home: home,
    );

Widget marketFor(FakeHost host) => appShell(Navigator(
  onGenerateRoute: (_) => MaterialPageRoute<void>(
    builder: (_) => mobileMarket(MobileAdmin(host.call)),
  ),
));

void installChannels(WidgetTester t, FakeHost host) {
  final messenger = t.binding.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(const MethodChannel('minimax/bot-settings'), (call) async {
    final args = (call.arguments as Map?)?.cast<String, dynamic>() ?? const <String, dynamic>{};
    if (call.method == 'bunnyAccount') {
      final op = args['op'] as String? ?? '';
      host.note('account.' + op);
      switch (op) {
        case 'catalog':
          return jsonEncode(host.catalogRaw(args['cursor'] as String? ?? ''));
        case 'status':
          // V11 composer scope requires a non-empty epoch; market projection reads authenticated.
          return {'authenticated': true, 'owner': 'test', 'epoch': 'epoch-v11', 'active': 'test'};
        default:
          return <String, dynamic>{};
      }
    }
    if (call.method == 'bunnyMcp') {
      final op = args['op'] as String? ?? '';
      host.note('bunnyMcp.' + op);
      if (op == 'list') return {'owner': 'test', 'services': host.serviceRows()};
      return <String, dynamic>{};
    }
    host.note('settings.other');
    return null;
  });
  messenger.setMockMethodCallHandler(const MethodChannel('bunny/ubuntu'), (call) async {
    if (call.method == 'status') {
      host.note('ubuntu.status');
      return {'available': false};
    }
    host.note('ubuntu.other');
    return <String, dynamic>{};
  });
  addTearDown(() {
    messenger.setMockMethodCallHandler(const MethodChannel('minimax/bot-settings'), null);
    messenger.setMockMethodCallHandler(const MethodChannel('bunny/ubuntu'), null);
  });
}

void resume(WidgetTester t) {
  t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
}

Future<bool> tapLiveLoad(WidgetTester t) async {
  final button = find.text('联网加载插件目录');
  if (button.evaluate().isEmpty) return false;
  await t.tap(button.first);
  await t.pumpAndSettle();
  return true;
}

// V10 opened mobileMarket with a live catalogue read. V11 opens localFirst:
// this helper keeps the old rendered/network workload by tapping the explicit
// live-load action unless live:false is requested.
Future<void> openMarket(WidgetTester t, FakeHost host, {bool seed = false, bool live = true}) async {
  resume(t);
  installChannels(t, host);
  if (seed) host.seedCache();
  await t.pumpWidget(marketFor(host));
  await t.pumpAndSettle();
  if (live) await tapLiveLoad(t);
}

void main() {
  final binding = _Frames();
  final n = int.parse(Platform.environment['V11_N'] ?? '0');
  final outPath = Platform.environment['V11_IDLE_OUT'] ?? '';
  final realIdle = Platform.environment['V11_REAL_IDLE'] == '1';
  final results = <String, dynamic>{
    'fixture': n,
    'env': {
      'pid': pid,
      'variant': 'v11-recheck',
      'localFirst': true,
      'realIdle': realIdle,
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

  testWidgets('startup and first open (V11 localFirst cache)', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final cycles = <Map<String, dynamic>>[];
    final buttons = <bool>[];
    Map<String, dynamic>? cold;
    for (int i = 0; i < 8; i++) {
      final host = FakeHost(n)..seedCache();
      installChannels(t, host);
      final c0 = host.snapshot();
      final rec = Recorder()..start();
      await t.pumpWidget(marketFor(host));
      final startup = rec.stop();
      final recOpen = Recorder()..start();
      await t.pumpAndSettle();
      final open = recOpen.stop();
      final c1 = host.snapshot();
      final item = <String, dynamic>{
        'startup': startup,
        'firstOpen': open,
        'hostDelta': FakeHost.diff(c0, c1),
        'cards': find.byType(Card).evaluate().length,
        'hasProgress': find.byType(LinearProgressIndicator).evaluate().isNotEmpty,
        'hasCacheHint': find.text('当前显示本机缓存').evaluate().isNotEmpty,
        'hasLiveButton': find.text('联网加载插件目录').evaluate().isNotEmpty,
      };
      buttons.add(find.text('联网加载插件目录').evaluate().isNotEmpty);
      if (i == 0) {
        cold = {...item, 'note': 'first cycle in fresh test process'};
      } else {
        cycles.add(item);
      }
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }
    results['startup_first_open'] = {
      'variant': 'v11-cache-first',
      'cold': cold,
      'cycles': cycles,
      'startupSummary': summarizeMaps([for (final c in cycles) (c['startup'] as Map).cast<String, dynamic>()]),
      'firstOpenSummary': summarizeMaps([for (final c in cycles) (c['firstOpen'] as Map).cast<String, dynamic>()]),
      'cards': [for (final c in cycles) c['cards']],
      'hostDeltaSamples': [for (final c in cycles) c['hostDelta']],
      'liveButtonVisible': buttons,
      'cacheHintVisible': [for (final c in cycles) c['hasCacheHint']],
    };
    expect(find.byType(LinearProgressIndicator), findsNothing);
  });

  testWidgets('startup and live first open (V11 explicit network action)', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final cycles = <Map<String, dynamic>>[];
    Map<String, dynamic>? cold;
    for (int i = 0; i < 8; i++) {
      final host = FakeHost(n);
      installChannels(t, host);
      final c0 = host.snapshot();
      final recStart = Recorder()..start();
      await t.pumpWidget(marketFor(host));
      final startup = recStart.stop();
      final recMiss = Recorder()..start();
      await t.pumpAndSettle();
      final cacheMissOpen = recMiss.stop();
      final c1 = host.snapshot();
      final recLive = Recorder()..start();
      final tapped = await tapLiveLoad(t);
      final liveLoad = recLive.stop();
      final c2 = host.snapshot();
      final total = <String, dynamic>{
        'ms': double.parse(((startup['ms'] as num) + (cacheMissOpen['ms'] as num) + (liveLoad['ms'] as num)).toStringAsFixed(3)),
        'frames': (startup['frames'] as num) + (cacheMissOpen['frames'] as num) + (liveLoad['frames'] as num),
        'builds': (startup['builds'] as num) + (cacheMissOpen['builds'] as num) + (liveLoad['builds'] as num),
        'paints': (startup['paints'] as num) + (cacheMissOpen['paints'] as num) + (liveLoad['paints'] as num),
      };
      final item = <String, dynamic>{
        'startup': startup,
        'cacheMissOpen': cacheMissOpen,
        'liveLoad': liveLoad,
        'total': total,
        'tappedLive': tapped,
        'cacheMissHostDelta': FakeHost.diff(c0, c1),
        'liveHostDelta': FakeHost.diff(c1, c2),
        'hostDelta': FakeHost.diff(c0, c2),
        'cards': find.byType(Card).evaluate().length,
        'hasProgress': find.byType(LinearProgressIndicator).evaluate().isNotEmpty,
      };
      if (i == 0) {
        cold = {...item, 'note': 'first cycle in fresh test process'};
      } else {
        cycles.add(item);
      }
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }
    results['startup_live_first_open'] = {
      'variant': 'v11-cache-miss-then-live',
      'cold': cold,
      'cycles': cycles,
      'startupSummary': summarizeMaps([for (final c in cycles) (c['startup'] as Map).cast<String, dynamic>()]),
      'cacheMissOpenSummary': summarizeMaps([for (final c in cycles) (c['cacheMissOpen'] as Map).cast<String, dynamic>()]),
      'liveLoadSummary': summarizeMaps([for (final c in cycles) (c['liveLoad'] as Map).cast<String, dynamic>()]),
      'totalSummary': summarizeMaps([for (final c in cycles) (c['total'] as Map).cast<String, dynamic>()]),
      'cards': [for (final c in cycles) c['cards']],
      'hostDeltaSamples': [for (final c in cycles) c['hostDelta']],
      'tappedLive': [for (final c in cycles) c['tappedLive']],
    };
    expect(find.byType(LinearProgressIndicator), findsNothing);
  });

  testWidgets('scroll', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final samples = <Map<String, dynamic>>[];
    for (int i = 0; i < 8; i++) {
      final host = FakeHost(n);
      await openMarket(t, host);
      final c0 = host.snapshot();
      final rec = Recorder()..start();
      final listFinder = find.byType(ListView);
      ScrollController? controller;
      if (listFinder.evaluate().isNotEmpty) {
        controller = t.widget<ListView>(listFinder.first).controller;
      }
      double offsetAfter = 0;
      if (controller != null && controller.hasClients) {
        controller.jumpTo(1200);
        await t.pump();
        await t.pump(const Duration(milliseconds: 300));
        offsetAfter = controller.offset;
        if (controller.position.maxScrollExtent > 0) {
          controller.jumpTo(controller.position.maxScrollExtent);
          await t.pumpAndSettle();
          offsetAfter = controller.offset;
        }
      }
      final scroll = rec.stop();
      final c1 = host.snapshot();
      final item = <String, dynamic>{
        'scroll': scroll,
        'hostDelta': FakeHost.diff(c0, c1),
        'offsetAfter': offsetAfter,
      };
      if (i > 0) samples.add(item);
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }
    results['scroll'] = {
      'cycles': samples,
      'summary': summarizeMaps([for (final s in samples) (s['scroll'] as Map).cast<String, dynamic>()]),
      'offsets': [for (final s in samples) s['offsetAfter']],
      'hostDeltaSamples': [for (final s in samples) s['hostDelta']],
    };
  });

  testWidgets('tab switch', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final rounds = <Map<String, dynamic>>[];
    for (int i = 0; i < 6; i++) {
      final host = FakeHost(n);
      await openMarket(t, host);
      Future<void> tapTab(String label) async {
        final target = find.descendant(
          of: find.byWidgetPredicate((w) => w is SegmentedButton),
          matching: find.text(label),
        );
        await t.tap(target.first);
        await t.pumpAndSettle();
      }

      final round = <String, dynamic>{};
      for (final label in ['Skills', '连接器', '已安装', '发现']) {
        final c0 = host.snapshot();
        final rec = Recorder()..start();
        await tapTab(label);
        final m = rec.stop();
        final c1 = host.snapshot();
        round[label] = {...m, 'hostDelta': FakeHost.diff(c0, c1)};
      }
      if (i > 0) rounds.add(round);
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }
    Map<String, dynamic> perTab(String label) {
      final maps = [for (final r in rounds) (r[label] as Map).cast<String, dynamic>()];
      return {
        'ms': summarize([for (final m in maps) m['ms'] as num]),
        'frames': summarize([for (final m in maps) m['frames'] as num]),
        'builds': summarize([for (final m in maps) m['builds'] as num]),
        'paints': summarize([for (final m in maps) m['paints'] as num]),
        'hostDeltas': [for (final m in maps) m['hostDelta']],
      };
    }

    results['tabs'] = {
      for (final label in ['Skills', '连接器', '已安装', '发现']) label: perTab(label),
      'rounds': rounds,
    };
  });

  testWidgets('back to chat', (t) async {
    resume(t);
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final samples = <Map<String, dynamic>>[];
    for (int i = 0; i < 8; i++) {
      final host = FakeHost(n);
      installChannels(t, host);
      final nav = GlobalKey<NavigatorState>();
      await t.pumpWidget(appShell(Navigator(
        key: nav,
        onGenerateRoute: (_) => MaterialPageRoute<void>(
          builder: (_) => Scaffold(
            body: Center(
              child: ElevatedButton(
                key: const Key('v11.chat.open'),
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
      final c0 = host.snapshot();
      final recIn = Recorder()..start();
      await t.tap(find.byKey(const Key('v11.chat.open')));
      await t.pumpAndSettle();
      final enter = recIn.stop();
      final recOut = Recorder()..start();
      nav.currentState!.pop();
      await t.pumpAndSettle();
      final exit = recOut.stop();
      final c1 = host.snapshot();
      final atChat = find.byKey(const Key('v11.chat.open')).evaluate().isNotEmpty;
      final idleRec = Recorder()..start();
      for (int k = 0; k < 20; k++) {
        await t.pump(const Duration(milliseconds: 100));
      }
      final post = idleRec.stop();
      final item = <String, dynamic>{
        'enter': enter,
        'exit': exit,
        'hostDelta': FakeHost.diff(c0, c1),
        'atChat': atChat,
        'post': post,
      };
      if (i > 0) samples.add(item);
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }
    results['back_to_chat'] = {
      'cycles': samples,
      'enterSummary': summarizeMaps([for (final s in samples) (s['enter'] as Map).cast<String, dynamic>()]),
      'exitSummary': summarizeMaps([for (final s in samples) (s['exit'] as Map).cast<String, dynamic>()]),
      'postFrames': [for (final s in samples) (s['post'] as Map)['frames']],
      'atChat': [for (final s in samples) s['atChat']],
      'hostDeltaSamples': [for (final s in samples) s['hostDelta']],
    };
  });

  testWidgets('background and destroy', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final host = FakeHost(n);
    await openMarket(t, host);
    final c0 = host.snapshot();
    final f0 = binding.requests;
    final bgRec = Recorder()..start();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump();
    for (int i = 0; i < 100; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    final bg = bgRec.stop();
    final c1 = host.snapshot();
    final resumedRec = Recorder()..start();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.hidden);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pumpAndSettle();
    final resume = resumedRec.stop();
    final c2 = host.snapshot();
    final rssBefore = ProcessInfo.currentRss;
    final destRec = Recorder()..start();
    await t.pumpWidget(const SizedBox());
    await t.pump();
    final teardown = destRec.stop();
    final c3 = host.snapshot();
    final idleRec = Recorder()..start();
    for (int i = 0; i < 100; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    final destroyIdle = idleRec.stop();
    final c4 = host.snapshot();
    results['background_destroy'] = {
      'background10s': {...bg, 'hostDelta': FakeHost.diff(c0, c1)},
      'resume': {...resume, 'hostDelta': FakeHost.diff(c1, c2)},
      'teardown': {...teardown, 'hostDelta': FakeHost.diff(c2, c3)},
      'destroy10s': {...destroyIdle, 'hostDelta': FakeHost.diff(c3, c4)},
      'afterDestroy': {
        'framesSinceOpen': binding.requests - f0,
        'hasScheduledFrame': t.binding.hasScheduledFrame,
        'transientCallbacks': t.binding.transientCallbackCount,
        'rssBefore': rssBefore,
        'rssAfter': ProcessInfo.currentRss,
      },
    };
  });

  testWidgets('idle 60s virtual and optional real 60s', (t) async {
    if (n != 0 && n != 100) return;
    resume(t);
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final host = FakeHost(n);
    final tracker = _TimerTracker();
    late Map<String, dynamic> virtualIdle;
    Map<String, dynamic>? osBeforeVirtual;
    late Map<String, dynamic> osAfterVirtual;
    await runZoned(() async {
      installChannels(t, host);
      await t.pumpWidget(marketFor(host));
      await t.pumpAndSettle();
      osBeforeVirtual = await t.runAsync(osStats);
      final c0 = host.snapshot();
      final f0 = binding.requests;
      final b0 = t.binding.transientCallbackCount;
      final rec = Recorder()..start();
      final events = <Map<String, dynamic>>[];
      final types = <String, int>{};
      final baseBuild = debugOnRebuildDirtyWidget;
      debugOnRebuildDirtyWidget = (e, b) {
        final k = e.widget.runtimeType.toString();
        types[k] = (types[k] ?? 0) + 1;
        baseBuild?.call(e, b);
      };
      for (int i = 0; i < 600; i++) {
        final rf = binding.requests;
        await t.pump(const Duration(milliseconds: 100));
        if (binding.requests != rf) events.add({'pump': i, 'newFrames': binding.requests - rf});
      }
      final m = rec.stop();
      final c1 = host.snapshot();
      virtualIdle = {
        ...m,
        'hostDelta': FakeHost.diff(c0, c1),
        'hasScheduledFrame': t.binding.hasScheduledFrame,
        'transientCallbacksBefore': b0,
        'transientCallbacksAfter': t.binding.transientCallbackCount,
        'timers': tracker.toJson(),
        'framesTotal': binding.requests - f0,
        'frameEvents': events,
        'rebuiltTypes': types,
      };
      osAfterVirtual = (await t.runAsync(osStats))!;
    }, zoneSpecification: tracker.spec());
    results['idle_60s_virtual'] = {
      ...virtualIdle,
      'osBefore': osBeforeVirtual,
      'osAfter': osAfterVirtual,
    };

    if (realIdle) {
      final cReal0 = host.snapshot();
      final before = await t.runAsync(osStats);
      final wall = Stopwatch()..start();
      await t.runAsync(() => Future<void>.delayed(const Duration(seconds: 60)));
      wall.stop();
      final after = await t.runAsync(osStats);
      final cReal1 = host.snapshot();
      final cpuBefore = (before?['cpu'] as num?)?.toDouble();
      final cpuAfter = (after?['cpu'] as num?)?.toDouble();
      results['idle_60s_real'] = {
        'wallMs': msOf(wall),
        'before': before,
        'after': after,
        'cpuDeltaSec': cpuBefore != null && cpuAfter != null ? double.parse((cpuAfter - cpuBefore).toStringAsFixed(3)) : null,
        'rssDelta': (before?['rss'] != null && after?['rss'] != null) ? (after!['rss'] as num) - (before!['rss'] as num) : null,
        'handlesDelta': (before?['handles'] != null && after?['handles'] != null) ? (after!['handles'] as num) - (before!['handles'] as num) : null,
        'hostDelta': FakeHost.diff(cReal0, cReal1),
      };
    }
    final rec = Recorder()..start();
    await t.pumpWidget(const SizedBox());
    await t.pump();
    final teardown = rec.stop();
    final recIdle = Recorder()..start();
    for (int i = 0; i < 100; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    final destroyIdle = recIdle.stop();
    results['idle_60s_destroy'] = {
      'teardown': teardown,
      'idle10s': destroyIdle,
      'hasScheduledFrame': t.binding.hasScheduledFrame,
      'transientCallbacks': t.binding.transientCallbackCount,
    };
  });

  testWidgets('real BunnyHome entry open tabs back', (t) async {
    resume(t);
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final host = FakeHost(n);
    installChannels(t, host);
    final client = FakeBunnyClient();
    client.handler = (a, b) async {
      if (a == 'plugins') {
        final r = await host.call(a, b);
        return {'__handled__': true, ...r};
      }
      return <String, dynamic>{};
    };
    final settings = await memorySettings();
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: settings)));
    await t.pumpAndSettle();
    final c0 = host.snapshot();
    final recOpen = Recorder()..start();
    t.state<ScaffoldState>(find.byType(Scaffold).first).openDrawer();
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('bunny.drawer.plugins')));
    await t.pumpAndSettle();
    final tappedLive = await tapLiveLoad(t);
    final open = recOpen.stop();
    expect(find.byType(BunnyMarketPage), findsOneWidget);
    final cOpen = host.snapshot();
    final tabMetrics = <String, dynamic>{};
    for (final label in ['Skills', '连接器', '已安装', '发现']) {
      final ct0 = host.snapshot();
      final rec = Recorder()..start();
      final target = find.descendant(
        of: find.byWidgetPredicate((w) => w is SegmentedButton),
        matching: find.text(label),
      );
      await t.tap(target.first);
      await t.pumpAndSettle();
      final m = rec.stop();
      tabMetrics[label] = {...m, 'hostDelta': FakeHost.diff(ct0, host.snapshot())};
    }
    final cBeforeBack = host.snapshot();
    final recBack = Recorder()..start();
    await t.binding.handlePopRoute();
    await t.pumpAndSettle();
    final back = recBack.stop();
    expect(find.byType(BunnyMarketPage), findsNothing);
    final recPost = Recorder()..start();
    for (int k = 0; k < 20; k++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    final post = recPost.stop();
    final cEnd = host.snapshot();
    results['real_entry'] = {
      'open': {...open, 'hostDelta': FakeHost.diff(c0, cOpen), 'tappedLive': tappedLive},
      'tabs': tabMetrics,
      'back': {...back, 'hostDelta': FakeHost.diff(cBeforeBack, cEnd)},
      'post': post,
      'atChatAfterBack': find.byType(BunnyMarketPage).evaluate().isEmpty,
    };
    await t.pumpWidget(const SizedBox());
    await t.pump();
  });

  testWidgets('30 enter exit cycles', (t) async {
    resume(t);
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final host = FakeHost(n);
    installChannels(t, host);
    final nav = GlobalKey<NavigatorState>();
    final before = await t.runAsync(osStats);
    final rssStart = ProcessInfo.currentRss;
    await t.pumpWidget(appShell(Navigator(
      key: nav,
      onGenerateRoute: (_) => MaterialPageRoute<void>(
        builder: (_) => Scaffold(
          body: Center(
            child: ElevatedButton(
              key: const Key('v11.chat.open'),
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
    final cycleMs = <double>[];
    final perCycleOps = <Map<String, int>>[];
    final rssCheckpoints = <int>[];
    await t.tap(find.byKey(const Key('v11.chat.open')));
    await t.pumpAndSettle();
    await tapLiveLoad(t);
    nav.currentState!.pop();
    await t.pumpAndSettle();
    for (int i = 0; i < 30; i++) {
      final c0 = host.snapshot();
      final sw = Stopwatch()..start();
      await t.tap(find.byKey(const Key('v11.chat.open')));
      await t.pumpAndSettle();
      await tapLiveLoad(t);
      nav.currentState!.pop();
      await t.pumpAndSettle();
      sw.stop();
      cycleMs.add(msOf(sw));
      final c1 = host.snapshot();
      perCycleOps.add(FakeHost.diff(c0, c1));
      if ((i + 1) % 10 == 0) rssCheckpoints.add(ProcessInfo.currentRss);
    }
    final f0 = binding.requests;
    for (int i = 0; i < 20; i++) {
      await t.pump(const Duration(milliseconds: 100));
    }
    final afterRss = ProcessInfo.currentRss;
    final after = await t.runAsync(osStats);
    results['enter_exit_30'] = {
      'variant': 'v11-localFirst-cache-miss-then-live-each-cycle',
      'localFirst': true,
      'liveReloadEachCycle': true,
      'cycleSummary': summarize(cycleMs),
      'cycleMs': cycleMs,
      'rssStart': rssStart,
      'rssCheckpoints': rssCheckpoints,
      'rssAfter': afterRss,
      'rssDelta': afterRss - rssStart,
      'osBefore': before,
      'osAfter': after,
      'cpuDeltaSec': ((before?['cpu'] as num?) != null && (after?['cpu'] as num?) != null)
          ? double.parse(((after!['cpu'] as num) - (before!['cpu'] as num)).toStringAsFixed(3))
          : null,
      'handlesDelta': ((before?['handles'] as num?) != null && (after?['handles'] as num?) != null)
          ? (after!['handles'] as num) - (before!['handles'] as num)
          : null,
      'idleAfterExit': {
        'frames': binding.requests - f0,
        'hasScheduledFrame': t.binding.hasScheduledFrame,
        'transientCallbacks': t.binding.transientCallbackCount,
      },
      'perCycleOps': perCycleOps,
      'totalHostOps': host.snapshot(),
    };
    expect(find.byKey(const Key('v11.chat.open')), findsOneWidget);
  });
}
