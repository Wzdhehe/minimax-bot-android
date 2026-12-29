# 证据索引与复跑命令（V13 基线 `20d96ca6`）

所有结果生成于 2026-12-29（沙箱时钟），基线/被测 SHA = `20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff`，分支 `qa/v14-guest`。证据文件均已去除沙箱绝对路径；不含密钥、账号或用户数据。

## 1. 结果文件

| 证据文件 | 级别 | 命令（可移植版） | 规模 | 时间类型 / 数值 | 结果 |
|---|---|---|---|---|---|
| `evidence/approval-boundary.json` | A 未改源码 | `SCENARIOS="approval-boundary" run-all.sh` | 1 次；1 个审批任务 | 真实墙钟 60,411 ms | `engines=0, ok=true` |
| `evidence/idle-boundary.json` | A | `SCENARIOS="idle-boundary" run-all.sh` | 1 次 | 真实墙钟 45,405 ms（含 15 s 重放窗口） | `ok=true` |
| `evidence/pressure-boundary.json` | A | `SCENARIOS="pressure-boundary" run-all.sh` | 1 次 | 真实墙钟 30,400 ms | `ok=true` |
| `evidence/transfer-boundary.json` | A | `SCENARIOS="transfer-boundary" run-all.sh` | 2 线程各 1 次（未读结果 + 停滞上传） | 真实墙钟 120,410 ms | `ok=true` |
| `evidence/stale-and-late.json` | A | `SCENARIOS="stale-and-late" run-all.sh` | 1 次（含强制旧回调） | 真实墙钟 45,484 ms | `forcedStaleCallback=true, ok=true` |
| `evidence/concurrency.json` | A | `SCENARIOS="concurrency" run-all.sh` | 16 并发 open / 8 并发 status / 2 同 offset append | — | `opensOk=1, opensBusy=15, appendsOk=1` |
| `evidence/perf.json` | A | `SCENARIOS="perf" run-all.sh` | 预热 1 + 5 次冷/热；取消预热 1 + 5 次 | 真实墙钟采样（见下表） | `ok=true` |
| `evidence/extend-nfs-shim.json` | B NFS-shim 副本 | `SCENARIOS="extend" NFS_SHIM=1 run-all.sh` | 1 次 | — | `newDigestOk=true, serialImportOk=true` |
| `evidence/smoke-nfs-shim.json` | B NFS-shim 副本 | `SCENARIOS="smoke" NFS_SHIM=1 run-all.sh` | 1 次；假引擎 7 个 | 超时请求 200 ms 实测 216 ms；取消尾 45 ms；释放尾 16 ms | `engines=7, factoryCalls=7` |
| `evidence/host-zero-boot.json` | A | `SCENARIOS="zero-boot" run-all.sh` | 1 次 | — | `ok=true` |
| `evidence/host-worker-client.json` | A | `SCENARIOS="worker-client" run-all.sh` | 1 次 | — | `ok=true` |
| `evidence/host-isolated-engine.json` | A | `SCENARIOS="isolated-engine" run-all.sh` | 1 次 | — | `ok=true` |
| `evidence/node-summary.txt` | A | `SCENARIOS="node baseline" run-all.sh` | 新增 9+1+4；基线 25 | 合成时钟：真实等待 0 ms（模拟 59999/60000、119999/120000、599999/600001 ms 等） | 全部 pass |
| `evidence/python-summary.txt` | A | `SCENARIOS="baseline" run-all.sh` | 11 tests | 0.140 s 墙钟 | OK |
| `evidence/plugin-mobile-blocked.txt` | D 未运行 | `node --test --test-concurrency=1 dsh-go/tooling/bunny-plugins/mobile.test.mjs` | — | 加载即失败 | 未计通过 |

### perf 原始样本（`evidence/perf.json`）

- `coldMs=[66,79,64,70,83]`：中位 70，范围 64–83
- `warmMs=[50,47,51,52,49]`：中位 50，范围 47–52
- `cancelTailMs=[34,34,33,33,40]`：中位 34，范围 33–40
- `responseBytes=71`；`processCpuMs=560`（JVM 进程 utime+stime）；`rssKb=93200`；`rssPeakKb=93264`
- 同机、同进程、同夹具；第 1 轮预热丢弃；FakeEngine 无 QEMU，这些数字不代表真机耗时/内存/耗电/FPS。

## 2. 本沙箱实际使用的命令

