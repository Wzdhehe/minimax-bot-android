// SPDX-License-Identifier: AGPL-3.0-only
import {
  VirtualClock, NativeBrowser, BrowserLease, BrowserRetirement,
  UUIDS, questionFor,
} from './android-model.mjs';
import { extractExportedFunction } from './product.mjs';

function scenario(id, title, suite) {
  if (process.env.V15L_DEBUG) console.error('[start]', id);
  return { id, title, suite, status: 'PASS', checks: [], timeline: [], details: {} };
}
function check(s, name, ok, detail) {
  if (detail === undefined) s.checks.push({ name, ok: Boolean(ok) });
  else s.checks.push({ name, ok: Boolean(ok), detail });
  if (!ok) s.status = 'FAIL';
  return Boolean(ok);
}
function safeStringify(value) {
  const seen = new WeakSet();
  try {
    return JSON.stringify(value, (key, item) => {
      if (item && typeof item === 'object') {
        if (item.owner && item.id && item.webId) return { pageId: item.id, webId: item.webId, ready: item.ready, attached: item.attached };
        if (seen.has(item)) return '[circular]';
        seen.add(item);
      }
      return item;
    });
  } catch (_) { return String(value); }
}
function eq(s, name, actual, expected) {
  let ok;
  if (actual === expected) ok = true;
  else ok = safeStringify(actual) === safeStringify(expected);
  s.checks.push({ name, ok, detail: { actual: safeStringify(actual), expected: safeStringify(expected) } });
  if (!ok) s.status = 'FAIL';
  return ok;
}
function compactTimeline(native) {
  return native.stateLog.map((e) => ({
    t: e.at, rev: e.revision, task: e.state.task, phase: e.state.phase,
    instance: e.state.instance, manual: e.state.manual, failed: e.state.failed,
    action: e.state.action, handback: e.state.handback,
    host: e.state.host,
  }));
}
function fresh(options = {}) {
  const clock = new VirtualClock();
  const native = new NativeBrowser(clock, options);
  const host = { id: options.hostId || 'activity-1', isFinishing: false, isChangingConfigurations: false };
  native.attach(host);
  return { clock, native, host };
}
async function tick(clock) {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}
async function runCommand(native, clock, web, cancelled = () => false, guard = 30000) {
  let done = false;
  let value;
  const start = clock.now;
  const promise = native.command(web, cancelled);
  promise.then((v) => { value = v; done = true; });
  let steps = 0;
  while (!done && clock.now - start < guard) {
    const item = clock.items.find((x) => !x.cancelled);
    if (!item) break;
    clock.to(item.at);
    await tick(clock);
    if (++steps > 200000) break;
  }
  if (!done) {
    clock.to(clock.now);
    await tick(clock);
  }
  return value;
}
async function awaitPromise(promise, clock, guard = 30000) {
  let done = false;
  let value;
  let error;
  const start = clock.now;
  promise.then((v) => { value = v; done = true; }, (e) => { error = e; done = true; });
  let steps = 0;
  while (!done && clock.now - start < guard) {
    const item = clock.items.find((x) => !x.cancelled);
    if (!item) break;
    clock.to(item.at);
    await tick(clock);
    if (++steps > 200000) break;
  }
  if (!done) {
    clock.to(clock.now);
    await tick(clock);
  }
  if (error) throw error;
  return value;
}
function runUi(native, method, args) {
  try { return { ok: true, value: native.ui(method, args) }; }
  catch (error) { return { ok: false, error: String(error.message || error) }; }
}
function approveNavigate(native, task, id, url, automatic = false) {
  const question = questionFor('navigate', { url });
  return { question, response: native.ui('browserApprove', { task, id, question, automatic }) };
}
async function acquire(env, { task = 'bunny_main', token = UUIDS.main, id = 'perm_main-0001', url = 'https://example.org/docs', automatic = false, slot = true } = {}) {
  const { native, clock } = env;
  let createdSlot = null;
  if (slot) {
    createdSlot = native.createSlot(task);
    native.attachSlot(createdSlot);
  }
  const appr = approveNavigate(native, task, id, url, automatic);
  const web = { browser: 'navigate', session: task, lease: token, input: { url }, approval: id };
  const res = await runCommand(native, clock, web);
  return { res, slot: createdSlot, question: appr.question };
}

