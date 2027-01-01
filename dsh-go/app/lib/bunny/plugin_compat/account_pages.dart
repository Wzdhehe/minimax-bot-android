// SPDX-License-Identifier: AGPL-3.0-only
import '../bunny_theme.dart';
import 'package:flutter/material.dart';

import 'routing_page.dart';

typedef Data = Map<String, dynamic>;

abstract interface class BunnyAccount {
  Future<void> configureRouting(bool enabled, List<String> order);
  Future<Data> status();
  Future<void> login([String? alias]);
  Future<void> select(String id);
  Future<void> cancel();
  Future<void> logout();
  Future<Data> checkIn();
  Future<Data> usage();
}

String _plan(String? kind) => switch (kind) {
  'token_plan' => 'Token Plan',
  'mplan' || 'agent_plan' => 'M Plan',
  'none' => '未订阅',
  _ => '暂未获取订阅信息',
};

class ModelSourcesPage extends StatefulWidget {
  const ModelSourcesPage({
    super.key,
    required this.account,
    required this.customProviders,
    required this.subscriptionModels,
  });
  final BunnyAccount account;
  final WidgetBuilder customProviders, subscriptionModels;
  @override
  State<ModelSourcesPage> createState() => _Sources();
}

class _Sources extends State<ModelSourcesPage> {
  Data? state;
  bool loading = false, loggingIn = false;
  String? message;
  @override
  void initState() {
    super.initState();
    load();
  }

  Future<void> load([Future<void> Function()? action]) async {
    if (loading) return;
    setState(() {
      loading = true;
      message = null;
    });
    try {
      await action?.call();
      state = await widget.account.status();
    } catch (_) {
      message = '操作未完成，请刷新后重试';
    } finally {
      if (mounted)
        setState(() {
          loading = false;
          loggingIn = false;
        });
    }
  }

