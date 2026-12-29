# 01 基线、环境与入口边界

## 固定起点核验

- 仓库：`https://github.com/Wzdhehe/minimax-bot-android.git`
- 固定起点：`origin/fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`
- 核验命令（2026-12-29 UTC）：`git ls-remote origin refs/heads/fix/v13-combined` 返回
  `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`，与任务给定 SHA 一致；远端当时未前进。
- 独立工作树：`/workspace/v14/soak`，分支 `qa/v14-soak`，由上述提交直接建出；未合并
  `qa/v12-combined-final`，也不含其他并行任务（`qa/v14-phone`、`qa/v14-display`）。
  `qa/v14-soak` 在操作前不存在于本地或远端（ls-remote 无结果）。
- V12 参考物：只用 `git fetch origin qa/v12-combined-final` + `git archive` 抽到独立
  目录 `/workspace/v14/v12-ref`（`e0d2a038d575e0e8ae8d1344b3553fdc27fc0918`），未建分支、
  未进入产品树。
- V14 集成 SHA：本轮开始时尚未提供；按要求先完成 V13 首轮验收与独立 soak，不等待
  V14，不自动改基线。收到同一对话给出的 V14 集成 SHA 后使用本工具同一套
  `--root` 命令复测。

## 本轮被测与工具版本

| 项 | 值 |
| --- | --- |
| 被测产品 SHA | `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（fix/v13-combined） |
| 工作分支 | `qa/v14-soak`（仅新增 docs/research/v14-soak/ 与 dsh-go/tooling/bunny-reliability/v14-soak/） |
| OS / CPU / RAM | Linux x86_64（Debian 12 容器），2 vCPU，5 GiB 上限 |
| Node.js | **v24.22.3（主测试，仓库目标记录）**；v22.19.0 仅作对照（`node:sqlite` 输出 ExperimentalWarning，仅本地 SQLite 实验标签） |
| Python | 3.11.2（只做辅助汇总） |
| Git | 2.39.5 |
| 缺失工具 | java / javac / kotlinc / dart / flutter / adb / gradle / Android SDK / 原生 sqlite3 CLI；因此 Flutter、Kotlin/JVM、
Android APK、ARM64 真机、WebView、原生 Ubuntu Guest 均未执行（BLOCKED，见 07） |
| 锁定依赖 | `dsh-go/tooling/mobile-runtime-bundle` 与 `dsh-go/tooling/bunny-plugins` 执行 `npm ci --ignore-scripts`（阿里云镜像），锁文件未修改；node_modules 不入库 |
| 插件探针生成物 | 在独立目录 `/workspace/v14/plugin-build` 由固定官方 `MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967`（`/workspace/v14/official-src`）构建 `mobile.generated.mjs`（sha256 `0ac4b51e5d8f5d6a47998b9b22df4fd75d843d2eec6e6cfa3106b7b9ede5ffca`）。因 `mcode-webui@78ff70e6` 拉取连续 TLS 失败，独立副本的构建脚本省略了仅用于账号 bundle 的 webui 段；mobile bundle 注释明确账号入口不进入移动包。仅用于本机探针/既有插件用例，未提交、未进入产品源码或 pin。 |

## Android ARM64 Bunny Preview 实际入口 vs 旧 DSH

- Gradle：`dsh-go/app/android/app/build.gradle.kts:28-29,70-71,92-96,120-121`
  以 `--dart-define=BUNNY_PREVIEW=true` + `arm64` flavor 构建独立包
  `io.github.ccch1mneyyy.dsh_app.bunny.preview`，资源来自
  `mobile-runtime-bundle/build/bunny-preview/arm64-v8a`；非 Preview 仍走 `build/product` 与 `.mbot`。
- Flutter：`dsh-go/app/lib/main.dart:38` `BUNNY_PREVIEW ? BunnyHome() : BotEntry()`；
  本报告所有 Node 证据对应 Bunny 的 host/预览模块，不把 `BotEntry` 旧正式入口或
  旧 DSH/PRoot 路径混入结论。
- Bunny host 路径：`dsh-go/runtime/minimax-bot-host/`（任务事件、调度、维护）与
  `dsh-go/tooling/android-node-probe/`（`bunny-preview.mjs`、`bunny-permissions.mjs`、
  `bunny-actions.mjs`、`bunny-runtime-diagnostics.mjs` 等）；`bunny-preview.mjs:541-542`
  创建 `preview_permission_requests` 存储并在启动时 `recoverInterrupted`。该路径不使用
  旧 DSH 的 PRoot rootfs 或同 UID shell。
- 未能启动完整 Preview 服务：需要 ARM64/x64 Preview 打包产物与原生 SQLite wrapper
  （本环境无 Flutter/JDK/Android SDK）；因此完整 Preview HTTP/socketpair 脚本与真机
  WebView/无障碍/系统授权属于未测项，不将模块级 Node 结果折算为设备通过。

## 禁止项遵守情况

未改产品源码、老测试或断言、锁文件、上游 pin、签名、生产 CI、APK 或依赖锁；所有临时
依赖安装在 `node_modules`（git 忽略），插件生成物只放独立副本并临时符号链接后清理；
测试输入全部为合成审批卡、合成敏感串、内存/临时 SQLite 与假时钟，无真实账号、手机、
付费模型或外网服务。工具与报告只新增在 `docs/research/v14-soak/` 和
`dsh-go/tooling/bunny-reliability/v14-soak/`。
