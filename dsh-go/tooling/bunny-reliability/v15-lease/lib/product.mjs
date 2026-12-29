// SPDX-License-Identifier: AGPL-3.0-only
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';

export function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export async function loadProduct(root) {
  const dir = path.join(root, 'dsh-go/tooling/android-node-probe');
  const browserPath = path.join(dir, 'bunny-browser.mjs');
  const browser = await import(pathToFileURL(browserPath).href);
  return { dir, browser, browserPath };
}

// Execute the actual exported product function text without importing the
// whole preview module (which needs generated plugin dependencies).
export function extractExportedFunction(root, relativePath, name) {
  const file = path.join(root, relativePath);
  const source = fs.readFileSync(file, 'utf8');
  const marker = 'export function ' + name + '(';
  const start = source.indexOf(marker);
  if (start < 0) throw Error('function_not_found:' + name);
  const brace = source.indexOf('{', start);
  if (brace < 0) throw Error('function_body_missing');
  let depth = 0;
  let quote = null;
  let lineComment = false;
  let blockComment = false;
  let escaped = false;
  let end = -1;
  for (let i = brace; i < source.length; i++) {
    const c = source[i];
    const n = source[i + 1];
    if (lineComment) { if (c === '\n') lineComment = false; continue; }
    if (blockComment) { if (c === '*' && n === '/') { blockComment = false; i++; } continue; }
    if (quote) {
      if (escaped) { escaped = false; continue; }
      if (c === '\\') { escaped = true; continue; }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '/' && n === '/') { lineComment = true; i++; continue; }
    if (c === '/' && n === '*') { blockComment = true; i++; continue; }
    if (c === '"' || c === "'" || c === '`') { quote = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) { end = i + 1; break; }
    }
  }
  if (end < 0) throw Error('function_end_missing');
  const text = source.slice(start, end).replace(/^export\s+/, '');
  const fn = new Function('return (' + text + ');')();
  if (typeof fn !== 'function') throw Error('not_function');
  const line = source.slice(0, start).split('\n').length;
  return { fn, file, line, text, sha256: sha256File(file) };
}

