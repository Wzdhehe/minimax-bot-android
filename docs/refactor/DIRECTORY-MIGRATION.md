# 工程目录迁移方案（R1.5）

- 基线：`feat/t-plugins` @ `15b880fab32cb96b05762942f9824cf638f0e9cc`
- 性质：迁移设计与完整路径映射；本轮不执行移动/改名/构建。
- 目标：取消 `dsh-go/` 这层历史目录，使仓库根直接成为独立、清晰、易维护的 mbot 工程根，同时保留现有 Git 历史、上游 runtime 钉点、许可证与测试/CI 可用性。

## 1. 迁移原则

1. **把“dsh-go 是工程根”平移为“仓库根是工程根”**：当前大量脚本和构建配置把 `dsh-go/` 当作 Project Root（例如 `build.gradle.kts` 的 `../../tooling`、`build.mjs` 的 `../../runtime`、`guide_sync.py` 的 `parents[2]`、`sync-skill.mjs` 的 `../..`）。将 `dsh-go/app` 移到根 `app`、`dsh-go/runtime` 移到根 `runtime`、`dsh-go/tooling` 移到根 `tooling`、`dsh-go/sdk` 移到根 `sdk` 后，多数相对路径语义自然保持不变；需要修改的是**越出 `dsh-go` 到外层仓库根**的路径、硬编码 `dsh-go/...` 路径字符串、以及根与 `dsh-go` 同名目录的合并。
2. **保留 Flutter 的 `app/assets` 内部结构**：不建议为了候选清单把 `app/assets` 强行搬到顶层 `assets/`。`pubspec.yaml`、`rootBundle`、许可证注册（`third_party_licenses.dart`/`font_licenses.dart`）、生成器（`sync_mbot_artwork.py`/`make_pet_pack.py`/`make_brand_mark.py`/`make_icon_font.py`/`make_feature_tiles.py`）大量使用 `APP/assets` 相对路径；顶层 `assets/` 不是必要结构。
3. **上游钉点快照原样保留**：`dsh-go/runtime/vendor/minimax-bot` 整体移到 `runtime/vendor/minimax-bot`，不改文件内容、不重新生成、不改 `runtime/vendor/UPSTREAM.md`；`runtime/minimax-bot-host/upstream-runtime-pin.mjs` 的 commit/tree/摘要与其他 pin 字段保持原值。旧 `runtime` 其他目录（bridge/patches/locks/media 等）原样搬到 `runtime` 同名子目录，等待 R2/R3 解耦后再清理，避免迁移轮次同时改变多个变量。
4. **许可证文本跟着其代码/资源走**：`dsh-go/LICENSE` 移到根 `LICENSE`（同时满足 `build.mjs` 的 `../../LICENSE` 读取）；`ASSETS.md` 与 `THIRD_PARTY_NOTICES.md` 移到仓库根并在 R5 更新内部路径引用；`sdk/plugin-kit/LICENSE`、`packages/*/LICENSE`、`examples/plugins/*/LICENSE`、`app/assets/mbot/LICENSE.minimax-bot`、`runtime/vendor/minimax-bot/LICENSE`、`app/assets/licenses/webrtc-150.7871.04.md` 保持原位/随目录移动，不能因为目录整理丢失。
5. **先 R2 后 R3**：先在 R2 删除根 Java 原型（GREEN-1，含根 `app`、`tests`、`gradle`、根 `gradlew`/`build.gradle`/`settings.gradle`/`gradle.properties` 与 `.github/workflows/android.yml`），再执行 R3 目录迁移，避免根 `app` 与 `dsh-go/app` 同名冲突，也避免迁移时把原型文件一起搬进新产品 `app/`。
6. **身份变更不混入迁移**：`applicationId`、`namespace`、Kotlin package、JNI 类路径、数据库/SharedPreferences/Keystore/通知渠道/Deep Link 等 C 类项目按用户要求单独设计；本迁移只改文件路径与构建/脚本路径，不改 `applicationId`、`namespace`、`JNI` 符号或数据格式。

## 2. 推荐目标结构

```text
/（仓库根，最终成为 mbot 工程根）
├── app/                                  # 原 dsh-go/app，Flutter/Android 产品工程
│   ├── android/                          # Gradle wrapper、AndroidManifest、Kotlin、CMake、ProGuard
│   ├── assets/                           # 保持 Flutter 资源路径（mbot/、licenses/、pets/、skills/ 等）
│   ├── lib/                              # bunny、bot、ui、state、l10n、plugins、ui_config 等
│   ├── test/                             # Flutter/Kotlin 测试与 golden（保持原结构）
│   ├── test_scope/                       # Python manifest/storage 策略测试（bot-scope.yml 使用）
│   ├── tool/                             # l10n、guide、美术/图标/宠物生成器
│   ├── pubspec.yaml / pubspec.lock
│   └── ...
├── runtime/
│   ├── minimax-bot-host/                 # 119 个 .mjs 宿主与适配层（产品运行时）
│   ├── vendor/UPSTREAM.md
│   ├── vendor/minimax-bot/               # 上游钉点快照（原样，不改内容）
│   ├── native-node/                      # bootstrap.cjs、product_entry.inc 等
│   ├── native-sqlite/                    # sqlite wrapper/原生绑定
│   └── {build-runtime.sh,test-host.sh,lib,locks,patches,boot,direct,bridge,media,session-deletion,tests}/  # 旧 DSH 引擎，R2/R3 解耦后再删，先原样保留
├── packages/
│   ├── dsh_client/                       # 原 dsh-go/packages/dsh_client
│   ├── dsh_remote/                       # 原 dsh-go/packages/dsh_remote（含 LICENSE-ds-harness-remote）
│   ├── mbot_settings/                    # 原根 packages/mbot_settings
│   └── mbot-workspace-guard/             # 原根 packages/mbot-workspace-guard
├── tooling/
│   ├── docs-links/                       # 原根 tooling/docs-links（CI docs-links.yml）
│   ├── mobile-runtime-bundle/            # 原 dsh-go/tooling/mobile-runtime-bundle
│   ├── android-node-probe/               # 原 dsh-go/tooling/android-node-probe
│   ├── model-sdk-probe/                  # 原 dsh-go/tooling/model-sdk-probe
│   ├── runtime-host-probe/               # 原 dsh-go/tooling/runtime-host-probe
│   ├── android-broker-probe/             # 原 dsh-go/tooling/android-broker-probe
│   ├── refactor-audit/                   # 本轮只读盘点脚本
│   ├── build-apk.sh / build_number.py / release_assets.py / emu.sh / setup-toolchain.sh / test-native-model-broker.sh / ...
│   └── apk_delta.py / test_apk_delta.py / test_build_number.py / test_release_assets.py
├── sdk/
│   ├── README.md
│   └── plugin-kit/                       # 原 dsh-go/sdk/plugin-kit（保留 LICENSE；sync-skill 依赖 sdk 在根）
├── market/                               # 原 dsh-go/market（待未来拆出独立仓库，当前保留）
├── examples/plugins/                     # 原 dsh-go/examples/plugins（示例插件与 e2e）
├── docs/
│   ├── （根 docs 现有：HANDOFF/DEVELOPMENT/UPSTREAM-RUNTIME/architecture/feature-parity/...）
│   ├── refactor/                         # 本轮 7 份审计文档
│   ├── guide/                            # 原 dsh-go/docs/guide（guide_sync.py 默认 repo/docs/guide）
│   ├── design/                           # 原 dsh-go/docs/design
│   ├── plugins/                          # 原 dsh-go/docs/plugins
│   ├── testing/                          # 原 dsh-go/docs/testing
│   ├── forum/                            # 原 dsh-go/docs/forum
│   └── upstream/dsh-go/                  # 原 dsh-go 的 README/AGENTS/CONTRIBUTING/docs 顶层与 assets（受限 E 展示素材）
├── tests/                                # 根原型 tests 已在 R2 删除；保留给跨工程契约/验收脚本（现有 Flutter 测试仍在 app/test，test_scope 在 app/test_scope）
├── third_party/                          # 预留：来源清单/许可索引/受控第三方说明；不搬 runtime/vendor/minimax-bot 与随包 LICENSE
├── .github/workflows/                    # 原根 10 个工作流，其中 android.yml 随原型在 R2 删除，其余 9 个按新路径更新
├── LICENSE                               # 原 dsh-go/LICENSE（AGPL-3.0，保持原文）
├── ASSETS.md                             # 原 dsh-go/ASSETS.md（受限素材与版权说明，保持并后续更新）
├── THIRD_PARTY_NOTICES.md                # 原 dsh-go/THIRD_PARTY_NOTICES.md（第三方声明）
├── README.md / AGENTS.md / .gitignore    # 根产品文档与规则（R5 更新，.gitignore 合并 dsh-go 规则）
```

**关于 `third_party/` 与顶层 `assets/` 的结论**：

- 当前仓库没有 `third_party/` 目录（`git ls-files third_party` 为空；`dsh-go/third_party` 也不存在）；不应为了候选结构创建空壳或把 `runtime/vendor/minimax-bot`（构建/校验需要的钉点快照）搬进去。R5 可把来源索引/非随包说明放到 `third_party/`，但 `runtime/vendor/minimax-bot/LICENSE`、`app/assets/mbot/LICENSE.minimax-bot`、`app/assets/licenses/webrtc-150.7871.04.md` 等必须留在构建/许可页读取的位置。
- 顶层 `assets/` 同样不建议创建；设计源（如 `ui/theme`/`docs/assets/bunny`）与随包资源（`app/assets`）分开管理即可，避免破坏 `pubspec.yaml` 与生成器路径。
- `site/`（`ASSETS.md` 提到的旧展示网站）当前不在 Git 树中；如未来恢复，建议放 `docs/upstream/dsh-go/site` 或独立仓库并保留许可说明，不进入 APK。

## 3. 同名冲突与处理方式

