<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# T-Ubuntu-Runtime 验证记录

基线 `49a52f665dbfd7bc3b733b0320e6d3c4b2ff6a2d`。在 Linux x86_64 上运行 ARM64 Linux Guest。没有使用 Android 模拟器、真实手机、付费模型或 APK。真机验收仍是发布前置条件。

## 实测范围

| 项目 | 结果和边界 |
|---|---|
| ARM64 输入 | Ubuntu 24.04.5、CPython 3.12.15、Alpine virt 内核、十个预装包、三个离线包、中文字体及许可通过校验。assemble.py 用实际缓存构建并复验 70 个 ELF 和三个资源，cmp 确认 root.dat 和运行过的 root.zst 相同。未从空目录跑完整 --fetch。 |
| Linux QEMU | 真实启动，uid=1000，只有 loopback，无宿主哨兵变量，输入不可写。Java 由空缓存准备启动资源，二次命中无需再读源。CacheTest 33 项检查通过。 |
| 脚本和文件 | Node → Java → Guest 中文读写、精确替换、Python 84、Bash aarch64 与非零退出。实际完整解压含 64 MiB 文件的 ZIP，另一轮只解出其中 5 字节的目标文件，拒绝目录越界、符号链接写入和别名导出，歧义替换、grep/glob、长输出截断均通过。 |
| 计算和办公 | CSV 7+35=42，除零错误回传后修复重跑，未安装先导入 xlrd、pypdf 和 xlsxwriter，再显式离线安装验证兼容。用预装库生成 Excel、PNG、PDF，宿主用 openpyxl、Pillow、PyMuPDF 独立检查单元格 42/83/100、图表像素、均值 75 和 PDF 嵌图。另验中文 PDF 分页、文本提取、XLSX 前导零和等号原文，GB18030、UTF-16 自动识别，DOCX、PPTX 客体回读及宿主独立检查 ZIP 和 XML 内容。 |
| 中止和回收 | 600 ms 超时终止 Python 死循环，另一实例由独立线程取消，新 Guest 看不到前一实例输入与文件，jobs 目录清空。Linux 强杀 QEMU 后下一调用失败，释放并创建新工作区成功。JVM 注入内存压力，检查拒绝新开与空闲阈值判定。未验证 Android 系统压力信号、真实回收和低内存强杀。 |
| JVM 联调 | Node 24.24.0 的真实 coordinate、权限卡校验、事件记录、SQLite、Kotlin NativeModelBroker 本地 HTTP 分流、Java TaskBroker 和真实 QEMU。脚本提供模型响应、确认点击和传输替身，绕开 Android FD/Binder。未授权、篡改正文、重放、跨任务读取、追加初始输入均拒绝。合并附件、手选文件和资料空间 CSV，在真实 Guest 读取并核对三份数据。前台许可由测试入口模拟，单独检查本任务续批、撤回、模式变化和手动限定操作。已启用测试插件的 .py 与 .sh 均实际执行，涵盖辅助模块、模板文件、requirements.txt、配套源码审批和模型输入检查。首次结果故意丢失末块响应，断言执行一次、读两次。Python 错误进入下一次请求，修复后读取 120011 字节 CSV 返回 42。不存在的交付文件报错后保留工作区。CSV、PNG、DOCX、PPTX 发布成功，验证产物事件、重名拒绝、PNG 分块、回收、恢复和彻底删除。 |
| 桥接与装配 | Linux cc 用 JNI 头编译 C 桥，拒绝可写启动输入，经测试加载器、memfd 和串口执行 aarch64 42。ARM64 70 个 ELF 做静态依赖闭合和 16 KiB 加载段检查。Python 10/10，含合成 ELF 的错误 ABI、入口及资产检查。另测受控目录错误和失败暂存不发布。没有 Android 链接或 APK 检查结果。 |
| Node 单测 | Ubuntu 20/20，覆盖结果伪造、异常取消、输入版本变化、384 KiB 与 48 KiB 边界、跨任务拒绝、FIFO 中途撤销及超时。移动插件 9/9，包含禁用技能及排除未支持和超限脚本。现有工具、审批、附件、浏览器、Phone Use 和任务事件回归 50/50。 |
| Preview | 重新打包 JS 后 Linux test-bunny-preview.py 通过，覆盖无 Ubuntu 资源时的任务中断续跑、交付、审批、搜索、重启及回收。未构建 x64 APK。 |
| Flutter | test/bots/bunny_*_test.dart 共 219/219，含八项 Ubuntu 组件测试。UI 通过测试频道模拟平台返回。国际化合并检查通过，58 个片段、5859 个键。定向 analyze 无 error/warning，4 个 Material 弃用 info。使用缓存 SDK 和临时 test_api 0.7.14，仓库锁文件 0.7.12 未改动。 |
| Android 源码 | ECJ、JDK 21、Android API 35 公共类编译 Java 和服务。Kotlin 2.2.21 JVM 17 定向编译模型包、隔离依赖、UbuntuChannel 与测试入口。没有完整 Android SDK/NDK、Gradle 工具链，未编译整个 MainActivity 和 BotRuntimeExecution，未检验打包、R8、NDK 交叉编译、设备 UID、TCG 或 SELinux。 |

