# 17 · 环境、资源约束与限制

## 1. 沙箱环境（实测）

| 项 | 值 |
|---|---|
| 主机 | `cloud-compute-new-k79ft`，Linux x86_64（内核 5.10.134-18.0.15.lifsea8.x86_64） |
| 发行版 | Debian GNU/Linux 12 (bookworm)，`VERSION_ID=12` |
| CPU | `nproc` = 2（约 2 核共享；实测本任务进程约占用 1 核以内） |
| 内存 | MemTotal 5120 MiB（`free -m`：available ≈ 4.6 GiB 空闲时） |
| 磁盘 | `/workspace` 位于 NAS 挂载（`/run/csi/mount-root/nas/…`），平台配额 **5 GB**（`compute-env-rules`），元数据/小文件遍历慢 |
| Node.js | v22.19.0（`node:sqlite` 为 ExperimentalWarning，可用 `DatabaseSync`） |
| Python | 3.11.2 |
| git | 2.39.5 |
| 日期 | 2026-12-27 UTC |

## 2. 工具链可用性矩阵

| 工具 | 状态 | 对审查的影响 |
|---|---|---|
| node / npm 无网 | 可用（Node 22.19.0） | Node 侧模块可真实执行；`gpt-tokenizer` 不可加载（`ERR_MODULE_NOT_FOUND`），notes 上下文上界测试按字节回退分支断言 |
| python3 | 可用 | 结果汇总、JSON 校验 |
| git | 可用；远端为部分克隆（`blob:none`），有本地对象 `/workspace/review/repo` | 基线 worktree 可建；远端新提交未拉全 |
| chromium / ffmpeg | 可用（未用于本轮） | — |
| flutter / dart | **缺失** | Flutter 测试、滚动基准只能静态 + 引用既有 QA 报告，标 `BLOCKED` |
| java / javac / kotlinc / gradle | **缺失** | Kotlin/Java 编译、APK 检查、单元测试 `BLOCKED` |
| adb | **缺失**（且任务禁止连接手机） | 真机验收 `UNKNOWN`，仅给手动清单 |
| gh CLI | **缺失** | 远端操作通过 `git` 与本地已下载源码包完成 |
| 网络 | 沙箱可访问 GitHub codeload（官方源码已下载解包）；无模型 API 调用 | 不触碰真实账号/付费模型 |

官方源码包（已解包在 `/workspace/review/v6-runs/official/`，共约 129 MiB）：
- `fork-src` = `minimax-code-97818b2890b4acae1c6bd1200a226ff506680628`（选择解包）
- `official-src` = `minimax-code-83d6ef829e74471eef2ab0adfac9fad361c71967`（选择解包）
- `fork-97818b2.tar.gz`、`official-83d6ef82.tar.gz`（压缩包原件）

官方 TypeScript 缺少 `node_modules` 与构建配置，**未执行**任何官方测试；官方侧证据一律 `STATIC_CONFIRMED`。

## 3. 沙箱时序与 I/O 约束（如何影响方法）

1. **前台命令上限**：`tools.bash` 前台约 270 s 会被后台化/截断，PTC `run_code` 默认 120 s 墙钟（`wall_clock_exceeded`）。因此：
   - Soak 轨道 A（120 min）与轨道 B（24×5 min 驱动脚本）用 `setsid nohup` 后台启动，每几分钟短轮询；
   - 轨道 C（10000 轮）同样后台；
   - 长基准 DB 100000 用 `run_in_background` 或带 `timeout_ms` 的单次运行（实测 ~2 分 45 秒完成）。
2. **NAS 每次 autocommit ≈ 50 ms**（本任务 DB 基准实测：`appendAutocommit_ms` p50 ≈ 54–55 ms；事务内追加 p50 ≈ 0.02 ms）。这是挂载文件系统 fsync 语义，不是产品慢。因此：
   - 基准与 Soak 在**显式事务**里聚合写入（每轮或每批一个事务），**只改变 fsync 频率，不改变产品算法**；
   - 报告在解读删除/认领类延迟时区分“事务内”与“autocommit”两种口径，并给出同环境对照组（如 `permissionClaim_ms` 与 `appendAutocommit_ms` 同量级）。
