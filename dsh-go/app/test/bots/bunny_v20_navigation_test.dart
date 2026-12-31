// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter_test/flutter_test.dart';
import '../../../tooling/android-node-probe/test-bunny-navigation.dart' as replay;

void main() {
  test('ordinary navigation rejects duplicate and late receipts', replay.main);
}
