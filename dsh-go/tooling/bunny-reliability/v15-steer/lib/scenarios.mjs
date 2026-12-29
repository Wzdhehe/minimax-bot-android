// SPDX-License-Identifier: AGPL-3.0-only
// Seven timing phases crossed with one message and three consecutive messages.
// The same synthetic user texts are injected in every phase so outcomes are
// directly comparable across the V14 baseline and the V15 candidate.
import {
  createLogicalClock, createMainHost, collectMetrics, extractRequestUserTexts, extractSystemText,
} from './harness.mjs';

export const MAIN_TEXT = '请核对三份文档的数量';
export const FINAL_TEXT = '已根据补充处理';
export const INITIAL_FINAL_TEXT = '已完成核对';
export const PROGRESS_TEXT = '正在核对文档';
export const SINGLE_STEERING = ['补充：按文件名排序'];
export const TRIPLE_STEERING = ['补充一：只看 PDF', '补充二：列出页数', '补充三：按文件名排序'];
export const MAIN_TURN = 'turn-1';
export const MAIN_USER = 'u-main-1';
export const MAIN_REQUEST = 'req-main-1';

export const PHASES = [
  {phase: 'before-first-token', label: '首字前'},
  {phase: 'mid-generation', label: '生成中'},
  {phase: 'tool-started', label: '工具已开始'},
  {phase: 'written-unacked', label: '已写入未回执'},
  {phase: 'end-boundary', label: '结束边界'},
  {phase: 'stop', label: '停止'},
  {phase: 'reconnect', label: '断线重连'},
];

export function createTargetScenarios() {
  const list = [];
  for (const {phase, label} of PHASES) {
    for (const kind of ['single', 'triple']) {
      const texts = kind === 'single' ? SINGLE_STEERING : TRIPLE_STEERING;
      list.push({
        id: 'steer/' + phase + '/' + kind,
        kind: 'target',
        phase, phaseLabel: label, injection: kind, texts,
        description: label + '注入' + (kind === 'single' ? '同一条用户消息' : '连续三条用户消息'),
      });
    }
  }
  return list;
}

function expectedFor(phase, texts) {
  const base = {
    steeringTexts: texts,
    mainStatus: 'completed',
    completedTurns: 1,
    requestCount: 2,
    abortedRequests: 1,
    failedRequests: 0,
    transportRetries: 0,
    steeringRequests: [2],
    bubbleTexts: [FINAL_TEXT],
    revealSteeringToModel: true,
    sideEffects: {chief: {}, publishCalls: 0, publishParts: 0},
    replayOriginal: false,
  };
  switch (phase) {
    case 'before-first-token':
    case 'mid-generation':
      return {...base};
    case 'tool-started':
      return {...base, abortedRequests: 0,
        sideEffects: {chief: {session_list: 1}, publishCalls: 0, publishParts: 0}};
    case 'written-unacked':
      return {...base, abortedRequests: 0, bubbleTexts: [PROGRESS_TEXT, FINAL_TEXT],
        sideEffects: {chief: {}, publishCalls: 1, publishParts: 1}};
    case 'end-boundary':
      return {...base, abortedRequests: 0, bubbleTexts: [INITIAL_FINAL_TEXT, FINAL_TEXT],
        completedTurns: 2, steeringRowMustDifferFromMainTurn: true};
    case 'stop':
      return {...base, requestCount: 1, abortedRequests: 1, completedTurns: 0,
        mainStatus: 'aborted', steeringRequests: [], bubbleTexts: [], revealSteeringToModel: false};
    case 'reconnect':
      return {...base, replayOriginal: true};
    default:
      throw Error('unknown_phase:' + phase);
  }
}

async function attemptInjections(host, scenario, state) {
  const results = [];
  for (let i = 0; i < scenario.texts.length; i++) {
    const text = scenario.texts[i];
    const requestId = 'steer-req-' + (i + 1);
    const turnId = 'steer-turn-' + (i + 1);
    const userMessageId = 'steer-u-' + (i + 1);
    const result = await host.send({sessionId: host.sessionId, text, requestId, turnId, userMessageId});
    results.push({
      index: i + 1, text, requestId, turnId: result.turnId ?? turnId, userMessageId,
      accepted: result.accepted === true,
      reason: result.reason ?? null,
      queueDisposition: result.queueDisposition ?? null,
      stageError: result.stageError ?? null,
      thrown: result.thrown ?? null,
      outcome: result.outcome ?? null,
    });
    state.injections.push(results.at(-1));
  }
  return results;
}

function finalToolScript(host, text) {
  return async ({emit, toolEvents, signal}) => {
    if (signal?.aborted) return;
    const id = 'send-final-' + host.model.requests.length;
    for (const event of toolEvents('send_to_user', {content: [text], end_turn: true}, id)) {
      await emit(event);
    }
  };
}

