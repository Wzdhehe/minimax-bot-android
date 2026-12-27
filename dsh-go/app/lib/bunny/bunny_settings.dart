// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:shared_preferences/shared_preferences.dart';

import '../l10n/l10n.dart';
import 'bunny_mmx.dart';

import 'bunny_theme.dart';

const bunnyPermissionModes = ['default', 'auto', 'bypassPermissions'];

String bunnyPermissionShort(BuildContext context, String mode) {
  final zh = Localizations.localeOf(context).languageCode == 'zh';
  return switch (mode) {
    'auto' => zh ? '自动' : 'Auto',
    'bypassPermissions' => zh ? '完全' : 'Full',
    _ => zh ? '询问' : 'Ask',
  };
}

String bunnyPermissionTitle(BuildContext context, String mode) {
  final zh = Localizations.localeOf(context).languageCode == 'zh';
  return switch (mode) {
    'auto' => zh ? '自动' : 'Auto',
    'bypassPermissions' => zh ? '完全访问' : 'Full access',
    _ => zh ? '询问' : 'Ask',
  };
}

String bunnyPermissionDescription(BuildContext context, String mode) {
  final zh = Localizations.localeOf(context).languageCode == 'zh';
  return switch (mode) {
    'auto' => zh ? '前台可自动浏览公开网页。生图、语音合成可自动计费，视频和 Ubuntu 操作需确认' : 'Public browsing can run automatically in the foreground. Images and speech may incur charges automatically. Video and Ubuntu require confirmation.',
    'bypassPermissions' => zh ? '生图、语音、视频可自动计费。前台可自动浏览公开网页。Ubuntu 操作、手机操控、记忆与账本写入、计划变更和部分任务操作仍需确认' : 'Media may incur charges automatically. Public browsing can run automatically in the foreground. Ubuntu, phone control, memory and ledger writes, schedule changes and some task actions still require confirmation',
    _ => zh ? '敏感操作需确认' : 'Confirm sensitive actions',
  };
}

IconData bunnyPermissionIcon(String mode) => switch (mode) {
  'auto' => Icons.shield_moon_outlined,
  'bypassPermissions' => Icons.gpp_maybe_outlined,
  _ => Icons.shield_outlined,
};

/// Credentials stay in the native MMX provider store.
class BunnySettings {
  BunnySettings({Future<SharedPreferences> Function()? prefs}) : _prefs = prefs ?? SharedPreferences.getInstance;
  static const micPrefsKey = 'bunny_asr_mic';
  final Future<SharedPreferences> Function() _prefs;

  Future<bool> readShowMic() async {
    try {
      final prefs = await _prefs();
      return prefs.getBool(micPrefsKey) ?? true;
    } catch (_) {
      return true;
    }
  }

  Future<void> writeShowMic(bool value) async {
    final prefs = await _prefs();
    await prefs.setBool(micPrefsKey, value);
  }

  Future<bool> immediateSend() async {
    try {
      return (await _prefs()).getBool('bunny_send_now') ?? false;
    } catch (_) {
      // A missing setting must never interrupt a running task.
      return false;
    }
  }

  Future<void> setImmediateSend(bool enabled) async {
    if (!await (await _prefs()).setBool('bunny_send_now', enabled)) throw StateError('preferences');
  }

  Future<int> archiveDays() async {
    try {
      return (await _prefs()).getInt('bunny_archive_days') ?? 7;
    } catch (_) {
      return 7;
    }
  }

  Future<void> setArchiveDays(int days) async {
    if (!await (await _prefs()).setInt('bunny_archive_days', days)) throw StateError('preferences');
  }

  static const taskSeenPrefsKey = 'bunny_task_seen';

  Future<void> clearTaskSeen() async {
    await (await _prefs()).remove(taskSeenPrefsKey);
  }

