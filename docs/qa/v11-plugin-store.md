# V11 A · 安装升级一致性与聊天选择目录

基线 fix/v10-combined @ 42fed1c6c0fb38e545a06926d76c25b0d4a9c5af。独立分支 fix/v11-plugin-store。第一阶段 5bdc041a1188deb26f2cfb1a897ab6684ac4c39f。范围为 Bunny Android Preview 本地插件存储和目录。未改 Flutter、聊天桥、运行时调用、权限或构建脚本。

## B/C 对接

现有 bunny-preview.mjs 从 mobile.generated.mjs 导入 mobilePlugins，实例新增两个同步方法。B 从真实会话推导 assistant 或 task，使用可选的可信绑定字符串隔离账号代次和会话，最长 512 字符。两次必须一致，切账号后必须变化。省略绑定时仅做角色和本地版本校验。不得以客户端传入的 role、账号或路径代替宿主上下文。

```js
const items = plugins.composerCatalog(role, binding);
const choices = plugins.resolveSelections(role, body.selections, binding);
```

单参数 composerCatalog(role) 兼容分组约定，直接返回数组。B 的 composerCatalog 动作需包装为 {items}，按当前服务和权限再次过滤。发送、重试与异步等待结束时重新校验，拒绝已不可见项。未传 selections 返回空数组。最多 32 个输入，每字段最多 192 字符。仅接收白名单字段，按 kind、id、name 去重，逐项核对 revision，返回全新目录元数据。INVALID_SELECTION 表示格式错误，SELECTION_STALE 表示需要重选。目录不含正文、文件、执行函数、凭据对象或 epoch。描述来自不可信清单，仅供展示，禁止拼进系统指令。选择不会写入 Skill 读取回执，也不会调用工具、授权、启动 Guest 或联网。

以下 revision 仅为示意，须使用实时返回值。插件名来自清单，技能保留运行时规范名。

```json
{"items":[
  {"kind":"skill","id":"plugin:v11-demo","name":"v11-demo:outline","label":"v11-demo:outline","source":"v11-demo","description":"整理章节","revision":"r1"},
  {"kind":"plugin","id":"plugin:v11-demo","label":"v11-demo","source":"v11-demo","description":"整理章节","revision":"r2"}
]}
```
```json
{"selections":[{"kind":"skill","id":"plugin:v11-demo","name":"v11-demo:outline","revision":"r1"},{"kind":"plugin","id":"plugin:v11-demo","revision":"r2"}]}
```

复用 winners(role)，角色专属优先于全局用户项，全局用户项优先于内置项，同优先级冲突隐藏。内置和独立技能沿用实际 id。发布中、隔离中目录为空。无技能插件若声明可用远程工具也进入候选，显式空 tools 不视为可调用工具。仅凭本地清单无法判定在线授权。B 应以 runtimeSnapshot 的安装修订比对连接器，不能把选择修订当作 MCP 绑定修订。接入方可从 v11-demo.fixture.mjs 导入 demoInstall、demoZip、selectItem，参考 store-v11.test.mjs 的假传输。

## 入口与断点

|入口|实际调用链|能力与边界|
|---|---|---|
|市场|market_page → mobile_bridge → AccountBroker 下载 → plugins.install / previewUpdate|核对授权期限、包 SHA、树摘要、名称与版本。下载授权不等于工具授权。无额外市场备份|
|本地 ZIP|plugins_page → mobile_bridge → install / previewUpdate → parsePackage|官方 MiniMax V1 或 Agent Plugins 1.0。支持 Skill 和受限 HTTPS MCP，升级后默认停用，可回退一版|
|Git|GitSource → repository 列目录 → 选目录预览 → digest 确认 → install|公开 GitHub/GitLab，校验同仓库路径、提交和内容。插件支持上一版回退。独立 SKILL.md 只读正文，不附带脚本|

三路共用 /bunny/plugins、mobilePlugins 和 SQLite。V10 的 Git 预览把候选确认摘要作为 revision，Flutter 却与已安装 revision 比较，导致正常更新冲突。现返回已安装修订，确认摘要继续绑定候选包、安装代次、旧状态和来源。普通 ZIP 不能覆盖 Git，市场和本地不能互换。新安装加持久化随机代次，旧 V10 行沿用历史发布修订。停用、重新启用、单项切换、升级和回退均更新选择代次。

