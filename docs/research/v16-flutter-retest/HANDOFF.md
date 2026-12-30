# V16 联合复验交接

## 状态

- 被测 `origin/fix/v16-combined @ cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af`，对照 V15
  `2335517184bbb50ae05b49c20772f4c023c64792`；独立工作树 `/workspace/v16/flutter-retest`，
  分支 `qa/v16-flutter-retest`，只新增两个允许目录。
- 夹具全部通过：V16 12 场景 n=5（预热 1）、后台提问 25 项、新增契约 2 项、MCode08 原夹具 4/4、定向产品测试 10 文件 86 项。
- 关键改动（相对 V15）：待处理审批 60 s 整页 build 14→2、rebuild 8077→1175、覆盖 8053→1151、
  忙碌输入 1640→1032；读/轮询/光标/销毁/任务详情等保持不变，未发现计数退化。

## 下一步

- 真机建议：ARM64 Profile 复核浏览器审批 + 输入焦点（区分光标 blink 与收件箱轮询）、覆盖路由、后台/恢复、
  销毁释放、切号、快速滑动与长历史分页；宿主计数不能换算手机帧率/功耗。
- 未覆盖：Android APK/真机/WebView/IME、真实账号与模型、Preview 服务端端到端、全仓套件。
- 旧工具只在本目录副本中适配：基线 SHA、目录白名单、`--baseline/--product-tests/--skip-contracts`、
  新增整页构建计数、pub get 生成文件的分阶段完整性校验；旧行为断言未放宽（新旧适配 diff 见 `evidence/tooling-adaptation.diff`）。
- 远端推送若被身份验证阻断：使用同交付约定提供 bundle/patch/报告/SHA256SUMS 增量包并核对 SHA。
