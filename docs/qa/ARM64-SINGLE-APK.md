<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Bunny Mobile ARM64 Preview

仅从 feat/t-plugins 运行 Bunny Mobile ARM64 Preview。commit 留空取触发时分支头，或填包含构建脚本的祖先完整 SHA。source_run 填同仓同分支成功的 android-node-arm64-source 运行编号。先检查日志，publish 默认关闭。开启后会在当前公开仓库发布公开预览版。普通功能提交不会触发大型构建。

必须核对 GitHub 外层摘要、候选归档及库、生产者输入、SQLite、Ubuntu 和 APK。新运行编号不代表重新准入，归档包含提交和 ZIP 时间，重编后可能不同。缺失原件时保留失败，需独立完成来源复核及重新锁定流程。禁止手改通过标记。缓存仅存构建输入，失效时使用新的 key。检查失败后可重跑，更新脚本后应从新提交手动触发。

当前为 arm64Debug，调试包可调试，测试请使用独立低额度账号，勿存放敏感资料。临时签名未保证跨运行覆盖安装。若签名不符，先备份再决定是否卸载，卸载会清数据。稳定测试签名需另接专用内部密钥和受保护环境，例如 BUNNY_TEST_KEYSTORE_BASE64、BUNNY_TEST_STORE_PASSWORD、BUNNY_TEST_ALIAS、BUNNY_TEST_KEY_PASSWORD，当前流程不读取这些值。禁止使用生产签名。

## 小米 14 首测

1. 在 Releases 核对提交、包名、签名指纹及 SHA256SUMS，下载单个 APK。遇到系统安全警告先停止并核实来源。
2. 安装后断网启动，检查开屏、主聊、设置和 Ubuntu 环境状态。无需另装运行环境。不要启用无障碍、手机操控或无限后台权限。
3. 联网配置自己的模型，先普通聊天，观察逐段回复，再派发一个任务，查看任务卡和完成通知。
4. 用内置浏览器打开 https://example.com 并读取标题。只批准本次公开浏览。
5. 在设置开启 Ubuntu，要求使用 Python 算 23 × 17，核对 391，再生成包含两行数据的 CSV，查看交付物。留意首次解包、授权、发热及空闲释放。
6. 切后台再返回，完全关闭应用后重开，检查聊天和任务保留。设置中导出诊断，分享前检查脱敏。

## 验证边界

不改宿主权限、Binder、FD、密钥存储、网络、WebView、后台唤醒和审批。验包记录权限和导出组件，检查隔离服务与无障碍默认状态。静态校验不能证明独立 UID 实际启动、文件授权、日志脱敏、低内存回收、HyperOS 后台行为及 4/16 KiB 真机兼容。安装占用还受 ART、文件系统和用户数据影响。Python 与离线库共同压缩进 rootfs，不能按解包大小重复相加。

## 2026-12-26 来源复核

旧手工归档无法找回，无法确定其构建差异原因。按照 ARM64-PLAN 另行评审 [冷编译](https://github.com/Wzdhehe/minimax-bot-android/actions/runs/51928171802)，[首次复核](https://github.com/Wzdhehe/minimax-bot-android/actions/runs/51947136344) 确认 ZIP、库与配置都不同，旧门槛拒绝。新候选独立锁定，未改 candidateOnly、admittedForProduct 或产品门槛。

[比对运行](https://github.com/Wzdhehe/minimax-bot-android/actions/runs/51947571581) 对两次不同提交构建分别检查仓库、生产输入、外层摘要、ZIP 成员、来源树、版本、Android API 26、16 KiB、依赖、Node ABI 137、full ICU 与两份上游许可 Git blob。排除 build-info.json 后 1104 项逐项相同。第二次使用编译缓存，不能视作独立冷编译。原始 artifact 于 2027-01-02 12:19 UTC 到期，过期后须重新构建、复核并锁定。compare_run 可指定第二次运行，仅比对，无发布权限。

Termux 两个旧链接失效。使用官方 termux-packages 密钥 CC72CF8BA7DBFA0182877D045A897D96E57CF20C 验证 2026-12-26 06:42 UTC 的 InRelease，核对 aarch64 Packages 摘要 a977be3283600ea39f7e37358cab32f87d1523ecb6817c7ba4d09606395f9f6f 及两个包字节。更新 liblz4 1.12.0 与 libslirp 4.9.9。70 个 ELF 合计 69043232 字节，非 APK 压缩占用。

## 发布后复验

直链回读与 GitHub Asset 摘要及原构建记录一致。ZIP CRC、单架构、原生库无相同字节副本、libnode.so、许可证、签名、合并清单和 ELF 对齐通过静态检查。二进制扫描中的 11 段 PEM 与锁定的 Termux libgnutls 原包逐项相符，未发现开发者签名密钥。Dart 字符串误报来自 ask、disk、task 和 mask。此检查不能发现所有秘密。四个库命中调试节字符串，未剥离，后续需在源头验证优化后再重新审阅。Flutter 提示部分插件推荐 NDK 28，宿主仍按已核准生产链使用 27.3.13750724。

合并清单含网络、前台服务、唤醒、开机接收、安装包请求、请求忽略电池优化、录音、位置、日历和闹钟等能力。声明不等于授权。Phone Use 服务默认禁用且须系统绑定权限。Node 和备份服务、Ubuntu Worker 非导出、隔离进程。Worker 检查调用 UID 和死亡通知，Node 授权由宿主传递 FD。浏览器禁用 file/content 和混合内容。仍需设备核查密钥存储、导出组件调用、权限拒绝、诊断脱敏、临时文件和进程退出。仅使用测试账号。

[报告复验](https://github.com/Wzdhehe/minimax-bot-android/actions/runs/51952497235) 已更正原 Actions 备用报告将 14664136 字节十六进制编号依赖分入其他原生库的问题。GitHub Release 的校验清单随报告同步更新，APK 与原构建完全一致。
