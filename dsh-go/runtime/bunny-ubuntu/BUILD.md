<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# 构建单 APK 与资源需求

从合入两份补丁后的干净工作树开始。资源在 Linux 构建机准备，不能提交到 Git。需要 Python 3.11+、pip、dpkg-deb、readelf、Node 24、JDK、Flutter、仓库锁定的 Android SDK 和 NDK、CMake、已审阅的 ARM64 Node 归档、SQLite 归档与官方源码。按仓库开发文档准备 Node 依赖和 Flutter 依赖。工具脚本复用仓库内 ELF、打包和校验代码。

## 1. 准备 Ubuntu

在仓库根目录运行。构建机联网获取锁定输入只需在首次准备时使用 --fetch。完全离线时改用 --cache 指向已有输入，包含 arm.tar.gz、arm-py.tar.gz、arm-kernel、wheels/、debs/、NotoSansSC[wght].ttf、OFL.txt。上游文件变化时找回锁定字节，禁止绕过摘要。

```bash
set -euo pipefail
U="$PWD/dsh-go/runtime/bunny-ubuntu"
P="$PWD/dsh-go/tooling/android-node-probe"
WORK="$PWD/dsh-go/tooling/mobile-runtime-bundle/build/bunny-ubuntu/arm64-v8a"
python3 -B "$U/assemble.py" --fetch
python3 -B "$U/assemble.py" --verify-only
```

标准目录位于忽略的 build/ 下。首次准备先在临时目录构建，验证成功才整体移动。已有输出只复验，不覆盖。更新镜像可选新的 --out 绝对路径，并在后续命令中使用同一 --out 和对应 WORK。离线输入默认缓存为标准目录同级的 inputs/。脚本不获取 Node、SQLite 或插件源码。

本次 70 个 ARM64 ELF 共 68,986,208 字节，三个启动资源共 97,020,109 字节，合计 166,006,317 字节，约 158.3 MiB。未计 JNI、签名、对齐和 APK 压缩。为 Ubuntu 构建另留至少 2 GiB，Android、Node 与 Flutter 另计。手机首次缓存内核与根镜像约 116.5 MiB，准备任务时现有空间检查为大于 256 MiB 加两倍输入大小。Guest 配置 1 GiB 内存，另有引擎、临时盘和应用开销，低内存设备需实测。

## 2. 仅在 ARM64 Bunny Debug Preview 加入环境

指定真实路径 ANDROID_SDK_ROOT、NODE_ARCHIVE、SQLITE_ARCHIVE 和 MINIMAX_SOURCE。先跑仓库原有准备脚本，保留其依赖准入和全新工作树条件。这里的 NODE_ARCHIVE 必须是已核准的内层 node-full-icu-arm64.zip。

```bash
# OFFICIAL 与 WEBUI 为插件工具锁定的两份干净上游检出目录，均用绝对路径。
(cd dsh-go/tooling/bunny-plugins && npm ci --ignore-scripts && OFFICIAL="$OFFICIAL" WEBUI="$WEBUI" npm run build)
python3 -B "$P/run-bunny-arm64-device.py" --sdk "$ANDROID_SDK_ROOT" --prepare \
  --node "$NODE_ARCHIVE" --sqlite "$SQLITE_ARCHIVE" --source "$MINIMAX_SOURCE"
# 以下仅供本地出包机器运行
python3 -B "$U/assemble.py" --out "$WORK" --build-apk
```

插件构建使用 MiniMax-AI/minimax-code 的 83d6ef829e74471eef2ab0adfac9fad361c71967 和 mcode-webui/minimax-code 的 78ff70e617f6a778b799f2759d4b362de9fa512f，具体以 build.mjs 为准。插件所用检出与原有产品 runtime 的锁定来源分开准备。

--build-apk 先验包，再向 Flutter 传入 Gradle 属性 bunnyUbuntuMode=required 和 bunnyUbuntuBundle 的绝对路径。仅构建 arm64 Debug 且 BUNNY_PREVIEW=true。直接调用 Gradle 时默认 auto 发现标准目录就装配，未准备可省略。出包应显式 required 防止漏装。off 跳过装配。已指定但无效的目录必须失败。Gradle 不下载资源。x64 不引入 ARM64 资源或桥。原 ARM64 来源校验继续生效。

## 3. 交付前验包

APK 指向最终产物，BRIDGE 指向同一受信构建输出中参与打包的 libbunny_vm_bridge.so，禁止从待验证 APK 自己提取后用作对照。

```bash
python3 -B "$U/verify_bundle.py" "$WORK/boot" "$WORK/engine" --apk "$APK" --bridge "$BRIDGE"
python3 -B "$P/run-bunny-arm64-device.py" --sdk "$ANDROID_SDK_ROOT" --apk "$APK"
```

分别检查内置输入的完整性与主线 APK。还要核验签名、合并清单、隔离 UID 和冷启动。详见 [设备验收](DEVICE.md)。再分发前应另备 Ubuntu、Linux、QEMU、Python 和依赖的许可通知、来源清单与相应源码。补丁不包含二进制分发内容。
