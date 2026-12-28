# V13 插件性能与资源复测

B 组，基线 `fix/v12-combined` 的 `59452f2481edf754c36920c1c72fb983bb91eed5`。复用 `qa/v11-idle` 的 `ae6a2f4e8bf73a176e76443904401836c2b9c6f5` 报告与工具。官方 reader 仍为 83d6ef8，WebUI 仍为 78ff70e。Linux x64 AMD EPYC 9V74，3 个逻辑 CPU，Node 24.22.3，Flutter 3.47.9、Dart 3.13.7。两组同一云环境、同一套合成包和模拟通道，未固定 CPU 频率，存在编译与系统调度噪声。表中箭头均为 V12 → V13。这些宿主测量不代表 Android 帧率、耗电或热量。

## 初始化与缓存

项数指合成 Skill 数，同时用于市场条目规模。每档另有一个内置 Skill。独立实装极限为 127 个外部插件加内置记录，第 128 个外部插件触发 LIMIT。单包上限 64 个 Skill，全库还受字节配额约束。市场单页最多 50，20 页最多 1000。1000 项实测安装 20 个 ZIP，未安装 1000 个插件。

|项数|外部包|新进程首次打开 ms|六次打开中位 ms¹|V13 清空索引重建 ms²|索引正文 B|
|---:|---:|---:|---:|---:|---:|
|0|0|14.39 → 26.20|2.48 → 2.65|2.63|0|
|10|1|70.06 → 13.95|38.70 → 2.74|57.33|4616|
|100|2|238.72 → 14.80|137.11 → 6.26|128.73|45968|
|1000|20|724.17 → 52.17|633.21 → 11.89|696.15|462386|

1. 新进程打开已安装库，含绑定与 refresh，排除 bundle import。沿用 V11 排序后取上中位，首次加同进程重开五次。1000 项六次累计至首次 list，deflateRawSync 6000 → 0，createHash 6330 → 450。空库首次更慢，不能把历史的 1868 ms 当作同机基线。
2. 单独在同一进程逐档清空派生表后再测一次，旧库升级和 reader 变更后仍有一次完整解析。正文长度不含 SQLite 页和索引。未把一次性导入、重建收益计入命中时间。

仅账号隔离存储使用派生表。账号 key、插件 ID、版本、安装 revision、已验证原始记录 checksum、格式号及打包时 reader 指纹一起参与 SHA-256。登录代次仍由宿主 ticket 检查，跨账号不复用，同账号重登可重用静态内容。校验原记录和规范 base64 后才读索引，市场包仍重验官方内容树摘要。缓存来自成功解析的声明式技能包，每包最多 512000 字节。按需解压单条 Skill，保留 4 MiB 解压限制。含服务、脚本、Hooks、超限及独立用户 Skill 走原解析器。权限、会话回执、连接状态均不写入索引。

缓存缺失或校验失败走原解析并回填，源记录损坏仍报告 broken。更新、回退和开关与索引写入共用保存点，失败的旧索引因绑定不同不能命中。卸载同时删除。与原库相同，校验防损坏，不防具备私有数据库任意写权限的攻击者。未修改来源信任、下载授权、MCP 撤销、审批和聊天逻辑。

## Flutter

首次进入只读本机缓存，主动进入发现页时保留原联网刷新。缓存与实时首页复用一页展示投影，凭据状态和版本仍重新检查。将公开页写入并入 versions，短时相同页合并写入，刷新首屏仍清除旧游标。安装变更后一次批量复核最多 1000 条。筛选只在条件或数据变化时重算，搜索文本弱关联到条目。连接器按需构造可视行，已安装页复用原 builder，通过索引匹配 MCP 来源，同时读取原生绑定与插件声明。未添加保活页面、后台定时器或 Guest 启动。夹具的 ubuntu.status 仅模拟可用性读取。

|项数|缓存首开 ms|联网刷新并滚动 ms|该段桥调用数|连接器 rebuild|已安装 rebuild|
|---:|---:|---:|---:|---:|---:|
|0|20.09 → 13.88|28.11 → 22.27|4 → 3|574 → 388|502 → 502|
|10|54.11 → 42.85|65.59 → 48.77|6 → 5|656 → 470|667 → 667|
|100|41.63 → 39.67|171.70 → 159.08|10 → 8|738 → 552|667 → 667|
|1000|60.36 → 45.60|190.29 → 146.30|10 → 8|1066 → 880|667 → 667|

首开为首次 pumpWidget 后 settle 的七轮中位，滚动含点击联网、跳转及触底，标签切换计五轮中位。1000 项仍需两次 catalog 请求读取两个不同游标，省掉两次独立缓存写桥调用。已安装页在这个夹具中没有 rebuild 改善。另有 1000 个连接器声明惰性构造专项，不能与表中 20 个服务混算。

## 30 次进入与退出

