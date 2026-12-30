// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:gpt_markdown/gpt_markdown.dart';
import 'package:url_launcher/url_launcher.dart';

import '../ui/chat/render/markdown_math.dart';
import '../ui/chat/render/math_syntax.dart';
import '../ui/chat/render/table_syntax.dart';
import 'bunny_files.dart';
import 'bunny_tasks.dart';

final RegExp _deliverWrapperTag = RegExp(r'</?deliver-assets\b[^>]*>', caseSensitive: false);
final RegExp _mediaTag = RegExp(r'<media\b([^>]*?)/?>(?:\s*</media>)?', caseSensitive: false);
final RegExp _fileTag = RegExp(r'<file\b([^>]*?)/?>(?:\s*</file>)?', caseSensitive: false);
final RegExp _mediaAttr = RegExp(r'''([a-zA-Z_:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')''');
final RegExp _fencedCodeBlock = RegExp(r'^```[^\n]*\n[\s\S]*?^```[ \t]*$', multiLine: true);

String _decodeMediaAttr(String value) => value
    .replaceAll('&quot;', '"')
    .replaceAll('&#39;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&amp;', '&');

String _mediaDisplayName(String attrsRaw) {
  final attrs = <String, String>{};
  for (final match in _mediaAttr.allMatches(attrsRaw)) {
    final value = match.group(2) ?? match.group(3) ?? '';
    attrs[match.group(1)!.toLowerCase()] = _decodeMediaAttr(value).trim();
  }
  for (final key in const ['caption', 'name', 'alt']) {
    final value = attrs[key] ?? '';
    if (value.isNotEmpty) return value;
  }
  final src = attrs['src'] ?? '';
  if (src.isEmpty) return '';
  final parts = src.split(RegExp(r'[\\/]')).where((part) => part.isNotEmpty).toList();
  return parts.isEmpty ? src : parts.last;
}

String _stripDeliverMarkupProse(String prose) {
  final withoutWrappers = prose.replaceAll(_deliverWrapperTag, ' ');
  final withoutMedia = withoutWrappers.replaceAllMapped(_mediaTag, (match) {
    final name = _mediaDisplayName(match.group(1) ?? '');
    return name.isEmpty ? '' : ' $name ';
  });
  return withoutMedia.replaceAllMapped(_fileTag, (match) {
    final attrs = match.group(1) ?? '';
    if (!attrs.contains('=')) return match.group(0) ?? '';
    final name = _mediaDisplayName(attrs);
    return name.isEmpty ? '' : ' $name ';
  });
}

/// Replaces delivered-file markup (`<deliver-assets>` wrappers and `<media>`
/// tags) with readable file names before rendering. Fenced code keeps its
/// literal contents.
String bunnyNormalizeDeliverAssets(String text) {
  final lower = text.toLowerCase();
  if (!lower.contains('<deliver-assets') && !lower.contains('<media') && !lower.contains('<file')) return text;
  final buffer = StringBuffer();
  var cursor = 0;
  for (final match in _fencedCodeBlock.allMatches(text)) {
    buffer.write(_stripDeliverMarkupProse(text.substring(cursor, match.start)));
    buffer.write(match.group(0));
    cursor = match.end;
  }
  buffer.write(_stripDeliverMarkupProse(text.substring(cursor)));
  return buffer.toString();
}

