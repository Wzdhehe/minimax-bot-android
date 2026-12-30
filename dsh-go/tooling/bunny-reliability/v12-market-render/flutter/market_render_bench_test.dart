// SPDX-License-Identifier: AGPL-3.0-only
// V12 plugin-market render benchmark. Synthetic host data and mock channels only.
// Run from dsh-go/app via tooling/bunny-reliability/v12-market-render/run-bench.mjs.
import 'dart:async';
import 'dart:collection';
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/bunny/bunny_theme.dart';
import 'package:dsh_app/bunny/plugin_compat/market_page.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_pages.dart';
import 'package:dsh_app/bunny/plugin_compat/plugins_page.dart';
import 'package:dsh_app/l10n/l10n.dart';
import 'package:dsh_app/performance/performance_state.dart';
import 'package:dsh_app/pets/pet_sheets.dart';
import 'package:dsh_app/state/locale_state.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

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

Map<String, int> sumDeltas(Iterable<Map<String, int>> deltas) {
  final out = <String, int>{};
  for (final d in deltas) {
    d.forEach((k, v) => out[k] = (out[k] ?? 0) + v);
  }
  return out;
}

Future<Map<String, dynamic>> osStats() async {
  if (Platform.isWindows) {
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
  return {
    'error': 'unsupported-platform',
    'rss': ProcessInfo.currentRss,
  };
}

class BenchmarkHost {
  BenchmarkHost(this.fixture) {
    if (fixture != 'normal' && fixture != '1000') {
      throw ArgumentError.value(fixture, 'fixture', 'normal or 1000');
    }
  }

  final String fixture;
  bool get stress => fixture == '1000';
  int get installedCount => stress ? 20 : 127;
  int get skillsPerInstalled => stress ? 50 : 2;
  int get catalogCount => stress ? 1000 : 127;
  int get pageCount => (catalogCount + 49) ~/ 50;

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

  static const _cacheKeys = ['name', 'version', 'display_name', 'author', 'description', 'capabilities'];

  String cursorForPage(int index) => index == 0 ? '' : 'p' + index.toString();

  Map<String, dynamic> _rawPlugin(int i) => {
        'name': 'cat' + i.toString(),
        'version': '1.0.0',
        'display_name': 'Catalog ' + i.toString(),
        'author': 'Test',
        'description': 'Synthetic catalogue entry ' + i.toString(),
        'capabilities': {'skill_count': 1, if (i % 10 == 0) 'mcp_server_count': 1},
      };

  Map<String, dynamic> catalogRaw(String cursor) {
    const per = 50;
    final index = cursor.isEmpty ? 0 : int.parse(cursor.substring(1));
    if (index >= pageCount) {
      return {'plugins': <Object>[], 'has_more': false, 'next_cursor': ''};
    }
    final start = index * per;
    final end = (start + per) < catalogCount ? (start + per) : catalogCount;
    final hasMore = index + 1 < pageCount;
    return {
      'plugins': [for (int i = start; i < end; i++) _rawPlugin(i)],
      'has_more': hasMore,
      'next_cursor': hasMore ? 'p' + (index + 1).toString() : '',
    };
  }

  // V11 localFirst: pre-seed the allowlisted local market cache with the same
  // synthetic pages that the live catalogue would return.
  void seedCache() {
    for (int index = 0; index < pageCount; index++) {
      final raw = catalogRaw(cursorForPage(index));
      final cursor = cursorForPage(index);
      cache[cursor] = {
        'plugins': [
          for (final p in (raw['plugins'] as List).cast<Map>())
            {for (final k in _cacheKeys) k: p[k]},
        ],
        'has_more': raw['has_more'] == true,
        'next_cursor': raw['next_cursor'] as String? ?? '',
      };
    }
  }

  bool isInstalledName(String name) {
    final m = RegExp(r'^cat(\d+)$').firstMatch(name);
    if (m == null) return false;
    return int.parse(m.group(1)!) < installedCount;
  }

  List<Map<String, dynamic>> installedRows() => [
        for (int i = 0; i < installedCount; i++)
          {
            'name': 'cat' + i.toString(),
            'title': 'Catalog ' + i.toString(),
            'description': 'Synthetic package ' + i.toString(),
            'version': '1.0.0',
            'skills': [for (int j = 0; j < skillsPerInstalled; j++) 'cat' + i.toString() + ':item' + j.toString()],
            'servers': <String>[],
            'enabled': true,
            'source': 'local',
            'revision': 'rev' + i.toString(),
            'mobile': true,
            'unsupported': <String>[],
            'added': <String>[],
            'scriptCount': 0,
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
        for (int i = 0; i < installedCount; i++)
          for (int j = 0; j < skillsPerInstalled; j++)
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

  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic>? body]) async {
    if (action != 'plugins') throw StateError('unexpected action: ' + action);
    final fields = body ?? const <String, dynamic>{};
    final op = fields['op'] as String? ?? '';
    switch (op) {
      case 'list':
        note('plugins.list');
        note('list.rows', installedCount);
        return {
          'remote': true,
          'items': installedRows(),
          'broken': <String>[],
        };
      case 'skills':
        final rows = skillRows();
        note('plugins.skills');
        note('skills.items', rows.length);
        return {'items': rows, 'broken': <String>[]};
      case 'versions':
        final entries = (fields['entries'] as List).cast<Map>();
        note('plugins.versions');
        note('versions.entries', entries.length);
        return {
          'remote': true,
          'items': [
            for (final e in entries)
              {'action': isInstalledName('' + (e['name'] as String)) ? 'installed' : 'install'},
          ],
        };
      case 'marketPage':
        final cursor = fields['cursor'] as String? ?? '';
        if (fields.containsKey('page')) {
          note('marketPage.write');
          cache[cursor] = Map<String, dynamic>.from(fields['page'] as Map);
          return {'ok': true};
        }
        note('marketPage.read');
        final saved = cache[cursor];
        if (saved == null) return {'page': null};
        return {'page': saved};
      case 'mcpSources':
        note('plugins.mcpSources');
        return {'items': <Map<String, dynamic>>[]};
      case 'view':
        return {'content': 'Synthetic skill body for ' + (fields['name']?.toString() ?? '')};
      default:
        note('plugins.unexpected.' + op);
        return <String, dynamic>{};
    }
  }
}

Widget appShell(Widget home) => MaterialApp(
      locale: const Locale('zh', 'CN'),
      localizationsDelegates: L10n.localizationsDelegates,
      supportedLocales: L10n.supportedLocales,
      theme: bunnyTheme(ThemeData(brightness: Brightness.light)),
      home: home,
    );

Widget chatShell(GlobalKey<NavigatorState> nav, BenchmarkHost host) => appShell(Navigator(
      key: nav,
      onGenerateRoute: (_) => MaterialPageRoute<void>(
        builder: (_) => Scaffold(
          body: Center(
            child: ElevatedButton(
              key: const Key('v12.chat.open'),
              onPressed: () => nav.currentState!.push(
                MaterialPageRoute<void>(builder: (_) => mobileMarket(MobileAdmin(host.call))),
              ),
              child: const Text('打开插件'),
            ),
          ),
        ),
      ),
    ));

void installChannels(WidgetTester t, BenchmarkHost host) {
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
          return {'authenticated': true, 'owner': 'test', 'epoch': 'epoch-v12', 'active': 'test'};
        default:
          return <String, dynamic>{};
      }
    }
    if (call.method == 'bunnyMcp') {
      final op = args['op'] as String? ?? '';
      host.note('bunnyMcp.' + op);
      if (op == 'list') return {'owner': 'test', 'services': <Map<String, dynamic>>[]};
      return <String, dynamic>{};
    }
    host.note('settings.other.' + call.method);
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

