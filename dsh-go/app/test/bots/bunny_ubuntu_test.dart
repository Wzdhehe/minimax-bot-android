// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/ubuntu/ubuntu.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_test_support.dart';

void main() {
  const channel = MethodChannel('bunny/ubuntu');
  testWidgets('no image: explains disabled state', (tester) async {
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(
      channel,
      (call) async => {'available': false, 'error': 'not_bundled'},
    );
    await tester.pumpWidget(bunnyApp(const UbuntuPage()));
    await tester.pumpAndSettle();
    expect(find.text('not_bundled'), findsOneWidget);
    expect(find.text('清理镜像缓存'), findsNothing);
  });
  testWidgets('busy lease disables clear, release requires confirmation', (tester) async {
    final calls = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      return {
        'available': true,
        'ubuntu': '24.04.5',
        'python': '3.12.15',
        'running': calls.length == 1,
        'occupied': calls.length == 1,
        'bytes': 1048576,
      };
    });
    await tester.pumpWidget(bunnyApp(const UbuntuPage()));
    await tester.pumpAndSettle();
    expect(find.text('1.0 MiB'), findsOneWidget);
    await tester.tap(find.text('清理镜像缓存'));
    expect(calls, ['status']);
    await tester.tap(find.text('释放环境'));
    await tester.pumpAndSettle();
    expect(calls, ['status']);
    await tester.tap(find.text('释放环境').last);
    await tester.pumpAndSettle();
    await tester.tap(find.text('清理镜像缓存'));
    await tester.pumpAndSettle();
    expect(calls, ['status', 'release', 'clear']);
  });
  testWidgets('review full native command before approving', (tester) async {
    final calls = <String>[];
    tester.binding.defaultBinaryMessenger.setMockMethodCallHandler(channel, (call) async {
      calls.add(call.method);
      if (call.method == 'approve') expect(call.arguments['proof'], 'one-shot');
      return {'text': 'print(42)', 'proof': 'one-shot'};
    });
    await tester.pumpWidget(
      bunnyApp(
        Scaffold(
          body: Builder(
            builder: (context) => TextButton(
              onPressed: () => approveUbuntu(context, 'task', 'id', () => true, () async {
                calls.add('submit');
              }),
              child: const Text('review'),
            ),
          ),
        ),
      ),
    );
    await tester.tap(find.text('review'));
    await tester.pumpAndSettle();
    expect(find.text('print(42)'), findsOneWidget);
    expect(calls, ['review']);
    await tester.tap(find.text('允许一次'));
    await tester.pumpAndSettle();
    expect(calls, ['review', 'approve', 'submit']);
  });
}
