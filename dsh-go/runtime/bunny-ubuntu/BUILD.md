<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# 构建单 APK 与资源需求

从合入两份补丁后的干净工作树开始。资源在 Linux 构建机准备，不能提交到 Git。需要 Python 3.11+、pip、dpkg-deb、readelf、Node 24、JDK、Flutter、仓库锁定的 Android SDK 和 NDK、CMake、已审阅的 ARM64 Node 归档、SQLite 归档与官方源码。按仓库开发文档准备 Node 依赖和 Flutter 依赖。工具脚本复用仓库内 ELF、打包和校验代码。

## 1. 准备 Ubuntu

在仓库根目录运行。下列步骤会在构建机获取锁定输入。已有缓存可在 fetch_inputs.py 加 --offline，stage_engine.py 省略 --fetch，指定新的输出目录。上游替换或下架归档时应找回已核准的相同字节，不应自动改摘要。

```bash
set -euo pipefail
U="$PWD/dsh-go/runtime/bunny-ubuntu"
P="$PWD/dsh-go/tooling/android-node-probe"
WORK=$(mktemp -d)
(
  cd "$U"
  python3 -B fetch_inputs.py "$WORK"
  python3 -B build_image.py --ubuntu "$WORK/arm.tar.gz" --python "$WORK/arm-py.tar.gz" \
    --kernel "$WORK/arm-kernel" --out "$WORK/boot"
  python3 -B stage_engine.py --cache "$WORK/debs" --out "$WORK/engine" --fetch
  python3 -B verify_bundle.py "$WORK/boot" "$WORK/engine"
)
```

本次 ARM64 引擎及依赖 70 个 ELF 合计 68,986,208 字节，三个启动资源 90,201,233 字节，总计 159,187,441 字节，约 151.8 MiB。这里未计 JNI 桥、签名、ZIP 对齐或其他应用内容，不能据此推断 APK 的实际增量。构建机建议为 Ubuntu 部分预留 2 GiB 以上独立空间，另计 Android、Flutter 和构建缓存。手机首次缓存约 110 MiB。启动时还需输入暂存和临时启动盘，当前检查可用空间大于 256 MiB 加两份输入大小。Guest 内存配置 1 GiB，还需容纳模拟器自身、启动盘副本、Node 和应用，低内存机器可能被系统回收。

## 2. 仅在 ARM64 Bunny Debug Preview 加入环境

指定真实路径 ANDROID_SDK_ROOT、NODE_ARCHIVE、SQLITE_ARCHIVE 和 MINIMAX_SOURCE。先跑仓库原有准备脚本，保留其依赖准入和全新工作树条件。这里的 NODE_ARCHIVE 必须是已核准的内层 node-full-icu-arm64.zip。

```bash
python3 -B "$P/run-bunny-arm64-device.py" --sdk "$ANDROID_SDK_ROOT" --prepare \
  --node "$NODE_ARCHIVE" --sqlite "$SQLITE_ARCHIVE" --source "$MINIMAX_SOURCE"
(
  cd dsh-go/app
  export ORG_GRADLE_PROJECT_bunnyUbuntuBundle="$WORK"
  flutter build apk --debug --target-platform android-arm64 --flavor arm64 --dart-define=BUNNY_PREVIEW=true
)
```

等价 Gradle 属性为 -PbunnyUbuntuBundle=绝对目录。仅从 boot/assets 和 engine/jniLibs 取资源，ARM64 CMake 启用 bunny_vm_bridge，服务只在相应 Preview 中启用。明确指定了无效资源目录时应构建失败。普通 Preview 和 x64 不需要此变量，也无需运行 Ubuntu 准备脚本。切换时建议使用独立构建目录排除残留。若基线的 ARM64 来源检查失败，先恢复原链路，不得放宽校验。

## 3. 交付前验包

APK 指向最终产物，BRIDGE 指向同一受信构建输出中参与打包的 libbunny_vm_bridge.so，禁止从待验证 APK 自己提取后用作对照。

```bash
python3 -B "$U/verify_bundle.py" "$WORK/boot" "$WORK/engine" --apk "$APK" --bridge "$BRIDGE"
python3 -B "$P/run-bunny-arm64-device.py" --sdk "$ANDROID_SDK_ROOT" --apk "$APK"
```

分别检查内置输入的完整性与主线 APK。还要核验签名、合并清单、隔离 UID 和冷启动。详见 [设备验收](DEVICE.md)。再分发前应另备 Ubuntu、Linux、QEMU、Python 和依赖的许可通知、来源清单与相应源码。补丁不包含二进制分发内容。
