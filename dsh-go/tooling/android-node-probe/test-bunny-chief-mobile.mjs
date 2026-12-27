// SPDX-License-Identifier: AGPL-3.0-only
import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createIndependentReview, createWorkbench } from '../../runtime/minimax-bot-host/bunny-workbench.mjs';
import { createChiefWake } from './bunny-chief-wake.mjs';
import { createChief } from './bunny-chief.mjs';
import { checkEvidence, followupLedger, reviewBridge, observedSources } from './bunny-chief-evidence.mjs';
import { dispatchProject } from './bunny-chief-projects.mjs';
import { coordinatorTools } from './bunny-coordinator.mjs';
import { coordinate } from './bunny-actions.mjs';
import { validatePermissionCard } from './bunny-permissions.mjs';

const pass = JSON.stringify({ verdict: 'pass', reason: '与来源一致' });
const valid = () => true;
const answer = (result) => ({ ok: true, role: 'verifier', result, untrusted: true, truncated: false });
const source = 'https://shop.example/a';
const evidence = (text) =>
  JSON.stringify({ request: '调研手机价格', criteria: '注明价格来源', answer: text, files: [] });

test('verifier must return the agreed envelope, no assistant uses ordinary review, revoked work stops', async () => {
  let count = 0;
  for (const mock of [
    undefined,
    () => answer('text'),
    () => ({ ...answer(pass), truncated: true }),
    () => ({ ...answer(pass), role: 'explore' }),
    () => ({ ok: false, error: 'offline' }),
    () => {
      throw Error();
    },
  ]) {
    assert.equal(
      await checkEvidence({
        helpers: mock,
        content: JSON.stringify({...JSON.parse(evidence('1999元 ' + source)), sources:[{url:source,amounts:['1999'],matched:['1999']}]}),
        signal: new AbortController().signal,
        fallback: async () => {
          count++;
          return pass;
        },
        valid,
      }),
      pass,
    );
  }
  assert.equal(count, 6);
  await assert.rejects(
    checkEvidence({
      helpers: () => answer(pass),
      content: evidence('1999元'),
      signal: new AbortController().signal,
      valid: () => false,
    }),
  );
});

test('a source label without an observed fetch cannot close a citation task', async () => {
  const content = JSON.stringify({
    request: 'Research 0', criteria: 'show the source', answer: 'Source: example.org', files: [], sources: [],
  });
  const review = JSON.parse(await checkEvidence({
    helpers: () => answer(pass), signal: new AbortController().signal, content, valid,
  }));
  assert.equal(review.verdict, 'uncertain');
  assert.match(review.reason, /缺少可核查的来源/);
});

test('only same-round successful source observations corroborate prices, mismatches block pass', async () => {
  const text = '1999元 ' + source;
  const fetch = {
    type: 'tool.finished',
    roundId: 'now',
    payload: {
      name: 'web_fetch',
      status: 'completed',
      result: JSON.stringify({ ok: true, untrusted: true, source, content: '限时价 2999 元' }),
    },
  };
  const sources = observedSources(
    [
      fetch,
      { ...fetch, roundId: 'old' },
      { ...fetch, truncated: true },
      { type: 'message.assistant', roundId: 'now', payload: { turnId: 't' } },
    ],
    't',
    text,
  );
  assert.equal(sources.length, 1);
  assert.deepEqual(sources[0].matched, []);
  const content = JSON.stringify({ ...JSON.parse(evidence(text)), sources });
  assert.equal(
    JSON.parse(
      await checkEvidence({ helpers: () => answer(pass), signal: new AbortController().signal, content, valid }),
    ).verdict,
    'uncertain',
  );
});

