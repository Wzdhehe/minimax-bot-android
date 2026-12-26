// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/services.dart';

const deviceActions = {
  'android_location_get', 'android_clock_read', 'android_alarm_set', 'android_calendar_list',
};

Future<void> approveDevice({
  required String id,
  required String action,
  required String question,
  required String? version,
  required int expires,
  required bool Function() valid,
  required Future<void> Function() submit,
}) async {
  const channel = MethodChannel('minimax/bot-settings');
  if (!deviceActions.contains(action) || version == null || !valid()) {
    throw StateError('stale_device_request');
  }
  final response = await channel.invokeMapMethod<String, dynamic>('bunnyMcp', {
    'op': 'deviceApprove', 'id': id, 'action': action, 'question': question,
    'version': version, 'expires': expires,
  });
  if (response?['ok'] != true) throw StateError('device_approval_failed');
  try {
    if (!valid()) throw StateError('stale_device_request');
    await submit();
  } catch (_) {
    await channel.invokeMethod('bunnyMcp', {'op': 'deviceRevoke', 'id': id});
    rethrow;
  }
}