3. **`unref()` 定时器与事件循环**：产品大量使用 `timer.unref?.()`；Stage 1 用 `process.getActiveResourcesInfo()` 中 `Timeout/Immediate/TickObject` 计数验证“不阻止进程退出/close 后可清零”。
4. **共享 2 核**：Soak 期间同时运行 A、B、C 三轨（CPU 占用各约 3–5% 单核，另加前台文档/测试）。因此 CPU 百分比只描述“该进程占单核比例”，不作为设备端功耗结论；设备端功耗/温升为 `UNKNOWN`。
5. **5 GB 配额**：通过“每规模用完即删临时库 + 运行根只留摘要/JSONL”控制；交付前清理后 `/workspace/review/v6-runs` 实测约 **131 MB**（其中官方源码参考树 129 MB；`soak/`、`results/`、`logs/` 合计 < 2 MB）。运行根 `tmp/` 的 SQLite 临时目录在最终清理时删除，仅保留两个缺陷探针脚本（`tmp/probe-briefs.mjs`、`tmp/probe-briefs2.mjs`），结果 JSON 中保留路径记录。

## 4. 证据脱敏

- 全部测试数据为合成文本（“合成消息/合成约束/合成定时任务/长内容…”等），不含真实聊天正文、真实路径、Cookie、Token、密钥、账号、手机号。
- 运行根路径（`/workspace/…`）只出现在工具日志与结果文件中作为证据定位；交付文档不包含任何用户个人信息。
- 交付前的脱敏扫描（`dsh-go/tooling/bunny-reliability/v6/tools/sanitize-check.mjs`）检查 `docs/`、`tooling/` 与证据 JSON/JSONL/日志中是否出现常见密钥格式、`Authorization:`、`Cookie:`、`sk-` 前缀、手机号/邮箱样式等；下载的官方源码不属于交付物。
- 未访问真实账号、未连接手机、未调用任何付费模型；模型/网络/入口均为本地替身（`helpers/world.mjs`）。

## 5. 已知限制（写进结论口径）

| 限制 | 影响的结论 | 处理 |
|---|---|---|
| 无 Flutter/Dart | V6-A 滚动、Markdown 复用、离屏回收、聊天索引等的运行验证 | 仅静态 + 引用 `docs/qa/bunny-v6-scrolling.md` 等既有 QA 数据，明确标注“非本轮执行”，标 `BLOCKED`/`STATIC_CONFIRMED` |
| 无 JDK/Kotlin/Gradle | APK 体积、Zstd、Kotlin 服务生命周期、WorkManager 等 | 静态锚点 + 引用 `docs/V5-APK-SIZE.md`、`docs/qa/bunny-v5-storage.md`；`BLOCKED` |
| 无真机 | 通知、WorkManager、前台服务、Ubuntu Guest 性能 | `15-DEVICE-ACCEPTANCE.md` 手动清单；`UNKNOWN` |
| 官方 TS 不可运行 | 官方行为动态对比 | 官方侧全部 `STATIC_CONFIRMED`；不声称官方测试通过 |
| runtime pin 787f87af 未拉取 | 与 83d6ef82 的差异 | 标 `UNKNOWN`，只对 83d6ef82 做对照 |
| 无 `gpt-tokenizer` | notes 上下文按 token 上界验证 | 走字节上界回退分支（产品本身有该分支），在 `09-V5-REGRESSION.md` 说明 |
| NAS 延迟高 | 单次写入/删除绝对耗时 | 以事务内口径与相对对照解读；不将 50 ms 级延迟归因于产品 |

## 6. 复现的最小环境

- 任意装有 Node 22.19+ 的 Linux x86_64 主机即可复跑 Stage 1/2/4/5 与三轨 Soak（无需网络、无需凭证、无需手机）。建议在本地磁盘（非 NAS）上运行以获得更接近设备的 SQLite 延迟；在 NAS 上需接受 autocommit 约 50 ms 的量级。
- 复跑入口：`node dsh-go/tooling/bunny-reliability/v6/run.mjs --resume`，或按 `CHECKPOINT.json` 中 `resume` 字段逐条执行。
