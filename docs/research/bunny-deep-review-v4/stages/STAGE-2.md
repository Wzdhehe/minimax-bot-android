# Stage 2 — 功耗、内存、生命周期、存储专项

- 状态：完成（30 min soak 见 Stage 5）。
- 定时器/动画/观察者清单：`results/static-inventory.json`（57 Dart、232 Node mjs、278 Kotlin 文件；Flutter Timer.periodic×4、Timer×8、AnimationController×5、WidgetsBindingObserver×12、BackdropFilter×2、ShaderMask×1；Node setInterval×2（产品 1 处 bunny-schedules.mjs:581）；Kotlin 仅对产品路径审阅）。
- 生命周期表与 A 组前后对比：主聊被覆盖暂停、回包 epoch、进度合并为真改进；任务收件箱上限 16s→30s（225→120 次/小时，DERIVED，1.875×）；旧版已有退避。
- 存储：权限表无历史清理，约 365 B/行（1000 行 364,544 字节）；needs_review 不可覆盖；任务队列上限 32；诊断环 96/24/32。
- 缺陷：DEF-V4-004（P3，MMX 定时器）。
- 阻塞：无 Flutter/Dart，无法测 UI 帧/RSS；无手机，无法给功耗结论；未将宿主 CPU/RSS 外推手机。

产出：`03-POWER-LIFECYCLE.md`、`04-MEMORY-STORAGE.md`、r08/r09 用例。