const ANCHORS = [
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'private val expireBackground=Runnable', 'background expiry runnable'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'main.postDelayed(expireBackground,120_000)', '120s idle release delay'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'private fun mount()', 'slot mount'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'if (target==null && view.parent!=null) view.pauseMedia()', 'no slot pauses media'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'if (host.isFinishing || host.isChangingConfigurations) close()', 'activity recreate closes'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'private fun close()', 'close sequence'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'if (source!=null && page===source)', 'old page callback guard'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', '"browserApprove" ->', 'native approve method'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'if (args["automatic"] == true && lease.occupied(requireNotNull(task))) return "occupied"', 'occupied only for automatic'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', '"browserClose" ->', 'ui close method'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'result.get(12,TimeUnit.SECONDS)', '12s command timeout'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'return failure("browser_timeout")', 'timeout result'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'require(view.isAttachedToWindow && view.isShown && view.ready &&', 'eval requires attached and shown'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'if (!view.ready || !view.isAttachedToWindow || view.width<=0 || view.height<=0)', 'whenReady waits for attached dimensions'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'lease.claim(cmd,id,token)', 'claim before navigate'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'if (cmd.action=="navigate")', 'navigate starts page before operation wait'],
  ['BunnyBrowser.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt', 'if (lease.release(web.getString("session"),web.getString("lease"),terminal=true)) close()', 'release terminal response'],
  ['BrowserLease.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserLease.kt', 'private val used = mutableSetOf<String>()', 'unbounded used set'],
  ['BrowserLease.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserLease.kt', 'fun occupied(task: String)', 'occupied check'],
  ['BrowserLease.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserLease.kt', 'grant = Grant(task,id,question,clock()+30000)', '30s grant ttl'],
  ['BrowserLease.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserLease.kt', 'if (!matches(task, lease) || (manual && !terminal)) return false', 'release only matches owner'],
  ['BrowserLease.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserLease.kt', 'used.add(g.id)', 'used id recorded after claim'],
  ['BrowserLease.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserLease.kt', 'fun clear() { invalidate(); owner = null; token = null; manual = false; needsInspect = false }', 'clear keeps used'],
  ['BrowserLease.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserLease.kt', 'fun approve(task:String, id:String, question:String)', 'approve signature'],
  ['BrowserLease.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserLease.kt', 'fun claim(cmd: BrowserCommand, id:String?, lease:String? = null): Long', 'claim signature'],
  ['BrowserPage.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserPage.kt', 'handler.postDelayed(requireNotNull(deadline),10000)', 'page load 10s timeout'],
  ['BrowserPage.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserPage.kt', 'override fun onRenderProcessGone', 'renderer gone callback'],
  ['BrowserPage.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserPage.kt', 'changed("gone")', 'renderer gone status'],
  ['BrowserPage.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserPage.kt', 'fun pause()', 'pause cancels network'],
  ['BrowserPage.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserPage.kt', 'fun destroy()', 'page destroy'],
  ['bunny_browser.dart', 'dsh-go/app/lib/bunny/bunny_browser.dart', 'final active = ModalRoute.isCurrentOf(context) != false;', 'card active route guard'],
  ['bunny_browser.dart', 'dsh-go/app/lib/bunny/bunny_browser.dart', 'active && Platform.isAndroid', 'platform view only when active'],
  ['bunny_browser.dart', 'dsh-go/app/lib/bunny/bunny_browser.dart', "viewType: 'minimax/browser'", 'platform view type'],
  ['bunny_browser.dart', 'dsh-go/app/lib/bunny/bunny_browser.dart', "if (automatic && response == 'occupied') throw BunnyBrowserOccupied();", 'occupied retry class'],
  ['bunny_browser.dart', 'dsh-go/app/lib/bunny/bunny_browser.dart', 'class BunnyBrowserDispatch', 'auto dispatch widget'],
  ['bunny_browser.dart', 'dsh-go/app/lib/bunny/bunny_browser.dart', 'await BunnyBrowser.approve(r.sessionId, r.requestId, item.question, valid, item.resolve);', 'legacy auto dispatch lacks automatic flag'],
  ['bunny_home.dart', 'dsh-go/app/lib/bunny/bunny_home.dart', "final browserTask = (BunnyBrowser.state.value?['task'] as String?) ??", 'main shows current owner card'],
  ['bunny_home.dart', 'dsh-go/app/lib/bunny/bunny_home.dart', 'child = BunnyBrowserCard(task: browserTask!, call: _browserCall);', 'main card uses current owner'],
  ['bunny_home.dart', 'dsh-go/app/lib/bunny/bunny_home.dart', 'void _browserChanged()', 'browser changed listener'],
  ['bunny_task_detail.dart', 'dsh-go/app/lib/bunny/bunny_task_detail.dart', "if (BunnyBrowser.state.value?['task'] == widget.sessionId || BunnyBrowser.summary(widget.sessionId)!=null)", 'task card only for owner or summary'],
  ['bunny_task_detail.dart', 'dsh-go/app/lib/bunny/bunny_task_detail.dart', 'BunnyBrowserCard(task: widget.sessionId, call: widget.call),', 'task card slot'],
  ['bunny_foreground.dart', 'dsh-go/app/lib/bunny/bunny_foreground.dart', 'for (final row in history.approvals)', 'main approvals iterated first'],
  ['bunny_foreground.dart', 'dsh-go/app/lib/bunny/bunny_foreground.dart', 'for (final entry in _taskRequests)', 'task approvals iterated second'],
  ['bunny_foreground.dart', 'dsh-go/app/lib/bunny/bunny_foreground.dart', '_webQueue = _webQueue.then((_) => grant());', 'serial web grant queue'],
  ['bunny_foreground.dart', 'dsh-go/app/lib/bunny/bunny_foreground.dart', 'await BunnyBrowser.approve(r.sessionId, id, q, valid, submit, automatic: true);', 'foreground automatic approve'],
  ['bunny_foreground.dart', 'dsh-go/app/lib/bunny/bunny_foreground.dart', 'on BunnyBrowserOccupied', 'occupied reconsideration'],
  ['bunny_foreground.dart', 'dsh-go/app/lib/bunny/bunny_foreground.dart', '_attemptedGrants.remove(id);', 'occupied retry'],
  ['bunny-browser.mjs', 'dsh-go/tooling/android-node-probe/bunny-browser.mjs', "export const MAIN_BROWSER='bunny_main';", 'main browser owner id'],
  ['bunny-browser.mjs', 'dsh-go/tooling/android-node-probe/bunny-browser.mjs', 'export function browserOwner(run)', 'browser owner rule'],
  ['bunny-browser.mjs', 'dsh-go/tooling/android-node-probe/bunny-browser.mjs', 'export async function browserResult(run,client,signal,params,approval,frames)', 'browser result binding'],
  ['bunny-browser.mjs', 'dsh-go/tooling/android-node-probe/bunny-browser.mjs', 'export function browserPolicy()', 'capability latch'],
  ['bunny-preview.mjs', 'dsh-go/tooling/android-node-probe/bunny-preview.mjs', 'export function createApprovalQueue(busy)', 'approval FIFO'],
  ['bunny-preview.mjs', 'dsh-go/tooling/android-node-probe/bunny-preview.mjs', "web:{browser:'release',session,lease}", 'node release command'],
  ['bunny-preview.mjs', 'dsh-go/tooling/android-node-probe/bunny-preview.mjs', 'releaseBrowser(payload.sessionId);', 'task end release'],
  ['bunny-preview.mjs', 'dsh-go/tooling/android-node-probe/bunny-preview.mjs', "if(status!=='completed' && run.browserLease===browserLeases.get(MAIN_BROWSER)?.lease)releaseBrowser(MAIN_BROWSER);", 'main failed release'],
  ['NativeModelBroker.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/model/NativeModelBroker.kt', 'if (request.web?.optString("browser") == "release")', 'release bypasses model resolution'],
  ['NativeModelBroker.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/model/NativeModelBroker.kt', 'if (request.web?.has("phone") == true || request.web?.has("browser") == true)', 'browser web routing'],
  ['BotRuntimeExecution.kt', 'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BotRuntimeExecution.kt', 'browser = if (preview) io.github.ccch1mneyyy.dsh_app.bot.BunnyBrowser::command else null', 'native broker browser binding'],
  ['v13-permission-runtime.md', 'docs/qa/v13-permission-runtime.md', '应用前台包括设置、工作台、其他任务页', 'foreground includes settings workbench other tasks'],
];

