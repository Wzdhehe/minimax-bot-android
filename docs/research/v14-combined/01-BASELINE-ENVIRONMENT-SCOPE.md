# 01 · 基线、环境与被测范围

## 1. 元信息

| 项 | 值 |
| --- | --- |
| 仓库 | `Wzdhehe/minimax-bot-android` |
| 验收分支 | `qa/v14-combined`（独立工作树 `/workspace/v14/combined`） |
| 固定基线（对照，V13） | `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`（`origin/fix/v13-combined`） |
| 唯一被测版本（V14 联合候选） | `f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`（`origin/fix/v14-combined`） |
| 目标 tree / parent | `c85bf86b74d37ea5595a85c67500aeea2f1d77e2` / `7be66b41c0dfb5a7dcb072ad9f6d3a3abf45e47a` |
| 目标相对 V13 的改动 | 58 files changed, 2269 insertions(+), 269 deletions(-) |
| 验收日期（UTC） | 2026-12-29 |
| 验收角色 | 云 MCode 独立验收员（MCode9-combined 第二阶段联合复验） |

## 2. 版本来源与祖先核对

已在 `/workspace/v14/src` 中核对 `origin/fix/v14-combined` 与指定 SHA 一致（`git rev-parse`），并在目标工作树中逐一验证祖先（`git merge-base --is-ancestor <commit> f411d72f`，全部 exit 0）：

| 来源 | 完整 SHA | 是目标祖先 |
| --- | --- | --- |
| A · guest | `3db012515621e8c73701912fb51b042ad2f81467` | 是 |
| B · settings | `0d04e47d6250a221b681f1b7483b5058c6b8f50d` | 是 |
| C · Android callback | `71522cf5098c1e3c85d59bc76082d322bf981825` | 是 |
| 主聊活动 | `4c57d65378691d42f53615860974d1e86977915c` | 是 |

目标相对 V13 改动的文件范围按目录核对：Android Kotlin（MainActivity、BrowserPage、PhoneControl/PhonePlugin/PhoneTicker/SystemActions/A11yKeeper、BunnyPolling、UbuntuChannel）、Dart（app.dart、bunny_activity.dart、bunny_preferences.dart、bunny_home.dart 等 10 文件）、Ubuntu runtime（Java/Node）、`bunny-history.mjs`/`bunny-task-scheduler.mjs`、`bunny-preview.mjs`/`bunny-actions.mjs`；**未改** `dsh-go/tooling/bunny-plugins` 源码、`mobile-runtime-bundle`、依赖锁、上游 pin、签名、CI 或发布 APK（`git diff --name-only 20d96ca6 f411d72f` 过滤 lock/pins/signature/.github/build.gradle/pubspec 无命中）。

## 3. 工作树边界与隔离

- 只新增：`docs/research/v14-combined/` 与 `dsh-go/tooling/bunny-reliability/v14-combined/`。
- 未改产品源码、既有测试或断言、上游 pin、签名、生产 CI、依赖锁或发布 APK；未创建 PR、未合并任何 QA 或联合分支。
- 与产品源码同根执行的 QA 工具均直接 import 产品模块，未写产品树；插件生成物与 node_modules 仅在独立目录 `/workspace/v14/plugin-build-v14` 构建，通过产品树中的**临时符号链接**参与测试（提交前已全部删除，见第 6 节记录）；不把 QA 工具或依赖纳入产品提交。
- 临时副本 `dsh-go/tooling/bunny-reliability/v12-combined-final/` 与 `v14-transport/` 是运行旧 QA 工具用的未跟踪副本，已从产品树删除，不属于提交。

## 4. 工具链与版本

