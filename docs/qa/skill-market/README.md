# Bunny Skills 与插件市场交接

## 会话技能加载记录 · 基于 41f91d5

移动构建直接导入官方 MiniMax-AI/minimax-code 固定版本 83d6ef82 的 packages/shared/src/local-runtime-managed-skills.ts 中的 ManagedSkillReceipts。主聊和每个任务用各自的 sessionId 记录已读取的技能。最近 16 个有效名称可进入提示词，工具调用仍从运行时检查全部有效记录。

1. 模型单独调用 skill，读取当前启用版本。读取成功、调用后的 Hook 与账号校验通过才记入。普通消息、管理页预览、历史文字和审批卡无法写入记录。
2. skill_list_files、skill_read_file、skill_run 检查同会话记录。缺少记录时返回 SKILL_REQUIRED。脚本还需走原有 Ubuntu 计划和审批，审批续跑时再次校验。
3. 插件更换、启停或删除使该包记录失效。任务结束、历史重置、切换任务项目和上下文压缩清理相关会话。清理期间尚未结束的读取不能补写旧记录。
4. 移动端进程重建后重新加载技能。当前持久历史缺少可验证的完整技能读取证据，暂不从历史恢复记录。后续再验证官方的预加载、按保留历史恢复和多作用域选择。

## 69e1208 审查回归 · 集成基线 fd21bd2

| 审查项 | 当前处理与验收点 |
| --- | --- |
| BUG-1 | 独立 SKILL.md 要求 YAML 顶层名称合法、描述为非空字符串，并与官方注册名一致。空名称、列表或数字返回 INVALID_SKILL。 |
| BUG-2、10 | 连接器由 Android 管理。插件启用后还需单独登记服务。Flutter 从账号和当前插件快照匹配服务、修订、传输和地址，要求启用并满足登录条件。配置就绪不保证网络可达。 |
| BUG-3 | 已损坏记录阻止同名安装。清理后可以重新导入。 |
| BUG-4、7 | 安装解析报告不支持的服务类型、地址、名称或静态请求头。包内命令 Hooks 不进入运行快照，宿主规则保留在可信入口。 |
| BUG-5 | 任务终态释放 MCP 会话，取消后也释放。运行时测试连续结束 300 个会话。 |
| BUG-6 | 隔离损坏服务行。同步失败时暂时停用插件能力，保留普通对话，后续管理请求尝试恢复。共享存储或发布失败仍可能影响整个插件目录。 |
| BUG-8 | 未声明工具列表时允许受控发现，显式空列表拒绝全部。手动服务和插件遵循同一规则。 |
| BUG-9 | 移动技能开启时只公布 skill_run，内部沿用 Ubuntu 授权执行路径。 |

Node 覆盖目录、发布和生命周期，Flutter 覆盖连接器配置与市场游标，JVM 覆盖账号和模拟传输。Linux Preview 使用模拟供应商及宿主桥，覆盖技能导入、重启、删除和 MCP 发现与审批。仍需 Android 安装包、真机账号切换、Keystore、真实 OAuth 回调和远程服务验证。

后续对齐官方需验证多来源技能作用域与加载记录恢复、包格式和限额、持久工具命名、连接复用、按服务超时及 OAuth 自动发现。stdio 和命令 Hooks 仍关闭。

## 历史交接

基线 aa18827708d2131ea517496a3106152125da48e5。最后一个提交包含共享入口。没有改 MCP 实现、Android 网络代理、账号令牌或 Ubuntu 隔离策略。生成物不入库，合并后按照 dsh-go/tooling/bunny-plugins/README.md 重新生成移动端 bundle，再构建 Preview 或 APK。

## 参照和实测

