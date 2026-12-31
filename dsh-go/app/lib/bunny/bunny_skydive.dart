// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:flutter/services.dart';

typedef SkyData = Map<String, dynamic>;
typedef SkyCall = Future<SkyData> Function(String, [SkyData?]);
typedef SkyNative = Future<Object?> Function(String, SkyData);

class _Press {
  _Press(this.id, this.run, this.revision, this.target);
  final String id, run, target;
  final int revision;
  bool started = false, released = false;
  String? text;
}

class BunnySkydiveController {
  BunnySkydiveController({required this.call, SkyNative? native, SkyNative? settings, SkyNative? navigation})
    : _navigation = navigation ?? (native == null ? _route : null),
      _native = native ?? _channel.invokeMethod<Object?>,
      _settings = settings ?? const MethodChannel('minimax/bot-settings').invokeMethod<Object?>,
      _installed = native == null {
    if (_installed) {
      _owner = this;
      _channel.setMethodCallHandler((m) async {
        if (m.method == 'foregroundChanged' && m.arguments is Map) {
          return event({...Map<String, dynamic>.from(m.arguments as Map), 'type': 'foregroundChanged'});
        }
        if (m.method != 'event' || m.arguments is! Map) return false;
        return nativeEvent(Map<String, dynamic>.from(m.arguments as Map));
      });
    }
  }
  static const _channel = MethodChannel('bunny/skydive');
  static BunnySkydiveController? _owner;
  static Future<Object?> _route(String method, SkyData body) =>
      const MethodChannel('bunny/duplex').invokeMethod<Object?>('dispatch', {'method': method, 'payload': body});
  final SkyNative? _navigation;
  final SkyCall call;
  final SkyNative _native, _settings;
  final bool _installed;
  bool _disposed = false;
  int _epoch = 0, _order = 0, _serial = 0, _captionSeq = 0;
  int? _watching;
  Future<void> _arrival = Future.value();
  Future<void>? _opening;
  SkyData _state = {};
  final _seen = <String>{};
  final _presses = <String, _Press>{};
  final _commands = <String>{};
  String? get _id => _state['sessionId'] as String?;
  bool _valid(int ticket) => !_disposed && ticket == _epoch;
  SkyData get _scope => {
    for (final k in ['sessionId', 'runId', 'revision']) k: _state[k],
  };
  Future<SkyData> _request(String op, [SkyData? data]) => call('skydive', {'protocol': 2, 'op': op, ..._scope, ...?data});
  Future<SkyData> catalog() => call('skydive', {'op': 'catalog'});
  Future<void> configure(String binding, SkyData selection) async {
    final epoch = _epoch;
    final result = await call('skydive', {'op': 'configure', 'binding': binding, 'selection': selection});
    if (_id != null && _valid(epoch)) await _apply(result, epoch);
  }

  Future<void> open() => _opening ??= _open().whenComplete(() => _opening = null);
  Future<void> _open() async {
    if (_disposed) return;
    final epoch = _epoch;
    try {
      if (_id == null) {
        final result = await _request('open');
        if (!_valid(epoch)) {
          if (result['sessionId'] != null) await call('skydive', {'op': 'close', 'sessionId': result['sessionId']});
          return;
        }
        if (result['sessionId'] is! String) throw StateError('unavailable');
        _state = result;
      }
      await _native('open', _scope);
      if (_valid(epoch)) await _render();
    } catch (_) {
      if (_valid(epoch)) await close();
      rethrow;
    }
  }

  Future<void> _render() async {
    final selection = _state['selection'] as Map?;
    final models = _state['models'] as List? ?? const [];
    final label = models
        .whereType<Map>()
        .where((m) => m['providerId'] == selection?['providerId'] && m['modelId'] == selection?['modelId'])
        .firstOrNull?['label'];
    await _native('render', {
      ..._scope, 'seq': _state['seq'], 'models': models, 'selection': selection,
      'modelLabel': label ?? '', 'listening': _presses.values.any((p) => p.started && !p.released),
      // Native owns the editor. A null draft means no edit.
      'draft': null,
      for (final k in ['phase', 'taskState', 'activity', 'caption', 'approval', 'issue', 'completed', 'unknown']) k: _state[k],
    });
  }

