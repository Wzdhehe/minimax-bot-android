# 16 · 复跑命令、证据索引与核验

## 1. 环境

- 主运行器：`PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1`（Node v24.22.3）。
- 被测工作树：`/workspace/v14/combined`（`qa/v14-combined`，HEAD `f411d72ff246aa0153a8c7fa5c9ff3a6771451bf`）。
- 对照工作树：`/workspace/v14/baseline`（detached V13 `20d96ca6…`）。
- 插件构建目录：`/workspace/v14/plugin-build-v14`（含 `mobile.generated.mjs` 与独立 `node_modules/memfs`；提交前已把产品树内的临时符号链接清理）。
- JVM：`/workspace/review/toolchain/jdk17/bin/java` + `/workspace/review/toolchain/lib`（Kotlin 2.4.0/JUnit 4.13.2）；仅 JVM 夹具。

## 2. 一键复跑本组自写探针

```bash
cd /workspace/v14/combined
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node \
  dsh-go/tooling/bunny-reliability/v14-combined/run-all.mjs \
  --root=/workspace/v14/combined --out=/tmp/v14c-run \
  --generated=/workspace/v14/plugin-build-v14/mobile.generated.mjs \
  --memfs=/workspace/v14/plugin-build-v14/node_modules/memfs/lib/index.js \
  --skill=/workspace/v14/official-src/packages/local-runtime/assets/skills/code-review/SKILL.md
```

（不带 `--generated/--memfs` 时相关项标记 SKIP，不计通过；其余探针可直接运行。）

## 3. 既有与 QA 工具命令（本轮实际执行）

```bash
cd /workspace/v14/combined
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node dsh-go/tooling/android-node-probe/test-bunny-activity.mjs
TOOL=/workspace/v14/soak/dsh-go/tooling/bunny-reliability/v14-soak
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node "$TOOL/run-tests.mjs" --root=/workspace/v14/combined --out=/workspace/v14/soak/dsh-go/tooling/bunny-reliability/v14-soak/out/v14-combined-tests
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node "$TOOL/run-existing.mjs" --root=/workspace/v14/combined --out=/workspace/v14/v14-combined-out/existing --generated-dir=/workspace/v14/plugin-build-v14
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node "$TOOL/run-v13-host.mjs" --root=/workspace/v14/combined --out=/workspace/v14/v14-combined-out/host --generated-dir=/workspace/v14/plugin-build-v14
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node "$TOOL/soak/probe-store-open.mjs" --root=/workspace/v14/combined --generated=/workspace/v14/plugin-build-v14/mobile.generated.mjs --out=/workspace/v14/v14-combined-out/store-open-v14

PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node dsh-go/tooling/bunny-reliability/v14-combined/tests/store-attribution-probe.mjs --root=/workspace/v14/combined --generated=/workspace/v14/plugin-build-v14/mobile.generated.mjs --out=/workspace/v14/v14-combined-out/store-attr
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node --expose-gc dsh-go/tooling/bunny-reliability/v14-combined/tests/memfs-rm-witness.mjs --root=/workspace/v14/combined --memfs=/workspace/v14/plugin-build-v14/node_modules/memfs/lib/index.js --skill=/workspace/v14/official-src/packages/local-runtime/assets/skills/code-review/SKILL.md --mode=rm-read --opens=30 --out=/workspace/v14/v14-combined-out/memfs-rm-witness-rm-read.json

# 高刷/通知/活动 V13 对照
for t in activity notify-wake refresh; do
  PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node dsh-go/tooling/bunny-reliability/v14-combined/tests/$t-probe.mjs --root=/workspace/v14/combined --out=/workspace/v14/v14-combined-out/$t-v14.json
  PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node dsh-go/tooling/bunny-reliability/v14-combined/tests/$t-probe.mjs --root=/workspace/v14/baseline --out=/workspace/v14/v14-combined-out/$t-v13.json
done

# transport 原版 + 适配
cd /workspace/v14/qa-tools/transport/v14-transport
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node run.mjs --product-root /workspace/v14/combined --runs 5 --out /workspace/v14/v14-combined-out/transport
cd /workspace/v14/combined
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node dsh-go/tooling/bunny-reliability/v14-combined/tests/transport-adaptation-probe.mjs --root=/workspace/v14/combined --out=/workspace/v14/v14-combined-out/transport-adaptation-combined.json

# display / phone 原版与适配
cd /workspace/v14/combined/dsh-go/tooling/bunny-reliability/v14-combined
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node /workspace/v14/qa-tools/display/v14-display/run-all.mjs --root /workspace/v14/combined --out /workspace/v14/v14-combined-out/display-original --runs 2 --warmup 1 --seed 20261229
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node tests/display-adapted/run-all.mjs --root /workspace/v14/baseline --out /workspace/v14/v14-combined-out/display-adapted-baseline --runs 2 --warmup 1 --seed 20261229 --gate
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node tests/display-adapted/run-all.mjs --root /workspace/v14/combined --out /workspace/v14/v14-combined-out/display-adapted-combined --runs 2 --warmup 1 --seed 20261229 --gate
node tests/phone-adapted/run.mjs --product /workspace/v14/baseline --out /workspace/v14/v14-combined-out/phone-adapted-baseline --expect baseline
node tests/phone-adapted/run.mjs --product /workspace/v14/combined --out /workspace/v14/v14-combined-out/phone-adapted-combined --expect fixed
node --test --test-concurrency=1 tests/phone-adapted/tests/self.test.mjs

# 通知 QA / Guest / V12
cd /workspace/v14/qa-tools/notify/v14-notify
PRODUCT_ROOT=/workspace/v14/combined OUT_DIR=/workspace/v14/qa-tools/out/notify BUILD_DIR=/workspace/v14/qa-tools/out/notify-build PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 bash run-all.sh --node-only
PRODUCT_ROOT=/workspace/v14/combined TOOLCHAIN_DIR=/workspace/review/toolchain OUT_DIR=/workspace/v14/qa-tools/out/notify BUILD_DIR=/workspace/v14/qa-tools/out/notify-build PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 bash run-all.sh --android-only --with-existing --bench
cd /workspace/v14/combined/dsh-go/runtime/bunny-ubuntu
PATH=/workspace/v14/node24/bin:/workspace/review/toolchain/jdk17/bin:$PATH NODE_NO_WARNINGS=1 node --test --test-concurrency=1 test/tools.test.mjs test/broker/*.test.mjs
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node test/gate/probes.mjs ../../tooling/android-node-probe/bunny-ubuntu-runtime.mjs
W=/workspace/v14/v14-combined-out/guest-work; mkdir -p "$W"; PATH=/workspace/review/toolchain/jdk17/bin:$PATH bash test/gate/run.sh "$W" /workspace/review/toolchain/lib/json-20240303.jar
# V12 工具（临时副本在提交前删除）
cd /workspace/v14/qa-tools/v12/v12-combined-final
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node run-all.mjs
PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1 node run-regression.mjs
```

