// SPDX-License-Identifier: AGPL-3.0-only

/// Render only fixed copy. Server details, provider responses and local paths
/// are never interpolated into a bubble.
({String message, bool retry}) chatRecovery(Map<String, dynamic> row, String Function(String, String) label) {
  final local = row['_error'] != null;
  final unknown = row['turn'] == 'unknown' || row['_error'] == 'unknown';
  final code = row['failure'];
  final retry =
      !unknown &&
      row['file'] == null &&
      row['ask'] == null &&
      row['dispatchProject'] == null &&
      (row['recovery'] == 'retry' || (row['recovery'] == null && code == null));
  final message = unknown
      ? label('结果未知，请先核对记录', 'Outcome unknown. Check history first')
      : switch (code) {
          'provider_rate_limit' => label('模型限流，请稍后再试', 'Rate limited. Wait before retrying'),
          'provider_quota' => label('额度不足，请检查套餐或切换模型', 'Check quota or switch models'),
          'provider_network' || 'broker_stream_failed' => label('网络中断，请检查连接', 'Connection lost. Check network'),
          'provider_timeout' || 'bunny_model_timeout' => label('模型响应超时', 'Model timed out'),
          'context_window_too_small' ||
          'request_too_large' => label('上下文不足，请精简内容或切换模型', 'Shorten the input or switch models'),
          'missing_key' || 'invalid_provider' || 'invalid_endpoint' => label('请检查模型配置', 'Check model settings'),
          'bunny_empty_reply' => label('模型未送达回复，请先核对已有进度', 'No reply delivered. Check existing progress first'),
          'broker_cancelled' => label('已取消', 'Cancelled'),
          'unexpected_action' => label('模型请求了当前不可用的工具', 'The requested tool is unavailable'),
          'invalid_action' => label('模型返回的工具调用格式有误', 'Malformed model tool call'),
          'invalid_field' || 'invalid_steps' || 'invalid_options' =>
            label('模型返回的工具参数未通过校验', 'Model tool arguments failed validation'),
          'multiple_actions' => label('模型同时调用了需要单独执行的工具', 'Tool calls must be separate'),
          'bunny_model_failed' ||
          'provider_rejected' ||
          'provider_request_failed' ||
          'provider_overloaded' ||

          'bunny_model_unavailable' ||
          'broker_invalid_response' ||
          'broker_unavailable' => label('模型异常，请检查模型状态', 'Check model availability'),
          _ when row['toolFailed'] == true || code == 'tool_failed' => label(
            '工具执行失败，请核对已有结果',
            'Tool failed. Check existing results',
          ),
          _ when local => label('发送失败', 'Send failed'),
          _ => label('回复失败', 'Reply failed'),
        };
  return (message: message, retry: retry);
}
