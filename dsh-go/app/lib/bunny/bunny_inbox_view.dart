// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_home.dart';

// Ordered value projection of the Preview inbox. Never compare closures, map
// identity or just requestId. Capture nested lists by value, including order.
Object _actionView(BunnyTaskRequest r) => (
  r.sessionId,
  r.requestId,
  r.kind,
  r.status,
  r.version,
  r.question,
  r.permissionAction,
  r.permissionRisk,
  r.permissionTargetVersion,
  r.permissionExpiresAtMs,
  r.createdAtMs,
  r.resolvedAtMs,
  r.expiresAtMs,
  r.answer,
  r.decision,
  r.outcome,
  jsonEncode([
    for (final step in r.steps)
      [
        step.question,
        step.multiple,
        [
          for (final option in step.options) [option.label, option.description],
        ],
      ],
  ]),
);

Object _entryView(BunnyTaskInboxEntry entry) {
  final t = entry.task;
  return (
    t.sessionId,
    t.title,
    t.userWords,
    t.goal,
    t.state,
    t.error,
    t.spaceId,
    t.spaceName,
    t.updatedAtMs,
    t.latestSeq,
    t.turnId,
    t.requestId,
    _actionView(entry.request),
  );
}

// Reset custom answers and any in-flight card state on semantic replacement.
// Do not include question text or permission details in diagnostic key strings.
class _ActionKey extends ValueKey<Object> {
  _ActionKey(BunnyTaskRequest request, int epoch) : super((epoch, _actionView(request)));

  @override
  String toString() => '[inbox action]';
}

bool _sameViews(List<Object> before, List<Object> after) {
  if (before.length != after.length) return false;
  for (var i = 0; i < before.length; i++) {
    if (before[i] != after[i]) return false;
  }
  return true;
}
