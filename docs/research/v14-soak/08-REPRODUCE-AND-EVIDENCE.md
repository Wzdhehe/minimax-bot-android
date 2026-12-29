# 08 复跑命令、证据索引与交付检查

## 固定环境

| 项 | 值 |
| --- | --- |
| 基线 | `fix/v13-combined @ 20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff` |
| 独立分支/工作树 | `qa/v14-soak` / `/workspace/v14/soak` |
| 主 Node | v24.22.3（`/workspace/v14/node24/bin/node`） |
| 对照 Node | v22.19.0 |
| V12 独立参考 | `qa/v12-combined-final @ e0d2a038d575e0e8ae8d1344b3553fdc27fc0918` → `/workspace/v14/v12-ref`（只读归档，未合入） |
| 官方 pin 源码 | `MiniMax-AI/minimax-code@83d6ef829e74471eef2ab0adfac9fad361c71967` → `/workspace/v14/official-src` |
| 独立插件构建 | `/workspace/v14/plugin-build/mobile.generated.mjs`，sha256 `0ac4b51e5d8f5d6a47998b9b22df4fd75d843d2eec6e6cfa3106b7b9ede5ffca` |

所有命令都可指定任意产品根目录（`--root` 或 `PRODUCT_ROOT`）；V14 集成后把
`ROOT` 换成 V14 worktree 即可复测同一套用例，不需改断言。

## 安装与构建前置（不改锁文件）

```bash
cd "$ROOT/dsh-go/tooling/mobile-runtime-bundle"
npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmmirror.com
cd "$ROOT/dsh-go/tooling/bunny-plugins"
npm ci --ignore-scripts --no-audit --no-fund --registry=https://registry.npmmirror.com

# Node 24.22.3（本环境从阿里云镜像取得）
mkdir -p /workspace/v14/node24 && cd /workspace/v14/node24
curl -fsSL https://npmmirror.com/mirrors/node/v24.22.3/node-v24.22.3-linux-x64.tar.xz -o node.tar.xz
tar -xf node.tar.xz --strip-components=1 && ./bin/node -v

# 固定官方源码（GitHub 匿名 HTTPS）与独立插件构建
mkdir -p /workspace/v14/official-src && cd /workspace/v14/official-src
git init -q && git fetch --depth 1 https://github.com/MiniMax-AI/minimax-code.git \
  83d6ef829e74471eef2ab0adfac9fad361c71967 && git checkout -q FETCH_HEAD
# 独立副本 /workspace/v14/plugin-build 中复制 bunny-plugins/build.mjs 并省略 mcode-webui
# 账号段（拉取连续 TLS 失败）；OFFICIAL=/workspace/v14/official-src node build.mjs
```

`node_modules` 在 .gitignore 内，不入库；生成物只在独立目录，运行插件用例时临时符号链接、
结束后删除；未修改产品 pin、锁文件、源码或既有断言。

## 测试与基准命令

```bash
TOOL="$ROOT/dsh-go/tooling/bunny-reliability/v14-soak"
export PATH=/workspace/v14/node24/bin:$PATH NODE_NO_WARNINGS=1

# 1) V13 文档宿主 Node 全套（51 文件；需要插件生成物时加 --generated-dir）
node "$TOOL/run-v13-host.mjs" --root="$ROOT" --out="$TOOL/out/v13-host-node24" \
  --generated-dir=/workspace/v14/plugin-build
# Node 22 对照：PATH 换成 Node 22.19.0，out 换 v13-host

# 2) 既有专项（9 套件；可选 --generated-dir 以复跑 plugins-v13）
node "$TOOL/run-existing.mjs" --root="$ROOT" --out="$TOOL/out/existing-node24" \
  --generated-dir=/workspace/v14/plugin-build

# 3) 本轮独立用例（t01/t02/t03）
node "$TOOL/run-tests.mjs" --root="$ROOT" --out="$TOOL/out/tests-node24"

# 4) 预热 1 次 + 5 次短基准（8 s/次，3 s 采样，强制 GC）
node "$TOOL/bench/compare.mjs" --root="$ROOT" --out="$TOOL/out/bench-node24" \
  --duration=8 --reps=5 --interval=3 --max-rate=9

# 5) 三臂 92 分钟真实墙钟 soak（bounded/no-cleanup/empty；分段 900 s，15 s 采样）
ROOT="$ROOT" OUT="$TOOL/out/soak-v13" TOTAL=5520 SEGMENT=900 INTERVAL=15 MAX_RATE=9 \
  bash "$TOOL/soak/run-arms.sh"

# 6) 汇总统计与脱敏证据
node "$TOOL/soak/analyze.mjs" --out="$TOOL/out/soak-v13" --tags=bounded,no-cleanup,empty
node "$TOOL/soak/report.mjs" --analysis="$TOOL/out/soak-v13/soak-analysis.json"
node "$TOOL/collect-evidence.mjs" --root="$ROOT" --out="$TOOL/out" \
  --generated-file=/workspace/v14/plugin-build/mobile.generated.mjs
node "$TOOL/verify-evidence.mjs" --root="$ROOT" \
  --baseline=20d96ca64aa8ca8a4fd682a57f51eddc9b58c2ff
```

