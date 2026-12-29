# 静态审计证据表（V14 f411d72）

来源：dsh-go/tooling/bunny-reliability/v15-fling/static-audit.mjs 实际运行输出 results/baseline-v14/static-audit.json（Node v22.19.0，19/19 PASS）。

| 检查 ID | 结果 | 关键证据（文件:行） |
|---|---|---|
| plain_fast_path_present | PASS | bunny_markdown.dart:204,276 |
| fold_preview_bypasses_512_fast_path | PASS | bunny_home.dart:3032；bunny_chat_rows.dart:125-126；bunny_markdown.dart:276 |
| plain_fast_path_ascii_punctuation_gap | PASS | bunny_markdown.dart:204（仅空白、CJK 标点、省略号；ASCII 标点不在白名单） |
| rendered_cache_is_state_local | PASS | bunny_markdown.dart:205,209,217,218,224,271 |
| cache_bounds_declared | PASS | bunny_chat_rows.dart:128（24/16384），154-157（32/512KiB），179（128/4096） |
| cache_is_lru_on_hit | PASS | bunny_chat_rows.dart:123,147,171；bunny_home.dart:930,937,2754,1013 |
| code_block_has_no_highlight_in_chat | PASS | bunny_markdown.dart:231,253,279；bunny_files.dart:14（高亮只在文件查看器） |
| table_uses_intrinsic_column_width | PASS | bunny_markdown.dart:331-332 |
| thumbnail_decode_build_path_and_uncapped_decode | PASS | bunny_chat_rows.dart:79,103-108,150 |
| task_timeline_drops_file_thumb | PASS | bunny_tasks.dart:1043-1049；bunny_home.dart:3465 |
| task_tool_cards_collapse_to_static_summary | PASS | bunny_task_activity.dart:6,71（无动画控制器） |
| task_page_uses_pivot_for_long_timeline | PASS | bunny_task_detail.dart:1255-1256；bunny_chat_interactions.dart:152 |
| chat_list_is_lazy_sliver | PASS | bunny_chat_interactions.dart:176,194 |
| history_index_rebuilt_on_refresh | PASS | bunny_chat_rows.dart:7；bunny_home.dart:1151,1217 |
| high_refresh_interaction_only | PASS | app.dart:69；refresh_rate.dart:29,67；bunny_refresh.dart:48,52；MainActivity.kt:136,151 |
| broken_link_rejects_unsafe_targets | PASS | bunny_markdown.dart:120,137,153 |
| target_product_tests_present | PASS | test/bots/bunny_scrolling_test.dart、bunny_worker_scrolling_test.dart、bunny_v13_profile_test.dart 存在 |
| product_tree_unmodified | PASS | git status 仅 docs/research/v15-fling 与 dsh-go/tooling/bunny-reliability/v15-fling |
| head_matches_fixed_v14 | PASS | HEAD=f411d72ff246aa0153a8c7fa5c9ff3a6771451bf |

产品文件 SHA-256（本轮审计时）记录于 results/baseline-v14/static-audit.json 的 productFileHashes 字段。审计仅只读读取被测工作树；临时副本插桩 diff 见 results/baseline-v14/probe.diff，锚点校验结果见 instrument-validation.json。

## 静态审计的边界

- 证明的是源码结构与边界事实（行号/条件/公式），不证明运行时行为、实际解析次数、布局耗时或帧率。
- GptMarkdown 内部实现（依赖包 gpt_markdown 1.4.0）未在本工作树源码内，未读取其内部解析缓存；因此“完整管线进入次数”是代理指标，不等价内部 parse 调用次数。
- 没有 Flutter SDK 时静态审计 PASS 不等于功能验收 PASS；所有运行项保持 BLOCKED/NOT_RUN。
