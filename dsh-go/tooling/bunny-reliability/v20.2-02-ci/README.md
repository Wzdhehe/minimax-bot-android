<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# V20.2 02-ci 独立验收工具

本目录是 `qa/v20.2-02-ci` 的只读验收夹具，对应报告在 `docs/research/v20.2-02-ci/README.md`。它只读取固定基线的 `.github/workflows/bunny-release.yml`、`.github/bunny-release/` 与产品 Gradle 源码，不修改产品、旧断言、CI、签名脚本或仓库配置，不触发 GitHub Actions，不使用正式密钥或付费服务。

## 文件

- `check_ci_controls.py`：标准库只读检查。
  - 默认离线：静态审核 workflow 隔离/权限/附件保留/固定 action SHA，以及 `release.py` 的 `identity/current/version/manifest/credentials/signed_cert/payload/init-key` 边界；其中清单/载荷/凭据/版本等为合成用例。
  - `--live`：只发公开 GitHub REST GET，快照 main 保护、rulesets、release/bunny、environments、main 上的 workflow/control、固定 Node blob 与 artifact 到期时间，并汇总首次出包阻塞项。不执行写请求，不需要也不读取任何 token。
  - `--out <path>`：将结果写成 JSON（含 PASS/FAIL/INFO/BLOCKED 分类）。
- `signing_fixture_probe.py`：真实工具合成签名夹具（可选）。
  - 需要环境已有 `keytool`、`openssl`、`FIXTURE_BUILD_TOOLS`（含 `aapt2/zipalign/apksigner`）和 `FIXTURE_ANDROID_JAR`。
  - 只在临时目录创建 1 天有效的 RSA-2048 一次性测试证书和一个仅含清单的合成 APK；调用真实 `.github/bunny-release/release.py sign` CLI，覆盖正例与 8 个负例（错误证书指纹、`CN=Android Debug`、历史 debug 指纹、缺失/相等 floor、`RUNNER_DEBUG=1`、坏 Base64 脱敏、缺失 keystore）。
  - 临时文件退出即删除；不写任何二进制到仓库，不连接 GitHub。

## 运行

```bash
# 离线策略检查
python3 -B dsh-go/tooling/bunny-reliability/v20.2-02-ci/check_ci_controls.py

# 离线 + 公开 GitHub 状态快照
python3 -B dsh-go/tooling/bunny-reliability/v20.2-02-ci/check_ci_controls.py --live \
  --out docs/research/v20.2-02-ci/evidence/ci-controls-check.json

# 真实工具合成签名夹具
PATH=/path/to/jdk/bin:$PATH \
FIXTURE_BUILD_TOOLS=/path/to/android-sdk/build-tools/36.0.0 \
FIXTURE_ANDROID_JAR=/path/to/android-sdk/platforms/android-36/android.jar \
TMPDIR=/path/to/empty-temp \
python3 -B dsh-go/tooling/bunny-reliability/v20.2-02-ci/signing_fixture_probe.py \
  --out docs/research/v20.2-02-ci/evidence/signing-fixture-probe.json
```

## 边界

- 所有 PASS 仅代表静态源码/文档检查、合成策略用例或合成签名夹具，不代表真实 Release APK、真实 Gradle/Flutter/R8、正式签名或真机通过。
- 未测试真实镜像 blob/artifact 下载（无凭据且不触发/下载 Actions）；Node artifact 到期状态由公开 REST 元数据实测。
- 不包含任何私钥、密码、token、证书二进制或 APK；夹具证书仅在运行时临时生成并清理。