环境：Debian 12 x86_64；OpenJDK `17.0.21.1`；`/usr/share/java/json-android.jar`；Node `v22.19.0`；Python `3.11.2`；NFS 工作树 `/workspace/worktrees/v14-guest`。

### 2.1 一键脚本（推荐，可指定产品根目录）

```bash
PRODUCT_ROOT=/workspace/worktrees/v14-guest OUT=/workspace/scratch/rerun-full \
  bash /workspace/worktrees/v14-guest/dsh-go/tooling/bunny-reliability/v14-guest/run-all.sh
```

实际验证过的子集命令（`PASS=3 FAILED=0`）：

```bash
cd /workspace/worktrees/v14-guest
SCENARIOS="extend baseline" OUT=/workspace/scratch/rerun-test \
  bash dsh-go/tooling/bunny-reliability/v14-guest/run-all.sh
# [PASS] extend ... {"newDigestOk":true,"serialImportOk":true,...}
# [PASS] baseline-node # tests 25 # pass 25 # fail 0 # skipped 0
# [PASS] baseline-python Ran 11 tests ... OK
```

子集 `SCENARIOS="concurrency extend zero-boot node baseline"` 也实测通过（Node 9/9、1/1、4/4；25/25；11 OK；zero-boot ok；concurrency ok；extend NFS-shim ok）。

### 2.2 手动编译/运行（本沙箱实际执行并归档结果的原始路径）

```bash
W=/workspace/worktrees/v14-guest
S="$W/dsh-go/tooling/bunny-reliability/v14-guest/java/stubs"
# 未改源码 Broker 夹具 -> /workspace/scratch/harness-classes
mkdir -p /workspace/scratch/harness-classes
cd "$W/dsh-go/runtime/bunny-ubuntu"
javac --release 17 -cp /usr/share/java/json-android.jar -d /workspace/scratch/harness-classes \
  "$S"/android/content/pm/ApplicationInfo.java "$S"/android/content/Context.java "$S"/android/content/Intent.java \
  "$S"/android/content/ComponentName.java "$S"/android/content/ServiceConnection.java "$S"/android/content/res/AssetManager.java \
  "$S"/android/app/ActivityManager.java "$S"/android/app/Service.java "$S"/android/os/Build.java "$S"/android/os/Process.java \
  "$S"/android/os/Looper.java "$S"/android/os/RemoteException.java "$S"/android/os/IBinder.java "$S"/android/os/Binder.java \
  "$S"/android/os/Parcel.java "$S"/android/os/ParcelFileDescriptor.java \
  java/bunny/ubuntu/Guest.java java/bunny/ubuntu/Cache.java java/bunny/ubuntu/JobDirectory.java java/bunny/ubuntu/Boot.java \
  client/bunny/ubuntu/TaskBroker.java \
  "$W/dsh-go/tooling/bunny-reliability/v14-guest/java/bunny/ubuntu/TestSupport.java" \
  "$W/dsh-go/tooling/bunny-reliability/v14-guest/java/bunny/ubuntu/BrokerHarness.java"

# 每个场景（例：idle-boundary）：工作目录会被清空重建
java -cp /workspace/scratch/harness-classes:/usr/share/java/json-android.jar \
  bunny.ubuntu.BrokerHarness idle-boundary /workspace/scratch/v13-runs/idle \
  > /workspace/scratch/v13-runs/idle.out 2> /workspace/scratch/v13-runs/idle.err
```

宿主夹具（未改源码全包）：

```bash
OUT=/workspace/scratch/host-classes
cd "$W/dsh-go/runtime/bunny-ubuntu"
javac --release 17 -cp /usr/share/java/json-android.jar -d "$OUT" \
  <同上的 16 个桩> \
  java/bunny/ubuntu/*.java client/bunny/ubuntu/*.java android/bunny/ubuntu/*.java \
  "$W/dsh-go/tooling/bunny-reliability/v14-guest/java/bunny/ubuntu/TestSupport.java" \
  "$W/dsh-go/tooling/bunny-reliability/v14-guest/java/bunny/ubuntu/HostHarness.java"
for s in zero-boot worker-client isolated-engine; do
  java -cp "$OUT":/usr/share/java/json-android.jar bunny.ubuntu.HostHarness $s /workspace/scratch/v13-runs/host-$s
done
```

NFS-shim 最小差异（仅 `JobDirectory.close()`）：

