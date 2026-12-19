<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# 开发与复现入口

## Phone Use · Android Preview 内置可选插件

仅 Bunny Debug 的 Android 清单注册 BunnyPhoneService，初始禁用。普通 Bot 沿用原 Debug 清单。正式运行时不启用旧 DSH 手机控制桥、ADB、PRoot、Shizuku、粘贴板或任意手势。保留上游目录及许可。插件包描述位于 `src/bunny/assets/bunny-plugins/phone-use.json`，Android 和 JS 实现随 Preview 交付。应用内安装登记这一版本，卸载清除登记与所选目标，保留用户禁用列表。暂不从外部市场下载代码。

### 操作流程

- Android 14 起，任务模型支持图片输入且无障碍服务具备窗口截图能力时，phone_flow 自动使用目标窗口截图。审批卡标明接收模型，每个计划需确认一次，计划内观察免重复确认。截图在原生层按一次性引用注入请求，不写入 Bunny 聊天记录。模型服务会收到图片，仍有隐私风险。旧系统、纯文本模型或无法截图时使用控件树，不退回全屏截图。
- task 模式可根据图像选择已批准的点击目标。每帧首步允许使用窗口归一化坐标，原点在左上，向右、向下各为 0 至 999。原生层核对窗口、可见标签与布局，命中唯一同名可点击控件才执行 ACTION_CLICK，沿用控件中心动画。一个动作后需 LOOK 重新观察才能再次定位。无标签画布、任意坐标手势不支持。页面检查无法消除所有瞬间变化，已执行步骤无法回滚。
- 在设置的供应商配置中编辑任务模型，检查附件输入的「图片」选项，保存后重开确认。用测试应用的两个同名按钮验证目标选择、分屏偏移、旋转与滚动后过期位置拒绝。比较开关前后审批卡与实际模型输入。升级后若未获得截图能力，尝试重新启用无障碍服务。测试浮窗停止、禁用应用、登录页、输入框及无法截图窗口，确认未越权发送。只使用测试数据。

1. 在独立测试机使用测试数据，进入设置 → 插件市场 → Phone Use，点安装插件。安装后应保持停用。也可从设置首页的 Phone Use 开关确认安装并启用。选择普通应用，例如没有个人数据的系统计算器，核对包名。开启插件，再手动打开系统无障碍设置中的 Bunny · Phone Use。
2. 回到 Bunny，确认显示可在任务中使用。新建或继续任务会话。任务模型会在工具定义里看到所选包名。主聊可以派发任务和显示审批，主聊模型、子 Agent、脚本工具没有手机控制权。变更配置后从下次任务轮次重新发现能力，原生侧立即执行停用和撤权。
3. 先要求只读检查可见控件。核对审批卡中的包名、模式和所有步骤再允许。主聊和任务页会弹出审批卡。关闭弹窗只保留待处理卡，拒绝不进入原生授权。只读、完全访问和相同请求再次调用也要单独批准。卡片上的多个步骤只授权本批。先确认接管浮窗显示「Bunny 正在接管手机」，点「停止」立即撤销本次授权。屏幕标签会进入任务模型请求与历史，敏感词过滤有局限，禁止在真实支付、认证和隐私场景中验收。
4. 在测试机的计算器中检查只读结果，选一个已确认的数字按钮点击，用实际包名和无障碍标签替换示例。验证触点波纹落在控件中央。在只有一个可滚动区域的测试页验证向下浏览时轨迹向上，停止时轨迹清除。

```json
{
  "app": "com.google.android.calculator",
  "mode": "act",
  "steps": [{"op": "tap", "target": "7"}]
}
```

5. 同时从两条任务发起请求。先放行其中一条，确认另一条不能抢占，新的任务轮次不再获得手机工具。首条结束或停止后，需要手动重新批准另一条。停止仅打断手机操作，已交给系统的动作和已发出的模型请求无法撤回。
6. 主聊和任务会话在「＋ → 拍照」调用系统相机，和插件开关互相独立。取消应保留文字与原附件，拍摄确认后在输入框显示图片附件，需另行发送。验证移除、无相机、拒绝、10 MiB 上限、大图引用及任务排队。相机界面由设备提供，照片能否被理解取决于聊天模型的图片支持。

### 执行和限制

- 可调用工具的文本模型即可使用 Phone Use。文本路径只使用无障碍树。波纹和方向轨迹根据 Android 接受操作前记录的控件边界绘制，仅表示动作已被系统接受。滚动按语义方向示意，不能反映实际滑动距离。标记层透明且不截获触摸，停止条使用独立无障碍浮窗。需要稳定、可访问的控件树。
- 设置首页和插件市场共用一个开关。禁止使用的应用列表按手动禁止、系统保护和其他应用分组。开启列表内的开关表示禁止该应用。禁止当前目标时撤销授权并清空选择，解除后也需重新选择。用户禁用列表只保存在本机，普通应用仍需用户明确选定。只把选定包名提供给任务模型。应用级保护使用系统保护包、已知金融类包名、应用名称与启动入口检查。Android 没有覆盖所有金融应用的可靠类别标识，名单与匹配规则可能误判或遗漏。使用控件类型、密码标记、提示、标签、资源 ID、页面标题等拦截登录、账号、支付及金融操作。拒绝 WebView、不可读或不完整的界面。不可见的自绘内容、其他语言或伪装应用仍可能误判，包名未做签名认证。请仅使用可信安装来源的无敏感数据应用。