| 冲突/重复 | 现状 | R2/R3 处理 |
|---|---|---|
| 根 `app/` vs `dsh-go/app/` | 根 `app/` 是早期 Java 原型（7 文件 36,074 B）；`dsh-go/app` 是产品 Flutter 工程（3,959 文件 359,214,864 B） | R2 删除根 `app`（GREEN-1）；R3 将 `dsh-go/app` 整体移到根 `app`。绝不合并两者 |
| 根 `packages/` vs `dsh-go/packages/` | 根有 `mbot_settings`、`mbot-workspace-guard`；`dsh-go/packages` 有 `dsh_client`、`dsh_remote` | R3 合并到根 `packages/`（4 个包并列）；`app/pubspec.yaml` 仅需把 `mbot_settings` 的 `../../packages/mbot_settings` 改为 `../packages/mbot_settings`，另两个 `../packages/...` 保持不变 |
| 根 `tooling/` vs `dsh-go/tooling/` | 根只有 `docs-links`（5 文件 42,525 B）；`dsh-go/tooling` 有构建/探针/脚本（153 文件 1,925,830 B） | R3 合并到根 `tooling/`，保留 `docs-links` 与 `refactor-audit`，移入原 `dsh-go/tooling` 的五个子工具与脚本；无同名文件 |
| 根 `tests/` vs `dsh-go/app/test/` 与 `test_scope` | 根 `tests` 只有 Java 原型测试（3 文件 7,293 B） | R2 删除根 `tests`；R3 保留 `app/test` 与 `app/test_scope` 原位置；根 `tests/` 目录留给 R6/后续跨工程契约测试（如无内容可不建） |
| 根 `docs/` vs `dsh-go/docs/` | 根 `docs` 78 文件 2,105,698 B（产品交接/调研/`docs/assets/bunny`）；`dsh-go/docs` 178 文件 10,657,225 B（旧 DSH Go 文档/guide/design/plugins/testing/assets） | 按场景分流：`dsh-go/docs/guide` → `docs/guide`；`design`、`plugins`、`testing`、`forum` → 根 `docs/` 同名目录；`dsh-go/docs/{architecture,changelog,official-parity,release,roadmap}.md` 与 `dsh-go/docs/assets` → `docs/upstream/dsh-go/`（避免与根 `docs/architecture.md`、`docs/assets/bunny` 冲突）；根产品文档保留 |
| 根 `README.md`/`AGENTS.md` vs `dsh-go/README*`/`AGENTS.md`/`CONTRIBUTING*` | 根是 mbot 当前交接规则；`dsh-go` 是上游 DSH Go 开发者文档 | 根 `README.md`/`AGENTS.md` 保留为 mbot 主文档（R5 重写）；`dsh-go/{README.md,README.en.md,AGENTS.md,CONTRIBUTING.md,CONTRIBUTING.en.md}` 移到 `docs/upstream/dsh-go/`（保留来源与历史）；不覆盖根文件 |
| 根 `LICENSE` 缺失 vs `dsh-go/LICENSE` | 根无 LICENSE；`dsh-go/LICENSE` 为 AGPL-3.0，`build.mjs` 通过 `../../LICENSE` 读取 | R3 移动 `dsh-go/LICENSE`→根 `LICENSE`（内容不变）；同步 `README`/`THIRD_PARTY_NOTICES`/`ASSETS` 路径引用（R5） |
| `LICENSE` 迁移后构建读取 | `build.mjs` 读取 `resolve(here,'../../LICENSE')` 当前解析到 `dsh-go/LICENSE` | 迁移后 `here=root/tooling/mobile-runtime-bundle`，`../../LICENSE` 解析到根 `LICENSE`；只要 LICENSE 位于根即可保持原代码不改或仅确认 |
| 根 `.github/workflows/android.yml` 与其余工作流 | android.yml 仅构建根 Java 原型；其余 9 个为产品/工具链 | R2 删除 android.yml（随 GREEN-1）；R3 更新其余工作流路径；不合并/删产品工作流 |
| 根 `gradle/`、`gradlew`、`gradlew.bat`、`build.gradle`、`settings.gradle`、`gradle.properties` | 仅根 Java 原型使用；`dsh-go/app/android` 有 Flutter Android 工程自己的 Gradle wrapper/配置 | R2 全部删除根 Gradle 文件；R3 保留并迁移 `app/android` 内部 wrapper/config；不要混用 |
| 根 `.gitignore` vs `dsh-go/.gitignore` | 根忽略原型构建/依赖与 `/dsh-go/tooling/mobile-runtime-bundle/node_modules/`；`dsh-go/.gitignore` 忽略其 tooling/runtime/build/dart/Gradle 等缓存与产物 | R3 合并 `dsh-go/.gitignore` 规则到根 `.gitignore` 并调整路径：`/dsh-go/tooling/...→/tooling/...`、`app/build→app/build`（不变）、`runtime/...`（不变）、`tooling/...`（不变）；删除 `dsh-go/.gitignore` |

## 4. 完整旧路径到新路径映射

### 4.1 顶层与 dsh-go 根文件

| 旧路径 | 新路径 | 规模（跟踪文件/字节） | 说明 |
|---|---|---:|---|
| `dsh-go/app/` | `app/` | 3,959 / 359,214,864 | Flutter/Android 工程整体平移；内部 `lib`/`test`/`android`/`assets`/`tool`/`test_scope` 相对结构不变 |
| `dsh-go/runtime/` | `runtime/` | 444 / 6,254,766 | 见 `4.2`；上游快照与产品宿主相对路径保持 |
| `dsh-go/packages/dsh_client/` | `packages/dsh_client/` | 146 / 1,742,171 | 与根 `packages` 合并；包名不变 |
| `dsh-go/packages/dsh_remote/` | `packages/dsh_remote/` | 55 / 518,762 | 保留 `LICENSE-ds-harness-remote` |
| `dsh-go/tooling/` | `tooling/` | 153 / 1,925,830 | 见 `4.3`；与根 `tooling/docs-links` 合并 |
| `dsh-go/sdk/` | `sdk/` | 77 / 642,293 | 保留 `plugin-kit/LICENSE`；不并入 `packages`（`sync-skill.mjs` 的 `../..` 定位仓库根） |
| `dsh-go/market/` | `market/` | 38 / 610,432 | 待未来拆出独立仓库；当前原样保留 |
| `dsh-go/examples/` | `examples/` | 77 / 174,820 | 示例插件与 e2e；`wire-check.sh` 使用 `ROOT/examples/plugins` |
| `dsh-go/docs/` | `docs/`（部分子目录/文件分流，见 `4.4`） | 178 / 10,657,225 | 根 `docs` 与 `dsh-go/docs` 合并，冲突项见 `3` |
| `dsh-go/README.md` | `docs/upstream/dsh-go/README.md` | 1 文件 | 上游 DSH Go 中文说明；根 `README.md` 保留为 mbot 主文档 |
| `dsh-go/README.en.md` | `docs/upstream/dsh-go/README.en.md` | 1 文件 | 同上英文版 |
| `dsh-go/AGENTS.md` | `docs/upstream/dsh-go/AGENTS.md` | 1 文件 | 上游开发规则，供来源追溯；不覆盖根 `AGENTS.md` |
| `dsh-go/CONTRIBUTING.md` | `docs/upstream/dsh-go/CONTRIBUTING.md` | 1 文件 | 上游贡献说明 |
| `dsh-go/CONTRIBUTING.en.md` | `docs/upstream/dsh-go/CONTRIBUTING.en.md` | 1 文件 | 上游英文贡献说明 |
| `dsh-go/LICENSE` | `LICENSE` | 1 文件 | **AGPL-3.0 原文**；不要改名/改内容；满足 `build.mjs` `../../LICENSE` 与根仓库许可义务 |
| `dsh-go/ASSETS.md` | `ASSETS.md` | 1 文件 | 品牌/吉祥物限制说明；R5 更新内部相对链接（从 `app/...` 视角改仓库根路径） |
| `dsh-go/THIRD_PARTY_NOTICES.md` | `THIRD_PARTY_NOTICES.md` | 1 文件 | 第三方声明；R5 更新文内路径引用与仍需分发的组件清单 |
| `dsh-go/.gitignore` | 合并入根 `.gitignore` | 1 文件 | 规则按新路径调整后合并并删除旧文件（见 `3` 与 `5.6`） |
| 根 `app/`、`tests/`、`gradle/`、`gradlew`、`gradlew.bat`、根 `build.gradle`、`settings.gradle`、`gradle.properties` | 无（R2 删除） | 18 文件 / 100,131 B | GREEN-1；见 `CLEANUP-CANDIDATES.md` |
| 根 `.github/workflows/android.yml` | 无（R2 删除） | — | 仅根 Java 原型；产品其余工作流保留 |
| 根 `.github/workflows/*.yml`（其余 9 个） | `.github/workflows/*.yml`（路径更新） | 9 文件 | 保留文件名与 job 逻辑，按新路径更新触发过滤/工作目录/命令；见 `5.5` |
| 根 `packages/mbot_settings/`、`packages/mbot-workspace-guard/` | 原地不变 | 40 / 198,180 | 与 `dsh-go/packages` 合并后仍位于根 `packages` |
| 根 `tooling/docs-links/`、`tooling/refactor-audit/` | 原地不变 | 5 + 1 文件 | `docs-links.yml` 命令不变；`refactor-audit` 为本轮新增 |
| 根 `docs/*`（除被上游文件分流者） | 原地不变 | 78 / 2,105,698（基线） | 根产品文档、`docs/handoff`、`docs/research`、`docs/superpowers`、`docs/assets/bunny` 保留；`docs/refactor` 为本轮新增 |
| 根 `README.md`、`AGENTS.md`、`.gitignore` | 原地不变（内容 R2/R5 更新） | — | 产品入口文档与规则；不覆盖为上游文档 |

### 4.2 runtime 子目录映射

