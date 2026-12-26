// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

class BunnyBackgroundPanel extends StatefulWidget {
  const BunnyBackgroundPanel({super.key});
  @override
  State<BunnyBackgroundPanel> createState() => _Panel();
}

class _Panel extends State<BunnyBackgroundPanel> with WidgetsBindingObserver {
  static const channel = MethodChannel('minimax/bot-settings');
  Map<String, dynamic>? info;
  bool error = false;
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    refresh();
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.resumed) refresh();
  }

  Future<void> refresh([String op = 'status']) async {
    try {
      final data = await channel.invokeMapMethod<String, dynamic>('bunnyBackground', {'op': op});
      if (mounted)
        setState(() {
          info = data;
          error = data == null;
        });
    } catch (_) {
      if (mounted) setState(() => error = true);
    }
  }

  @override
  Widget build(BuildContext context) {
    final cn = Localizations.localeOf(context).languageCode == 'zh';
    String t(String a, String b) => cn ? a : b;
    final s = info;
    final brand = s?['brand'] ?? 'Android';
    final vendor = RegExp(
      'xiaomi|redmi|huawei|honor|vivo|oppo|oneplus|realme|samsung',
      caseSensitive: false,
    ).hasMatch(brand);
    return SafeArea(
      child: SingleChildScrollView(
        padding: const EdgeInsets.fromLTRB(20, 8, 20, 24),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.start,
          mainAxisSize: MainAxisSize.min,
          children: [
            Text(t('后台运行', 'Background activity'), style: Theme.of(context).textTheme.titleLarge),
            if (error) TextButton(onPressed: () => refresh(), child: Text(t('无法读取，点此重试', 'Unavailable · retry'))),
            if (s == null && !error) const LinearProgressIndicator(),
            if (s != null) ...[
              if (s['enabled'] != true) Text(t('后台唤醒已暂停，请重新打开 Bunny。', 'Wake suspended. Reopen Bunny.')),
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.alarm),
                title: Text(t('精确闹钟', 'Exact alarms')),
                subtitle: Text(
                  s['exact'] == true
                      ? t('已允许，仍受系统调度影响', 'Allowed, subject to system limits')
                      : t('当前使用非精确闹钟，可能延迟', 'Approximate alarms may be delayed'),
                ),
                trailing: s['exact'] == true ? null : const Icon(Icons.chevron_right),
                onTap: s['exact'] == true ? null : () => refresh('exact'),
              ),
              ListTile(
                contentPadding: EdgeInsets.zero,
                leading: const Icon(Icons.battery_saver_outlined),
                title: Text(t('电池与后台限制', 'Battery limits')),
                subtitle: Text(
                  [
                    if (s['restricted'] == true) t('后台受限', 'Restricted'),
                    if (s['saver'] == true) t('省电模式', 'Power saver'),
                    if (s['idle'] == true) t('设备休眠', 'Doze'),
                    s['optimized'] == true ? t('电池优化已开启', 'Optimized') : t('已豁免电池优化', 'Unrestricted'),
                  ].join(' · '),
                ),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => refresh('battery'),
              ),
              if (s['online'] != true)
                Text(t('网络不可用，联网任务将在有效期内等待。', 'Offline. Network tasks wait within their validity window.')),
              ListTile(
                contentPadding: EdgeInsets.zero,
                title: Text('$brand · ${t("应用设置", "App settings")}'),
                subtitle: Text(
                  vendor
                      ? t(
                          '请检查自启动、后台运行与休眠应用名单。系统无法读取全部厂商开关。',
                          'Check auto-start, background and sleeping app lists. Vendor switches may be hidden.',
                        )
                      : t('查看后台权限与通知设置', 'Check background access and notifications'),
                ),
                trailing: const Icon(Icons.chevron_right),
                onTap: () => refresh('app'),
              ),
            ],
            Text(
              t(
                '重启后首次解锁才可恢复。强行停止后须手动打开。普通工作迟到 1 分钟、单次回访迟到 10 分钟将跳过，避免擅自执行过期操作。',
                'Restores after unlock. Reopen after force-stop. Work expires after 1 minute of delay and follow-ups after 10 minutes.',
              ),
            ),
          ],
        ),
      ),
    );
  }
}
