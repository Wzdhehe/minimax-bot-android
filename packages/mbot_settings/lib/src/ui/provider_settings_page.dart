// SPDX-License-Identifier: AGPL-3.0-only
import 'package:flutter/material.dart';
import 'loading_surface.dart';
import '../providers/provider_contract.dart';
import 'provider_editor_page.dart';
import 'provider_model_page.dart';
import 'provider_strings.dart';

class MbotProviderSettingsPage extends StatefulWidget {
  const MbotProviderSettingsPage(
      {super.key, this.route,
      required this.port,
      this.testProvider,
      this.usagePage,
      this.asrPage,
      this.asrConfigured,
      this.allowDefault = true});
  final bool allowDefault;
  final ProviderRouteFactory? route;
  final MbotProviderPort port;
  final WidgetBuilder? usagePage;

  /// Optional speech-recognition provider card and its settings page.
  final WidgetBuilder? asrPage;
  final Future<bool> Function()? asrConfigured;
  final Future<Map<String, Object?>> Function(String id, String model)?
      testProvider;
  @override
  State<MbotProviderSettingsPage> createState() =>
      _MbotProviderSettingsPageState();
}

class _MbotProviderSettingsPageState extends State<MbotProviderSettingsPage> {
  PageRoute<T> _route<T>({required WidgetBuilder builder}) =>
      widget.route?.call<T>(builder: builder) ?? MaterialPageRoute<T>(builder: builder);

  MbotProviderCatalog? _catalog;
  bool _busy = false, _editing = false, _failed = false, _asrReady = false;
  @override
  void initState() {
    super.initState();
    _refresh();
    _readAsr();
  }

  Future<void> _readAsr() async {
    final read = widget.asrConfigured;
    if (read == null) return;
    var ready = false;
    try {
      ready = await read();
    } catch (_) {}
    if (mounted) setState(() => _asrReady = ready);
  }

  Future<void> _toggleProvider(MbotProvider provider, bool value) =>
      _run(() => widget.port.save(MbotProviderDraft(
              id: provider.id,
              name: provider.name,
              apiFormat: provider.apiFormat,
              baseUrl: provider.baseUrl,
              models: provider.models,
              enabled: value,
              modelSettings: provider.modelSettings)));