| 项 | 值 / 说明 |
| --- | --- |
| Node（主验收运行器） | `v24.22.3`（`/workspace/v14/node24/bin/node`；所有 V14 测试/probe/soak 均用此版本） |
| Node（其他） | 22.19.0 仅在沙箱 PATH 中，不作为本次验收结论依据 |
| Python | 3.11.2（仅辅助统计/通知 QA 的 Python 侧脚本） |
| git | 2.39.5 |
| JDK / Kotlin | OpenJDK `17.0.21.1`；Kotlin `2.4.0` 编译器 + JUnit 4.13.2（仅 PhoneTicker JVM 夹具；非 Android 工具链） |
| 缺失（阻塞项） | Flutter / Dart SDK、Android SDK/NDK、Gradle、adb、模拟器、真实设备；无真实 QEMU 运行环境 |
| 数据库 | Node 24 内置 `node:sqlite`（`:memory:` 或临时文件）；无外部数据库或网络服务 |

## 5. V14 插件独立构建（MCode 8）

按产品 `build.mjs` 在独立目录构建；固定上游源码目录实测 HEAD：

- `official-src`：`83d6ef829e74471eef2ab0adfac9fad361c71967`
- `webui-src`：`78ff70e617f6a778b799f2759d4b362de9fa512f`（`mcode-webui/minimax-code`，产品构建固定版本）

命令（在 `/workspace/v14/plugin-build-v14`，复制目标提交的 `dsh-go/tooling/bunny-plugins` 且链接独立 node_modules 后）：

```bash
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 \
  OFFICIAL=/workspace/v14/official-src WEBUI=/workspace/v14/webui-src node build.mjs
```

构建生成物 SHA256（已全部核对）：

| 文件 | SHA256 |
| --- | --- |
| `mobile.generated.mjs` | `0ac4b51e5d8f5d6a47998b9b22df4fd75d843d2eec6e6cfa3106b7b9ede5ffca` |
| `bunny-plugins.generated.mjs` | `5035b36f0a074fce933a0a2261607f596127ff0814d06df9875e5c7fc841a7ea` |
| `account-core.generated.mjs` | `06b89a5754f2e78a3e15b0675a0ab6b826d9ee8b832f811768d2844c04b8d5f4` |
| `bunny-account.generated.mjs` | `aa6c1245419aee21bffe13b2aed303fa98a1144ef9daf114eb33cd0e5694186c` |
| `official.generated.mjs` | `9d9e024bb2309c46032d10c34ab1f0b65559a8a10945a37ddb93cde77c9626fc` |
| `mobile-notices.generated.txt` | `2f95e04b8a78f071e9216c7290f3513622f4e0db8561fc6e1f57690d723a9873` |

插件生成物只用于 MCode 8 的 store 探针与本目录工具；不提交产品树。

## 6. 数据、时间尺度与清理

- 全部使用合成数据、离线模块、内存或临时 SQLite、本机 socketpair 与模拟服务；未接真实账号、手机、付费模型或外网服务；未读写任何密钥、凭据或用户数据。
- 主机墙钟时间与模拟时间分开记录：高刷/Phone/传输客户端模型为**虚拟时钟**（ms），不是 Flutter 运行或真机时间；宿主测试墙钟如 v13 host 21,588 ms、existing 4,020 ms、transport 12,423 ms；90+ 分钟长稳为**真实墙钟**（见 11）。
- 清理记录（已核对）：删除 `dsh-go/tooling/bunny-plugins/node_modules`、`dsh-go/tooling/mobile-runtime-bundle/node_modules`、`dsh-go/tooling/bunny-plugins/*.generated.mjs` 与 `mobile-notices.generated.txt` 临时符号链接，以及 `dsh-go/tooling/bunny-reliability/v12-combined-final/`、`v14-transport/` 临时副本。说明：长稳第 4 段启动曾因 QA 清理误删 `mobile-runtime-bundle/node_modules` 链接而失败 3 次（`ERR_MODULE_NOT_FOUND`，非产品错误）；为续跑临时恢复两个 `node_modules` 链接，长稳完成后已再次删除。提交前 `git status --short` 仅剩 `?? docs/research/v14-combined/` 与 `?? dsh-go/tooling/bunny-reliability/v14-combined/`，`git diff --cached --stat` 仅含两个允许目录（见 16/CHECKPOINT 的 delivery）。
