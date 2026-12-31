// SPDX-License-Identifier: AGPL-3.0-only
// V18 overlay independent QA additions. Synthetic fixtures only; no accounts,
// no real recordings, no paid endpoints. Real product modules are imported.
import 'dart:async';
import 'dart:typed_data';

import 'package:dsh_app/bunny/bunny_home.dart';
import 'package:dsh_app/bunny/bunny_phone.dart';
import 'package:dsh_app/bunny/bunny_skydive.dart';
import 'package:dsh_app/bunny/bunny_skydive_model.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../bots/bunny_test_support.dart';

const _sky = MethodChannel('bunny/skydive');

void _view(WidgetTester t, {Size size = const Size(800, 600), double scale = 1.0, double top = 0, double keyboard = 0}) {
  t.view.devicePixelRatio = 1.0;
  t.view.physicalSize = size;
  t.view.padding = FakeViewPadding(top: top);
  t.view.viewPadding = FakeViewPadding(top: top);
  t.view.viewInsets = FakeViewPadding(bottom: keyboard);
  t.platformDispatcher.textScaleFactorTestValue = scale;
  addTearDown(() {
    t.view.resetPhysicalSize();
    t.view.resetDevicePixelRatio();
    t.view.resetPadding();
    t.view.resetViewPadding();
    t.view.resetViewInsets();
    t.platformDispatcher.clearTextScaleFactorTestValue();
  });
}

class _Phone {
  bool opened = false;
  bool enabled = true;
  bool connected = true;
  String? app = 'demo.target';
  bool animation = true;
  int speed = 100;
  String? selected = 'demo.target';
  final Set<String> permitted = {'demo.target', 'com.demo.notes', 'com.demo.chat'};
  final List<MethodCall> calls = <MethodCall>[];
  List<Map<String, Object?>> restrictions = [
    {'package': 'com.demo.notes', 'name': '置物笔记', 'locked': false, 'blocked': false, 'permitted': true},
    {'package': 'com.demo.chat', 'name': 'Chat', 'locked': false, 'blocked': false, 'permitted': true},
    {'package': 'com.demo.calc', 'name': '计算器', 'locked': false, 'blocked': false, 'permitted': false},
    {'package': 'com.demo.bank', 'name': 'Demo Bank', 'locked': false, 'blocked': true, 'permitted': false},
    {'package': 'com.demo.locked', 'name': '系统保护', 'locked': true, 'blocked': false, 'permitted': false},
  ];

  Map<String, Object?> get state => {
    'version': '1.3.0',
    'enabled': enabled,
    'connected': connected,
    'busy': false,
    'app': app,
    'permitted': permitted.toList(),
    'blocked': restrictions.where((r) => r['blocked'] == true).map((r) => r['package']).toList(),
    'pointerAnimation': animation,
    'pointerSpeed': speed,
    'overlayOpen': opened,
    'overlaySession': opened ? 'win-1' : null,
  };

  void install(WidgetTester t) {
    final m = t.binding.defaultBinaryMessenger;
    m.setMockMethodCallHandler(BunnyPhone.channel, (call) async {
      calls.add(call);
      final args = call.arguments is Map ? Map<String, dynamic>.from(call.arguments as Map) : <String, dynamic>{};
      switch (call.method) {
        case 'phoneRestrictions':
          return restrictions.map((r) => Map<String, Object?>.from(r)).toList();
        case 'phoneIcon':
          return null;
        case 'phoneAllow':
          final pkg = args['app'] as String;
          if (args['allowed'] == true) {
            permitted.add(pkg);
          } else {
            permitted.remove(pkg);
          }
          restrictions = [
            for (final r in restrictions)
              {...r, 'permitted': permitted.contains(r['package'])},
          ];
          break;
        case 'phonePointer':
          animation = args['animation'] as bool;
          speed = args['speed'] as int;
          break;
        case 'phoneEnable':
          enabled = args['on'] as bool;
          break;
        case 'phoneSelect':
          selected = args['app'] as String;
          app = selected;
          break;
      }
      return state;
    });
    addTearDown(() => m.setMockMethodCallHandler(BunnyPhone.channel, null));
  }
}

class _Server {
  int opens = 0;
  int seq = 0;
  String session = '';
  bool ready = true;
  String pageId = 'page-1';
  String targetId = 'target-1';
  String status = 'stopped';
  bool admitted = true;
  Map<String, dynamic>? approval;
  Map<String, dynamic>? caption;
  List<Map<String, dynamic>> models = [
    {
      'providerId': 'p',
      'modelId': 'm',
      'label': 'Fixture',
      'efforts': ['none', 'high'],
    },
  ];
  Map<String, dynamic> selection = {'providerId': 'p', 'modelId': 'm'};
  final List<Map<String, dynamic>> calls = <Map<String, dynamic>>[];
  final List<String> nativeCalls = <String>[];
  final List<Map<String, dynamic>> renders = <Map<String, dynamic>>[];
  final List<String> nativeOrder = <String>[];
  Map<String, dynamic>? grantArgs;