- MiniMax-AI/minimax-code 83d6ef829e74471eef2ab0adfac9fad361c71967 的 packages/local-runtime/src/skills/registry.ts 提供 listSkillFiles 和 readSkillFile。V2 plugin-system 的 preparePublication 和 publishPreparedRuntime 用于对照快照发布边界。
- mcode-webui/minimax-code 8d50a4c0f554096d6fd1ef9225bb1419fb47b653 的 plugin-actions.ts 和 plugin-action-inventory.md 用于对照文件定位和市场可见性。构建沿用项目原有固定版本。
- 匿名 GET https://agent.minimax.cn/minimax-cloud/api/v1/marketplace/plugins ，source=1、limit=50、skill_limit=1。分别使用原参数和增加 desktop_version=3.1.24 的参数逐页读取，两次各 82 个插件，名称版本集合相同。46 个只声明 Skills，23 个 Skills 加 App，2 个 Skills 加 Hooks，2 个 Skills 加 MCP，9 个仅 App。仅代表本次公开响应，不推断登录后目录或后续版本。未修改客户端版本声明。

## 工具和权限

- skill 保持原契约。主聊与任务可用 skill_list_files({name}) 和 skill_read_file({name,path,offset,limit})。使用 plugin:skill 名称、精确相对路径和从 1 开始的行号。默认 100 行、最多 200 行，单页最多 12000 个 UTF-16 单元。超长单行返回 line_too_long。结果不可充当授权。
- 仅读取已启用包快照的 SKILL.md 及受控资源。资源沿用 49 文件、120 KiB 限制。资源不符合 Ubuntu 约束时可回退到独立只读文档索引，支持中文文件名，incomplete 表示目录可能不全。禁止宿主路径、过期快照、二进制正文和递归调用。
- skill_run({skill,script,arguments,timeout_ms}) 仅在有 Skills 且任务已提供 ubuntu_skill 时注册，在审批签名之前归一为 ubuntu_skill，沿用原计划、租约、审批、执行和文件交付。没有增加任意命令运行入口。
- 安装和升级默认停用，升级保留同名 Skill 禁用选择，新增技能、脚本、服务器和新增未支持能力在已安装页列出。

## 一致性与并行开发

移动端插件库串行校验和准备候选快照。宿主提供 syncPlugins 时，在发布窗口阻止交叉操作，运行时先同步，SQLite 单行提交成功后切换内存对象。失败补偿发布上一快照，补偿失败时阻断调用，下次管理请求尝试恢复。重启从校验过的持久记录重建。外部 Hooks 已产生的副作用和外部服务状态不在本地 SQLite 事务内。负责 MCP 的同事请保留 bunny-preview.mjs 的发布回调，避免二次同步。MCP 已连接与否仍须由宿主提供真实状态，目前仅识别运行时存在及配置需求。

发现页先显示可用缓存，后台按页刷新，滚动加载，300 ms 搜索防抖。SQLite 仅缓存公开目录字段，至多 20 页。详情、版本、账号和安装授权均重新判断。实际脚本依赖以安装解析和设备状态为准。

## 验证

Node 540 项通过，含移动插件 18 项及故障注入。Flutter 4 项通过，使用 --no-pub --no-test-assets。Linux Preview 集成通过。未构建 APK，未进行真实账号授权、Android 真机、真实 MCP 服务或 Ubuntu 设备脚本验收。

```bash
set -eu
m=dsh-go/tooling/android-node-probe
h=dsh-go/runtime/minimax-bot-host
node --test --test-concurrency=2 $m/test-bunny-{chief-runtime,chief-v2,dispatch-browser,tool-runtime-v2,tool-runtime-wiring,autonomy,chief-mobile,continuity,attachments,authorized-files,browser,chief,context-safety,context-usage,context,coordinator,harness,local-files,model-budget,model-media,overwrite,permission-decisions,permission,phone,preview-ask,run-code,timeline,tools}.mjs $h/bunny-*.test.mjs dsh-go/tooling/bunny-plugins/mobile.test.mjs
(cd dsh-go/app && flutter test test/bots/bunny_skill_market_test.dart)
```

真机请验证断网重进市场、多个分页、账号切换后的下载授权、更新后禁用项及新增能力提示。分别在 Ubuntu 不可用、询问、任务授权模式验证 skill_run，并在审批前撤销插件，确认旧脚本不能执行。
