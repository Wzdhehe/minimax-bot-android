# Android 技能来源与更新验收

基于 78d73f7e，沿用 222f9248 引入的 ManagedSkillReceipts。构建前按 bunny-plugins/README.md 重新生成移动 bundle。旧包和数据库无需手动迁移。

## 实现依据

- MiniMax-AI/minimax-code 83d6ef82 的 packages/local-runtime/src/skills/roots.ts 为专属来源、全局和内置提供优先顺序。Android 的本地 SKILL.md 导入可选主聊、任务或全局。专属范围覆盖全局，全局覆盖内置，同一范围同名导入拒绝，停用后下一轮回落。插件保持官方 plugin:skill 全名。未开放任意工作区目录扫描、兼容代理目录或子 Agent 继承。
- packages/shared/src/local-runtime-managed-skills.ts 保持按会话加载。移动端再按主聊和任务分隔。同一会话切换来源后需要重新加载。进程重建不从聊天文字推断加载权限。脚本仍走 Ubuntu 审批。
- packages/local-runtime-v2/src/service/plugin-system/plugin/package/minimax-reader.ts 检查 hostCapability.version 和 requiredSkills。Android 展示未支持绑定，不能执行它们。WebUI 的 plugins/contracts/plugin-actions.ts 区分安装与更新。市场和本地 ZIP 更新先调用 previewUpdate 校验包，确认后复用同一份字节，并复查旧版本、摘要和市场授权有效期。显示技能、脚本名称、连接器、宿主绑定的差异。未比较同名脚本内容，不解析或安装任意跨插件依赖。
- 安装及启动仍完整校验归档。插件技能正文和资源采用进程内压缩快照，目录查询只读取元数据，访问时按技能展开。未测 Android PSS 或冷启动收益。
- 可信宿主可观察 SubagentStart/Stop、PreCompact/PostCompact 以及文件工具名称。任务批量委派按一次委派发送事件，PostCompact 只在实际压缩后发送。包内命令 Hooks 保持关闭。

## 验收

1. 分别导入三个同名 SKILL.md，写入不同标记，启用后重启。主聊和任务分别加载对应标记，管理页点开各条可独立查看。停用主聊专属技能，验证任务凭据仍有效，主聊需重新加载。
2. 选择同名更高版本 ZIP，检查新增、移除和依赖。取消后旧插件仍可用，确认后保留单项禁用，整个插件默认停用。检查过期下载、降级和不匹配的旧包均拒绝。
3. 真机复核大插件内存、真实市场账号切换、Ubuntu 审批中换包及进程回收。Linux Preview 与组件测试不覆盖这些设备条件。