/// One-line plain-text preview of Markdown for compact task cards.
String bunnyMarkdownPreview(String text, {bool zh = true}) {
  var value = bunnyNormalizeDeliverAssets(text);
  value = value.replaceAll(_fencedCodeBlock, zh ? ' [代码] ' : ' [code] ');
  value = value.replaceAll(RegExp(r'```[^\n]*\n?'), ' ');
  value = value.replaceAllMapped(RegExp(r'!\[([^\]\n]*)\]\([^)\n]*\)'), (m) => m.group(1) ?? '');
  value = value.replaceAllMapped(RegExp(r'\[([^\]\n]*)\]\([^)\n]*\)'), (m) => m.group(1) ?? '');
  value = value.replaceAllMapped(RegExp(r'(^|\n)[ \t]{0,3}#{1,6}[ \t]+', multiLine: true), (m) => m.group(1) ?? '');
  value = value.replaceAllMapped(RegExp(r'(^|\n)[ \t]{0,3}>[ \t]?', multiLine: true), (m) => m.group(1) ?? '');
  value = value.replaceAllMapped(RegExp(r'(^|\n)[ \t]{0,3}(?:[-*+]|\d+[.)])[ \t]+', multiLine: true), (m) => m.group(1) ?? '');
  value = value.replaceAll(RegExp(r'^[ \t]*\|?[ \t:|-]+\|[\s:|-]*$', multiLine: true), ' ');
  value = value
      .replaceAll('|', ' ')
      .replaceAll('**', '')
      .replaceAll('__', '')
      .replaceAll('~~', '')
      .replaceAll('`', '')
      .replaceAll('*', '');
  return value.replaceAll(RegExp(r'\s+'), ' ').trim();
}

/// Renders assistant replies as Markdown, LaTeX and horizontally scrollable
/// tables using the same gpt_markdown + val_latex stack as the main chat,
/// without depending on the DSH workspace or ProviderScope.
class BunnyMarkdown extends StatefulWidget {
  const BunnyMarkdown({
    super.key,
    required this.text,
    this.files = const [],
    this.onOpenFile,
    this.onOpenTask,
    this.onInspectTask,
    this.taskTitles,
    this.onOpenSpace,
    this.onOpenSchedule,
    this.style,
  });

  final String text;
  final List<BunnyFileEntry> files;
  final ValueChanged<BunnyFileEntry>? onOpenFile;
  final ValueChanged<String>? onOpenTask, onOpenSpace, onOpenSchedule;
  final ValueChanged<String>? onInspectTask;
  final ValueNotifier<Map<String,String>>? taskTitles;
  final TextStyle? style;