  /// Last event sequence the user actually saw per task session. Opening the
  /// sidebar never writes here; only loading task detail pages does.
  Future<Map<String, int>> readTaskSeenSeqs() async {
    try {
      final prefs = await _prefs();
      final raw = prefs.getString(taskSeenPrefsKey);
      if (raw == null || raw.isEmpty) return {};
      final decoded = jsonDecode(raw);
      if (decoded is! Map) return {};
      final result = <String, int>{};
      decoded.forEach((key, value) {
        if (key is String && key.isNotEmpty && value is int && value > 0) result[key] = value;
      });
      return result;
    } catch (_) {
      return {};
    }
  }

  Future<void> writeTaskSeenSeq(String sessionId, int seq) async {
    if (sessionId.isEmpty || seq <= 0) return;
    try {
      final prefs = await _prefs();
      final current = await readTaskSeenSeqs();
      if (seq <= (current[sessionId] ?? 0)) return;
      current[sessionId] = seq;
      await prefs.setString(taskSeenPrefsKey, jsonEncode(current));
    } catch (_) {}
  }
}

class BunnySettingsPage extends StatefulWidget {
  const BunnySettingsPage({
    super.key,
    required this.settings,
    this.tools,
    this.toolsOnly = false,
    this.voiceOnly = false,
  });
  final bool toolsOnly, voiceOnly;

  final BunnySettings settings;
  final Map<String, dynamic>? tools;

  @override
  State<BunnySettingsPage> createState() => _BunnySettingsPageState();
}

class _BunnySettingsPageState extends State<BunnySettingsPage> {
  bool _showMic = true;
  bool _loaded = false;
  bool? _voiceReady;
  bool get _zh => Localizations.localeOf(context).languageCode == 'zh';
  String _label(String zh, String en) => _zh ? zh : en;

  @override
  void initState() {
    super.initState();
    if (widget.toolsOnly) return;
    BunnyMmx.ready().then((ready) {
      if (mounted) setState(() => _voiceReady = ready);
    });
    widget.settings.readShowMic().then((show) {
      if (mounted) {
        setState(() {
          _showMic = show;
          _loaded = true;
        });
      }
    });
  }

  Future<void> _toggleMic(bool value) async {
    setState(() => _showMic = value);
    try {
      await widget.settings.writeShowMic(value);
    } catch (_) {
      if (mounted) setState(() => _showMic = !value);
    }
  }

  String _toolTitle(String name) => switch (name) {
    'conversation_search' => lookupL10n(Localizations.localeOf(context)).bunnyHistorySearch,
    'conversation_read' => lookupL10n(Localizations.localeOf(context)).bunnyHistoryRead,
    'remember' => lookupL10n(Localizations.localeOf(context)).bunnyNotesMemory,
    'work_ledger' => lookupL10n(Localizations.localeOf(context)).bunnyNotesLedger,
    'bunny_task_space_list' => _label('列出事项', 'List spaces'),
    'bunny_task_space_get' => _label('查看事项', 'Inspect space'),
    'bunny_task_space_create' => _label('创建事项', 'Create space'),
    'bunny_task_space_update' => _label('修改事项', 'Edit space'),
    'bunny_task_space_context_read' => _label('读取事项简报', 'Read brief'),
    'bunny_task_space_context_write' => _label('更新事项简报', 'Update brief'),
    'bunny_task_model_list' => _label('列出工作模型', 'List task models'),
    'bunny_task_model_set' => _label('切换工作模型', 'Change task model'),
    'self_reminder' => _label('单次回访', 'One-time check'),
    'cron_read' => _label('查看定时计划', 'View schedules'),
    'cron_create' => _label('新建定时计划', 'Create schedule'),
    'cron_update' => _label('调整定时计划', 'Update schedule'),
    'cron_delete' => _label('删除定时计划', 'Delete schedule'),
    'ask_user' => _label('向用户提问', 'Ask user'),
    'background_task' => _label('派给工作模型', 'Delegate task'),
    'run_code' => _label('运行代码', 'Run code'),
    'read' => _label('按行读取文件', 'Read file lines'),
    'write' => _label('写入文件', 'Write file'),
    'edit' => _label('精确替换文本', 'Edit file'),
    'grep' => _label('搜索文件内容', 'Search file contents'),
    'mmx' => _label('MMX 多媒体工具', 'MMX media tools'),
    'web_search' => _label('联网搜索', 'Web search'),
    'web_fetch' => _label('读取网页', 'Read webpage'),
    'glob' => _label('按路径查找文件', 'Find files by path'),
    'deliver_file' => _label('保存交付文件', 'Save deliverable'),
    'list_deliverables' => _label('查看交付文件', 'List deliverables'),
    'search_files' => _label('搜索附件与交付文件', 'Search files'),
    'read_deliverable' => _label('读取交付文件', 'Read deliverable'),
    'edit_deliverable' => _label('修改交付文件', 'Edit deliverable'),
    'rename_deliverable' => _label('重命名文件', 'Rename file'),
    'move_deliverable' => _label('移动文件', 'Move file'),
    'rename_folder' => _label('重命名文件夹', 'Rename folder'),
    'move_folder' => _label('移动文件夹', 'Move folder'),
    'delete_deliverable' => _label('删除文件', 'Delete file'),
    'delete_folder' => _label('删除文件夹', 'Delete folder'),
    'list_attachments' => _label('查看本轮附件', 'List attachments'),
    'read_attachment' => _label('读取附件内容', 'Read attachment'),
    _ => name,
  };