```diff
--- a/dsh-go/runtime/bunny-ubuntu/java/bunny/ubuntu/JobDirectory.java
+++ b/dsh-go/runtime/bunny-ubuntu/java/bunny/ubuntu/JobDirectory.java
@@ -49,11 +49,11 @@
         synchronized(JobDirectory.class) {
             try {
                 Files.deleteIfExists(initrd());
-                Files.deleteIfExists(dir.resolve(".lease"));
-                Files.deleteIfExists(dir);
             } finally {
                 try { lock.release(); } finally { channel.close(); }
             }
+            Files.deleteIfExists(dir.resolve(".lease"));
+            Files.deleteIfExists(dir);
         }
     }
 }
```

未改源码（NFS）`extend` 的失败与 NFS-shim 的通过对照：

```bash
# 未改源码（失败，日志见下方）
java -cp /workspace/scratch/harness-classes:/usr/share/java/json-android.jar \
  bunny.ubuntu.BrokerHarness extend /workspace/scratch/v13-runs/extend-unmodified
# -> AssertionError: base run {"ubuntu":true,"ok":false,"error":"worker_failed"}

# NFS-shim（通过）
java -cp /workspace/scratch/testcopy-classes:/usr/share/java/json-android.jar \
  bunny.ubuntu.BrokerHarness extend /workspace/scratch/v13-runs/extend
# -> {"newDigestOk":true,"newDigestError":"","scenario":"extend","serialImportOk":true,"ok":true}
```

### 2.3 Node / 基线回归

```bash
cd /workspace/worktrees/v14-guest
node --test --test-concurrency=1 dsh-go/tooling/bunny-reliability/v14-guest/node/ubuntu-synthetic.test.mjs
node --test --test-concurrency=1 dsh-go/tooling/bunny-reliability/v14-guest/node/plugin-projection.test.mjs
node --test --test-concurrency=1 dsh-go/tooling/bunny-reliability/v14-guest/node/static-contract.test.mjs
node --test --test-concurrency=1 \
  dsh-go/runtime/bunny-ubuntu/test/tools.test.mjs \
  dsh-go/runtime/bunny-ubuntu/test/broker/session.test.mjs \
  dsh-go/runtime/bunny-ubuntu/test/broker/phase2.test.mjs \
  dsh-go/runtime/bunny-ubuntu/test/broker/phase3.test.mjs
python3 -B -m unittest discover -s dsh-go/runtime/bunny-ubuntu/test
# 阻塞项（未计通过）：
node --test --test-concurrency=1 dsh-go/tooling/bunny-plugins/mobile.test.mjs
```

## 3. 最小失败用例（O-1，NFS 环境）

- **产品文件/行号**：`dsh-go/runtime/bunny-ubuntu/java/bunny/ubuntu/JobDirectory.java:48-58`。
- **复现**：在 NFS 工作树跑未改源码 `SCENARIOS="extend" NFS_SHIM=0 ... run-all.sh`（或 `BrokerHarness extend`）→ 第一段 `run` 返回 `{"ubuntu":true,"ok":false,"error":"worker_failed"}`。
- **期望**：带输入的开机（`Guest.boot()` 内 `try (JobDirectory job=...)`）成功并在结束时清理 job 目录。
- **实测**：`JobDirectory.close()` 在释放 `FileLock`/关闭通道之前删除 `.lease` 和目录；NFS 上对打开中文件 unlink 形成 `.nfs*`，`rmdir` 抛 `DirectoryNotEmptyException`，异常从 close 抛出导致 worker_failed。仅交换删除顺序（NFS-shim 临时副本）后 `extend` 与 `smoke` 通过。
- **判定**：沙箱文件系统差异（Android ext4/f2fs 不受影响），非 V13 产品逻辑缺陷；未修改产品源码。

## 4. 结果生成顺序与时间戳（本沙箱）

1. `approval-boundary` / `idle-boundary` / `pressure-boundary` / `transfer-boundary`：未改源码真实时钟运行并归档。
2. `extend` 首次在未改源码上失败（`worker_failed`，O-1），改用 NFS-shim 副本后通过；`smoke` 仅在 NFS-shim 副本通过。
3. `stale-and-late` 首次因夹具未取消 B 自身定时器而误报（45.3 s 等待期间 B 被自己的 45 s 定时器回收）；修正夹具（仅测试代码，取消 B 定时器并置空字段）后通过；随后复跑未改源码结果归档。本报告只使用修正后的结果，不把夹具问题计为产品缺陷。
4. `concurrency` / `perf` 在未改源码重新编译后复跑归档；`perf` 墙钟 5 次采样来自同一进程同夹具。
5. Node 新测试/基线回归、插件 `mobile.test.mjs` 阻塞日志在最终源码上复跑归档。
