<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V20.1 悬浮窗与交互独立验收（MCode 03）

基线：`fix/v20.1-combined` @ `f41959fea4b49da24f984f4b218720ab4ebe4d05`
工作分支：`qa/v20.1-overlay`（从该提交新建独立 worktree）。

本目录与 [工具目录](../../../dsh-go/tooling/bunny-reliability/v20.1-overlay/) 是本次唯一新增的两个路径；未修改产品源码、原测试、依赖锁、CI 或签名。

## 文档

- [report.md](report.md) — 基线、环境、准确命令、旧 QA 原样复跑、V20.1 逐项结果（区分实测/替身/静态/未测）、限制。
- [defects.md](defects.md) — D1–D5 V20.1 状态与新增残余发现（路径/行号/复现/严重度）、旧套件原样失败归因。
- [xiaomi14-acceptance.md](xiaomi14-acceptance.md) — 小米 14 真机验收步骤（全部标注未测）。
- [evidence/](evidence/) — 脱敏证据 JSON：`run-all.json`（V20.1 一键）、`static-contract.json`、`old-qa-run-all.json` / `old-qa-static-contract.json`（旧 `qa/v20-overlay` @ `6f9b3627d316f30e1910d51c400d32429d539ed6` 原样复跑）、`old-qa-run-all-first-attempt.json`（首次宿主 Kotlin 包装器缺 `-kotlin-home` 的尝试）。

## 一键复现（宿主，合成数据）

```bash
FLUTTER_BIN=/path/to/flutter \
PUB_CACHE=/path/to/pub-cache \
DSH_TEST_FONT_DIR=/path/to/fonts \
KOTLINC=/path/to/kotlinc \
ANDROID_JAR=/path/to/android.jar \
JAVA_BIN=/path/to/java \
MBOT_NODE_MODULES=/path/to/node_modules \
node dsh-go/tooling/bunny-reliability/v20.1-overlay/run-all.mjs
```

## 声明

- 全程只使用合成数据、本地 mock/替身与可执行测试；没有真实账号、密钥、私人内容、付费服务、手机或模拟器，也没有构建/发布 APK。
- 宿主 Node/JVM/Flutter 结果不代表 Android 运行时或小米 14 真机结果；真机项全部标注「未测」，见 [xiaomi14-acceptance.md](xiaomi14-acceptance.md)。
- 旧测试保持原样（不改断言）；旧的 4 项静态失败、旧 Kotlin harness 编译失败与旧 Widget 测试中文硬编码失败，均按工具/格式变化单独归因，产品行为由新增独立测试覆盖。