Future<Map<String, dynamic>> timed(WidgetTester t, BenchmarkHost host, Future<void> Function() action) async {
  final c0 = host.snapshot();
  final rec = Recorder()..start();
  await action();
  final m = rec.stop();
  return {...m, 'hostDelta': BenchmarkHost.diff(c0, host.snapshot())};
}

ListView discoverList(WidgetTester t) =>
    t.widget<ListView>(find.byKey(const PageStorageKey('plugins.discover')).first);

Future<void> tapSegment(WidgetTester t, String label) async {
  final target = find.descendant(
    of: find.byWidgetPredicate((w) => w is SegmentedButton),
    matching: find.text(label),
  );
  await t.tap(target.first);
  await t.pumpAndSettle();
}

Future<void> pumpUntil(WidgetTester t, bool Function() condition, {int frames = 200}) async {
  for (var i = 0; i < frames && !condition(); i++) {
    await t.pump(const Duration(milliseconds: 20));
  }
  expect(condition(), isTrue, reason: 'condition not reached');
}

class CountingMap extends MapBase<String, dynamic> {
  CountingMap(this._inner, this._counter);
  final Map<String, dynamic> _inner;
  final Map<String, int> _counter;

  void _hit(Object? key) {
    final k = key.toString();
    _counter[k] = (_counter[k] ?? 0) + 1;
    _counter['*'] = (_counter['*'] ?? 0) + 1;
  }

