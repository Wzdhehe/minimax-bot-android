// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

/// Shared by MMX and ASR. The host owns secure key editing.
class MediaSourceSelector extends StatelessWidget {
  const MediaSourceSelector({
    super.key,
    required this.source,
    required this.change,
    required this.editKey,
    required this.login,
    required this.reasons,
  });
  final String source;
  final ValueChanged<String>? change;
  final VoidCallback editKey, login;
  final Map<String, String?> reasons;
  @override
  Widget build(BuildContext context) => Column(
    crossAxisAlignment: CrossAxisAlignment.stretch,
    children: [
      const ListTile(
        title: Text('MMX CLI 与语音识别'),
        subtitle: Text('两项服务共用以下配置'),
      ),
      SegmentedButton<String>(
        showSelectedIcon: false,
        segments: const [
          ButtonSegment(value: 'account', label: Text('当前登录账号')),
          ButtonSegment(value: 'custom', label: Text('自定义 Key')),
        ],
        selected: {source},
        onSelectionChanged: change == null ? null : (s) => change!(s.single),
      ),
      if (source == 'custom')
        TextButton(onPressed: editKey, child: const Text('配置 API Key'))
      else if (reasons.containsValue('LOGIN_REQUIRED'))
        TextButton(onPressed: login, child: const Text('登录 MiniMax')),
      for (final k in ['mmx', 'asr'])
        ListTile(
          title: Text(k == 'mmx' ? 'MMX CLI' : '语音识别'),
          trailing: Text(
            !reasons.containsKey(k)
                ? '检查中'
                : switch (reasons[k]) {
                    null => '可用',
                    'KEY_REQUIRED' => '请配置 Key',
                    'LOGIN_REQUIRED' => '请先登录',
                    _ => '暂不可用',
                  },
          ),
        ),
    ],
  );
}
