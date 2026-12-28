// SPDX-License-Identifier: AGPL-3.0-only
// Independent V11 regression: MCP state copy refinement with old-host fallback.
import 'package:dsh_app/bunny/plugin_compat/mcp_page.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../app/test/support/test_fonts.dart';

void main() {
  setUpAll(() async => loadTestFonts());

  testWidgets('P3 MCP state copy distinguishes rejected/expired/unconnected/disabled and keeps actions + legacy fallback', (t) async {
    t.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    t.view.physicalSize = const Size(600, 4200);
    t.view.devicePixelRatio = 1;
    addTearDown(t.view.reset);
    const channel = MethodChannel('minimax/bot-settings');
    final messenger = t.binding.defaultBinaryMessenger;
    final calls = <Map<String, dynamic>>[];
    Map<String, dynamic> row(String id, Map<String, dynamic> fields) => {
      'id': id,
      'url': 'https://' + id + '.example/mcp',
      'transport': 'streamable-http',
      'generation': 'g1',
      ...fields,
    };
    final services = [
      row('off', {'enabled': false, 'requiresLogin': true, 'connected': false, 'state': 'disabled'}),
      row('configured', {'enabled': true, 'requiresLogin': false, 'connected': false, 'state': 'configured'}),
      row('authorizing', {'enabled': true, 'requiresLogin': true, 'connected': false, 'pending': true, 'state': 'authorizing'}),
      row('rejected', {'enabled': true, 'requiresLogin': true, 'connected': false, 'pending': false, 'canRevoke': true, 'state': 'authorization_rejected'}),
      row('auth-expired', {'enabled': true, 'requiresLogin': true, 'connected': false, 'pending': false, 'state': 'authorization_expired'}),
      row('never', {'enabled': true, 'requiresLogin': true, 'connected': false, 'pending': false, 'state': 'login_required'}),
      row('authorized', {'enabled': true, 'requiresLogin': true, 'connected': true, 'canRefresh': true, 'canRevoke': true, 'state': 'authorized'}),
      row('refresh', {'enabled': true, 'requiresLogin': true, 'connected': true, 'canRefresh': true, 'canRevoke': true, 'state': 'refresh_required'}),
      row('expired', {'enabled': true, 'requiresLogin': true, 'connected': false, 'pending': false, 'state': 'expired'}),
      row('legacy-off', {'enabled': false, 'requiresLogin': true, 'connected': false}),
      row('legacy-login', {'enabled': true, 'requiresLogin': true, 'connected': false}),
      row('legacy-auth', {'enabled': true, 'requiresLogin': true, 'connected': true, 'canRefresh': true, 'canRevoke': true}),
      row('future', {'enabled': true, 'requiresLogin': true, 'connected': false, 'state': 'some_future_state'}),
    ];
    messenger.setMockMethodCallHandler(channel, (call) async {
      expect(call.method, 'bunnyMcp');
      calls.add(Map<String, dynamic>.from(call.arguments as Map));
      return {'owner': 'test', 'services': services};
    });
    addTearDown(() => messenger.setMockMethodCallHandler(channel, null));

    await t.pumpWidget(
      MaterialApp(
        home: Scaffold(
          body: MobileMcpPage(admin: MobileAdmin((_, [args]) async => {'items': <dynamic>[]})),
        ),
      ),
    );
    await t.pumpAndSettle();

    // Precise state copy (new hosts).
    expect(find.text('已停用'), findsNWidgets(2));
    expect(find.text('已启用 · 无需登录，调用时仍需审批'), findsOneWidget);
    expect(find.text('已启用 · 等待浏览器回调，返回后刷新'), findsOneWidget);
    expect(find.text('已启用 · 授权被拒绝，请重新登录'), findsOneWidget);
    expect(find.text('已启用 · 授权已过期，请重新登录'), findsOneWidget);
    expect(find.text('已启用 · 未连接，请登录授权'), findsOneWidget);
    expect(find.text('已启用 · 已授权，调用时仍需审批'), findsOneWidget);
    expect(find.text('已启用 · 登录已过期，请刷新授权'), findsOneWidget);
    expect(find.text('已启用 · 授权已过期，请重新授权'), findsOneWidget);
    // Old hosts without state and unknown future states keep the original tri-state copy.
    expect(find.text('已启用 · 等待登录授权'), findsNWidgets(2));
    expect(find.text('已启用 · 调用时仍需审批'), findsOneWidget);

    // Existing recovery actions stay intact.
    expect(find.text('重新授权'), findsOneWidget);
    expect(find.text('登录授权'), findsNWidgets(6));
    expect(find.text('刷新授权'), findsNWidgets(3));
    expect(find.text('撤销授权'), findsNWidgets(3));
    expect(find.text('清除本机授权'), findsNWidgets(3));
    expect(find.text('删除'), findsNWidgets(10));

    // Recovery from authorization_rejected still sends the original owner/generation-bound login.
    calls.clear();
    final rejectedCard = find.ancestor(of: find.text('rejected'), matching: find.byType(Card));
    expect(rejectedCard, findsOneWidget);
    await t.tap(find.descendant(of: rejectedCard, matching: find.widgetWithText(TextButton, '登录授权')));
    await t.pumpAndSettle();
    expect(calls, [
      {'op': 'login', 'owner': 'test', 'generation': 'g1', 'id': 'rejected'},
    ]);
  });
}
