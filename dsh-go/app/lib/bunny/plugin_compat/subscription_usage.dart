// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

import 'mobile_bridge.dart';

class SubscriptionUsage extends StatefulWidget {
  const SubscriptionUsage({super.key, required this.epoch});
  final String epoch;
  @override
  State<SubscriptionUsage> createState() => _Usage();
}

class _Usage extends State<SubscriptionUsage> {
  Map data = {};
  bool busy = false;
  String? error;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load({bool claim = false}) async {
    if (busy) return;
    setState(() {
      busy = true;
      error = null;
      data = {};
    });
    try {
      if (claim) await accountCall('claim', {'epoch': widget.epoch});
      final response = await accountCall('usage', {'epoch': widget.epoch});
      if (mounted) data = response as Map;
    } catch (_) {
      error = claim ? '签到结果未确认。请刷新状态，避免重复提交。' : '无法查询，请返回核对当前账号或网络。';
    } finally {
      if (mounted)
        setState(() {
          busy = false;
        });
    }
  }

  @override
  Widget build(BuildContext context) {
    final recent = data['recent'] as Map? ?? {};
    return Scaffold(
      appBar: AppBar(
        title: const Text('余额与用量'),
        actions: [
          IconButton(
            tooltip: '刷新',
            onPressed: busy ? null : () => load(),
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: ListView(
        padding: const EdgeInsets.all(16),
        children: [
          if (busy) const LinearProgressIndicator(),
          if (error != null) Text(error!),
          if (!busy && error == null) ...[
            Card(
              child: ListTile(
                title: const Text('订阅积分余额'),
                subtitle: Text(
                  data['credits'] ?? '暂不可用',
                  style: Theme.of(context).textTheme.headlineMedium,
                ),
              ),
            ),
            ListTile(
              title: const Text('每日签到'),
              subtitle: Text(
                data['claimed'] == true
                    ? '今日已签到'
                    : data['claimable'] == true
                    ? '今日可领取 ${data["points"] ?? ""} 积分'
                    : '暂无可领取奖励或服务不可用',
              ),
              trailing: FilledButton(
                onPressed: data['claimable'] == true
                    ? () => load(claim: true)
                    : null,
                child: const Text('签到'),
              ),
            ),
            for (final pair in [
              ('5 小时已用', 'interval'),
              ('本周已用', 'weekly'),
              ('累计 Token', 'tokens'),
            ])
              ListTile(
                title: Text(pair.$1),
                trailing: Text(data[pair.$2] ?? '暂不可用'),
              ),
            if (recent.isNotEmpty) const ListTile(title: Text('最近活跃日 · Token')),
            for (final e in recent.entries)
              ListTile(title: Text(e.key), trailing: Text(e.value)),
            const Padding(
              padding: EdgeInsets.all(16),
              child: Text('仅显示服务返回的订阅数据。未返回的项目不计作零。'),
            ),
          ],
        ],
      ),
    );
  }
}