  Future<void> add() async {
    String label = '';
    final alias = await showDialog<String>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: const Text('添加 MiniMax 账号'),
        content: TextField(
          maxLength: 48,
          autofocus: true,
          onChanged: (s) => label = s.trim(),
          decoration: const InputDecoration(labelText: '账号备注'),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(ctx),
            child: const Text('取消'),
          ),
          FilledButton(
            onPressed: () {
              if (label.isNotEmpty) Navigator.pop(ctx, label);
            },
            child: const Text('继续登录'),
          ),
        ],
      ),
    );
    if (mounted && alias != null)
      await load(() async {
        loggingIn = true;
        await widget.account.login(alias);
      });
  }

  void open(WidgetBuilder builder) =>
      Navigator.push(context, BunnySlideRoute<void>.settings(builder: builder));
  @override
  Widget build(BuildContext context) {
    final signed = state?['authenticated'] == true;
    final claimed = state?['claimed'] == true;
    return Scaffold(
      appBar: AppBar(title: const Text('自定义模型')),
      body: RefreshIndicator(
        onRefresh: load,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.all(16),
          children: [
            if (loading) const LinearProgressIndicator(),
            if (message != null) Text(message!),
            Card(
              child: Column(
                children: [
                  ListTile(
                    leading: const Icon(Icons.account_circle_outlined),
                    title: const Text('账号订阅'),
                    subtitle: Text(
                      signed
                          ? _plan(state?['plan'])
                          : 'MiniMax · Token Plan / M Plan',
                    ),
                    trailing: const Icon(Icons.chevron_right),
                    onTap: loading
                        ? null
                        : signed
                        ? () => open(widget.subscriptionModels)
                        : () => load(() async {
                            loggingIn = true;
                            await widget.account.login();
                          }),
                  ),
                  if ((state?['profiles'] as List? ?? []).isNotEmpty)
                    ListTile(
                      leading: const Icon(Icons.switch_account_outlined),
                      title: Wrap(
                        spacing: 6,
                        children: [
                          for (final p in state!['profiles'])
                            ChoiceChip(
                              label: Text(p['label']),
                              selected: p['id'] == state!['active'],
                              onSelected: loading
                                  ? null
                                  : (_) => load(() async {
                                      state = null;
                                      await widget.account.select(p['id']);
                                    }),
                            ),
                        ],
                      ),
                      trailing: IconButton(
                        icon: const Icon(Icons.person_add_alt),
                        tooltip: '添加账号',
                        onPressed: loading ? null : add,
                      ),
                    ),
                  if (loggingIn)
                    TextButton(
                      onPressed: () async {
                        try {
                          await widget.account.cancel();
                        } catch (_) {
                          if (mounted) setState(() => message = '取消失败');
                        }
                      },
                      child: const Text('取消登录'),
                    ),
                  if (signed) ...[
                    const Divider(height: 1),
                    if (state?['active'] != null)
                      ListTile(
                        leading: const Icon(Icons.swap_vert_rounded),
                        title: const Text('账号自动切换'),
                        subtitle: Text(
                          state?['routing']?['enabled'] == true &&
                                  (state?['routing']?['order'] as List)
                                      .contains(state?['active'])
                              ? '已开启'
                              : '已关闭',
                        ),
                        trailing: const Icon(Icons.chevron_right),
                        onTap: loading
                            ? null
                            : () async {
                                final changed = await Navigator.push<bool>(
                                  context,
                                  BunnySlideRoute<void>.settings(
                                    builder: (_) => SubscriptionRoutingPage(
                                      snapshot: state!,
                                      save: widget.account.configureRouting,
                                    ),
                                  ),
                                );
                                if (mounted && changed == true) await load();
                              },
                      ),
                    ListTile(
                      leading: const Icon(Icons.today_outlined),
                      title: const Text('每日签到'),
                      subtitle: Text(
                        state?['streak'] == null
                            ? '签到信息暂不可用'
                            : '本轮连续 ${state!['streak']} 天',
                      ),
                      trailing: FilledButton.tonal(
                        onPressed:
                            loading || claimed || state?['claimable'] != true
                            ? null
                            : () => load(() async {
                                final result = await widget.account.checkIn();
                                message = switch (result['status']) {
                                  'claimed' => '已领取 ${result['points']} 积分',
                                  'already-claimed' => '今日已签到',
                                  _ => '暂不可签到',
                                };
                              }),
                        child: Text(claimed ? '今日已签到' : '签到'),
                      ),
                    ),
                    ListTile(
                      leading: const Icon(Icons.bar_chart),
                      title: const Text('余额与用量'),
                      onTap: () => open(
                        (_) => AccountUsagePage(account: widget.account),
                      ),
                    ),
                    TextButton(
                      onPressed: loading
                          ? null
                          : () => load(() async {
                              await widget.account.logout();
                              state = null;
                            }),
                      child: const Text('退出账号'),
                    ),
                  ],
                ],
              ),
            ),
            Card(
              child: ListTile(
                leading: const Icon(Icons.dns_outlined),
                title: const Text('自定义厂商'),
                subtitle: const Text('配置 API 地址、密钥与支持的模型'),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => open(widget.customProviders),
              ),
            ),
          ],
        ),
      ),
    );
  }
}

class AccountUsagePage extends StatefulWidget {
  const AccountUsagePage({super.key, required this.account});
  final BunnyAccount account;
  @override
  State<AccountUsagePage> createState() => _Usage();
}

class _Usage extends State<AccountUsagePage> {
  Data? data;
  bool busy = false;
  int period = 7;
  @override
  void initState() {
    super.initState();
    refresh();
  }

