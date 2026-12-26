<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# 构建单 APK 与资源需求

从合入两份补丁后的干净工作树开始。资源在 Linux 构建机准备，不能提交到 Git。需要 Python 3.11+、pip、fonttools、zstd 命令行工具（实测 1.5.7）、dpkg-deb、readelf、Node 24、JDK、Flutter、仓库锁定的 Android SDK 和 NDK、CMake、已审阅的 ARM64 Node 归档、SQLite 归档与官方源码。按仓库开发文档准备 Node 依赖和 Flutter 依赖。工具脚本复用仓库内 ELF、打包和校验代码。

## 版本迁移

三期的 boot.json 为 format 3，内核继续使用原锁定的 ARM64 Image，根镜像改用 Zstandard 压缩。root.zst 按原样装入 root.dat，由客体内核解压。二期镜像及旧的插件 JS 不能沿用。先保留原输出作回退，再使用新目录构建，避免把旧目录传给 --verify-only。构建机保留旧缓存时可补取新增的四份 wheel。完全离线需准备 wheels.json 和 offline.json 列出的全部 13 份 wheel。新增来源、大小及摘要在 catalog.json 中。手机不联网安装这些资源。

## 1. 准备 Ubuntu

在仓库根目录运行。构建机联网获取锁定输入只需在首次准备时使用 --fetch。完全离线时改用 --cache 指向已有输入，包含 arm.tar.gz、arm-py.tar.gz、arm-kernel、node-arm64.tar.xz、wheels/、debs/、NotoSansSC[wght].ttf、OFL.txt。上游文件变化时找回锁定字节，禁止绕过摘要。

```bash
set -euo pipefail
U="$PWD/dsh-go/runtime/bunny-ubuntu"
P="$PWD/dsh-go/tooling/android-node-probe"
WORK="$PWD/dsh-go/tooling/mobile-runtime-bundle/build/bunny-ubuntu/arm64-v8a"
python3 -B "$U/assemble.py" --out "$WORK" --fetch
python3 -B "$U/assemble.py" --out "$WORK" --verify-only
```

标准目录位于忽略的 build/ 下。首次准备先在临时目录构建，验证成功才整体移动。已有输出只复验，不覆盖。更新镜像可选新的 --out 绝对路径，并在后续命令中使用同一 --out 和对应 WORK。离线输入默认缓存为标准目录同级的 inputs/。脚本不获取 Android 宿主 Node、SQLite 或插件源码。Guest 内的 Linux ARM64 Node 由 fetch_inputs.py 单独获取。

本轮 70 个 ARM64 ELF 共 69,005,976 字节，三个启动资源共 135,570,037 字节，合计 204,576,013 字节。未计 JNI、签名、对齐和 APK 压缩。为 Ubuntu 构建另留至少 2 GiB，Android、宿主 Node 与 Flutter 另计。手机缓存内核与根镜像约 153 MiB，大附件还需要输入和临时启动盘空间。内存分档见 [运行边界](README.md)。

Guest 使用 [Node.js 24.24.0 官方发行件](https://nodejs.org/dist/v24.24.0/SHASUMS256.txt) 中的 node-v24.24.0-linux-arm64.tar.xz。输入摘要固定于 build_image.py，随镜像包含 NODE-LICENSE。boot.json 校验启动器 guest/node.py。旧资源不包含新版协议，需要完整重建。Termux 锁定版本已更新 libnghttp2、libnghttp3、libngtcp2。若已缓存旧包，请使用独立的新缓存目录。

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