  Future<void> _apply(SkyData r, int epoch) async {
    if (!_valid(epoch) || _id == null) return;
    if (r['closed'] == true) {
      await close();
      return;
    }
    final refusal = r['rejection'];
    if (refusal is String && r['sessionId'] == _id && r['revision'] == _state['revision'] &&
        r['seq'] == _state['seq']) {
      throw StateError(refusal);
    }
    if (r['sessionId'] != _id ||
        r['seq'] is! int ||
        r['seq'] <= _state['seq'] ||
        r['revision'] is! int ||
        r['revision'] < _state['revision'] ||
        (r['revision'] == _state['revision'] && r['runId'] != _state['runId'])) {
      return;
    }
    if (r['revision'] != _state['revision'] || r['runId'] != _state['runId']) {
      _presses.clear();
    }
    final incoming = r['caption'];
    final caption = incoming is Map && incoming['seq'] is int && incoming['seq'] > _captionSeq
        ? {
            for (final k in ['replyId', 'seq', 'text', 'final', 'waitingForUser']) k: incoming[k],
          }
        : null;
    if (caption != null) _captionSeq = caption['seq'] as int;
    _state = {
      ..._state,
      ...r,
      'caption': incoming == null ? null : caption ?? _state['caption'],
      'approval': r['approval'],
      'issue': refusal ?? r['issue'],
    };
    await _render();
    if (!_valid(epoch)) return;
    if (refusal is String) {
      if (_state['pending'] == true && _watching != epoch) unawaited(_watch(epoch));
      throw StateError(refusal);
    }
    final approval = _state['approval'];
    if (approval is Map && ['cancel', 'pause'].contains(approval['op'])) {
      await _commit(epoch, approval);
    }
    if (_state['pending'] == true && _watching != epoch) unawaited(_watch(epoch));
  }

  Future<void> _watch(int epoch) async {
    _watching = epoch;
    try {
      while (_valid(epoch) && _state['pending'] == true) {
        await _apply(await _request('watch', {'seq': _state['seq']}), epoch);
      }
    } catch (error) {
      await _failure(epoch, error);
    } finally {
      if (_watching == epoch) _watching = null;
    }
  }

  Future<SkyData> _target() async {
    final t = await _native('target', _scope);
    if (t is! Map ||
        t['ready'] != true ||
        t['sessionId'] != _id ||
        t['runId'] != _state['runId'] ||
        t['revision'] != _state['revision'] ||
        t['targetId'] is! String ||
        t['pageId'] is! String ||
        t['app'] is! String) {
      throw StateError('target_required');
    }
    final frame = <String,dynamic>{
      for (final k in ['app', 'targetId', 'pageId']) k: t[k],
    };
    final capabilities = await _navigation?.call('skyCapabilities', {..._scope, ...frame});
    if (_navigation != null && (capabilities is! Map || capabilities['failed'] == true)) {
      throw StateError('target_required');
    }
    if (capabilities is Map && capabilities['navigation'] == true) frame['navigation'] = true;
    return frame;
  }

  Future<void> _submit(int epoch, String text, {bool resume = false, String? targetId,
      String? command, void Function()? accept}) async {
    if (!resume && (text.trim().isEmpty || text.length > 4096)) return;
    // Serialize only the short admission RPC. A model or device wait runs
    // independently via watch and never sits ahead of another transcript.
    final serial = _serial, order = ++_order, revision = _state['revision'];
    final previous = _arrival;
    final accepted = Completer<void>();
    _arrival = accepted.future;
    try {
      await previous;
      if (!_valid(epoch) || serial != _serial || revision != _state['revision']) return;
      final target = await _target();
      if (!_valid(epoch) ||
          revision != _state['revision'] ||
          serial != _serial ||
          targetId != null && targetId != target['targetId']) {
        return;
      }
      if (target['navigation'] == true) {
        await _apply(await _request('foreground', {...target, 'beforeInput': true}), epoch);
        if (!_valid(epoch) || serial != _serial || revision != _state['revision']) return;
        final fresh = await _target();
        if (target.length != fresh.length || target.keys.any((key) => target[key] != fresh[key])) {
          throw StateError('target_changed');
        }
        if (!_valid(epoch) || serial != _serial || revision != _state['revision']) return;
      }
      final result = await _request(resume ? 'resume' : 'input', {
        ...target, 'order': order, if (!resume) 'text': text, if (command != null) 'commandId': command,
      });
      await _apply(result, epoch);
      if (!_valid(epoch) || serial != _serial || revision != _state['revision'] ||
          result['sessionId'] != _id || result['runId'] != _state['runId'] || result['revision'] != revision) return;
      if (resume) {
        if (result['accepted'] == true && result['order'] == order) accept?.call();
      } else if (result['accepted'] == true && result['commandId'] == command && result['order'] == order) {
        accept?.call();
      }
    } finally {
      accepted.complete();
    }
  }