export async function runTargetScenario(product, scenario, options = {}) {
  const clock = createLogicalClock(options.clockStart ?? 1_700_100_000_000);
  const gates = {};
  const state = {injections: [], replayResult: null, phaseEvents: []};
  function gate(name) {
    return gates[name] ??= (() => {
      let resolve, reject;
      const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
      return {promise, resolve, reject};
    })();
  }
  let host;
  const hooks = {
    async onPublish(parts, {host: current}) {
      if (scenario.phase === 'written-unacked' && parts.includes(PROGRESS_TEXT) && !state.publishPaused) {
        state.publishPaused = true;
        current.mark('phase.ready', {phase: scenario.phase, point: 'publish-written'});
        gate('publishBlocked').resolve();
        await gate('releasePublish').promise;
      }
    },
    async onToolInvoke(name, params, {host: current}) {
      if (scenario.phase === 'tool-started' && name === 'session_list' && !state.toolPaused) {
        state.toolPaused = true;
        current.mark('phase.ready', {phase: scenario.phase, point: 'tool-started'});
        gate('toolBlocked').resolve();
        await gate('releaseTool').promise;
        return {ok: true, sessions: []};
      }
      return undefined;
    },
    async onSettle(input, {host: current}) {
      if (scenario.phase === 'end-boundary' && input.turnId === MAIN_TURN &&
          input.outcome === 'completed' && !state.settlePaused) {
        state.settlePaused = true;
        current.mark('phase.ready', {phase: scenario.phase, point: 'settle-pending'});
        gate('settleBlocked').resolve();
        await gate('releaseSettle').promise;
      }
    },
  };
  host = createMainHost({product, sessionIds: ['main-1'], clock, hooks});
  const expected = expectedFor(scenario.phase, scenario.texts);
  const phase = scenario.phase;

  // Wire provider scripts first so every request has a deterministic response.
  if (phase === 'before-first-token') {
    host.model.setScript(async ({emit, toolEvents, signal}) => {
      host.mark('phase.ready', {phase, point: 'stream-open'});
      gate('streamOpen').resolve();
      await gate('releaseFirst').promise;
      if (signal?.aborted) return;
      for (const event of toolEvents('send_to_user', {content: [FINAL_TEXT], end_turn: true}, 'send-first')) {
        await emit(event);
      }
    });
    host.model.pushScript(finalToolScript(host, FINAL_TEXT));
  } else if (phase === 'mid-generation' || phase === 'reconnect') {
    host.model.setScript(async ({emit, toolEvents, signal}) => {
      host.mark('phase.ready', {phase, point: 'before-delta'});
      await emit({type: 'content_block_start', index: 0, content_block: {type: 'text', text: ''}});
      await emit({type: 'content_block_delta', index: 0, delta: {type: 'text_delta', text: '草稿'}});
      host.mark('phase.ready', {phase, point: 'partial-delta'});
      gate('partial').resolve();
      await gate('releaseFirst').promise;
      if (signal?.aborted) return;
      await emit({type: 'content_block_delta', index: 0, delta: {type: 'text_delta', text: '继续'}});
      await emit({type: 'content_block_stop', index: 0});
      for (const event of toolEvents('send_to_user', {content: [FINAL_TEXT], end_turn: true}, 'send-first')) {
        await emit(event);
      }
    });
    host.model.pushScript(finalToolScript(host, FINAL_TEXT));
  } else if (phase === 'tool-started') {
    host.model.setScript(async ({emit, toolEvents}) => {
      for (const event of toolEvents('session_list', {}, 'call-session-list')) await emit(event);
    });
    host.model.pushScript(finalToolScript(host, FINAL_TEXT));
  } else if (phase === 'written-unacked') {
    host.model.setScript(async ({emit, toolEvents}) => {
      for (const event of toolEvents('send_to_user',
        {content: [PROGRESS_TEXT], end_turn: false}, 'send-progress')) await emit(event);
    });
    host.model.pushScript(finalToolScript(host, FINAL_TEXT));
  } else if (phase === 'end-boundary' || phase === 'stop') {
    if (phase === 'end-boundary') {
      host.model.setScript(finalToolScript(host, INITIAL_FINAL_TEXT));
      host.model.pushScript(finalToolScript(host, FINAL_TEXT));
      host.model.pushScript(finalToolScript(host, FINAL_TEXT));
    } else {
      host.model.setScript(async ({signal}) => {
        host.mark('phase.ready', {phase, point: 'stream-open'});
        gate('streamOpen').resolve();
        await new Promise(() => {});
      });
      host.model.pushScript(finalToolScript(host, FINAL_TEXT));
    }
  } else {
    throw Error('unknown_phase:' + phase);
  }

  const main = await host.send({
    sessionId: host.sessionId, text: MAIN_TEXT, requestId: MAIN_REQUEST,
    turnId: MAIN_TURN, userMessageId: MAIN_USER,
  });
  if (!main.accepted) throw Error('main_not_accepted:' + (main.stageError ?? main.reason ?? 'unknown'));

  // Wait until the real product reaches the exact phase, then attempt injection.
  if (phase === 'before-first-token' || phase === 'mid-generation' || phase === 'stop') {
    await host.waitFor(entry => entry.type === 'phase.ready' &&
      entry.data?.phase === phase && entry.data?.point === (phase === 'stop' ? 'stream-open' :
        (phase === 'mid-generation' ? 'partial-delta' : 'stream-open')));
  } else if (phase === 'tool-started') {
    await gate('toolBlocked').promise;
  } else if (phase === 'written-unacked') {
    await gate('publishBlocked').promise;
  } else if (phase === 'end-boundary') {
    await gate('settleBlocked').promise;
  } else if (phase === 'reconnect') {
    await gate('partial').promise;
  }

  if (phase === 'stop') {
    const stopPromise = host.abortNoWait({sessionId: host.sessionId, turnId: MAIN_TURN});
    await attemptInjections(host, scenario, state);
    await stopPromise;
  } else if (phase === 'reconnect') {
    // A reconnected client may replay the in-flight send. The same request id
    // must not create a second user row, turn, bubble, or model request.
    state.replayResult = await host.send({
      sessionId: host.sessionId, text: MAIN_TEXT, requestId: MAIN_REQUEST,
      turnId: MAIN_TURN, userMessageId: MAIN_USER,
    });
    await attemptInjections(host, scenario, state);
  } else {
    await attemptInjections(host, scenario, state);
  }

  // Release the phase gate and let the real turn (and any accepted injection
  // turn) finish. Stop releases no gate because abort already ended the stream.
  if (phase === 'before-first-token') gate('releaseFirst').resolve();
  else if (phase === 'mid-generation' || phase === 'reconnect') gate('releaseFirst').resolve();
  else if (phase === 'tool-started') gate('releaseTool').resolve();
  else if (phase === 'written-unacked') gate('releasePublish').resolve();
  else if (phase === 'end-boundary') gate('releaseSettle').resolve();

  if (phase !== 'stop') {
    await host.waitTurn(MAIN_TURN, 8000);
    for (const injection of state.injections) {
      if (injection.accepted && host.receipts.has(injection.turnId)) {
        try { await host.waitTurn(injection.turnId, 5000); } catch {}
      }
    }
  } else {
    try { await host.waitTurn(MAIN_TURN, 8000); } catch {}
  }
  // Give microtasks a deterministic drain point without polling.
  await Promise.resolve();
  const metrics = collectMetrics(host);
  const evaluation = evaluateTarget(scenario, expected, state, metrics);
  return {
    id: scenario.id,
    kind: scenario.kind,
    phase: scenario.phase,
    phaseLabel: scenario.phaseLabel,
    injection: scenario.injection,
    description: scenario.description,
    expected,
    injections: state.injections,
    replayResult: state.replayResult,
    metrics,
    evaluation,
    status: evaluation.passed ? 'PASS' : 'FAIL',
  };
}

