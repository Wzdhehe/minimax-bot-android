// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_home.dart';

// One owner of automatic grants for the application navigator. A route or
// approval panel may disappear without cancelling a still-current request.
extension _ForegroundApprovals on BunnyHomeState {
  bool get _autoMode => permission == 'auto' || permission == 'bypassPermissions';
  bool get _foreground =>
      mounted &&
      !_backgrounded &&
      !_changingMode &&
      WidgetsBinding.instance.lifecycleState == AppLifecycleState.resumed;

  bool get _trackInbox => !_backgrounded && (_inboxVisible || _autoMode || _workersActive);

  void _dispatchPending() {
    if (!_foreground || widget.taskChat != null || data == null || failed) return;
    final history = _history ??= _ChatHistoryIndex(messages);
    for (final row in history.approvals) {
      final ask = row['ask'];
      final id = row['id'];
      if (id is! String ||
          id.isEmpty ||
          ask is! Map ||
          ask['status'] != 'pending' ||
          ask['steps'] is! List ||
          ask['steps'].length != 1) {
        continue;
      }
      final p = ask['permission'];
      if (p is! Map ||
          p['unavailable'] != null ||
          p['schemaVersion'] != 1 ||
          p['requestId'] is! String ||
          p['digest'] is! String ||
          p['digest'].isEmpty ||
          !p.containsKey('targetVersion') ||
          (p['targetVersion'] != null && p['targetVersion'] is! String) ||
          ask['expiresAt'] is! int ||
          p['expiresAt'] is! int) {
        continue;
      }
      final r = BunnyTaskRequest.fromMap({
        ...Map<String, dynamic>.from(ask),
        'expiresAtMs': ask['expiresAt'],
      }, sessionId: BunnyBrowser.mainOwner);
      if (r.requestId != p['requestId'] || r.steps.length != 1) continue;
      final payload = <String, dynamic>{
        'schemaVersion': 1,
        'requestId': r.requestId,
        'decision': 'allow',
        'digest': p['digest'],
        'targetVersion': p['targetVersion'],
      };
      final epoch = _mainApprovalEpoch;
      _offer(r, () {
        if (epoch != _mainApprovalEpoch) return false;
        final latest = (_history ??= _ChatHistoryIndex(
          messages,
        )).approvals.where((m) => m['id'] == id).firstOrNull?['ask'];
        return latest is Map &&
            latest['status'] == 'pending' &&
            latest['permission']?['unavailable'] == null &&
            latest['permission']?['requestId'] == r.requestId &&
            latest['permission']?['digest'] == payload['digest'] &&
            latest['permission']?['targetVersion'] == payload['targetVersion'] &&
            latest['permission']?['action'] == r.permissionAction &&
            latest['permission']?['risk'] == 'high' &&
            latest['steps'] is List &&
            latest['steps'].length == 1 &&
            latest['steps'][0]['question'] == r.question &&
            approvalDeadline(latest) == taskDeadline(r);
      }, () => _answerPermission(id, 'allow', payload, automaticMode: permission));
    }
    for (final entry in _taskRequests) {
      final r = entry.request;
      if (entry.task.state != 'waiting_approval' || r.version == null || _stoppingWorkers.contains(r.sessionId)) {
        continue;
      }
      _offer(
        r,
        () =>
            !_stoppingWorkers.contains(r.sessionId) &&
            _taskRequests.any((e) {
              final v = e.request;
              return e.task.state == 'waiting_approval' &&
                  v.requestId == r.requestId &&
                  v.sessionId == r.sessionId &&
                  v.version == r.version &&
                  v.kind == r.kind &&
                  v.status == r.status &&
                  v.permissionRisk == r.permissionRisk &&
                  v.permissionAction == r.permissionAction &&
                  v.question == r.question &&
                  taskDeadline(v) == taskDeadline(r);
            }),
        () => _resolveTaskPermissionRequest(r.requestId, 'allow', automaticMode: permission),
      );
    }
  }

  void _offer(BunnyTaskRequest r, bool Function() current, Future<void> Function() submit) {
    final id = r.requestId, q = r.question, mode = permission;
    if (id.isEmpty ||
        q == null ||
        r.status != 'pending' ||
        r.kind != 'permission' ||
        r.permissionRisk != 'high' ||
        r.steps.length > 1 ||
        (r.steps.isNotEmpty && r.steps.single.question != q)) {
      return;
    }
    final web = bunnyBrowserAutomatic('auto', r, q);
    final ubuntu = r.sessionId != BunnyBrowser.mainOwner && _autoMode && isUbuntuTool(r.permissionAction);
    if (!web && !ubuntu && !automaticGeneration(mode, r.permissionAction ?? '', q)) return;
    final epoch = _grantEpoch;
    final ledger = ApprovalLedger.shared;
    final key = ledger.keyFor(id);
    bool valid() =>
        _foreground &&
        !failed &&
        epoch == _grantEpoch &&
        key == ledger.keyFor(id) &&
        permission == mode &&
        !ledger.closed(id) &&
        !ledger.busy(id) &&
        !ledger.uncertain(id) &&
        taskDeadline(r) > DateTime.now().millisecondsSinceEpoch &&
        (!web ||
            (BunnyBrowser.state.value?['manual'] != true &&
                (BunnyBrowser.state.value?['task'] == null ||
                    BunnyBrowser.state.value?['task'] == r.sessionId))) &&
        current();
    if (_attemptedGrants.contains(key) || !valid() || !_granting.add(key)) return;
    // No chat send lock or cross-tool queue. Native BrowserLease is exclusive.
    Future<void> grant() async {
      try {
        if (!valid()) return;
        _grantRevision.value++;
        if (web && !_autoMode) {
          final prefs = await BunnyBrowser.channel.invokeMapMethod('browserSettings');
          if (!valid()) return;
          if (prefs?['enabled'] != true || prefs?['publicAuto'] != true) {
            _rememberAttempt(key);
            return;
          }
        }
        if (!valid()) return;
        _rememberAttempt(key);
        if (web) {
          try {
            await BunnyBrowser.approve(r.sessionId, id, q, valid, submit, automatic: true);
          } on BunnyBrowserOccupied {
            // Reconsider on the next owner change or normal inbox update.
            _attemptedGrants.remove(key);
          }
        } else if (ubuntu) {
          await tryUbuntuGrant(r.sessionId, id, mode, valid, submit);
        } else {
          if (!mounted) return;
          final ok = await BunnyMmx.approve(context, id, q, valid: valid);
          if (!ok) return;
          try {
            if (!valid()) throw StateError('stale_mmx');
            await submit();
          } catch (_) {
            await BunnyMmx.channel.invokeMethod('mmxRevoke', {'id': id});
            rethrow;
          }
        }
      } catch (_) {
        // Never replay an uncertain native grant. Leave explicit controls and
        // the existing receipt reconciler available.
        _rememberAttempt(key);
      } finally {
        _granting.remove(key);
        _grantRevision.value++;
      }
    }

    if (web) {
      _webQueue = _webQueue.then((_) => grant());
    } else {
      unawaited(Future.microtask(grant));
    }
  }

  void _rememberAttempt((String, String) id) {
    _attemptedGrants.add(id);
    if (_attemptedGrants.length > 512) _attemptedGrants.remove(_attemptedGrants.first);
  }
}

final _granting = <(String, String)>{};
final _attemptedGrants = <(String, String)>{};
final _grantRevision = ValueNotifier(0);