（V14 长稳启动命令与复跑见 11 节；`v14-soak/soak/run-arms.sh` 已启动，不重复启动。）

## 4. 最小失败用例

- **DEF-V14C-001**：`dsh-go/tooling/bunny-reliability/v14-combined/repro/DEF-V14C-001.md`（命令 + 期望/实测）。
- **DEF-V14-01**：`qa/v14-notify` 的 `fixtures/repro-def-v14-01.md` + `run-all.sh --android-only --only A15`。
- **DEF-V14T-01**：`qa/v14-transport` 的 `repro/progress-token-amplification.mjs`（V14 exit 1）。
- **DEF-V14SOAK-001**：`qa/v14-soak` 的 `tests/t02-approval-retention.mjs`（4×`retention_api_missing`）。
- 原版误报对照：`tests/upstream-display`、`tests/upstream-phone` 保留未改；适配副本结果见 05/09。

## 5. 脱敏证据（本组工具目录 `evidence/`）

`dsh-go/tooling/bunny-reliability/v14-combined/evidence/` 中保存本轮原始脱敏统计 JSON/日志（详见该目录 `INDEX.md` 与 `SHA256SUMS`）：activity/notify/refresh 的 V14 与 V13 对照、store-open/store-attribution/memfs witness、transport 适配与原版摘要、display/phone 摘要、phone-ticker JVM 日志、existing/host 摘要、MCode8 t01–t03、guest 日志、V12 复跑摘要、通知 QA 结果/基准、soak 汇总。未包含依赖、密钥、凭据或用户数据；仅合成数据与产品公开源码统计。

## 6. 提交与远端核验

最终提交/推送/还原核验记录见本目录 `CHECKPOINT.json` 的 `delivery` 字段及最终回复；仅非强推 `qa/v14-combined`，不建 PR、不合并联合分支。若远端不可推送，按约定交付增量 ZIP（含基线、完整 SHA、Git bundle、patch、测试摘要、`SHA256SUMS`）并验证还原。
