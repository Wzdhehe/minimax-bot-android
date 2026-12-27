<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V5 A · 小米 14 存储核查

基线 ba558377e78967cdeadd91233ba9d0acaf4c3b1c。设备显示下载 478.4 MB，应用 478 MB，数据 352 MB，缓存 565 KB，总计 831 MB。下载与安装计量有重合，不能把 APK 再加一次。系统分类、四舍五入、计量单位和统计时刻会影响差额。没有设备目录实测，352 MB 各项贡献、真实节省和升级前后差值均 UNKNOWN。

## 按写入路径追踪

以下路径均相对 dsh-go/。各行实际设备占用均为 UNKNOWN。

| 对象 | 触发和证据 | 判断 |
|---|---|---|
| Node、Node modules、原生库 | runtime/IsolatedBotService.kt、BotCodeAssets.kt（Android Kotlin 包内），从已签名 APK 读取白名单资产，校验长度及 SHA，原生库走 APK 内 lib/ABI | 会有内存与读成本。此路径未发现将整个 node_modules 或 APK 再安装一遍。release.py 的首次提取上界不是实测 |
| 旧 DSH 环境 | RuntimeInstaller.kt 的 files/runtime/rootfs、staging、runtime.reset、runtime-keep | 与 Bunny 的隔离 Node 启动链分离。仅按目录统计，不清理回滚目录 |
| Ubuntu、QEMU | runtime/bunny-ubuntu/client/bunny/ubuntu/UbuntuHost.java、WorkerClient.java、TaskBroker.java | 678a2f6 查询可创建空目录，镜像安装在 begin。b5f72a6 已推迟到执行，状态查询只查包内条目，进程复用。QEMU 库属于 APK。访客内 Python、Node 在压缩 rootfs 内，不另加展开大小 |
| Guest 启动缓存 | no_backup/ubuntu-v2/cache 下按内容 SHA 命名的 Image、root.zst | build_image.py 生成清单，release.py 约 153 MiB 是构建估计，不能用作该手机证据。旧摘要可与新版本共存，非当前哈希归 ubuntuOtherCache，不能断定可删 |
| 临时磁盘和文件 | 同目录树的 jobs、transfer、unpack-*.part。JobDirectory 用 .lease 保活；Boot.compose 生成含授权输入的临时 initrd | 统计在途和中断残留。任务内存、输入上限、剩余空间检查和镜像实际落盘分别计算 |
| Flutter | lib/main.dart、lib/bunny/bunny_files.dart | Dart 资产位于 APK，未找到整包主动复制路径。app_flutter 可能是应用文档。BunnyDeliverables 优先在应用专属外部目录，失败时回退内部文档。镜像可能与数据库内容重叠 |
| WebView | bot/BunnyBrowser.kt attach 恢复已有页面，执行浏览操作时才新建 BrowserPage；WebView 由该页面创建 | 释放视图不等于清空站点数据。app_webview 可能有数据库、站点存储和缓存。第三方插件是否提前初始化内核需设备验证 |
| SQLite | isolation/RuntimeDatabaseFiles.kt 的 no_backup/v2/sqlite/runtime-state.sqlite 和 no_backup/bunny/data/bunny.sqlite，也有 WAL、SHM、journal、backups | 文件描述符入口，数据库文件不等于聊天字节。不能单独删除日志或快照。WebView 内数据库归 WebView |
| 用户文件和插件 | isolation/RuntimeFileCommitHost.kt、bot/BunnyMmx.kt、tooling/android-node-probe/bunny-preview.mjs 的 mobilePlugins(main.rawDb,...) | no_backup/files、bot-state、mmx 分列。插件内置代码与 SQLite 插件状态分开，未读数据库内容。插件、消息等库内分摊 UNKNOWN |
| 日志与诊断 | runtime/logs、cache、code_cache、bunny_diagnostics.dart | 诊断缓冲在内存，用户选择保存导出文件。没有新增定时采样、启动扫描、目录清理或权限 |

## 如何复核

在包含本分支的版本中，主动点设置里的导出诊断，在预览中查 storage。首次启动后、普通聊天后、首次浏览后、首次授权 Ubuntu 后及结束空闲后分别对照。无需清数据、调试权限或脚本。仅比对分类数字即可。

- baseApkBytes 单列基础 APK 的逻辑长度，不并入 total。范围为内部 applicationInfo.dataDir，含缓存，不遍历共享存储、外部文件、系统 ART、分包、已删除但仍打开的文件或其他 UID。与系统的用户数据口径不能直接相减。
- total 和 groups 的 logicalBytes 是常规文件长度之和，allocatedBytes 是文件及目录 st_blocks × 512 的文件系统分配量。预分配块可以高于逻辑长度，稀疏文件可低于逻辑长度。共享块、压缩和文件系统预留无法精确分摊。按设备和 inode 去重，硬链接按首次出现计。目录本身会有分配块。
- complete 仅表示扫描范围内是否完整。上限 12000 条、24 层、1200 ms 协作截止，单个系统调用可能跨过时限，Flutter 等待上限 2 秒。遇到读错、超时、并发导出等按不完整或不可用处理，不能把缺项当零。skipped 为目录链接等排除项，duplicates 为重复 inode。目录遍历用固定父 FD 和 O_NOFOLLOW，文件只做 lstat，不输出路径、文件名、摘要或内容。只额外读取 APK 内的限长 boot.json 区分当前镜像。