  Map<String, dynamic> get scope => {'sessionId': session, 'runId': 'running', 'revision': 1};

  Future<Map<String, dynamic>> call(String method, [Map<String, dynamic>? body]) async {
    expect(method, 'skydive');
    final b = Map<String, dynamic>.from(body!);
    calls.add(b);
    final op = b['op'];
    if (op == 'open') {
      session = 'window-${++opens}';
      return {
        ...scope,
        'seq': ++seq,
        'binding': 'b1',
        'models': models,
        'selection': selection,
        'modelLabel': 'Fixture',
        'phase': 'ready',
        'activity': null,
        'caption': caption,
        'approval': approval,
        'issue': null,
        'pending': false,
        'closed': false,
      };
    }
    if (op == 'catalog') return {'binding': 'b1', 'models': models, 'selection': selection};
    if (op == 'configure') {
      selection = Map<String, dynamic>.from(b['selection'] as Map);
      return {
        'binding': 'b1',
        'models': models,
        'selection': selection,
        'closed': false,
        ...scope,
        'seq': ++seq,
        'caption': caption,
        'approval': approval,
      };
    }
    if (op == 'select') {
      selection = Map<String, dynamic>.from(b['selection'] as Map);
      return {
        ...scope,
        'seq': ++seq,
        'binding': 'b1',
        'models': models,
        'selection': selection,
        'phase': 'running',
        'activity': 'observe',
        'approval': approval,
        'caption': caption,
        'issue': null,
        'pending': false,
      };
    }
    if (op == 'check') return {'admitted': admitted, 'commandId': b['commandId'], ...scope, 'seq': ++seq};
    if (op == 'close') return {'closed': true};
    if (op == 'commit') {
      return {
        ...scope,
        'seq': ++seq,
        'phase': 'ready',
        'activity': null,
        'caption': caption,
        'approval': null,
        'issue': null,
        'pending': false,
        'closed': false,
      };
    }
    if (op == 'deny') {
      return {
        ...scope,
        'seq': ++seq,
        'binding': 'b1',
        'models': models,
        'selection': selection,
        'phase': 'ready',
        'activity': null,
        'caption': caption,
        'approval': null,
        'issue': null,
        'pending': false,
      };
    }
    return {
      ...scope,
      'seq': ++seq,
      'binding': 'b1',
      'models': models,
      'selection': selection,
      'phase': 'running',
      'activity': 'observe',
      'approval': approval,
      'caption': caption,
      'issue': null,
      'pending': false,
    };
  }

  Future<Object?> native(String method, Map<String, dynamic> data) async {
    nativeCalls.add(method);
    nativeOrder.add(method);
    if (method == 'render') renders.add(Map<String, dynamic>.from(data));
    if (method == 'target') {
      return {
        ...scope,
        'app': 'demo.target',
        'targetId': targetId,
        'pageId': pageId,
        'ready': ready,
      };
    }
    if (method == 'handoff') {
      return {'commandId': data['commandId'], 'status': status};
    }
    if (method == 'phoneApprove') {
      grantArgs = Map<String, dynamic>.from(data);
      return true;
    }
    if (method == 'phoneRevoke') {
      return true;
    }
    if (method == 'halt') {
      return {'commandId': data['commandId'], 'status': status};
    }
    return true;
  }
}

Future<void> _back(WidgetTester t) async {
  final button = find.byType(BackButton);
  expect(button, findsOneWidget);
  await t.tap(button);
  await t.pumpAndSettle();
}

Future<void> _reveal(WidgetTester t, Finder finder) async {
  if (finder.evaluate().isEmpty) {
    await t.scrollUntilVisible(finder, 120, scrollable: find.byType(Scrollable).first);
  }
  await t.ensureVisible(finder);
  await t.pumpAndSettle();
}

Future<void> _fireSkyEvent(WidgetTester t, Map<String, dynamic> event) async {
  final data = const StandardMethodCodec().encodeMethodCall(MethodCall('event', event));
  await t.binding.defaultBinaryMessenger.handlePlatformMessage('bunny/skydive', data, (ByteData? _) {});
}