## 冷启动测量

在 Linux 宿主交替运行二期和三期的真实 ARM64 根镜像，各三次，每次重新启动 QEMU。使用同一内核、单 vCPU、1024 MiB 内存及 32 MiB TCG 翻译缓存。计时从创建进程至串口发出 BUNNY1，记录此时 Linux 进程 VmHWM。文件系统缓存未清空。此测量不包含手机端解包、Binder、附件暂存、模型响应或首条 Python 命令耗时。

| 根镜像 | 三次就绪耗时（秒） | 时间中位数（秒） | 就绪时峰值中位数（KiB） |
|---|---|---:|---:|
| 二期 gzip | 10.262、9.619、10.296 | 10.262 | 665076 |
| 三期 Zstandard | 8.713、8.754、9.599 | 8.754 | 673428 |

本组样本就绪中位数减少 1.508 秒，约 14.7%。新镜像同时增加了 Word 和 PowerPoint 依赖，进程峰值中位数增加约 8.2 MiB。压力下提前释放用于减少闲置占用，未测得单次启动峰值下降。样本小，不能推算 Android 时延与内存。

如需复测，在二期留存 OLD_ROOT 指向已审阅的 root.gz，并按下节生成三期的 boot。

```bash
python3 -B test/measure_boot.py "$QEMU" "$WORK/boot/Image" "$OLD_ROOT" "$WORK/boot/root.zst"
```

## 复跑

按 [BUILD.md](BUILD.md) 完成插件构建并准备输入缓存。测试 WORK 必须指向独立的输入缓存副本，不要指向装配输出目录，QEMU 指向宿主 qemu-system-aarch64，JDK_INCLUDE 指向 JDK 的 include 目录。需要 Node 24、Python 3.11+、openpyxl、Pillow、PyMuPDF、JDK 17+、C 编译器、org.json 的 JVM 实现 JAR。不要并发共享同一测试目录。host.sh 会重建 boot。

```bash
cd dsh-go/runtime/bunny-ubuntu
node --test test/tools.test.mjs test/broker/*.test.mjs
python3 -B -m unittest discover -s test
bash test/host.sh "$WORK" "$QEMU"
bash test/bridge.sh "$WORK" "$QEMU" "$JDK_INCLUDE"
TEST_SKILLS=1 bash test/broker/run.sh "$WORK" "$QEMU" "$JSON_JAR"
```

不设 KOTLIN_CP 时 broker/run.sh 直接走 Java 接口。要实测 Kotlin HTTP 路由，设置 ANDROID_JAR、FLUTTER_JAR 以及 KOTLIN_CP 后重跑最后一行。KOTLIN_CP 是冒号分隔的编译器和依赖类路径，包含 kotlin-compiler-embeddable、stdlib、script-runtime、reflect、daemon-embeddable、coroutines JVM、annotations、OkHttp、Okio。可将 ECJ 设为编译器 JAR，否则使用 javac。测试消息 testUi 和 testCrash 仅在 test/broker/Host.java 中解释，生产 sourceSet 不包含测试代码。

在仓库根目录执行定向回归。Flutter 按项目测试说明配置字体与依赖。

```bash
(cd dsh-go/tooling/bunny-plugins && node --test mobile.test.mjs)
(cd dsh-go/tooling/android-node-probe && node --test test-bunny-{browser,phone,attachments,authorized-files,local-files,overwrite,permission,permission-decisions,tools,run-code}.mjs ../../runtime/minimax-bot-host/bunny-task-events.test.mjs)
(cd dsh-go/app && python3 tool/l10n_merge.py --check && flutter test --no-pub --concurrency=2 test/bots/bunny_*_test.dart)
```
