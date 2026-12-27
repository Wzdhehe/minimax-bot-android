// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

class BunnySearchSettings extends StatefulWidget {
  const BunnySearchSettings({super.key});
  @override
  State<BunnySearchSettings> createState() => _SearchState();
}

class _SearchState extends State<BunnySearchSettings> {
  static const channel = MethodChannel('dsh/app');
  final host = TextEditingController();
  bool busy = true, failed = false, saved = false;

  @override
  void initState() {
    super.initState();
    access();
  }

  Future<void> access([String? value]) async {
    setState(() {
      busy = true;
      saved = failed = false;
    });
    try {
      final name = await channel.invokeMethod<String>('bunnySearchHost', value).timeout(const Duration(seconds: 5));
      if (!mounted) return;
      host.text = name ?? '';
      saved = value != null;
    } catch (_) {
      failed = true;
    } finally {
      if (mounted) setState(() => busy = false);
    }
  }

  @override
  void dispose() {
    host.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final zh = Localizations.localeOf(context).languageCode == 'zh';
    return Scaffold(
      appBar: AppBar(title: Text(zh ? '联网搜索' : 'Web search')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(20),
          children: [
            Text(zh ? '通用网页搜索 · SearXNG' : 'Web search · SearXNG', style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 10),
            Text(
              zh ? '仅填写你有权使用且已启用 JSON 接口的公共 HTTPS 域名。实例可能把搜索词转发给多个引擎，每次搜索都需要确认。' : 'Use an authorized public HTTPS host with JSON enabled. It may forward queries to multiple engines. Each search requires consent.',
            ),
            const SizedBox(height: 18),
            TextField(
              controller: host,
              enabled: !busy,
              autocorrect: false,
              enableSuggestions: false,
              keyboardType: TextInputType.url,
              onChanged: (_) => setState(() {
                failed = saved = false;
              }),
              decoration: InputDecoration(
                labelText: zh ? '实例域名' : 'Instance hostname',
                hintText: 'search.example.org',
                errorText: failed ? (zh ? '未确认设置，请核对域名并重试' : 'Check hostname and retry') : null,
              ),
            ),
            const SizedBox(height: 16),
            Wrap(
              spacing: 12,
              children: [
                FilledButton(onPressed: busy ? null : () => access(host.text.trim()), child: Text(zh ? '保存' : 'Save')),
                TextButton(onPressed: busy ? null : () => access(''), child: Text(zh ? '清除' : 'Clear')),
              ],
            ),
            if (saved) Text(zh ? '设置已更新，未发送测试请求' : 'Updated without sending a test request'),
            const Divider(height: 42),
            Text(zh ? '免 Key 资料检索' : 'Keyless sources', style: Theme.of(context).textTheme.titleMedium),
            const SizedBox(height: 10),
            Text(
              zh ? 'Crossref 仅查学术文献元数据，维基百科仅查百科条目。MiniMax 通用搜索另需搜索凭据。' : 'Crossref covers scholarly metadata. Wikipedia covers encyclopedia pages. MiniMax search needs separate credentials.',
            ),
          ],
        ),
      ),
    );
  }
}