  Future<void> _run(Future<MbotProviderCatalog> Function() operation) async {
    if (_busy || _editing) return;
    setState(() {
      _busy = true;
      _failed = false;
    });
    try {
      final result = await operation();
      if (mounted) setState(() => _catalog = result);
    } catch (_) {
      if (mounted) setState(() => _failed = true);
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _refresh() => _run(widget.port.load);

  Future<void> _edit([MbotProvider? provider]) async {
    if (_busy || _editing) return;
    setState(() => _editing = true);
    try {
      final result = await Navigator.of(context).push<MbotProviderCatalog>(
          _route(
              builder: (_) => MbotProviderEditorPage(
                route: widget.route,
                port: widget.port, provider: provider)));
      if (mounted && result != null) {
        setState(() {
          _catalog = result;
          _failed = false;
        });
      }
    } finally {
      if (mounted) setState(() => _editing = false);
    }
  }

  Future<void> _toggle(
          MbotProvider provider, MbotModelSettings model, bool value) =>
      _run(() => widget.port.save(MbotProviderDraft(
              id: provider.id,
              name: provider.name,
              apiFormat: provider.apiFormat,
              baseUrl: provider.baseUrl,
              models: provider.models,
              enabled: provider.enabled,
              modelSettings: [
                for (final row in provider.modelSettings)
                  row.modelId == model.modelId ? row.withEnabled(value) : row,
              ])));

  Future<void> _editModel(
      MbotProvider provider, MbotModelSettings model) async {
    if (_busy || _editing) return;
    setState(() => _editing = true);
    try {
      final route = _route<MbotModelSettings>(
          builder: (_) => MbotModelEditorPage(
              model: model,
              otherIds:
                  provider.models.where((id) => id != model.modelId).toSet()));
      final result = await Navigator.of(context).push(route);
      await route.completed;
      if (!mounted || result == null) return;
      setState(() => _editing = false);
      await _run(() => widget.port.save(MbotProviderDraft(
            id: provider.id,
            name: provider.name,
            apiFormat: provider.apiFormat,
            baseUrl: provider.baseUrl,
            enabled: provider.enabled,
            models: provider.models
                .map((id) => id == model.modelId ? result.modelId : id)
                .toList(),
            modelSettings: provider.modelSettings
                .map((row) => row.modelId == model.modelId ? result : row)
                .toList(),
          )));
    } finally {
      if (mounted) setState(() => _editing = false);
    }
  }

  Future<void> _probe(MbotProvider provider, String model) async {
    final test = widget.testProvider;
    if (test == null || _busy || _editing) return;
    setState(() => _busy = true);
    var key = 'pending';
    try {
      final result = await test(provider.id, model);
      key = result['ok'] == true
          ? 'testOk'
          : result['code'] == 'provider_unavailable'
              ? 'notReady'
              : 'testFailed';
    } catch (_) {/* Never display provider bodies or credentials. */}
    if (!mounted) return;
    setState(() => _busy = false);
    ScaffoldMessenger.of(context)
        .showSnackBar(SnackBar(content: Text(providerText(context, key))));
  }

  Future<void> _delete(MbotProvider provider) async {
    if (_busy || _editing) return;
    final accepted = await showDialog<bool>(
        context: context,
        builder: (context) => AlertDialog(
                title: Text(providerText(context, 'deleteProvider')),
                content: Text(provider.name),
                actions: [
                  TextButton(
                      onPressed: () => Navigator.pop(context, false),
                      child: Text(providerText(context, 'cancel'))),
                  TextButton(
                      onPressed: () => Navigator.pop(context, true),
                      child: Text(providerText(context, 'delete'))),
                ]));
    if (accepted == true && mounted) {
      await _run(() => widget.port.delete(provider.id));
    }
  }

  @override
  Widget build(BuildContext context) {
    String t(String key) => providerText(context, key);
    return Scaffold(
      appBar: AppBar(title: Text(t('title')), actions: [
        if (widget.usagePage != null)
          IconButton(
              tooltip: t('usage'),
              onPressed: () => Navigator.of(context)
                  .push(_route<void>(builder: widget.usagePage!)),
              icon: const Icon(Icons.data_usage)),
        IconButton(
            key: const Key('mbot.provider.add'),
            tooltip: t('addProvider'),
            onPressed: _busy || _editing ? null : _edit,
            icon: const Icon(Icons.add)),
      ]),
      body: Align(
          alignment: Alignment.topCenter,
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 760),
            child: MbotLoadTransition(
                loading: _catalog == null && _busy,
                child: ListView(
                  padding: const EdgeInsets.all(20),
                  children: [
                    if (_busy) const LinearProgressIndicator(),
                    if (_failed)
                      ListTile(
                          title: Text(t('failed')),
                          trailing: TextButton(
                              onPressed: _busy ? null : _refresh,
                              child: Text(t('retry')))),
                    if (_catalog?.providers.isEmpty == true)
                      Padding(
                          padding: const EdgeInsets.fromLTRB(18, 56, 18, 28),
                          child: Column(children: [
                            CircleAvatar(
                                radius: 32,
                                backgroundColor: Theme.of(context)
                                    .colorScheme
                                    .primaryContainer,
                                child: Icon(Icons.dns_outlined,
                                    size: 30,
                                    color:
                                        Theme.of(context).colorScheme.primary)),
                            const SizedBox(height: 20),
                            Text(widget.allowDefault ? t('empty')
                                : Localizations.localeOf(context).languageCode == 'zh'
                                    ? '自定义供应商可选。登录 MiniMax 后可使用订阅模型，使用其他服务时再添加自己的 API Key。'
                                    : 'Custom providers are optional. Sign in to MiniMax to use subscription models, or add your own API key for another service.',
                                textAlign: TextAlign.center,
                                style: Theme.of(context)
                                    .textTheme
                                    .bodyLarge
                                    ?.copyWith(height: 1.6)),
                            const SizedBox(height: 24),
                            FilledButton.icon(
                                onPressed: _busy || _editing ? null : _edit,
                                icon: const Icon(Icons.add),
                                label: Text(t('addProvider'))),
                          ])),
                    for (final provider
                        in _catalog?.providers ?? <MbotProvider>[])
                      Card(
                        key: Key('mbot.provider.${provider.id}'),
                        margin: const EdgeInsets.only(bottom: 16),
                        child: Padding(
                            padding: const EdgeInsets.symmetric(vertical: 8),
                            child: Column(children: [
                              ListTile(
                                  leading:
                                      MediaQuery.sizeOf(context).width < 360
                                          ? null
                                          : CircleAvatar(
                                              backgroundColor: Theme.of(context)
                                                  .colorScheme
                                                  .primaryContainer,
                                              child: Icon(
                                                  provider.enabled
                                                      ? Icons.dns_outlined
                                                      : Icons.pause_rounded,
                                                  color: Theme.of(context)
                                                      .colorScheme
                                                      .primary)),
                                  title: Text(provider.name,
                                      maxLines: 2,
                                      overflow: TextOverflow.ellipsis,
                                      style: const TextStyle(
                                          fontWeight: FontWeight.w600)),
                                  subtitle: Text(
                                      '${provider.apiFormat}\n${t(provider.hasApiKey ? 'keySaved' : 'keyMissing')}${provider.enabled ? '' : ' · ${t('disabled')}'}'),
                                  onTap: _busy || _editing
                                      ? null
                                      : () => _edit(provider),
                                  trailing: Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        Switch.adaptive(
                                            key: ValueKey(
                                                'mbot.provider.toggle.${provider.id}'),
                                            value: provider.enabled,
                                            onChanged: _busy || _editing
                                                ? null
                                                : (value) => _toggleProvider(
                                                    provider, value)),
                                        PopupMenuButton<int>(
                                            enabled: !_busy && !_editing,
                                            onSelected: (value) {
                                              if (value == -1) {
                                                _delete(provider);
                                              } else {
                                                _edit(provider);
                                              }
                                            },
                                            itemBuilder: (_) => [
                                                  PopupMenuItem(
                                                      value: 0,
                                                      child: Text(
                                                          t('editProvider'))),
                                                  PopupMenuItem(
                                                      value: -1,
                                                      child: Text(t('delete'))),
                                                ]),
                                      ])),
                              if (provider.modelSettings.isNotEmpty)
                                const Divider(indent: 16, endIndent: 16),
                              for (final model in provider.modelSettings)
                                ListTile(
                                  key: ValueKey(
                                      'mbot.model.row.${provider.id}.${model.modelId}'),
                                  onTap: _busy || _editing
                                      ? null
                                      : () => _editModel(provider, model),
                                  title: Text(model.modelId,
                                      maxLines: 2,
                                      overflow: TextOverflow.ellipsis),
                                  subtitle: widget.allowDefault &&
                                          _catalog?.defaultProviderId ==
                                              provider.id &&
                                          _catalog?.defaultModelId ==
                                              model.modelId
                                      ? Text(t('currentDefault'))
                                      : null,
                                  trailing: Row(
                                      mainAxisSize: MainAxisSize.min,
                                      children: [
                                        IconButton(
                                            key: ValueKey(
                                                'mbot.model.edit.${provider.id}.${model.modelId}'),
                                            tooltip: t('editModelAction'),
                                            icon: const Icon(Icons.edit_outlined,
                                                size: 20),
                                            onPressed: _busy || _editing
                                                ? null
                                                : () => _editModel(
                                                    provider, model)),
                                        if (widget.allowDefault ||
                                            widget.testProvider != null)
                                          PopupMenuButton<String>(
                                              enabled: !_busy &&
                                                  !_editing &&
                                                  provider.enabled &&
                                                  model.enabled,
                                              onSelected: (value) {
                                                if (value == 'edit') {
                                                  _editModel(provider, model);
                                                } else if (value == 'default') {
                                                  _run(() => widget.port
                                                      .selectDefault(
                                                          provider.id,
                                                          model.modelId));
                                                } else {
                                                  _probe(
                                                      provider, model.modelId);
                                                }
                                              },
                                              itemBuilder: (_) => [
                                                    PopupMenuItem(
                                                        value: 'edit',
                                                        child: Text(t(
                                                            'editModelAction'))),
                                                    if (widget.allowDefault)
                                                      PopupMenuItem(
                                                          value: 'default',
                                                          enabled: provider
                                                                  .enabled &&
                                                              model.enabled,
                                                          child: Text(
                                                              t('default'))),
                                                    if (widget.testProvider !=
                                                        null)
                                                      PopupMenuItem(
                                                          value: 'test',
                                                          enabled: provider
                                                                  .enabled &&
                                                              model.enabled,
                                                          child:
                                                              Text(t('test'))),
                                                  ]),
                                        Switch.adaptive(
                                            key: ValueKey(
                                                'mbot.model.toggle.${provider.id}.${model.modelId}'),
                                            value: model.enabled,
                                            onChanged: _busy || _editing
                                                ? null
                                                : (value) => _toggle(
                                                    provider, model, value)),
                                      ]),
                                ),
                            ])),
                      ),
                    if (widget.asrPage != null)
                      Card(
                        key: const Key('mbot.provider.asr'),
                        margin: const EdgeInsets.only(bottom: 16),
                        child: Padding(
                          padding: const EdgeInsets.symmetric(vertical: 8),
                          child: ListTile(
                            leading: MediaQuery.sizeOf(context).width < 360
                                ? null
                                : CircleAvatar(
                                    backgroundColor: Theme.of(context)
                                        .colorScheme
                                        .primaryContainer,
                                    child: Icon(Icons.graphic_eq_rounded,
                                        color: Theme.of(context)
                                            .colorScheme
                                            .primary)),
                            title: Text(t('asrProvider'),
                                maxLines: 2,
                                overflow: TextOverflow.ellipsis,
                                style: const TextStyle(
                                    fontWeight: FontWeight.w600)),
                            subtitle: Text(
                                '${t('asrKind')} · ${t(_asrReady ? 'keySaved' : 'keyMissing')}'),
                            trailing: const Icon(Icons.chevron_right),
                            onTap: _busy || _editing
                                ? null
                                : () async {
                                    await Navigator.of(context).push(
                                        _route<void>(
                                            builder: widget.asrPage!));
                                    if (mounted) await _readAsr();
                                  },
                          ),
                        ),
                      ),
                  ],
                )),
          )),
    );
  }
}
