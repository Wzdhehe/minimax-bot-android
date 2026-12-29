# 10 · MCode 8：插件模块、审批测试与 Store 归因

## 1. 插件模块构建（独立副本）

按产品 `build.mjs` 从目标 SHA 构建，生成物 SHA256 见 01 第 5 节（`mobile.generated.mjs` = `0ac4b51e5d8f5d6a47998b9b22df4fd75d843d2eec6e6cfa3106b7b9ede5ffca`）。固定上游：`MiniMax-AI/minimax-code @ 83d6ef82`、`mcode-webui/minimax-code @ 78ff70e6`。未链接/提交到产品树。

## 2. V14 `run-tests.mjs`（`v14-soak` 工具，`--root=/workspace/v14/combined`）

| 文件 | 结果 | 说明 |
| --- | --- | --- |
| `t01-approval-states.mjs` | **2/2 通过** | 全状态/幂等/重启恢复；审批状态机无损坏证据 |
| `t02-approval-retention.mjs` | **0/4 失败（预期红，不计通过）** | 四项均为 `retention_api_missing`（审批历史保留期清理 API 缺失，DEF-V14SOAK-001）；不是审批状态损坏 |
| `t03-diagnostic-privacy.mjs` | **4/4 通过** | 诊断脱敏/敏感串无泄漏 |

汇总：3 文件 10 测试，6 通过 / 4 失败 / 0 跳过 / 0 取消，耗时 1,854 ms（Node 24.22.3）。t02 的失败与 t01 通过一起表明：当前产品缺少的是“保留期清理 API”，而非状态数据损坏；不把 t02 计为通过。

## 3. 原 `probe-store-open.mjs`（空库 30 次 / 带 1 个 demo 插件 30 次）

每次 open 创建新 `mobilePlugins` store、`list` 后丢弃包装器并强制两次 GC。Node v24.22.3，使用上述生成物（`0ac4b51e…`）：

| 模式 | external 前→后（Δ） | arrayBuffers Δ | heapUsed Δ | RSS Δ | 存活包装器 |
| --- | --- | ---: | ---: | ---: | --- |
| empty 30 次 | 6,331,102 → 6,724,358（**+393,256**） | +393,216 | +1,250,736 | +5,505,024 | 1/30 |
| plugin 30 次 | 6,533,718 → 7,647,870（**+1,114,152**） | +1,114,112 | +1,950,744 | +6,201,344 | 1/30 |

- 带插件 30 次 external +1,114,152 B **与主控对照值完全一致**（复现成功）。
- external 与 arrayBuffers 为两个独立字段，**不相加**：上表分别列出，arrayBuffers 是 external 的子集；下同。

## 4. 补充归因（`store-attribution-probe.mjs`）

| 场景 | 次数 | Δexternal | ΔarrayBuffers | ΔheapUsed | ΔRSS | 存活 WeakRef（关前/关后） |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| fresh-empty | 30 | +393,256 | +393,216 | +1,277,408 | +4,984,832 | 1 / 1 |
| fresh-empty | 120 | +1,572,904 | +1,572,864 | +1,618,728 | +17,104,896 | 1 / 1 |
| fresh-plugin | 30 | +1,114,152 | +1,114,112 | +1,950,368 | +9,515,008 | 1 / 1 |
| fresh-plugin | 120 | +4,522,024 | +4,522,024 | +3,007,424 | +35,635,200 | 1 / 1 |
| same-instance list | 300 | **+40** | **0** | +103,688 | +2,162,688 | 1 / 1 |
| owner-switch（binding generation） | 30 | +720,936 | +720,896 | +1,742,400 | +7,618,560 | 1 / 1 |

- **不是每次 list 泄漏**：同一实例重复 list 300 次 external 仅 +40 B、arrayBuffers 0、activeResources 保持 2。
- **不是包装对象保留**：所有场景 WeakRef 追踪数量 30/120，关闭前/后存活均为 1（最后一个/seed），增长不随存活包装器累积。
- **不是共享 SQLite 句柄未释放**：`db.close()` + 两次 GC 后 external/arrayBuffers 与关闭前相同（ΔClose 等于 ΔOpen）；activeResources 在基准与结束后均为 2。
- **不是分配器缓存/噪声**：memfs witness 的 `unlink-control` 30 次仅 +40 B external、0 arrayBuffers。
- **是随 open 次数近似线性的持续增长**：empty 30→120 约 ×4（393,256→1,572,904）；plugin 30→120 约 ×4（1,114,152→4,522,024）；双 GC 后不回落。

