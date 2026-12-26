<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V2 测试环境与边界（ENVIRONMENT）

采集时间：2026-12-26（UTC）。所有可执行结果均来自本页描述的 **Linux 宿主 Node.js / Chromium** 环境，不是 Android 真机、模拟器、Flutter 或 Kotlin/JNI 验收。

## 1. 宿主与资源

| 项目 | 实测值 |
| --- | --- |
| 操作系统 | Debian 12（Linux 5.10.134-18.0.15.lifsea8.x86_64，x86_64） |
| CPU | `nproc` = 2；cgroup v1 配额 `cpu.cfs_quota_us=130000` / `cpu.cfs_period_us=100000` → **1.3 核** |
| 内存 | `MemTotal` 5,242,880 kB（5.0 GiB）；cgroup `memory.limit_in_bytes=5234491392`（4.875 GiB） |
| 工作区 | `/workspace` 挂载 500G，任务开始时已用 3%；任务自控目标 ≤4 GiB，交付前清理官方快照与临时目录 |
| Node.js | v22.19.0（`node:sqlite` 的 ExperimentalWarning 属预期） |
| Python | 3.11.2（pandas / openpyxl / python-docx / python-pptx / pypdf / matplotlib / reportlab / playwright） |
| Chromium | Chrome for Testing 159.0.8154.6（`/usr/local/bin/chromium`，无头） |
| Playwright | Python 包位于 `/usr/local/lib/python3.11/dist-packages/playwright`；Node 包位于 `/usr/local/lib/node_modules`；本套件浏览器场景只使用 Python 包 |
| Git | 基线仓库 `/workspace/repo` HEAD `250a14782fa3a0e70b081a351b203e56c8a28b08`（tarball 派生，提交信息记录上游基线） |

实测约束：单条前景 bash 命令约 270 秒上限；因此所有长任务（15 分钟 soak、崩溃注入、浏览器夹具）均由后台任务或 Node 子进程驱动，并按段持久化。

## 2. 基线与工作树

| 项目 | 值 |
| --- | --- |
| 上游仓库 | `Wzdhehe/minimax-bot-android` |
| 基线分支 | `feat/t-plugins` |
| 基线提交 | `7017a4b6ed7abbd4a568900c9792be33e70b8220` |
| 基线仓库形态 | `/workspace/repo` 由上游 tarball 派生；为控制体积排除了 `dsh-go/app/test`；提交 `250a1478…` |
| 改动工作树 | `/workspace/worktree-v2`（git worktree，分支 `qa/reliability-v2`，固定基线） |
| 允许新增目录 | `dsh-go/tooling/bunny-reliability/`、`docs/qa/reliability-v2/` |
| 未修改 | 产品源码、已有产品测试、Flutter / Kotlin / JNI / Gradle、AndroidManifest、CI、上游 pin、权限隔离策略、`docs/HANDOFF.md`、`docs/BUNNY-ROADMAP.md` |
| 未推送 | 所有改动只存在于本地 worktree，未 push 到任何共享分支 |

## 3. 依赖与隔离

- `dsh-go/tooling/mobile-runtime-bundle/node_modules` 用 `npm ci --ignore-scripts --no-audit --no-fund` 安装（284 个包，约 258 MB，239 个顶层目录）。依赖只用于加载仓库内的运行时模块；不进入任何交付压缩包或补丁。
- 网络：沙箱不能直连 pypi.org；测试不访问外网、不下载 SDK/系统镜像、不调用真实收费模型。
- 模型 Provider：所有场景使用本地回环（127.0.0.1）假 broker `fixtures/fake-broker.mjs`，测试 token 为 `reliability-test-token`，不读取环境中的真实 API Key，不使用真实用户数据或凭据。
- SQLite：真实 `node:sqlite`（`:memory:` 或系统临时目录，场景结束清理），产品状态机、调度器、权限存储、交付物存储、历史和压缩模块均为真实源码。
- 浏览器：`v2-07` 使用 Playwright + 本地无头 Chromium 加载**生产资产** `dsh-go/app/android/app/src/bunny/assets/bunny-browser.js`（18,195 字节）。夹具页面全部通过 Playwright `route` 拦截 `https://fixture.example` 提供，`ignoreHTTPSErrors`，每个 case 新建 context/page/server；任何非 `fixture.example` 请求都会被记录为 violation 并使 case 失败，任何 `download` 事件同样判失败。**该证据不替代 Android WebView 真机验收**：APK 额外施加 CSP（`script-src/frame-src/form-action none`），宿主 Chromium 无法覆盖。