  Future<void> refresh() async {
    if (busy) return;
    setState(() {
      busy = true;
      data = null;
    });
    try {
      data = await widget.account.usage();
    } catch (_) {
      data = null;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  Widget row(String title, Object? value) => ListTile(
    title: Text(title),
    trailing: Text(
      value?.toString() ?? '—',
      style: Theme.of(context).textTheme.titleMedium,
    ),
  );
  Widget meter(String title, Map? window, {bool video = false}) {
    final used = window?[video ? 'usedCount' : 'usedPercent'] as num?;
    final total =
        window?[video ? 'totalCount' : 'totalPercent'] as num? ??
        (video ? null : 100);
    final reset = window?['resetAtMs'] as num?;
    final unlimited = window?['unlimited'] == true;
    final valid = !unlimited && used != null && total != null && total > 0;
    return Padding(
      padding: const EdgeInsets.all(16),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.start,
        children: [
          Row(
            children: [
              Expanded(child: Text(title)),
              Text(
                unlimited
                    ? '不限量'
                    : !valid
                    ? '—'
                    : video
                    ? '$used / $total'
                    : '已用 $used%',
              ),
            ],
          ),
          if (valid) ...[
            const SizedBox(height: 10),
            LinearProgressIndicator(
              value: (used / total).clamp(0, 1).toDouble(),
              borderRadius: BorderRadius.circular(6),
            ),
          ],
          if (reset != null)
            Text(
              '重置于 ${DateTime.fromMillisecondsSinceEpoch(reset.toInt()).toString().substring(0, 16)}',
              style: Theme.of(context).textTheme.bodySmall,
            ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    final d = data, summary = d?['summary'] as Map?, q = d?['quota'] as Map?;
    final days = (summary?['days'] as List? ?? []).whereType<Map>().toList()
      ..sort((a, b) => b['date'].toString().compareTo(a['date'].toString()));
    final shown = days.take(period).toList();
    final peak = shown.fold<num>(
      1,
      (v, e) => e['totalToken'] > v ? e['totalToken'] : v,
    );
    return Scaffold(
      appBar: AppBar(
        title: const Text('余额与用量'),
        actions: [
          IconButton(
            onPressed: busy ? null : refresh,
            tooltip: '刷新',
            icon: const Icon(Icons.refresh),
          ),
        ],
      ),
      body: RefreshIndicator(
        onRefresh: refresh,
        child: ListView(
          physics: const AlwaysScrollableScrollPhysics(),
          padding: const EdgeInsets.fromLTRB(16, 8, 16, 32),
          children: [
            if (busy)
              const LinearProgressIndicator()
            else if (d == null)
              const Text('暂时无法获取用量，请下拉重试')
            else if (d['signedIn'] != true)
              const Text('请先登录 MiniMax 账号')
            else ...[
              Card(
                color: Theme.of(context).colorScheme.primaryContainer,
                child: Padding(
                  padding: const EdgeInsets.all(20),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      Text(d['planName'] ?? _plan(d['subscriptionType'])),
                      const SizedBox(height: 12),
                      const Text('积分余额'),
                      Text(
                        d['creditBalance'] ?? '—',
                        style: Theme.of(context).textTheme.displaySmall,
                      ),
                      Text(
                        "购买 ${d['purchasedCredits'] ?? '—'}    赠送 ${d['freeCredits'] ?? '—'}",
                      ),
                    ],
                  ),
                ),
              ),
              Card(
                child: Column(
                  children: [
                    meter('5 小时额度', q?['fiveHour']),
                    meter('每周额度', q?['weekly']),
                    if (q?['video'] != null)
                      meter('视频次数', q?['video'], video: true),
                  ],
                ),
              ),
              Card(
                child: Column(
                  children: [
                    row('累计 Token', summary?['totalTokenConsumed']),
                    row('单日最高', summary?['mostActiveDayTokenCount']),
                    if (summary?['usageRankingPercent'] != null)
                      row('用量排名', "前 ${summary!['usageRankingPercent']}%"),
                  ],
                ),
              ),
              const SizedBox(height: 16),
              SegmentedButton<int>(
                segments: const [
                  ButtonSegment(value: 7, label: Text('最近 7 条')),
                  ButtonSegment(value: 30, label: Text('最近 30 条')),
                ],
                selected: {period},
                onSelectionChanged: (s) => setState(() => period = s.first),
              ),
              if (days.isEmpty) const ListTile(title: Text('暂无每日明细')),
              for (final day in shown)
                ListTile(
                  title: Text(day['date']),
                  trailing: Text("${day['totalToken']} Token"),
                  subtitle: Column(
                    crossAxisAlignment: CrossAxisAlignment.start,
                    children: [
                      LinearProgressIndicator(
                        value: (day['totalToken'] / peak).toDouble(),
                      ),
                      Text("缓存命中 ${day['cacheHitPercent']}%"),
                    ],
                  ),
                ),
              const Text('仅统计 MiniMax 账号服务返回的用量，不含自定义厂商。— 表示未返回数据。'),
            ],
          ],
        ),
      ),
    );
  }
}