| 旧路径 | 新路径 | 说明 |
|---|---|---|
| `dsh-go/runtime/minimax-bot-host/` | `runtime/minimax-bot-host/` | 119 文件 1,397,531 B；产品宿主与适配层；内部相对导入不变；`upstream-runtime-pin-check.mjs` 的仓库根解析需修改（`5.1`） |
| `dsh-go/runtime/vendor/UPSTREAM.md` | `runtime/vendor/UPSTREAM.md` | 上游来源说明，原样保留 |
| `dsh-go/runtime/vendor/minimax-bot/` | `runtime/vendor/minimax-bot/` | 93 文件 2,690,262 B 的钉点快照；不得改动、重命名或去重；`build.mjs` 读取其 `LICENSE` |
| `dsh-go/runtime/native-node/` | `runtime/native-node/` | `bootstrap.cjs`、`product_entry.inc`、`synchronous_files.inc` 等 |
| `dsh-go/runtime/native-sqlite/` | `runtime/native-sqlite/` | SQLite wrapper/原生绑定；含 `README.md` 路径文案 R5 更新 |
| `dsh-go/runtime/build-runtime.sh`、`test-host.sh`、`.gitignore` | `runtime/ 同名文件` | 旧 DSH 运行时构建/测试脚本（YELLOW-1）；原样移动，后续解耦后删除；`.gitignore` 规则合并到根后者删除 |
| `dsh-go/runtime/lib/`（`rtbuild.py`） | `runtime/lib/` | 旧 PRoot/rootfs 构建库；YELLOW-1 |
| `dsh-go/runtime/locks/` | `runtime/locks/` | 旧 DSH 依赖锁（dsh 0.2.1-rc.4、pnpm、Ubuntu noble）；含第三方许可信息，删前核对 |
| `dsh-go/runtime/patches/` | `runtime/patches/` | 旧 DSH 运行时补丁；含 `route-guard.diff`（DeepSeek Harness MIT 来源声明见 NOTICES） |
| `dsh-go/runtime/boot/`、`direct/`、`bridge/`、`media/`、`session-deletion/`、`tests/` | `runtime/ 同名子目录` | 旧桥接/媒体/会话/测试资产；`runtime/tests` 被 `sdk/plugin-kit/scripts/wire-check.sh` 引用，移除需同步 |

### 4.3 tooling 子目录与脚本映射

| 旧路径 | 新路径 | 规模/说明 |
|---|---|---|
| `dsh-go/tooling/mobile-runtime-bundle/` | `tooling/mobile-runtime-bundle/` | 11 文件 236,198 B；`build.mjs`/`prepare-product.py`/`package*.json`/`license-overrides.json`/测试；`build.mjs` `../../runtime` 与 `../../LICENSE` 平移后自然指向根 |
| `dsh-go/tooling/android-node-probe/` | `tooling/android-node-probe/` | 105 文件 1,386,610 B；Node/SQLite/备份探针与测试；父路径/硬编码路径需改（`5.1`） |
| `dsh-go/tooling/model-sdk-probe/` | `tooling/model-sdk-probe/` | 9 文件 52,036 B；native-model-broker CI 使用；`working-directory` 更新 |
| `dsh-go/tooling/runtime-host-probe/` | `tooling/runtime-host-probe/` | 8 文件 142,888 B；bot-host CI 使用 |
| `dsh-go/tooling/android-broker-probe/` | `tooling/android-broker-probe/` | 10 文件 42,696 B；android-broker-device CI 使用 |
| `dsh-go/tooling/apk_delta.py`、`build-apk.sh`、`build_number.py`、`emu.sh`、`release_assets.py`、`setup-toolchain.sh`、`test-native-model-broker.sh`、`test_apk_delta.py`、`test_build_number.py`、`test_release_assets.py` | `tooling/ 同名文件` | 根目录脚本文件（非子目录）；`build-apk.sh` `ROOT=脚本/..` 平移后即仓库根，`APP=ROOT/app` 与 `ROOT/tooling/build_number.py` 自然成立 |
| 根 `tooling/docs-links/` | `tooling/docs-links/` | 原地保留（5 文件 42,525 B）；`docs-links.yml` 命令 `python3 tooling/docs-links/check_links.py --root . README.md docs tooling/docs-links` 不变 |
| 根 `tooling/refactor-audit/` | `tooling/refactor-audit/` | 本轮新增只读脚本；不参与构建 |

### 4.4 docs 映射（含同名冲突分流）

| 旧路径 | 新路径 | 说明 |
|---|---|---|
| `dsh-go/docs/guide/` | `docs/guide/` | 26 文件 129,680 B；`guide_sync.py` 默认期待 `repo/docs/guide`，必须映射到根 `docs/guide` |
| `dsh-go/docs/design/` | `docs/design/` | 29 文件 855,696 B；旧 DSH Go 设计与插件协议文档；R5 可加“上游/历史”标注 |
| `dsh-go/docs/plugins/` | `docs/plugins/` | 38 文件 265,578 B；插件作者指南，未来插件市场可复用 |
| `dsh-go/docs/testing/` | `docs/testing/` | 3 文件 18,345 B |
| `dsh-go/docs/forum/` | `docs/forum/` | 1 文件 21,625 B |
| `dsh-go/docs/assets/` | `docs/upstream/dsh-go/assets/` | 76 文件 9,200,426 B；E 类受限展示素材；与根 `docs/assets/bunny` 冲突，必须分流并保留属性和限制说明 |
| `dsh-go/docs/architecture.md` | `docs/upstream/dsh-go/architecture.md` | 与根 `docs/architecture.md` 同名冲突；根保留，上游版本放 upstream |
| `dsh-go/docs/changelog.md` | `docs/upstream/dsh-go/changelog.md` | 上游变更日志 |
| `dsh-go/docs/official-parity.md` | `docs/upstream/dsh-go/official-parity.md` | 上游功能对齐文档 |
| `dsh-go/docs/release.md` | `docs/upstream/dsh-go/release.md` | 上游发布说明；含旧 dsh-go 构建号/发布流程 |
| `dsh-go/docs/roadmap.md` | `docs/upstream/dsh-go/roadmap.md` | 上游路线图 |
| 根 `docs/*` | `docs/*` 原地 | 根产品文档不移动；`docs/assets/bunny` 为 mbot 自绘 Bunny 图标说明 |

### 4.5 应用内部路径（相对 app 不变）

| 旧路径 | 新路径 | 说明 |
|---|---|---|
| `dsh-go/app/lib/` | `app/lib/` | 813 个 Dart 文件；包内相对 import 不变；`package:dsh_app` 重命名属 R4 B 类 |
| `dsh-go/app/test/` | `app/test/` | 2,008 文件 333,036,954 B（含 1,007 个 PNG，其中 1,005 张为 golden 基准图）；路径与测试相对引用不变 |
| `dsh-go/app/android/` | `app/android/` | `app/android/app/build.gradle.kts`、Manifest、Kotlin、CMake、ProGuard、Gradle wrapper 等随 app 平移 |
| `dsh-go/app/assets/` | `app/assets/` | Flutter 资源保持 `app/assets`，pubspec 引用不变；`sync_mbot_artwork.py` 的 `VENDOR=APP.parent/runtime/vendor/minimax-bot` 平移后仍成立 |
| `dsh-go/app/tool/` | `app/tool/` | `l10n_merge.py`/`guide_sync.py`/`sync_mbot_artwork.py`/`make_pet_pack.py`/`make_brand_mark.py`/`make_icon_font.py`/`make_feature_tiles.py` 等随 app 平移，内部 `APP` 计算不变 |
| `dsh-go/app/test_scope/` | `app/test_scope/` | 2 个 Python 测试；`bot-scope.yml` 改为在仓库根运行 `python3 -m unittest discover -s app/test_scope -v` |
| `dsh-go/app/android/app/src/main/cpp/` | `app/android/app/src/main/cpp/` | CMake `add_library(mbot_runtime_files ...)` 与 JNI 源随 app 平移；不改库名/类名 |
| `dsh-go/app/assets/runtime/` | 不存在 | 当前未跟踪；旧 runtime 产物不入库；R2/R3 不创建该目录 |

## 5. 路径调整清单与迁移实现要点

> 约定：下表行号均基于 R1 基线 `15b880f`。R3 只做目录移动与“让路径继续指向同一语义目标”的最小修改；业务逻辑、品牌、applicationId/namespace/JNI、依赖版本、上游 pin 常量不在 R3 修改。所有行号在 R3 执行后可能因改动偏移，最终以 `git grep` 与测试为准。

### 5.1 Python 构建与校验脚本

