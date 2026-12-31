// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic V20.1 controller/native/Node substitutes for independent overlay QA.
// No real backend, device, account, key, screenshot or paid service is used.
import 'dart:async';
import 'package:dsh_app/bunny/bunny_skydive.dart';

const String kAppA = 'qa.synthetic.one';
const String kAppB = 'qa.synthetic.two';
const String kBinding = 'qa-synthetic-binding';

class FakeNativeV201 {
  final List<String> methods = [];
  final List<Map<String, dynamic>> calls = [];
  final List<Map<String, dynamic>> renders = [];
  bool ready = true;
  String app = kAppA;
  String targetId = 'qa:1';
  String pageId = 'page-1';
  int closes = 0;

  Future<Object?> call(String method, Map<String, dynamic> data) async {
    methods.add(method);
    calls.add({'method': method, ...Map<String, dynamic>.from(data)});
    switch (method) {
      case 'open':
        return {'sessionId': data['sessionId']};
      case 'close':
        closes++;
        return true;
      case 'render':
        renders.add(Map<String, dynamic>.from(data));
        return true;
      case 'target':
        return {
          'sessionId': data['sessionId'],
          'runId': data['runId'],
          'revision': data['revision'],
          'ready': ready,
          'app': app,
          'targetId': targetId,
          'pageId': pageId,
        };
      case 'phoneApprove':
        return false;
      case 'phoneRevoke':
        return null;
      case 'halt':
      case 'handoff':
        return {'commandId': data['commandId'], 'status': 'stopped'};
      default:
        return null;
    }
  }

  Future<Object?> navigation(String method, Map<String, dynamic> data) async {
    if (method == 'skyCapabilities') return {'navigation': true};
    if (method == 'skySwitch') {
      return {'commandId': data['commandId'], 'status': 'stopped', 'arrival': 'qa:next'};
    }
    throw StateError('unexpected_navigation:' + method);
  }
}

class FakeNodeV201 {
  FakeNodeV201({
    List<Map<String, dynamic>>? models,
    Map<String, dynamic>? selection,
  }) : models =
           models ??
           [
             {
               'providerId': 'qa-synthetic',
               'modelId': 'qa-model',
               'label': 'QA Synthetic Model',
               'efforts': ['none', 'high'],
             },
             {
               'providerId': 'qa-synthetic',
               'modelId': 'qa-model-2',
               'label': 'QA Synthetic Model 2',
               'efforts': ['none', 'high'],
             },
           ],
       selection =
           selection ?? {'providerId': 'qa-synthetic', 'modelId': 'qa-model'};

  final List<Map<String, dynamic>> models;
  Map<String, dynamic> selection;
  String sessionId = 'qa-session';
  String runId = 'run-1';
  int revision = 1;
  int seq = 1;
  String phase = 'ready';
  String taskState = 'idle';
  String app = kAppA;
  String targetId = 'qa:1';
  String pageId = 'page-1';
  bool closed = false;
  bool uncertain = false;
  int completed = 0;
  int unknown = 0;
  Map<String, dynamic>? approval;
  String? issue;
  bool pending = false;

  // Fault injection used by the tests. All rejections are in-band (protocol 2).
  bool rejectResume = false;
  String? rejectNextInput;
  bool resumeWrongOrder = false;
  bool resumeNotAccepted = false;
  bool submitWrongCommand = false;
  bool submitNotAccepted = false;
  bool pauseSetsUncertain = false;
  bool staleNextResult = false;

  final List<String> ops = [];
  final List<Map<String, dynamic>> calls = [];
  final Set<String> submissions = {};

  Map<String, dynamic> scope() => {
    'sessionId': sessionId,
    'runId': runId,
    'revision': revision,
  };

  Map<String, dynamic> snapshot([Map<String, dynamic> extra = const {}]) => {
    'sessionId': sessionId,
    'runId': runId,
    'revision': revision,
    'seq': seq,
    'phase': phase,
    'taskState': taskState,
    'paused': uncertain || phase == 'paused' || phase == 'takeover',
    'activity': null,
    'caption': null,
    'approval': approval,
    'issue': issue,
    'completed': completed,
    'unknown': unknown,
    'pending': pending,
    'metrics': <String, dynamic>{},
    ...extra,
  };

  Map<String, dynamic> refusal(String code) => {
    ...snapshot(),
    'accepted': false,
    'rejection': uncertain ? 'phone_outcome_unknown' : code,
  };