test('phones A supported, B asks original session for price source, C failed, X isolated, restart no replay', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'chief-'));
  const file = join(dir, 'state.db');
  let db = new DatabaseSync(file);
  t.after(() => {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  });
  db.exec(`CREATE TABLE preview_messages(id TEXT PRIMARY KEY);
    CREATE TABLE bunny_task_reports(report_key TEXT PRIMARY KEY,session_id TEXT,main_session_id TEXT,
      message_id TEXT,delivered_at_ms INTEGER,state TEXT,title TEXT,text TEXT,error TEXT,dedupe_key TEXT);`);
  const board = createWorkbench({ db, session: { listSpaces: async () => [] } });
  await board.change({
    op: 'settings',
    slots: 2,
    autoWake: true,
    autoReview: true,
    autoRework: true,
    revision: 0,
  });
  const sessions = new Map(),
    logs = new Map(),
    charges = [],
    sent = [],
    assessments = [],
    notifications = [],
    calls = [];
  const scope = (id) => (id === 'X' ? 'private' : 'phones');
  const events = { latestSeq: (id) => logs.get(id).length, list: (id) => ({ events: logs.get(id) }) };
  const query = {
    getTask: async ({ sessionId }) => ({ task: sessions.get(sessionId), events: logs.get(sessionId) }),
  };
  const reserve = followupLedger(db);
  const reviews = createIndependentReview({
    db,
    events,
    files: () => [],
    getTask: async (id) => sessions.get(id),
    ask: (system, content, signal, automatic, valid) =>
      checkEvidence({
        system,
        content,
        signal,
        valid,
        helpers: async (params) => {
          calls.push(params);
          return answer(JSON.parse(content).answer==='2299元'
            ? JSON.stringify({verdict:'uncertain',reason:'缺少可核查的来源，请补充原始出处、日期及对应的价格或事实，无法核实时标明未知。',followup:'request_sources'})
            : pass);
        },
        fallback: () => assert.fail(),
      }),
    rework: async (id, turn, reason, check) => {
      assert.ok(check());
      reserve(id, turn, reason, () => charges.push(id));
      sent.push(id);
      sessions.get(id).state = 'queued';
    },
  });
  const bridge = reviewBridge({
    db,
    query,
    events,
    files: () => [],
    settings: board.read,
    scope,
    reviews,
    needsReview: () => true,
    enabled: valid,
  });
  const open = () =>
    createChiefWake({
      db,
      main: 'root',
      scope,
      ready: async () => true,
      inspect: bridge.inspect,
      assess: async (_, rows) => {
        assessments.push(rows);
        return rows.some((r) => r.review.superseded)
          ? 'B 补证中，C 等待批准'
          : '已核价格中 A 最低，C 失败未参与比较';
      },
      onResult: (rows, silent) => {
        if (!silent) notifications.push(rows.at(-1).key);
      },
    });
  let wake = open();
  const deliver = (id, text, round, state = 'completed') => {
    const key = id + round;
    const task = {
      sessionId: id,
      state,
      turnId: key,
      latestSeq: 2,
      goal: '调研手机价格',
      doneWhen: ['注明价格来源'],
    };
    sessions.set(id, task);
    const url = id === 'B' ? 'https://shop.example/b' : source;
    logs.set(id, [
      ...(text.includes(url) ? [{type:'tool.finished',roundId:key,payload:{
        name:'web_fetch',status:'completed',result:{ok:true,untrusted:true,source:url,content:text}
      }}] : []),
      { type: 'message.assistant', roundId: key, payload: { turnId: key, text } },
      { type: 'task.ended', roundId: key },
    ]);
    db.prepare('INSERT INTO preview_messages VALUES(?)').run(key);
    db.prepare("INSERT INTO bunny_task_reports VALUES(?,?,'root',?,NULL,?,?,?,?,?)").run(
      key,
      id,
      key,
      state,
      id,
      text,
      state === 'failed' ? 'permission_denied' : null,
      'task:ended:round:' + key,
    );
    db.prepare('UPDATE bunny_task_reports SET delivered_at_ms=? WHERE report_key=?').run(round, key);
    bridge.delivered({ state, sessionId: id, reportKey: key });
  };
  for (const id of ['A', 'B', 'C', 'X']) wake.track(id, 'same-run');
  deliver('A', '1999元 ' + source, 1);
  deliver('B', '2299元', 1);
  deliver('C', 'failure', 1, 'failed');
  deliver('X', 'private ' + source, 1);
  await Promise.all([wake.drain(), wake.drain()]);
  assert.deepEqual(sent, ['B']);
  assert.deepEqual(charges, ['B']);
  assert.ok(calls.every((c) => c.subagent_type === 'verifier' && c.done_when === '注明价格来源'));
  assert.equal(assessments[0][0].review.verdict, 'pass');
  assert.equal(assessments[0][1].review.superseded, true);
  assert.match(assessments[0][2].failureAdvice, /禁止自动重试/);
  assert.ok(!JSON.stringify(assessments[0]).includes('private'));
  await wake.drain();
  assert.deepEqual(
    assessments[1].map((t) => t.id),
    ['X'],
  );
  deliver('B', '2299元 https://shop.example/b', 2);
  await wake.drain();
  assert.deepEqual(
    assessments.at(-1).map((t) => t.id),
    ['A', 'B', 'C'],
  );
  assert.match(wake.reply('B2'), /A 最低/);
  assert.equal(assessments.at(-1)[1].review.verdict, 'pass');
  await wake.close();
  await reviews.close();
  db.close();
  db = new DatabaseSync(file);
  wake = open();
  await wake.drain();
  await wake.close();
  assert.deepEqual(notifications, ['C1', 'X1', 'B2']);
  assert.equal(assessments.length, 3);
  assert.throws(
    () =>
      followupLedger(db)(
        'B',
        'B3',
        '缺少可核查的来源，请补充原始出处、日期及对应的价格或事实，无法核实时标明未知。',
        () => assert.fail(),
      ),
    /already/,
  );
});

