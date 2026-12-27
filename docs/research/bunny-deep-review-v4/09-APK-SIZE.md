# 09 APK 与存储体积（证据分级）

**重要**：本轮没有用户 APK 文件，以下内部构成没有实测；所有推断均标注等级，不编造 APK 内文件大小。

## 1. 已有事实

| 指标 | 值 | 等级 | 来源 |
|---|---|---|---|
| Release APK（678a2f63） | 478,404,645 字节（约 456.2 MiB） | MEASURED BY RELEASE | docs/HANDOFF.md:32（GitHub Actions run 51950515210，公开直链回读） |
| APK SHA-256 | fbe5f00f4329d00f1d9c0ce8bf3e69675c6ce21c03dbe65f009785e60af3fb5e | MEASURED BY RELEASE | 同上 |
| 内含 ARM64 库 | 84 个 | DERIVED/声明 | HANDOFF:32（“84 个 ARM64 库，静态 16 KiB 验包通过”） |
| 构建类型 | ARM64 **Debug** Preview，临时签名 | 声明 | HANDOFF:32（发布 tag `bunny-preview-…-678a2f631fc3…`） |
| 安装后系统显示 | 约 831 MB | MEASURED BY USER（设备系统页） | 用户反馈 #1；内部拆分 UNKNOWN |
| 旧诊断进程 RSS | 约 472 MiB（单次采样） | MEASURED BY USER（旧 APK 日志） | 用户反馈 #5；不能据此判定泄漏 |
| minSdk / targetSdk | 26 / 36 | DERIVED（构建配置） | `dsh-go/app/android/app/build.gradle.kts:73,78` |
| ABI | `arm64-v8a`（arm64 flavor），x86_64 仅 x64 flavor | DERIVED | `build.gradle.kts:96,102` |
| 仓库内 Flutter 资产（源码） | fonts 1.2M、mbot 1.1M、licenses 773K、skills 647K、pets 574K、whale 313K、其他 <200K；`android/app/src` 4.9M | MEASURED（源码树，非 APK 内） | `du -sh dsh-go/app/assets/*` |
| 运行时依赖清单 | @anthropic-ai/sdk、@google/genai、@mistralai、MCP SDK、better-sqlite3、photon-node、undici、openai、zod、re2js、jszip、unpdf、gpt-tokenizer 等 45 个 | DERIVED | `tooling/mobile-runtime-bundle/package.json` |
| Ubuntu Guest 镜像/Node/ICU 实际体积 | — | UNKNOWN | 仓库未含构建产物，无 APK |

## 2. 观察

1. 发布的是 **Debug** 构建（HANDOFF tag 与“ARM64 Debug Preview”），通常包含 Flutter debug 引擎、未裁剪 JNI 调试段与较大 JS bundle；这是 478 MB 的主要可优化方向之一（ESTIMATED）。
2. 安装后 831 MB − APK 478 MB ≈ **353 MB 额外占用**（用户设备测量）。常见原因：首次启动解压/复制运行资产（Ubuntu rootfs、Node/ICU、JS bundle）、Debug 不压缩/不剥离、旧版本运行目录未清、WebView/数据库/WAL。具体占比 **UNKNOWN**，需要拿到真实 APK 与设备 `/data/data/<pkg>` 目录才可确认。
3. 单 APK 双环境（Ubuntu + Android 运行时）的约束意味着不能简单按 ABI 拆包；但“双环境”不等于“必须保留调试符号/重复副本”。

## 3. 瘦身建议（功能完整前提下）

| 建议 | 预计收益（ESTIMATED） | 风险 | 验证方法 |
|---|---|---|---|
| 用 release/profile 构建预览分发；`--split-debug-info` + 保留符号 ZIP | 数十 MB 至 100+ MB（Debug 引擎/符号） | 堆栈需符号化；性能/调试体验变化 | 记录构建前后 APK 字节；`unzip -l` 对比 lib/*.so、assets；崩溃符号化演练 |
| 首次启动只解压一次并复用；升级时清理旧版本目录；防止资产重复拷贝 | 可能回收最多约 300 MB 安装占用 | 解压失败/回滚需原子处理 | 双次启动对比应用目录大小；升级/中断后续跑测试 |
| Node/ICU 裁剪（仅保留所需 locale、移除调试符号、按需懒加载 SDK） | 10–40 MB（ESTIMATED） | 影响 Intl/模型 SDK 功能 | 运行 614 项 Node 测试 + 真机模型调用 |
| Ubuntu rootfs 压缩/按需下载（若产品允许首次联网） | UNKNOWN（取决于镜像体积） | 离线可用性、合规 | 对比目录大小；离线首启测试 |
| 资产去重与压缩（字体子集、skills/pets/web 已 <5 MB） | < 5 MB | 低 | `unzip -l` |
| 运行时缓存清理（旧 runtime、WebView 缓存、WAL checkpoint、旧日志/导出文件） | 随使用增长，数十 MB 级 | 误删需保留数据 | 长时间使用前后目录对比；checkpoint 后 WAL 大小 |
| 保留单 APK 双环境但明确仅 arm64-v8a（若尚未如此） | 避免误带 x86_64 | 低 | `unzip -l` 检查 lib/ |

## 4. 需要补的证据

- 用户 APK（478 MB）与一次安装后目录清单（可由构建/测试同事执行 `unzip -l` 与设备文件统计，本清单不提供手机操作脚本）。
- 新版本（含 A/B/C/D 与 Phone Use 提交）重新构建后的字节数与 RSS 采样；旧 472 MiB RSS 不可代表当前版本。