| 文件与位置 | 迁移后的问题 | 建议修改 | 验证 |
|---|---|---|---|
| `dsh-go/app/pubspec.yaml:56-61`；`dsh-go/app/pubspec.lock:633` | app 上移到根后，`../packages/dsh_client`、`../packages/dsh_remote` 仍指向根 `packages`；`../../packages/mbot_settings` 会解析到仓库父目录，`pub get` 失败 | 仅把 `mbot_settings` 改为 `path: ../packages/mbot_settings`；另两个保持 `../packages/...`；`pubspec.lock` 的 path 条目由 `flutter pub get` 重生成并核对，不手改依赖版本 | 在 Flutter 工具链环境运行 `cd app && flutter pub get`、`flutter analyze`、`flutter test test/bots/...`；检查锁文件只出现 path 变化 |
| `dsh-go/tooling/mobile-runtime-bundle/prepare-product.py:25-33,71-75,291-300` | 迁到 `tooling/mobile-runtime-bundle` 后 `DSH=HERE.parent.parent` 自然变为仓库根（正确）；但 `REPOSITORY = DSH.parent` 变成仓库根的父目录，ARM64 `load_record()/check_producer_inputs()` 找不到候选记录 | 把 `REPOSITORY = DSH`（并更新第 32 行注释）；`repository_path()` 继续用 `DSH / value`；`sources` 的键仍以 `DSH` 为基准（迁移前后都是 `runtime/...`、`tooling/...`），不要改成 `dsh-go/...` | `python3 tooling/mobile-runtime-bundle/test_product_inputs.py`；`test_product_arm64.py`；在完整工具链环境执行 `prepare-product.py --help` 与 product-inputs 生成/校验 |
| `dsh-go/tooling/android-node-probe/prepare-probe.py:18-19,145-148` | 迁到 `tooling/android-node-probe` 后 `DSH=ROOT.parent.parent` 从 `dsh-go` 变为仓库根；`DSH/runtime/...` 正确；第 148 行 `DSH.parent / 'packages/...'` 指向仓库外 | 第 148 行改为 `DSH / 'packages/mbot-workspace-guard/LICENSE'`；其余 `DSH / 'runtime/...'` 保持不变 | `node --test tooling/android-node-probe/probe-bundle.test.mjs`；`python3 -m unittest discover -s tooling/android-node-probe -p 'test_source_inputs.py' -v`；确认打包资产含两份 LICENSE |
| `dsh-go/tooling/android-node-probe/prepare-backup.py:22-28,41-46,118-140,259-260` | `DSH` 迁移后变为仓库根；`DSH/LICENSE` 与 `DSH/runtime/native-sqlite/...` 在根 `LICENSE`/`runtime` 迁移到位后仍正确；记录中的 `repo_path` 由 `dsh-go/runtime/...` 变为 `runtime/...` | 代码通常无需改路径表达式；必须确认 `prepare-product.py::repository_path()` 以 `DSH=根` 解析新 `repo_path`；不要保留旧 `dsh-go/` 前缀“兼容”分支；若测试断言旧路径则仅更新期望值 | `python3 -m unittest discover -s tooling/android-node-probe -p 'test_backup_hosts.py' -v`、`test_sqlite_hosts.py`、完整 CI `bot-host` 的 `test-sqlite-backup.py` |
| `dsh-go/tooling/android-node-probe/run-bunny-device.py:21,76-86,176` | `REPO = HERE.parents[2]` 在迁移后变成仓库父目录，`git` 命令、`authorize()` 的 `REPO/INPUTS` 与 Flutter 构建目录全部错位；第 176 行仍写死 `dsh-go/app` | `REPO = HERE.parents[1]`；第 176 行改 `app = REPO / 'app'`；第 85 行仓库名/分支留到 R6 再参数化 | 静态检查 `grep -nE 'REPO|app =' tooling/android-node-probe/run-bunny-device.py`；R3 至少执行 `--bundle-only`（需 Node 24/已装依赖，否则列入 R6 真机环境门禁） |
| `dsh-go/tooling/android-node-probe/prepare-arm64-node.py:31-42`；`build-arm64-source.py:24-31` | 二者 `REPOSITORY = ROOT.parents[2]` 迁移后指向仓库父目录；`prepare-arm64-node.py` 的 `PROBE` 与 `PRODUCER_INPUTS` 仍硬编码 `dsh-go/...`，`git show HEAD:<path>` 与候选记录键集合对不上 | `REPOSITORY` 改 `ROOT.parents[1]`；`PROBE` 改 `'tooling/android-node-probe'` 并同步 `PRODUCER_INPUTS`、候选记录 `producer.inputs` 键（见 5.9 专项）；不得改 `node-arm64-source-build.json` 的版本/摘要或上游 pin | `python3 -m unittest discover -s tooling/android-node-probe -p 'test_arm64_node_consumer.py' -v`；`test_source_inputs.py`；`test_arm64_source.py`；`test_product_arm64.py` |
| `dsh-go/tooling/android-node-probe/bundle-bot-service.mjs:8-16`；`probe-bundle.test.mjs:283-286` | `here` 仍在 `tooling/android-node-probe`，`dsh=resolve(here,'../..')` 迁移后变成仓库根（正确）；但 `repo=resolve(dsh,'..')` 指向仓库父目录，`roots` 中的 `packages/mbot-workspace-guard` 校验失败；测试里的 `../../../packages` 同样越界 | 令 `repo = dsh`（或删除 `repo` 直接用 `dsh`）并同步 `roots`；`probe-bundle.test.mjs` 改为 `join(root, '../../packages/mbot-workspace-guard/LICENSE')` | `node --test tooling/android-node-probe/probe-bundle.test.mjs`（或 CI 对应 Node/Python 测试）；确认 `probe_bot_bundle_input_invalid` 不再出现 |
| `dsh-go/tooling/android-node-probe/verify-source-run.py:12-17`；`verify-arm64-source-run.py:17-26,32` | `ROOT = Path(__file__).resolve().parents[3]` 迁移后变成仓库父目录；`INPUTS` 元组中的 `dsh-go/...` 路径在新树不存在，授权校验会取不到内容 | `parents[3]` 改 `parents[2]`；`INPUTS` 全部去掉 `dsh-go/` 前缀（如 `tooling/android-node-probe/node-source-build.json`、`.github/workflows/...` 保持不变）；`verify-arm64-source-run.py` 第 32 行的仓库名/分支检查在 R3 保持现名现分支，R6 改名时再改并同步测试 | 在 R3 通过 `python3 -m py_compile` 与 `test_source_inputs.py`/`test_arm64_source.py` 的 fixture 测试；CI `android-node-source`/`android-node-arm64-source` 中调用路径同步更新 |
| `dsh-go/tooling/android-node-probe/test-bunny-preview.py:106`、`test_directory_lease.py:38`、`check-native-files.py:10`、`test-snapshot-stages.py:13`、`test-sqlite-backup.py:16`、`prepare-sqlite.py:212` | 这些脚本用 `parents[1]` 或 `parents[2]` 访问 `app/`、`runtime/`、`LICENSE`；由于 `tooling`、`app`、`runtime`、`LICENSE` 同步上移，相对层级保持不变 | 预计无需改表达式；在 R3 逐项确认并加入静态回归（`prepare-sqlite.py` 从根 `LICENSE` 取 `FD-VFS-AGPL-LICENSE`） | `test-snapshot-stages.py`、`test-sqlite-backup.py` 及 `bot-host` CI；`prepare-sqlite.py` 的 `--help`/测试 |
| `dsh-go/app/tool/guide_sync.py:252`；`sync_mbot_artwork.py:13-15,69`；`make_replay_viewer.py:29-31` | `guide_sync.py` 的 `--repo` 默认 `parents[2]` 迁移后变为仓库根，正好匹配根 `docs/guide` 与根 `app`；`sync_mbot_artwork.py` 的 `APP=parent.parent` 变 `app`、`VENDOR=APP.parent/runtime/vendor/minimax-bot` 仍成立；`make_replay_viewer.py` 的 `ROOT=parents[2]` 变为仓库根，`ROOT/app/lib/...` 仍成立，但 `site/` 当前本就不存在 | `guide_sync.py`/`sync_mbot_artwork.py`/`make_replay_viewer.py` 的路径表达式预计无需改；`sync_mbot_artwork.py:69` 的元数据来源字符串 `'dsh-go/runtime/vendor/minimax-bot'` 不是路径解析，R3 不改，R4/R5 再决定是否更新并重新生成 `ARTWORK-SOURCES.json`；不创建 `site/` | `python3 app/tool/test_guide_sync.py`（或 discovery）；`python3 app/tool/sync_mbot_artwork.py --check`（若脚本支持，见 R2/R3 实测）；检查 `docs/guide` 与 `app/assets/skills/dsh-go-guide` 同步 |
| `dsh-go/tooling/mobile-runtime-bundle/prepare-product.py:178-179,216-230,248-300` | ARM64 准入还依赖 `node-arm64-candidate.json` 与 `PRODUCER_INPUTS`；`REPOSITORY` 修正后，读取候选记录、`check_producer_inputs`、`backup['inputs']` 的 `repo_path` 解析都从仓库根出发 | 与 `5.9` 一起执行；不要在 `prepare-product.py` 中为旧 `dsh-go/` 路径加回退逻辑；保留 `PIN_COMMIT/PREVIEW_PIN` 常量原值 | `test_product_inputs.py`、`test_product_arm64.py`、`test_backup_hosts.py`、`test_arm64_node_consumer.py` 全部通过后方可执行 R3 合并 |
| `dsh-go/tooling/release_assets.py:42,152,165,236`；`test_release_assets.py:31,118,165,180` | 旧仓库名 `ccch1mneyyy/dsh-go` 与资产名 `dsh-go-*` 属于品牌/发布目标，不是文件路径 | R3 不改，避免与路径迁移混合；R4/R6 改名时连同发布流程、测试期望一起改 | R3 仅确认脚本仍能语法检查；发布目标变更在 R6 验证 |

补充：`tooling/android-node-probe` 下的 `check-native-files.py`、`test-snapshot-stages.py`、`test-sqlite-backup.py`、`prepare-sqlite.py` 都通过 `ROOT.parents[1]` 访问根 `app` 或 `runtime`，迁移前后层级相同；不要因为“看到 `parents`”就改，应以目标路径解析结果为准。

### 5.2 Node 运行时与插件工具链