  String _toolRole(String role) => switch (role) {
    'assistant' => _label('助手', 'Assistant'),
    'worker' => _label('工作模型', 'Worker'),
    _ => role,
  };

  String _toolRisk(String risk) => switch (risk) {
    'destructive' => _label('删除，移到回收站', 'Moves to Trash'),
    'sensitive' => _label('敏感操作，受权限模式约束', 'Sensitive, permission-gated'),
    'write' => _label('写入文件', 'Writes files'),
    _ => _label('无文件写入', 'No file writes'),
  };

  String _toolStatus(Map item, String role) {
    final availability = item['availability'];
    final info = availability is Map ? availability[role] : null;
    if (info is! Map) return _label('不可用', 'Unavailable');
    if (info['exposed'] == true) {
      final requires = item['requires'];
      final req = requires is Map && requires[role] is List ? (requires[role] as List) : const [];
      if (req.contains('not-greeting')) return _label('可用（普通请求）', 'Available (regular requests)');
      return _label('可用', 'Available');
    }
    return switch ('${info['reason']}') {
      'assistant-model-required' => _label('未选择助手模型', 'Assistant model not selected'),
      'worker-model-required' => _label('未选择工作模型', 'Worker model not selected'),
      'current-attachment-required' => _label('需要本轮本地附件', 'Needs a local attachment this turn'),
      'greeting-hidden' => _label('问候或致谢时不提供', 'Hidden for greetings'),
      _ => _label('不可用', 'Unavailable'),
    };
  }

