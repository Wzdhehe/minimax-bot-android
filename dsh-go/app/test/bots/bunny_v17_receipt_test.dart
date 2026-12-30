// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:dsh_app/bunny/bunny_permission_panel.dart';
import 'package:flutter_test/flutter_test.dart';

void main() {
  for (final failed in [false, true]) {
    test('late receipt stays with original scope, failed=$failed', () async {
      final ledger = ApprovalLedger()..bindScope('a');
      final response = Completer<ApprovalMap>();
      final actions = <String>[];
      final pending = ledger.decide((action, body) {
        actions.add(action);
        return response.future;
      }, 'task/permission', {'decision': 'allow'}, {'requestId': 'id'});
      expect(ledger.busy('id'), isTrue);
      ledger.bindScope('b');
      expect(ledger.busy('id'), isFalse);
      if (failed) {
        response.completeError(StateError('offline'));
        await expectLater(pending, throwsStateError);
      } else {
        response.complete({'requestId': 'id', 'status': 'answered', 'decision': 'allow'});
        await pending;
      }
      expect(actions, ['task/permission']);
      expect(ledger.closed('id'), isFalse);
      expect(ledger.uncertain('id'), isFalse);
      ledger.bindScope('a');
      expect(ledger.uncertain('id'), failed);
      expect(ledger.closed('id'), !failed);
      expect(ledger.busy('id'), isFalse);
      ledger.dispose();
    });
  }
}
