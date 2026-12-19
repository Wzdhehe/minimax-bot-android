// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';

class SubscriptionRoutingPage extends StatefulWidget {
  const SubscriptionRoutingPage({
    super.key,
    required this.snapshot,
    required this.save,
  });
  final Map<String, dynamic> snapshot;
  final Future<void> Function(bool, List<String>) save;
  @override
  State<SubscriptionRoutingPage> createState() => _RoutingState();
}

class _RoutingState extends State<SubscriptionRoutingPage> {
  late final String active = widget.snapshot['active'];
  late final Map settings = widget.snapshot['routing'] ?? {};
  late bool enabled =
      settings['enabled'] == true &&
      (settings['order'] as List).contains(active);
  late final profiles = {
    for (final p in widget.snapshot['profiles'])
      p['id'] as String: p['label'] as String,
  };
  late final selected = <String>{
    active,
    ...List<String>.from(settings['order'] ?? profiles.keys),
  };
  late final order = <String>[
    ...{...selected, ...profiles.keys}..remove(active),
  ];
  bool saving = false, failed = false;
  Future<void> submit() async {
    setState(() {
      saving = true;
      failed = false;
    });
    try {
      await widget.save(enabled, [active, ...order.where(selected.contains)]);
      if (mounted) Navigator.pop(context, true);
    } catch (_) {
      if (mounted)
        setState(() {
          saving = false;
          failed = true;
        });
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
    appBar: AppBar(title: const Text('账号自动切换')),
    body: SafeArea(
      child: AbsorbPointer(
        absorbing: saving,
        child: Column(
          children: [
            Expanded(
              child: ReorderableListView.builder(
                padding: const EdgeInsets.all(16),
                buildDefaultDragHandles: false,
                header: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    SwitchListTile(
                      contentPadding: EdgeInsets.zero,
                      title: const Text('额度耗尽时切换'),
                      value: enabled,
                      onChanged: (v) => setState(() => enabled = v),
                    ),
                    const Text(
                      '仅限 MiniMax 订阅模型。切换时，本次请求的对话上下文将发送到备用账号，可能消耗该账号的额度或积分。',
                    ),
                    Card(
                      child: ListTile(
                        leading: const Icon(Icons.person_outline),
                        title: Text(profiles[active]!),
                        subtitle: const Text('当前首选 · 额度恢复后优先使用'),
                      ),
                    ),
                    const SizedBox(height: 16),
                    Text(
                      '备用账号',
                      style: Theme.of(context).textTheme.titleMedium,
                    ),
                    const Text('拖动左侧手柄调整顺序，仅尝试勾选的账号。'),
                    if (order.isEmpty) const ListTile(title: Text('请先添加另一个账号')),
                  ],
                ),
                itemCount: order.length,
                onReorderItem: (from, to) => setState(() {
                  order.insert(to, order.removeAt(from));
                }),
                itemBuilder: (context, i) {
                  final id = order[i];
                  return ListTile(
                    key: ValueKey(id),
                    leading: ReorderableDragStartListener(
                      index: i,
                      child: const SizedBox.square(
                        dimension: 44,
                        child: Icon(Icons.drag_handle),
                      ),
                    ),
                    title: Text(profiles[id]!),
                    trailing: Checkbox(
                      value: selected.contains(id),
                      onChanged: (v) => setState(() {
                        if (v == true) {
                          selected.add(id);
                        } else {
                          selected.remove(id);
                        }
                      }),
                    ),
                  );
                },
              ),
            ),
            if (failed) const Text('保存失败，请返回并刷新账号列表'),
            Padding(
              padding: const EdgeInsets.all(16),
              child: SizedBox(
                width: double.infinity,
                child: FilledButton(
                  onPressed: enabled && selected.length < 2 ? null : submit,
                  child: Text(saving ? '保存中…' : '保存'),
                ),
              ),
            ),
          ],
        ),
      ),
    ),
  );
}