  @override
  dynamic operator [](Object? key) {
    _hit(key);
    return _inner[key];
  }

  @override
  void operator []=(String key, dynamic value) => _inner[key] = value;
  @override
  void clear() => _inner.clear();
  @override
  Iterable<String> get keys => _inner.keys;
  @override
  dynamic remove(Object? key) => _inner.remove(key);
  @override
  bool containsKey(Object? key) => _inner.containsKey(key);
  @override
  int get length => _inner.length;
}

class ProbeAdmin implements MarketAdmin, PagedMarket {
  ProbeAdmin(this.total);
  final int total;
  int catalogCalls = 0, listCalls = 0;
  final Map<String, int> reads = {};
  List<Map<String, dynamic>>? _rows;

  List<Map<String, dynamic>> get rows => _rows ??= [
        for (int i = 0; i < total; i++)
          CountingMap({
            'name': 'probe' + i.toString(),
            'title': 'Probe ' + i.toString(),
            'description': 'Synthetic probe entry ' + i.toString(),
            'author': 'Test',
            'tags': [
              {'key': 'Skills', 'displayName': 'Skills'},
              if (i % 10 == 0) {'key': 'MCP', 'displayName': 'MCP'},
            ],
            'capabilityLabels': ['Skills', if (i % 10 == 0) 'MCP'],
            'action': 'install',
            'version': '1.0.0',
          }, reads),
      ];

  void resetReads() => reads.clear();

  @override
  Future<PluginInfo> page(String cursor, {bool cached = false}) async {
    if (cached) throw StateError('cache_miss');
    catalogCalls++;
    return {
      'plugins': rows,
      'next': '',
      'tags': [
        {'key': 'Skills', 'displayName': 'Skills'},
        {'key': 'MCP', 'displayName': 'MCP'},
      ],
    };
  }

  @override
  Future<PluginInfo> catalog() async => (await page('')).cast<String, dynamic>();
  @override
  Future<List<PluginInfo>> list() async {
    listCalls++;
    return <PluginInfo>[];
  }

  @override
  Future<PluginInfo> detail(String name) async => {
        ...rows.first,
        'name': name,
        'skills': <String>[],
        'servers': <String>[],
      };
  @override
  Future<void> install(String name, String version) async {}
  @override
  dynamic noSuchMethod(Invocation i) => super.noSuchMethod(i);
}