  Future<void> _openLink(BuildContext context, String url) async {
    final internal = RegExp(r'^#bunny/(space|cron)/([A-Za-z0-9_-]{1,128})$').firstMatch(url);
    if (internal != null) {
      (internal[1] == 'space' ? onOpenSpace : onOpenSchedule)?.call(internal[2]!);
      return;
    }
    final taskId = bunnyTaskLinkTarget(url);
    if (taskId != null) {
      onOpenTask?.call(taskId);
      return;
    }
    if (url.startsWith('#bunny/file/')) {
      url = 'bunny-file:///${url.substring('#bunny/file/'.length)}';
    }
    if (url.startsWith('bunny-file:///')) {
      // Validate raw segments before Uri normalizes dot paths.
      final raw = url.substring('bunny-file:///'.length);
      if (raw.contains('/') || raw.contains(r'\')) return;
      final uri = Uri.tryParse(url);
      if (uri == null || uri.hasQuery || uri.hasFragment || uri.pathSegments.length != 1) return;
      final id = uri.pathSegments.single;
      if (id.isEmpty || id.contains('/') || id.contains(r'\') || id == '.' || id == '..') return;
      for (final file in files) {
        if (file.id == id) {
          onOpenFile?.call(file);
          return;
        }
      }
      return;
    }
    final uri = Uri.tryParse(url.trim());
    if (uri == null) return;
    final scheme = uri.scheme.toLowerCase();
    if ((scheme != 'http' && scheme != 'https') || uri.host.isEmpty) return;
    try {
      await launchUrl(uri, mode: LaunchMode.externalApplication);
    } catch (_) {}
  }

  String _withFileLinks(String source) {
    if (files.isEmpty) return source;
    final duplicate = <String>{};
    final byName = <String, BunnyFileEntry>{};
    for (final file in files) {
      if (byName.containsKey(file.name)) duplicate.add(file.name);
      if (file.name.isNotEmpty) byName[file.name] = file;
    }
    byName.removeWhere((name, _) => duplicate.contains(name));
    if (byName.isEmpty) return source;
    final alternatives = byName.keys.map(RegExp.escape).toList()
      ..sort((a, b) => b.length.compareTo(a.length));
    final pattern = RegExp(r'`[^`]*`|!?\[[^\]]*\]\([^)]*\)|https?://\S+|' + alternatives.join('|'));
    final lines = source.split('\n');
    var inFence = false;
    final out = <String>[];
    for (final line in lines) {
      if (line.trimLeft().startsWith('```')) {
        inFence = !inFence;
        out.add(line);
        continue;
      }
      if (inFence) {
        out.add(line);
        continue;
      }
      out.add(line.replaceAllMapped(pattern, (match) {
        final name = match.group(0)!;
        final file = byName[name];
        if (file == null) return name;
        return '[${name.replaceAll('[', r'\[').replaceAll(']', r'\]')}](bunny-file:///${Uri.encodeComponent(file.id)})';
      }));
    }
    return out.join('\n');
  }

  @override
  State<BunnyMarkdown> createState() => _BunnyMarkdownState();
}

class _BunnyMarkdownState extends State<BunnyMarkdown> {
  // One configuration per mounted segment. Returning the same child skips
  // GptMarkdown.build and parsing without keeping an offscreen transcript.
  // A short, single line without syntax or attachments has no spans to
  // resolve. Keep every ambiguous character on the Markdown path.
  static final _plain = RegExp(r'^[A-Za-z0-9\u3400-\u9fff][A-Za-z0-9\u3400-\u9fff ，。！？、：；…]*$');
  // Ordinary punctuation is not markup. Keep digit-led lists, domains,
  // URI schemes, escapes, line breaks and all span delimiters on the parser.
  static final _sentence = RegExp(
    r'^[A-Za-z\u3400-\u9fff](?:[A-Za-z0-9\u3400-\u9fff ，。！？、：；…,!?;]|[.:](?= |$))*$',
  );
  Widget? _rendered;
  List<(String, String)> _links = const [];

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _rendered = null;
  }

  @override
  void didUpdateWidget(BunnyMarkdown oldWidget) {
    super.didUpdateWidget(oldWidget);
    if (oldWidget.taskTitles != widget.taskTitles || oldWidget.text != widget.text || oldWidget.style != widget.style ||
        widget.files.length != _links.length) {
      _rendered = null;
      return;
    }
    for (var i = 0; i < _links.length; i++) {
      final file = widget.files[i];
      if (_links[i] != (file.name, file.id)) {
        _rendered = null;
        break;
      }
    }
  }

  Widget _codeBuilder(BuildContext context, String name, String code, bool closed) {
    final colors = Theme.of(context).colorScheme;
    final language = name.trim().split(RegExp(r'\s+')).first;
    return Container(
      margin: const EdgeInsets.symmetric(vertical: 6),
      decoration: BoxDecoration(
        color: colors.surfaceContainerHigh,
        borderRadius: BorderRadius.circular(10),
        border: Border.all(color: colors.outlineVariant),
      ),
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          if (language.isNotEmpty)
            Padding(
              padding: const EdgeInsets.fromLTRB(10, 6, 10, 0),
              child: Text(language, style: TextStyle(fontSize: 11, fontWeight: FontWeight.w600, color: colors.onSurfaceVariant)),
            ),
          SingleChildScrollView(
            scrollDirection: Axis.horizontal,
            padding: const EdgeInsets.all(10),
            child: Text(
              code.trimRight(),
              softWrap: false,
              style: TextStyle(
                fontFamily: 'monospace',
                fontFamilyFallback: const ['Courier New', 'Courier'],
                fontSize: 13,
                height: 1.45,
                color: colors.onSurface,
              ),
            ),
          ),
        ],
      ),
    );
  }

  @override
  Widget build(BuildContext context) {
    if (_rendered case final cached?) return cached;
    _links = [for (final file in widget.files) (file.name, file.id)];
    final theme = Theme.of(context);
    final colors = theme.colorScheme;
    final body = widget.style ?? TextStyle(fontSize: 16, height: 1.55, color: colors.onSurface);
    if (_links.isEmpty && widget.text.length <= 512 &&
        (_plain.hasMatch(widget.text) || _sentence.hasMatch(widget.text))) {
      return _rendered = Text(widget.text, style: body);
    }
    final source = boldTableHeaders(blankLineBeforeTables(normalizeMath(widget._withFileLinks(bunnyNormalizeDeliverAssets(widget.text)))));
    TextStyle heading(double size) => TextStyle(
      fontSize: size,
      fontWeight: FontWeight.w700,
      height: 1.35,
      color: body.color ?? colors.onSurface,
    );
    final data = GptMarkdownThemeData(
      brightness: theme.brightness,
      h1: heading(body.fontSize! + 5),
      h2: heading(body.fontSize! + 3),
      h3: heading(body.fontSize! + 1),
      h4: heading(body.fontSize!),
      h5: heading(body.fontSize!),
      h6: heading(body.fontSize!),
      hrLineThickness: 0.6,
      hrLineColor: colors.outlineVariant,
      linkColor: colors.primary,
      linkHoverColor: colors.primary,
      autoAddDividerLineAfterH1: false,
      inlineCode: InlineCodeStyle(
        fontFamily: 'monospace',
        fontFamilyFallback: const ['Courier New', 'Courier'],
        fontSizeFactor: 0.875,
        color: colors.onSurface,
        backgroundColor: colors.surfaceContainerHigh,
        borderColor: colors.outlineVariant,
        borderWidth: 0.5,
        borderRadius: const Radius.circular(4),
        padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 1),
      ),
      styleSheet: GptMarkdownStyleSheet(
        blockQuote: BlockQuoteStyle(
          barWidth: 3,
          barColor: colors.outline,
          barRadius: const Radius.circular(2),
          textStyle: TextStyle(color: colors.onSurfaceVariant),
        ),
        list: ListStyle(
          bulletColor: colors.onSurfaceVariant,
          bulletSize: 5,
          markerTextStyle: TextStyle(color: colors.onSurfaceVariant),
        ),
        link: LinkStyle(color: colors.primary, hoverColor: colors.primary, decoration: TextDecoration.underline),
        hr: HrStyle(thickness: 0.6, color: colors.outlineVariant),
        table: TableStyle(
          borderColor: colors.onSurface.withValues(alpha: theme.brightness == Brightness.dark ? 0.2 : 0.14),
          borderWidth: 0.5,
          borderRadius: Radius.circular(8),
          headerBackground: colors.surfaceContainerHigh,
          rowStripeColor: colors.onSurface.withValues(alpha: theme.brightness == Brightness.dark ? 0.04 : 0.025),
          cellPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 8),
          columnWidth: const MinColumnWidth(IntrinsicColumnWidth(), FixedColumnWidth(260)),
          overflow: TableOverflow.scroll,
        ),
      ),
    );
    return _rendered = GptMarkdownTheme(
      gptThemeData: data,
      child: GptMarkdown(
        source,
        style: body,
        followLinkColor: false,
        isStreaming: false,
        inlineLinkBuilder: (link) {
          final id = bunnyTaskLinkTarget(link.url);
          if (id == null) return link.defaultSpan();
          Widget title(String? value) => GestureDetector(
            key: ValueKey('bunny.task.link.$id'),
            onTap: link.onTap,
            onLongPress: () => widget.onInspectTask?.call(id),
            child: Text('💬 ${value ?? link.label}', maxLines: 2, overflow: TextOverflow.ellipsis,
              style: body.copyWith(color: theme.brightness == Brightness.dark
                ? Colors.blue.shade200 : Colors.blue.shade700, fontWeight: FontWeight.w500)),
          );
          final titles = widget.taskTitles;
          return WidgetSpan(alignment: PlaceholderAlignment.middle,
            child: titles == null ? title(null) :
              ValueListenableBuilder<Map<String,String>>(valueListenable: titles,
                builder: (_, values, _) => title(values[id])));
        },
        onLinkTap: (url, title) => unawaited(widget._openLink(context, url)),
        inlineLatexBuilder: MarkdownMath.inline,
        blockLatexBuilder: MarkdownMath.block,
        codeBuilder: _codeBuilder,
        imageBuilder: (context, url, width, height) => Text(
          url,
          style: body.copyWith(color: colors.onSurfaceVariant),
        ),
      ),
    );
  }
}
