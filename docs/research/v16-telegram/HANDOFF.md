# HANDOFF 总索引 · V16 Telegram 与任务时间线

本次研究/测试结论、原始结果与可复跑夹具已落盘；产品代码、既有测试、锁文件、CI、签名、上游 pin 均未改。

## 给谁看哪份

| 对象 | 文档 | 重点 |
| --- | --- | --- |
| Codex A | `HANDOFF-codexA.md` | 上游 Telegram @ `4a0740dc2a41e53bbb563eee9dafdcf3999bb8d7` 的消息到达/删除/编辑批量/历史前插/列表通知/锚点源码证据；可复用机制；不可照搬的全量/线性反例；验收命令 |
| Codex B | `HANDOFF-codexB.md` | V16 任务时间线增量最小改动；应保留的实现；oracle/探针验收；反例 |
| 所有人 | `00-REPORT.md`、`01-callchain-v16.md`、`02-telegram-upstream.md`、`03-results.md` | 一页结论、调用链与行号、上游证据/阻塞、原始数值与不能跑的项目 |

## 必须遵守的边界

- 唯一产品基线 `2335517184bbb50ae05b49c20772f4c023c64792`（`origin/fix/v15-combined`）；只新增 `docs/research/v16-telegram/` 与 `dsh-go/tooling/bunny-reliability/v16-telegram/`，不触碰其他组分支/工作树。
- 上游只读，不复制源码/不引入依赖；AGPL-3.0-only 本仓与 GPLv2 上游只做机制借鉴。
- 所有数据合成；宿主测试数字不得换算为手机帧率/功耗；未跑 Android ARM64/APK/WebView/上游编译测试。
- 插桩只在一次性副本中做，补丁 `instrumentation/detail-probe.patch` 可逆，哈希与 `restoredMatchesOriginal=true` 记录在 `results-v16-probe.json` 与 `instrumentation/RESTORE-EVIDENCE.md`。

## 关键结论（详见 00-REPORT.md / 03-results.md）

- 正常打开 5 万事件库只加载最新 50 条（2 次 `task` 请求）；初始全量构建输入 50 条。
- 运行中 30 s 空轮询 32 次→0 重建；live 文本流 30 s 108 次轮询→0 全量重建；todo-only 15 s 17 次轮询→0 重建。
- 50k 全量构建中位：打开 105.096 ms、单条追加 82.71 ms、8 条批量 104.238 ms（n=5）；夹具增量候选参考 7.957/5.208 ms（非产品实现）。
- 增量 oracle：5 seeds / 425 步 / 0 mismatch；旧卡被新事件修改 279 次；乱序/重复/前插回退均一致。
- 上游 Telegram 仍存在：删除后全范围 `notifyItemRangeChanged(messagesStartRow, size)`、`updateAllMessages`→`notifyDataSetChanged(false)`、编辑逐条 `messages.indexOf` 与部分 `notifyDataSetChanged(true)`、历史前插多分支全量回退；常规新消息尾部为逐条 item 通知但线性找位置。
- V15 “109.93 ms”原始来源未在可用工件中找到，无法独立验证；本次同环境 50k 中位 82.7–105.1 ms 同量级。

## 一键复测

```bash
node dsh-go/tooling/bunny-reliability/v16-telegram/run.mjs \
  --root <V16工作树根> \
  --expect-head 2335517184bbb50ae05b49c20772f4c023c64792 \
  --with-probe
```

输出：`results/results-v16.json`、`results/results-v16-probe.json` 与 4 份 Flutter 日志；当前提交中的原始结果即由本工作树运行生成。