export async function runScenarios({ root, product }) {
  const browser = product.browser;
  const out = [];
  const definitions = [];
  const add = (s) => { out.push(s); return s; };

  // 1. Main acquires single instance and emits ordered state.
  {
    const s = scenario('S01-acquire-main', '主聊获取唯一浏览器实例与事件顺序', 'android-model');
    const env = fresh();
    const { res, slot } = await acquire(env);
    const n = env.native;
    check(s, 'navigate succeeds', res?.ok === true && res?.host === 'example.org', res);
    eq(s, 'owner is main', n.lease.owner, 'bunny_main');
    eq(s, 'single page created', n.pagesCreated, 1);
    eq(s, 'single webview created', n.webViewsCreated, 1);
    eq(s, 'instance increments to 1', n.instance, 1);
    check(s, 'page ready and attached', n.page?.ready === true && n.page?.attached === true && n.page?.parent === slot.box);
    const revs = n.stateLog.map((e) => e.revision);
    check(s, 'revision strictly monotonic', revs.every((v, i) => i === 0 || v === revs[i - 1] + 1), revs);
    const loadingEvent = n.stateLog.find((e) => e.state.task === 'bunny_main' && e.state.phase === 'loading');
    const readyEvent = n.stateLog.find((e) => e.state.task === 'bunny_main' && e.state.phase === 'ready');
    check(s, 'loading event already carries navigate action and precedes ready', !!loadingEvent && loadingEvent.state.action === 'navigate' && !!readyEvent && loadingEvent.revision < readyEvent.revision, { loading: loadingEvent?.revision, action: loadingEvent?.state.action, ready: readyEvent?.revision });
    check(s, 'seen refs populated by inspect', n.seenRefs.size === 1);
    s.timeline = compactTimeline(n);
    add(s);
  }

  // 2. Contention: main plus three tasks compete for the same instance.
  {
    const s = scenario('S02-contention-four-owners', '主聊与三个任务竞争同一实例', 'android-model');
    const env = fresh();
    const { slot } = await acquire(env);
    const n = env.native;
    const mainQuestion = questionFor('navigate', { url: 'https://example.org/docs' });
    const t1Question = questionFor('navigate', { url: 'https://example.org/t1' });
    const autoT1 = runUi(n, 'browserApprove', { task: 't1', id: 'perm_t1-00000001', question: t1Question, automatic: true });
    eq(s, 'task t1 automatic grant returns occupied', autoT1, { ok: true, value: 'occupied' });
    const manualT1 = runUi(n, 'browserApprove', { task: 't1', id: 'perm_t1-00000002', question: t1Question, automatic: false });
    check(s, 'task t1 manual approve rejected while owned', manualT1.ok === false, manualT1);
    for (const [task, id] of [['t2', 'perm_t2-00000001'], ['t3', 'perm_t3-00000001']]) {
      const r = runUi(n, 'browserApprove', { task, id, question: questionFor('navigate', { url: 'https://example.org/' + task }), automatic: true });
      eq(s, task + ' automatic grant occupied', r, { ok: true, value: 'occupied' });
    }
    const t1Unauthorized = await runCommand(n, env.clock, { browser: 'navigate', session: 't1', lease: UUIDS.t1, input: { url: 'https://example.org/t1' } });
    check(s, 'task t1 command without approval fails', t1Unauthorized?.ok === false && t1Unauthorized?.error === 'browser_unavailable', t1Unauthorized);
    eq(s, 'owner unchanged', n.lease.owner, 'bunny_main');
    eq(s, 'no competing page created', n.pagesCreated, 1);
    const closed = runUi(n, 'browserClose', { task: 'bunny_main', instance: 1 });
    eq(s, 'main closes via ui', closed, { ok: true, value: true });
    eq(s, 'owner cleared after close', n.lease.owner, null);
    const apprT1 = approveNavigate(n, 't1', 'perm_t1-00000003', 'https://example.org/t1');
    eq(s, 't1 grant succeeds after release', apprT1.response, true);
    const t1Slot = n.createSlot('t1'); n.attachSlot(t1Slot);
    const t1res = await runCommand(n, env.clock, { browser: 'navigate', session: 't1', lease: UUIDS.t1, input: { url: 'https://example.org/t1' }, approval: 'perm_t1-00000003' });
    check(s, 't1 acquires after main released', t1res?.ok === true && n.lease.owner === 't1', t1res);
    eq(s, 'second page created', n.pagesCreated, 2);
    eq(s, 'instance advances to 2', n.instance, 2);
    s.details = { mainQuestionLength: mainQuestion.length, slotAttached: !!slot };
    s.timeline = compactTimeline(n);
    add(s);
  }

  // 3. Folding, expansion and task switching keep one instance.
  {
    const s = scenario('S03-fold-expand-task-switch', '折叠/全屏切换/任务切换保持单实例', 'android-model');
    const env = fresh();
    const { slot } = await acquire(env);
    const n = env.native;
    const pageId = n.page?.id;
    const beforePaused = n.page?.mediaPaused || 0;
    n.detachSlot(slot);
    eq(s, 'collapse detaches slot/parent', n.page?.parent, null);
    eq(s, 'collapse leaves owner', n.lease.owner, 'bunny_main');
    check(s, 'collapse pauses media', n.page.mediaPaused > beforePaused && n.page.ready === true);
    eq(s, 'collapse does not recreate page', n.pagesCreated, 1);
    n.attachSlot(slot);
    eq(s, 'expand reuses page id', n.page?.id, pageId);
    eq(s, 'expand same webview', n.page?.webId, 1);
    eq(s, 'expand same instance', n.instance, 1);
    check(s, 'expand reattaches parent', n.page?.attached === true && n.page?.parent === slot.box);
    const full = n.createSlot('bunny_main');
    n.attachSlot(full);
    n.detachSlot(slot);
    check(s, 'full screen slot becomes parent', n.page?.parent === full.box);
    n.attachSlot(slot);
    n.detachSlot(full);
    check(s, 'minimize returns to chat slot', n.page?.parent === slot.box);
    const taskSlot = n.createSlot('t1');
    n.attachSlot(taskSlot);
    n.detachSlot(slot);
    eq(s, 'task switch with no owner slot detaches view', n.page?.parent, null);
    eq(s, 'task switch keeps owner main', n.lease.owner, 'bunny_main');
    eq(s, 'task switch does not create page', n.pagesCreated, 1);
    const occupied = runUi(n, 'browserApprove', { task: 't1', id: 'perm_t1-switch01', question: questionFor('navigate', { url: 'https://example.org/t1' }), automatic: true });
    eq(s, 'owner blocks task auto grant', occupied, { ok: true, value: 'occupied' });
    n.attachSlot(slot);
    n.detachSlot(taskSlot);
    check(s, 'returning to owner restores slot', n.page?.parent === slot.box);
    const inspect = await runCommand(n, env.clock, { browser: 'inspect', session: 'bunny_main', lease: UUIDS.main, input: {} });
    check(s, 'inspect works after return', inspect?.ok === true, inspect);
    eq(s, 'still single instance after switches', n.instance, 1);
    s.timeline = compactTimeline(n);
    add(s);
  }

  // 4. DEF-V15L-01: covered route/no slot causes 12s timeout and hidden lease retention.
  {
    const s = scenario('S04-covered-route-no-slot', '路由覆盖/设置页无预览槽时命令超时并保留租约', 'android-model');
    // (a) Existing owner page, slot detached (e.g. settings pushed over chat).
    const env = fresh();
    const { slot } = await acquire(env);
    const n = env.native;
    n.detachSlot(slot);
    const start = env.clock.now;
    const inspect = await runCommand(n, env.clock, { browser: 'inspect', session: 'bunny_main', lease: UUIDS.main, input: {} });
    const elapsed = env.clock.now - start;
    s.details.inspectTimeoutMs = elapsed;
    s.details.inspectResult = inspect;
    check(s, 'model reproduces inspect timeout without slot', inspect?.ok === false && inspect?.error === 'browser_timeout' && elapsed === 12000, { elapsed, inspect });
    eq(s, 'owner remains after timeout', n.lease.owner, 'bunny_main');
    check(s, 'hidden ready page retained', n.page?.ready === true && n.page?.attached === false);
    // Product expectation: foreground browser execution should not hang 12s and keep an invisible lease.
    s.details.inspectOwnerAfter = n.lease.owner;
    s.details.inspectHiddenPageReady = n.page?.ready === true;
    check(s, 'EXPECT kept foreground command responsive without slot (DEF-V15L-01)', false, { elapsed, error: inspect?.error });

    // (b) Navigate requested while no slot exists at all (settings/other task route).
    const env2 = fresh();
    const n2 = env2.native;
    const appr = approveNavigate(n2, 't2', 'perm_t2-noslot01', 'https://example.org/t2');
    eq(s, 'no-slot navigate grant issued', appr.response, true);
    const start2 = env2.clock.now;
    const nav = await runCommand(n2, env2.clock, { browser: 'navigate', session: 't2', lease: UUIDS.t2, input: { url: 'https://example.org/t2' }, approval: 'perm_t2-noslot01' });
    const elapsed2 = env2.clock.now - start2;
    s.details.noSlotNavigateMs = elapsed2;
    check(s, 'model reproduces no-slot navigate timeout', nav?.ok === false && nav?.error === 'browser_timeout' && elapsed2 === 12000, { elapsed: elapsed2, nav });
    check(s, 'hidden page loaded but failed command', n2.page?.ready === true && n2.lease.owner === 't2' && n2.pagesCreated === 1, { owner: n2.lease.owner, ready: n2.page?.ready, pages: n2.pagesCreated });
    const blockedMain = runUi(n2, 'browserApprove', { task: 'bunny_main', id: 'perm_main-blocked01', question: questionFor('navigate', { url: 'https://example.org/main' }), automatic: true });
    eq(s, 'hidden owner blocks main auto grant', blockedMain, { ok: true, value: 'occupied' });
    s.details.noSlotNavigateResult = nav;
    s.details.noSlotOwnerAfter = n2.lease.owner;
    s.details.noSlotHiddenPageReady = n2.page?.ready === true;
    s.details.noSlotPagesCreated = n2.pagesCreated;
    s.details.noSlotFinalState = n2.state();
    s.details.noSlotBlockedMainGrant = blockedMain;
    check(s, 'EXPECT no hidden lease retained after failed no-slot navigate (DEF-V15L-01)', false, { owner: n2.lease.owner, ready: n2.page?.ready });
    s.timeline = compactTimeline(n);
    s.defect = 'DEF-V15L-01';
    add(s);
  }

  // 5. Foreground/background and 120s idle release.
  {
    const s = scenario('S05-foreground-background-idle', '前后台暂停与 120 秒空闲释放', 'android-model');
    const env = fresh();
    const { slot } = await acquire(env);
    const n = env.native;
    const pageId = n.page.id;
    const genBefore = n.lease.generation;
    const pausedBefore = n.page.mediaPaused;
    const netBefore = n.page.networkCancel;
    n.detach(env.host);
    check(s, 'background clears grant and generation', n.lease.generation > genBefore && n.lease.grant === null);
    eq(s, 'background keeps owner until expiry', n.lease.owner, 'bunny_main');
    check(s, 'background pauses page and media', n.page.paused === true && n.page.mediaPaused > pausedBefore && n.page.networkCancel > netBefore);
    check(s, 'state reports paused phase', n.stateLog.at(-1)?.state.phase === 'paused', n.stateLog.at(-1)?.state);
    env.clock.advance(119999);
    check(s, 'page alive at 119999ms', n.page != null && n.page.id === pageId && n.lease.owner === 'bunny_main');
    n.attach(env.host);
    eq(s, 'resume within 120s keeps page', n.page?.id, pageId);
    eq(s, 'resume clears paused', n.page?.paused, false);
    env.clock.advance(2000);
    check(s, 'detach timer canceled by attach', n.page != null && n.lease.owner === 'bunny_main');
    n.detach(env.host);
    env.clock.advance(119999);
    check(s, 'still alive before exact idle deadline', n.page != null && n.lease.owner === 'bunny_main');
    env.clock.advance(1);
    eq(s, 'owner cleared at 120000ms', n.lease.owner, null);
    eq(s, 'page destroyed at 120000ms', n.page, null);
    check(s, 'webview destroyed once', n.webViewsDestroyed === 1, { destroyed: n.webViewsDestroyed });
    const eventsAtClose = n.stateLog.length;
    env.clock.advance(60000);
    eq(s, 'no duplicate expiry publishes', n.stateLog.length, eventsAtClose);
    s.timeline = compactTimeline(n);
    add(s);
  }

  // 6. Lock screen behaves as pause, blocks commands, and releases after 120s.
  {
    const s = scenario('S06-lock-screen', '锁屏期间暂停、阻断命令与空闲释放', 'android-model');
    const env = fresh();
    const { slot } = await acquire(env);
    const n = env.native;
    n.detach(env.host); // screen off / activity paused
    const inspect = await runCommand(n, env.clock, { browser: 'inspect', session: 'bunny_main', lease: UUIDS.main, input: {} }, () => false, 5000);
    check(s, 'command fails while activity absent', inspect?.ok === false && inspect?.error === 'browser_unavailable', inspect);
    const appr = runUi(n, 'browserApprove', { task: 't1', id: 'perm_t1-lock0001', question: questionFor('navigate', { url: 'https://example.org/t1' }), automatic: false });
    check(s, 'approval requires activity', appr.ok === false, appr);
    eq(s, 'owner kept during lock under 120s', n.lease.owner, 'bunny_main');
    env.clock.advance(30000);
    n.attach(env.host);
    eq(s, 'unlock within 120s resumes page', n.page?.ready, true);
    eq(s, 'unlock keeps owner', n.lease.owner, 'bunny_main');
    n.detach(env.host);
    env.clock.advance(120000);
    eq(s, 'long lock releases page', n.lease.owner, null);
    eq(s, 'long lock destroys page', n.page, null);
    add(s);
  }

  // 7. Settings toggles and clear.
  {
    const s = scenario('S07-settings', '设置开关、清空与进行中操作取消', 'android-model');
    const env = fresh();
    const { slot } = await acquire(env);
    const n = env.native;
    const visionOff = runUi(n, 'browserConfigure', { key: 'vision', value: false });
    check(s, 'vision toggle returns prefs', visionOff.ok === true && visionOff.value.vision === false && visionOff.value.enabled === true, visionOff);
    check(s, 'vision off closes active page by product rule', n.page === null && n.lease.owner === null && n.webViewsDestroyed === 1, { owner: n.lease.owner, destroyed: n.webViewsDestroyed });
    const locateQ = 'Browser · 图标定位\n允许发送当前公开网页的图标截图给 p / m 识别一次？';
    const locate = runUi(n, 'browserApprove', { task: 'bunny_main', id: 'perm_locate-00001', question: locateQ, automatic: false });
    check(s, 'locate approval rejected when vision off', locate.ok === false, locate);
    runUi(n, 'browserConfigure', { key: 'vision', value: true });
    const enabledOff = runUi(n, 'browserConfigure', { key: 'enabled', value: false });
    check(s, 'disable closes page and updates prefs', enabledOff.ok === true && enabledOff.value.enabled === false && n.page === null, enabledOff);
    eq(s, 'disable clears owner', n.lease.owner, null);
    eq(s, 'disable destroys page', n.webViewsDestroyed, 1);
    const cfgNoActivity = (() => {
      const e = fresh();
      e.native.detach(e.host);
      return runUi(e.native, 'browserConfigure', { key: 'enabled', value: false });
    })();
    check(s, 'configure requires activity', cfgNoActivity.ok === false, cfgNoActivity);
    runUi(n, 'browserConfigure', { key: 'enabled', value: true });
    const apprOld = runUi(n, 'browserApprove', { task: 'bunny_main', id: 'perm_main-0001', question: questionFor('navigate', { url: 'https://example.org/docs' }), automatic: false });
    check(s, 'consumed permit id cannot be reused', apprOld.ok === false, apprOld);
    const nav2 = await acquire({ ...env, native: n, clock: env.clock }, { task: 'bunny_main', token: UUIDS.main, id: 'perm_main-0002', slot: false });
    check(s, 'reacquire after reenable works', nav2.res?.ok === true && n.pagesCreated === 2, nav2.res);
    const cleared = runUi(n, 'browserClear', {});
    check(s, 'clear closes active page', cleared.ok === true && n.lease.owner === null && n.page === null);

    // Disable during in-flight inspection.
    const env2 = fresh();
    const acq = await acquire(env2);
    const n2 = env2.native;
    n2._evalDelayOnce = 1000;
    let done = false; let result;
    const pending = n2.command({ browser: 'inspect', session: 'bunny_main', lease: UUIDS.main, input: {} });
    pending.then((v) => { result = v; done = true; });
    env2.clock.advance(200);
    const off = runUi(n2, 'browserConfigure', { key: 'enabled', value: false });
    env2.clock.to(env2.clock.now + 200);
    await awaitPromise(pending, env2.clock);
    check(s, 'disable interrupts in-flight command', done && result?.ok === false && result?.error === 'browser_stopped', result);
    eq(s, 'disable during in-flight clears owner', n2.lease.owner, null);
    eq(s, 'in-flight old page destroyed', n2.page, null);
    s.details.offscreenSlotStillHeld = !!acq.slot;
    s.timeline = compactTimeline(n);
    add(s);
  }

  // 8. Activity recreation.
  {
    const s = scenario('S08-activity-recreate', 'Activity 重建立即关闭并隔离旧回调', 'android-model');
    const env = fresh();
    const { slot } = await acquire(env);
    const n = env.native;
    const oldPage = n.page;
    n._evalDelayOnce = 1000;
    let oldDone = false; let oldResult;
    const pending = n.command({ browser: 'inspect', session: 'bunny_main', lease: UUIDS.main, input: {} });
    pending.then((v) => { oldResult = v; oldDone = true; });
    env.clock.advance(100);
    env.host.isChangingConfigurations = true;
    n.detach(env.host);
    check(s, 'recreate closes immediately without 2min wait', n.lease.owner === null && n.page === null && oldPage.closed === true);
    check(s, 'recreate clears state task', n.stateLog.at(-1)?.state.task === null, n.stateLog.at(-1)?.state);
    await awaitPromise(pending, env.clock);
    check(s, 'in-flight command fails browser_stopped', oldDone && oldResult?.ok === false && oldResult?.error === 'browser_stopped', oldResult);
    env.clock.advance(2000);
    check(s, 'late old callback does not revive page', n.page === null && n.lease.owner === null);
    const newHost = { id: 'activity-2', isFinishing: false, isChangingConfigurations: false };
    n.attach(newHost);
    eq(s, 'new activity attach leaves state empty', n.stateLog.at(-1)?.state.task, null);
    const appr = approveNavigate(n, 't1', 'perm_t1-recreate1', 'https://example.org/t1');
    eq(s, 'new activity can approve task', appr.response, true);
    const newSlot = n.createSlot('t1'); n.attachSlot(newSlot);
    const res = await runCommand(n, env.clock, { browser: 'navigate', session: 't1', lease: UUIDS.t1, input: { url: 'https://example.org/t1' }, approval: 'perm_t1-recreate1' });
    check(s, 'new activity navigates new page', res?.ok === true && n.lease.owner === 't1' && n.pagesCreated === 2, res);
    eq(s, 'new page destroys old webview', n.webViewsDestroyed >= 1, true);
    check(s, 'old page id differs', n.page?.id !== oldPage.id);
    s.timeline = compactTimeline(n);
    add(s);
  }

  // 9. Renderer process loss.
  {
    const s = scenario('S09-renderer-lost', '渲染进程丢失关闭页面并阻断旧回调', 'android-model');
    const env = fresh();
    const { slot } = await acquire(env);
    const n = env.native;
    const oldPage = n.page;
    n._evalDelayOnce = 800;
    let done = false; let result;
    const pending = n.command({ browser: 'inspect', session: 'bunny_main', lease: UUIDS.main, input: {} });
    pending.then((v) => { result = v; done = true; });
    env.clock.advance(200);
    oldPage.rendererGone();
    await awaitPromise(pending, env.clock);
    check(s, 'renderer gone closes owner/page', n.lease.owner === null && n.page === null && oldPage.closed === true);
    check(s, 'pending command fails browser_stopped', done && result?.ok === false && result?.error === 'browser_stopped', result);
    check(s, 'state ends with null task', n.stateLog.at(-1)?.state.task === null);
    env.clock.advance(2000);
    check(s, 'late evaluate does not re-open page', n.page === null && n.lease.owner === null);
    const appr = approveNavigate(n, 't2', 'perm_t2-renderer1', 'https://example.org/t2');
    eq(s, 'next owner can approve after renderer loss', appr.response, true);
    const nextSlot = n.createSlot('t2'); n.attachSlot(nextSlot);
    const res = await runCommand(n, env.clock, { browser: 'navigate', session: 't2', lease: UUIDS.t2, input: { url: 'https://example.org/t2' }, approval: 'perm_t2-renderer1' });
    check(s, 'next owner gets new page', res?.ok === true && n.pagesCreated === 2 && n.lease.owner === 't2', res);
    s.timeline = compactTimeline(n);
    add(s);
  }

  // 10. Page load timeout and retry.
  {
    const s = scenario('S10-load-timeout-retry', '页面加载 10 秒超时与重试', 'android-model');
    const env = fresh({ loadDelayMs: 11000 });
    const { slot } = await acquire(env, { slot: false });
    // acquire helper runs full command with slot=false; but we need start attached.
    // Re-run in a fresh env attached with a slot.
    const envA = fresh({ loadDelayMs: 11000 });
    const n = envA.native;
    const sl = n.createSlot('bunny_main'); n.attachSlot(sl);
    const appr = approveNavigate(n, 'bunny_main', 'perm_main-load0001', 'https://example.org/slow');
    eq(s, 'slow navigate approved', appr.response, true);
    const start = envA.clock.now;
    const res = await runCommand(n, envA.clock, { browser: 'navigate', session: 'bunny_main', lease: UUIDS.main, input: { url: 'https://example.org/slow' }, approval: 'perm_main-load0001' });
    const elapsed = envA.clock.now - start;
    s.details.timeoutMs = elapsed; s.details.timeoutResult = res;
    check(s, 'page timeout returns page_timeout at 10s', res?.ok === false && res?.error === 'page_timeout' && elapsed === 10000, { elapsed, res });
    check(s, 'owner retained with failed page', n.lease.owner === 'bunny_main' && n.page?.failed === true && n.phase === 'timeout');
    n.loadDelayMs = 50;
    const retry = runUi(n, 'browserRetry', { task: 'bunny_main', instance: n.instance });
    eq(s, 'retry accepted for failed page', retry, { ok: true, value: true });
    envA.clock.advance(60);
    check(s, 'retry reopens ready page', n.page?.ready === true && n.page?.failed === false);
    eq(s, 'instance increments on retry load', n.instance, 2);
    const inspect = await runCommand(n, envA.clock, { browser: 'inspect', session: 'bunny_main', lease: UUIDS.main, input: {} });
    check(s, 'inspect works after retry', inspect?.ok === true, inspect);
    envA.clock.advance(2000);
    check(s, 'late first load does not overwrite retry', n.page?.ready === true && n.instance === 2 && n.lease.owner === 'bunny_main');
    s.details.slotCreated = !!sl;
    s.timeline = compactTimeline(n);
    add(s);
  }

  // 11. Command timeout 12s and late callback isolation.
  {
    const s = scenario('S11-command-timeout', '命令 12 秒超时与迟到回调忽略', 'android-model');
    const env = fresh();
    const { slot } = await acquire(env);
    const n = env.native;
    const genBefore = n.lease.generation;
    n._evalDelayOnce = 13000;
    const start = env.clock.now;
    const res = await runCommand(n, env.clock, { browser: 'inspect', session: 'bunny_main', lease: UUIDS.main, input: {} });
    const elapsed = env.clock.now - start;
    s.details.timeoutMs = elapsed; s.details.timeoutResult = res;
    check(s, 'command timeout at 12000ms', res?.ok === false && res?.error === 'browser_timeout' && elapsed === 12000, { elapsed, res });
    eq(s, 'owner retained after command timeout', n.lease.owner, 'bunny_main');
    check(s, 'page remains ready', n.page?.ready === true && n.page?.failed === false);
    check(s, 'running/action cleared by interrupt', n.running === null && n.action === null && n.step === null);
    env.clock.advance(2000);
    check(s, 'late eval callback does not complete or mutate', n.action === null && n.page?.ready === true);
    const next = await runCommand(n, env.clock, { browser: 'inspect', session: 'bunny_main', lease: UUIDS.main, input: {} });
    check(s, 'next command succeeds', next?.ok === true, next);
    check(s, 'next claim increments generation', n.lease.generation > genBefore + 1, { before: genBefore, after: n.lease.generation });
    s.timeline = compactTimeline(n);
    add(s);
  }

  // 12. Grant expiry 30s.
  {
    const s = scenario('S12-grant-expiry', '一次性授权 30 秒占用与过期', 'android-model');
    const env = fresh();
    const n = env.native;
    const q = questionFor('navigate', { url: 'https://example.org/expire' });
    const id = 'perm_main-expire01';
    n.ui('browserApprove', { task: 'bunny_main', id, question: q, automatic: true });
    check(s, 'active grant occupies same and other tasks', n.lease.occupied('bunny_main') === true && n.lease.occupied('t1') === true);
    env.clock.advance(29999);
    eq(s, 'still occupied at 29999ms', n.lease.occupied('t1'), true);
    env.clock.advance(1);
    eq(s, 'free at 30000ms', n.lease.occupied('t1'), false);
    const expired = await runCommand(n, env.clock, { browser: 'navigate', session: 'bunny_main', lease: UUIDS.main, input: { url: 'https://example.org/expire' }, approval: id });
    check(s, 'expired grant cannot claim', expired?.ok === false && expired?.error === 'browser_unavailable' && n.lease.owner === null, expired);
    const again = runUi(n, 'browserApprove', { task: 'bunny_main', id, question: q, automatic: true });
    eq(s, 'unconsumed id can be reapproved after expiry', again, { ok: true, value: true });
    const expireSlot = n.createSlot('bunny_main'); n.attachSlot(expireSlot);
    const ok = await runCommand(n, env.clock, { browser: 'navigate', session: 'bunny_main', lease: UUIDS.main, input: { url: 'https://example.org/expire' }, approval: id });
    check(s, 'reapproved grant works', ok?.ok === true && n.lease.owner === 'bunny_main', ok);
    check(s, 'consumed permit id recorded in unbounded used set', n.lease.used.has(id));
    add(s);
  }

  // 13. Close / release / manual handback.
  {
    const s = scenario('S13-close-release-manual', '关闭、释放与手动接管/交还', 'android-model');
    const env = fresh();
    const { slot } = await acquire(env);
    const n = env.native;
    const wrongTask = runUi(n, 'browserClose', { task: 't1' });
    check(s, 'close rejects non-owner', wrongTask.ok === false, wrongTask);
    const wrongInstance = runUi(n, 'browserClose', { task: 'bunny_main', instance: 999 });
    check(s, 'close rejects stale instance', wrongInstance.ok === false, wrongInstance);
    const releaseOther = await runCommand(n, env.clock, { browser: 'release', session: 't1', lease: UUIDS.t1 });
    check(s, 'release from non-owner does not close', releaseOther?.ok === true && n.lease.owner === 'bunny_main' && n.page != null);
    // manual takeover and return.
    n.ui('browserTake', { task: 'bunny_main', instance: 1, host: 'example.org' });
    check(s, 'take switches to manual', n.lease.manual === true && n.page?.manual === true && n.lease.owner === 'bunny_main');
    const manualInspect = await runCommand(n, env.clock, { browser: 'inspect', session: 'bunny_main', lease: UUIDS.main, input: {} });
    check(s, 'command blocked during manual takeover', manualInspect?.ok === false && manualInspect?.error === 'user_control');
    const ret = runUi(n, 'browserReturn', { task: 'bunny_main', instance: n.instance, host: 'example.org' });
    eq(s, 'return accepted', ret, { ok: true, value: true });
    check(s, 'return sets handback and needs inspect', n.handback === true && n.lease.manual === false && n.lease.needsInspect === true);
    const draft = await runCommand(n, env.clock, { browser: 'inspect', session: 'bunny_main', lease: UUIDS.main, input: {} });
    check(s, 'inspect satisfies handback', draft?.ok === true && n.lease.needsInspect === false && n.handback === false, draft);
    const closed = runUi(n, 'browserClose', { task: 'bunny_main', instance: n.instance });
    eq(s, 'owner closes matching instance', closed, { ok: true, value: true });
    check(s, 'close clears owner/page', n.lease.owner === null && n.page === null);

    // close during loading emits intermediate old-owner event.
    const env2 = fresh({ loadDelayMs: 2000 });
    const n2 = env2.native;
    const sl2 = n2.createSlot('bunny_main'); n2.attachSlot(sl2);
    approveNavigate(n2, 'bunny_main', 'perm_main-closing1', 'https://example.org/load');
    let done = false; let result;
    const pending = n2.command({ browser: 'navigate', session: 'bunny_main', lease: UUIDS.main, input: { url: 'https://example.org/load' }, approval: 'perm_main-closing1' });
    pending.then((v) => { result = v; done = true; });
    env2.clock.advance(100);
    const beforeCloseLen = n2.stateLog.length;
    n2.ui('browserClose', { task: 'bunny_main', instance: 1 });
    await awaitPromise(pending, env2.clock);
    const closeEvents = n2.stateLog.slice(beforeCloseLen);
    s.details.closeDuringLoadingEvents = closeEvents.map((e) => ({ t: e.at, rev: e.revision, task: e.state.task, phase: e.state.phase }));
    check(s, 'close during loading fails pending command', done && result?.ok === false && result?.error === 'browser_stopped', result);
    check(s, 'intermediate publish retains old owner before null', closeEvents.some((e) => e.state.task === 'bunny_main' && e.state.phase === 'interrupted') && closeEvents.at(-1)?.state.task === null, s.details.closeDuringLoadingEvents);
    check(s, 'close revisions monotonic', closeEvents.every((e, i) => i === 0 || e.revision === closeEvents[i - 1].revision + 1));
    s.timeline = compactTimeline(n);
    add(s);
  }

  // 14. Old-owner callbacks and stale tokens after handoff.
  {
    const s = scenario('S14-old-owner-stale', '旧 owner 回调与过期票据隔离', 'android-model');
    const env = fresh();
    await acquire(env, { task: 't1', token: UUIDS.t1, id: 'perm_t1-old00001', url: 'https://example.org/t1' });
    const n = env.native;
    n.ui('browserClose', { task: 't1', instance: n.instance });
    eq(s, 't1 closed', n.lease.owner, null);
    const a2 = approveNavigate(n, 't2', 'perm_t2-new00001', 'https://example.org/t2');
    eq(s, 't2 approved', a2.response, true);
    const t2Slot = n.createSlot('t2'); n.attachSlot(t2Slot);
    const nav = await runCommand(n, env.clock, { browser: 'navigate', session: 't2', lease: UUIDS.t2, input: { url: 'https://example.org/t2' }, approval: 'perm_t2-new00001' });
    check(s, 't2 owns new page', nav?.ok === true && n.lease.owner === 't2' && n.pagesCreated === 2, nav);
    const oldRelease = await runCommand(n, env.clock, { browser: 'release', session: 't1', lease: UUIDS.t1 });
    check(s, 'late old release is ok but no-op', oldRelease?.ok === true && n.lease.owner === 't2' && n.page != null);
    const oldClose = await runCommand(n, env.clock, { browser: 'close', session: 't1', lease: UUIDS.t1, input: {} });
    check(s, 'late old close rejected not_owner', oldClose?.ok === false && oldClose?.error === 'not_owner' && n.lease.owner === 't2', oldClose);
    const oldInspect = await runCommand(n, env.clock, { browser: 'inspect', session: 't1', lease: UUIDS.t1, input: {} });
    check(s, 'late old command rejected', oldInspect?.ok === false && n.lease.owner === 't2', oldInspect);
    const apprT3 = runUi(n, 'browserApprove', { task: 't3', id: 'perm_t3-stale001', question: questionFor('navigate', { url: 'https://example.org/t3' }), automatic: true });
    eq(s, 'other task still occupied', apprT3, { ok: true, value: 'occupied' });
    check(s, 'late old callbacks do not disturb t2 page', n.page?.ready === true && n.lease.owner === 't2' && n.pagesCreated === 2);
    s.timeline = compactTimeline(n);
    add(s);
  }

  // 15. Real Node bunny-browser.mjs browserResult -> native model binding.
  {
    const s = scenario('S15-node-result-binding', '真实 bunny-browser.mjs 绑定到本地原生模型', 'product-node');
    const env = fresh();
    const n = env.native;
    const sl = n.createSlot('t1'); n.attachSlot(sl);
    const params = { action: 'navigate', input: { url: 'https://example.org/docs' } };
    const question = browser.browserQuestion(params);
    const id = 'perm_task-00000001';
    const appr = runUi(n, 'browserApprove', { task: 't1', id, question, automatic: true });
    eq(s, 'task approval issued', appr, { ok: true, value: true });
    const calls = [];
    const client = {
      stream({ web, onEvent, signal }) {
        calls.push(JSON.parse(JSON.stringify(web)));
        return n.command(web, () => Boolean(signal?.aborted)).then((result) => { onEvent({ web: result }); });
      },
    };
    let closed = 0;
    const run = {
      browser: true, role: 'task', model: { providerId: 'p', modelId: 'm' },
      source: { sessionId: 't1', kind: 'task' }, browserLease: UUIDS.t1,
      browserAllowed: () => true, onBrowserCommand() {}, onBrowserClosed() { closed++; },
    };
    const resultP = browser.browserResult(run, client, null, params, id);
    const raw = await awaitPromise(resultP, env.clock);
    const parsed = JSON.parse(raw);
    check(s, 'browserResult navigate success untrusted', parsed.ok === true && parsed.untrusted === true && parsed.host === 'example.org', parsed);
    eq(s, 'web payload shape matches native contract', calls[0], { browser: 'navigate', session: 't1', lease: UUIDS.t1, input: { url: 'https://example.org/docs' }, approval: id });
    eq(s, 'native owner set to session', n.lease.owner, 't1');
    let streamed = 0;
    const noLeaseClient = { stream() { streamed++; return Promise.resolve(); } };
    const invalidP = browser.browserResult({ ...run, browserLease: undefined }, noLeaseClient, null, params, null);
    const invalid = JSON.parse(await invalidP);
    check(s, 'missing approval rejected before transport', invalid.ok === false && invalid.error === 'invalid_browser_action' && streamed === 0, invalid);
    // close_tab through real module.
    const closeCalls = [];
    const closeClient = {
      stream({ web, onEvent }) {
        closeCalls.push(JSON.parse(JSON.stringify(web)));
        return n.command(web).then((result) => { onEvent({ web: result }); });
      },
    };
    const run2 = { ...run, browserLease: UUIDS.t1, onBrowserClosed() { closed++; } };
    const closeRaw = await awaitPromise(browser.browserResult(run2, closeClient, null, { action: 'close' }), env.clock);
    const closeParsed = JSON.parse(closeRaw);
    check(s, 'close_tab sends owner-bound close and closes', closeParsed.closed === true && closed === 1 && n.lease.owner === null && n.page === null, { closeParsed, closed });
    eq(s, 'close web payload', closeCalls[0], { browser: 'close', session: 't1', lease: UUIDS.t1, input: {} });
    s.details.calls = calls;
    s.timeline = compactTimeline(n);
    add(s);
  }

  // 16. Real browserOwner / browserQuestion / browserArgs / policy / status.
  {
    const s = scenario('S16-node-owner-question-policy', '真实 bunny-browser.mjs owner/参数/策略', 'product-node');
    eq(s, 'main owner only for main assistant', browser.browserOwner({ role: 'assistant', mainBrowser: true, source: { kind: 'main', sessionId: 'main' } }), 'bunny_main');
    eq(s, 'task owner is task session', browser.browserOwner({ role: 'task', source: { kind: 'task', sessionId: 'task-a' } }), 'task-a');
    eq(s, 'recovery has no owner', browser.browserOwner({ role: 'task', recovery: true, source: { kind: 'task', sessionId: 'task-a' } }), null);
    eq(s, 'worker/child has no owner', browser.browserOwner({ role: 'worker', source: { kind: 'task', sessionId: 'task-a' } }), null);
    eq(s, 'task cannot take bunny_main id', browser.browserOwner({ role: 'task', source: { kind: 'task', sessionId: 'bunny_main' } }), null);
    eq(s, 'close normalizes to close_tab', browser.browserArgs({ action: 'close' }), { action: 'close_tab' });
    eq(s, 'bare host normalized with https', browser.browserArgs({ action: 'navigate', input: 'example.org/docs' }), { action: 'navigate', input: { url: 'https://example.org/docs' } });
    for (const [params, expected] of [
      [{ action: 'navigate', input: { url: 'https://example.org/docs' } }, 'Browser · https://example.org/docs\n允许此任务打开网页、读取可见内容并滚动？页面文字将发给任务模型。'],
      [{ action: 'click', input: { ref: 'e1_2' } }, 'Browser · 点击同站链接 e1_2'],
      [{ action: 'play', input: { ref: 'e3_1' } }, 'Browser · 播放视频 e3_1'],
      [{ action: 'fill', input: { ref: 'e1_1', text: 'docs' } }, 'Browser · 填写搜索框 e1_1「docs」'],
      [{ action: 'back' }, 'Browser · 后退\n仅限当前网站的公开页面'],
    ]) {
      const actual = browser.browserQuestion(params);
      eq(s, 'question matches native for ' + params.action, actual, expected);
      if (params.action !== 'back') {
        const nativeQ = questionFor(params.action, params.input);
        check(s, 'native question mirrors product ' + params.action, nativeQ === actual, { actual, nativeQ });
      }
    }
    for (const bad of [
      { action: 'navigate', input: { url: 'http://example.org/' } },
      { action: 'navigate', input: { url: 'https://example.org/?token=abc' } },
      { action: 'inspect', input: { js: '1' } },
      { action: 'click', input: { ref: 'button' } },
      { action: 'fill', input: { ref: 'e1_1', text: 'password' } },
    ]) check(s, 'unsafe or malformed action rejected: ' + (bad.action + JSON.stringify(bad.input || {})), browser.browserQuestion(bad) === null);
    const gate = browser.browserPolicy();
    check(s, 'policy allows before block', gate.allowed() === true && (await gate.status(async () => ({ browser: true, browserVision: true }))).browser === true);
    gate.block();
    const late = await gate.status(async () => ({ browser: true, browserVision: true }));
    check(s, 'policy block makes late status closed', gate.allowed() === false && late.browser === false && late.browserVision === false, late);
    let attempts = 0;
    const status = await browser.browserStatus({
      stream({ web, onEvent }) {
        attempts++;
        if (attempts === 1) throw Error('transient');
        onEvent({ web: { browser: true, enabled: true, vision: true } });
        return Promise.resolve();
      },
    }, { providerId: 'p', modelId: 'm' }, null);
    check(s, 'browserStatus retries one transient probe', attempts === 2 && status.browser === true && status.browserVision === true, { attempts, status });
    add(s);
  }

  // 17. Actual createApprovalQueue extracted from bunny-preview.mjs.
  {
    const s = scenario('S17-approval-queue-fairness', '真实 createApprovalQueue 的 FIFO/过期/取消', 'product-node');
    const extracted = extractExportedFunction(root, 'dsh-go/tooling/android-node-probe/bunny-preview.mjs', 'createApprovalQueue');
    s.details.queueFunctionLine = extracted.line;
    s.details.queueSourceSha256 = extracted.sha256;
    {
      let busy = true;
      const queue = extracted.fn(() => busy);
      const events = [];
      for (const id of [1, 2, 3]) queue.schedule({
        expired: () => false,
        cancel: (reason) => events.push('cancel' + id + ':' + reason),
        start() { events.push('start' + id); busy = true; },
      });
      eq(s, 'busy defers all jobs', events, []);
      busy = false; queue.advance();
      eq(s, 'first FIFO job starts', events, ['start1']);
      busy = false; queue.advance();
      eq(s, 'second FIFO job starts', events, ['start1', 'start2']);
      busy = false; queue.advance();
      eq(s, 'third FIFO job starts', events, ['start1', 'start2', 'start3']);
    }
    {
      let busy = true;
      const queue = extracted.fn(() => busy);
      const events = [];
      let round = 0;
      for (const id of [1, 2, 3]) queue.schedule({
        expired: () => id === 2,
        cancel: (reason) => events.push('cancel' + id + ':' + reason),
        start() { events.push('start' + id); busy = true; },
      });
      busy = false; queue.advance(); // starts 1
      busy = false; queue.advance(); // skips expired 2, starts 3
      eq(s, 'expired head skipped and later job runs', events, ['start1', 'cancel2:queue_expired', 'start3']);
    }
    {
      let busy = true;
      const queue = extracted.fn(() => busy);
      const events = [];
      for (const id of [10, 11]) queue.schedule({
        expired: () => false,
        cancel: (reason) => events.push('cancel' + id + ':' + (reason || 'none')),
        start() { events.push('start' + id); },
      });
      queue.cancel();
      busy = false; queue.advance();
      eq(s, 'cancel clears all pending without starts', events, ['cancel10:none', 'cancel11:none']);
      let started = false;
      queue.schedule({ expired: () => false, cancel() {}, start() { started = true; } });
      check(s, 'queue reusable after cancel', started === true);
    }
    {
      let busy = true;
      const queue = extracted.fn(() => busy);
      const order = [];
      for (const id of ['m', 't1', 't2', 't3']) queue.schedule({
        expired: () => false, cancel() {},
        start() { order.push(id); busy = true; },
      });
      busy = false; queue.advance();
      check(s, 'four contenders serve in arrival order', JSON.stringify(order) === JSON.stringify(['m']), order);
      busy = false; queue.advance();
      busy = false; queue.advance();
      busy = false; queue.advance();
      eq(s, 'all four served once FIFO', order, ['m', 't1', 't2', 't3']);
    }
    add(s);
  }

  // 18. Flutter auto-grant queue behavior model (source-derived; Dart host unavailable).
  {
    const s = scenario('S18-flutter-auto-queue', 'Flutter 前台自动授权队列行为（源码派生）', 'android-model');
    class LeaseSim {
      constructor(clock) { this.clock = clock; this.owner = null; this.grant = null; this.used = new Set(); }
      occupied(task) { return (this.owner != null && this.owner !== task) || (this.grant?.until ?? -1) > this.clock.now; }
      approve(task, id) {
        if (this.owner != null && this.owner !== task) throw Error('lease_owner');
        if ((this.grant?.until ?? -1) > this.clock.now) throw Error('grant_active');
        this.grant = { task, id, until: this.clock.now + 30000 };
      }
      claim(task, token, id) {
        if (!(this.grant && this.grant.id === id && this.grant.task === task && this.owner == null)) throw Error('claim');
        this.grant = null; this.used.add(id); this.owner = task; this.token = token;
      }
      release() { this.owner = null; this.token = null; }
    }
    class FlutterQueue {
      constructor(clock, lease) {
        this.clock = clock; this.lease = lease;
        this.attempted = new Set(); this.granting = new Set();
        this.queue = Promise.resolve(); this.starts = []; this.claims = [];
      }
      validFor(task) { return this.lease.owner == null || this.lease.owner === task; }
      dispatch({ approvals, taskRequests, cancelIds = new Set(), submitAsync = false, reoffer }) {
        for (const item of approvals) this.offer(item.task, item.id, async () => this.submit(item, submitAsync));
        for (const item of taskRequests) {
          if (cancelIds.has(item.id)) continue;
          this.offer(item.task, item.id, async () => this.submit(item, submitAsync));
        }
      }
      async submit(item, asyncMode) {
        this.starts.push(item.task);
        // Node runs tool -> next browser command claims the issued grant.
        const claim = () => { this.lease.claim(item.task, item.token, item.id); this.claims.push(item.task); };
        if (asyncMode) this.clock.post(() => claim());
        else claim();
      }
      offer(task, id, submit) {
        if (this.attempted.has(id) || !this.validFor(task) || this.granting.has(id)) return;
        this.granting.add(id);
        this.queue = this.queue.then(async () => {
          try {
            if (!this.validFor(task)) return;
            this.attempted.add(id);
            let response = true;
            try { this.lease.approve(task, id); }
            catch (error) {
              if (this.lease.occupied(task)) response = 'occupied';
              else throw error;
            }
            if (response === 'occupied') { this.attempted.delete(id); return; }
            await submit();
          } finally { this.granting.delete(id); }
        });
      }
      async settle() { await this.queue; await Promise.resolve(); }
    }
    const clock = new VirtualClock();
    const lease = new LeaseSim(clock);
    const q = new FlutterQueue(clock, lease);
    const actors = [
      { task: 'bunny_main', id: 'perm_main-q00001', token: UUIDS.main },
      { task: 't1', id: 'perm_t1-q0000001', token: UUIDS.t1 },
      { task: 't2', id: 'perm_t2-q0000001', token: UUIDS.t2 },
      { task: 't3', id: 'perm_t3-q0000001', token: UUIDS.t3 },
    ];
    q.dispatch({ approvals: [actors[0]], taskRequests: actors.slice(1) });
    await q.settle();
    eq(s, 'first dispatch grants only main (FIFO priority)', q.claims, ['bunny_main']);
    for (let i = 1; i < 4; i++) {
      lease.release();
      const pending = actors.filter((a) => !q.attempted.has(a.id));
      q.dispatch({ approvals: pending.filter((a) => a.task === 'bunny_main'), taskRequests: pending.filter((a) => a.task !== 'bunny_main') });
      await q.settle();
    }
    eq(s, 'four owners served one at a time in queue order', q.claims, ['bunny_main', 't1', 't2', 't3']);
    // Re-offer starvation model: main always has a fresh request when released.
    const clock2 = new VirtualClock();
    const lease2 = new LeaseSim(clock2);
    const q2 = new FlutterQueue(clock2, lease2);
    const tks = [
      { task: 't1', id: 'perm_t1-starve01', token: UUIDS.t1 },
      { task: 't2', id: 'perm_t2-starve01', token: UUIDS.t2 },
      { task: 't3', id: 'perm_t3-starve01', token: UUIDS.t3 },
    ];
    for (let round = 0; round < 4; round++) {
      const main = { task: 'bunny_main', id: 'perm_main-starve' + round, token: UUIDS.main };
      q2.dispatch({ approvals: [main], taskRequests: tks.filter((t) => !q2.attempted.has(t.id)) });
      await q2.settle();
      lease2.release();
    }
    s.details.starvationOrder = q2.claims;
    const tasksStarved = q2.claims.length === 4 && q2.claims.every((x) => x === 'bunny_main');
    check(s, 'OBS main approvals precede tasks on every dispatch', tasksStarved, { claims: q2.claims });
    // Occupied path: async submit leaves grant active while next queued grant runs.
    const clock3 = new VirtualClock();
    const lease3 = new LeaseSim(clock3);
    const q3 = new FlutterQueue(clock3, lease3);
    const a = { task: 't1', id: 'perm_t1-occ00001', token: UUIDS.t1 };
    const b = { task: 't2', id: 'perm_t2-occ00001', token: UUIDS.t2 };
    q3.dispatch({ approvals: [], taskRequests: [a, b], submitAsync: true });
    await q3.settle();
    check(s, 'second request sees occupied and is removed for retry', q3.attempted.has(a.id) && !q3.attempted.has(b.id) && !q3.claims.includes('t2'), { attempted: [...q3.attempted], claims: q3.claims });
    // Cancellation before grant: canceled request never approved.
    const clock4 = new VirtualClock();
    const lease4 = new LeaseSim(clock4);
    const q4 = new FlutterQueue(clock4, lease4);
    const c = { task: 't1', id: 'perm_t1-cancel01', token: UUIDS.t1 };
    const d = { task: 't2', id: 'perm_t2-cancel01', token: UUIDS.t2 };
    q4.dispatch({ approvals: [], taskRequests: [c, d], cancelIds: new Set([c.id]) });
    await q4.settle();
    check(s, 'cancelled request is never granted or claimed', q4.claims.length === 1 && q4.claims[0] === 't2' && !q4.attempted.has(c.id), q4.claims);
    s.details.claims = q.claims;
    add(s);
  }

  // 19. DEF-V15L-02: cancel between native grant and command leaves unowned grant for 30s.
  {
    const s = scenario('S19-cancel-grant-leak', '取消任务后未消费授权仍占用 30 秒', 'android-model');
    const env = fresh();
    const n = env.native;
    const q = questionFor('navigate', { url: 'https://example.org/cancel' });
    const id = 'perm_t1-cancel0001';
    const appr = runUi(n, 'browserApprove', { task: 't1', id, question: q, automatic: true });
    eq(s, 't1 automatic grant issued while owner free', appr, { ok: true, value: true });
    eq(s, 'owner still null before command', n.lease.owner, null);
    // Task is cancelled before it issues its browser command. Node task end either has no
    // browserLeases entry (never reached onBrowserCommand) or releases a stale token.
    const release = await runCommand(n, env.clock, { browser: 'release', session: 't1', lease: UUIDS.t1 });
    check(s, 'release for unowned grant answers ok but does not clear grant', release?.ok === true && n.lease.grant != null && n.lease.owner === null);
    eq(s, 'other task occupied by canceled unowned grant', n.lease.occupied('t2'), true);
    const t2 = runUi(n, 'browserApprove', { task: 't2', id: 'perm_t2-aftercancel', question: questionFor('navigate', { url: 'https://example.org/t2' }), automatic: true });
    eq(s, 't2 automatic grant blocked', t2, { ok: true, value: 'occupied' });
    env.clock.advance(29999);
    eq(s, 'still blocked at 29999ms', n.lease.occupied('t2'), true);
    s.details.releaseResult = release;
    s.details.grantAfterRelease = n.lease.grant ? { task: n.lease.grant.task, id: n.lease.grant.id, until: n.lease.grant.until } : null;
    s.details.releaseUnownedStillLeavesGrant = n.lease.grant != null && n.lease.owner === null;
    s.details.blockedUntilMs = 30000;
    s.details.t2ApproveWhileLeaked = t2;
    check(s, 'EXPECT cancelled unowned grant revoked immediately (DEF-V15L-02)', false, { blockedUntilMs: 30000, releaseResult: release });
    env.clock.advance(1);
    eq(s, 'finally free at 30000ms TTL', n.lease.occupied('t2'), false);
    s.timeline = compactTimeline(n);
    s.defect = 'DEF-V15L-02';
    add(s);
  }

  // 20. Profile switch / retire.
  {
    const s = scenario('S20-profile-retire', '切号退役使票据与排队回调失效', 'android-model');
    const env = fresh();
    await acquire(env);
    const n = env.native;
    n.retire();
    check(s, 'retire disables browser immediately', n.enabled === false && n.retirement.active === false);
    const blocked = await runCommand(n, env.clock, { browser: 'inspect', session: 'bunny_main', lease: UUIDS.main, input: {} });
    check(s, 'command during retirement rejected', blocked?.ok === false && blocked?.error === 'browser_stopped', blocked);
    eq(s, 'retire close cleared owner/page', n.lease.owner, null);
    eq(s, 'retire destroyed page once', n.page, null);
    const events = n.stateLog.length;
    // Repeated retire before main work settles must not double-close.
    const env2 = fresh();
    await acquire(env2);
    const n2 = env2.native;
    const page2 = n2.page;
    n2.retire(); n2.retire();
    env2.clock.to(env2.clock.now);
    check(s, 'repeated retire closes only once', n2.page === null && page2.closed === true && n2.webViewsDestroyed === 1, { destroyed: n2.webViewsDestroyed });
    const appr = approveNavigate(n2, 't2', 'perm_t2-retire001', 'https://example.org/t2');
    eq(s, 'new owner works after retirement settled', appr.response, true);
    s.details.eventsBefore = events;
    s.timeline = compactTimeline(n);
    add(s);
  }

  // 21. Memory observation: used set never shrinks.
  {
    const s = scenario('S21-used-set-growth', '授权 ID used 集合只增不减（观察）', 'android-model');
    const clock = new VirtualClock();
    const lease = new BrowserLease(clock);
    const navInput = { url: 'https://example.org/' };
    for (let i = 0; i < 500; i++) {
      const id = 'perm_mem-' + String(i).padStart(8, '0');
      const cmd = new (class {
        constructor() { this.session = 't1'; this.action = 'navigate'; this.question = questionFor('navigate', navInput); this.input = navInput; }
      })();
      lease.approve('t1', id, cmd.question);
      lease.claim(cmd, id, UUIDS.t1);
      lease.release('t1', UUIDS.t1, true);
    }
    const before = lease.used.size;
    lease.clear();
    const after = lease.used.size;
    check(s, 'used set records every consumed approval id', before === 500 && after === 500, { before, after });
    check(s, 'OBS used set survives clear/close without pruning', after === 500);
    add(s);
  }

  // Blocked / not run entries.
  const blocked = [
    ['B01-kotlin-compile', 'Kotlin/JVM 编译并运行 BrowserLeaseTest/BunnyBrowser 宿主测试', '沙箱无 java/javac/kotlinc/Android 依赖，未编译 Kotlin；本工具仅做源码锚点 + 状态机模拟'],
    ['B02-flutter-tests', 'Flutter bunny_browser/foreground 等 Widget 测试', '沙箱无 flutter/dart，无法运行 Dart Widget 测试或验证真实路由重建'],
    ['B03-android-webview', 'Android ARM64 BUNNY_PREVIEW=true 真机 WebView/Activity/锁屏/渲染进程/权限', '无 Android SDK、Gradle、adb、设备；模拟不能证明 WebView 真机可持续运行'],
    ['B04-existing-browser-node-tests', '既有 test-bunny-browser*.mjs / dispatch-browser 套件', '干净工作树缺少 dsh-go/tooling/mobile-runtime-bundle/node_modules/re2js，导入失败；未创建依赖软链'],
  ].map(([id, title, reason]) => ({ id, title, suite: 'blocked', status: 'BLOCKED', checks: [], timeline: [], details: { reason } }));
  out.push(...blocked);
  out.push({
    id: 'N01-v15-retest', title: 'V15 集成 SHA 同夹具复测', suite: 'notrun', status: 'NOT_RUN',
    checks: [], timeline: [], details: { reason: 'V15 集成 SHA 尚未提供；首轮固定 V14 基线' },
  });

  // Add environment checks as first scenario? handled in runner.
  return out;
}
