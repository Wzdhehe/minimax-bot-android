# Bunny 会话与记忆对齐记录

移动端基线为 8ceaff13b62a3478d4a8ef70c9e1cb50f47e6439。对照 [MiniMax-AI/minimax-code](https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967/packages) 的开源实现。本次没有升级移动端锁定的上游依赖。

## 已改动与复现

- 主聊收件箱。旧路径读取 20 条普通报告，提示词最多放 5 条，还会受总长度限制。曾在数据库夹具中复现只展示 5 条却清空 20 条待投递标记。现在只确认实际选入的键，剩余报告留待后续轮次。该确认表示进入成功请求，不代表用户阅读。
- 主聊历史。将同一空间、符合宿主 followup UUID 和轮次标识的主动回复作为独立助手消息恢复。普通孤立回复仍排除，不生成虚假的用户请求。
- 任务上下文。预算预估按会话使用主聊或工作模型的提示和工具，不为任务扣除主聊私有记忆。实际请求仍需最终预算检查。轮内多次压缩保留最多 32 个近期工具索引，正文分页权限限当前轮。
- 子助手。原来完成的调用仍占任务名额。改为限制每个父级运行及排队数，完成和失败释放，下一次派发重读设置。主聊临时助手按当前轮管理。新库默认 4，尊重旧设置和禁用。并发限制不限制累计调用费用。仍禁止递归。界面保留短预览，父级可读最多 32768 字符的脱敏结果，超限保留尾部并标识截断，长结果可按页读取。
- 记忆。英文阅读喜好与中文回复要求分开。已确认且启用的长期记忆按新到旧注入，超出 5000 token 时移出最旧项，原记录保留。短文本用 UTF-8 字节数作安全上界，大文本使用 o200k，加载失败保守按字节裁剪。删除或替换长期偏好时原子记录归一化指纹以压制重复推荐，允许主动重新保存。指纹只供本地比对，不能识别所有同义改写。删除记忆不会清除历史原文或历史摘要。

## 与官方仍有的差异

下列路径相对官方 packages 目录。

1. agent-tools/src/desktop/builtin-defs.ts 和 config/src/subagent-config.ts。官方子会话有独立历史、追加和读取输出的操作。移动端主聊 explore 与 verifier 是临时只读助手，任务子助手保留诊断记录，尚无完整的跨轮 task_append 和 task_output。后续需验证父级归属、取消以及进程恢复。
2. harness/src/compaction/algorithm 下的 compact-context.ts 和 history-reduction.ts。官方按完整工具交互压缩并维护模型检查点。移动端仍采用历史轮次、摘要和派生记录，轮内索引不能恢复完整执行过程。长任务跨重启的语义连续性需进一步对齐。
3. local-runtime-v2/src/service/bunny/memory 下的 format.ts、session-source.ts、triggers.ts 和 memory.service.ts。官方有每日记录、遗忘记录和模型提取整理，还会选取被派发任务中的用户追问及相邻助手上下文。移动端保留默认关闭、用户确认、SQLite 和本地主聊规则，尚未实现任务追问提取、模型定期整理或同义纠正。工作记录与长期偏好分开，任务和子助手不直接读取主聊记忆。
4. 同目录的 bunny/space-tidy.service.ts 采用模型整理。移动端项目简报仍以条目去重为主。引入语义整理前要覆盖跨项目隔离、用户删除与撤销、离线失败和额外调用费用。

## 验证边界

Node 联合测试 373 项通过。仓库根目录下使用 Bash 复跑，依赖需按项目工具链准备。

```bash
m=dsh-go/tooling/android-node-probe
h=dsh-go/runtime/minimax-bot-host
node --test --test-concurrency=4 $m/test-bunny-{autonomy,chief-mobile,continuity,attachments,authorized-files,browser,chief,context-safety,context-usage,context,coordinator,harness,local-files,model-budget,model-media,overwrite,permission-decisions,permission,phone,preview-ask,run-code,timeline,tools}.mjs $h/bunny-*.test.mjs
```

Linux Preview 使用模拟模型和本地桥接，通过 test-bunny-preview.py，覆盖强杀恢复、任务暂停继续、主聊回访、复核结案、记忆确认与重启。结案成功夹具改成复述可直接核对的 ALPHA，另一任务仍要求来源并退回补充。test-bunny-chief-mobile.mjs 单独验证仅写网站名且没有实际读取证据时不得通过。产品复核规则未放宽。

已重新生成中英文资源。Linux 打包的 runtime.mjs 约 6.4 MiB，包含分词器，不能据此推算 APK 增量或设备常驻内存。未运行 Flutter 组件测试、APK 构建、Android 真机或付费模型。合并后建议用长中文记忆、超长子任务结论和多批任务报告测试重启与实际内存。
