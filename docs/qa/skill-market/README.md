# Bunny Skills 与插件市场交接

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