void main() {
  testWidgets('drawer has a single Skydive entry and settings controls appear once in the Skydive pane', (t) async {
    final phone = _Phone();
    phone.install(t);
    final skyMethods = <MethodCall>[];
    final m = t.binding.defaultBinaryMessenger;
    m.setMockMethodCallHandler(_sky, (call) async {
      skyMethods.add(call);
      return true;
    });
    addTearDown(() => m.setMockMethodCallHandler(_sky, null));
    final client = FakeBunnyClient();
    client.handler = (action, body) async {
      if (action != 'skydive') return {'__handled__': false};
      final op = '${body?['op']}';
      if (op == 'open') {
        phone.opened = true;
        return {
          '__handled__': true,
          'sessionId': 'win-1',
          'runId': '',
          'revision': 1,
          'seq': 1,
          'binding': 'b1',
          'models': [
            {'providerId': 'p', 'modelId': 'm', 'label': 'Fixture', 'efforts': ['none', 'high']},
          ],
          'selection': {'providerId': 'p', 'modelId': 'm'},
          'phase': 'ready',
          'activity': null,
          'caption': null,
          'approval': null,
          'issue': null,
          'pending': false,
        };
      }
      if (op == 'close') return {'__handled__': true, 'closed': true};
      return {'__handled__': true, 'ok': true};
    };
    await t.pumpWidget(bunnyApp(BunnyHome(client: client, settings: await memorySettings())));
    await t.pumpAndSettle();
    final scaffold = t.state<ScaffoldState>(find.byType(Scaffold).first);
    if (scaffold.hasDrawer) scaffold.openDrawer();
    await t.pumpAndSettle();
    expect(find.byKey(const Key('bunny.drawer.skydive')), findsOneWidget);
    await t.tap(find.byKey(const Key('bunny.drawer.skydive')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('sky.launch.open')), findsOneWidget);
    expect(find.byKey(const Key('sky.launch.settings')), findsOneWidget);
    expect(phone.calls.where((c) => c.method == 'phoneEnable'), isEmpty);
    expect(phone.calls.where((c) => c.method == 'phonePointer'), isEmpty);
    await _reveal(t, find.byKey(const Key('sky.launch.settings')));
    await t.tap(find.byKey(const Key('sky.launch.settings')));
    await t.pumpAndSettle();
    for (final key in [
      'bunny.preferences.skydive',
      'sky.settings.model',
      'skydive.pointer.animation',
      'skydive.pointer.speed',
      'skydive.allowed',
      'phone.restrictions',
      'sky.ocr',
    ]) {
      expect(find.byKey(Key(key)), findsOneWidget, reason: 'unique control $key');
    }
    expect(find.byKey(const Key('bunny.settings.plugins')), findsNothing);
    await _back(t);
    await _reveal(t, find.byKey(const Key('sky.launch.open')));
    await t.tap(find.byKey(const Key('sky.launch.open')));
    await t.pumpAndSettle();
    final opens = client.calls.where((c) => c.$1 == 'skydive' && c.$2?['op'] == 'open').toList();
    expect(opens, isNotEmpty);
    expect(opens.first.$2, isNot(contains('selection')));
    expect(skyMethods.map((c) => c.method), containsAll(<String>['open', 'render']));
    final render = skyMethods.firstWhere((c) => c.method == 'render');
    final payload = Map<String, dynamic>.from(render.arguments as Map);
    expect(payload['draft'], isNull);
    expect((payload['models'] as List).length, 1);
    expect(payload['selection'], {'providerId': 'p', 'modelId': 'm'});
    expect(skyMethods.where((c) => c.method == 'prepareVoice'), isEmpty);
    expect(find.text('返回原窗口'), findsOneWidget);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('model and thinking dialog uses the live catalog and never fabricates options', (t) async {
    final s = _Server();
    s.models = const [];
    s.selection = const {};
    final controller = BunnySkydiveController(call: s.call, native: s.native, settings: s.native);
    addTearDown(controller.dispose);
    await t.pumpWidget(
      bunnyApp(
        Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              key: const Key('pick'),
              onPressed: () => showBunnySkydiveModel(context, controller),
              child: const Text('pick'),
            ),
          ),
        ),
      ),
    );
    await t.tap(find.byKey(const Key('pick')));
    await t.pumpAndSettle();
    expect(find.text('Skydive 模型'), findsOneWidget);
    expect(find.text('请先登录订阅或添加可用的模型供应商。'), findsOneWidget);
    expect(find.byType(ExpansionTile), findsNothing);
    expect(find.byType(ListTile), findsNothing);
    expect(s.calls.where((c) => c['op'] == 'open'), isEmpty);
    expect(s.nativeCalls, isEmpty);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('model effort selection sends exact effort and default omits it without opening overlay', (t) async {
    final s = _Server();
    s.models = [
      {'providerId': 'p', 'modelId': 'm', 'label': 'Fixture', 'efforts': ['max', 'high', 'low', 'none', 'default']},
      {'providerId': 'q', 'modelId': 'n', 'label': 'Other', 'efforts': []},
    ];
    s.selection = {'providerId': 'p', 'modelId': 'm', 'effort': 'high'};
    final controller = BunnySkydiveController(call: s.call, native: s.native, settings: s.native);
    addTearDown(controller.dispose);
    await t.pumpWidget(
      bunnyApp(
        Builder(
          builder: (context) => Scaffold(
            body: TextButton(
              key: const Key('pick'),
              onPressed: () => showBunnySkydiveModel(context, controller),
              child: const Text('pick'),
            ),
          ),
        ),
      ),
    );
    await t.tap(find.byKey(const Key('pick')));
    await t.pumpAndSettle();
    expect(find.text('Fixture'), findsOneWidget);
    expect(find.text('Other'), findsOneWidget);
    expect(find.text('默认思考设置'), findsOneWidget);
    expect(find.text('关闭思考'), findsOneWidget);
    expect(find.text('high'), findsOneWidget);
    await t.tap(find.text('关闭思考'));
    await t.pumpAndSettle();
    var configure = s.calls.lastWhere((c) => c['op'] == 'configure');
    expect(configure['binding'], 'b1');
    expect(configure['selection'], {'providerId': 'p', 'modelId': 'm', 'effort': 'none'});
    expect(s.nativeCalls, isEmpty);
    expect(s.calls.where((c) => c['op'] == 'open'), isEmpty);
    await t.tap(find.byKey(const Key('pick')));
    await t.pumpAndSettle();
    await t.tap(find.text('默认思考设置'));
    await t.pumpAndSettle();
    configure = s.calls.lastWhere((c) => c['op'] == 'configure');
    expect(configure['selection'].containsKey('effort'), isFalse);
    expect(configure['selection'], {'providerId': 'p', 'modelId': 'm'});
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('pointer animation and speed controls keep scoped values and disable speed when animation is off', (t) async {
    final phone = _Phone();
    phone.install(t);
    await t.pumpWidget(bunnyApp(const Scaffold(body: SingleChildScrollView(child: BunnyPluginsPage(embedded: true)))));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('skydive.pointer.animation')), findsOneWidget);
    expect(find.byKey(const Key('skydive.pointer.speed')), findsOneWidget);
    await t.ensureVisible(find.byKey(const Key('skydive.pointer.speed')));
    await t.tap(find.byKey(const Key('skydive.pointer.speed')));
    await t.pumpAndSettle();
    await t.tap(find.text('0.5×').last);
    await t.pumpAndSettle();
    var args = phone.calls.lastWhere((c) => c.method == 'phonePointer').arguments as Map;
    expect(args, {'animation': true, 'speed': 50});
    expect(phone.speed, 50);
    await t.tap(find.byKey(const Key('skydive.pointer.animation')));
    await t.pumpAndSettle();
    args = phone.calls.lastWhere((c) => c.method == 'phonePointer').arguments as Map;
    expect(args, {'animation': false, 'speed': 50});
    expect(phone.animation, isFalse);
    final dropdown = t.widget<DropdownButton<int>>(find.byKey(const Key('skydive.pointer.speed')));
    expect(dropdown.onChanged, isNull);
    final pointerCalls = phone.calls.where((c) => c.method == 'phonePointer').length;
    await t.tap(find.byKey(const Key('skydive.pointer.speed')));
    await t.pumpAndSettle();
    expect(phone.calls.where((c) => c.method == 'phonePointer').length, pointerCalls);
    await t.tap(find.byKey(const Key('skydive.pointer.animation')));
    await t.pumpAndSettle();
    await t.tap(find.byKey(const Key('skydive.pointer.speed')));
    await t.pumpAndSettle();
    await t.tap(find.text('1.5×').last);
    await t.pumpAndSettle();
    args = phone.calls.lastWhere((c) => c.method == 'phonePointer').arguments as Map;
    expect(args, {'animation': true, 'speed': 150});
    expect(phone.speed, 150);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('allowed app list groups selected first, searches by name and package, hides blocked and locked rows', (t) async {
    final phone = _Phone();
    phone.install(t);
    await t.pumpWidget(bunnyApp(const Scaffold(body: SingleChildScrollView(child: BunnyPluginsPage(embedded: true)))));
    await t.pumpAndSettle();
    await t.ensureVisible(find.byKey(const Key('skydive.allowed')));
    await t.tap(find.byKey(const Key('skydive.allowed')));
    await t.pumpAndSettle();
    expect(find.text('2 个已添加'), findsOneWidget);
    expect(find.text('1 个未添加'), findsOneWidget);
    expect(find.byKey(const Key('skydive.allow.com.demo.bank')), findsNothing);
    expect(find.byKey(const Key('skydive.allow.com.demo.locked')), findsNothing);
    expect(t.getTopLeft(find.text('2 个已添加')).dy, lessThan(t.getTopLeft(find.text('1 个未添加')).dy));
    final search = find.byType(TextField);
    expect(search, findsOneWidget);
    await t.enterText(search, '计算');
    await t.pumpAndSettle();
    expect(find.byKey(const Key('skydive.allow.com.demo.calc')), findsOneWidget);
    expect(find.byKey(const Key('skydive.allow.com.demo.notes')), findsNothing);
    expect(find.text('0 个已添加'), findsOneWidget);
    await t.enterText(search, 'CHAT');
    await t.pumpAndSettle();
    expect(find.byKey(const Key('skydive.allow.com.demo.chat')), findsOneWidget);
    expect(find.byKey(const Key('skydive.allow.com.demo.calc')), findsNothing);
    expect(find.text('1 个已添加'), findsOneWidget);
    expect(find.text('0 个未添加'), findsOneWidget);
    await t.enterText(search, '');
    await t.pumpAndSettle();
    await t.ensureVisible(find.byKey(const Key('skydive.allow.com.demo.calc')));
    await t.tap(find.byKey(const Key('skydive.allow.com.demo.calc')));
    await t.pumpAndSettle();
    final allow = phone.calls.lastWhere((c) => c.method == 'phoneAllow');
    expect(allow.arguments, {'app': 'com.demo.calc', 'allowed': true});
    expect(find.text('3 个已添加'), findsOneWidget);
    expect(find.text('0 个未添加'), findsOneWidget);
    await _back(t);
    await t.ensureVisible(find.byKey(const Key('skydive.allowed')));
    await t.tap(find.byKey(const Key('skydive.allowed')));
    await t.pumpAndSettle();
    await t.ensureVisible(find.byKey(const Key('skydive.allow.com.demo.calc')));
    await t.tap(find.byKey(const Key('skydive.allow.com.demo.calc')));
    await t.pumpAndSettle();
    expect(find.text('2 个已添加'), findsOneWidget);
    expect(find.text('1 个未添加'), findsOneWidget);
    await _back(t);
    await t.ensureVisible(find.byKey(const Key('phone.restrictions')));
    await t.tap(find.byKey(const Key('phone.restrictions')));
    await t.pumpAndSettle();
    expect(find.byKey(const Key('phone.locked.com.demo.locked')), findsOneWidget);
    expect(find.byKey(const Key('phone.block.com.demo.bank')), findsOneWidget);
    expect(find.byKey(const Key('phone.block.com.demo.calc')), findsOneWidget);
    await t.enterText(find.byKey(const Key('phone.block.search')), 'BANK');
    await t.pumpAndSettle();
    expect(find.byKey(const Key('phone.block.com.demo.bank')), findsOneWidget);
    expect(find.byKey(const Key('phone.block.com.demo.calc')), findsNothing);
    await t.tap(find.byKey(const Key('phone.block.com.demo.bank')));
    await t.pumpAndSettle();
    expect(phone.calls.where((c) => c.method == 'phoneBlock'), isNotEmpty);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('narrow, landscape, large text, keyboard and top insets keep launch controls reachable', (t) async {
    final scenarios = <Map<String, Object>>[
      {'name': 'narrow', 'size': const Size(240, 420), 'scale': 1.0, 'top': 24.0, 'keyboard': 0.0},
      {'name': 'landscape-keyboard', 'size': const Size(640, 300), 'scale': 1.0, 'top': 0.0, 'keyboard': 150.0},
      {'name': 'large-text-top', 'size': const Size(320, 480), 'scale': 2.0, 'top': 48.0, 'keyboard': 0.0},
      {'name': 'small-landscape-all', 'size': const Size(480, 280), 'scale': 1.5, 'top': 32.0, 'keyboard': 100.0},
    ];
    for (final sc in scenarios) {
      final phone = _Phone();
      phone.install(t);
      _view(t, size: sc['size'] as Size, scale: sc['scale'] as double, top: sc['top'] as double, keyboard: sc['keyboard'] as double);
      final tapped = <String>[];
      await t.pumpWidget(bunnyApp(BunnySkyLaunch(open: () async { tapped.add('open'); }, settings: (_) async { tapped.add('settings'); })));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull, reason: '${sc['name']} launch overflow');
      await _reveal(t, find.byKey(const Key('sky.launch.open')));
      await t.tap(find.byKey(const Key('sky.launch.open')));
      await t.pumpAndSettle();
      expect(tapped, contains('open'), reason: '${sc['name']} open');
      await _reveal(t, find.byKey(const Key('sky.launch.settings')));
      await t.tap(find.byKey(const Key('sky.launch.settings')));
      await t.pumpAndSettle();
      expect(tapped.last, 'settings', reason: '${sc['name']} settings');
      expect(t.takeException(), isNull, reason: '${sc['name']} interaction overflow');
      await t.pumpWidget(const SizedBox());
      await t.pump();
    }
  });

  testWidgets('narrow landscape large-text settings keep plugin controls reachable through scroll', (t) async {
    final phone = _Phone();
    phone.install(t);
    _view(t, size: const Size(300, 240), scale: 1.8, top: 36, keyboard: 0);
    await t.pumpWidget(bunnyApp(const Scaffold(body: SafeArea(child: SingleChildScrollView(child: BunnyPluginsPage(embedded: true))))));
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
    for (final key in ['skydive.pointer.animation', 'skydive.allowed', 'phone.restrictions', 'sky.ocr']) {
      await t.ensureVisible(find.byKey(Key(key)));
      await t.tap(find.byKey(Key(key)));
      await t.pumpAndSettle();
      if (key == 'skydive.allowed' || key == 'phone.restrictions') {
        expect(t.takeException(), isNull, reason: '$key page overflow');
        if (key == 'skydive.allowed') {
          // Search field lives inside the scroll view; IME must not hide the list.
          t.view.viewInsets = const FakeViewPadding(bottom: 80);
          await t.pumpAndSettle();
          await t.enterText(find.byType(TextField), 'calc');
          await t.pumpAndSettle();
          expect(t.takeException(), isNull, reason: 'allowed app search above keyboard');
          await t.scrollUntilVisible(
            find.byKey(const Key('skydive.allow.com.demo.calc')),
            80,
            scrollable: find.byType(Scrollable).first,
          );
          expect(find.byKey(const Key('skydive.allow.com.demo.calc')), findsOneWidget);
          t.view.viewInsets = const FakeViewPadding(bottom: 0);
          await t.pumpAndSettle();
        }
        await _back(t);
      }
    }
    expect(t.takeException(), isNull);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('blocked apps search remains usable with keyboard on short landscape large text', (t) async {
    final phone = _Phone();
    phone.install(t);
    _view(t, size: const Size(300, 240), scale: 1.8, top: 36, keyboard: 0);
    await t.pumpWidget(bunnyApp(const Scaffold(body: SafeArea(child: SingleChildScrollView(child: BunnyPluginsPage(embedded: true))))));
    await t.pumpAndSettle();
    await t.ensureVisible(find.byKey(const Key('phone.restrictions')));
    await t.tap(find.byKey(const Key('phone.restrictions')));
    await t.pumpAndSettle();
    expect(t.takeException(), isNull);
    // Opening the keyboard on the search field leaves 68dp of body height.
    t.view.viewInsets = const FakeViewPadding(bottom: 80);
    await t.pumpAndSettle();
    await t.enterText(find.byKey(const Key('phone.block.search')), 'bank');
    await t.pumpAndSettle();
    expect(t.takeException(), isNull, reason: 'blocked apps search must not overflow the body when IME opens');
    expect(find.byKey(const Key('phone.block.com.demo.bank')), findsOneWidget);
    await t.pumpWidget(const SizedBox());
  });

  testWidgets('controller idle for 60 virtual seconds and 30 open-close cycles make bounded host calls with no scheduled frames', (t) async {
    final s = _Server();
    final controller = BunnySkydiveController(call: s.call, native: s.native, settings: s.native);
    await controller.open();
    final serverAfterOpen = s.calls.length;
    final nativeAfterOpen = s.nativeCalls.length;
    expect(s.calls.where((c) => c['op'] == 'open').length, 1);
    expect(s.nativeCalls, ['open', 'render']);
    await t.pump(const Duration(seconds: 60));
    expect(s.calls.length, serverAfterOpen, reason: 'no host poll while idle');
    expect(s.nativeCalls.length, nativeAfterOpen, reason: 'no native calls while idle');
    expect(t.binding.hasScheduledFrame, isFalse);
    await controller.close();
    final baselineServer = s.calls.length;
    final baselineNative = s.nativeCalls.length;
    for (var i = 0; i < 30; i++) {
      await controller.open();
      await t.pump();
      await controller.close();
      await t.pump();
    }
    expect(s.calls.length - baselineServer, 60, reason: 'one server open + close per cycle');
    expect(s.calls.skip(baselineServer).where((c) => c['op'] == 'open').length, 30);
    expect(s.calls.skip(baselineServer).where((c) => c['op'] == 'close').length, 30);
    expect(s.nativeCalls.length - baselineNative, 90, reason: 'open + render + close per cycle');
    expect(s.nativeCalls.skip(baselineNative).where((c) => c == 'open').length, 30);
    expect(s.nativeCalls.skip(baselineNative).where((c) => c == 'render').length, 30);
    expect(s.nativeCalls.skip(baselineNative).where((c) => c == 'close').length, 30);
    expect(t.binding.hasScheduledFrame, isFalse);
    expect(await controller.event({'sessionId': 'window-30', 'type': 'submit', 'text': 'late'}), isFalse);
    controller.dispose();
    await t.pump();
  });

  testWidgets('real channel handler rotates owner, processes events and clears on dispose', (t) async {
    final s = _Server();
    final nativeLog = <MethodCall>[];
    final m = t.binding.defaultBinaryMessenger;
    m.setMockMethodCallHandler(_sky, (call) async {
      nativeLog.add(call);
      final args = call.arguments is Map ? Map<String, dynamic>.from(call.arguments as Map) : <String, dynamic>{};
      if (call.method == 'target') {
        return {
          'ready': s.ready,
          'sessionId': args['sessionId'],
          'runId': args['runId'],
          'revision': args['revision'],
          'app': 'demo.target',
          'targetId': s.targetId,
          'pageId': s.pageId,
        };
      }
      if (call.method == 'halt') return {'commandId': args['commandId'], 'status': s.status};
      return true;
    });
    addTearDown(() => m.setMockMethodCallHandler(_sky, null));
    final first = BunnySkydiveController(call: s.call);
    await first.open();
    expect(nativeLog.map((c) => c.method), containsAll(<String>['open', 'render']));
    await _fireSkyEvent(t, {
      'sessionId': s.session,
      'runId': 'running',
      'revision': 1,
      'type': 'submit',
      'commandId': 'cmd-1',
      'text': 'hello',
    });
    await t.pump();
    expect(s.calls.where((c) => c['op'] == 'input').length, 1);
    expect(s.calls.lastWhere((c) => c['op'] == 'input')['text'], 'hello');
    final firstSession = s.session;
    final second = BunnySkydiveController(call: s.call);
    await second.open();
    expect(s.session, isNot(firstSession));
    final inputsBefore = s.calls.where((c) => c['op'] == 'input').length;
    await _fireSkyEvent(t, {
      'sessionId': firstSession,
      'runId': 'running',
      'revision': 1,
      'type': 'submit',
      'commandId': 'old-cmd',
      'text': 'must-not-send',
    });
    await t.pump();
    expect(s.calls.where((c) => c['op'] == 'input').length, inputsBefore);
    first.dispose();
    await t.pump();
    await _fireSkyEvent(t, {
      'sessionId': s.session,
      'runId': 'running',
      'revision': 1,
      'type': 'submit',
      'commandId': 'cmd-2',
      'text': 'still-works',
    });
    await t.pump();
    expect(s.calls.where((c) => c['op'] == 'input').length, inputsBefore + 1);
    second.dispose();
    await t.pump();
    final afterDispose = s.calls.length;
    await _fireSkyEvent(t, {
      'sessionId': s.session,
      'runId': 'running',
      'revision': 1,
      'type': 'submit',
      'commandId': 'cmd-3',
      'text': 'dropped',
    });
    await t.pump();
    expect(s.calls.length, afterDispose);
  });

  testWidgets('focus not restored rejects submit, keeps draft ownership and closes without host input', (t) async {
    final s = _Server()..ready = false;
    final controller = BunnySkydiveController(call: s.call, native: s.native, settings: s.native);
    await controller.open();
    final ok = await controller.event({
      ...s.scope,
      'type': 'submit',
      'commandId': 'focus-lost',
      'text': 'draft stays native',
    });
    expect(ok, isFalse);
    expect(s.calls.where((c) => c['op'] == 'input'), isEmpty);
    expect(s.calls.where((c) => c['op'] == 'close').length, 1);
    expect(s.nativeCalls.where((c) => c == 'close').length, 1);
    expect(s.renders.every((r) => r['draft'] == null), isTrue);
    controller.dispose();
  });

  testWidgets('approval, stop, continue and close events preserve exact grant scope and order', (t) async {
    final s = _Server();
    s.approval = {
      'commandId': 'grant-1',
      'targetId': 'target-1',
      'op': 'phone_flow',
      'read': false,
      'nextRunId': 'next-run',
      'pageId': 'page-1',
      'requestId': 'perm_fixture1',
      'question': 'Phone Use · demo.target · observe\nfixture',
    };
    final controller = BunnySkydiveController(call: s.call, native: s.native, settings: s.native);
    await controller.open();
    expect(s.renders.last['approval'], isNotNull);
    expect(s.renders.last['draft'], isNull);
    expect(s.nativeCalls, isNot(contains('handoff')));
    expect(s.nativeCalls, isNot(contains('phoneApprove')));
    expect(await controller.event({...s.scope, 'type': 'approve', 'commandId': 'grant-1'}), isTrue);
    expect(s.nativeOrder, containsAllInOrder(<String>['target', 'handoff', 'target', 'phoneApprove', 'phoneRevoke']));
    expect(s.grantArgs, isNotNull);
    expect(s.grantArgs!['overlaySession'], s.session);
    expect(s.grantArgs!['runId'], 'running');
    expect(s.grantArgs!['revision'], 1);
    expect(s.grantArgs!['commandId'], 'grant-1');
    expect(s.grantArgs!['id'], 'perm_fixture1');
    expect(s.grantArgs!['question'], s.approval!['question']);
    expect(s.grantArgs!['targetId'], 'target-1');
    expect(s.grantArgs!['pageId'], 'page-1');
    final commit = s.calls.lastWhere((c) => c['op'] == 'commit');
    expect(commit['status'], 'stopped');
    expect(commit['commandId'], 'grant-1');
    // pause/cancel control offers use halt and never request a phone grant.
    s.approval = {
      'commandId': 'ctl-1',
      'targetId': 'target-1',
      'op': 'pause',
      'read': false,
      'nextRunId': 'running',
      'pageId': 'page-1',
      'requestId': 'perm_never',
      'question': 'Phone Use · demo.target · observe\nfixture',
    };
    final approvalsBeforeControl = s.nativeCalls.where((c) => c == 'phoneApprove').length;
    await controller.event({...s.scope, 'type': 'pause', 'status': 'stopped'});
    await controller.event({...s.scope, 'type': 'approve', 'commandId': 'ctl-1'});
    expect(s.nativeCalls, contains('halt'));
    expect(s.nativeCalls.where((c) => c == 'phoneApprove').length, approvalsBeforeControl);
    expect(s.calls.lastWhere((c) => c['op'] == 'commit')['status'], 'stopped');
    // stop and resume events
    await controller.event({...s.scope, 'type': 'pause', 'status': 'stopped'});
    expect(s.calls.lastWhere((c) => c['op'] == 'pause')['status'], 'stopped');
    await controller.event({...s.scope, 'type': 'cancel', 'status': 'stopped'});
    expect(s.calls.lastWhere((c) => c['op'] == 'cancel')['status'], 'stopped');
    s.ready = true;
    await controller.event({...s.scope, 'type': 'resume'});
    final resume = s.calls.lastWhere((c) => c['op'] == 'resume');
    expect(resume['targetId'], 'target-1');
    expect(resume['pageId'], 'page-1');
    expect(resume['order'], isA<int>());
    // terminal events close native and host and clear the session
    expect(await controller.event({...s.scope, 'type': 'targetLost'}), isTrue);
    expect(s.nativeCalls.where((c) => c == 'close').length, 1);
    expect(s.calls.where((c) => c['op'] == 'close').length, 1);
    expect(await controller.event({...s.scope, 'type': 'submit', 'text': 'after close'}), isFalse);
    controller.dispose();
  });

  testWidgets('approval page change reobserves, stale check and deny never grant, resume blocked when focus lost', (t) async {
    final s = _Server();
    s.approval = {
      'commandId': 'grant-2',
      'targetId': 'target-1',
      'op': 'phone_flow',
      'read': false,
      'nextRunId': 'next-2',
      'pageId': 'page-1',
      'requestId': 'perm_fixture2',
      'question': 'Phone Use · demo.target · observe\nfixture',
    };
    final controller = BunnySkydiveController(call: s.call, native: s.native, settings: s.native);
    await controller.open();
    s.pageId = 'page-2';
    s.nativeOrder.clear();
    await controller.event({...s.scope, 'type': 'approve', 'commandId': 'grant-2'});
    expect(s.calls.last['op'], 'reobserve');
    expect(s.calls.last['pageId'], 'page-2');
    expect(s.nativeOrder, isNot(contains('handoff')));
    expect(s.nativeOrder, isNot(contains('phoneApprove')));
    // admitted=false check path with a fresh offer and command id
    s.pageId = 'page-1';
    s.admitted = false;
    s.approval = {
      'commandId': 'grant-2b',
      'targetId': 'target-1',
      'op': 'phone_flow',
      'read': false,
      'nextRunId': 'next-2b',
      'pageId': 'page-1',
      'requestId': 'perm_fixture2b',
      'question': 'Phone Use · demo.target · observe\nfixture',
    };
    await controller.event({...s.scope, 'type': 'submit', 'commandId': 'draft-2b', 'text': 'look'});
    s.nativeOrder.clear();
    await controller.event({...s.scope, 'type': 'approve', 'commandId': 'grant-2b'});
    expect(s.calls.last['op'], 'check');
    expect(s.nativeOrder, isNot(contains('handoff')));
    expect(s.nativeOrder, isNot(contains('phoneApprove')));
    // deny path
    s.approval = {
      'commandId': 'grant-3',
      'targetId': 'target-1',
      'op': 'phone_flow',
      'read': false,
      'nextRunId': 'next-3',
      'pageId': 'page-1',
      'requestId': 'perm_fixture3',
      'question': 'Phone Use · demo.target · observe\nfixture',
    };
    await controller.event({...s.scope, 'type': 'submit', 'commandId': 'draft-cmd', 'text': 'look'});
    await controller.event({...s.scope, 'type': 'deny', 'commandId': 'grant-3'});
    expect(s.calls.last['op'], 'deny');
    expect(s.nativeCalls, isNot(contains('phoneApprove')));
    // resume with lost target must not issue a resume RPC
    s.ready = false;
    final before = s.calls.length;
    expect(await controller.event({...s.scope, 'type': 'resume'}), isFalse);
    expect(s.calls.skip(before).where((c) => c['op'] == 'resume'), isEmpty);
    controller.dispose();
  });

  testWidgets('caption passes only five visible fields, clears on null, preserves waiting and keeps draft null', (t) async {
    final s = _Server();
    final controller = BunnySkydiveController(call: s.call, native: s.native, settings: s.native);
    await controller.open();
    s.caption = {
      'replyId': 'reply-a',
      'seq': 1,
      'text': '黑底白字字幕',
      'final': false,
      'waitingForUser': true,
      'thinking': 'private-reasoning',
      'toolArgs': {'secret': true},
    };
    await controller.event({...s.scope, 'type': 'select', 'selection': {'providerId': 'p', 'modelId': 'm', 'effort': 'high'}});
    var render = s.renders.last;
    expect(render['draft'], isNull);
    final cap = Map<String, dynamic>.from(render['caption'] as Map);
    expect(cap.keys.toSet(), {'replyId', 'seq', 'text', 'final', 'waitingForUser'});
    expect(cap['text'], '黑底白字字幕');
    expect(cap['waitingForUser'], isTrue);
    expect(cap.containsKey('thinking'), isFalse);
    expect(render['selection'], {'providerId': 'p', 'modelId': 'm', 'effort': 'high'});
    expect(s.renders.every((r) => r['draft'] == null), isTrue);
    // stale same-sequence caption is ignored, omitted field preserves previous
    s.caption = {'replyId': 'reply-a', 'seq': 1, 'text': 'STALE', 'final': true, 'waitingForUser': false};
    await controller.event({...s.scope, 'type': 'submit', 'commandId': 'c2', 'text': 'x'});
    render = s.renders.last;
    expect((render['caption'] as Map)['text'], '黑底白字字幕');
    s.caption = null;
    await controller.event({...s.scope, 'type': 'submit', 'commandId': 'c3', 'text': 'y'});
    expect(s.renders.last['caption'], isNull);
    controller.dispose();
  });
}
