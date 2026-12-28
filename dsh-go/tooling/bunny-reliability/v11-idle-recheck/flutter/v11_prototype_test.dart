// SPDX-License-Identifier: AGPL-3.0-only
// V11 connector page full-build hotspot prototype. Product MobileMcpPage builds
// a ListView(children: [...rows.map(service)]) eagerly; the independent prototype
// below uses ListView.builder with the same card structure and lazy row creation.
// Synthetic services only; no network, accounts or Guest start.
import 'dart:convert';
import 'dart:io';

import 'package:dsh_app/bunny/plugin_compat/mcp_page.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:flutter/material.dart';
import 'package:flutter/rendering.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

class Rec2 {
  final Stopwatch sw = Stopwatch();
  int builds = 0, paints = 0;
  void Function(Element, bool)? _b;
  void Function(RenderObject)? _p;
  void start() {
    builds = 0;
    paints = 0;
    _b = debugOnRebuildDirtyWidget;
    _p = debugOnProfilePaint;
    debugOnRebuildDirtyWidget = (e, b) {
      builds++;
      _b?.call(e, b);
    };
    debugOnProfilePaint = (r) {
      paints++;
      _p?.call(r);
    };
    sw
      ..reset()
      ..start();
  }

  Map<String, dynamic> stop() {
    sw.stop();
    debugOnRebuildDirtyWidget = _b;
    debugOnProfilePaint = _p;
    return {
      'ms': double.parse((sw.elapsedMicroseconds / 1000.0).toStringAsFixed(3)),
      'builds': builds,
      'paints': paints,
    };
  }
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
    'samples': [for (final v in values) double.parse(v.toStringAsFixed(3))],
  };
}

class ConnectorHost {
  ConnectorHost(this.n);
  final int n;
  final Map<String, int> calls = {};
  void note(String k) => calls[k] = (calls[k] ?? 0) + 1;

  List<Map<String, dynamic>> services() => [
        for (int i = 0; i < n; i++)
          {
            'id': 'svc' + i.toString() + '.api',
            'plugin': 'plugin' + i.toString(),
            'revision': 'rev' + i.toString(),
            'url': 'https://example.invalid/mcp/' + i.toString(),
            'transport': 'streamable-http',
            'enabled': true,
            'requiresLogin': false,
            'connected': false,
            'pending': false,
            'canRefresh': false,
            'canRevoke': false,
            'generation': 1,
          },
      ];

  Future<Map<String, dynamic>> call(String action, [Map<String, dynamic>? body]) async {
    final op = body?['op'] as String? ?? '';
    note(action + '.' + op);
    if (op == 'mcpSources') return {'items': <Map<String, dynamic>>[]};
    if (op == 'list') return {'remote': true, 'items': <Map<String, dynamic>>[], 'broken': <String>[]};
    return <String, dynamic>{};
  }
}

void installConnectorChannels(WidgetTester t, ConnectorHost host) {
  final messenger = t.binding.defaultBinaryMessenger;
  messenger.setMockMethodCallHandler(const MethodChannel('minimax/bot-settings'), (call) async {
    final args = (call.arguments as Map?)?.cast<String, dynamic>() ?? const <String, dynamic>{};
    if (call.method == 'bunnyMcp') {
      final op = args['op'] as String? ?? '';
      host.note('bunnyMcp.' + op);
      if (op == 'list') return {'owner': 'test', 'services': host.services()};
      return {'owner': 'test'};
    }
    host.note('settings.' + call.method);
    return null;
  });
  addTearDown(() => messenger.setMockMethodCallHandler(const MethodChannel('minimax/bot-settings'), null));
}

Widget wrapProduct(MobileAdmin admin, Brightness brightness) => MediaQuery(
      data: const MediaQueryData(size: Size(420, 870), devicePixelRatio: 1),
      child: MaterialApp(
        theme: ThemeData(brightness: brightness),
        home: Scaffold(body: MobileMcpPage(admin: admin)),
      ),
    );

Widget wrapLazy(List<Map<String, dynamic>> services, Brightness brightness, VoidCallback onRowBuilt) => MediaQuery(
      data: const MediaQueryData(size: Size(420, 870), devicePixelRatio: 1),
      child: MaterialApp(
        theme: ThemeData(brightness: brightness),
        home: Scaffold(body: LazyMcpPage(services: services, onRowBuilt: onRowBuilt)),
      ),
    );

// Independent prototype: same visible card structure as MobileMcpPage.service,
// but rows are created only when the viewport requests them.
class LazyMcpPage extends StatelessWidget {
  const LazyMcpPage({super.key, required this.services, required this.onRowBuilt});
  final List<Map<String, dynamic>> services;
  final VoidCallback onRowBuilt;

