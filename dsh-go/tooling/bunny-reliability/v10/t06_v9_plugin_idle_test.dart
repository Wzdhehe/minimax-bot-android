// SPDX-License-Identifier: AGPL-3.0-only
// Independent V10/V9 acceptance: plugin/market/MCP idle counts, debounce/account timers and cleanup after exit.
import 'dart:async';

import 'package:dsh_app/bunny/plugin_compat/market_page.dart';
import 'package:dsh_app/bunny/plugin_compat/mcp_page.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_pages.dart';
import 'package:dsh_app/bunny/plugin_compat/plugins_page.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../app/test/bots/bunny_test_support.dart';
import '../../../app/test/support/test_fonts.dart';
import 'mobile_backend.dart';

class _Frames extends AutomatedTestWidgetsFlutterBinding {
  int requests = 0;
  @override
  void scheduleFrame() {
    final pending = hasScheduledFrame;
    super.scheduleFrame();
    if (!pending && hasScheduledFrame) requests++;
  }
}

Map<String, dynamic> rawPlugin(String name, {String version = '1.0.0'}) => {
      'name': name,
      'version': version,
      'display_name': name,
      'author': 'syn',
      'description': '说明',
      'capabilities': const {'skill_count': 1},
    };

Future<void> idleFor(WidgetTester t, _Frames frames, int seconds, void Function() check) async {
  await t.pump();
  final start = frames.requests;
  for (int i = 0; i < seconds * 5; i++) {
    expect(t.binding.hasScheduledFrame, isFalse);
    await t.pump(const Duration(milliseconds: 200));
    check();
  }
  expect(frames.requests - start, 0);
}