list.items[].blockers 新增静态提示，旧调用方可忽略。MCP_ENDPOINT 表示地址不符合 Android HTTPS 主机要求，请更换包或地址。MCP_UNAVAILABLE 表示缺少宿主支持。NO_DECLARED_TOOLS 表示显式工具白名单为空，需作者修订。SKILLS_DISABLED 提示手动启用相应技能。NO_MOBILE_CAPABILITY 提示检查 unsupported 和宿主要求。空数组不保证授权成功。升级差异列出实际声明的 MCP 服务及工具，未声明列表用 .* 表示需动态发现，不表示自动授权。只依据包声明、受支持脚本和宿主要求识别依赖，不安装依赖，不执行第三方脚本。

## 一致性证据

- 基线插件 72/72。先复现同字节重装沿用修订、Git 比对冲突、旧实例删除新版本、发布途中取消仍提交、旧回退预览覆盖新状态。加入回归后修复。
- 真实 SQLite 保存点中再次比对先前读取的校验和。并发冲突返回 CONFLICT，过期实例停止提供目录，须重新打开存储。仍以每个连接一个写入方为常规模式。enable/delete 可带 expectedRevision 对照 list 中的安装修订。不传时保持旧调用方式。
- 宿主可调用 plugins.request(payload, {signal, isCurrent})。isCurrent 为同步可信回调。排队、发布前和提交前检查，取消返回 CANCELLED，账号改变返回 ACCOUNT_CHANGED。当前共享桥仍须由主控传入这些选项，旧客户端没有新增的宿主取消信号。账号测试使用合成代次，不代表真实账号实测。
- 合成 v11-demo 1.0.0 初装停用，启用后可读 outline，选择零外发。模拟绑定后单独批准发现与 echo，tools/list 和 tools/call 各一次。停用后旧调用被拒，重启仍停用。无新读取回执。2.0.0 增加 write 声明，发布取消、切账号或注入 disk_full 后仍为 1.0.0 启用，备份表零行。成功升级为 2.0.0 停用，回退至 1.0.0 停用，重新启用后旧审批失效，可重新预览安装。
- 独立目录 v11-owned-* 中正常解析和损坏 ZIP 后仅保留原 sibling.txt，未残留 .read-*。测试只删除自己的标记及空测试目录。移动版用 memfs，未扫描用户设备。真实断电、设备存储、外部市场、OAuth、付费模型、手机和 APK 未验证。

## 复跑

Node 24，预备锁定依赖与本机固定检出。OFFICIAL 为 83d6ef829e74471eef2ab0adfac9fad361c71967，WEBUI 为 78ff70e617f6a778b799f2759d4b362de9fa512f。使用固定运行时源码 PIN_SOURCE、Linux SQLite 插件 SQLITE_SO 和 WRAPPER_CJS 的绝对路径。首次稀疏工作树缺运行时源码，补齐同一 SHA 文件后复跑。未修改生成物。

```bash
set -e
export OFFICIAL WEBUI
export TMPDIR=$(mktemp -d)
P=dsh-go/tooling/bunny-plugins
N=dsh-go/tooling/android-node-probe
(cd "$P" && node build.mjs && node --test mobile.test.mjs test.mjs store-v10.test.mjs store-v11.test.mjs && TEST_BUNDLE=1 node --test test.mjs)
node --test "$N"/test-bunny-{mcp-android,tool-runtime-v2,tool-runtime-wiring}.mjs
out="$TMPDIR/preview"
(cd "$N" && node test-bunny-store.mjs --preview "$out" "$PIN_SOURCE")
python3 "$P/test-store-preview.py" "$out" "$SQLITE_SO" "$WRAPPER_CJS"
python3 "$N/test-bunny-mcp-chain-preview.py" "$out" "$SQLITE_SO" "$WRAPPER_CJS"
```

最终插件 85 通过，另打包版 26 通过（重复覆盖），MCP 34 通过，各 0 失败、0 跳过。Linux Preview 两条通过，0 失败、0 跳过。聊天目录由 A 的生成模块直接验证，实际聊天命令与输入框待 B/C 联调。
