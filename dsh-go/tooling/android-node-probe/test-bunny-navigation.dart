// SPDX-License-Identifier: AGPL-3.0-only
import '../../app/lib/bunny/bunny_skydive.dart';

Future<void> main() async {
  for (final mode in ['ok', 'denied', 'late']) {
    const scope = {'sessionId': 'overlay', 'runId': 'task', 'revision': 1};
    const from = {'app': 'one.app', 'targetId': 'old', 'pageId': 'p1'};
    const to = {
      'app': 'two.app',
      'targetId': 'fresh',
      'pageId': 'p2',
      'foreground': 'two.app',
    };
    int seq = 0, switches = 0;
    final commits = <SkyData>[];
    final c = BunnySkydiveController(
      call: (path, [body]) async {
        assert(path == 'skydive');
        final op = body!['op'];
        if (op == 'input') assert(body['navigation'] == true);
        if (op == 'check')
          return {'admitted': true, 'commandId': 'c', 'remainingMs': 1000};
        if (op == 'commit') commits.add(body);
        return {
          ...scope,
          'seq': ++seq,
          if (op == 'input')
            'approval': {
              ...from,
              'op': 'phone_flow',
              'commandId': 'c',
              'destination': 'two.app',
              'nextRunId': 'task',
            },
        };
      },
      native: (method, args) async {
        assert(method != 'handoff');
        if (method == 'target') return {...scope, ...from, 'ready': true};
        return null;
      },
      settings: (method, args) async =>
          throw StateError('unexpected phone grant'),
      navigation: (method, args) async {
        if (method == 'skyCapabilities') return {'navigation': true};
        assert(
          method == 'skySwitch' &&
              args['targetId'] == 'old' &&
              args['destination'] == 'two.app',
        );
        switches++;
        return {
          'status': mode == 'denied' ? 'stale' : 'stopped',
          'arrival': to,
          'commandId': mode == 'late' ? 'retired' : 'c',
        };
      },
    );
    await c.open();
    await c.event({...scope, 'type': 'submit', 'text': 'goal'});
    for (int i = 0; i < 2; i++) {
      await c.event({...scope, 'type': 'approve', 'commandId': 'c'});
    }
    assert(switches == 1 && commits.length == 1);
    assert(
      commits.single['status'] ==
          {'ok': 'stopped', 'denied': 'stale', 'late': 'unknown'}[mode],
    );
    assert((commits.single['arrival'] == to) == (mode == 'ok'));
    await c.close();
  }
  print(
    'Dart ordinary navigation: scoped switch, refusal, late and duplicate replies passed',
  );
}
