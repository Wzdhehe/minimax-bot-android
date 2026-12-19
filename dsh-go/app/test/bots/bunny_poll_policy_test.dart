// SPDX-License-Identifier: AGPL-3.0-only
import 'package:dsh_app/bunny/bunny_poll_policy.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  test('only consecutive quiet replies increase delay and new data immediately resets it', () {
    final pace = BunnyPollPace();
    for (var n = 0; n < 100; n++) {
      expect(
        pace.delay(350, 700).inMilliseconds,
        n < 4
            ? 350
            : n < 8
            ? 525
            : 700,
      );
      pace.observe(changed: false);
    }
    expect(pace.delay(280, 1000).inMilliseconds, 1000);
    pace.observe(changed: true);
    expect(pace.delay(280, 1000).inMilliseconds, 280);
    expect(pace.delay(650, 1000).inMilliseconds, 650);
  });

  test('nested changes with stable ID and removal are not suppressed', () {
    final snapshot = BunnyPollSnapshot();
    final review = {'id': 'r1', 'verdict': 'checking'};
    expect(snapshot.update([review]), isTrue);
    expect(
      snapshot.update([
        {...review},
      ]),
      isFalse,
    );
    review['verdict'] = 'passed';
    expect(snapshot.update([review]), isTrue);
    expect(snapshot.update([]), isTrue);
    expect(snapshot.update([]), isFalse);
  });
}
