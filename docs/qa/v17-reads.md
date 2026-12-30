# Bunny V17 · Codex A · 慢读恢复与会话状态

## CHECKPOINT 1 · 基线与复现

独立 fix/v17-reads，固定 cc5a6d9b59a3cb5f691fda362499b67ffdd2d3af。本地 rev-parse、远端 fix/v16-combined 一致。开工时 ls-remote 未列出 qa/v17-sync，fetch refs/heads/qa/v17-sync 返回找不到引用。自行补回归，未合并 QA。Android ARM64 的 main.dart:38 按 BUNNY_PREVIEW 进入 BunnyHome，V10_WIRING 是兼容测试开关。对照 V16 main/task 交接，沿用 historyScope、historyEpoch、mainSessionId 与原可见性检查。

1. 基线 bunny_home.dart:202–212 等待头 60 秒，1678 外层 12 秒。真实 BunnyClient + 本地 TCP 夹具首响应延迟 15 秒，12 秒超时后 100 ms 人工第二次读取，连接峰值 2，第二读结束 12168 ms。初跑清理遍历 socket 集合时遇到并发修改，改为快照清理再跑。
2. 真实 BunnyHome + 合成客户端返回悬挂 Future，60 秒虚拟时间 4 个未完成 inbox。与连接试验独立。
3. 进度读取一次抛错，1637 附近直接 failed=true 并清 waiting 和活动 ID。测试预期未获终态前保留活动状态，基线失败。

## CHECKPOINT 2 · HTTP

修正夹具清理后红测 3 项，header peak=2、第二读结束 12153 ms，inbox peak=4，progress 直接 failed。先对真实客户端实施隔离。限定 GET state、progress、task/inbox 与 POST task、history。每个客户端独立的运行代和规范化参数键，读独占连接池租约，空闲上限 4。11 秒总期限纳入等待重连、建连、头、体，保留单段 10 秒上限。超时仅销毁本次读的 HttpClient；正常写入和上传仍走原池。I/O 失败或 401/403 后在下一次只读发现运行时，主动连接/关闭废弃在途读。未承诺取消已由 Node 接收的工作。

产品首轮本地 HTTP 专项 2/2，慢头峰值 1、两次请求合计 11195 ms（含 100 ms 间隔），停体时并行 send 只执行一次，换运行代旧请求失败。测试拆出 bunny_v17_http_test.dart。下一阶段接入 UI 回调、身份和终态保护。
