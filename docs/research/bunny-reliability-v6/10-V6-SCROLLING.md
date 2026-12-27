# 10 · V6-A 聊天滚动专项（静态审查 + 既有 QA 数据引用）

- 任务：T-MCode-Bunny-Reliability-V6
- 冻结基线：`3eb06818ad3389ccb59612d82917d8f9d478d97d`
- 证据限制：本沙箱无 Flutter/Dart SDK，不能执行 `flutter test` 或渲染帧。本文的 V6-A 结论全部为 **STATIC_CONFIRMED** 或引用已有 QA 报告数据（明确标注“非本轮执行”），设备帧率/功耗为 **UNKNOWN**。

## 1. 基线包含的提交

`git merge-base --is-ancestor` 核实（2026-12-27 UTC，repo-v6）：

- `15f2708683c080cff544ff6a35fa3529ba694e35`（V6-A 基线分支 `fix/v6-flutter-scrolling`）— 祖先；
- `dfb85987dc9ba51a056f5906eee102e044ac8b0a`、`c6d08d840549585be6632ce6bbc69ccc8aeb20b2`、`870c68811e9179fdc4df60ade455ef6ab380ead9`（V6-A 三段提交）— 均为祖先；
- `ba558377e78967cdeadd91233ba9d0acaf4c3b1c`（V5-A 基线）— 祖先。
- 基线之后分支上出现的 `3d07257dd`（仅 Flutter 配色与测试，[skip ci]）不属于冻结基线，也不在本文范围。

## 2. 本轮静态锚点核对（冻结基线）

| 声称的 V6-A 改动 | 冻结基线代码锚点 | 结论 |
|---|---|---|
| 主聊反向 `ListView.builder` + 消息 ID 索引 `findChildIndexCallback` | `dsh-go/app/lib/bunny/bunny_home.dart:3507`（`ListView.builder`）、`:3513`（`findChildIndexCallback: locate`） | STATIC_CONFIRMED |
| Worker 任务详情改为按需 `ListView.builder`（原 `ListView(children)`） | `dsh-go/app/lib/bunny/bunny_task_detail.dart:927`、`:932`（`findChildIndexCallback`） | STATIC_CONFIRMED |
| 隐藏/覆盖页面暂停工作（TickerMode） | `bunny_home.dart:398-401`、`bunny_task_detail.dart:117-119`、`bunny_motion.dart:86-88`（`_enabled = !MediaQuery.disableAnimationsOf(context) && TickerMode.valuesOf(context).enabled`） | STATIC_CONFIRMED |
| Markdown 配置缓存随依赖失效 | `bunny_markdown.dart:189-190`（`didChangeDependencies`） | STATIC_CONFIRMED |
| 附件历史气泡只读 160/112 像素预览 | `bunny_attachments.dart:293-296`（`for (final edge in const [160, 112])`）、`:455` | STATIC_CONFIRMED |
| 未引入全局历史缓存、未整表常驻 | 本轮静态搜索未在 `bunny_{home,task_detail,chat_rows,markdown}.dart` 发现全局消息列表缓存；具体实现细节以 `docs/qa/bunny-v6-scrolling.md` 的逐段审查为准 | STATIC_CONFIRMED（范围有限） |

## 3. 已有 QA 报告数据（来源：`docs/qa/bunny-v6-scrolling.md`，**非本轮执行**）

> 以下数据来自仓库既有报告（Flutter 3.47.9 Linux 宿主机、合成数据、假客户端、真实主页挂载）。本轮沙箱无 Flutter，不能复跑或验证其数值，仅作为上下文引用。

代理测量（100/1000/5000/10000 条，五次无变化重建与滚动/fling 后的构建回调计数）：

| 条数 | 五次重建历史读取 | 五次 GptMarkdown 构建 | 滚动主页重建 | 滚动气泡构建 | 滚动 GptMarkdown 构建 | 挂载气泡起/止（两版相同） | Worker 预制列表子项 |
|---:|---:|---:|---:|---:|---:|---:|---:|
| 100 | 1500 → 0 | 10 → 0 | 1 → 0 | 24 → 19 | 16 → 12 | 3/9 | 101 → 0 |
| 1000 | 15000 → 0 | 10 → 0 | 1 → 0 | 24 → 19 | 16 → 12 | 3/9 | 1001 → 0 |
| 5000 | 75000 → 0 | 15 → 0 | 1 → 0 | 26 → 17 | 18 → 12 | 5/7 | 5001 → 0 |
| 10000 | 150000 → 0 | 10 → 0 | 1 → 0 | 24 → 19 | 16 → 12 | 3/9 | 10001 → 0 |