test('project binding accepts only a structured non-internal project id', () => {
  const spaces = [
    { id: 'p', name: '购物', goal: '手机价格调研' },
    { id: 'q', name: '其他', goal: '台式机' },
    { id: 'i', name: '内部空间' },
  ];
  assert.equal(dispatchProject(spaces,'q').id,'q');
  for (const bad of ['i','deleted','请调研三款手机价格',undefined]) assert.throws(()=>dispatchProject(spaces,bad));
});

test('creation goes through a real approval, denied/stale grant cannot dispatch; approved assignments share project', async () => {
  const db = new DatabaseSync(':memory:');
  const spaces = [],
    sent = [];
  const board = createWorkbench({
    db,
    session: {
      listSpaces: async () => spaces,
      createSpace: async (fields) => {
        const s = { id: 'new', ...fields };
        spaces.push(s);
        return s;
      },
    },
  });
  const text = '分别调研三款手机价格';
  const model = {
    providerId: 'p',
    modelId: 'm',
    apiFormat: 'openai-completions',
    contextWindow: 200000,
    maxTokens: 1000,
  };
  async function run(permission) {
    const run = {
      model,
      worker: model,
      permission,
      id: 'root',
      source: { kind: 'main', sessionId: 'root' },

    };
    const chief = createChief({
      check() {},
      coordinator: coordinatorTools({ board, models: [], check() {}, onCreated: (s) => (run.spaceId = s.id) }),
    });
    let n = 0;
    await coordinate(
      run,
      {
        input: [{ role: 'user', content: text }],
        check() {},
        chief,
        client: {
          stream({ onEvent }) {
            n++;
            onEvent({
              choices: [
                {
                  delta:
                    n <= 2
                      ? {
                          tool_calls: [
                            {
                              id: 't' + n,
                              function: {
                                name: permission ? 'assignment_create' : 'bunny_task_space_create',
                                arguments: JSON.stringify(permission ? {prompt:'phone '+n} : {name:'手机',goal:text}),
                              },
                            },
                          ],
                        }
                      : { content: 'done' },
                },
              ],
            });
          },
        },
        createTask: async ({ run }) => {
          sent.push(run.spaceId);
          return { status: 'accepted', sessionId: 'id' + n };
        },
      },
      () => {},
    );
    return run;
  }
  const first = await run();
  const grant = validatePermissionCard(first.ask.permission);
  assert.equal(grant.action, 'bunny_task_space_create');
  await run({ ...grant, allow: false });
  assert.equal(spaces.length, 0);
  assert.deepEqual(sent, []);
  await run({ ...grant, allow: true });
  assert.deepEqual(sent, ['new', 'new']);
  assert.equal(board.read().selected, null);
  await run({ ...grant, allow: true });
  assert.equal(spaces.length, 1);
  assert.equal(sent.length, 2);
  db.close();
});

