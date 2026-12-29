# V15 races results summary
generatedAt: 2026-12-29T13:25:29.111Z
head: f411d72ff246aa0153a8c7fa5c9ff3a6771451bf (qa/v15-races)
baseline: f411d72ff246aa0153a8c7fa5c9ff3a6771451bf
summary: {"PASS":57,"FAIL":2,"BLOCKED":2,"NOT_RUN":3,"total":64}

FAIL:
- task:cancel-while-waiting | 任务等待审批时取消：持久权限请求应终态且回执不再 pending；取消后迟到批准零执行 | permission_row_not_terminal | actual={"cancel":{"sessionId":"task-b","state":"cancelled","reused":false,"stop":"none"},"requestStatus":"cancelled","lateOld":{"ok":false,"error":"bunny_task_request_mismatch"},"lateFresh":{"ok":false,"error":"bunny_task_request_closed"},"permissionRowAtCancel":{"status":"pending","decision":null,"outcome":null},"receiptAtCancel":{"requestId":"perm_266af314-44da-4fee-aa62-93b105bb7b4d","accepted":false,"decision":null,"outcome":"pending"},"permissionRowAfterTtl":{"status":"pending","decision":null,"outcome":null},"receiptAfterTtl":{"requestId":"perm_266af314-44da-4fee-aa62-93b105bb7b4d","accepted":false,"decision":null,"outcome":"expired"},"executions":0,"state":"cancelled"}
- task:cancel-after-allow-queued | 任务已批准 allow 但排队时取消：零执行且权限/回执应终态 queue_cancelled，而不是永久 claimed | permission_row_still_claimed | actual={"appr":"answered","claimed":{"status":"claimed","decision":"allow"},"cancel":{"sessionId":"task-b","state":"cancelled","reused":false,"stop":"none"},"permissionRow":{"status":"claimed","decision":"allow","outcome":null},"receipt":{"requestId":"perm_61db0d04-ebf5-468a-98dd-cbd085ca93eb","accepted":true,"decision":"allow","outcome":"claimed"},"state":"cancelled","executions":0}

DEFECTS:
- DEF-V15R-01 [P2] 任务取消未结算权限存储：pending 行永久残留且 TTL 内回执 pending；已 claim 排队取消后永久 claimed 且回执仍为 claimed | cases=task:cancel-while-waiting,task:cancel-after-allow-queued

OBSERVATIONS:
- OBS-V15R-03 [P3] 主聊过期审批的权限行保持 pending，仅在回执投影/再次 claim 时呈现 expired | case=main:late-after-expiry
- OBS-V15R-02 [P3] 任务审批过期后旧版本请求返回 bunny_task_request_mismatch 而非 bunny_task_request_expired | case=task:expiry-exact-after

BLOCKED/NOT_RUN:
- BLOCKED blocked:android-arm64-preview | Android ARM64 BUNNY_PREVIEW=true 真机进程/HTTP/Flutter 审批 UI 端到端竞态
- BLOCKED blocked:flutter-widget-ledger | Flutter ApprovalLedger/BunnyApprovalQueue Widget 竞态与帧延迟
- NOT_RUN notrun:account-switch-runtime | 真实切换账号时旧审批卡/旧任务请求/旧 SQLite 串线实测
- NOT_RUN notrun:official-runtime | 官方 TypeScript 运行时编译执行对照
- NOT_RUN notrun:v15-retest | V15 集成 SHA 收到后同夹具复测