- `phone_flow` 每次最多 8 步，整张审批问题最多 490 个 UTF-16 单元。observe 使用空数组，watch 限等待和核对。act 和 apply 按顺序执行同一类确定性批次。每步通过本机受控通道交给 Android，正常批次不逐步请求模型。点击以可点击节点的准确标签定位，输入以提示文字定位，滚动只接受唯一可滚动区。建议用 expect 明确核对目标。界面变化本身不能证明业务成功。
- task 模式要求 goal，禁止输入。使用同一任务模型额外规划，按行输出已批准的候选步骤编号。每个完整编号都可立即排入串行执行。LOOK 触发重新读取当前页面，最多补读两次。DONE 停止选择。只允许递增子序列，未完成的指令、重复编号、新动作和越界索引无法执行。无可选项、未验证结果或异常中断时须重新检查，部分操作无法回滚，不自动重放。
- 一次只能存在一个待执行授权或运行会话。原生授权等待 30 秒，会话最多 60 秒。服务核对当前应用、窗口、节点和用户许可。插件停用、目标变更、服务断开和运行时关闭会撤销授权。开关关闭后重新启用时可能需要再次手工授权。
- 测试拒绝、超时、双击、重复编号、重名按钮、密码框、应用切换、浮动停止、执行中取消及多任务争用。检查切换后没有对其他窗口继续输入。验证停用和卸载后任务下一轮不再获得工具。记录 Android 版本、机型、测试场景、完成步数、模型请求数和用时。测试内容不要包含真实用户数据。

### 宿主回归

```bash
node --test dsh-go/tooling/android-node-probe/test-bunny-phone.mjs
(cd dsh-go/app && flutter test --no-pub test/bots/bunny_phone_test.dart)
```

在 Android 构建环境按现有 Preview 流程重新生成 JS 与对应 ABI 的运行时输入，核对合并清单和服务初始状态。JVM 重点测试为 PhoneFlowTest，覆盖授权绑定、索引、会话、取消和本地模型通道。Linux FD 与模拟模型回归不提供真实无障碍执行证据。

## Bunny Preview 在 ARM64 Android 手机上的 Debug 验证

从仓库根运行。使用完整 Git 历史及空的独立 LF 工作树。先合入源码，确认 [ARM64 来源与工具版本](ARM64-PLAN.md) 中的生产提交可追溯。需要 Python 3.11+、Node 24、Linux x64 或 Windows x64 构建机、Flutter、JDK 17、Android SDK、Build Tools 36.0.0、NDK 27.3.13750724 和 CMake 3.22.1。下例使用 Bash。

将 $ARM_NODE_ZIP 指向原生产者保存的 `node-full-icu-arm64.zip` 内层 ZIP，$SQLITE_TGZ 指向固定的 better-sqlite3 12.11.1 源包，$OFFICIAL_SOURCE 指向 LF 字节的官方 `787f87af8420e55fb7f3c51e254db696e6eb3ab2` 工作树。省略 `--source` 及其值将按摘要拉取官方输入。缺 Node 归档时应找回原件，或重新生产并独立评审，勿替换 pin 或用模拟器库。

```bash
set -eu
P=dsh-go/tooling/android-node-probe
M=dsh-go/tooling/mobile-runtime-bundle
SDK="$ANDROID_HOME"
(cd dsh-go/tooling/model-sdk-probe && npm ci --ignore-scripts)
(cd "$M" && npm ci --ignore-scripts)
python3 "$P/run-bunny-arm64-device.py" --sdk "$SDK" --prepare \
  --node "$ARM_NODE_ZIP" --sqlite "$SQLITE_TGZ" --source "$OFFICIAL_SOURCE"
python3 "$M/prepare-product.py" --verify-only --abi arm64-v8a --bunny-preview \
  --output "$M/build/bunny-preview/arm64-v8a"
```

准备只生成运行时输入。遇到已有 ABI、备份或 Preview 暂存目录时停止，保留旧目录。以下步骤供构建端执行。Gradle 会再次核对源摘要。静态验包使用同一工作树，逐项核对 ARM64 库、依赖、资源、服务隔离、签名及 16 KiB 对齐。默认不接触设备。

```bash
export ORG_GRADLE_PROJECT_mbotPython="$(command -v python3)"
(cd dsh-go/app && flutter pub get && flutter build apk --debug \
  --target-platform android-arm64 --flavor arm64 --dart-define=BUNNY_PREVIEW=true)
APK=dsh-go/app/build/app/outputs/flutter-apk/app-arm64-debug.apk
python3 "$P/run-bunny-arm64-device.py" --sdk "$SDK" --apk "$APK"
```

