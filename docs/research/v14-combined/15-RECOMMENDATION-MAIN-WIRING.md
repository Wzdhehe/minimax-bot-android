# 15 · 是否可进真机验收与主控接线要求

## 1. 结论建议

**可以有条件进入受控 ARM64 Bunny Preview 真机验收；不建议宣布生产就绪或发布。**

- 支持进入真机验收的依据（主机/夹具可测范围）：V14 的联合目标项在可执行范围内全部通过——活动 26/26（arm 真实 coordinate）、通知唤醒 23/23 且 256 项状态查询降至 1 次/轮、transport 适配 5/5（sweep 同槽重试）、Phone 适配 ALL_GREEN、display 适配 12/12+5/5、Guest Node 27/27 + Gate、既有专项 86/86、宿主 608/608、V12 25/25 + 172/172、MCode8 t01 2/2 + t03 4/4、V14 92 分钟三臂长稳（见 11）。
- 不支持直接发布/宣称完成的依据：**DEF-V14T-01（P1，Dart 逐 token 全量放大）仍未修复**；DEF-V14-01（P2 A15 重复通知窗口）仍红；DEF-V14C-001（P2 memfs 外部内存增长）根因已定位但未修；DEF-V14SOAK-001（P3 保留期 API 缺失）；Ubuntu 默认口径与预置契约不一致；Flutter/Dart、Android 构建与真机、Guest 完整 D0–D11/QEMU 未验证。
- 真机验收必须带上的专项：P1/P2 复测、跨页设置覆盖交还、后台锁屏/提醒、快速滚动与刷新率、Ubuntu 禁用后旧审批、Phone 禁用、连接断开恢复、账号隔离与 MCode8 长期 store 重开内存。
- 若发布门禁要求 P1=0：当前候选**不应发布**，应先修复 DEF-V14T-01（或由主控书面豁免）；真机验收可并行准备。

## 2. 主控接线要求（保持语义，不允许迁移中被冲掉）

1. **Activity / 审批状态**：`state/progress` 的 `active.activity` 仅含公开工具码与过滤后的获批任务标题；任务操作成功才写 `recentActivity.done`（约 2s），回合/任务/消息/停止/拒绝/失败都清除；不得用参数/内部推理/审批字段充当动作状态。任务时间线只取 tail 64 条未结束工具并清洗描述。保持 host 直连 real coordinate 与 Dart 镜像一致。
2. **进度发布**：`send_to_user` 按**发布的消息分段数**推进 `progress`（`bunny-preview.mjs:802-805`），重复分段/终局旧段去重；SSE token 不调用 publish、不改 progress；不要改回逐 token 刷新协议，也不要引入新的常驻轮询。
3. **高刷**：Bunny 自动高刷仅由触摸与滚动（含惯性长滚）续期，`idleAfter=700ms` 后释放；`BunnyRefresh` 只监听 pointer/scroll 且非前台不续期；`start(interactionOnly:true)` 不注册 persistent frame callback；切档（max→auto/system）、后台、dispose 均 `endInteraction`；`MainActivity` 默认 `framesActive=false`，非 Bunny 的 resume 才恢复；不加电量档位、不限制正常滚动帧率、不延长所有间隔。
4. **通知与唤醒**：保持每轮最多 1 次批量任务状态读取（0 项 0 次、1/64/256 项 1 次）、requestSelect 单独计 1；保留预算过期（pending→expired、runtime/task failed/permission_expired、wake=false）、缺行初始化、隐藏账号隔离（不进入 ids、不 wake、取消隐藏恢复）；保留 `events/pending/wake{nextAtMs,networkAtMs,active}` 字段与 `send_to_user`/SSE 差异。不要用放宽 A15 断言来声称修复（需先修或书面豁免）。
5. **历史清理**：保持 `bunny-history.mjs:425-439` 的 `sweeping` 守卫与 `await tasks()` 后 busy 复查，成功后才消耗 1 小时槽；无 expiry 早退可以直接设槽；保持 batch cap 8、策略重置与禁用跳过。
6. **Phone**：保持 `PhoneTicker` 需求驱动（`needed=task||watch||repair`，2s=2000L 常数不延长）；任务清理独立于可见性，watch 仅 enabled+visible+observed，repair 仅 enabled+recovering；关闭/停止/引擎停止/进程重启不复活；旧 DSH 开启时有 sink 仍推送一次初始状态并周期计算；权限/WRITE_SECURE_SETTINGS remove/无障碍默认 false 不变。
7. **Ubuntu Guest**：保留 `UbuntuHost` 原生开关（`noBackupFilesDir/ubuntu-disabled` 标记、disable 遇占用返回 `busy`、status 不建目录）；TaskBroker/WorkerClient 隔离与一次性授权不变；禁用后直接通道命令返回 `disabled`、旧审批/lease 不执行、重启仍禁用、重新启用需新预留与审批；**默认值口径请主控确认**（当前默认允许 opt-out；若改为默认禁用需迁移并重跑 D0–D11）。
8. **MCode 8 / 插件**：保持产品 `build.mjs` 双上游固定版本与生成物 SHA 核验；不要提交生成物/node_modules。修复 memfs 方向建议：改用会释放 inode 的清理（逐文件 `unlink` + `rmdir`，或升级/修补 memfs 的 `Superblock.rm/rmdir`），修复后复跑 `probe-store-open` 验证空库/插件 30 次 external/arrayBuffers 回落到近 0；不要把增长归咎于 SQLite 或审批历史。
9. **边界与流程**：保留完整离线双环境、原生授权/用户接管/后台限制/取消/到点提醒/诊断脱敏/账号隔离；不新增电量档位；模型选择工具而非自然语言关键词路由；不改上游 pin/签名/生产 CI/依赖锁/发布 APK；本 QA 分支不合入产品、不建 PR。
