// SPDX-License-Identifier: AGPL-3.0-only
part of 'bunny_home.dart';

typedef _SteerTarget = ({String session, String turn});
typedef _SteerAttempt = ({_SteerTarget target, String request, String text});

_SteerTarget? _steerTarget(Object? active) {
  if (active case {'canSteer': true, 'id': String turn, 'sessionId': String session}) {
    if (turn.isNotEmpty && session.isNotEmpty) return (session: session, turn: turn);
  }
  return null;
}

extension _MainSteering on BunnyHomeState {
  Future<void> _submitSteering(_SteerTarget target, {String? withdraw}) async {
    if (_steerBusy ||
        !ready ||
        !waiting ||
        target != _steer.value ||
        target.turn != _activeId ||
        widget.taskChat != null) {
      return;
    }
    final original = draft.text;
    final text = original.trim();
    if (withdraw == null && (text.isEmpty || sending || uploading || recording || transcribing)) return;
    if (withdraw == null &&
        (attachment != null ||
            replyQuote != null ||
            _references.isNotEmpty ||
            _dispatchProject != null ||
            _pickerKey.currentState?.selection != null)) {
      _showError(
        label('追加引导只支持纯文本，请先移除附件、引用或选择。', 'Remove attachments, references and selections to send text guidance.'),
      );
      return;
    }
    final previous = _steerRetry;
    final request =
        withdraw ??
        (previous?.target == target && previous?.text == text
            ? previous!.request
            : 'guide-${DateTime.now().microsecondsSinceEpoch}-${++_localSeq}');
    if (withdraw == null) _steerRetry = (target: target, request: request, text: text);
    _steerBusy = true;
    try {
      final result = await client
          .call('send', {
            if (withdraw == null) 'text': text,
            'steer': {
              'id': target.turn,
              'sessionId': target.session,
              'requestId': request,
              if (withdraw != null) 'withdraw': true,
            },
          })
          .timeout(const Duration(seconds: 12));
      if (!mounted || target != _steer.value) return;
      if (result['accepted'] != true ||
          result['requestId'] != request ||
          result['id'] != target.turn ||
          result['sessionId'] != target.session ||
          (withdraw != null && result['status'] != 'withdrawn')) {
        throw const FormatException();
      }
      if (withdraw == null) {
        _steerRetry = null;
        if (draft.text == original) draft.clear();
      }
      _showError(withdraw == null ? label('已收到引导', 'Guidance received') : label('已撤回引导', 'Guidance withdrawn'));
    } catch (_) {
      if (mounted && target == _steer.value) {
        _showError(label('无法确认引导状态，请核对记录。', 'Check the conversation to confirm the guidance status.'));
      }
    } finally {
      _steerBusy = false;
    }
    if (mounted && _canPoll && target == _steer.value && !busy && !sending) {
      await _load(reconnect: false, refreshInbox: false);
    }
  }

  Widget _guideButton() => ValueListenableBuilder<_SteerTarget?>(
    valueListenable: _steer,
    builder: (context, target, child) {
      if (target == null || target.turn != _activeId) return const SizedBox.shrink();
      return ValueListenableBuilder<TextEditingValue>(
        valueListenable: draft,
        builder: (_, value, _) => value.text.trim().isEmpty
            ? const SizedBox.shrink()
            : IconButton(
                key: const Key('bunny.steer'),
                tooltip: label('追加引导', 'Send guidance'),
                onPressed: ready && !sending && !uploading && !recording && !transcribing
                    ? () => _submitSteering(target)
                    : null,
                icon: const Icon(Icons.subdirectory_arrow_right_rounded),
              ),
      );
    },
  );

  Widget _guideRow(Map item) {
    final state = item['status'];
    final title = switch (state) {
      'queued' => label('等待处理', 'Queued'),
      'consumed' => label('已读取', 'Read'),
      'transferring' => label('正在转交', 'Transferring'),
      'transferred' => label('已转交', 'Transferred'),
      'cancelled' => label('已取消', 'Cancelled'),
      'interrupted' => label('已中断', 'Interrupted'),
      _ => label('引导', 'Guidance'),
    };
    final request = item['requestId'];
    return Row(
      mainAxisSize: MainAxisSize.min,
      children: [
        Flexible(child: Text('$title · ${item['text']}', style: Theme.of(context).textTheme.bodySmall)),
        if (state == 'queued' && request is String)
          ValueListenableBuilder<_SteerTarget?>(
            valueListenable: _steer,
            builder: (_, target, _) => target == null || target.turn != item['id']
                ? const SizedBox.shrink()
                : TextButton(
                    key: Key('bunny.withdraw.$request'),
                    onPressed: () => _submitSteering(target, withdraw: request),
                    child: Text(label('撤回', 'Withdraw')),
                  ),
          ),
      ],
    );
  }
}