  Widget _toolList(BuildContext context) {
    final colors = Theme.of(context).colorScheme;
    final items = (widget.tools?['items'] as List? ?? const [])
        .whereType<Map>()
        .map((e) => Map<String, dynamic>.from(e))
        .toList();
    if (items.isEmpty) {
      return Padding(
        padding: const EdgeInsets.only(top: 8),
        child: Text(
          _label('连接运行后显示可用工具范围。', 'Available tool scope appears after connecting to the runtime.'),
          style: TextStyle(fontSize: 13, color: colors.onSurfaceVariant, height: 1.45),
        ),
      );
    }
    return Column(
      children: [
        for (final item in items)
          Builder(
            builder: (context) {
              final name = '${item['name'] ?? ''}';
              final roles = (item['roles'] as List? ?? const []).whereType<String>().toList();
              final inputs = (item['inputs'] as List? ?? const []).whereType<String>().toList();
              final status = roles.map((role) => '${_toolRole(role)}：${_toolStatus(item, role)}').join(' · ');
              final risk = name == 'remember' || name == 'work_ledger'
                  ? lookupL10n(Localizations.localeOf(context)).bunnyNotesApproval
                  : name == 'self_reminder' || (name.startsWith('cron_') && name != 'cron_read')
                  ? _label('修改计划前始终确认', 'Always confirm schedule changes')
                  : _toolRisk('${item['risk'] ?? ''}');
              final detail =
                  '$risk · ${_label('输入', 'Inputs')}：${inputs.isEmpty ? _label('无', 'none') : inputs.join('、')}';
              return ListTile(
                key: Key('bunny.settings.tool.$name'),
                dense: true,
                contentPadding: EdgeInsets.zero,
                title: Text(
                  '${_toolTitle(name)} · $name',
                  style: const TextStyle(fontSize: 14, fontWeight: FontWeight.w600),
                ),
                subtitle: Column(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    const SizedBox(height: 2),
                    Text(status, style: TextStyle(fontSize: 12, color: colors.onSurfaceVariant, height: 1.35)),
                    Text(detail, style: TextStyle(fontSize: 11.5, color: colors.onSurfaceVariant, height: 1.35)),
                  ],
                ),
              );
            },
          ),
      ],
    );
  }

  @override
  Widget build(BuildContext context) {
    final l = lookupL10n(Localizations.localeOf(context));
    final colors = Theme.of(context).colorScheme;
    return ScrollConfiguration(
      behavior: bunnyNoStretchScrollBehavior,
      child: Scaffold(
        appBar: AppBar(
          title: Text(
            widget.toolsOnly
                ? l.bunnyNavTools
                : widget.voiceOnly
                ? l.bunnyNavVoice
                : l.bunnyPrefVoice,
          ),
        ),
        body: Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 740),
            child: ListView(
              padding: const EdgeInsets.fromLTRB(20, 12, 20, 28),
              children: [
                if (!widget.toolsOnly) ...[
                  ListTile(
                    contentPadding: EdgeInsets.zero,
                    title: Text(l.bunnyExecMmxTitle),
                    subtitle: Text([
                      _label('MMX CLI 和语音输入共用所选凭据。', 'MMX CLI and voice input share credentials.'),
                      if (_voiceReady != null)
                        _voiceReady! ? _label('凭据已配置', 'Credentials configured')
                            : _label('请在 MMX CLI 配置凭据', 'Configure credentials in MMX CLI'),
                    ].join('\n')),

                  ),
                  SwitchListTile(
                    key: const Key('bunny.settings.mic'),
                    contentPadding: EdgeInsets.zero,
                    title: Text(l.bunnyExecMic),
                    subtitle: Text(l.bunnyExecMicHint),
                    value: _showMic,
                    onChanged: !_loaded ? null : _toggleMic,
                  ),
                ],
                if (!widget.voiceOnly) ...[
                  if (!widget.toolsOnly) const Divider(height: 34),
                  Text(
                    _label('工具与能力', 'Tools & capabilities'),
                    style: Theme.of(context).textTheme.titleMedium?.copyWith(fontWeight: FontWeight.w700),
                  ),
                  const SizedBox(height: 6),
                  Text(
                    _label(
                      '按角色和当前配置显示可用范围。每轮请求会根据是否问候、是否选择工作模型及本轮本地附件动态下发，不会每条消息发送全部工具。',
                      'Shows scope by role and current configuration. Each request dynamically exposes tools by greeting, worker-model selection and current-turn local attachments instead of sending every tool every time.',
                    ),
                    style: TextStyle(fontSize: 13, color: colors.onSurfaceVariant, height: 1.45),
                  ),
                  const SizedBox(height: 8),
                  KeyedSubtree(key: const Key('bunny.settings.tools'), child: _toolList(context)),
                ],
              ],
            ),
          ),
        ),
      ),
    );
  }
}
