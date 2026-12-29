// SPDX-License-Identifier: AGPL-3.0-only
export const officialRuntimeScenario = {
  id: 'official-runtime-execution',
  title: '官方运行时执行对照（固定 SHA 只读）',
  async run() {
    return {
      status: 'BLOCKED',
      checks: [],
      evidence: {
        reason: '官方仓库仅本地只读快照；缺少官方 TypeScript 构建产物/node_modules，未启动官方运行时；官方结论均为固定 SHA 静态源码证据（report.service.ts）。',
        executed: ['static-source-anchors'],
        notExecuted: ['official TypeScript tests/runtime'],
      },
    };
  },
};
export const androidDeviceScenario = {
  id: 'android-arm64-device',
  title: 'Android ARM64 BUNNY_PREVIEW=true 真机/打包验证',
  async run() {
    return {
      status: 'NOT_RUN',
      checks: [],
      evidence: {
        reason: '当前沙箱无 Android SDK/Gradle/设备/真实模型账号；仅以 Node 宿主执行 Preview 实际使用的 bunny-preview/chief-wake/wake-runtime/task-reports/schedules 产品模块（合成 SQLite 与脚本模型）。',
        executed: ['Node host real product modules', 'virtual clock', 'synthetic SQLite'],
        notExecuted: ['Android ARM64 build/APK', 'real WebView/Flutter UI', 'device background/Doze/battery', 'real account/paid model', 'real push/notification'],
      },
    };
  },
};