void main() {
  final frames = _Frames();
  setUpAll(() async => loadTestFonts());

  testWidgets('T06 market, installed plugins and MCP pages stay idle for 120s and leave no timers', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 800);
    addTearDown(t.view.reset);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    addTearDown(() => t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed));

    // Market page: 30 rows, no refresh while visible or after disposal.
    final market = MobileBackend()..signedIn = false;
    market.catalogPages = {
      '': {
        'plugins': [for (int i = 0; i < 30; i++) rawPlugin('p$i')],
        'has_more': false,
      },
    };
    market.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyMarketPage(admin: market.admin())));
    await t.pumpAndSettle();
    expect(market.catalogReads, 1);
    final marketCalls = market.pluginCalls.length;
    final marketStart = frames.requests;
    for (int i = 0; i < 600; i++) {
      expect(t.binding.hasScheduledFrame, isFalse);
      await t.pump(const Duration(milliseconds: 200));
    }
    debugPrint('V10-review T06 market idle120s frames=${frames.requests - marketStart} reads=${market.catalogReads - 1} pluginCalls=${market.pluginCalls.length - marketCalls}');
    expect(frames.requests - marketStart, 0);
    expect(market.catalogReads, 1);
    expect(market.pluginCalls.length, marketCalls);
    await t.pumpWidget(const SizedBox());
    final marketAfter = frames.requests;
    final readsAfterDispose = market.catalogReads;
    final callsAfterDispose = market.pluginCalls.length;
    await idleFor(t, frames, 30, () {
      expect(market.catalogReads, readsAfterDispose);
      expect(market.pluginCalls.length, callsAfterDispose);
    });
    expect(frames.requests, marketAfter);

    // Installed plugins page: 5 installed rows, idle and then dispose.
    final installed = MobileBackend();
    for (int i = 0; i < 5; i++) {
      installed.installed['plugin:p$i'] = {
        'name': 'p$i', 'title': 'P$i', 'description': 'desc', 'version': '1.0.0',
        'source': 'local', 'enabled': i.isEven, 'revision': 'rev$i',
        'skills': ['p$i:skill'], 'servers': [], 'unsupported': [], 'scriptCount': 1,
      };
    }
    installed.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyPluginsPage(admin: installed.admin())));
    await t.pumpAndSettle();
    final installedCalls = installed.pluginCalls.length;
    final installedStart = frames.requests;
    for (int i = 0; i < 600; i++) {
      expect(t.binding.hasScheduledFrame, isFalse);
      await t.pump(const Duration(milliseconds: 200));
    }
    debugPrint('V10-review T06 plugins idle120s frames=${frames.requests - installedStart} pluginCalls=${installed.pluginCalls.length - installedCalls}');
    expect(frames.requests - installedStart, 0);
    expect(installed.pluginCalls.length, installedCalls);
    await t.pumpWidget(const SizedBox());
    final installedAfter = installed.pluginCalls.length;
    await idleFor(t, frames, 30, () => expect(installed.pluginCalls.length, installedAfter));

    // MCP page: idle foreground, resume reload once, covered resume does not reload, dispose removes observer.
    final mcp = MobileBackend();
    mcp.services = [
      {
        'id': 'demo', 'url': 'https://mcp.example/mcp', 'transport': 'streamable-http',
        'generation': 'g1', 'enabled': true, 'requiresLogin': true, 'connected': false,
        'canRefresh': false, 'canRevoke': false, 'pending': false, 'state': 'login_required',
      },
    ];
    mcp.sources = [
      {'id': 'plug.remote', 'plugin': 'plug', 'revision': 'r1', 'url': 'https://plug.example/mcp', 'transport': 'http'},
    ];
    mcp.installChannelMocks();
    await t.pumpWidget(bunnyApp(Scaffold(body: MobileMcpPage(admin: mcp.admin()))));
    await t.pumpAndSettle();
    final initialMcp = mcp.mcpCalls.length, initialSources = mcp.pluginCalls.length;
    expect(initialMcp, 1);
    expect(initialSources, 1);
    final mcpStart = frames.requests;
    for (int i = 0; i < 600; i++) {
      expect(t.binding.hasScheduledFrame, isFalse);
      await t.pump(const Duration(milliseconds: 200));
    }
    debugPrint('V10-review T06 mcp idle120s frames=${frames.requests - mcpStart} mcpCalls=${mcp.mcpCalls.length - initialMcp} sources=${mcp.pluginCalls.length - initialSources}');
    expect(frames.requests - mcpStart, 0);
    expect(mcp.mcpCalls.length, initialMcp);
    expect(mcp.pluginCalls.length, initialSources);

    // Background/resume while visible triggers exactly one reload.
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pumpAndSettle();
    expect(mcp.mcpCalls.length, initialMcp + 1);
    expect(mcp.pluginCalls.length, initialSources + 1);
    await idleFor(t, frames, 20, () {
      expect(mcp.mcpCalls.length, initialMcp + 1);
      expect(mcp.pluginCalls.length, initialSources + 1);
    });

    // Covered resume must not reload; popping back does not reload either.
    final nav = Navigator.of(t.element(find.byType(MobileMcpPage)));
    nav.push(MaterialPageRoute(builder: (_) => const Scaffold(body: Text('cover'))));
    await t.pumpAndSettle();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pumpAndSettle();
    expect(mcp.mcpCalls.length, initialMcp + 1);
    expect(mcp.pluginCalls.length, initialSources + 1);
    nav.pop();
    await t.pumpAndSettle();
    expect(mcp.mcpCalls.length, initialMcp + 1);
    expect(mcp.pluginCalls.length, initialSources + 1);

    // Dispose while lifecycle changes: observer removed, no calls, no timers.
    await t.pumpWidget(const SizedBox());
    final afterDisposeCalls = mcp.mcpCalls.length;
    final afterDisposeSources = mcp.pluginCalls.length;
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pump();
    await idleFor(t, frames, 30, () {
      expect(mcp.mcpCalls.length, afterDisposeCalls);
      expect(mcp.pluginCalls.length, afterDisposeSources);
    });
    addTearDown(() => t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed));
  });

  testWidgets('T06 market debounce is cancelled on dispose and tab switch, and fires once while visible', (t) async {
    t.view.devicePixelRatio = 1;
    t.view.physicalSize = const Size(420, 700);
    addTearDown(t.view.reset);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    addTearDown(() => t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed));

    // Disposing with a pending search debounce must cancel the timer.
    final a = MobileBackend()..signedIn = false;
    a.catalogPages = {
      '': {
        'plugins': [for (int i = 0; i < 20; i++) rawPlugin('a$i')],
        'has_more': true,
        'next_cursor': 'p2',
      },
      'p2': {
        'plugins': [rawPlugin('b0')],
        'has_more': false,
      },
    };
    a.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyMarketPage(admin: a.admin())));
    await t.pumpAndSettle();
    expect(a.catalogReads, 1);
    await t.enterText(find.byType(TextField).first, 'alpha');
    await t.pump();
    await t.pumpWidget(const SizedBox());
    final framesAfterDispose = frames.requests;
    await t.pump(const Duration(seconds: 5));
    expect(a.catalogReads, 1, reason: 'disposed debounce timer must not load another page');
    expect(frames.requests, framesAfterDispose);
    debugPrint('V10-review T06 debounce dispose reads=${a.catalogReads} frames=${frames.requests - framesAfterDispose}');

    // Tab switch: no load may fire while the tab is hidden.
    final b = MobileBackend()..signedIn = false;
    b.catalogPages = {
      '': {
        'plugins': [for (int i = 0; i < 20; i++) rawPlugin('c$i')],
        'has_more': true,
        'next_cursor': 'p2',
      },
      'p2': {
        'plugins': [rawPlugin('d0')],
        'has_more': false,
      },
    };
    b.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyMarketPage(admin: b.admin(), skills: (_) => const Text('skills-page'))));
    await t.pumpAndSettle();
    expect(b.catalogReads, 1);
    await t.enterText(find.byType(TextField).first, 'alpha');
    await t.pump();
    await t.tap(find.text('Skills').first);
    await t.pump();
    await t.pump(const Duration(seconds: 2));
    expect(b.catalogReads, 1, reason: 'no hidden page load while another tab is active');
    expect(find.text('skills-page'), findsOneWidget);
    await t.tap(find.text('发现').first);
    await t.pumpAndSettle();
    // Returning with an active keyword searches the next page once (not the old timer).
    expect(b.catalogReads, 2);
    await t.pump(const Duration(seconds: 3));
    expect(b.catalogReads, 2);
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 2));

    // While visible, the debounce fires once after 300ms and never repeats while idle.
    final c = MobileBackend()..signedIn = false;
    c.catalogPages = {
      '': {
        'plugins': [for (int i = 0; i < 20; i++) rawPlugin('e$i')],
        'has_more': true,
        'next_cursor': 'p2',
      },
      'p2': {
        'plugins': [rawPlugin('f0')],
        'has_more': false,
      },
    };
    c.installChannelMocks();
    await t.pumpWidget(bunnyApp(BunnyMarketPage(admin: c.admin())));
    await t.pumpAndSettle();
    expect(c.catalogReads, 1);
    await t.enterText(find.byType(TextField).first, 'beta');
    await t.pump(const Duration(milliseconds: 290));
    expect(c.catalogReads, 1);
    await t.pump(const Duration(milliseconds: 20));
    await t.pumpAndSettle();
    expect(c.catalogReads, 2, reason: 'debounce triggers exactly one next-page load');
    // Drop field focus so the cursor blink animation does not count as app work.
    FocusManager.instance.primaryFocus?.unfocus();
    await t.pumpAndSettle();
    final idleFrames = frames.requests;
    for (int i = 0; i < 100; i++) {
      await t.pump(const Duration(milliseconds: 200));
    }
    expect(c.catalogReads, 2);
    expect(frames.requests, idleFrames);
    debugPrint('V10-review T06 debounce visible reads=${c.catalogReads} frames=${frames.requests - idleFrames}');
    await t.pumpWidget(const SizedBox());
    await t.pump(const Duration(seconds: 2));
  });

  testWidgets('T06 pending account polling stops when covered, resumes once visible and cancels cleanly on dispose', (t) async {
    const channel = MethodChannel('minimax/bot-settings');
    final messenger = TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    final calls = <String>[];
    String? cancelOwner;
    int polls = 0;
    messenger.setMockMethodCallHandler(channel, (call) async {
      if (call.method != 'bunnyAccount') return null;
      final args = Map<String, dynamic>.from(call.arguments as Map);
      final op = '${args['op']}';
      calls.add(op);
      switch (op) {
        case 'status':
          return {
            'authenticated': false,
            'pending': true,
            'epoch': 1,
            'userCode': 'CODE-1234',
            'expiresAt': DateTime.now().millisecondsSinceEpoch + 600000,
          };
        case 'poll':
          polls++;
          return {
            'authenticated': false,
            'pending': true,
            'epoch': 1,
            'userCode': 'CODE-1234',
            'expiresAt': DateTime.now().millisecondsSinceEpoch + 600000,
          };
        case 'cancel':
          cancelOwner = args['owner'] as String?;
          return {'ok': true};
        default:
          return {'authenticated': false};
      }
    });
    addTearDown(() async {
      messenger.setMockMethodCallHandler(channel, null);
      t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    });

    await t.pumpWidget(bunnyApp(const MobileAccountPage()));
    await t.pumpAndSettle();
    expect(calls, ['status']);
    await t.pump(const Duration(milliseconds: 2100));
    await t.pump();
    expect(polls, 1);
    expect(calls.where((c) => c == 'poll').length, 1);

    // Cover the account page before the next 2s poll: no poll may run while covered.
    final nav = Navigator.of(t.element(find.byType(MobileAccountPage)));
    nav.push(MaterialPageRoute(builder: (_) => const Scaffold(body: Text('cover'))));
    await t.pumpAndSettle();
    final pollsBeforeCover = polls;
    for (int i = 0; i < 30; i++) {
      await t.pump(const Duration(milliseconds: 200));
    }
    debugPrint('V10-review T06 account covered polls=${polls - pollsBeforeCover} calls=${calls.join(',')}');
    expect(polls, pollsBeforeCover, reason: 'covered account page must not poll');
    expect(calls.where((c) => c == 'poll').length, pollsBeforeCover);

    // Return to the page: a fresh timer resumes polling once.
    nav.pop();
    await t.pumpAndSettle();
    await t.pump(const Duration(milliseconds: 2100));
    await t.pump();
    expect(polls, pollsBeforeCover + 1);

    // Dispose while still pending: timer canceled, single cancel request, no further polls.
    await t.pumpWidget(const SizedBox());
    await t.pump();
    final afterDispose = List<String>.from(calls);
    expect(afterDispose.where((c) => c == 'cancel').length, 1);
    expect(afterDispose.where((c) => c == 'poll').length, polls);
    expect(cancelOwner, null);
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.paused);
    await t.pump();
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await t.pump();
    final framesAfter = frames.requests;
    await t.pump(const Duration(seconds: 10));
    expect(calls, afterDispose, reason: 'disposed account page must not poll or cancel again');
    debugPrint('V10-review T06 account dispose calls=${calls.join(',')} polls=$polls frames=${frames.requests - framesAfter}');
    expect(frames.requests - framesAfter, 0);
  });
}
