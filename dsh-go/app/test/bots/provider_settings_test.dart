// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mbot_settings/mbot_settings.dart';

import 'bunny_test_support.dart';

class _MemoryProviderPort extends MbotProviderPort {
  _MemoryProviderPort(this.catalog, {this.savedKey});
  MbotProviderCatalog catalog;
  String? savedKey;
  final saves = <Map<String, Object?>>[];
  String? lastNewKey;
  bool? lastClearKey;

  @override
  Future<MbotProviderCatalog> load() async => catalog;

  @override
  Future<MbotProviderCatalog> save(
      MbotProviderDraft draft,
      {String? newKey,
      bool clearKey = false}) async {
    saves.add(draft.toMap());
    lastNewKey = newKey;
    lastClearKey = clearKey;
    final current = catalog.providers.where((p) => p.id == draft.id).firstOrNull;
    final provider = MbotProvider(
      id: draft.id ?? 'p',
      name: draft.name,
      apiFormat: draft.apiFormat,
      baseUrl: draft.baseUrl,
      models: draft.models,
      enabled: draft.enabled,
      hasApiKey: clearKey ? false : (current?.hasApiKey == true || newKey != null),
      maskedApiKey: current?.maskedApiKey,
      modelSettings: draft.modelSettings ?? current?.modelSettings ?? const [],
    );
    catalog = MbotProviderCatalog(
      providers: [
        for (final row in catalog.providers)
          if (row.id == provider.id) provider else row,
        if (current == null) provider,
      ],
    );
    return catalog;
  }

  @override
  Future<MbotProviderCatalog> delete(String id) async {
    catalog = MbotProviderCatalog(
      providers: catalog.providers.where((p) => p.id != id).toList(),
    );
    return catalog;
  }

  @override
  Future<MbotProviderCatalog> selectDefault(String id, String model) async =>
      catalog;

  @override
  Future<String?> readKey(String providerId) async => savedKey;
}

MbotProviderCatalog _catalog({bool enabled = true}) => MbotProviderCatalog(
      providers: [
        MbotProvider(
          id: 'p',
          name: 'MiniMax',
          apiFormat: 'anthropic-messages',
          baseUrl: 'https://api.minimax.io/v1',
          models: const ['MiniMax-M3.1-Flash'],
          enabled: enabled,
          hasApiKey: true,
          maskedApiKey: '••••••••',
          modelSettings: [
            MbotModelSettings(
              modelId: 'MiniMax-M3.1-Flash',
              effortOptions: const ['max', 'xhigh', 'low', 'medium', 'high'],
              inputModalities: const ['text', 'image'],
              reasoning: true,
            ),
          ],
        ),
      ],
    );

