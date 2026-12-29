// SPDX-License-Identifier: AGPL-3.0-only
import {createChecks} from '../lib/checks.mjs';
import {readRel, lineOf, linesContaining, MODULE_PATHS, officialMeta} from '../lib/source.mjs';

export default {
  id: 'static-entry-official',
  title: '静态核对 Preview 实际接线与官方 report.service 固定 SHA 锚点',
  async run(ctx) {
    const {root, officialRoot} = ctx;
    const c = createChecks();
    const preview = readRel(root, MODULE_PATHS.preview);
    const wake = readRel(root, MODULE_PATHS.chiefWake);
    const runtime = readRel(root, MODULE_PATHS.wakeRuntime);
    const reports = readRel(root, MODULE_PATHS.reports);
    const handoff = readRel(root, 'docs/HANDOFF.md');

    const anchors = {
      previewBusy: {pattern: 'current || saving || pendingTaskWrites || !enabled()', line: lineOf(preview, 'current || saving || pendingTaskWrites || !enabled()')},
      previewReportsHandler: {pattern: 'reports:()=>chiefWake.drain()', line: lineOf(preview, 'reports:()=>chiefWake.drain()')},
      previewRequestWake: {pattern: "requestWake:()=>wakes.request('reports',2000)", line: lineOf(preview, "requestWake:()=>wakes.request('reports',2000)")},
      previewReady: {pattern: '!closed && !current && !saving && !pendingTaskWrites && enabled() && meter.allowed("wake")', line: lineOf(preview, '!closed && !current && !saving && !pendingTaskWrites && enabled() && meter.allowed("wake")')},
      previewOnTaskEnded: {pattern: 'completeSession(payload.sessionId,taskReportKey', line: lineOf(preview, 'completeSession(payload.sessionId,taskReportKey')},
      previewDeliver: {pattern: 'return taskReports ? taskReports.deliver(payload) : false', line: lineOf(preview, 'return taskReports ? taskReports.deliver(payload) : false')},
      chiefTrigger: {pattern: "new.state IN ('completed','failed')", line: lineOf(wake, "new.state IN ('completed','failed')")},
      chiefScheduleTimer: {pattern: 'wakes.request(\'reports\',2000)', line: lineOf(preview, "requestWake:()=>wakes.request('reports',2000)")},
      chiefNoRequestTimer: {pattern: 'timer=setTimeout(()=>{ timer=null; drain()', line: lineOf(wake, 'timer=setTimeout(()=>{ timer=null; drain()')},
      wakeBusyRetry: {pattern: "due.set(kind,monotonic()+500)", line: lineOf(runtime, "due.set(kind,monotonic()+500)")},
      legacyCap: {pattern: 'starts.length >= 3', line: lineOf(reports, 'starts.length >= 3')},
      handoffNoCreateReportWake: {pattern: 'Preview 不再启动 createReportWake', line: lineOf(handoff, 'Preview 不再启动 createReportWake')},
      previewCreateReportWakeRefs: linesContaining(preview, /createReportWake/),
    };
    for (const key of ['previewBusy','previewReportsHandler','previewRequestWake','previewReady',
      'previewOnTaskEnded','previewDeliver','chiefTrigger','chiefNoRequestTimer','wakeBusyRetry','legacyCap',
      'handoffNoCreateReportWake']) {
      c.check('anchor.' + key, anchors[key].line !== null, 'present', anchors[key].line ?? 'missing', anchors[key]);
    }
    c.check('preview-does-not-call-legacy-createReportWake', anchors.previewCreateReportWakeRefs.length === 0,
      '0 references in bunny-preview.mjs', anchors.previewCreateReportWakeRefs.length);

    const off = officialMeta(officialRoot);
    const offPath = 'packages/local-runtime-v2/src/service/assignment/orchestration/report.service.ts';
    let official = {meta: off, anchors: {}};
    if (off.available) {
      const service = readRel(officialRoot, offPath);
      const serviceLines = service.split('\n');
      const stateLine = serviceLines.findIndex((x) => x.includes('REPORTED_ROUND_STATES')) + 1;
      official.anchors = {
        reportServiceSha: ctx.officialFileSha,
        reportedStates: {line: stateLine, context: serviceLines.slice(stateLine - 1, stateLine + 4).join('\n')},
        rollingWindow: {line: lineOf(service, 'while (batch.deliveries.length'), context: serviceLines.slice(lineOf(service, 'private schedule(') - 1, lineOf(service, 'private schedule(') + 15).join('\n')},
        threePerMinute: linesContaining(service, /deliveries\.length >= 3|60_000/),
        busyHold: {line: lineOf(service, "if (targetSession.status === 'started') return;")},
        staleDrop: {line: lineOf(service, 'supersededByNewerTurn'), eventLine: lineOf(service, 'task.report_dropped')},
        readyRecovery: {line: lineOf(service, 'async ready(): Promise<void>')},
      };
      c.check('official.sha-pinned', off.headMatches, OFFICIAL_SHA_FOR_CHECK, off.head);
      c.check('official.states-include-stopped', official.anchors.reportedStates.line > 0 && official.anchors.reportedStates.context.includes("'stopped'"),
        true, official.anchors.reportedStates.line > 0);
      c.check('official.three-per-rolling-minute', official.anchors.threePerMinute.some((x) => x.text.includes('>= 3')),
        true, official.anchors.threePerMinute.length);
      c.check('official.busy-hold', official.anchors.busyHold.line !== null, true, official.anchors.busyHold.line);
      c.check('official.stale-drop-audit', official.anchors.staleDrop.line !== null && official.anchors.staleDrop.eventLine !== null,
        true, official.anchors.staleDrop);
    }
    const localFacts = {
      triggerStates: ['completed','failed'],
      legacyThreePerMinutePresentInUnusedHelper: anchors.legacyCap.line !== null,
      previewUsesLegacyHelper: anchors.previewCreateReportWakeRefs.length > 0,
    };
    return {
      status: c.status(), checks: c.checks,
      evidence: {anchors, official, localFacts},
    };
  },
};
const OFFICIAL_SHA_FOR_CHECK = '83d6ef829e74471eef2ab0adfac9fad361c71967';