test('review gates honor disabled automation, risk filter, revoked wake, move and failed tasks', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(
    "CREATE TABLE bunny_task_reports(report_key TEXT,dedupe_key TEXT);INSERT INTO bunny_task_reports VALUES('k','task:ended:round:r')",
  );
  const options = { auto_review: false, auto_rework: false, auto_wake: true, risk_only: false };
  const task = { sessionId: 'id', state: 'completed', turnId: 't' };
  const starts = [];
  let project = 'p';
  const bridge = reviewBridge({
    db,
    settings: () => options,
    enabled: () => true,
    scope: () => project,
    events: { latestSeq: () => 1, list: () => ({ events: [{ type: 'task.ended', roundId: 'r' }] }) },
    query: { getTask: async () => ({ task, events: [] }) },
    files: () => [],
    needsReview: () => false,
    reviews: { status: () => null, start: async (id, turn, opts) => starts.push(opts) },
  });
  async function report(state = 'completed') {
    const row = { state, sessionId: 'id', reportKey: 'k' };
    bridge.delivered(row);
    bridge.delivered(row);
    await bridge.inspect({ id: 'id', key: 'k', state }, new AbortController().signal);
  }
  await report();
  options.auto_review = true;
  options.risk_only = true;
  await report();
  options.risk_only = false;
  await report('failed');
  assert.equal(starts.length, 0);
  await report();
  assert.equal(starts.length, 1);
  assert.equal(starts[0].allowRework, false);
  assert.equal(starts[0].missing('uncertain','不缺少来源，do not request sources'),false);
  assert.equal(starts[0].missing('uncertain','request_sources'),true);
  assert.equal(starts[0].missing('pass','request_sources'),false);
  assert.equal(starts[0].valid(), true);
  options.auto_wake = false;
  assert.equal(starts[0].valid(), false);
  options.auto_wake = true;
  project = 'other';
  assert.equal(starts[0].valid(), false);
  db.close();
});

test('issue reservations roll back with scheduler and reject same turn, duplicate issue, allow continued progress', () => {
  const db = new DatabaseSync(':memory:');
  const reserve = followupLedger(db);
  let charges = 0;
  const charge = () => charges++;
  db.exec('BEGIN');
  assert.throws(
    () =>
      reserve('B', '1', '来源', () => {
        throw Error('disabled');
      }),
    /disabled/,
  );
  db.exec('ROLLBACK');
  reserve('B', '1', '来源', charge);
  assert.throws(() => reserve('B', '1', '日期', charge), /already/);
  assert.throws(() => reserve('B', '2', '来源。', charge), /already/);
  reserve('B', '2', '日期', charge);
  for (let i = 3; i <= 110; i++) reserve('B', String(i), '修订' + i, charge, 'output' + i);
  assert.throws(() => reserve('B', '111', '换个措辞', charge, 'output110'), /no_progress/);
  assert.equal(charges, 110);
  db.close();
});

test('revocation during verifier discards the result without invoking fallback', async () => {
  let enabled = true;
  await assert.rejects(
    checkEvidence({
      content: evidence('1999元 ' + source),
      signal: new AbortController().signal,
      helpers: async () => {
        enabled = false;
        return answer(JSON.parse(pass));
      },
      fallback: () => assert.fail(),
      valid: () => enabled,
    }),
    /cancelled/,
  );
});

