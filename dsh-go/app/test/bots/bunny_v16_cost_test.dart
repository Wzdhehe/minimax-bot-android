// SPDX-License-Identifier: AGPL-3.0-only
// Copy both V16 test files to the baseline and run only this file there.
import 'package:flutter/widgets.dart';
import 'package:flutter_test/flutter_test.dart';

import 'bunny_v16_main_test.dart' show Client, open, row;

void main() {
  for (final append in [false, true]) {
    for (var round = 0; round <= 5; round++) {
      testWidgets('history cost append=$append round=$round', (t) async {
        final c = Client();
        c.state['messages'] = List.generate(90, row);
        c.state['active'] = {'id': 'r', 'read': true, 'progress': 0};
        final h = await open(t, c);
        c.calls.clear();
        c.bytes = 0;
        var reused = 0, replacedRows = 0, builds = 0;
        final old = debugOnRebuildDirtyWidget;
        debugOnRebuildDirtyWidget = (e, initial) {
          if (e == h.context) builds++;
          old?.call(e, initial);
        };
        try {
          for (int i = 1; i <= 5; i++) {
            final before = h.messages;
            final n = 90 + (append ? i : 0);
            c.state['messages'] = List.generate(30, (j) => row(n - 30 + j));
            c.state['active']['progress'] = i;
            await t.pump(const Duration(milliseconds: 355));
            await t.pump();
            expect(h.messages.map((e) => e['id']), List.generate(n, (j) => 'm$j'));
            if (identical(before, h.messages)) {
              reused++;
            } else {
              replacedRows += h.messages.length;
            }
          }
        } finally {
          debugOnRebuildDirtyWidget = old;
        }
        int count(String name) => c.calls.where((e) => e.$1 == name).length;
        expect(count('state'), 5);
        expect(count('progress'), 5);
        print(
          'COST append=$append round=$round states=${count("state")} progress=${count("progress")} inbox=${count("task/inbox")} bytes=${c.bytes} builds=$builds reused=$reused replacedRows=$replacedRows',
        );
      });
    }
  }
}