| 文件与位置 | 迁移后的问题 | 建议修改 | 验证 |
|---|---|---|---|
| `dsh-go/runtime/minimax-bot-host/workspace.mjs:4` | 当前 `../../../packages/mbot-workspace-guard/src/index.js` 借助“`runtime/minimax-bot-host` 再上三级到仓库根”工作；迁到根 `runtime/minimax-bot-host` 后多上跳一级，会找不到 `packages` | 改为 `../../packages/mbot-workspace-guard/src/index.js`；这是 R3 必须修的运行时相对导入，不改 guard 逻辑 | `node --test runtime/minimax-bot-host/workspace.test.mjs`；`bot-host` CI 全部 host 测试；`prepare-probe.py --bundle-only` |
| `dsh-go/runtime/minimax-bot-host/upstream-runtime-pin-check.mjs:44-50` | `repoRoot = resolve(scriptDir,'..','..','..')` 迁到根 `runtime/minimax-bot-host` 后指向仓库父目录，`pinDocumentPath` 找不到 `docs/UPSTREAM-RUNTIME.md`；`build.mjs` 也导入该模块 | 改为 `resolve(scriptDir, '..', '..')` 并更新第 46 行注释；`pinDocumentPath = join(repoRoot,'docs','UPSTREAM-RUNTIME.md')` 保持不变；**不得修改 `upstream-runtime-pin.mjs` 的 pin 常量、`docs/UPSTREAM-RUNTIME.md` 的 pin 块或摘要** | `node --test runtime/minimax-bot-host/upstream-runtime-pin.test.mjs`；CI `bot-host` 中 `upstream-runtime-pin-check.mjs --source ...` 必须通过；`build.mjs` 导入路径仍为 `../../runtime/minimax-bot-host/...` |
| `dsh-go/runtime/minimax-bot-host/bunny-context-concurrency.test.mjs:462-463` | 用 `process.cwd() + 'dsh-go/runtime/minimax-bot-host/...'` 拼模块地址；迁移后 CI 从仓库根运行 `node --test runtime/...`，旧路径不存在 | 改为 `new URL('./bunny-context-store.mjs', import.meta.url)` / 对应 compaction 模块，或改为 `join(process.cwd(),'runtime/minimax-bot-host/...')`；优先 import.meta.url，避免工作目录耦合 | 在仓库根执行 `node --test runtime/minimax-bot-host/bunny-context-concurrency.test.mjs`；CI `bot-host` 同命令 |
| `dsh-go/runtime/minimax-bot-host/native-model-broker.test.mjs:238` | `new URL('../../tooling/model-sdk-probe/request-contracts.json', import.meta.url)`：迁移前相对 host 目录上两级到 `dsh-go`；迁移后上两级到仓库根，仍指向 `tooling` | 无需修改；作为“相对层级随目录整体平移”的回归用例保留 | `node --test runtime/minimax-bot-host/native-model-broker.test.mjs`（需 Node 24）；CI `bot-host` |
| `dsh-go/runtime/minimax-bot-host/runtime-startup-progress.test.mjs:25`；`product-bootstrap.test.mjs`；`service.mjs` | 它们使用相对 `runtime/minimax-bot-host` 内的 `../../app/...`、`../native-node/...`、`../vendor/...`；`app`、`native-node`、`vendor` 随迁后层级不变 | 无需修改；不把 `app` 再放进某个子目录 | `node --test runtime/minimax-bot-host/runtime-startup-progress.test.mjs runtime/minimax-bot-host/product-bootstrap.test.mjs runtime/minimax-bot-host/service.test.mjs` |
| `dsh-go/tooling/mobile-runtime-bundle/build.mjs:8-9,55,63,112,120-133` | `here` 为 `tooling/mobile-runtime-bundle`；`../../runtime` 与 `../../LICENSE` 在目录迁移后分别解析到根 `runtime`、根 `LICENSE`；manifest 的 `inputs` 相对键仍为 `../../runtime/...` | `build.mjs` 相对路径无需改；**保留** `['DSH Go', resolve(here,'../../LICENSE')]` 与 `runtime/vendor/minimax-bot/LICENSE` 的许可收集，不在 R3 删除 DSH Go 许可文本；确认根 `LICENSE` 已从 `dsh-go/LICENSE` 迁移 | CI `bot-host` 的 `node tooling/mobile-runtime-bundle/build.mjs ...`；检查 `mobile-manifest.json` 与 `THIRD-PARTY-NOTICES.txt` 仍包含两份 LICENSE |
| `dsh-go/tooling/model-sdk-probe/*.mjs`、`runtime-host-probe/*.mjs`、`android-node-probe/*.mjs` | 大量 `../../runtime/minimax-bot-host/...` 导入；与 `tooling`、`runtime` 一起上移一级，相对层级不变 | 预计无需改导入路径；只改 CI 的 `working-directory`、`--prefix` 与命令参数中的 `dsh-go/`（见 `5.5`） | 各工具 `npm test`/`node --test`/`python3 ... -m unittest`；CI `bot-host`、`native-model-broker`、`android-node-*` |
| `dsh-go/sdk/plugin-kit/scripts/sync-skill.mjs:15`；`bin/preview.mjs:10` | `SKILL_DIR=join(kit,'..','..','app','assets','skills','dsh-go-plugin')`：迁移前 `kit` 在 `dsh-go/sdk/plugin-kit`，`../..` 到 `dsh-go`；迁移后在根 `sdk/plugin-kit`，`../..` 到仓库根，仍指向 `app/assets/skills/...`；`bin/preview.mjs` 的 `../../../app` 同理 | 无需改路径；`sdk` 不要并进 `packages`，否则层级变化会破坏这两处；技能名称 `dsh-go-plugin` 属品牌 B 类，R4 处理 | `node sdk/plugin-kit/scripts/sync-skill.mjs --check`（需对应 Node/依赖）；`flutter test app/test/plugins/...` |
| `dsh-go/sdk/plugin-kit/scripts/wire-check.sh:12-13,23-24,38,93` | `REPO="$KIT/../.."` 迁移后变为仓库根；`runtime/.work`、`runtime/tests`、`runtime/bridge`、`examples/plugins/e2e` 均随迁到根，路径本身可用 | 迁移后无需改 `REPO`；但该脚本依赖旧 `runtime/tests`、`runtime/bridge`、`runtime/.work/x86_64/dsh-prefix`，必须在 R2/R4 拆除旧 runtime 前同步改写或随 YELLOW-1 评估，不得在 R3 删除旧 runtime 后留下失效脚本 | `bash -n sdk/plugin-kit/scripts/wire-check.sh`；在仍保留旧 runtime 的 R3 环境按需运行；R4 清理前做引用扫描 |
| `dsh-go/examples/plugins/*/test/*.test.js` | 用例用 `../../../../sdk/plugin-kit/...` 导入 SDK；`examples` 与 `sdk` 同在仓库根，迁移前后层级相同 | 无需修改 | CI `bot-host`/插件测试；`git grep -n '../../../../sdk/plugin-kit'` 抽查 |

### 5.3 Flutter / Android / Gradle 路径

| 位置 | 迁移后的问题 | 建议修改 | 验证 |
|---|---|---|---|
| `app/pubspec.yaml`（原 `dsh-go/app/pubspec.yaml`） | 见 `5.1` 第一行：`mbot_settings` 的 `../../packages` 越界；`dsh_client`/`dsh_remote` 仍正确 | 仅改 `mbot_settings` 为 `../packages/mbot_settings`；重新生成锁文件；不改包名、版本、资源声明 | Flutter 工具链 `flutter pub get`、`flutter analyze`、`flutter test`；CI `bot-settings` |
| `app/android/app/build.gradle.kts:19,158-160` | `rootProject.file("../../tooling/mobile-runtime-bundle")`：`rootProject` 为 `app/android`，`../..` 仍是仓库根，`tooling` 已随迁到根；`flutter { source = "../.." }` 相对 `app/android/app` 仍为 `app` | 无需修改；确认不要误把 `mobileTooling` 改为 `../tooling` 或绝对路径 | 在 Android/Gradle 环境执行 `./gradlew :app:help` 或 `flutter build apk --debug`；CI `bot-settings` 不构建 APK，需 R6 完整构建验证 |
| `app/android/build.gradle.kts:14` | `.dir("../../build")` 相对 `app/android` 指向仓库根 `build`；迁移前是 `dsh-go/build`；根 `.gitignore` 已忽略 `build/` | 无需修改；确认根 `.gitignore` 保留 `build/` 规则 | Gradle 构建输出目录检查；`git status --short` 不出现构建产物 |
| `app/android/app/src/main/cpp/CMakeLists.txt`、`proguard-rules.pro` | 源码相对 CMake 路径均在 app 内；ProGuard 保留 Kotlin 类名，不是仓库路径；R1 静态搜索未发现 `dsh-go` 文件路径 | 无需修改；不要改 `CMakeLists.txt` 里的库名/包名，不改 ProGuard 类名 | R6 原生构建与 JNI 测试；`git grep -n 'dsh-go' app/android/app/src/main/cpp app/android/app/proguard-rules.pro` |
| `app/test/**` 对 `packages/dsh_client` 的相对导入（如 `app/test/chat/approval_completion_owner_test.dart:13`、`app/test/chat/support/session_sync_host.dart:15`） | 迁移前 `../../../packages`/`../../../../packages` 从 `dsh-go/app/test/...` 到 `dsh-go/packages`；迁移后 app 与 packages 同步上移到根，层级不变 | 无需修改；不要只移动 app 不移动 packages | Flutter 测试在 CI `bot-settings`/完整 R6 测试；`flutter test app/test/chat/...` |
| `app/test_scope/test_bot_manifest.py`、`test_bot_storage_policy.py` | 以 `APP = Path(__file__).resolve().parents[1]` 定位 `app/android/...`，随 app 平移不变 | 无需修改；CI 改为在仓库根运行 `python3 -m unittest discover -s app/test_scope -v` | `python3 -m unittest discover -s app/test_scope -v`；CI `bot-scope` |
| `app/android/app/src/main/kotlin/.../DirectLaunch.kt:13-15,84-86` 等 `opt/dsh-go/direct/...` | 这是旧 rootfs 内部的运行时路径（设备文件系统），不是仓库路径；R3 不改，R4/R6 旧 runtime 清理时单独设计 | 保留不动；不得用仓库路径替换 | `git grep -n 'opt/dsh-go' app/android`；旧 runtime 测试；YELLOW-1 专项 |
| `app/android/app/src/main/kotlin/.../GuestSetup.kt:37-40,79`、`ManagedSkillInstaller.kt:94,135` 等 `dsh-go-*` 技能名 | 是品牌/协议/兼容标识，不是文件系统路径；属 BRAND-LICENSE-AUDIT B/C 类 | R3 不改；R4 只改展示/可安全替换文案；涉及 `$DSH_HOME/dsh-go`、技能目录、安装标记的变更需单独设计并测试升级兼容 | `git grep`；R4 品牌测试；R6 升级兼容 |

### 5.4 文档、旧 runtime 与资源目录