void main() {
  final binding = _Frames();
  final fixture = Platform.environment['V12_FIXTURE'] ?? 'normal';
  final outPath = Platform.environment['V12_BENCH_OUT'] ?? '';
  final realIdle = Platform.environment['V12_REAL_IDLE'] == '1';
  final results = <String, dynamic>{
    'variant': 'v12-market-render-bench',
    'fixture': fixture,
    'env': {
      'pid': pid,
      'gitSha': Platform.environment['V12_GIT_SHA'],
      'platform': Platform.operatingSystem,
      'osVersion': Platform.operatingSystemVersion,
      'dartVersion': Platform.version,
      'realIdle': realIdle,
      'requestedViewport': '420x870 dpr=1',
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
    results['finishedAt'] = DateTime.now().toUtc().toIso8601String();
    if (outPath.isNotEmpty) {
      File(outPath).writeAsStringSync(const JsonEncoder.withIndent('  ').convert(results));
    }
  });

  testWidgets('production cached open + live + back', (t) async {
    resume(t);
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final cycles = <Map<String, dynamic>>[];
    Map<String, dynamic>? cold;
    for (int i = 0; i < 6; i++) {
      final host = BenchmarkHost(fixture)..seedCache();
      installChannels(t, host);
      final nav = GlobalKey<NavigatorState>();
      await t.pumpWidget(chatShell(nav, host));
      await t.pumpAndSettle();
      final open = await timed(t, host, () async {
        await t.tap(find.byKey(const Key('v12.chat.open')));
        await t.pumpAndSettle();
      });
      final cardsOpen = find.byType(Card).evaluate().length;
      final cacheHint = find.text('当前显示本机缓存').evaluate().isNotEmpty;
      final buttons = find.text('联网加载插件目录').evaluate().isNotEmpty;
      final live = await timed(t, host, () async {
        await t.tap(find.text('联网加载插件目录').first);
        await t.pumpAndSettle();
      });
      final cardsLive = find.byType(Card).evaluate().length;
      final back = await timed(t, host, () async {
        nav.currentState!.pop();
        await t.pumpAndSettle();
      });
      final item = <String, dynamic>{
        'open': open,
        'live': live,
        'back': back,
        'cardsOpen': cardsOpen,
        'cardsLive': cardsLive,
        'cacheHint': cacheHint,
        'liveButton': buttons,
        'atChatAfterBack': find.byKey(const Key('v12.chat.open')).evaluate().isNotEmpty,
      };
      if (i == 0) {
        cold = {...item, 'note': 'first cycle in fresh test process'};
      } else {
        cycles.add(item);
      }
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }
    results['open_cached_live_back'] = {
      'variant': 'production mobileMarket localFirst with seeded cache',
      'cold': cold,
      'cycles': cycles,
      'openSummary': summarizeMaps([for (final c in cycles) (c['open'] as Map).cast<String, dynamic>()]),
      'liveSummary': summarizeMaps([for (final c in cycles) (c['live'] as Map).cast<String, dynamic>()]),
      'backSummary': summarizeMaps([for (final c in cycles) (c['back'] as Map).cast<String, dynamic>()]),
      'cardsOpen': [for (final c in cycles) c['cardsOpen']],
      'cardsLive': [for (final c in cycles) c['cardsLive']],
      'cacheHint': [for (final c in cycles) c['cacheHint']],
      'liveButton': [for (final c in cycles) c['liveButton']],
      'atChatAfterBack': [for (final c in cycles) c['atChatAfterBack']],
      'hostDeltaSamples': [
        for (final c in cycles)
          {
            'open': (c['open'] as Map)['hostDelta'],
            'live': (c['live'] as Map)['hostDelta'],
            'back': (c['back'] as Map)['hostDelta'],
          },
      ],
    };
  });

  testWidgets('production cold cache miss + live + back', (t) async {
    resume(t);
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final cycles = <Map<String, dynamic>>[];
    Map<String, dynamic>? cold;
    for (int i = 0; i < 6; i++) {
      final host = BenchmarkHost(fixture);
      installChannels(t, host);
      final nav = GlobalKey<NavigatorState>();
      await t.pumpWidget(chatShell(nav, host));
      await t.pumpAndSettle();
      final miss = await timed(t, host, () async {
        await t.tap(find.byKey(const Key('v12.chat.open')));
        await t.pumpAndSettle();
      });
      final cardsMiss = find.byType(Card).evaluate().length;
      final buttonMiss = find.text('联网加载插件目录').evaluate().isNotEmpty;
      final live = await timed(t, host, () async {
        await t.tap(find.text('联网加载插件目录').first);
        await t.pumpAndSettle();
      });
      final cardsLive = find.byType(Card).evaluate().length;
      final back = await timed(t, host, () async {
        nav.currentState!.pop();
        await t.pumpAndSettle();
      });
      final item = <String, dynamic>{
        'miss': miss,
        'live': live,
        'back': back,
        'cardsMiss': cardsMiss,
        'cardsLive': cardsLive,
        'liveButton': buttonMiss,
      };
      if (i == 0) {
        cold = {...item, 'note': 'first cycle in fresh test process'};
      } else {
        cycles.add(item);
      }
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }
    results['open_cold_live_back'] = {
      'variant': 'production mobileMarket localFirst with empty cache',
      'cold': cold,
      'cycles': cycles,
      'missSummary': summarizeMaps([for (final c in cycles) (c['miss'] as Map).cast<String, dynamic>()]),
      'liveSummary': summarizeMaps([for (final c in cycles) (c['live'] as Map).cast<String, dynamic>()]),
      'backSummary': summarizeMaps([for (final c in cycles) (c['back'] as Map).cast<String, dynamic>()]),
      'cardsMiss': [for (final c in cycles) c['cardsMiss']],
      'cardsLive': [for (final c in cycles) c['cardsLive']],
      'liveButton': [for (final c in cycles) c['liveButton']],
      'hostDeltaSamples': [
        for (final c in cycles)
          {
            'miss': (c['miss'] as Map)['hostDelta'],
            'live': (c['live'] as Map)['hostDelta'],
            'back': (c['back'] as Map)['hostDelta'],
          },
      ],
    };
  });

  testWidgets('direct page cached+live single load batch', (t) async {
    resume(t);
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final cycles = <Map<String, dynamic>>[];
    Map<String, dynamic>? cold;
    for (int i = 0; i < 6; i++) {
      final host = BenchmarkHost(fixture)..seedCache();
      installChannels(t, host);
      final c0 = host.snapshot();
      final rec = Recorder()..start();
      await t.pumpWidget(appShell(BunnyMarketPage(admin: MobileAdmin(host.call))));
      await t.pumpAndSettle();
      final m = rec.stop();
      final item = <String, dynamic>{
        ...m,
        'hostDelta': BenchmarkHost.diff(c0, host.snapshot()),
        'cards': find.byType(Card).evaluate().length,
       'hasCatalog0': find.text('Catalog 0').evaluate().isNotEmpty,
      };
      if (i == 0) {
        cold = {...item, 'note': 'first cycle in fresh test process'};
      } else {
        cycles.add(item);
      }
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }
    results['direct_open_batch'] = {
      'variant': 'direct BunnyMarketPage localFirst=false with seeded cache',
      'cold': cold,
      'cycles': cycles,
      'summary': summarizeMaps([
        for (final c in cycles)
          {'ms': c['ms'], 'frames': c['frames'], 'builds': c['builds'], 'paints': c['paints']},
      ]),
      'cards': [for (final c in cycles) c['cards']],
      'hasCatalog0': [for (final c in cycles) c['hasCatalog0']],
      'hostDeltaSamples': [for (final c in cycles) c['hostDelta']],
    };
  });

  testWidgets('full workflow: paginate all, filter, tag, tabs, back', (t) async {
    resume(t);
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final runs = fixture == '1000' ? 2 : 3;
    final runResults = <Map<String, dynamic>>[];
    for (int r = 0; r < runs; r++) {
      final host = BenchmarkHost(fixture)..seedCache();
      installChannels(t, host);
      final nav = GlobalKey<NavigatorState>();
      await t.pumpWidget(chatShell(nav, host));
      await t.pumpAndSettle();
      final open = await timed(t, host, () async {
        await t.tap(find.byKey(const Key('v12.chat.open')));
        await t.pumpAndSettle();
      });
      final live = await timed(t, host, () async {
        await t.tap(find.text('联网加载插件目录').first);
        await t.pumpAndSettle();
      });
      final pages = <Map<String, dynamic>>[];
      for (int p = 1; p < host.pageCount; p++) {
        final prevCatalog = host.counts['account.catalog'] ?? 0;
        final c0 = host.snapshot();
        final rec = Recorder()..start();
        final list = discoverList(t);
        final controller = list.controller!;
        controller.jumpTo(controller.position.maxScrollExtent);
        await t.pump();
        await pumpUntil(t, () => (host.counts['account.catalog'] ?? 0) > prevCatalog);
        await t.pumpAndSettle();
        final m = rec.stop();
        expect(host.counts['account.catalog'] ?? 0, prevCatalog + 1);
        pages.add(<String, dynamic>{
          'page': p + 1,
          ...m,
          'hostDelta': BenchmarkHost.diff(c0, host.snapshot()),
          'cards': find.byType(Card).evaluate().length,
        });
      }
      final loadedCards = find.byType(Card).evaluate().length;
      final offsetAtLoad = discoverList(t).controller!.offset;
      discoverList(t).controller!.jumpTo(0);
      await t.pumpAndSettle();

      final filter = await timed(t, host, () async {
        await t.enterText(find.byType(TextField), 'entry 12');
        await t.pump(const Duration(milliseconds: 350));
        await t.pump();
      });
      final filterCards = find.byType(Card).evaluate().length;
      final filterMatchVisible = find.text('Catalog 12').evaluate().isNotEmpty;

      final filterClear = await timed(t, host, () async {
        await t.enterText(find.byType(TextField), '');
        await t.pump(const Duration(milliseconds: 350));
        await t.pump();
      });

      final tag = await timed(t, host, () async {
        await t.tap(find.text('MCP').first);
        await t.pumpAndSettle();
      });
      final tagCards = find.byType(Card).evaluate().length;
      final tagHasZero = find.text('Catalog 0').evaluate().isNotEmpty;
      final tagHasOne = find.text('Catalog 1').evaluate().isNotEmpty;

      final resetTag = await timed(t, host, () async {
        await t.tap(find.text('全部').first);
        await t.pumpAndSettle();
      });

      final controller = discoverList(t).controller!;
      final jumpTo = controller.position.maxScrollExtent > 600 ? 600.0 : controller.position.maxScrollExtent;
      controller.jumpTo(jumpTo);
      await t.pumpAndSettle();
      final offsetBeforeTabs = controller.offset;
      final tabs = <String, dynamic>{};
      for (final label in ['Skills', '连接器', '已安装', '发现']) {
        final tab = await timed(t, host, () async {
          await tapSegment(t, label);
        });
        tabs[label] = <String, dynamic>{
          ...tab,
          'cards': find.byType(Card).evaluate().length,
          'listTiles': find.byType(ListTile).evaluate().length,
        };
      }
      final offsetAfterTabs = discoverList(t).controller!.offset;
      final cardsAfterTabs = find.byType(Card).evaluate().length;
      final back = await timed(t, host, () async {
        nav.currentState!.pop();
        await t.pumpAndSettle();
      });
      runResults.add(<String, dynamic>{
        'run': r,
        'open': open,
        'live': live,
        'pages': pages,
        'loadedCards': loadedCards,
        'offsetAtLoad': offsetAtLoad,
        'filter': filter,
        'filterCards': filterCards,
        'filterMatchVisible': filterMatchVisible,
        'filterClear': filterClear,
        'tag': tag,
        'tagCards': tagCards,
        'tagHasZero': tagHasZero,
        'tagHasOne': tagHasOne,
        'resetTag': resetTag,
        'offsetBeforeTabs': offsetBeforeTabs,
        'tabs': tabs,
        'offsetAfterTabs': offsetAfterTabs,
        'cardsAfterTabs': cardsAfterTabs,
        'back': back,
      });
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }

    final allPages = <Map<String, dynamic>>[];
    final pagesByNumber = <int, List<Map<String, dynamic>>>{};
    for (final run in runResults) {
      for (final p in (run['pages'] as List).cast<Map<String, dynamic>>()) {
        allPages.add(p);
        pagesByNumber.putIfAbsent(p['page'] as int, () => []).add(p);
      }
    }
    Map<String, dynamic> metricOnly(Map m) => {
          for (final k in ['ms', 'frames', 'builds', 'paints']) k: m[k],
        };
    Map<String, dynamic> pageSummary(Map<String, dynamic> p) => {
          ...metricOnly(p),
          'hostDelta': p['hostDelta'],
        };
    results['full_workflow'] = <String, dynamic>{
      'variant': 'production mobileMarket localFirst, all pages + local filter/tag + tabs + back',
      'installedPlugins': BenchmarkHost(fixture).installedCount,
      'skillsPerInstalled': BenchmarkHost(fixture).skillsPerInstalled,
      'catalogItems': BenchmarkHost(fixture).catalogCount,
      'catalogPages': BenchmarkHost(fixture).pageCount,
      'runs': runs,
      'openSummary': summarizeMaps([for (final x in runResults) (x['open'] as Map).cast<String, dynamic>()]),
      'liveSummary': summarizeMaps([for (final x in runResults) (x['live'] as Map).cast<String, dynamic>()]),
      'pageLoadsTotal': allPages.length,
      'pageSummary': summarizeMaps([for (final p in allPages) metricOnly(p)]),
      'pageHostDeltaTotal': sumDeltas([for (final p in allPages) (p['hostDelta'] as Map).cast<String, int>()]),
      'pagesByNumber': {
        for (final n in (pagesByNumber.keys.toList()..sort()))
          n.toString(): {
            'n': pagesByNumber[n]!.length,
            'ms': summarize([for (final p in pagesByNumber[n]!) p['ms'] as num]),
            'frames': summarize([for (final p in pagesByNumber[n]!) p['frames'] as num]),
            'builds': summarize([for (final p in pagesByNumber[n]!) p['builds'] as num]),
            'paints': summarize([for (final p in pagesByNumber[n]!) p['paints'] as num]),
            'hostDelta': sumDeltas([for (final p in pagesByNumber[n]!) (p['hostDelta'] as Map).cast<String, int>()]),
          },
      },
      'filterSummary': summarizeMaps([for (final x in runResults) (x['filter'] as Map).cast<String, dynamic>()]),
      'filterClearSummary': summarizeMaps([for (final x in runResults) (x['filterClear'] as Map).cast<String, dynamic>()]),
      'tagSummary': summarizeMaps([for (final x in runResults) (x['tag'] as Map).cast<String, dynamic>()]),
      'resetTagSummary': summarizeMaps([for (final x in runResults) (x['resetTag'] as Map).cast<String, dynamic>()]),
      'tabsSummary': {
        for (final label in ['Skills', '连接器', '已安装', '发现'])
          label: summarizeMaps([
            for (final x in runResults) ((x['tabs'] as Map)[label] as Map).cast<String, dynamic>(),
          ]),
      },
      'tabsHostDeltaTotals': {
        for (final label in ['Skills', '连接器', '已安装', '发现'])
          label: sumDeltas([
            for (final x in runResults) ((((x['tabs'] as Map)[label] as Map)['hostDelta'] as Map)).cast<String, int>(),
          ]),
      },
      'backSummary': summarizeMaps([for (final x in runResults) (x['back'] as Map).cast<String, dynamic>()]),
      'checks': [
        for (final x in runResults)
          {
            'run': x['run'],
            'loadedCards': x['loadedCards'],
            'offsetAtLoad': x['offsetAtLoad'],
            'filterCards': x['filterCards'],
            'filterMatchVisible': x['filterMatchVisible'],
            'tagCards': x['tagCards'],
            'tagHasZero': x['tagHasZero'],
            'tagHasOne': x['tagHasOne'],
            'offsetBeforeTabs': x['offsetBeforeTabs'],
            'offsetAfterTabs': x['offsetAfterTabs'],
            'cardsAfterTabs': x['cardsAfterTabs'],
            'tabsCards': {
              for (final label in ['Skills', '连接器', '已安装', '发现'])
                label: (((x['tabs'] as Map)[label] as Map)['cards']),
            },
            'tabsListTiles': {
              for (final label in ['Skills', '连接器', '已安装', '发现'])
                label: (((x['tabs'] as Map)[label] as Map)['listTiles']),
            },
            'filterHostDelta': (x['filter'] as Map)['hostDelta'],
            'tagHostDelta': (x['tag'] as Map)['hostDelta'],
            'backHostDelta': (x['back'] as Map)['hostDelta'],
          },
      ],
      'rawRuns': runResults,
    };
  });

  testWidgets('skills fallback list rendering', (t) async {
    resume(t);
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final rounds = <Map<String, dynamic>>[];
    for (int i = 0; i < 5; i++) {
      final host = BenchmarkHost(fixture);
      installChannels(t, host);
      await t.pumpWidget(appShell(BunnyMarketPage(admin: MobileAdmin(host.call))));
      await t.pumpAndSettle();
      await pumpUntil(t, () => find.text('Catalog 0').evaluate().isNotEmpty);
      await t.pumpAndSettle();
      final tab = await timed(t, host, () async {
        await tapSegment(t, 'Skills');
      });
      final tiles = find.byType(ListTile).evaluate().length;
      final texts = find.textContaining('cat').evaluate().length;
      rounds.add(<String, dynamic>{
        ...tab,
        'listTiles': tiles,
        'skillTexts': texts,
        'hasLast': find.text('cat' + (BenchmarkHost(fixture).installedCount - 1).toString() + ':item' +
                (BenchmarkHost(fixture).skillsPerInstalled - 1).toString())
            .evaluate()
            .isNotEmpty,
      });
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }
    results['skills_fallback'] = {
      'variant': 'direct BunnyMarketPage without injected skills',
      'rounds': rounds,
      'summary': summarizeMaps([for (final r in rounds) r.cast<String, dynamic>()]),
      'listTiles': [for (final r in rounds) r['listTiles']],
      'hasLast': [for (final r in rounds) r['hasLast']],
    };
  });

  testWidgets('60s idle after loading all pages', (t) async {
    resume(t);
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final host = BenchmarkHost(fixture)..seedCache();
    installChannels(t, host);
    final nav = GlobalKey<NavigatorState>();
    await t.pumpWidget(chatShell(nav, host));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('v12.chat.open')));
    await t.pumpAndSettle();
    await t.tap(find.text('联网加载插件目录').first);
    await t.pumpAndSettle();
    for (int p = 1; p < host.pageCount; p++) {
      final prevCatalog = host.counts['account.catalog'] ?? 0;
      final controller = discoverList(t).controller!;
      controller.jumpTo(controller.position.maxScrollExtent);
      await t.pump();
      await pumpUntil(t, () => (host.counts['account.catalog'] ?? 0) > prevCatalog);
      await t.pumpAndSettle();
    }
    final loadedCards = find.byType(Card).evaluate().length;

    final tracker = _TimerTracker();
    late Map<String, dynamic> virtualIdle;
    await runZoned(() async {
      final c0 = host.snapshot();
      final f0 = binding.requests;
      final b0 = binding.transientCallbackCount;
      final rec = Recorder()..start();
      final events = <Map<String, dynamic>>[];
      final types = <String, int>{};
      final prevBuild = debugOnRebuildDirtyWidget;
      debugOnRebuildDirtyWidget = (e, b) {
        final k = e.widget.runtimeType.toString();
        types[k] = (types[k] ?? 0) + 1;
        prevBuild?.call(e, b);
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
        'hostDelta': BenchmarkHost.diff(c0, c1),
        'hasScheduledFrame': t.binding.hasScheduledFrame,
        'transientCallbacksBefore': b0,
        'transientCallbacksAfter': t.binding.transientCallbackCount,
        'timers': tracker.toJson(),
        'framesTotal': binding.requests - f0,
        'frameEvents': events,
        'rebuiltTypes': types,
      };
    }, zoneSpecification: tracker.spec());
    results['idle_60s'] = {
      'variant': 'production mobileMarket localFirst after all pages loaded',
      'loadedCards': loadedCards,
      'virtual': virtualIdle,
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
      results['idle_60s']['real'] = {
        'wallMs': msOf(wall),
        'before': before,
        'after': after,
        'cpuDeltaSec': cpuBefore != null && cpuAfter != null
            ? double.parse((cpuAfter - cpuBefore).toStringAsFixed(3))
            : null,
        'rssDelta': (before?['rss'] != null && after?['rss'] != null)
            ? (after!['rss'] as num) - (before!['rss'] as num)
            : null,
        'handlesDelta': (before?['handles'] != null && after?['handles'] != null)
            ? (after!['handles'] as num) - (before!['handles'] as num)
            : null,
        'hostDelta': BenchmarkHost.diff(cReal0, cReal1),
      };
    }
    await t.pumpWidget(const SizedBox());
    await t.pump();
  });

  testWidgets('projection probe: row reads, tabs and repeated filter', (t) async {
    resume(t);
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    final probe = ProbeAdmin(1000);
    installChannels(t, BenchmarkHost(fixture));
    await t.pumpWidget(appShell(BunnyMarketPage(
      admin: probe,
      skills: (_) => const Text('skill-probe'),
      connectors: (_) => const Text('connector-probe'),
    )));
    await t.pumpAndSettle();
    final initialReads = Map<String, int>.from(probe.reads);
    final initialCards = find.byType(Card).evaluate().length;

    Map<String, dynamic> probeOp(Map<String, dynamic> metric, Map<String, int> reads) => {
          ...metric,
          'rowReads': reads['*'] ?? 0,
          'rowReadsByKey': {
            for (final e in reads.entries)
              if (e.key != '*') e.key: e.value,
          },
          'cards': find.byType(Card).evaluate().length,
        };

    final tabs = <String, dynamic>{};
    for (final label in ['Skills', '连接器', '已安装', '发现']) {
      probe.resetReads();
      final rec = Recorder()..start();
      await tapSegment(t, label);
      final m = rec.stop();
      tabs[label] = probeOp(m, Map<String, int>.from(probe.reads));
    }

    probe.resetReads();
    final rec1 = Recorder()..start();
    await t.enterText(find.byType(TextField), 'entry 12');
    await t.pump(const Duration(milliseconds: 350));
    await t.pump();
    final filter1 = probeOp(rec1.stop(), Map<String, int>.from(probe.reads));

    probe.resetReads();
    final rec2 = Recorder()..start();
    await t.enterText(find.byType(TextField), 'entry 999');
    await t.pump(const Duration(milliseconds: 350));
    await t.pump();
    final filter2 = probeOp(rec2.stop(), Map<String, int>.from(probe.reads));

    probe.resetReads();
    final rec3 = Recorder()..start();
    await t.tap(find.text('全部').first);
    await t.pumpAndSettle();
    final tabsCached = probeOp(rec3.stop(), Map<String, int>.from(probe.reads));

    results['projection_probe'] = {
      'variant': 'ProbeAdmin 1000 synthetic rows in one synthetic page (projection evidence only)',
      'totalRows': probe.total,
      'catalogCalls': probe.catalogCalls,
      'listCalls': probe.listCalls,
      'initialCards': initialCards,
      'initialRowReads': initialReads['*'] ?? 0,
      'initialRowReadsByKey': {
        for (final e in initialReads.entries)
          if (e.key != '*') e.key: e.value,
      },
      'tabs': tabs,
      'filter1': filter1,
      'filter2': filter2,
      'tabsCachedWithFilter': tabsCached,
    };
    await t.pumpWidget(const SizedBox());
    await t.pump();
  });
}
