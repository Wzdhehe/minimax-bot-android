# Bunny V9 Node 空闲调度

基线 19b0732b，分支 fix/v9-node-idle。Android 使用外部时钟。原本空队列已能休眠，但有任一启用的将来计划就每 10 秒读全表。Android 通知读取还会重复解析和排序完整计划，包括正文。

现在按最近到期时间调度，远期最多隔 15 分钟校时一次。已到期但忙碌、离线或派发中的任务保留最多 10 秒的复查间隔，新增更早任务、联网和 Android 唤醒信号能提前检查。合并相同定时器，退避使用单调时间。复用已有 Android 通知请求检测时钟跳变，差值达到一秒且有计划时重新核对。没有新增心跳。非 Android 独立调度器也在空闲时停表。

通知缓存仅保存时间、派发状态和宽限期，每次按当前时间与联网状态重算，返回独立对象。前提是此模块独占计划写入。持久记录仍为执行依据。计划变化、直接删除和条件更新均失效缓存。未改数据库格式、付费操作或审批策略。

## 复测

Node 24.22.3，内存 SQLite 与虚拟时间。按仓库说明准备移动运行时依赖和生成插件后，从根目录运行。

```bash
cd dsh-go/tooling/android-node-probe
h=../../runtime/minimax-bot-host
node --test --test-concurrency=2 test-bunny-{search-v8,autonomy,attachments,authorized-files,model-media,phone,overwrite,run-code,timeline,v8-context,context,context-safety,context-usage,model-budget,continuity,coordinator,harness,subscription,web-v7,v7-delivery,permission,permission-decisions,dispatch-browser,tools,chief,chief-mobile,chief-runtime,chief-v2,preview-ask,browser,browser-v4,runtime-diagnostics}.mjs $h/bunny-{schedules,notes,workbench,brief-rank,context-*,task-reports,task-scheduler,text-executor,history}.test.mjs
```

联合 520 项通过，无跳过。将新增用例放到旧代码测得基线。原有空闲测试从要求创建后周期扫描改为断言两次扫描和准确截止时间，保留暂停、恢复、删除及派发检查。

| 场景 | 基线 | 修改后 |
|---|---:|---:|
| 8 小时后一次提醒，含初始和到期扫描 | 2881 | 33 |
| 同一条计划连续读取通知状态 120 次，计划行解码次数 | 120 | 1 |
| 同一时间提交 100 个同截止时间请求，创建计时器次数 | 100 | 1 |

以上不代表物理唤醒或实测电量。原生通知轮询、进程存活和 Flutter 渲染需另验。未打包，未调用真实模型。小米 14 验收建议用本地提醒，分别验证新增更早提醒、暂停、恢复、删除、锁屏到期、切回前台不重复提醒。确认通知权限与系统电池策略，记录预计和实际时刻，比较空队列和挂次日提醒的同长度空闲对照。