void main() {
  testWidgets('provider settings shows enabled switch in card, renamed title and ASR card', (tester) async {
    final port = _MemoryProviderPort(_catalog());
    var asrOpened = 0;
    await tester.pumpWidget(bunnyApp(MbotProviderSettingsPage(
      port: port,
      asrPage: (_) => const Scaffold(body: Text('ASR page body')),
      asrConfigured: () async => true,
    )));
    await tester.pumpAndSettle();
    expect(find.text('供应商设置'), findsOneWidget);
    expect(find.text('账号与模型'), findsNothing);
    final toggle = find.byKey(const ValueKey('mbot.provider.toggle.p'));
    expect(toggle, findsOneWidget);
    final switchFinder = find.byWidgetPredicate((widget) => widget is Switch && widget.key == const ValueKey('mbot.provider.toggle.p'));
    expect(switchFinder, findsOneWidget);
    expect(tester.widget<Switch>(switchFinder).value, isTrue);
    await tester.tap(switchFinder);
    await tester.pumpAndSettle();
    expect(port.saves.last['enabled'], isFalse);
    expect(find.textContaining('已停用'), findsOneWidget);

    final asr = find.byKey(const Key('mbot.provider.asr'));
    expect(asr, findsOneWidget);
    expect(find.text('MiniMax ASR'), findsOneWidget);
    expect(find.descendant(of: asr, matching: find.textContaining('语音识别模型')), findsOneWidget);
    expect(find.descendant(of: asr, matching: find.textContaining('Key 已保存')), findsOneWidget);
    await tester.tap(asr);
    await tester.pumpAndSettle();
    expect(find.text('ASR page body'), findsOneWidget);
    asrOpened++;
    expect(asrOpened, 1);
  });

  testWidgets('provider editor shows saved key masked with eye toggle and no enabled switch', (tester) async {
    final port = _MemoryProviderPort(_catalog(), savedKey: 'saved-provider-key');
    await tester.pumpWidget(bunnyApp(MbotProviderSettingsPage(port: port)));
    await tester.pumpAndSettle();
    await tester.tap(find.descendant(of: find.byKey(const Key('mbot.provider.p')), matching: find.text('MiniMax')));
    await tester.pumpAndSettle();
    expect(find.text('编辑供应商'), findsOneWidget);
    expect(find.text('启用供应商'), findsNothing);
    final keyField = find.byKey(const Key('mbot.provider.key'));
    expect(keyField, findsOneWidget);
    var field = tester.widget<TextField>(keyField);
    expect(field.controller!.text, 'saved-provider-key');
    expect(field.obscureText, isTrue);
    await tester.tap(find.byKey(const Key('mbot.provider.keyVisibility')));
    await tester.pump();
    field = tester.widget<TextField>(keyField);
    expect(field.obscureText, isFalse);
    await tester.tap(find.byKey(const Key('mbot.provider.keyVisibility')));
    await tester.pump();
    expect(tester.widget<TextField>(keyField).obscureText, isTrue);
    await tester.tap(find.byKey(const Key('mbot.provider.save')));
    await tester.pumpAndSettle();
    expect(port.saves.last['enabled'], isTrue);
    expect(port.lastNewKey, isNull);
    expect(port.lastClearKey, isFalse);
  });

  testWidgets('model editor prefills official defaults, drops enabled switch and edits from row action', (tester) async {
    final port = _MemoryProviderPort(_catalog());
    await tester.pumpWidget(bunnyApp(MbotProviderSettingsPage(port: port)));
    await tester.pumpAndSettle();
    final edit = find.byKey(const ValueKey('mbot.model.edit.p.MiniMax-M3.1-Flash'));
    expect(edit, findsOneWidget);
    await tester.tap(edit);
    await tester.pumpAndSettle();
    expect(find.byKey(const Key('mbot.model.enabled')), findsNothing);
    expect(find.text('留空则使用mcode默认值'), findsNWidgets(2));
    expect(tester.widget<TextField>(find.byKey(const Key('mbot.model.context'))).controller!.text, '512000');
    expect(tester.widget<TextField>(find.byKey(const Key('mbot.model.output'))).controller!.text, '128000');
    await tester.enterText(find.byKey(const Key('mbot.model.context')), '');
    await tester.enterText(find.byKey(const Key('mbot.model.output')), '');
    await tester.tap(find.byKey(const Key('mbot.model.save')));
    await tester.pumpAndSettle();
    final row = (port.saves.last['modelSettings'] as List).single as Map;
    expect(row.containsKey('limit'), isFalse);
    expect(row['enabled'], isTrue);
    await tester.tap(edit);
    await tester.pumpAndSettle();
    expect(tester.widget<TextField>(find.byKey(const Key('mbot.model.context'))).controller!.text, '512000');
    expect(tester.widget<TextField>(find.byKey(const Key('mbot.model.output'))).controller!.text, '128000');
  });

  testWidgets('provider model editor keeps reasoning levels low to high on save', (tester) async {
    final port = _MemoryProviderPort(_catalog());
    await tester.pumpWidget(bunnyApp(MbotProviderSettingsPage(port: port)));
    await tester.pumpAndSettle();
    await tester.tap(find.byKey(const ValueKey('mbot.model.row.p.MiniMax-M3.1-Flash')));
    await tester.pumpAndSettle();
    expect(find.text('推理等级（从低到高）'), findsOneWidget);
    await tester.tap(find.byKey(const Key('mbot.model.save')));
    await tester.pumpAndSettle();
    final rows = port.saves.last['modelSettings'] as List;
    final row = rows.single as Map;
    expect(row['effortOptions'], ['low', 'medium', 'high', 'xhigh', 'max']);
  });
}