  Future<Map<String, dynamic>> call(String path, [Map<String, dynamic>? body]) async {
    final b = Map<String, dynamic>.from(body ?? {});
    calls.add(b);
    final op = b['op'];
    ops.add('$op');
    if (path != 'skydive') throw StateError('unexpected_path:' + path);
    if (op == 'open') {
      phase = 'ready';
      taskState = 'idle';
      return snapshot({
        'binding': kBinding,
        'models': models.map((m) => Map<String, dynamic>.from(m)).toList(),
        'selection': Map<String, dynamic>.from(selection),
      });
    }
    if (op == 'catalog') {
      return {
        'binding': kBinding,
        'models': models.map((m) => Map<String, dynamic>.from(m)).toList(),
        'selection': Map<String, dynamic>.from(selection),
      };
    }
    if (op == 'close') {
      closed = true;
      return {'closed': true};
    }
    if (closed) return {'closed': true};
    if (op == 'configure') {
      selection = Map<String, dynamic>.from(b['selection'] as Map);
      revision++;
      seq++;
      return snapshot({
        'binding': kBinding,
        'models': models.map((m) => Map<String, dynamic>.from(m)).toList(),
        'selection': Map<String, dynamic>.from(selection),
      });
    }
    if (b['sessionId'] != sessionId) return refusal('expired');
    if (b['runId'] != runId || b['revision'] != revision) {
      return refusal('expired');
    }
    if (staleNextResult) {
      staleNextResult = false;
      final stale = snapshot();
      stale['seq'] = seq - 1;
      return stale;
    }
    switch (op) {
      case 'watch':
        return snapshot();
      case 'foreground':
        if (b['invalidateOnly'] == true) {
          return snapshot();
        }
        if (b['navigation'] != true) return refusal('target_required');
        if (b['targetId'] != targetId || b['pageId'] != pageId || b['app'] != app) {
          app = b['app'] as String;
          targetId = b['targetId'] as String;
          pageId = b['pageId'] as String;
          seq++;
        }
        return snapshot();
      case 'pause':
      case 'cancel':
        revision++;
        seq++;
        if (op == 'cancel') {
          phase = 'ended';
          taskState = 'cancelled';
        } else if (pauseSetsUncertain) {
          uncertain = true;
          phase = 'takeover';
          taskState = 'unknown';
          unknown = 1;
          issue = 'phone_outcome_unknown';
          pending = false;
        } else {
          phase = b['status'] == 'stopped' ? 'paused' : 'takeover';
          taskState = phase == 'paused' ? 'paused' : 'takeover';
        }
        return snapshot();
      case 'resume':
        if (rejectResume) return refusal('phone_outcome_unknown');
        if (resumeNotAccepted) {
          return {...snapshot(), 'accepted': false, 'order': b['order']};
        }
        if (resumeWrongOrder) {
          seq++;
          return {
            ...snapshot(),
            'accepted': true,
            'order': (b['order'] as int) + 7,
          };
        }
        phase = 'ready';
        taskState = 'idle';
        seq++;
        return {...snapshot(), 'accepted': true, 'order': b['order']};
      case 'select':
        selection = Map<String, dynamic>.from(b['selection'] as Map);
        revision++;
        seq++;
        issue = null;
        return snapshot({
          'binding': kBinding,
          'models': models.map((m) => Map<String, dynamic>.from(m)).toList(),
          'selection': Map<String, dynamic>.from(selection),
        });
      case 'input':
        if (rejectNextInput != null) {
          final code = rejectNextInput!;
          rejectNextInput = null;
          return refusal(code);
        }
        if (submitNotAccepted) {
          return {
            ...snapshot(),
            'accepted': false,
            'commandId': b['commandId'],
            'order': b['order'],
          };
        }
        if (submitWrongCommand) {
          seq++;
          return {
            ...snapshot(),
            'accepted': true,
            'commandId': 'qa-wrong-command',
            'order': b['order'],
          };
        }
        final command = b['commandId'];
        if (command is String) {
          if (submissions.contains(command)) return refusal('expired');
          submissions.add(command);
        }
        seq++;
        taskState = 'running';
        return {
          ...snapshot(),
          'accepted': true,
          'commandId': command,
          'order': b['order'],
        };
      case 'deny':
      case 'reobserve':
      case 'check':
      case 'commit':
      default:
        seq++;
        return snapshot();
    }
  }
}
