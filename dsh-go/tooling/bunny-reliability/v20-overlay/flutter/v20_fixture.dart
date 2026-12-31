// SPDX-License-Identifier: AGPL-3.0-only
// Synthetic controller/native/Node substitutes for independent V20 overlay QA.
// No real backend, device, account, key or paid service is used.
import 'dart:async';
import 'package:dsh_app/bunny/bunny_skydive.dart';

const String kAppA = 'qa.synthetic.one';
const String kAppB = 'qa.synthetic.two';
const String kBinding = 'qa-synthetic-binding';

class FakeNative {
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
      default:
        return null;
    }
  }

  Future<Object?> navigation(String method, Map<String, dynamic> data) async {
    if (method == 'skyCapabilities') return {'navigation': true};
    throw StateError('unexpected_navigation:' + method);
  }
}

class FakeNode {
  FakeNode({List<Map<String, dynamic>>? models, Map<String, dynamic>? selection})
    : models = models ?? [
        {
          'providerId': 'qa-synthetic',
          'modelId': 'qa-model',
          'label': 'QA Synthetic Model',
          'efforts': ['none', 'high'],
        },
      ],
      selection = selection ?? {'providerId': 'qa-synthetic', 'modelId': 'qa-model'};

  final List<Map<String, dynamic>> models;
  Map<String, dynamic> selection;
  final String sessionId = 'qa-session';
  String runId = '';
  int revision = 1;
  int seq = 1;
  String phase = 'ready';
  String app = kAppA;
  String targetId = 'qa:1';
  String pageId = 'page-1';
  bool rejectResume = false;
  bool rejectInputOnTargetMismatch = false;
  bool closed = false;
  final List<Map<String, dynamic>> calls = [];

  Map<String, dynamic> scope() => {'sessionId': sessionId, 'runId': runId, 'revision': revision};

  Map<String, dynamic> snapshot([Map<String, dynamic> extra = const {}]) => {
    'sessionId': sessionId,
    'runId': runId,
    'revision': revision,
    'seq': seq,
    'phase': phase,
    'activity': null,
    'caption': null,
    'approval': null,
    'issue': null,
    'pending': false,
    ...extra,
  };

  Future<Map<String, dynamic>> call(String path, [Map<String, dynamic>? body]) async {
    final b = Map<String, dynamic>.from(body ?? {});
    calls.add(b);
    if (path != 'skydive') throw StateError('unexpected_path:$path');
    final op = b['op'];
    if (op == 'open') {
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
    if (closed) throw StateError('expired');
    if (op == 'configure') {
      // Production configure carries no session scope; it mutates the current
      // in-memory session and returns catalog + snapshot.
      selection = Map<String, dynamic>.from(b['selection'] as Map);
      revision++;
      seq++;
      return snapshot({
        'binding': kBinding,
        'models': models.map((m) => Map<String, dynamic>.from(m)).toList(),
        'selection': Map<String, dynamic>.from(selection),
      });
    }
    if (b['sessionId'] != sessionId || b['runId'] != runId || b['revision'] != revision) {
      throw StateError('expired');
    }
    switch (op) {
      case 'pause':
        revision++;
        seq++;
        phase = b['status'] == 'stopped' ? 'paused' : 'takeover';
        return snapshot();
      case 'foreground':
        if (b['navigation'] != true) throw StateError('target_required');
        // Production Node returns the stored snapshot without wake() when the
        // exact targetId/pageId pair is unchanged.
        if (targetId != b['targetId'] || pageId != b['pageId']) {
          app = b['app'] as String;
          targetId = b['targetId'] as String;
          pageId = b['pageId'] as String;
          seq++;
        }
        return snapshot();
      case 'resume':
        if (rejectResume) throw StateError('expired');
        seq++;
        phase = 'ready';
        return snapshot();
      case 'select':
        seq++;
        revision++;
        return snapshot({
          'binding': kBinding,
          'models': models.map((m) => Map<String, dynamic>.from(m)).toList(),
          'selection': Map<String, dynamic>.from(selection),
        });
      case 'input':
        if (rejectInputOnTargetMismatch &&
            (b['targetId'] != targetId || b['app'] != app || b['pageId'] != pageId)) {
          closed = true; // production Node close(); fail('target_required')
          throw StateError('target_required');
        }
        seq++;
        return snapshot();
      case 'watch':
        return snapshot();
      case 'commit':
      case 'check':
      case 'deny':
      case 'reobserve':
        seq++;
        return snapshot();
      default:
        seq++;
        return snapshot();
    }
  }
}