## 4. 官方快照（V2.5 差异审计输入）

| 项目 | 值 |
| --- | --- |
| 官方仓库 | `MiniMax-AI/minimax-code` |
| 官方审计提交 | `787f87af8420e55fb7f3c51e254db696e6eb3ab2` |
| 获取方式 | `codeload.github.com` tarball 34,744,918 字节，解压 99 MB（含 24 个 packages、tui、docs、test）；审计完成后删除 tarball 与解压树以保配额 |
| 移动端上游 pin | `mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628`（tree `5d79407f…`），来源 `dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs:35` 与 `docs/UPSTREAM-RUNTIME.md:25,51` |
| 版本关系 | 官方审计提交与移动端 pin 不是同一提交；所有 PARTIAL/DIFF 判定只针对审计快照，不能直接推断移动端 pin 版本的实现 |

## 5. 资源保护与并发策略

- `node --test --test-concurrency=1`：1.3 核下所有测试文件串行，文件内用例也串行；业务并发仍由场景显式测试 1/2/4/8。
- Node 堆上限：`NODE_OPTIONS=--max-old-space-size=2048`（run-v2、soak 子进程统一传入）。
- soak 资源预算（`v2/soak/run-soak.mjs`）：每 4 次迭代采样一次；`rss > 1.5 GiB` 或 `heapUsed > 1.85 GiB` 立即记 `soak_memory_budget_exceeded` 失败并停止当前段；段间记录 RSS / Heap Used / Heap Total / External / FD / CPU / activeResources / 事件循环延迟。
- 崩溃恢复：每个注入点使用独立子进程，父进程 `SIGKILL` 后重建 SQLite 并核对状态；单场景超时 290 秒，实测 208 次注入约 120 秒。
- 浏览器：单场景超时 240 秒，实测 14 个 case 约 8.2 秒；失败时保留 stderr 尾部与每条 case 的 error。
- 测试不写仓库文件；仅 `/workspace/qa-runs` 与系统临时目录产生运行产物。

## 6. 未覆盖 / 无法验证（BLOCKED / UNKNOWN）

- Android 真机与模拟器上的启动、进程被杀、Doze/省电、WebView、Kotlin/JNI 网络栈、通知投递、真实定时唤醒。
- Flutter 界面、Gradle 构建、APK 打包与签名、AndroidManifest 与权限弹窗。
- 真实模型 Provider 的质量、延迟、限流与计费行为；所有模型响应都是脚本化 SSE。
- 官方桌面运行时 `MiniMax-AI/minimax-code@787f87a` 的实际运行行为（V2.5 仅为静态代码审计，evidence=STATIC）。
- 浏览器 CSP、Android WebView 的 JavaScript 注入环境与文件下载策略（仅宿主 Chromium 自建页面）。

## 7. 复现入口

在仓库根目录（或干净基线应用补丁后的目录）执行：

```bash
# 安装运行时依赖（仅首次；不进入补丁/压缩包）
cd dsh-go/tooling/mobile-runtime-bundle && npm ci --ignore-scripts --no-audit --no-fund && cd -

# V2.1–V2.3 场景全量（按文件名顺序串行）
NODE_OPTIONS=--max-old-space-size=2048 node dsh-go/tooling/bunny-reliability/v2/run-v2.mjs --json-out=/workspace/qa-runs/results/v2-all.json

# 单个场景
node --test --test-concurrency=1 --test-reporter=spec dsh-go/tooling/bunny-reliability/v2/scenarios/v2-06-background-schedule.test.mjs

# 缺陷最小复现（exit=1 表示缺陷仍存在）
node dsh-go/tooling/bunny-reliability/v2/fixtures/def-v2-01-cancel-probe.mjs

# V2.4 soak 连续 / 分段轨道（可 --resume 断点续跑）
NODE_OPTIONS=--max-old-space-size=2048 node dsh-go/tooling/bunny-reliability/v2/soak/run-soak.mjs --round=1 --mode=continuous --minutes=15 --segment-seconds=60 --seed=20261226 --out=/workspace/qa-runs/soak
NODE_OPTIONS=--max-old-space-size=2048 node dsh-go/tooling/bunny-reliability/v2/soak/run-soak.mjs --round=2 --mode=segmented --minutes=15 --segment-seconds=60 --seed=20261226 --out=/workspace/qa-runs/soak

# GC 强制回收后的保留量诊断
node --expose-gc dsh-go/tooling/bunny-reliability/v2/soak/retention-probe.mjs --iterations=240
```
