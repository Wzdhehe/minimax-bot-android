// SPDX-License-Identifier: AGPL-3.0-only
// Public metadata describes intent. Only the live host can supply capabilities.
class MarketCompatibility {
  const MarketCompatibility({required this.remote, this.signedIn, this.ubuntu});
  final bool remote;
  final bool? signedIn, ubuntu;

  Map<String, dynamic> describe(
    List<String> labels, {
    bool scripts = false,
    bool installed = false,
    bool connected = false,
    bool needsDownload = false,
  }) {
    final mcp = labels.contains('MCP');
    final usable = labels.contains('Skills') || (remote && mcp);
    final skipped = labels.where((s) => s != 'Skills' && !(s == 'MCP' && remote)).toList();
    final reasons = <String>[
      if (!usable)
        '当前设备无法运行此插件'
      else if (skipped.isNotEmpty)
        '部分兼容'
      else if (!installed)
        '已声明的能力受支持，安装时核验'
      else
        '已安装能力兼容',
      if (skipped.isNotEmpty) '未开放：${skipped.join('、')}',
      if (mcp && remote && !connected) '需要配置 MCP 并授权',
      if (scripts)
        switch (ubuntu) {
          true => '脚本需 Ubuntu 执行授权',
          false => '脚本需要启用可用的 Ubuntu 环境',
          null => '脚本需检查 Ubuntu 状态',
        },
      if (usable && needsDownload)
        switch (signedIn) {
          true => '下载需账号授权',
          false => '请先登录 MiniMax 账号',
          null => '下载前需确认账号状态',
        },
    ];
    return {
      'supported': usable,
      if (mcp) 'mcpSupported': remote,
      if (needsDownload && signedIn != null) 'needsLogin': !signedIn!,
      'compatibility': reasons.join(' · '),
    };
  }
}
