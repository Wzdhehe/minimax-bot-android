# V13 最小失败/阻塞反例（不做产品修改）

本文件记录本轮能复现或静态证明的最小反例。V13 基线的产品源码未改动，所有反例仅用于解释限制、测试跳过和后续 Profile 基准包设计。

## 1. Preview 仅切换 `--profile` 的失败链（静态最小反例）

- **位置与条件**
  1. `dsh-go/tooling/bunny-arm64/release.sh:6-15` 固定 `bunnySingleArm64=true`，只读取 `app-arm64-debug.apk`，并在最后运行 `release.py apk`。
  2. `dsh-go/app/android/app/build.gradle.kts:172-176`：当 `bunnyPreview && bunnySingleArm64=true` 时，只允许 `arm64Debug`，其他 variant 被禁用。
  3. `dsh-go/app/android/app/build.gradle.kts:202-203`：Preview 的 `pre*Build` 任务遇到 `preArm64ProfileBuild` 等非 debug 任务直接 `error("Bunny Preview requires x64 or arm64 debug")`。
  4. `dsh-go/app/android/app/build.gradle.kts:110-113`：`src/bunny` 的 Manifest/res/assets 只叠加到 `debug` source set；`src/profile/AndroidManifest.xml` 只有 `INTERNET` 权限。
  5. `dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BotCodeAssets.kt:53`：Preview 在 `debuggable=false` 时抛出 `IOException("bot_assets_invalid")`。对应测试 `BotCodeAssetsTest.kt:47-52` 的 `previewRequiresDebugDualLayoutAndDedicatedPin` 明确断言 `assets(debug=false)` 必须抛异常。
  6. `dsh-go/tooling/android-node-probe/run-bunny-arm64-device.py:125-126`：设备验包要求 `application-debuggable`；Profile 输出会在此处失败。
- **最小复现命令（需要完整 Android 构建工具链，当前沙箱未执行）**
  ```bash
  # 1) 尝试仅把 assemble.py 的 --debug 改为 --profile 后构建（仅说明，不修改产品）
  # 2) 用 aapt2 检查产物（若构建绕过 Gradle 门控）
  aapt2 dump badging app-arm64-profile.apk | grep -E "package:|application-debuggable"
  # 3) 检查 AGP 任务门控（构建日志应出现）
  #    Bunny Preview requires x64 or arm64 debug
  # 4) 安装到设备后，如绕过前两步，启动应因 bot_assets_invalid 失败
  ```
- **期望与实测边界**：本轮没有 Flutter/Android SDK，因此没有真实执行构建和安装；上述是源码级、可逐行核对的静态反例，不能计为设备实测。真正的 Profile 设计必须显式解除这些门控并为非 debuggable 模式增加独立、收窄的内部路径（见主报告第 8 节）。

## 2. V13 Node 联合套件在默认 Node 22 下的取消

- **最小复现**：使用沙箱默认 `node v22.19.0` 在 `dsh-go/tooling/android-node-probe` 运行 V13 联合套件时，`bunny-context-concurrency.test.mjs` 有 6 项以 `cancelledByParent` 取消。
- **对照**：同一套件改用 Node 24.22.3 后 606/606 通过、0 取消；CI 在 `.github/workflows/bunny-arm64-preview.yml:79` 固定 Node 24.22.2。
- **结论**：这是工具链版本不兼容，不是产品回归；验收脚本在 Node <24 时把该套件记为 `blocked`，不计通过，也不按失败计入产品缺陷。该取消项不应被忽略：V14 复测必须继续使用 Node 24。

## 3. 浅克隆导致 `gate.py pins` 未通过

- 当前工作树为 `--depth=1` 的浅克隆（`git rev-list --count HEAD` = 1）；`gate.py` 的 provenance 检查需要读取 producer 提交 `787f87af8420e55fb7f3c51e254db696e6eb3ab2` 的祖先历史。
- 多次 `git fetch --deepen` 返回 `GnuTLS recv error (-110)`，无法补齐历史；因此 `python3 -B dsh-go/tooling/bunny-arm64/gate.py pins` 在本沙箱不能算通过。
- **期望**：在完整历史 clone 或 CI 中运行并保存原始输出；本轮没有伪造通过标记。

## 4. `test_production_frame` 跳过

- `python3 -B -m unittest discover -s dsh-go/tooling/bunny-arm64 -p 'test_release*.py' -v`
- 实测 13 项中 12 通过、0 失败、1 跳过：`test_release_guest.Guest.test_production_frame ... skipped 'requires image builder zstd'`。
- 沙箱没有 `zstd`；该项应在安装 zstd 的构建机/CI 复跑。跳过不计为通过。
