# V15 modes results summary
generatedAt: 2026-12-29T12:43:23.369Z
head: f411d72ff246aa0153a8c7fa5c9ff3a6771451bf
branch: qa/v15-modes
summary: {"PASS":276,"FAIL":0,"BLOCKED":5,"NOT_RUN":3,"total":284}

FAIL:

BLOCKED/NOT_RUN:
- BLOCKED blocked:android-arm64-preview | Android ARM64 真机 BUNNY_PREVIEW=true 运行路径端到端
- BLOCKED blocked:flutter-widget | Flutter Widget/集成测试与前台自动授权 UI 绑定
- BLOCKED blocked:kotlin-browser-lease | Kotlin BrowserLease/BunnyBrowser 编译与人工接管实机验证
- BLOCKED blocked:system-permissions-device | Android 原生系统权限/无障碍/电池与通知授权实机行为
- BLOCKED blocked:browser-takeover-device | 内置 WebView 人工接管、handoff/handback 与前台自动浏览实机
- NOT_RUN notrun:account-switch-runtime | 切号后旧审批卡/旧任务请求串线实测
- NOT_RUN notrun:ptc-nested-dynamic | run_code/PTC 嵌套工具审批动态执行
- NOT_RUN notrun:v15-retest | V15 集成 SHA 收到后同夹具复测