- `docs/` 分流后，`docs/guide` 仍是 `guide_sync.py` 的默认输入；不得把 `docs/guide` 放到 `docs/upstream/dsh-go/guide`，否则 `guide_sync.py` 与打包技能会失效。
- `dsh-go/docs/{README,AGENTS,...}` 与 `dsh-go/docs/assets` 移到 `docs/upstream/dsh-go/` 后，这些文件中的相对链接会因层级变化失效；R3 必须机械修正链接或搬移引用目标，保证 `docs-links` 工作流通过；内容重写与“上游/历史”标注放 R5，不要把链接修复和内容重写混成一次不可审阅的大改。
- `dsh-go/docs/UPSTREAM-RUNTIME.md` 保持在根 `docs/UPSTREAM-RUNTIME.md`（不在 `docs/upstream` 内），因为 `upstream-runtime-pin-check.mjs` 固定读取该路径；R3 不修改其 pin 块。文档末尾关于“钉点树尚未打包进 APK”的漂移由 R5 按校验流程修正。
- `dsh-go/ASSETS.md`、`THIRD_PARTY_NOTICES.md` 移到根后，文内 `app/...`、`dsh-go/...` 相对链接/路径引用需在 R3/R5 同步；许可证正文本身不得改写。`ASSETS.md` 与 `THIRD_PARTY_NOTICES.md` 是 BLUE，不随清理删除。
- `runtime/tests`、`runtime/bridge`、`runtime/.work` 等旧目录迁移后仍被 `wire-check.sh` 等旧工具引用；R3 只平移，不删旧 runtime；任何删除必须等 YELLOW-1 解耦评审通过。
- `app/assets/` 保持 `app/assets` 不变；`sync_mbot_artwork.py` 的 `VENDOR=APP.parent/runtime/vendor/minimax-bot` 仍成立；`sync-skill.mjs` 输出 `app/assets/skills/dsh-go-plugin` 仍成立；本 R3 不创建 `app/assets/runtime`、不创建 `site/`、不创建顶层 `third_party/` 空目录。

### 5.5 GitHub Actions 工作流（9 个保留，1 个随 GREEN-1 删除）

| 工作流 | 现状中与 `dsh-go` 绑定的点 | R3 修改 |
|---|---|---|
| `.github/workflows/android.yml` | `paths: ['app/**', ...]`、`gradle --no-daemon :app:assembleDebug` | 不属于产品工作流；R2 随 GREEN-1 删除，R3 不迁移 |
| `bot-host.yml` | `paths` 16 组 `dsh-go/...`；`working-directory: dsh-go` 两处；`working-directory: dsh-go/runtime/minimax-bot-host`；`working-directory: dsh-go/packages/dsh_client`；`node --test dsh-go/runtime/...`；`npm ci --prefix dsh-go/runtime/...`；`node dsh-go/tooling/...` | 全部路径去掉 `dsh-go/` 前缀（`app/...`、`runtime/...`、`packages/...`、`tooling/...`）；删除 `working-directory: dsh-go` 或改为仓库根；`dsh_client` 改 `packages/dsh_client`；`runtime-host-probe` 改 `tooling/runtime-host-probe`；`upstream-runtime-pin-check.mjs` 步骤保持 `working-directory: runtime/minimax-bot-host`；`packages/mbot-workspace-guard` 与 `docs/UPSTREAM-RUNTIME.md` 路径不变 |
| `bot-scope.yml` | `paths: ['dsh-go/**', ...]`；`working-directory: dsh-go`；`python3 -m unittest discover -s app/test_scope -v` | 触发路径改为 `app/**`、`runtime/**`、`packages/**`、`tooling/**`、`sdk/**`、`market/**`、`examples/**` 与工作流自身（覆盖原 `dsh-go/` 全部区域且不触发根原型）；删除 `working-directory`，从仓库根运行 `python3 -m unittest discover -s app/test_scope -v` |
| `bot-settings.yml` | 触发路径 `dsh-go/app/...`；`working-directory: dsh-go/app` | 触发路径改为 `app/...`；`working-directory: app`；`DSH_TEST_FONT_DIR` 等环境变量名不变（品牌改名属 R4）；命令中的相对路径不变 |
| `docs-links.yml` | 命令 `python3 tooling/docs-links/check_links.py --root . README.md docs tooling/docs-links`；触发 `README.md`、`docs/**`、`tooling/docs-links/**` | 工作流本身无需改；但 R3 移动 `docs` 与新增 `docs/refactor` 后必须确认该检查仍通过（新文档、`docs/upstream`、根 `ASSETS/THIRD_PARTY_NOTICES` 的被引用目标都要检查） |
| `native-model-broker.yml` | 触发路径 `dsh-go/...`；`cache-dependency-path: dsh-go/tooling/model-sdk-probe/package-lock.json`；`working-directory: dsh-go/tooling/model-sdk-probe`；内联 `import("./dsh-go/runtime/minimax-bot-host/upstream-runtime-pin.mjs")`；`bash dsh-go/tooling/test-native-model-broker.sh`；`gradle ... -p dsh-go/tooling/android-broker-probe` | 全部去掉 `dsh-go/` 前缀；`import("./runtime/minimax-bot-host/upstream-runtime-pin.mjs")`；`bash tooling/test-native-model-broker.sh`；`gradle -p tooling/android-broker-probe` |
| `android-node-probe.yml` | 大段 `paths` 与 `paths-ignore` 均为 `dsh-go/...`；`npm ci --prefix dsh-go/tooling/model-sdk-probe`；`python3 dsh-go/tooling/android-node-probe/...`；`node --test dsh-go/...`；`bash dsh-go/tooling/android-node-probe/run-device-tests.sh`；`artifact` 路径 `dsh-go/tooling/...` | 全部去前缀：`app/...`、`runtime/...`、`tooling/...`；保留所有触发文件集合不变，只改前缀；`model-sdk-probe` 的 node_modules 与缓存路径在根 `.gitignore` 中对应 `tooling/model-sdk-probe/node_modules/`；输出目录改为 `tooling/android-node-probe/build/...` |
| `android-node-source.yml` | `paths` 为 `dsh-go/tooling/...`；内联 `Path('dsh-go/tooling/android-node-probe/node-source-build.json')`；`hashFiles('dsh-go/tooling/...')`；`python3 dsh-go/tooling/...` | 去前缀；`hashFiles('tooling/android-node-probe/node-source-build.json')`；输出/上传路径同步为 `tooling/...`；不改变 pin 内容与 NDK 版本 |
| `android-node-arm64-source.yml` | `paths`、`Path('dsh-go/.../node-arm64-source-build.json')`、`hashFiles`、`python3 .../build-arm64-source.py`、`python3 .../verify-arm64-source-run.py` 等 | 去前缀；`verify-arm64-source-run.py` 的 `INPUTS` 同步为 `tooling/...`；因涉及 ARM64 候选记录，按 `5.9` 的专项提交执行；cache key 仅因路径变化而变化，不升级 ccache 版本 |
| `android-broker-device.yml` | `paths` 为 `dsh-go/...`；`python3 dsh-go/tooling/android-node-probe/prepare-backup.py`；`bash dsh-go/tooling/android-broker-probe/run-device-tests.sh`；内联 XML `Path('dsh-go/tooling/android-broker-probe/build/...')`；`artifact` 路径 | 全部去前缀；Python XML 根路径改 `tooling/android-broker-probe/build/outputs/androidTest-results/connected`；保留 API 26/35 matrix、KVM 条件、artifact 只保存 XML 的约束 |

**CI 迁移通用规则**：只替换仓库相对路径、`working-directory`、`--prefix`/`--cache-dependency-path`/`hashFiles` 参数与内联 Python 的 `Path('...')`；不要修改 runner、Node/JDK/NDK/Gradle 版本、测试断言、权限或 artifact 保留策略。`GITHUB_WORKSPACE`/`RUNNER_TEMP` 等绝对路径变量不需要改。迁移后应触发全部 9 个工作流（含 `workflow_dispatch`）验证，不能只跑静态 grep。

### 5.6 `.gitignore` 合并

根 `.gitignore` 需合并 `dsh-go/.gitignore` 的有效规则并调整路径（合并后删除 `dsh-go/.gitignore`）：

- 保留根现有规则：`.gradle/`、`build/`、`**/build/`、`local.properties`、`*.iml`、`.idea/`、`*.jks`、`*.keystore`、`__pycache__/`、`*.py[cod]`。
- 根规则 `/dsh-go/tooling/mobile-runtime-bundle/node_modules/` 改为 `/tooling/mobile-runtime-bundle/node_modules/`；如需同时防旧路径残留，可保留旧行到 R3 合并完成后再删，但不要遗留到 R3 验收。
- 合并 `dsh-go/.gitignore` 的运行时/工具缓存：`.refs/`、`tooling/*.log`、`tooling/env.sh`、`tooling/shots/`、`runtime/.cache/`、`runtime/out*/`、`runtime/.work/`、`runtime/.build-*.log`、`**/.dart_tool/`、`app/build/`、`app/android/build/`、`*.apk`、`*.aab`、`**/test/**/failures/`、`.harness-tmp*/`、`.claude/`、`runtime/media/dsh-media/node_modules/`、`tooling/model-sdk-probe/node_modules/`、`app/test/promo_capture/`、`site/build/`、`/dist/`、`tooling/model-sdk-probe/.build/`、`**/.kotlin/`、`**/.cxx/`。
- 因为 `app/`、`runtime/`、`tooling/` 都从 `dsh-go/` 移到根，上述不带前缀的规则在新布局下自然生效；不要误删根 `build/` 与 `local.properties`（Flutter/Gradle 本地属性由开发者生成，不入库）。
- 验证：`git status --short --ignored` 抽查 `tooling/mobile-runtime-bundle/node_modules`、`tooling/model-sdk-probe/node_modules`、`runtime/.cache`、`app/build`、`app/android/build` 均被忽略；不得把 node_modules/构建产物加入提交。

### 5.7 生成物与资源加载路径

