# Bunny V5 ARM64 Preview 包体审计 · Codex B

开发基线为 feat/t-plugins 的 ba558377e78967cdeadd91233ba9d0acaf4c3b1c，分支 fix/v5-apk-size。保留单 APK、双环境、完整 ICU、离线首次运行和现有签名流程。唯一影响产品字节的修改在 dsh-go/runtime/bunny-ubuntu/build_image.py，将 root.dat 的 Zstd 级别从 7 改为 19。未改运行时目录、权限、模型、签名、依赖版本和下载方式。

## 实物与口径

[Actions 51950515210](https://github.com/Wzdhehe/minimax-bot-android/actions/runs/51950515210) 的 artifact 17913701797 外层归档标称 478,409,004 B，下载认证失败。改取[同一次构建的预发布附件](https://github.com/Wzdhehe/minimax-bot-android/releases/tag/bunny-preview-20261226-678a2f631fc3-51950515210-1) 946515332，Bunny-Mobile-ARM64-Preview-678a2f631fc3.apk，arm64Debug 1.0.9 (12262100)，Node run 51928171802。APK 实测 **478,404,645 B**，SHA-256 与发布清单、附件摘要一致。

```
fbe5f00f4329d00f1d9c0ce8bf3e69675c6ce21c03dbe65f009785e60af3fb5e
```

历史包和开发基线之间还有其他提交。两者的 build_image.py 和 app/build.gradle.kts 相同。**开发基线整包、优化后整包、整包净差均为 UNKNOWN**。本地缺 Android 构建工具链、受控生产输入和足够的磁盘空间。未触发远端构建，未重新签名或发布。以下百分比是 ZIP 载荷占条目解压字节数的比例，包含已压缩的内部格式。每条只计一次。

| 分组 | 条目 | ZIP 载荷 B | 解压 B | 比例 |
|---|---:|---:|---:|---:|
| Ubuntu rootfs | 1 | 125,675,927 | 125,965,859 | 99.77% |
| Android Node + ICU | 1 | 110,933,856 | 110,933,856 | 100.00% |
| Dart debug | 3 | 63,924,514 | 180,255,381 | 35.46% |
| QEMU dependencies | 69 | 38,085,248 | 38,085,248 | 100.00% |
| Flutter engine | 1 | 38,076,776 | 38,076,776 | 100.00% |
| QEMU | 1 | 30,957,984 | 30,957,984 | 100.00% |
| Vulkan layer | 1 | 15,684,360 | 15,684,360 | 100.00% |
| DEX incl Kotlin | 33 | 13,036,324 | 32,507,740 | 40.10% |
| WebRTC | 1 | 12,266,048 | 12,266,048 | 100.00% |
| Linux kernel | 1 | 9,557,449 | 9,602,493 | 99.53% |
| SQLite | 2 | 4,219,736 | 4,219,736 | 100.00% |
| Conscrypt | 1 | 2,786,872 | 2,786,872 | 100.00% |
| Images | 372 | 2,672,147 | 2,672,147 | 100.00% |
| Node assets | 8 | 2,640,999 | 7,944,138 | 33.24% |
| Other JNI | 6 | 2,468,848 | 2,468,848 | 100.00% |
| Fonts | 17 | 1,943,052 | 4,269,296 | 45.51% |
| Other package data | 91 | 1,302,934 | 1,521,839 | 85.62% |
| Android resources | 232 | 591,402 | 740,060 | 79.91% |
| Legal | 23 | 450,764 | 2,306,203 | 19.55% |
| Flutter assets | 81 | 269,234 | 781,362 | 34.46% |
| VM bridge | 1 | 38,040 | 38,040 | 100.00% |
| Ubuntu metadata | 1 | 809 | 1,427 | 56.69% |
| 载荷合计 | 947 | 477,583,323 | 624,085,713 | — |

另有 ZIP 头、中央目录、填充和签名等 821,322 B。inventory.json 按路径列出偏移、方法、压缩比、哈希、ELF 指标与相同内容分组。guest.json 记录内部 CPIO 条目及 boot 清单。内部数字均为子集，不能再加到 APK 上。

## 来源、收益与取舍

- Android Node 来自已锁定 producer。libnode.so 内 icudt78_dat 符号长度 33,107,960 B，已含在 Node 中。无 .debug_* 或静态符号表可裁。保持二进制和既有 pin 校验，符号存在性检查不能独立证明国际化功能。
- runtime/bunny-ubuntu/stage_engine.py 和原生桥组成 QEMU 组，主库、桥与 69 个 libuXX 依赖共 69,081,272 B。84 个 APK .so 全为 ARM64、STORE、数据起点 16 KiB 对齐，ELF PT_LOAD 对齐检查通过。resources.arsc 未压缩，STORE 条目均 4 字节对齐。保留 abiFilters、useLegacyPackaging=false 和 keepDebugSymbols，避免破坏隔离 UID 下 mmap、哈希及加载。桥有 22,909 B 调试段，全部原生库 .symtab/.strtab 共 817,832 B，均非承诺可裁空间。Vulkan 校验层、WebRTC、Conscrypt、SQLite 和其他 JNI 保留。
- Flutter Debug 的 kernel_blob.bin 为 168,667,472 B，ZIP 内 59,575,478 B。无 libapp.so，Release AOT 大小 UNKNOWN。Gradle 单包路径仅启用 arm64Debug，设备验收 run-bunny-arm64-device.py 要求 debuggable。Release 有独立签名和 ProGuard 规则。未切换变体、启用 R8 或资源裁剪，避免 JNI、反射入口和动态资源失效。33 个 DEX 包含 Kotlin 与 Android 依赖，缺少构建映射，无法拆分各自的体积。
- Android Node 的 runtime.mjs 为 7,304,585 B，ZIP 内 2,495,083 B。tooling/android-node-probe/test-bunny-store.mjs、tooling/bunny-plugins/build.mjs 与 Gradle 资产为溯源入口。没有 node_modules 树或独立开发依赖目录，无法据此判断打包 JS 内所有依赖的实际用途。未在打包前裁掉 esbuild 等构建工具。assets/bunny-plugins/phone-use.json 占 142 B，Flutter skills 60 项占 190,258 B，已分别计入其他数据和静态资源。
- 外层路径筛查未见缓存、测试目录、源码映射等候选。root.dat、kernel.dat、publicsuffixes.gz 三个归档候选内容不同。31 组非空重复内容，按目录顺序只保留首项的理论载荷差 255,908 B。包含通知副本及应用与 gpt_markdown 的 JetBrainsMono 字体。island_assets.dart、web_view_page.dart 依赖既有路径。保留所有字体、图片、许可和 notices。Legal 按路径归类，不能代替法律审查。
- 内核 kernel.dat 是 gzip，解开 Image 为 34,734,080 B。核对 Image 和 root.zst 与 boot.json 的长度和 SHA-256。根为 newc CPIO，非稀疏磁盘，无可打洞空闲分区。Gradle noCompress 覆盖 gz/xz/zst/tar，实际两个 .dat 仍有 DEFLATE 收益，未更改压缩、原生加载或对齐策略。CI 缓存为输入目录，assemble.py 重新生成 boot.json 并记录构建脚本哈希，合入需重建资产，不要沿用旧 manifest。
- Guest 共 9,931 条记录，100 组相同非空普通文件，重复原始字节 4,518,152 B，含两个 Perl 入口。未替换为链接。opt/python 下 171,097,407 B，含 Python、NumPy、OpenBLAS 与办公能力。保留中文字体、三个离线 wheel、ensurepip、Node 及许可证。Guest Node 只从 pin 引入 CLI 与许可，无 npm 树。node.gz 为 44,557,599 B，解开 123,456,600 B，内部摘要通过。readelf -SW 见调试段 2,681,296 B、静态符号及字符串表 17,280,768 B。未 strip，避免改变上游可执行文件与诊断能力。
- 现有镜像已跳过 man、locale、Python 标准库 test 子树与缓存。usr/share/doc 下 1,587,380 B，含许可。路径匹配 /tests?/ 为 6,363,812 B，include 或 .a/.h 为 2,562,981 B。命中路径可能包含保留工具、包自检或运行时资源，目录之间可重叠。按名删除的收益 UNKNOWN。未移除任何记录。

## 同输入实验与风险

同一历史 CPIO、同机 Zstd 1.5.7、单线程、管道输入、--long=21。benchmark.json 保留原始证据。级别 19 直接调用修改后的生产函数，级别 7 重现旧命令。

| 方案 | root.zst B | raw DEFLATE 6 模拟 B | 压缩秒 |
|---|---:|---:|---:|
| 7 | 125,966,117 | 125,668,548 | 8.20 |
| 19 | 115,825,001 | 115,727,789 | 159.51 |
| 减少 | 10,141,116 | 9,940,759 | 耗时增加 151.31 |

root.zst 减少 8.05%。历史包原始 root.dat 比本机 7 档小 258 B，不能将跨环境差异计为优化。模拟只比较 zlib 原始流，不包含 AGP、签名、对齐与其他条目。两组均为单帧、无字典、2 MiB 窗口，解压后 333,360,064 B，SHA-256 均为 a1dcdfc15a97d6fbbd4f02f36877b3afcbb56be68a4cce541d82ed867b1bf7fc。保持 135 MiB 硬限制及原验证。代价为构建 CPU 和可能更高的峰值内存，CI 时长、真机启动延迟与功耗 UNKNOWN。若构建资源不可接受，将压缩等级回退为 7 并重建 boot 资产。

## 复验

Linux、Python 3.11+、zstd CLI，从仓库根目录运行。仅使用已核验来源的 APK。分析不改包、不挂载、不执行 Guest。为临时数据和内存留足空间。

```bash
set -euo pipefail
A=dsh-go/tooling/bunny-arm64
U=dsh-go/runtime/bunny-ubuntu
python3 -B "$A/gate.py" pins
python3 -B -m unittest discover -s "$A" -p 'test*.py'
python3 -B -m unittest discover -s "$U/test" -p 'test_*.py'
python3 -B "$A/apk_inventory.py" "$APK" > inventory.json
python3 -B "$A/guest_inventory.py" "$APK" > guest.json
unzip -p "$APK" assets/ubuntu/root.dat | zstd -dc > root.cpio
python3 -B "$A/bench_root.py" root.cpio > benchmark.json
# 另行取得同一源码、同一构建环境与签名条件下的对照包和候选包
python3 -B "$A/apk_inventory.py" "$BEFORE" > before.json
python3 -B "$A/apk_inventory.py" "$AFTER" --baseline before.json > after.json
python3 -B "$A/guest_inventory.py" "$AFTER" > after-guest.json
```

本机 ARM64 工具 40/40、Ubuntu 11/11，pins 仅通过元数据检查。初跑 Ubuntu 因稀疏检出缺 runtime/lib/rtbuild.py 报错，补入同提交文件后全通过。真实历史包通过 release.inspect 和新增 release_summary，同包对照 --max-bytes 478404645 差值 0、无条目变化。release.py 自动输出分类和静态检查，预算与跨包回归通过 CLI 显式运行。脚本遇到体积增加、丢失受保护路径、libnode 改动或对齐等异常返回非零。后续应使用同环境干净构建，核对 CPIO 哈希、boot 清单、zipalign -c -P 16 -v 4、apksigner 和项目原有 gate。检查 4/16 KiB ARM64 设备全新安装、断网首次冷启、两环境 Node、中文 ICU/时区、QEMU 启动、Python/办公、离线 wheel 及重启。未做真机或模拟器验证。
