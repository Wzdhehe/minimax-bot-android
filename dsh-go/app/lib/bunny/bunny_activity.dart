// SPDX-License-Identifier: AGPL-3.0-only
typedef BunnyActivity = (String, String);

const _actions = <String, BunnyActivity>{
  'prepare_assignment_stop': ('正在申请暂停任务', 'Requesting permission to pause a task'),
  'prepare_assignment_cancel': ('正在申请取消任务', 'Requesting permission to cancel a task'),
  'prepare_assignment_send': ('正在申请追加指令', 'Requesting permission to send instructions'),
  'assignment_create': ('正在安排任务', 'Arranging a task'),
  'assignment_replan': ('正在调整计划', 'Revising the plan'),
  'assignment_summary': ('正在汇总任务进度', 'Summarizing task progress'),
  'session_list': ('正在查看任务列表', 'Checking tasks'),
  'session_get': ('正在查看任务详情', 'Checking task details'),
  'session_messages': ('正在查看会话记录', 'Reading conversation history'),
  'task': ('正在安排协作', 'Coordinating helpers'),
  'task_append': ('正在追加指令', 'Sending instructions'),
  'task_output': ('正在查看任务结果', 'Checking task results'),
  'task_stop': ('正在停止子任务', 'Stopping a subtask'),
  'web_search': ('正在处理联网搜索', 'Handling a web search'),
  'web_fetch': ('正在获取网页内容', 'Fetching a page'),
  'browser': ('正在处理浏览器操作', 'Handling a browser action'),
  'phone_flow': ('正在处理手机操作', 'Handling a phone action'),
  'search_files': ('正在查找文件', 'Searching files'),
  'read_attachment': ('正在读取附件', 'Reading an attachment'),
  'read_deliverable': ('正在读取交付文件', 'Reading a deliverable'),
  'run_code': ('正在处理代码执行请求', 'Handling a code run'),
  'mmx': ('正在调用 MMX', 'Using MMX'),
  'cron_create': ('正在安排定时任务', 'Scheduling a task'),
  'work_ledger': ('正在处理工作记录', 'Working with the ledger'),
  'remember': ('正在整理记忆', 'Organizing memory'),
  'bunny_task_space_create': ('正在创建事项', 'Creating a project'),
  'bunny_task_space_context_read': ('正在查看事项背景', 'Reading project context'),
  'ubuntu_exec': ('正在处理 Ubuntu 命令', 'Handling an Ubuntu command'),
  'ubuntu_skill': ('正在处理 Ubuntu 技能', 'Handling an Ubuntu skill'),
};

BunnyActivity? bunnyActivity(Object? value) {
  if (value is! Map || value['tool'] is! String) return null;
  final tool = value['tool'] as String;
  final title = value['title'];
  final named = title is String && title.isNotEmpty && title.length <= 100;
  final zh = named ? '《$title》' : '任务';
  final en = named ? '“$title”' : 'task';
  final done = value['done'] == true;
  return switch (tool) {
    'assignment_stop' => done ? ('已暂停$zh', 'Paused $en') : ('正在暂停$zh', 'Pausing $en'),
    'assignment_cancel' => done ? ('已取消$zh', 'Cancelled $en') : ('正在取消$zh', 'Cancelling $en'),
    'assignment_send' =>
      done ? ('已向$zh追加指令', 'Sent instructions to $en') : ('正在向$zh追加指令', 'Sending instructions to $en'),
    _ => _actions[tool] ?? ('正在处理工具请求', 'Handling a tool request'),
  };
}

// Only inspect a bounded tail on timeline updates. Never display arguments or reasoning.
BunnyActivity? bunnyTaskActivity(List<Map<String, dynamic>> events) {
  final finished = <String>{};
  for (final event in events.reversed.take(64)) {
    final type = event['type'];
    if (const {'round.started', 'round.ended', 'task.ended', 'message.assistant', 'message.user'}.contains(type)) break;
    final payload = event['payload'];
    if (payload is! Map) continue;
    final id = payload['toolCallId'];
    if (id is! String || id.isEmpty) continue;
    if (type == 'tool.finished') finished.add(id);
    if (type == 'tool.started' && !finished.contains(id)) {
      // Same public display metadata as the task timeline, never infer from inputs.
      final description = payload['description'];
      if (description is String && description.length <= 240) {
        final text = description.replaceAll(RegExp(r'[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]', unicode: true), ' ').trim();
        if (text.isNotEmpty) return (text, text);
      }
      return bunnyActivity({'tool': payload['name']});
    }
  }
  return null;
}