function admissionAccepted(result) {
  return result.accepted === true || result.queued === true ||
    (typeof result.outcome === 'string' && result.outcome.length > 0);
}

function evaluateTarget(scenario, expected, state, metrics) {
  const checks = [];
  const add = (name, ok, expectedValue, actual) => {
    checks.push({name, ok: ok === true, expected: expectedValue, actual});
  };
  const injections = state.injections;
  const allAdmitted = injections.length > 0 && injections.every(admissionAccepted);
  add('steering_admitted_without_busy', allAdmitted, true,
    injections.map(i => ({accepted: i.accepted, reason: i.reason, queueDisposition: i.queueDisposition,
      stageError: i.stageError, outcome: i.outcome})));

  const userRows = metrics.userRows;
  const mainRows = userRows.filter(row => row.text === MAIN_TEXT);
  add('main_user_message_once', mainRows.length === 1, 1, mainRows.length);

  const steeringRows = {};
  for (const text of expected.steeringTexts) {
    const rows = userRows.filter(row => row.text === text);
    steeringRows[text] = rows.map(row => ({msgId: row.msgId, turnId: row.turnId}));
  }
  if (scenario.phase === 'stop') {
    const rows = Object.values(steeringRows).flat();
    add('stop_steering_not_attributed_to_stopped_turn', rows.length === 0 ||
      rows.every(row => row.turnId !== MAIN_TURN), [], rows);
  } else {
    const exact = expected.steeringTexts.every(text => steeringRows[text].length === 1);
    add('steering_rows_exactly_once', exact, expected.steeringTexts.map(t => ({text: t, count: 1})),
      Object.fromEntries(Object.entries(steeringRows).map(([text, rows]) => [text, rows.length])));
    if (expected.steeringRowMustDifferFromMainTurn) {
      const distinct = Object.values(steeringRows).flat().every(row => row.turnId !== MAIN_TURN);
      add('handed_back_to_followup_turn', distinct, 'turnId != ' + MAIN_TURN,
        Object.values(steeringRows).flat().map(row => row.turnId));
    }
  }

  const requestTextIndexes = {};
  for (const text of expected.steeringTexts) {
    requestTextIndexes[text] = metrics.requests
      .filter(req => req.userTexts.some(value => typeof value === 'string' && value.includes(text)))
      .map(req => req.index);
  }
  if (expected.revealSteeringToModel) {
    const inExpected = expected.steeringTexts.every(text =>
      JSON.stringify(requestTextIndexes[text]) === JSON.stringify(expected.steeringRequests));
    add('steering_in_expected_model_request', inExpected,
      Object.fromEntries(expected.steeringTexts.map(t => [t, expected.steeringRequests])), requestTextIndexes);
  } else {
    const absent = expected.steeringTexts.every(text => requestTextIndexes[text].length === 0);
    add('steering_absent_from_stopped_turn_requests', absent, 0, requestTextIndexes);
  }

  add('model_request_count', metrics.requestCount === expected.requestCount,
    expected.requestCount, metrics.requestCount);
  add('aborted_model_requests', metrics.abortedRequests === expected.abortedRequests,
    expected.abortedRequests, metrics.abortedRequests);
  add('failed_transport_requests', metrics.failedRequests === expected.failedRequests,
    expected.failedRequests, metrics.failedRequests);
  add('transport_retry_requests', metrics.transportRetries === expected.transportRetries,
    expected.transportRetries, metrics.transportRetries);
  add('assistant_bubble_texts', JSON.stringify(metrics.bubbleTexts) === JSON.stringify(expected.bubbleTexts),
    expected.bubbleTexts, metrics.bubbleTexts);
  add('duplicate_bubbles', metrics.duplicateBubbles === 0 && metrics.duplicatePublications === 0,
    {rows: 0, publications: 0},
    {rows: metrics.duplicateBubbles, publications: metrics.duplicatePublications});
  add('side_effects', JSON.stringify(metrics.sideEffects.chief) === JSON.stringify(expected.sideEffects.chief) &&
      metrics.sideEffects.publishCalls === expected.sideEffects.publishCalls &&
      metrics.sideEffects.publishParts === expected.sideEffects.publishParts,
    expected.sideEffects,
    {chief: metrics.sideEffects.chief, publishCalls: metrics.sideEffects.publishCalls,
      publishParts: metrics.sideEffects.publishParts});
  const mainStatus = metrics.statuses[MAIN_TURN] ?? null;
  add('main_turn_status', mainStatus === expected.mainStatus, expected.mainStatus, mainStatus);
  const completedTurns = Object.values(metrics.statuses).filter(status => status === 'completed').length;
  add('completed_turn_count', completedTurns === expected.completedTurns,
    expected.completedTurns, completedTurns);
  if (expected.replayOriginal) {
    const replay = state.replayResult;
    add('reconnect_replay_does_not_duplicate_user', mainRows.length === 1, 1, mainRows.length);
    add('reconnect_replay_does_not_start_second_turn_without_dedup',
      replay?.accepted !== true || hostHasSingleReceipt(replay, metrics), 'no duplicate turn',
      replay ? {accepted: replay.accepted, reason: replay.reason, stageError: replay.stageError} : null);
  }
  return {
    passed: checks.every(check => check.ok),
    passedCount: checks.filter(check => check.ok).length,
    total: checks.length,
    checks,
  };
}

function hostHasSingleReceipt() {
  // Replay is only observed after main.send; acceptance at this phase would be
  // a second receipt for the same message and therefore a dedup failure.
  return false;
}

export function createGuardScenarios() {
  return [
    {id: 'guard/report-negative-control', kind: 'guard', label: '任务汇报不得触发用户插话路径'},
    {id: 'guard/report-context-not-instruction', kind: 'guard', label: '任务汇报仅作上下文，不成为用户消息'},
    {id: 'guard/dedupe-repeated-send-to-user', kind: 'guard', label: '重复 send_to_user 副作用去重'},
    {id: 'guard/dedupe-duplicate-request', kind: 'guard', label: '重复请求号/消息号不重复落库与副作用'},
    {id: 'guard/stop-then-send', kind: 'guard', label: '停止后可继续发送，停止不产生陈旧气泡'},
    {id: 'guard/cross-session-isolation', kind: 'guard', label: '跨会话事件与停止不串线'},
    {id: 'guard/disabled-rejects-new-send', kind: 'guard', label: '用户禁用后不接受新发送'},
  ];
}