export function checkAnchors(root) {
  return ANCHORS.map(([id, rel, needle, label]) => {
    const file = path.join(root, rel);
    let line = null;
    let ok = false;
    try {
      const source = fs.readFileSync(file, 'utf8');
      const index = source.indexOf(needle);
      if (index >= 0) {
        ok = true;
        line = source.slice(0, index).split('\n').length;
      }
    } catch (_) {}
    return { id, file: rel, label, needle, ok, line };
  });
}

export function fileHashes(root) {
  const rels = [
    'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BunnyBrowser.kt',
    'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserLease.kt',
    'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserPage.kt',
    'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/bot/BrowserFlow.kt',
    'dsh-go/app/lib/bunny/bunny_browser.dart',
    'dsh-go/app/lib/bunny/bunny_foreground.dart',
    'dsh-go/app/lib/bunny/bunny_home.dart',
    'dsh-go/app/lib/bunny/bunny_task_detail.dart',
    'dsh-go/tooling/android-node-probe/bunny-browser.mjs',
    'dsh-go/tooling/android-node-probe/bunny-preview.mjs',
    'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/model/NativeModelBroker.kt',
    'dsh-go/app/android/app/src/main/kotlin/io/github/ccch1mneyyy/dsh_app/runtime/BotRuntimeExecution.kt',
  ];
  const out = {};
  for (const rel of rels) {
    try { out[rel] = sha256File(path.join(root, rel)); } catch (_) { out[rel] = null; }
  }
  return out;
}
