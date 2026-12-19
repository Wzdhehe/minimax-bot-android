# MiniMax Bot for Android

基于 [DSH Go](https://github.com/ccch1mneyyy/dsh-Go) 的 Flutter/Android 外壳（AGPL-3.0），内置官方 MiniMax Bot，并使用钉住的 mcode-webui/minimax-code runtime。目标是本机多Bot，参考Grok Bot布局，不需要远程电脑或自建云，不做手机操控或通用MiniApp容器。插件市场仍是独立的未完成目标。

**2026-11-07：已有 API35/x86_64 模拟器上的基本可聊天调试产品包。** `feat/t-plugins@e9d0beb`已完成真实MiniMax连接测试、文本回复、生成中取消及继续对话；独立UID运行，Key只归native。**ARM64手机包、逐字流式设备证据、完整插件/工具/多模态等尚未完成，APK未发布。** 证据来源与确切APK摘要见[当前状态](docs/HANDOFF.md)。

接手开发先读 [AGENTS.md](AGENTS.md) → [HANDOFF](docs/HANDOFF.md) → [下一位任务合同](docs/handoff/NEXT-AGENT.md) → [开发命令](docs/DEVELOPMENT.md)。继续feat/t-plugins，阶段性快进推送，不动main/dev/integration，不force、不开PR、不发布二进制。旧专题卡中的“未启动/下一步接launcher”是历史，不应重复实现。

Runtime上游[权威钉点](docs/UPSTREAM-RUNTIME.md)与许可证不能随手改；官方MiniMax Code为上游，fork是当前绑定源。产品分发须满足AGPL对应源码提供义务，原Bot/MIT美术许可保留。功能目标见[验收清单](docs/feature-parity.md)。

## 仓库里现在有什么

| 路径 | 角色 |
|---|---|
| 根下 `packages/` | 已有独立模块（如工作区守卫、设置页），可继续使用。 |
| `dsh-go/` | **产品主工程**（DSH Go 外壳，AGPL-3.0），可直接修改。含 Flutter/Android 工程、宿主/协议实验与 vendored Bot。 |
| `dsh-go/app/` | Flutter 产品工程。默认打开 BotEntry，设置 `BUNNY_PREVIEW=true` 时打开 BunnyHome。 |

调研与差距见 [docs/research.md](docs/research.md)，隔离设计见 [docs/sandbox.md](docs/sandbox.md)。正式成品须处理上游许可证与受限素材；分发 APK 须按 AGPL-3.0 提供对应源码。

## 构建

从 `dsh-go/app/` 构建。需先准备已授权的full-ICU Android Node、FD SQLite、backup库及完整JS/资源，再构建 `flutter build apk --debug --target-platform android-x64 --flavor x64`；仅Flutter源码不能凭空生成引擎。详细顺序、版本、产物闸门和Windows环境见[DEVELOPMENT](docs/DEVELOPMENT.md)。

Bunny Preview 当前仅支持 x64 Debug，需单独准备预览资源并启用双库。ARM64 手机端须独立验证。不要引入旧DSH/PRoot rootfs、恢复同UID任意shell或跳摘要检查来产包。

根目录早期 Java 原型与专用构建工作流已在 R2 移除，可在提交 `3e37e04` 中查阅。