| 生成/加载项 | 迁移前位置/路径来源 | 迁移后位置与动作 |
|---|---|---|
| Flutter 资源 | `app/pubspec.yaml` 中 `assets/...`，`rootBundle` 读取；`sync_mbot_artwork.py` 写 `app/assets/mbot` | 仍为 `app/assets/...`；不移动 `app/assets`；核对 `pubspec.yaml` 的 `assets` 列表与 generator 输出 |
| 内置技能 `dsh-go-guide` | `guide_sync.py` 从 `docs/guide` 生成 `app/assets/skills/dsh-go-guide` | 根 `docs/guide` + `app/assets/skills/...` 保持；运行 `guide_sync.py` 验证无差异；技能名/品牌 R4 单独处理 |
| 内置技能 `dsh-go-plugin` | `sync-skill.mjs` 从 `sdk/plugin-kit` 生成 `app/assets/skills/dsh-go-plugin` | `sdk` 位于根后 `../..` 仍到仓库根；运行 `sync-skill.mjs --check`；不得删 `sdk/platform-kit/schema` 等源 |
| mbot 美术元数据 | `sync_mbot_artwork.py:69` 写 `ARTWORK-SOURCES.json` 的 `source: 'dsh-go/runtime/vendor/minimax-bot'` | 路径解析不依赖该字符串；R3 保留原值避免无意义生成物 diff；R4/R5 再更新来源展示并校验哈希 |
| 分享回放页面 | `make_replay_viewer.py:29-31` 依赖仓库根 `site/share` 与 `app/lib/share_code/replay_viewer.g.dart` | 当前 `site/` 不存在，R3 不创建；脚本的 `ROOT=parents[2]` 迁移后变为仓库根，`ROOT/app/...` 正确；是否恢复 `site` 在 R5 决定 |
| 移动端 product bundle | `prepare-product.py` 输出默认 `tooling/mobile-runtime-bundle/build/product/<abi>`（迁移前 `dsh-go/tooling/...`） | 输出随 `tooling` 迁移；生成物被 `**/build/` 忽略；不提交 `build`；`product-inputs.json` 的 `sources` 键仍为根相对 `runtime/...`/`tooling/...` |
| Android APK 输出 | `build-apk.sh` `APP=$ROOT/app`、`OUT=$APP/build/app/outputs/flutter-apk` | 迁移后 `ROOT` 为仓库根、`APP` 为根 `app`，输出 `app/build/...`；`tooling/build_number.py` 路径也成立；APK 不入库 |
| 第三方许可随包文件 | `build.mjs` 将根 `LICENSE`、`runtime/vendor/minimax-bot/LICENSE`、上游 checkout `LICENSE` 写入 `THIRD-PARTY-NOTICES.txt`；`prepare-backup.py`/`prepare-probe.py` 复制根 `LICENSE` 与 vendor/guard LICENSE | 迁移后 `../../LICENSE`、`DSH / 'LICENSE'`、`DSH / 'runtime/vendor/...'` 都指向根对应文件；不得因路径变化漏收集许可 |
| 运行时内置资源 | `runtime/minimax-bot-host/service.mjs:53` 等以 `import.meta.url` 相对 `../vendor/minimax-bot/` 定位；`runtime/native-node`、`native-sqlite` 相对 `runtime` | 仅当 `minimax-bot-host` 与 `vendor` 同处 `runtime` 时保持成立；不要把 `vendor` 移到 `third_party` 或顶层 `assets` |

### 5.8 上游 runtime 钉点、完整性与许可证保留

1. **不可改的 pin**：`runtime/minimax-bot-host/upstream-runtime-pin.mjs` 中的 `UPSTREAM_RUNTIME_COMMIT`（`97818b2890b4acae1c6bd1200a226ff506680628`）及 preview pin `787f87af8420e55fb7f3c51e254db696e6eb3ab2`（见 `prepare-product.py:34-35` 与 `run-bunny-device.py:22`）必须保持分离且原值不变；`runtime/vendor/minimax-bot` 的 93 个文件、`runtime/vendor/UPSTREAM.md` 原样保留，不做去重、格式化或内容替换。
2. **pin 文档**：`docs/UPSTREAM-RUNTIME.md` 保持在根 `docs/UPSTREAM-RUNTIME.md`；R3 只允许改 `upstream-runtime-pin-check.mjs` 的 `repoRoot` 计算，不允许改文档中 pin/摘要块；`upstream-runtime-pin.test.mjs` 必须通过。文末“钉点树尚未打包进 APK；dsh-go 内当前仍是 DSH runtime”的漂移留到 R5 按批准流程同步。
3. **许可文本**：`dsh-go/LICENSE`（AGPL-3.0）迁移为根 `LICENSE`，内容逐字节不变；`ASSETS.md`、`THIRD_PARTY_NOTICES.md` 迁移到根并保留全部条款；`packages/dsh_remote/LICENSE-ds-harness-remote`、`sdk/plugin-kit/LICENSE`、`examples/plugins/*/LICENSE`、`market/vendor/native-schema/LICENSE`、`runtime/media/dsh-media/LICENSE`、`app/assets/mbot/LICENSE.minimax-bot`、`runtime/vendor/minimax-bot/LICENSE`、`app/assets/licenses/webrtc-150.7871.04.md`、`app/assets/fonts/OFL.txt` 等全部随目录保留，不能在 R3 去重或删除。
4. **许可收集链**：`tooling/mobile-runtime-bundle/build.mjs:112` 的 `resolve(here,'../../LICENSE')` 与 `resolve(here,'../../runtime/vendor/minimax-bot/LICENSE')` 在迁移后分别解析根 `LICENSE` 与 `runtime/vendor/minimax-bot/LICENSE`；`prepare-backup.py:259-260` 的 `DSH / 'LICENSE'` 与 `DSH / 'runtime/vendor/minimax-bot/LICENSE'`、`prepare-probe.py:145` 的 `DSH / 'runtime/vendor/minimax-bot/LICENSE'` 均需在迁移后仍可读；这些不是普通路径，删除会导致许可随包缺失/构建失败。
5. **不得借迁移改运行时结构**：不修改 `runtime/native-node/{bootstrap.cjs,product_entry.inc,synchronous_files.inc}`、不修改 `runtime/minimax-bot-host/mobile-runtime-entry.mjs` 的 FD/路径校验契约、不修改 SQLite 库名/ABI/NDK 钉点；这些属于 RED/BLUE 或需单独评审的运行时安全行为。

### 5.9 专项：ARM64 候选记录与路径完整性绑定（必须单独评审）

这是 R3 最容易被“只改路径”掩盖的高风险点，不能与普通目录移动混在一个不可审阅的提交里：

- `prepare-arm64-node.py:34-42` 将 `PROBE` 写死为 `'dsh-go/tooling/android-node-probe'`，并由 `PRODUCER_INPUTS` 生成 4 个路径键；`node-arm64-candidate.json` 的 `producer.inputs` 正是这 4 个带 `dsh-go/` 前缀的键及其 SHA-256（基线记录里 `producer.commit = 40c922a1d30f288ee065c77aa5bea66626dfaedf`）。`check_producer_inputs()`（:111-130）要求请求集合与 `PRODUCER_INPUTS` **完全相等**，并用 `git show HEAD:<path>` 重算每个内容的 SHA-256，再检查 `producer.commit` 是当前 HEAD 的祖先。
- 迁移后若保留旧键，`HEAD:dsh-go/tooling/...` 不存在，准入失败；若只改 `PROBE` 而不改记录，集合不相等；若只改记录键而不改 `PROBE`/消费者/测试，集合也不相等。因此至少需要同步修改：`prepare-arm64-node.py`、`build-arm64-source.py:24-31`（`REPOSITORY`）、`test_arm64_node_consumer.py:27`（`PROBE` 常量，fixture 路径随之走新布局）、`node-arm64-candidate.json` 的 4 个 `producer.inputs` 键、`verify-arm64-source-run.py:20-26` 的 `INPUTS`、`prepare-product.py:33`（`REPOSITORY`）以及镜像它们的 CI 路径。
- **哈希语义**：如果 R3 只是移动这 4 个文件（`node-arm64-source-build.json`、`build-arm64-source.py`、`build-source.py`、`node-source-build.json`）且不改其内容，它们的 SHA-256 不变，理论上可以只把记录中的键改成 `tooling/android-node-probe/...` 而保留哈希值；但 `producer.commit` 指向的是旧树的 commit，修改候选记录属于修改“已评审来源记录”，不是普通路径重构，**必须由维护者在单独提交中明确批准**（最好在提交说明中列出旧键→新键映射与“四个文件字节未变”的校验），不得静默改。若为了迁路径同时改了任一 producer 输入内容，则必须重新执行产线/重新评审并更新哈希与 commit；当前审计环境无 NDK/JDK/Android 工具链，不能假装重跑。
- 若无法在 R3 验收前完成上述批准，`dsh-go/` 目录的完全移除应暂停/拆成“迁移其他目录 + 保留/暂缓 android-node-probe 子树”的过渡方案；不得以“先改坏再修”或把候选记录排除在完整性检查之外的方式绕过。
- 验证基线：`python3 -m unittest discover -s tooling/android-node-probe -p 'test_arm64_node_consumer.py' -v`，其中应覆盖 producer inputs 改变被拒绝、记录集合不一致被拒绝、approved fixture 可通过；`test_product_arm64.py` 验证消费者；CI `android-node-arm64-source` 与 `prepare-product.py --abi arm64-v8a` 需在具备 NDK 的 runner 上通过。该检查不得触碰 `node-arm64-source-build.json` 的版本/摘要或上游 pin 常量。

## 6. 迁移执行顺序、验证与回滚

### 6.1 推荐执行顺序（R3 开始时）