|项数|单轮中位 ms|GC 前 RSS 差 MiB|GC 前弱引用存活|GC 后存活|GC 后整个 Dart 堆 MiB|
|---:|---:|---:|---:|---:|---:|
|0|58.05 → 63.38|−15.20 → +20.43|9 → 3|0 → 0|211.31 → 211.03|
|10|82.89 → 70.06|+1.47 → +17.38|4 → 5|0 → 0|212.74 → 212.27|
|100|77.76 → 66.17|+12.18 → +9.35|2 → 22|0 → 0|213.23 → 213.17|
|1000|88.11 → 106.76|+18.49 → +14.64|15 → 10|0 → 0|213.10 → 213.08|

RSS 在主动 GC 前采样，包含引擎、分配器保留页和缓存，无法精确分摊。未模拟系统 ProcessText 响应的 V12 对照四档均有 30/30 对象在 GC 后存活，VM 引用路径经过 EditableTextState 和等待中的 Future。两侧都补上返回空列表的系统通道后，VM getAllocationProfile 主动 GC 后弱引用与 _Market 实例数均为 0，文件描述符增量均为 0。没有看到持续持有市场 State 的证据，不能排除原生泄漏或真实平台通道迟迟不应答。

四档进入后台及销毁后各 10 秒虚拟窗口均无新增帧与宿主调用。0 和 100 档额外观察 Flutter 60 秒虚拟静置及 Node 60 秒真实静置。Node 新增定时器与网络请求均为 0。未使用 Windows PowerShell 统计的句柄值。真机仍需检查系统文本通道、PSS、连接器授权恢复及长时间后台行为。

单独新进程只跑 1000 项的 30 次进出，单轮中位 90.065 → 94.984 ms，GC 前 RSS 增量 112.57 → 91.63 MiB，GC 后两侧均为 0 个市场页面对象。该组仍有约 5 ms 回退，未证实是单一热点。后续需 Android Profile 下拆分路由、键盘通道、首屏绘制及 GC 时间。

## 复现与回归

数据和夹具增量在 [perf-v13/results.json](../../dsh-go/tooling/bunny-plugins/perf-v13/results.json) 所在目录。对两棵独立工作树分别准备已锁定的插件依赖和 Flutter 依赖。使用同一份 V13 的 qa.patch，工具目录须为空。该补丁让 V11 工具走绑定账号的 refresh，模拟有首页缓存的场景、点击联网、补齐系统通道响应并通过本机 VM 服务观察回收。保留原有断言。对照组去掉 processText 模拟即可。Flutter 在独立内存盘副本运行。设置 OFFICIAL、WEBUI 为锁定的干净 checkout，PERF 为本次 perf-v13 的绝对路径，DSH_TEST_FONT_DIR 为测试字体目录。

```bash
set -e
OUT=$(mktemp -d)
Q=dsh-go/tooling/bunny-reliability/v11-idle
git archive ae6a2f4e8bf73a176e76443904401836c2b9c6f5 "$Q" | tar -x
patch -d "$Q" -p1 < "$PERF/qa.patch"
(cd dsh-go/tooling/bunny-plugins && node build.mjs)
node "$Q/node-store-run.mjs" --out "$OUT" --tmp "$OUT/db"
# 仅 V13
node dsh-go/tooling/bunny-plugins/perf-v13/miss.mjs
cd dsh-go/app
for n in 0 10 100 1000; do
  V11_N=$n V11_IDLE_OUT=$OUT/flutter-$n.json V11_REAL_IDLE=0 flutter --no-version-check test --enable-vmservice --no-pub -r expanded --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true ../tooling/bunny-reliability/v11-idle/flutter/plugin_idle_test.dart
done
```

- 插件目录运行 `node --test *.test.mjs` 68/68，另运行 `node --test test.mjs` 和 `TEST_BUNDLE=1 node --test test.mjs` 各 26/26，同套测试不累加。初次稀疏检出缺少主机、widgets、Ubuntu 工具定义与 re2js，补齐现有文件及锁定依赖后复验通过。没有启动 Guest。
- android-node-probe 下 `node --test test-bunny-{v11-composer,mcp-android,tool-runtime-v2,tool-runtime-wiring}.mjs` 56/56。
- Flutter 两侧各 4 档，每档 8 项通过，额外独立复测两侧各 1 项。产品回归 `flutter --no-version-check test --no-pub -r expanded --concurrency=2 --dart-define=BUNNY_PREVIEW=true --dart-define=V10_WIRING=true test/plugin_compat test/bots/bunny_skill_market_test.dart` 最终 95/95。初次切回发现未联网导致 3 项失败，已恢复原交互。新增批量核对测试曾因缺少模拟账号状态响应而挂起，停止旧进程，补全模拟通道后整套重跑。Dart analyze 本次四个 Dart 文件无问题。
- 覆盖 Git 来源与目标 revision、单 Skill 撤销、账号切换、迟到写入、更新失败回退、缓存损坏与跨账号重放、MCP 重连拒绝和重试。没有 APK、真机、真实登录、远程 MCP 或付费模型验收。