插件探针（仅在独立构建生成物可用时）：

```bash
# 短探针：1 次预热 + 5 次 8 s 强制 GC + 1 次预热 + 3 次 15 s 无主动 GC
node "$TOOL/soak/probe-plugin.mjs" --root="$ROOT" \
  --generated=/workspace/v14/plugin-build/mobile.generated.mjs --out="$TOOL/out/plugin-probe-node24"
# 长探针：10 min 无主动 GC，结束时两次 global.gc() 区分延迟 GC 与保留内存
node "$TOOL/soak/probe-plugin.mjs" --root="$ROOT" \
  --generated=/workspace/v14/plugin-build/mobile.generated.mjs \
  --out="$TOOL/out/plugin-probe-long-node24" --long-duration=600 --long-only
# DEF-V14SOAK-002 最小复现：30 次 store 重开（空库/带插件），每次丢弃并强制两次 GC
node "$TOOL/soak/probe-store-open.mjs" --root="$ROOT" \
  --generated=/workspace/v14/plugin-build/mobile.generated.mjs --out="$TOOL/out/plugin-store-open-node24"
```

## 证据目录（`docs/research/v14-soak/evidence/`）

`collect-evidence.mjs` 生成并脱敏校验：

| 文件 | 内容 |
| --- | --- |
| `environment.txt` | 基线 SHA、Node 主/对照版本、内核、CPU、生成物 SHA |
| `v13-host-node24-summary.json/.tap` | 51 文件 606 用例 TAP 与摘要 |
| `v13-host-node22-summary.json/.tap` | Node 22 对照（600 通过、6 cancelled） |
| `existing-node24-summary.json`、`existing-node24-tap/` | 9 套件 81 用例 TAP |
| `tests-node24-summary.json`、`tests-node24-tap/` | t01/t02/t03 TAP（t02 为预期红测） |
| `bench-node24-summary.json`、`bench-node22-summary.json` | 5 次重复中位/范围/保留行 |
| `plugin-probe-node24-summary.json`、`plugin-probe-node22-summary.json` | 短探针 JSON |
| `plugin-probe-long-node24-summary.json`、`plugin-probe-long-node22-summary.json` | 10 分钟无 GC 长探针（如执行） |
| `plugin-store-open-node24-summary.json`、`plugin-store-open-node22-summary.json` | DEF-V14SOAK-002：30 次 store 重开（空库/带插件）external/RSS/WeakRef |
| `soak-analysis.json` | 三臂时间序列/GC/资源/审批/SQLite 汇总 |
| `soak/<tag>-status.json`、`soak/<tag>-segNNN.json` | 每臂进度与 7 段摘要（新进程/重启恢复） |
| `soak/<tag>-samples.jsonl.gz` | 每臂全部 15 s 样本（gzip，脱敏扫描解压后执行） |
| `verification.json` | `verify-evidence.mjs` 校验结果（JSON 可解析、无合成敏感串、工作树仅本组新增） |

说明：`verification.json` 是本轮新增的 QA 文件，生成在 evidence 目录内，不会影响产品源码；
所有 TAP/JSON/samples 只含合成请求 ID、合成敏感串的 *已脱敏* 结果与数值，不含真实账号、密钥或用户数据。
`out/` 中的 SQLite 与原始样本不进提交，只在工作目录保留供复核；交付 ZIP 仅含本组文档/工具/脱敏证据。