  Future<void> _commit(int epoch, Map approval) async {
    final command = approval['commandId'] as String;
    if (!_commands.add(command)) return;
    final serial = _serial;
    bool valid() => _valid(epoch) && serial == _serial && _state['approval']?['commandId'] == command;
    final control = approval['op'] != 'phone_flow';
    final target = control ? <String, dynamic>{} : await _target();
    if (!valid()) return;
    if (!control && target['targetId'] != approval['targetId']) throw StateError('target_changed');
    if (!control && target['pageId'] != approval['pageId']) {
      await _apply(await _request('reobserve', {...target, 'commandId': command}), epoch);
      return;
    }
    // The approval may have aged while the app was covered. Do not
    // interrupt a live run until the server revalidates the exact offer.
    final check = await _request('check', {...target, 'commandId': command});
    if (!valid()) return;
    if (check['admitted'] != true || check['commandId'] != command) {
      await _apply(check, epoch);
      return;
    }
    final destination = approval['destination'];
    if (destination is String) {
      if (target['navigation'] != true || _navigation == null) {
        await _apply(await _request('deny', {'commandId': command}), epoch);
        return;
      }
      final result = await _navigation('skySwitch', {
        ..._scope, ...target, 'destination': destination, 'commandId': command,
        'nextRunId': approval['nextRunId'], 'remainingMs': check['remainingMs'],
      });
      if (!valid()) return;
      final matched = result is Map && result['commandId'] == command;
      final status = matched && ['stopped', 'stale'].contains(result['status']) ? result['status'] : 'unknown';
      await _apply(await _request('commit', {
        ...target, 'commandId': command, 'status': status,
        if (matched && status == 'stopped') 'arrival': result['arrival'],
      }), epoch);
      return;
    }
    String status = 'stopped';
    if (approval['read'] != true) {
      final result = await _native(control ? 'halt' : 'handoff', {
        ..._scope,
        'commandId': command,
        'nextRunId': approval['nextRunId'], ...target,
        if (control) 'op': approval['op'],
      });
      if (!valid()) return;
      status = result is Map && result['commandId'] == command && ['stopped', 'stale'].contains(result['status'])
          ? result['status']
          : 'unknown';
    }
    final grant = {
      ..._scope, 'overlaySession': _id, 'commandId': command, ...target,
      'id': approval['requestId'], 'question': approval['question'],
    };
    bool granted = false;
    try {
      if (!control && status == 'stopped') {
        final check = await _target();
        if (!valid() || check['targetId'] != target['targetId'] || check['pageId'] != target['pageId']) {
          throw StateError('stale');
        }
        granted = await _settings('phoneApprove', grant) == true;
        if (!granted || !valid()) throw StateError('expired');
      }
      final result = await _request('commit', {...target, 'commandId': command, 'status': status});
      if (result['phase'] == 'running' || result['phase'] == 'observing') granted = false;
      await _apply(result, epoch);
    } finally {
      if (granted) await _settings('phoneRevoke', grant);
    }
  }

  // Delivery of an event is distinct from admission of its payload.
  Future<Object> nativeEvent(SkyData e) async {
    if (e['type'] == 'submit' &&
        (e['commandId'] is! String || e['targetId'] is! String || e['commandId'].isEmpty)) {
      return {'commandId': e['commandId'], 'accepted': false};
    }
    var accepted = false;
    final handled = await event(e, accept: () => accepted = true);
    if (e['type'] == 'submit') return {'commandId': e['commandId'], 'accepted': accepted};
    if (e['type'] == 'resume') return accepted;
    return handled;
  }

  Future<void> _failure(int epoch, Object error) async {
    if (!_valid(epoch)) return;
    final code = error is StateError ? error.message : error is PlatformException ? error.code : null;
    if (const {'expired', 'target_required', 'target_changed', 'stale', 'phone_busy', 'invalid_action',
        'model_changed', 'phone_outcome_unknown'}.contains(code)) {
      _state['issue'] = _state['taskState'] == 'unknown' ? 'phone_outcome_unknown' : code;
      await _render();
    } else {
      await close();
    }
  }