宿主时长与常驻集（同一报告，单次串行采样；首组含字体预热；基线主聊与 Worker 同文件交替，最终版分文件运行）：

| 条数 | 主页初次挂载至稳定 ms | 挂载前至 fling 结束进程 RSS 差 KiB |
|---:|---:|---:|
| 100 | 1861 → 1638 | +71712 → +48712 |
| 1000 | 187 → 282 | +5964 → +13240 |
| 5000 | 356 → 254 | +1276 → +9200 |
| 10000 | 297 → 281 | −5844 → +14084 |

报告自己的结论：1000 条本次挂载更慢、后三档 RSS 增量更大，没有证据表明冷启动或内存全面改善；Worker 10000 条单页压力运行器时间约 43 秒 → 32 秒，不能据此承诺降幅。上述均为宿主机代理指标，**不能转化为设备帧率、发热或续航结论**。

## 4. 重点风险审查（与 09-V5-REGRESSION §6 对应）

| 风险 | 静态/引用结论 |
|---|---|
| 隐藏页面耗资源 | 主聊/任务页有 `TickerMode` 检查（`bunny_home.dart:398-401`、`bunny_task_detail.dart:117-119`），`bunny_motion` 在依赖变化时暂停；但 V6-A 报告明确保留“预取区内仍挂载的动画可能继续运行”，设备侧 **UNKNOWN** |
| 任务列表错位 | 消息 ID + `findChildIndexCallback` 迁移已挂载状态（`bunny_home.dart:3513`、`bunny_task_detail.dart:932`）；`bunny_timeline.dart` 反向加载不改底部原点（引用 QA 报告）；无本地运行验证 |
| Markdown 复用后未刷新 | 每挂载段单配置缓存，内容/样式/文件名/ID/Inherited 依赖变化即失效（`bunny_markdown.dart:189-190` + 报告）；表格 `IntrinsicColumnWidth` 与超长单条首次解析仍可能昂贵 |
| 索引失效 | 历史、发送重试、临时行删除、权限状态就地变更均使索引失效（引用 QA 报告）；本轮无法动态验证 Flutter 侧 |
| 长跑性能退化 | 报告只覆盖单页压力与生命周期代理（连续 30 次打开/关闭任务页为 30 次读取、0 额外读取；4 个运行任务页尾部读取 [62,0,0,0]、峰值并发 1）；Node 侧长跑见 `04-MEMORY-LEAK.md`/`06-SOAK.md`，不覆盖 Flutter UI 线程 |
| 消息 ID 冲突 | Flutter 列表键由消息 ID 派生（`findChildIndexCallback`）；跨会话/分页 ID 冲突无本地测试环境，**UNKNOWN** |

## 5. 残余风险与待设备验证

1. 报告在末尾给出明确边界：小米 14 帧率、120 Hz 目标 8.33 ms、发热、续航、WebView 纹理与真实内存释放均为 **UNKNOWN**；需固定亮度/温度/刷新率后用同版 ARM64 Profile 与帧采集对比。
2. 本沙箱不能执行 `flutter test`/`dart analyze`，因此 V6-A 的 8 文件分析结果与 19 文件 193 项测试属既有报告数据，本轮未复跑（**BLOCKED**）。
3. V6-A 未修改模型、权限、打包或诊断代码（报告声明）；这些区域的回归分别见 `07-FAULT-INJECTION.md`、`09-V5-REGRESSION.md`、`12-DIAGNOSTICS-GAP.md`。
4. 设备侧手动验收步骤汇总在 `15-DEVICE-ACCEPTANCE.md`（包括滚动、审批、后台切换、导出诊断等，全部标注需要在真机执行）。

## 6. 复核方式（需要在具备 Flutter 的环境执行）

```bash
cd dsh-go/app
flutter test --no-pub -r expanded --concurrency=1 test/bots/bunny_scrolling_test.dart
flutter test --no-pub -r expanded --concurrency=1 test/bots/bunny_worker_scrolling_test.dart
```

本轮未运行上述命令；不得把本文引用的历史数值当作本轮复测结果。
