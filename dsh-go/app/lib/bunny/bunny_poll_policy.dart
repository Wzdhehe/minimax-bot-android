// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:convert';

/// Count consecutive identical replies, never elapsed time or total attempts.
class BunnyPollPace {
  int _quiet = 0;

  void observe({required bool changed}) {
    if (changed) {
      _quiet = 0;
    } else if (_quiet < 8) {
      _quiet++;
    }
  }

  Duration delay(int normalMs, int ceilingMs) => Duration(
    milliseconds: _quiet >= 8
        ? ceilingMs
        : _quiet >= 4
        ? (normalMs + ceilingMs) ~/ 2
        : normalMs,
  );
}

/// Compare only the small JSON projection passed by the caller. Never include
/// event history. Keep one in-memory snapshot, without persisting or logging it.
class BunnyPollSnapshot {
  String? _previous;

  bool update(Object? projection) {
    final next = jsonEncode(projection);
    if (next == _previous) return false;
    _previous = next;
    return true;
  }
}