只在获准的测试机上执行下一步。$SERIAL 是指定真机的 adb 序列号。$TRUSTED_DEBUG_CERT_SHA256 从可信构建密钥记录独立取得，填入去除冒号的 64 位十六进制证书摘要。脚本使用 `adb -s` 与 `install -r`，不卸载、不清数据。它检查本次启动的资产、隔离进程、授权和就绪事件。随后按[真机清单](ARM64-PLAN.md)测试双库、聊天、任务、取消、重启及前后台切换。

```bash
python3 "$P/run-bunny-arm64-device.py" --sdk "$SDK" --apk "$APK" \
  --install --serial "$SERIAL" --certificate-sha256 "$TRUSTED_DEBUG_CERT_SHA256"
```

## 2026-12-14 在 Windows 模拟器使用 Bunny Preview

这条路线启动独立调试 App，包名为 `io.github.ccch1mneyyy.dsh_app.bunny.preview`。已有 mbot 不必卸载或清数据。使用本地开发身份和精简测试主库，只用于本人验收。不要发布或导入生产账号数据。

1. 启动已有 mbot-api35，确认 emulator-5554 是已开机的 API 35 x86_64 模拟器。保持解锁，避免锁屏或 0×0 窗口。工具沿用已有 Windows 环境，Python 3.11+、Node 24、npm、已登录私有仓的 gh、Flutter、JDK 17、D:/android-sdk、build-tools 36.0.0、NDK 27.3.13750724 和 CMake 3.22.1。SDK 与两份已校验归档路径可用 --sdk、--node、--sqlite 覆盖。默认使用 D:/android-setup/tmp/probe-icu/node-full-icu.zip 与 D:/android-setup/tmp/probe-dl/better-sqlite3.tgz。
2. 在仓库根执行下列命令。先确保当前分支确为 feat/t-plugins 且已跟踪文件干净，未跟踪的本机报告可以保留。

```powershell
git branch --show-current
git pull --ff-only origin feat/t-plugins
python dsh-go/tooling/android-node-probe/run-bunny-device.py --preview
```

3. 脚本自动补装缺失的两组 npm 工具，校验 104 个上游文件和 full-ICU producer 41826964330，重建 Node JNI、SQLite、backup、Bunny JS 和产品 JNI。预览资源在 mobile-runtime-bundle/build/bunny-preview 下，旧预览移至 previous-*。Flutter 仅在 --dart-define=BUNNY_PREVIEW=true 时切换。APK 仍写入 dsh-go/app/build/app/outputs/flutter-apk/app-x64-debug.apk，会替换该路径的上次构建输出。安装前检查 applicationId、脚本与原生库字节及未压缩状态。脚本只对 emulator-5554 执行 install -r 和启动，等待本次进程的 bot_ready，不能据此断言模型已经回复。
4. 首次进入只有一个 Bunny。点右上角模型设置 → 管理供应商，添加 anthropic-messages，Base URL 填 `https://api.minimax.cn/anthropic/v1`，模型填 `MiniMax-M3.1-Flash`。新包需要在界面单独录入有效 Key。不要传给脚本或写在报告里。保存后运行时重启，模型菜单可点一次测试连接，会产生真实请求。回首页分别选助手模型、工作模型，可以同选一个。没有全局默认选择器。
5. 发短句确认真实回复。再要长文，等待期点停止，续聊并重开核对历史与两项选择。主聊保持全局，工作模型由助手调用。左上双横线当前打开交付物页。独立后台任务、侧栏与代码执行的验收顺序见[开发计划书](BUNNY-ROADMAP.md)。

排障时只回报 HEAD、失败阶段、有限错误码和测试结果。下载失败可以用 --source 指向官方 787f87af8420e55fb7f3c51e254db696e6eb3ab2 的 LF 原始文件树，勿用旧 97818b2，勿关闭 TLS 或改摘要。可先用 --preview --bundle-only 单测 JS 打包。不带 --preview 会走旧 instrumentation 工程。若脚本停在 bunny_ready_not_observed，核对实际 Activity 与启动阶段，勿清库。若已发送但连接中断，先重连核对历史，避免重复扣费。