  Future<bool> _foreground(int epoch, SkyData e) async {
    final serial = ++_serial;
    _presses.clear();
    if (e['ready'] != true) return true;
    final previous = _arrival;
    final done = Completer<void>();
    _arrival = done.future;
    bool current() => _valid(epoch) && serial == _serial && e['revision'] == _state['revision'];
    try {
      await previous;
      if (!current()) return true;
      SkyData snapshot;
      try {
        snapshot = await _target();
      } on StateError catch (error) {
        if (error.message != 'target_required' || e['targetId'] is! String) rethrow;
        // An IME can hide the real window. Empty fields can only revoke.
        snapshot = {'invalidateOnly': true, 'navigation': true, 'app': '', 'pageId': '', 'targetId': e['targetId']};
      }
      if (!current() || snapshot['targetId'] != e['targetId']) return true;
      await _apply(await _request('foreground', snapshot), epoch);
      return snapshot['invalidateOnly'] != true;
    } finally {
      done.complete();
    }
  }

  Future<bool> event(SkyData e, {void Function()? accept}) async {
    if (_disposed || _id == null || e['sessionId'] != _id) return false;
    final type = e['type'], epoch = _epoch;
    if (['close', 'locked', 'revoked', 'accountChanged', 'targetLost'].contains(type)) {
      await close();
      return true;
    }
    if (e['runId'] != _state['runId'] || e['revision'] != _state['revision']) return false;
    try {
      switch (type) {
        case 'foregroundChanged':
          return await _foreground(epoch, e);
        case 'select':
          final selection = Map<String, dynamic>.from(e['selection'] as Map);
          await _apply(await _request('select', {'selection': selection}), epoch);
        case 'submit':
          if (e['text'] is! String) return false;
          if (e['commandId'] is String && !_commands.add(e['commandId'])) return false;
          await _submit(epoch, e['text'], targetId: e['targetId'] as String?,
              command: e['commandId'] as String?, accept: accept);
        case 'approve':
        case 'deny':
          final a = _state['approval'];
          if (a is! Map || a['commandId'] != e['commandId']) return false;
          if (type == 'approve') {
            await _commit(epoch, a);
          } else {
            await _apply(await _request('deny', {'commandId': a['commandId']}), epoch);
          }
        case 'pause':
        case 'cancel':
          _serial++;
          await _apply(await _request(type, {'status': e['status']}), epoch);
        case 'resume':
          await _submit(epoch, '', resume: true, accept: accept);
        default:
          final id = e['pressId'];
          if (id is! String || id.isEmpty || id.length > 128) return false;
          if (type == 'pressStarted') {
            if (_seen.length >= 4096 || _presses.length >= 8 || !_seen.add(id) || e['targetId'] is! String) {
              return false;
            }
            _presses[id] = _Press(id, e['runId'], e['revision'], e['targetId']);
            return true;
          }
          final p = _presses[id];
          if (p == null || p.run != e['runId'] || p.revision != e['revision']) return false;
          switch (type) {
            case 'pressReleased':
              if (p.released) return false;
              if (!p.started) {
                _presses.remove(id);
              } else {
                p.released = true;
              }
            case 'transcript':
              if (!p.released || p.text != null || e['text'] is! String) return false;
              p.text = e['text'];
            case 'voiceCancelled':
            case 'voiceError':
              _presses.remove(id);
            case 'recordingStarted':
              if (p.released || p.started) return false;
              p.started = true;
              return true;
            case 'recognizing':
              return p.released;
            default:
              return false;
          }
          while (_presses.isNotEmpty && _presses.values.first.text != null) {
            final next = _presses.values.first;
            _presses.remove(next.id);
            await _submit(epoch, next.text!, targetId: next.target);
          }
      }
      return true;
    } catch (error) {
      if (_valid(epoch) && type == 'approve' && _state['approval']?['commandId'] == e['commandId']) {
        _state['approval'] = null;
      }
      await _failure(epoch, error);
      return false;
    }
  }

  Future<void> close() async {
    final id = _id, scope = _scope;
    _epoch++;
    _arrival = Future.value();
    _serial++;
    _captionSeq = 0;
    _state = {};
    _presses.clear();
    _seen.clear();
    _commands.clear();
    if (id == null) return;
    await Future.wait([
      _native('close', scope).then<void>((_) {}).catchError((_) {}),
      call('skydive', {'op': 'close', 'sessionId': id}).then<void>((_) {}).catchError((_) {}),
    ]);
  }

  void dispose() {
    _disposed = true;
    if (identical(_owner, this)) {
      _owner = null;
      _channel.setMethodCallHandler(null);
    }
    unawaited(close());
  }
}
