// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

import 'bunny_model_sheet.dart';
import 'bunny_skydive.dart';

/// Settings and overlay consume the same scoped catalog. Opening settings
/// must never open a window, start a microphone or alter a chat role.
Future<void> showBunnySkydiveModel(BuildContext context, BunnySkydiveController controller) async {
  final zh = Localizations.localeOf(context).languageCode == 'zh';
  try {
    final data = await controller.catalog();
    if (!context.mounted) return;
    final models = (data['models'] as List).whereType<Map>();
    final current = data['selection'] as Map?;
    final selection = await showDialog<SkyData>(
      context: context,
      builder: (ctx) => SimpleDialog(
        title: Text(zh ? 'Skydive 模型' : 'Skydive model'),
        children: [
          if (models.isEmpty)
            Padding(
              padding: const EdgeInsets.all(16),
              child: Text(zh ? '请先登录订阅或添加可用的模型供应商。' : 'Sign in or add a provider first.'),
            ),
          for (final m in models)
            ExpansionTile(
              title: Text(m['label'] as String),
              subtitle: Text(m['providerId'] as String),
              initiallyExpanded: current?['providerId'] == m['providerId'] && current?['modelId'] == m['modelId'],
              children: [
                for (final effort in <String?>[
                  null,
                  ...bunnySortEfforts((m['efforts'] as List).whereType<String>().where((e) => e != 'default')),
                ])
                  ListTile(
                    selected:
                        current?['providerId'] == m['providerId'] &&
                        current?['modelId'] == m['modelId'] &&
                        current?['effort'] == effort,
                    title: Text(
                      effort == null
                          ? (zh ? '默认思考设置' : 'Default thinking')
                          : effort == 'none'
                          ? (zh ? '关闭思考' : 'Disable thinking')
                          : effort,
                    ),
                    onTap: () => Navigator.pop(ctx, <String, dynamic>{
                      'providerId': m['providerId'],
                      'modelId': m['modelId'],
                      'effort': ?effort,
                    }),
                  ),
              ],
            ),
        ],
      ),
    );
    if (selection != null && context.mounted) await controller.configure(data['binding'] as String, selection);
  } catch (_) {
    if (context.mounted) {
      ScaffoldMessenger.of(context).showSnackBar(
        SnackBar(
          content: Text(
            zh
                ? '请确认账号与可用模型，等待当前批次结束后重新选择。'
                : 'Check your account and models, then select again after the current batch.',
          ),
        ),
      );
    }
  }
}