更新：2026-11-10。现状与证据以 [HANDOFF](HANDOFF.md) 为准，后续工作以 [NEXT-AGENT](handoff/NEXT-AGENT.md) 为准。**正式入口已是官方Bot，API35/x86_64已有真实MiniMax文本产品验收**；R2 已移除根目录的 Java 原型，开发入口在 `dsh-go/app/`，旧DSH rootfs不是本产品构建前提。[整理前的开发记录](https://github.com/Wzdhehe/minimax-bot-android/blob/e9d0bebd5fc2487b87d3b5a77b32c2107a0fe54e/docs/DEVELOPMENT.md)保留在Git历史。

## Bunny 在 Windows 模拟器上的整链验收

只操作 API 35、x86_64、已启动的 emulator-5554。安装独立 nodeprobe 和 androidTest，保留现有 App 与数据。不要输入 Key。要求 Node 24、Python 3.11+、JDK 17、Gradle 9.3.1、gh 已登录私仓、ANDROID_HOME 指向本机 SDK、NDK 27.3.13750724、CMake 3.22.1。SDK、两个归档沿用上次本机路径，可传 --sdk、--node、--sqlite 覆盖。默认路径分别是 D:/android-sdk、D:/android-setup/tmp/probe-icu/node-full-icu.zip、D:/android-setup/tmp/probe-dl/better-sqlite3.tgz。

在仓库根目录的 PowerShell 执行。当前分支须为 feat/t-plugins，已跟踪文件须干净。已有两套锁定依赖可跳过 npm ci。若 git 不能快进先停下查明原因。

```powershell
git fetch origin feat/t-plugins
if ($LASTEXITCODE) { throw "fetch" }
git merge --ff-only origin/feat/t-plugins
if ($LASTEXITCODE) { throw "sync" }
npm ci --ignore-scripts --prefix dsh-go/tooling/model-sdk-probe
if ($LASTEXITCODE) { throw "esbuild" }
npm ci --ignore-scripts --prefix dsh-go/tooling/mobile-runtime-bundle
if ($LASTEXITCODE) { throw "drizzle" }
python dsh-go/tooling/android-node-probe/run-bunny-device.py
```

脚本从官方固定提交下载 104 份文件并逐个验 SHA256，缓存到 build。也可传 --source 指向已有 LF 源树。--bundle-only 只做上述校验和 JS 编译。完整模式验证旧 producer 41826964330、Git 原始字节和本地 full-ICU 摘要，重编 JNI、SQLite 和备份库，带 -PbunnySource 构建。普通验收包不包含此资产。若授权失败，检查 gh 和归档来源，不能跳过。脚本只接受指定方法运行一次且成功，不能仅看 INSTRUMENTATION_CODE。失败请回报 HEAD、失败步骤、有限错误码，不要发日志全文、凭据或完整报告。

预期末行以 OK (1 test) 开头。一个用例内启动两个隔离进程，从 native descriptor 读取选中的默认模型，首次受理三次模型调用，经真实 native broker 注入随机测试凭据，模拟 SSE 输出、停止和续发，第二次重开检查相同主会话与五条消息。主库建表、Agent 指针、策略、审核和供应商仍为测试夹具，对小型 Space 通过 Main 文件能力提交单一清单并在重开后检查 meta.json 和 context.md，未覆盖多分块镜像或崩溃一致性。无 Flutter 入口。不能将这项结果记为真实模型或产品 UI 通过。

## Bunny 独立库的 Linux 宿主验证

在仓库根目录运行。使用 Node 24、g++、Python 3。沿用 test-fd-vfs.py 的 host addon 前置条件，准备匹配的 build/node-headers、build/sqlite-probe/wrapper.cjs 和 SQLite pin 对应归档。先给 model-sdk-probe 安装锁定的 esbuild。下列命令不会更改产品上游钉点。

```bash
probe=dsh-go/tooling/android-node-probe
python3 "$probe/prepare-probe.py" --bundle-only
npm ci --ignore-scripts --prefix dsh-go/tooling/mobile-runtime-bundle
source_dir=$(mktemp -d)
ref=787f87af8420e55fb7f3c51e254db696e6eb3ab2
src=packages/local-runtime-v2/src
db=$src/infra/db
node "$probe/test-bunny-store.mjs" --list-inputs > "$source_dir/inputs.txt" || exit 1
while IFS= read -r file; do
  mkdir -p "$source_dir/$(dirname "$file")"
  curl -fsSL "https://raw.githubusercontent.com/MiniMax-AI/minimax-code/$ref/$file" -o "$source_dir/$file" || exit 1
done < "$source_dir/inputs.txt"
python3 "$probe/test-fd-vfs.py" --node-probe --bunny-source "$source_dir"
```

可加 `--archive /path/to/better-sqlite3.tgz` 复用已有归档。也可直接指向上述官方提交的 LF checkout。完整验证核对 104 份输入的 SHA256，再在临时目录编译。只跑迁移时用 `--bunny-db "$source_dir/$db"` 替代 `--bunny-source`。两者都省略时仅跑原双库与快照测试。
上述命令同时运行 test-bunny-chat.mjs，两次启动独立进程并复用八个数据库 FD。第一轮使用模拟 OpenAI 格式，第二轮只发送一个分片并保持连接直到取消，第三轮在第二轮未结束时入队，切换视图再停止第二轮，核对 Space 和完成的首轮上下文。第二个进程不得请求模型。脚本使用测试策略、主库建表夹具与临时镜像，不可用作产品入口。


`test-bunny-store.mjs` 使用官方 lazy store、DatabaseClient、迁移、schema、设置、策略解析与 readBunnyWorklines，配合锁定的 Drizzle、实际 SQLite FD addon 和移动文件系统。在独立子进程依次验证新建、重开、损坏拒绝。Space 经官方 BunnyWorklineService 和 ArtifactLibraryService 创建、改名和更新目标。核对同名冲突、审核拒绝后原名不变、目录稳定、重开后 meta.json 与 context.md 内容、可见会话归属和隐藏会话拒绝。BunnyService 使用官方初始化和视图状态，验证切换与清空 Space 不会永久绑定主会话。

主会话经 SessionRootApplication、RootSessionInvariantService、SessionRecordService 和官方 Drizzle 仓库创建，实际写入主库及 FTS5。首开提供另一 Agent 的错误指针，四次并发进入只产生一次创建事件。重开进程丢弃指针，再次查库，父进程逐字比较两次的主会话 ID。另检查错误指针修复、隐藏主会话可见性和原 Agent 归属。

文本请求经官方 V1ConversationCompatibilityService.ingress、createV1CompatibleTurnSubmission、createTurnSubmissionService、CommittedQueueService 和 Drizzle 队列写入主库。核对同一请求在排队期间去重、取消后两个等待者都收到 aborted、下一条中文消息重开后可查可取消。queuedStatus 和 cancelQueued 只按当前 Bunny 主会话和 clientRequestId 查找 API 项，不返回队列正文。absent 仅说明队列中未找到，不能据此重发或标记成功。claimed 或 not_editable 时不能声称取消成功。

bunny-dispatch-fixture.mjs 在 Linux 组装官方 QueueDispatcher、队列派发能力、优先级检查与 Turn 仓库。检查无受理回执时拒绝确认、提交前抛错释放认领、重新唤醒时复用用户消息 ID、并发唤醒只执行一次。首个进程留下一个已确认但未结算的回合和一个未受理的认领。子进程重开后先 recoverPending，再显式 dispatch。前者标记失败，后者重新派发，重复恢复不会重复提交。仅模拟存储中断状态，未直接杀进程，未覆盖受理与队列确认之间的所有中断点。

submitText 的回执提供 stop()。官方 787f87af 兼容层 interruptTurn 固定返回 not-running，使用 ingress.abort(sessionId, 'user_stop', turnId) 精确停止。收到 accepted 仍应等 completion，unconfirmed 可能是超时，不得推断中止或自动重发。排队项继续使用 cancelQueued。

主库用最小表结构，未跑完整主库迁移和项目触发器。Agent 注册和指针、工作目录、metadata.create 到仓库的转接、策略输入、审核、日志与指标使用夹具。未接模型预设参与者。附件处理只允许纯文本，官方消息仓库 commitUserMessage、upsert、listTurn、list 与兼容层投影可实测文本读写，未启用资源和来源索引。执行端、停止响应和会话准入为夹具。未验证模型实际使用的 Space 上下文、真实流中断或模型输出。未连真实账号、模型或 Android 服务。禁用或缺失策略不准开启数据库。现有文件系统拒绝直接改名，SQLite 禁止内存路径。损坏测试只覆盖非空坏字节，不代表已能恢复数据。

## 环境与版本

| 项 | 当前已用/要求 |
|---|---|
| 上游checkout | 干净的mcode-webui/minimax-code@97818b2890b4acae1c6bd1200a226ff506680628；[权威pin](UPSTREAM-RUNTIME.md) |
| Android Node | 24.22.2，必须已授权full-ICU源码产物；无Intl的发行候选不能代替 |
| JS构建工具 | esbuild0.28.2；model-sdk-probe与mobile-runtime-bundle各自锁文件，不随意npm update |
| SQLite | better-sqlite3 12.11.1 / SQLite3.53.2；源码pin、完整defines、目标ABI和头清单核验 |
| Android | minSdk26 / targetSdk36；NDK27.3.13750724；CMake3.22.1 |
| Java/Gradle | 源码目标Java17；Windows JDK17.0.10 + Gradle9.3.1实际构建通过；CI具体JDK按workflow，不要求为过构建降target或依赖 |
| Flutter | Windows已用3.47.9；先查本机flutter --version，与项目SDK/锁文件一致，不盲升依赖 |
| Widget字体 | Linux示例DSH_TEST_FONT_DIR=/workspace/toolchains/test-fonts；Windows D:/toolchains/test-fonts；须实际存在对应Noto CJK字体 |

已用位置只是线索：云端repo=/workspace/minimax-bot-android、上游=/workspace/scratch/mbot-mcode-reference、工具曾在/workspace/toolchains；Windows repo=D:/mbotapp、上游=D:/scratch/minimax-code、SDK=D:/android-sdk、NDK位于其ndk/27.3.13750724、Flutter=D:/toolchains/flutter。/tmp及云机可重置，D盘不属于云端，**先探测再用**。不打印完整env或凭据。

## 获取源码与依赖

在repo根检查git status/branch，fetch并merge --ff-only origin/feat/t-plugins。保护main/dev/integration，不reset/stash覆盖他人，不另起分支、不PR/force。修改dsh-go前读其AGENTS/CONTRIBUTING。

需要JS构建或SDK测试时：

```bash
npm ci --ignore-scripts --no-audit --no-fund --prefix dsh-go/tooling/model-sdk-probe
npm ci --ignore-scripts --no-audit --no-fund --prefix dsh-go/tooling/mobile-runtime-bundle
```

可复用已有正确node_modules，不为每次UI打包重装。依赖目录不入库；若云端临时用symlink指向/tmp依赖，结束前unlink该symlink，不能把它提交。新机器的Flutter依赖先按项目锁文件恢复；已有.dart_tool时定向测试用--no-pub，避免无关lockfile变化。

## 首次准备x64 Android原生输入

1. 先读 [Node专题](handoff/T-AndroidNode.md)及 `verify-source-run.py`。此前成功x64 producer为同仓同分支run **41826964330**；内层node-full-icu.zip为45,047,224字节，SHA256 `cd8823cf323e0c7216902a9a2dfb4a50542a99f85ffe21e4a2fa99e3436e9747`。这不是无Intl发行归档的SHA，也不是API Key。
2. 下载/使用前以当前权威输入实查授权，不只信这串摘要：

```bash
GITHUB_REPOSITORY="$(gh api repositories/1442982636 --jq .full_name)" GITHUB_REF_NAME=feat/t-plugins \
  python3 dsh-go/tooling/android-node-probe/verify-source-run.py 41826964330
```

验证器核对同仓/同分支/原工作流/build成功以及五个输入的精确字节：android-node-source.yml、node-source-build.json、build-source.py、smoke-compiler-cache.py、test_source_recipe.py（完整路径读脚本INPUTS）。若artifact过期、网络/授权失败或源码真变了，报告原因，重新生产并授权，不能跳检查或传任意--source-build-sha。

Windows core.autocrlf=true可能令这五个工作树文件成为CRLF而原producer blob为LF。本机已用**git cat-file blob导出当前HEAD原始字节到独立临时树，在该树运行同一个未改验证器**通过；不得改验证器、SHA或用字符串替换伪造输入。先确认五个Git blob自producer以来确实未变。

3. 使用已授权的本地归档，依次准备（变量均须指向实际路径）：

```bash
python3 dsh-go/tooling/android-node-probe/prepare-probe.py \
  --ndk "$MBOT_NDK" --archive "$MBOT_NODE_ARCHIVE" --source-build-sha "$MBOT_NODE_SHA"
python3 dsh-go/tooling/android-node-probe/prepare-sqlite.py \
  --ndk "$MBOT_NDK" --esbuild "$MBOT_ESBUILD_EXECUTABLE" --archive "$MBOT_SQLITE_ARCHIVE"
python3 dsh-go/tooling/android-node-probe/prepare-backup.py \
  --ndk "$MBOT_NDK" --archive "$MBOT_SQLITE_ARCHIVE"
```

注意：prepare-sqlite的--esbuild是目标宿主的**可执行文件**，Windows例为model-sdk-probe/node_modules/@esbuild/win32-x64/esbuild.exe，不能传.cmd。下面bundle构建的--esbuild-module才是esbuild/lib/main.js。

SQLite归档是钉住的12.11.1 better-sqlite3.tgz，SHA256 `ebf0ed75a7a59dbcb3b24bbd014ef49d9f15bc328e4adcbf516f2a8fadfa2835`。下载截断应更换新本地归档并核SHA，不能因“文件已存在”忽略损坏。要求生成requiresIntl/requiresSqlite/requiresFdVfs三项为true，**只能由准备脚本得出，不手改**。

## 日常产品构建：只重建变化层

只有Flutter/UI变化且所有原生/JS输入闸门通过时可直接flutter build。改了host JS、SDK适配、构建接缝/资源时，必须重建partial/mobile并prepare-product；改了VFS/backup/JNI等准备输入时还要先重跑对应native准备，不能复用陈旧库。通常不必重编Node本体。

repo根、干净钉点checkout、全新输出子目录：

```bash
mkdir -p "$MBOT_STAGE"
node dsh-go/runtime/minimax-bot-host/build-runtime-bundle.mjs \
  --source "$MBOT_WEBUI_SOURCE" \
  --esbuild-module dsh-go/tooling/model-sdk-probe/node_modules/esbuild/lib/main.js \
  --out-dir "$MBOT_STAGE/partial"
node dsh-go/tooling/mobile-runtime-bundle/build.mjs "$MBOT_WEBUI_SOURCE" \
  "$MBOT_STAGE/partial" dsh-go/tooling/model-sdk-probe/node_modules/esbuild/lib/main.js "$MBOT_STAGE/mobile"
python3 dsh-go/tooling/mobile-runtime-bundle/prepare-product.py --abi x86_64 \
  --ndk "$MBOT_NDK" --mobile-bundle "$MBOT_STAGE/mobile" --source-build-sha "$MBOT_NODE_SHA"
(cd dsh-go/app && flutter build apk --debug --target-platform android-x64 --flavor x64)
```

- partial/mobile须不存在；MBOT_STAGE选repo外、独有的新后缀。prepare-product默认输出dsh-go/tooling/mobile-runtime-bundle/build/product/x86_64；已有目录按本机已用流程改名为独有stale目录，再准备新产物，不覆盖/改manifest。输出过多后只清自己确认不用的临时目录，不删用户数据、工具链、golden或别人工作。
- prepare-product检查来源/ABI/Node头、full-ICU、SQLite/backup输入、bundle/资源/锁摘要；Gradle再次verify exact inputs。任何拒绝都需处理真实原因，不注释闸门。
- APK：dsh-go/app/build/app/outputs/flutter-apk/app-x64-debug.apk。原生库未压缩留APK中；无assets/runtime/* PRoot rootfs。不改useLegacyPackaging为true。
- Windows已成功的PowerShell示例见 [原构建小卡](handoff/T-Flash-ProviderStartupRecovery.md)，用全新stage后缀；语法按本机shell改，不把POSIX变量写成PowerShell变量。
- 产品Gradle实际Kotlin增量缓存出错时可按本机已用方式禁用kotlin.incremental，记录精确错误；不是降低源码target、删缓存遍历整盘的理由。

ARM64独立编译、来源收据和给Ubuntu agent的零源码改动任务见[ARM64执行手册](handoff/ARM64-RUNBOOK.md)。新增verify-arm64-source-run.py仅授权同仓同分支的ARM64候选，outerArtifactSha256是GitHub外层ZIP摘要，不能当内层Node归档SHA。

**ARM64产品准备（2026-11-10 B2已接通，仍非设备验收）**：prepare-probe.py仍固定x64。先用prepare-arm64-node.py从已提交审阅记录的候选写入`android-node-probe/build/abi/arm64-v8a/`，再`prepare-sqlite.py --abi arm64-v8a`（只读该ABI目录，缺输入就拒绝，不回退x64），并跑已支持双ABI的prepare-backup.py。然后：

```bash
python3 dsh-go/tooling/mobile-runtime-bundle/prepare-product.py --abi arm64-v8a \
  --ndk "$MBOT_NDK" --mobile-bundle "$MBOT_STAGE/mobile" \
  --source-build-sha "$MBOT_ARM64_ARCHIVE_SHA"
(cd dsh-go/app && flutter build apk --debug --target-platform android-arm64 --flavor arm64)
```

`--source-build-sha`必须是已提交审阅记录中的内层候选归档SHA，不能传x64 SHA或任意摘要。闸门失败要查真实输入，不注释或手改标志。APK在`dsh-go/app/build/app/outputs/flutter-apk/app-arm64-debug.apk`，不入库。编出ARM64 APK不等于设备通过；无用户指定的ARM64真机就写未验证，不能拿x64模拟器补勾。Linux/ARM64的npm预编译addon不是Android/Bionic库。命令与实测摘要见[ARM64手册](handoff/ARM64-RUNBOOK.md)。


## 按修改面验证，不重复全仓

虚拟文件系统/附件改动先真实构建mobile bundle，再跑其产物，不用未编译源码替代打包验证：

```bash
MBOT_MOBILE_FS_BUNDLE="$MBOT_STAGE/mobile/filesystem.mjs" \
ESBUILD_MODULE="$PWD/dsh-go/tooling/model-sdk-probe/node_modules/esbuild/lib/main.js" \
node --test dsh-go/tooling/mobile-runtime-bundle/test-filesystem.mjs \
  dsh-go/tooling/mobile-runtime-bundle/test-uploads.mjs
```

11-11此组合6项全过；`bot-host.yml`现有上游构建job已加实际mobile构建与此检查。这里只是宿主JS/文件/真实官方HTTP服务；未编Android JNI、未跑设备。修改mobile-filesystem必须重建mobile与prepare-product才能进入APK，Node本体和未变的SQLite/backup无需因此重编。

常见Node/model改动，从repo根：

```bash
node --test dsh-go/runtime/minimax-bot-host/product-bootstrap.test.mjs \
  dsh-go/runtime/minimax-bot-host/runtime-startup-progress.test.mjs \
  dsh-go/runtime/minimax-bot-host/bot-runtime-start.test.mjs
WEBUI_SOURCE="$MBOT_WEBUI_SOURCE" \
ESBUILD_MODULE="$PWD/dsh-go/tooling/model-sdk-probe/node_modules/esbuild/lib/main.js" \
node --test dsh-go/runtime/minimax-bot-host/runtime-host-session.test.mjs \
  dsh-go/runtime/minimax-bot-host/runtime-native-review.test.mjs \
  dsh-go/runtime/minimax-bot-host/native-probe-client.test.mjs \
  dsh-go/runtime/minimax-bot-host/agent-port.test.mjs \
  dsh-go/runtime/minimax-bot-host/model-sdk-fetch.test.mjs \
  dsh-go/runtime/minimax-bot-host/native-model-binding.test.mjs \
  dsh-go/runtime/minimax-bot-host/runtime-descriptor.test.mjs \
  dsh-go/runtime/minimax-bot-host/bot-runtime-start.test.mjs
```

必须看skip数。未设置上游/esbuild会跳过真实gateway包装，不能写“原runtime通过”。涉及目录/FD/服务再加对应model-catalog-projection、native-model-route、model-fd-client、service、restricted-service-bundle等文件，不必每次跑全部组件。

Kotlin/native修改用：

```bash
MBOT_NATIVE_DEPS=/path/to/pinned-jars KOTLINC=/path/to/kotlinc \
  bash dsh-go/tooling/test-native-model-broker.sh
python3 -m unittest discover -s dsh-go/tooling/android-node-probe -p 'test_*hosts.py'
python3 dsh-go/tooling/android-node-probe/test-sqlite-backup.py --java-home /path/to/complete-jdk
```

先按脚本/对应workflow准备真实依赖；最后一条是Linux JDK+JNI宿主SQLite/worker测试，不是Android执行。android-broker-probe/node-probe可做组件编译/仪器测试；已通过的23/58套件不需要为纯UI/文档变化重跑，不能代替产品端到端。

11-11的BotRuntimeStartupProgressTest已加入test-native-model-broker.sh。单独用kotlinc+JUnit跑该纯Kotlin门是5项；不等于EmbeddedBotNode/JNI已编译。product-bootstrap.test执行真实bootstrap脚本文本，但明确替换两处import和native bindings为夹具，19项启动组合不证明Android VM/实际STOP已跑。新JNI签名reportStartupPhase(String):boolean及产品progress导出须由NDK重编并随新Kotlin进APK；现有EmbeddedBotNode整类R8 keep规则已覆盖该方法。设备定位只按[小卡](handoff/T-Flash-StartupTrace.md)跑一次，guest的bot_start_ingress_started不等于Main的bot_ready。

App从dsh-go/app运行（字体变量用实际存在路径）：

```bash
DSH_TEST_FONT_DIR=/path/to/test-fonts flutter test --no-pub \
  test/bots/bot_app_test.dart test/bots/bot_creation_attachments_test.dart \
  test/bots/bot_settings_hub_test.dart
flutter analyze --no-pub lib/bot/bot_app.dart lib/bot/bot_home.dart lib/bot/bot_settings_hub.dart
python3 tool/l10n_merge.py --check
```

改文案须改lib/l10n/parts中英ARB，再运行python3 tool/l10n_merge.py（需要Flutter在PATH）；也可--no-gen后flutter gen-l10n。不手改合并ARB或gen目录。golden有Windows/Linux光栅化历史差异，发生失败须与准确基线对照，不能删golden、跳过新增失败或把所有失败都归因字体。

## 完整host产品模型回合夹具

`dsh-go/tooling/mobile-runtime-bundle/check-model-catalog.py`直接使用完整mobile bundle、原factory/Bot/SDK、真实host FD SQLite及socketpair模拟native：

```bash
python3 dsh-go/tooling/mobile-runtime-bundle/check-model-catalog.py \
  --node /path/to/POSIX-node24.22.2/bin/node --bundle /path/to/mobile \
  --addon /path/to/host-fd-sqlite.node \
  --wrapper dsh-go/tooling/android-node-probe/build/sqlite-probe/wrapper.cjs \
  --directory /path/to/private-fixture --scenarios anthropic anthropic-fail
```

默认scenarios验目录空/默认/停用/无默认/加强参数；上述两个另验真正模型通路成功及native拒绝不重提。使用Node24.22.2对应headers现编**host** FD addon，不能拿Android .so给宿主加载、也不能把host addon进APK。相关构建线索在test-fd-vfs.py及prepare-sqlite.py；test-fd-vfs.py --node-probe要求先准备匹配headers/wrapper。之前云端/tmp中的临时compile.py不是持久构建入口，文件丢失就从仓库源码重建，不假称有产物。这个夹具不需真实Key，也不证明Android/Binder/真实MiniMax。诊断只输出固定PASS/稳定码，不外发fixture全部JSON。

## 指定设备操作与交付

只用用户指定的序列号，先只读确认API/ABI/boot；install -r同应用ID，不wipe/清数据/降级卸载、不触碰其它设备。记录构建HEAD和tracked状态、APK大小/SHA、ready和真实Main/guest UID；peer或grants_sent不当作ready。真实Key只能由用户在App里配，不能进adb input、脚本/env/日志。旧版本无关失败不代表新包失败，反之也不能复用旧绿灯。

已结项 [真实provider卡](handoff/T-Flash-RealProviderTurn.md) 和旧58/23组件不用重派；下一项只按NEXT-AGENT拆卡。报告/APK留本机，不提交；共享进度写HANDOFF。CI此前曾因计费零步骤启动，当前状态须实查；push不等于CI成功。

文档改动只需：

```bash
python3 tooling/docs-links/check_links.py --root . README.md docs
```

检查器只覆盖支持的相对文件链接，不检查锚点或远程可达性，详见[说明](../tooling/docs-links/README.md)。最后明确暂存自己的路径、commit、正常push到feat/t-plugins并实查远端SHA/保护分支。不要git add . / -A，不提交二进制、node_modules、临时报告或任何密钥。