test('moving a task discards pending old reports and allows later standalone reports', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE preview_messages(id TEXT PRIMARY KEY);
    CREATE TABLE bunny_workbench(singleton INTEGER,auto_wake INTEGER);
    INSERT INTO bunny_workbench VALUES(1,1);
    CREATE TABLE bunny_task_reports(report_key TEXT PRIMARY KEY,session_id TEXT,main_session_id TEXT,
      message_id TEXT,delivered_at_ms INTEGER,state TEXT,title TEXT,text TEXT,error TEXT);`);
  let project = 'before';
  const seen = [];
  const wake = createChiefWake({
    db,
    main: 'root',
    scope: () => project,
    ready: async () => true,
    assess: async (_, rows) => {
      seen.push(rows.map((r) => r.report));
      return 'ok';
    },
  });
  function enqueue(key) {
    db.prepare('INSERT INTO preview_messages VALUES(?)').run(key);
    db.prepare("INSERT INTO bunny_task_reports VALUES(?,'id','root',?,NULL,'completed','B',?,NULL)").run(
      key,
      key,
      key,
    );
    db.exec('UPDATE bunny_task_reports SET delivered_at_ms=1 WHERE delivered_at_ms IS NULL');
  }
  wake.track('id', 'group');
  enqueue('before');
  project = 'after';
  wake.moved('id');
  enqueue('after');
  await wake.drain();
  await wake.close();
  assert.deepEqual(seen, [['after']]);
  db.close();
});

test('one cohort spanning multiple pages produces only one combined conclusion', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE preview_messages(id TEXT PRIMARY KEY);
    CREATE TABLE bunny_workbench(singleton INTEGER,auto_wake INTEGER);
    INSERT INTO bunny_workbench VALUES(1,1);
    CREATE TABLE bunny_task_reports(report_key TEXT PRIMARY KEY,session_id TEXT,main_session_id TEXT,
      message_id TEXT,delivered_at_ms INTEGER,state TEXT,title TEXT,text TEXT,error TEXT);`);
  const seen = [];
  const wake = createChiefWake({
    db,
    main: 'root',
    scope: () => 'p',
    ready: async () => true,
    assess: async (_, rows) => {
      seen.push(rows.map((r) => r.id));
      return 'ok';
    },
  });
  for (let i = 0; i < 22; i++) {
    const id = String(i);
    wake.track(id, i === 0 || i > 18 ? 'phones' : 'other');
    db.prepare('INSERT INTO preview_messages VALUES(?)').run(id);
    db.prepare("INSERT INTO bunny_task_reports VALUES(?,?,'root',?,NULL,'completed','B',?,NULL)").run(
      id,
      id,
      id,
      id,
    );
    db.prepare('UPDATE bunny_task_reports SET delivered_at_ms=? WHERE delivered_at_ms IS NULL').run(i);
  }
  for (let n = 0; n < 5; n++) await wake.drain();
  await wake.close();
  assert.deepEqual(
    seen.filter((ids) => ids.includes('0')),
    [['0', '19', '20', '21']],
  );
  db.close();
});

test('cancelling a review aborts its verifier without starting a fallback', async () => {
  const controller = new AbortController();
  let received;
  const result = checkEvidence({
    system: 'Verify', content: evidence('1999元 ' + source), valid,
    signal: controller.signal,
    helpers(args, deadline) {
      assert.equal(args.subagent_type, 'verifier');
      received = deadline;
      return new Promise((_, reject) => deadline.addEventListener('abort', () => reject(deadline.reason), { once: true }));
    },
    fallback: () => assert.fail('cancelled reviews must not retry'),
  });
  controller.abort();
  await assert.rejects(result, /review_cancelled/);
  assert.equal(received.aborted, true);
});

test('a price or citation without observed evidence cannot pass', async () => {
  for (const text of ['2299元 https://shop.example/b','来源：商店页面']) {
    const result = await checkEvidence({
      content: JSON.stringify({...JSON.parse(evidence(text)), sources: []}),
      valid, signal: new AbortController().signal, fallback: async () => pass,
    });
    assert.equal(JSON.parse(result).verdict, 'uncertain');
  }
});