  Widget service(Map<String, dynamic> row) {
    final enabled = row['enabled'] == true, connected = row['connected'] == true;
    const stale = true; // sources is empty in this fixture, matching product behavior
    final status = !enabled
        ? '已停用'
        : row['requiresLogin'] == true && !connected
            ? '已启用 · 等待登录授权'
            : '已启用 · 调用时仍需审批';
    Widget action(String op, String label) => TextButton(onPressed: () {}, child: Text(label));
    return Card(
      margin: const EdgeInsets.only(top: 8),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          SwitchListTile(
            title: Text(row['id']),
            subtitle: Text('${row['transport']} · ${row['url']}'),
            value: enabled,
            onChanged: stale && !enabled ? null : (_) {},
          ),
          if (stale)
            const Padding(padding: EdgeInsets.symmetric(horizontal: 16), child: Text('插件来源已变化或不可用，请核对插件后重新配置。')),
          if (!stale) Padding(padding: const EdgeInsets.symmetric(horizontal: 16), child: Text(status)),
          Wrap(
            children: [
              if (enabled && !stale && row['requiresLogin'] == true && !connected)
                action('login', row['pending'] == true ? '重新授权' : '登录授权'),
              if (connected) ...[
                if (enabled && !stale && row['canRefresh'] == true) action('refresh', '刷新授权'),
                if (row['canRevoke'] == true) action('revoke', '撤销授权'),
                action('forget', '清除本机授权'),
              ] else
                action('remove', '删除'),
            ],
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) => ListView.builder(
        key: const PageStorageKey('proto.connectors'),
        padding: const EdgeInsets.all(16),
        itemCount: services.length + 1,
        itemBuilder: (context, i) {
          if (i == 0) {
            return Column(
              mainAxisSize: MainAxisSize.min,
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Wrap(
                  alignment: WrapAlignment.spaceBetween,
                  crossAxisAlignment: WrapCrossAlignment.center,
                  children: [
                    Text('远程 MCP', style: Theme.of(context).textTheme.titleLarge),
                    IconButton(tooltip: '刷新', onPressed: () {}, icon: const Icon(Icons.refresh)),
                    FilledButton(onPressed: () {}, child: const Text('添加服务')),
                  ],
                ),
                const SizedBox(height: 12),
                const Text('仅连接可信的公网 HTTPS 服务。工具发现和调用均需单独审批。'),
              ],
            );
          }
          onRowBuilt();
          return service(services[i - 1]);
        },
      );
}

void main() {
  final outPath = Platform.environment['V11_PROTOTYPE_OUT'] ?? '';
  final results = <String, dynamic>{
    'variant': 'v11-prototype-connector',
    'env': {'pid': pid, 'platform': Platform.operatingSystem, 'viewport': '420x870 DPR1'},
  };

  tearDownAll(() {
    if (outPath.isNotEmpty) {
      results['finishedAt'] = DateTime.now().toUtc().toIso8601String();
      File(outPath).writeAsStringSync(const JsonEncoder.withIndent('  ').convert(results));
    }
  });

  testWidgets('connector full build prototype 100 and 1000 services', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 870);
    addTearDown(t.view.reset);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    final fixtures = <String, dynamic>{};

    Future<Map<String, dynamic>> productOnce(int n) async {
      final host = ConnectorHost(n);
      installConnectorChannels(t, host);
      final admin = MobileAdmin(host.call);
      final recMount = Rec2()..start();
      await t.pumpWidget(wrapProduct(admin, Brightness.light));
      await t.pumpAndSettle();
      final mount = recMount.stop();
      final list = t.widget<ListView>(find.byKey(const PageStorageKey('plugins.connectors')));
      final delegate = list.childrenDelegate;
      final eagerRows = delegate is SliverChildListDelegate ? delegate.children.whereType<Card>().length : null;
      final cardsAll = find.byType(Card, skipOffstage: false).evaluate().length;
      final cardsOnstage = find.byType(Card).evaluate().length;
      final firstVisible = find.text('svc0.api').evaluate().isNotEmpty;
      final recRebuild = Rec2()..start();
      await t.pumpWidget(wrapProduct(admin, Brightness.dark));
      await t.pump();
      final rebuild = recRebuild.stop();
      final list2 = t.widget<ListView>(find.byKey(const PageStorageKey('plugins.connectors')));
      final delegate2 = list2.childrenDelegate;
      final eagerRowsRebuild = delegate2 is SliverChildListDelegate ? delegate2.children.whereType<Card>().length : null;
      final result = {
        'mount': mount,
        'rebuild': rebuild,
        'eagerRowWidgetsMount': eagerRows,
        'eagerRowWidgetsRebuild': eagerRowsRebuild,
        'cardElementsTotal': cardsAll,
        'cardElementsOnstage': cardsOnstage,
        'firstServiceVisible': firstVisible,
        'hostCalls': host.calls,
      };
      await t.pumpWidget(const SizedBox());
      await t.pump();
      return result;
    }

    Future<Map<String, dynamic>> lazyOnce(int n) async {
      final services = ConnectorHost(n).services();
      var rowBuilds = 0;
      final recMount = Rec2()..start();
      await t.pumpWidget(wrapLazy(services, Brightness.light, () => rowBuilds++));
      await t.pumpAndSettle();
      final mount = recMount.stop();
      final rowBuildsMount = rowBuilds;
      final cardsAll = find.byType(Card, skipOffstage: false).evaluate().length;
      final cardsOnstage = find.byType(Card).evaluate().length;
      final firstVisible = find.text('svc0.api').evaluate().isNotEmpty;
      rowBuilds = 0;
      final recRebuild = Rec2()..start();
      await t.pumpWidget(wrapLazy(services, Brightness.dark, () => rowBuilds++));
      await t.pump();
      final rebuild = recRebuild.stop();
      final rowBuildsRebuild = rowBuilds;
      final result = {
        'mount': mount,
        'rebuild': rebuild,
        'rowBuilderCallsMount': rowBuildsMount,
        'rowBuilderCallsRebuild': rowBuildsRebuild,
        'cardElementsTotal': cardsAll,
        'cardElementsOnstage': cardsOnstage,
        'firstServiceVisible': firstVisible,
      };
      await t.pumpWidget(const SizedBox());
      await t.pump();
      return result;
    }

    for (final n in [100, 1000]) {
      final productSamples = <Map<String, dynamic>>[];
      final lazySamples = <Map<String, dynamic>>[];
      // one warm-up mount per implementation, then 3 recorded mounts
      await productOnce(n);
      await lazyOnce(n);
      for (int i = 0; i < 3; i++) {
        productSamples.add(await productOnce(n));
        lazySamples.add(await lazyOnce(n));
      }
      Map<String, dynamic> agg(List<Map<String, dynamic>> samples, String section, String key) =>
          summarize([for (final s in samples) (s[section] as Map)[key] as num]);
      final pMount = summarize([for (final s in productSamples) (s['mount'] as Map)['ms'] as num]);
      final lMount = summarize([for (final s in lazySamples) (s['mount'] as Map)['ms'] as num]);
      final pRebuild = summarize([for (final s in productSamples) (s['rebuild'] as Map)['ms'] as num]);
      final lRebuild = summarize([for (final s in lazySamples) (s['rebuild'] as Map)['ms'] as num]);
      fixtures[n.toString()] = {
        'product': {
          'mountSamples': productSamples,
          'mountMs': pMount,
          'rebuildMs': pRebuild,
          'mountBuilds': summarize([for (final s in productSamples) (s['mount'] as Map)['builds'] as num]),
          'rebuildBuilds': summarize([for (final s in productSamples) (s['rebuild'] as Map)['builds'] as num]),
          'eagerRowWidgetsMount': productSamples.map((s) => s['eagerRowWidgetsMount']).toList(),
          'eagerRowWidgetsRebuild': productSamples.map((s) => s['eagerRowWidgetsRebuild']).toList(),
          'cardElementsTotal': productSamples.map((s) => s['cardElementsTotal']).toList(),
          'cardElementsOnstage': productSamples.map((s) => s['cardElementsOnstage']).toList(),
          'firstServiceVisible': productSamples.map((s) => s['firstServiceVisible']).toList(),
          'hostCallsSample': productSamples.first['hostCalls'],
        },
        'lazyPrototype': {
          'mountSamples': lazySamples,
          'mountMs': lMount,
          'rebuildMs': lRebuild,
          'mountBuilds': summarize([for (final s in lazySamples) (s['mount'] as Map)['builds'] as num]),
          'rebuildBuilds': summarize([for (final s in lazySamples) (s['rebuild'] as Map)['builds'] as num]),
          'rowBuilderCallsMount': lazySamples.map((s) => s['rowBuilderCallsMount']).toList(),
          'rowBuilderCallsRebuild': lazySamples.map((s) => s['rowBuilderCallsRebuild']).toList(),
          'cardElementsTotal': lazySamples.map((s) => s['cardElementsTotal']).toList(),
          'cardElementsOnstage': lazySamples.map((s) => s['cardElementsOnstage']).toList(),
          'firstServiceVisible': lazySamples.map((s) => s['firstServiceVisible']).toList(),
        },
        'ratios': {
          'mountMedianSpeedup': (pMount['median'] as num) / (lMount['median'] as num),
          'rebuildMedianSpeedup': (pRebuild['median'] as num) / (lRebuild['median'] as num),
          'eagerRowsPerBuildProduct': productSamples.first['eagerRowWidgetsRebuild'],
          'lazyRowsPerBuildRebuild': lazySamples.first['rowBuilderCallsRebuild'],
        },
      };
    }
    results['connector_full_build'] = fixtures;
    expect(results['connector_full_build'], isNotEmpty);
  }, timeout: const Timeout(Duration(minutes: 5)));
}
