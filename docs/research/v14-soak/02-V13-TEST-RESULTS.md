# 02 V13 基线测试结果

被测：`fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`；主环境
Node **v24.22.3**（从阿里云镜像取得，与仓库目标一致），对照环境 Node v22.19.0。
全部只读产品源码，未改老测试或断言。

## 1. V13 文档宿主 Node 全套回归（未改源码/断言）

命令（工具内封装 `run-v13-host.mjs`，临时符号链接独立构建的插件生成物，运行后删除）：

```bash
PATH=/workspace/v14/node24/bin:$PATH \
NODE_NO_WARNINGS=1 node dsh-go/tooling/bunny-reliability/v14-soak/run-v13-host.mjs \
  --root=/workspace/v14/soak --out=.../out/v13-host-node24 --generated-dir=/workspace/v14/plugin-build
```

| 环境 | 文件 | 用例 | 通过 | 失败 | 跳过 | 取消 | 墙钟 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Node 24.22.3 | 51 | 606 | **606** | 0 | 0 | 0 | 21,443 ms |
| Node 22.19.0（对照） | 51 | 606 | 600 | 0 | 0 | 6 | 19,974 ms |

Node 22 的 6 项 cancelled 全在 `bunny-context-concurrency.test.mjs`（`cancelledByParent:
Promise resolution is still pending but the event loop has already resolved`），Node 24
下同文件全部通过，与 V13 记录“Node 24 606 通过”一致；按规范未把 cancelled/环境差异计为通过，
单列为版本边界。完整 TAP 见 evidence/v13-host-node24.tap 与 v13-host-node22.tap。

## 2. 既有专项复跑（9 套件，未改断言）

命令：`node run-existing.mjs --root=...`（Node 24.22.3）：

| 套件 | 通过/总数 |
| --- | ---: |
| test-bunny-permission-decisions.mjs | 1/1 |
| test-bunny-permission.mjs | 1/1 |
| test-bunny-runtime-diagnostics.mjs | 4/4 |
| test-bunny-preview-ask.mjs | 1/1 |
| test-bunny-overwrite.mjs | 1/1 |
| test-bunny-workbench-v12.mjs | 6/6 |
| bunny-task-scheduler.test.mjs | 45/45 |
| bunny-task-events.test.mjs | 9/9 |
| bunny-history.test.mjs | 13/13 |
| **合计** | **81/81** |

另在临时链接生成物后单独复跑：`bunny-plugins/store-v13.test.mjs` 3/3、
`test-bunny-v11-composer.mjs` 22/22（两项已在宿主全套内，不重复累加）。
这些结果仅覆盖 Node 宿主模块与合成 SQLite/假模型，不代表 Android WebView/Flutter/真机。

## 3. 本轮独立用例（`v14-soak/tests`）

| 文件 | 用例 | 通过 | 失败 | 说明 |
| --- | ---: | ---: | ---: | --- |
| t01-approval-states.mjs | 2 | 2 | 0 | 全状态/幂等/receipt/重启恢复，V13 通过 |
| t02-approval-retention.mjs | 4 | 0 | **4** | **基线缺口**：`retention_api_missing`，不计通过 |
| t03-diagnostic-privacy.mjs | 4 | 4 | 0 | 合成敏感串注入诊断/事件/receipt/stdout，0 泄漏 |
| **合计** | **10** | **6** | **4** | 0 跳过/取消 |

t02 的 4 项失败是 V14 待实现能力的红灯基线（保留期、限量清理、幂等、重启恢复）；V14 集成后
同一脚本应转绿并保留 V13 的通过项。详细断言与源码位置见 04、05。

## 4. 短时同机同夹具对照基准（预热 1 次 + 5 次，中位与范围）

命令：`node bench/compare.mjs --root=/workspace/v14/soak --duration=8 --reps=5 --interval=3 --max-rate=9`。
每次为独立进程、独立临时 SQLite、同一合成工作负载（bounded 每 50 轮限额清理；
no-cleanup 不删产品审批；empty 仅空表采样；每次采样强制 GC 两次、3 秒间隔）。
Node v24.22.3 结果（MiB，GC 后末值中位 [min–max]）：

| 指标 | bounded | no-cleanup | empty |
| --- | ---: | ---: | ---: |
| 迭代中位 [范围] | 62 [62–62] | 62 [58–62] | 0 |
| RSS | 85.332 [82.039–86.672] | 87.223 [86.551–87.824] | 86.180 [85.699–87.441] |
| heapUsed GC 前 | 10.125 [10.101–10.159] | 10.116 [10.115–10.152] | 9.470 [9.470–9.470] |
| heapUsed GC 后 | 9.685 [9.664–9.686] | 9.680 [9.679–9.680] | 9.445 [9.445–9.445] |
| external GC 后 / GC 前峰值 | 3.947 [3.947–3.947] | 3.947 [3.947–3.947] | 3.947 [3.947–3.947] |
| arrayBuffers GC 后 / GC 前峰值 | 0.206 [0.206–0.206] | 0.206 [0.206–0.206] | 0.206 [0.206–0.206] |
| WAL 峰值 | 2.047 [2.047–2.047] | 2.043 [1.886–2.043] | 0.012 [0.012–0.012] |
| 最终保留审批行 | 28 [28–28] | 124 [116–124] | 0 |

Node v22.19.0 对照：GC 后 heap 8.595–8.818 MiB、external 3.326 MiB、arrayBuffers 0.076 MiB，
各臂同样稳定，保留行 28 / 126 / 0（见 evidence/bench-summary-node22.json）。短测只验证
夹具与 GC 采样行为，长时稳定性以下方 90+ 分钟真实墙钟 soak 为准。

## 5. 环境阻塞与未测项

- Flutter/Dart 分析、widget 测试、滚动/性能用例：无 Flutter/Dart SDK，未执行（BLOCKED）。
- Kotlin/JVM 编译与 `BrowserLeaseTest/BunnyWebTest`：无 JDK/kotlinc/JVM，未执行。
- Android ARM64 Bunny Preview APK 构建、安装、真机/WebView/无障碍/系统授权：无 Android SDK、
  Gradle、设备与签名环境，未执行；完整 Preview HTTP/socketpair 脚本也因缺构建产物未运行。
- 真实模型/账号/网络/功耗/FPS：按约束禁止且无设备，未测。