1. **先完成 R2 并以 R2 结果为基线**：确认 GREEN-1（根原型 18 文件与 `.github/workflows/android.yml`）已删除，R2 文档同步已通过 `docs-links`；在 R3 分支起点记录完整 SHA（不改写历史、不 force push）。
2. **提交 1：纯移动**。在检查 `git status --short` 无构建产物/缓存后，用 `git mv` 执行第 4 节映射：`dsh-go/app`→`app`、`dsh-go/runtime`→`runtime`、`dsh-go/packages/*`→`packages/*`、`dsh-go/tooling/*`→`tooling/*`、`dsh-go/sdk`→`sdk`、`dsh-go/market`→`market`、`dsh-go/examples`→`examples`；按第 4.4 节拆分 `dsh-go/docs`；把 `dsh-go/LICENSE`→`LICENSE`、`dsh-go/ASSETS.md`→`ASSETS.md`、`dsh-go/THIRD_PARTY_NOTICES.md`→`THIRD_PARTY_NOTICES.md`；`dsh-go/README*.md`/`AGENTS.md`/`CONTRIBUTING*`→`docs/upstream/dsh-go/`；合并 `.gitignore` 并删除 `dsh-go/.gitignore`。**本提交不包含业务逻辑修改**；中间提交允许测试暂时失败，但不得合并/部署。
3. **提交 2：路径修复**。按第 5.1–5.6 节修改相对路径、`pubspec.yaml`、CI 工作流与文档链接；包括 `workspace.mjs`、`upstream-runtime-pin-check.mjs`、`prepare-probe.py`、`prepare-product.py`、`bundle-bot-service.mjs`、`run-bunny-device.py`、`prepare-arm64-node.py`/`build-arm64-source.py`、`verify-*.py`、`probe-bundle.test.mjs`、`bunny-context-concurrency.test.mjs`、`bot-*.yml` 等。不得修改 `applicationId`/`namespace`/JNI、依赖版本、pin 常量、许可证正文或 `opt/dsh-go` 设备路径。
4. **提交 3（单独评审）：ARM64 候选记录路径迁移**。按 `5.9` 在同一个可回滚提交中更新 `node-arm64-candidate.json` 的 `producer.inputs` 键、`PROBE`/`PRODUCER_INPUTS`/`verify-arm64-source-run.py` 及测试；提交说明必须记录旧键→新键、四个 producer 输入文件的字节哈希未变（或如变更则重新评审/重跑产线的证据）。若维护者未批准，**不得移除 `dsh-go/` 或合并 R3**。
5. **提交 4（按需）：文档链接与路径文案修正**。只做移动导致的相对链接修复、`docs/upstream` 说明与 `README/AGENTS` 中实际路径同步；完整文档/品牌/开发规范重建留到 R5。不要在本提交修改 `docs/UPSTREAM-RUNTIME.md` 的 pin 块。

### 6.2 R3 合并前验证门禁

| 门禁 | 命令/方式 | 通过标准 |
|---|---|---|
| 工作区与提交卫生 | `git status --short`；`git diff --stat -M`；`git ls-files` 计数 | 仅出现计划内移动与路径改动；无 `node_modules`、`build/`、`.dart_tool`、`.gradle`、`*.apk`、`__pycache__`、凭据或临时分析文件被加入 |
| 全仓路径残留 | `git grep -nE 'dsh-go/(app|runtime|packages|tooling|sdk|market|examples|docs)'`；`git grep -nE '\.\./\.\./\.\./packages'` | 代码/构建脚本/workflows 中无旧文件系统路径；允许保留的 `/dsh-go/v1/...` 协议路径、`opt/dsh-go` 设备旧 runtime 路径、`docs/upstream` 历史说明与 `docs/refactor` 审计引用需逐类人工确认，不能简单全量删除 |
| 文档链接 | `python3 tooling/docs-links/check_links.py --root . README.md docs tooling/docs-links`；`python3 -m unittest discover -s tooling/docs-links -p 'test_*.py' -v` | 退出码 0；`docs/upstream/dsh-go`、移动后的 `docs/{guide,design,plugins,testing,forum}`、根 `ASSETS.md`/`THIRD_PARTY_NOTICES.md` 无失效相对链接 |
| Python 测试 | `python3 -m unittest discover -s app/test_scope -v`；`python3 -m unittest discover -s tooling/android-node-probe -p 'test_*.py' -v`；`python3 -m unittest discover -s tooling/mobile-runtime-bundle -p 'test_*.py' -v`；`python3 tooling/test_build_number.py`、`tooling/test_apk_delta.py`、`tooling/test_release_assets.py` | 全部通过（依赖真实 NDK/JDK/Node 24 的用例在具备对应工具的 CI/环境补齐；不得把因路径导致的失败标为“环境问题”而不复查） |
| Node 单元/契约测试 | 以 CI `bot-host.yml` 的命令在仓库根执行：`node --test runtime/minimax-bot-host/workspace.test.mjs runtime/minimax-bot-host/upstream-runtime-pin.test.mjs runtime/minimax-bot-host/bunny-context-concurrency.test.mjs ...`；`node --test tooling/android-node-probe/probe-bundle.test.mjs` | 全部通过；特别覆盖 `workspace.mjs` 导入、`bunny-context-concurrency` 模块路径、probe 许可与 bundle 输入 |
| 上游 pin 完整性 | `node --test runtime/minimax-bot-host/upstream-runtime-pin.test.mjs`；`node runtime/minimax-bot-host/upstream-runtime-pin-check.mjs --source <pinned-checkout>`；`git diff 15b880f -- runtime/minimax-bot-host/upstream-runtime-pin.mjs docs/UPSTREAM-RUNTIME.md runtime/vendor/minimax-bot` | pin 测试与 `--source` 检查通过；上述 pin 文件/vendor 快照无 diff（`upstream-runtime-pin-check.mjs` 只允许 `repoRoot` 行改动） |
| 许可证与构建收集 | 比对 `LICENSE` 与原 `dsh-go/LICENSE` SHA-256 一致；检查 `ASSETS.md`、`THIRD_PARTY_NOTICES.md`、各包/示例/资产 LICENSE 仍在；CI `bot-host` 的 `mobile-runtime-bundle`/`runtime-host-probe` 步骤 | `LICENSE` 字节不变；`build.mjs` 生成的 `THIRD-PARTY-NOTICES.txt` 仍含 DSH Go、MiniMax Bot、上游 runtime 与依赖许可；无许可文件丢失 |
| Flutter/Android 静态与测试 | `cd app && flutter pub get && flutter analyze`；CI `bot-settings.yml` 与 `bot-scope.yml` 的测试命令；R6 具备工具链后构建 debug/release | `pubspec.yaml` path 依赖解析成功；分析/测试通过；R3 不要求在本审计沙箱构建 APK，但合并前必须在 CI 或本地 Android 环境验证 |
| CI 全部保留工作流 | 观察 9 个工作流（`bot-host`、`bot-scope`、`bot-settings`、`docs-links`、`native-model-broker`、`android-node-probe`、`android-node-source`、`android-node-arm64-source`、`android-broker-device`） | 全部为绿或按仓库既有允许的 `workflow_dispatch`/设备条件通过；`android.yml` 已随 R2 删除且不残留触发引用 |
| 身份与数据兼容红线 | `git diff 15b880f -- app/android/app/build.gradle.kts` 检查 `applicationId/namespace`；`git grep -n 'io.github.ccch1mneyyy.dsh_app\|minimax-bot-runtime\|mbot_provider_v2\|dsh-chat-done-2\|dshgo'` | R3 diff 中无 `applicationId`/`namespace`/JNI/双库路径/SharedPreferences/Keystore/通知渠道/Deep Link 修改；旧 `opt/dsh-go` 设备路径未被替换 |
| ARM64 专项 | `python3 -m unittest discover -s tooling/android-node-probe -p 'test_arm64_node_consumer.py' -v`；`test_product_arm64.py`；候选记录 diff 审查 | `producer.inputs` 键集合与 `PRODUCER_INPUTS` 完全一致；四个输入内容哈希与记录一致；`producer.commit` 仍是 HEAD 祖先；维护者书面批准路径键变更 |

### 6.3 回滚方式

- R3 开始前保留本地分支/标签或记录 R2 合并后的 SHA（例如用独立备份分支，不改远端、不重写历史）；每个提交保持独立、可 `git revert`。
- 若提交 2 的路径修复导致某测试失败：只回滚/修正该提交，不重新执行历史改写；若提交 3 候选记录审批未通过，回滚提交 3 并暂停 R3 合并，保留 `dsh-go/` 原状或恢复目录，不删除证据。
- 若合并后出现 pin/许可回归：优先 `git revert` 整个 R3 合并提交（或按逆序回滚提交 3→2→1），确认 `runtime/vendor/minimax-bot`、`docs/UPSTREAM-RUNTIME.md`、`LICENSE`、`THIRD_PARTY_NOTICES.md`、`ASSETS.md` 恢复原字节后再排查。
- R3 只移动仓库文件与改构建路径，不执行 Android 数据迁移、不重置模拟器/设备、不修改 APK 签名；因此回滚仓库即可恢复构建与安装兼容性。若 R4/R6 另立 applicationId/JNI/数据迁移设计，必须单独保存回滚与升级验证方案，不能套用本节的普通目录回滚。

## 7. 迁移待决项与门禁

1. **ARM64 候选记录路径迁移批准**（`5.9`）：R3 的硬门禁；未批准前不能移除 `dsh-go/` 或合并迁移。
2. **旧 DSH runtime、旧 UI、手机操控的删除时机**：均属 YELLOW，必须先在 R4 前后拆除 Kotlin/Manifest/RootGate/PhonePlugin/Gradle/ProGuard 接线并验证，再由专门清理轮次处理；R3 只移动、不删。
3. **文档搬迁后的内容重建**：R3 只保证链接可达与路径正确；`docs/upstream/dsh-go` 的历史定位、`docs/UPSTREAM-RUNTIME.md` 漂移、根 README/AGENTS 重写属于 R5。
4. **品牌与 Android 身份分离**：A/B/E 类在 R4 处理；C 类（`applicationId`、`namespace`、Kotlin/JNI、双 SQLite、SharedPreferences、Keystore、通知渠道、Deep Link 等）不得与 R3 目录迁移或 R4 普通改名混合，必须另立设计、升级/回滚与真机验证。
5. **旧 `wire-check.sh` 与旧 runtime 的联动**：只要旧 `runtime/tests`、`runtime/bridge` 仍保留，`sdk/plugin-kit/scripts/wire-check.sh` 就仍能用根路径访问；若后续清掉旧 runtime，必须同步改写该脚本及其文档，避免留下悬空命令。