## 5. memfs 4.51.1 最小归因（`memfs-rm-witness.mjs`）

使用与产品相同的 2,764 字节 `code-review/SKILL.md`、memfs 4.51.1：

| 模式 | 次数 | Δexternal | ΔarrayBuffers | ΔheapUsed | ΔRSS | inode（前→后） | fileInodes / bufferBytes | retainedFileCapacity |
| --- | ---: | ---: | ---: | ---: | ---: | --- | --- | ---: |
| rm-read | 30 | **+393,256** | **+393,216** | +309,416 | +856,064 | 1 → 92 | 30 / 122,880 | 122,880 |
| unlink-control | 30 | **+40** | **0** | +244,248 | +270,336 | 1 → 62 | 0 / 0 | 0 |

- empty 30 次的 +393,256 / +393,216 与 witness `rm-read` **精确一致**（13,108.5 B/open）。
- 位置（打包后 `mobile.generated.mjs`）：`unlink`（`:2113-2123`）执行 `deleteLink` + `node.nlink--` + `deleteNode(node)`；`rmdir`（`:2220-2225`）与 `rm`（`:2226-2241`）只调用 `deleteLink(link)`，不递减 nlink、不调用 `deleteNode`，导致 `Superblock.inodes[ino]` 与文件 buffer 留在 `inodes` 表（每个文件 4096 B 容量，30 个 = 122,880 B）。
- 产品触发路径：
  1. `dsh-go/tooling/android-node-probe/bunny-preview.mjs:497` 在运行时启动时调用 `mobilePlugins()`；账号/owner binding ticket 改变时 `owner-store.mjs:56-95` 关闭旧 store 并在新 ticket 下重开（V12 soak 的 1,429 次 owner 切换即此路径）。
  2. 每次 `openStore()`（`mobile.mjs:124`）都执行 `mobile.mjs:300` `const core = await parse("builtin", builtin)`；`parse()`→`standalone()`（`mobile.mjs:33-74`）把 2,764 B 内置技能写入 memfs `/scratch/import-*/input/SKILL.md`，并在 `finally`（`:72`）调用 `fs.rm(root, {recursive:true, force:true})` → inode 保留。
  3. 持久化插件存在于 SQLite 时，`mobile.mjs:336` 每次 open 还会 `parse(state.kind,…)` 重新解包插件 ZIP，经 `archive.mjs:82-198` 在 memfs `/scratch/.read-*` 写入后 `rm(dir)`（`:198`）→ 额外 inode/buffer。这解释了 plugin 模式比 empty 每次多约 24 KB。

## 6. 根因结论与边界

- **DEF-V14C-001（建议 P2）**：打包的 memfs 4.51.1 `Superblock.rm()/rmdir()` 未释放 inode 与 buffer，导致每次插件 store 重开/owner 切换持续累积外部内存；外部内存增长随 open 次数线性、关闭 DB 不释放、无包装对象残留。V14 未修改 `bunny-plugins` 源码，因此这是 V13/V12 已存在问题的**根因定位**，不是 V14 新回归。
- **真实用户触发路径**：Android Preview 运行期间切换账号/owner（触发 owner store 重开）或运行时重启；每次约 13 KB（无持久化插件）到约 37 KB（含一个 demo 插件）；120 次 open ≈ 4.52 MB external/arrayBuffers（主机 Node 实测）。V12 66 分钟 soak 的 +17.45 MiB 与此机制吻合。严重度建议 P2：不损坏数据、无立即崩溃，但长期多账号切换/重启会无界增长，需真机验证实际频率与内存上限。
- **未证实部分**：未在 Android 设备上测实际增长；插件模式每次多出的 ~24 KB 归因到「持久化插件重新解包 + `rm`」有源码路径支持，但未单独构建插件 ZIP 的 memfs witness（空库路径已精确匹配 witness）。**不把主机 Node 结果当作 Android 运行时结论。**
