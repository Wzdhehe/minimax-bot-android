<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# 单 APK 内置 Ubuntu 测试记录

基线 `018e95946d3f4de83101becc50b0d8be2a009d09`。Linux x86_64 主机实际运行了 ARM64 Linux 客体。没有构建 APK、运行 Android 模拟器、连接真实模型或在 Android 设备上启动。

## 已验证

| 检查 | 结果 |
|---|---|
| 输入 | Ubuntu 24.04.5、CPython 3.12.15、内核和 6 个 ARM64 或纯 Python wheel 校验通过，构建时已装进镜像。 |
| Node 24 | 适配器 5/5，覆盖角色、并发、授权、参数与失败结果。 |
| Java | CacheTest 30 项检查通过，含错误镜像、非法文件名、损坏修复、缓存并发、超限、取消和无引擎时拒绝。 |
| 本地解包 | 从空缓存仅用 kernel.dat 和 root.dat 成功准备内核及启动镜像，第二次命中未读源文件。手机端运行时无下载代码。 |
| 任务联调 | Node 适配器经测试专用 Java 传输进入真实 ARM64 Ubuntu，中文写入、修改、按行读取、Python 返回 84、Bash 返回 aarch64 及非零退出回传通过。 |
| 文件 | 64 MiB ZIP 实际展开 67108864 字节。拒绝越界条目、跨目录和符号链接写入，拒绝歧义替换，输出截断通过。 |
| 预装 | 未提供独立 wheel 文件或调用前置安装，直接导入 openpyxl 3.1.5、Pillow 11.3.0、ReportLab 4.4.5、NumPy 2.2.6。随后版本查询返回 Already installed。 |
| 输出 | Excel 写入和读回 42、83、100，NumPy 均值 75。导出 sales.xlsx、chart.png、report.pdf。宿主用 openpyxl、Pillow 和 PyMuPDF 复核单元格、图片尺寸与像素、PDF 文本及嵌图。 |
| 生命周期 | 600 ms 超时打断 30 秒脚本，另一线程取消运行中脚本，新任务无旧输入及文件，任务暂存目录清空。客体无主机环境标记，只有 loopback，输入只读。 |
| Java / Android | ECJ 3.39.0、JDK 21、Android API 35 公共 android 与 org.json 类联合编译通过。未执行 Gradle、D8、R8 或设备 Binder。 |
| 原生桥 | Linux 用 JNI 头编译桥接 C 代码，拒绝可写的启动源。固定文件描述符、内存文件封闭、动态入口、串口、ARM64 Python 返回 aarch64 42 通过。测试专用动态库转交给 Linux QEMU 10.0.13，未使用 Android 链接器。 |
| 装配 | 59 个已锁定的 Termux 包生成 70 个独立命名的 ARM64 ELF。检查加载段、入口导出、依赖和包内资源。 |

原生库共 68,986,208 字节。三个启动资源共 90,102,691 字节。合计 159,088,899 字节，约 151.7 MiB，未计新增 JNI 小库、Java 代码、打包对齐和签名等。首次在应用私有目录本地解包约 110 MiB。最终 APK 增量未实测。

最后一轮 Linux 客体带输入首次调用约 10.8 秒，解压约 0.6 秒，办公脚本约 10.7 秒。旧版本单次 pip 安装曾耗时 18.6 秒，现在已经取消这一步。以上单次观测不代表手机性能。

## 复现

构建机准备输入见 README。需要 JDK 17+、Node 24、Python 3.11+、宿主 openpyxl、Pillow、PyMuPDF、QEMU、C 编译器及 JNI 头。仅用空白临时目录。运行时用的文件都来自包内资源或当前任务授权的输入。

```bash
WORK=$(mktemp -d)
python3 -B fetch_inputs.py "$WORK"
bash test/host.sh "$WORK" "$(command -v qemu-system-aarch64)"
bash test/bridge.sh "$WORK" "$(command -v qemu-system-aarch64)" "$JAVA_HOME/include"
python3 -B stage_engine.py --cache "$WORK/debs" --out "$WORK/engine" --fetch
python3 -B verify_bundle.py "$WORK/boot" "$WORK/engine"
```

可以设置 ECJ 指向编译器 jar 替代 javac。test/ 下的本机进程启动器、标准输入输出传输与动态库测试替身均禁止编入 Android 产品。构建宿主引用摘要如下。

- Image 为 `6d90e70a5125223624417f3a3c5b3a3f2e4a9d4c5d2d67ab8eaaeafd946a0eae`
- root.dat 为 `8999b4400ba5f3ba0315efcf17cc71a7ffeff128a5484dae805107255e4e921c`

## 真机前置检查

1. 合并服务声明和 JNI 后，验证实际隔离 UID、应用自动初始化、Binder 文件描述符、调用者限制、签名和 4 KiB / 16 KiB 设备启动。重点验证 QEMU 原生库能否在 Android 直接加载并调用 main、TCG 可执行内存、memfd 和 ROM 策略。失败时关闭入口。
2. 飞行模式全新安装，确认本地解包、Python、办公和 ZIP 不要求下载。验证低空间、撤销、强杀、解绑、两任务争用、后台回收、系统升级及缓存清理。测量 APK、内存峰值、磁盘、温升及耗电。
3. 真实工作模型验证逐次审批、输入边界、超时、独立导出审批及输出处理。尚未审计生产安全或复跑完整 Android / Flutter 业务回归。
