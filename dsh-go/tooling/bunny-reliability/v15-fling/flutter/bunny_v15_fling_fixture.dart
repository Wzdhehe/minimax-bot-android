// SPDX-License-Identifier: AGPL-3.0-only
// Deterministic synthetic fixtures for V15 fling / rich-text / cache QA.
// Seed is fixed at 150314. No product source is imported here.
import 'dart:convert';
import 'dart:io' show ZLibCodec;
import 'dart:typed_data';

const int v15Seed = 150314;

enum V15Variant { mixed, plainSyntax, plainShort, noImages, noToolCards }

String v15VariantName(V15Variant v) => v.name;

class V15Rng {
  V15Rng(int seed) : _s = (seed & 0x7fffffff) == 0 ? 1 : seed & 0x7fffffff;
  int _s;
  int next() {
    _s = (0x5d588b65 * _s + 1) & 0x7fffffff;
    return _s;
  }

  int range(int n) => next() % n;
}

int _crc32(Uint8List data) {
  var crc = 0xffffffff;
  for (final b in data) {
    crc ^= b;
    for (var i = 0; i < 8; i++) {
      crc = (crc & 1) != 0 ? (crc >> 1) ^ 0xedb88320 : crc >> 1;
    }
  }
  return (crc ^ 0xffffffff) & 0xffffffff;
}

Uint8List _u32(int v) => Uint8List.fromList([(v >> 24) & 255, (v >> 16) & 255, (v >> 8) & 255, v & 255]);

Uint8List _chunk(String type, List<int> data) {
  final typeBytes = ascii.encode(type);
  final out = BytesBuilder()
    ..add(_u32(data.length))
    ..add(typeBytes)
    ..add(data);
  out.add(_u32(_crc32(Uint8List.fromList([...typeBytes, ...data]))));
  return out.toBytes();
}

/// Minimal valid RGB PNG. Small variants keep fixtures light; 256x256
/// pseudo-random pixels create an incompressible base64 string for the
/// 512 KiB thumbnail cache budget check.
String v15PngBase64(int width, int height, {int seed = 1, bool randomPixels = false}) {
  final raw = BytesBuilder();
  final rng = V15Rng(seed + 7);
  for (var y = 0; y < height; y++) {
    raw.addByte(0);
    if (randomPixels) {
      for (var x = 0; x < width * 3; x++) raw.addByte(rng.next() & 255);
    } else {
      for (var x = 0; x < width; x++) {
        raw
          ..addByte((x * 37 + y * 17 + seed) & 255)
          ..addByte((x * 11 + y * 23 + seed * 3) & 255)
          ..addByte((x * 5 + y * 31 + seed * 7) & 255);
      }
    }
  }
  final ihdr = Uint8List.fromList([..._u32(width), ..._u32(height), 8, 2, 0, 0, 0]);
  final png = BytesBuilder()
    ..add([137, 80, 78, 71, 13, 10, 26, 10])
    ..add(_chunk('IHDR', ihdr))
    ..add(_chunk('IDAT', ZLibCodec(level: 6).encode(raw.toBytes())))
    ..add(_chunk('IEND', const []));
  return base64Encode(png.toBytes());
}

const String plainShortPool = '这只是用于合成测试的短句，没有标记，也没有链接或图片。';
const String plainLongPool = '这是一段用于消融对照的纯文本内容，不包含任何标记语法，仅用于测量渲染路径，长度需要超过折叠阈值以覆盖预览分支。';

String _repeatTo(String unit, int length) {
  final b = StringBuffer();
  while (b.length < length) {
    b.write(unit);
  }
  return b.toString().substring(0, length < b.length ? length : b.length);
}

String _fence(String lang) => '\x60\x60\x60' + lang + '\n';

String _markdownLong(int i, {bool plain = false}) {
  final len = 1800 + (i % 5) * 120;
  if (plain) return _repeatTo(plainLongPool + '$i ', len);
  final b = StringBuffer('## 章节 $i\n\n');
  b.writeln('这是第 $i 条 **较长** 的 Markdown 回复，用于验证折叠预览与解析路径。\n');
  for (var k = 0; k < 18; k++) {
    b.writeln('- 项目 $k：\x60inline_$k\x60 与 [示例](https://example.invalid/doc/$k) 以及 *强调* 文本，附带足够长的中文说明以避免占位。');
  }
  b.writeln('\n' + _fence('dart') + 'final value = $i;\n\x60\x60\x60');
  final out = b.toString();
  return out.length >= len ? out : _repeatTo(out, len);
}

String _codeText(int i) {
  final b = StringBuffer(_fence('dart'));
  b.writeln('void sample$i() {');
  for (var k = 0; k < 16; k++) {
    b.writeln('  final v$k = compute(' + (i + k) + ', "synthetic-$k");');
  }
  b.writeln('}\n\x60\x60\x60');
  return b.toString();
}

String _tableText(int i) {
  final b = StringBuffer('| 指标 | 说明 | 数值 |\n|---|---|---|\n');
  for (var k = 0; k < 6; k++) {
    b.writeln('| 行 $k | 这是用于测试表格固有列宽与横向滚动的较长中文单元格 synthetic-$i-$k | ' + (i + k * 7) + ' |');
  }
  return b.toString();
}

String _formulaText(int i) {
  final x = '$i';
  return '行内公式 ' + r'$x_' + x + r'^2$' + ' 与分式：\n\n' +
      r'$$\frac{a_' + x + r'^2 + b_' + x + r'^2}{c_' + x + r' + \sqrt{d_' + x + r'}}$$' + '\n\n' +
      r'多行公式 $$\sum_{k=1}^{n} \frac{1}{k^2} = \frac{\pi^2}{6}$$';
}

String _plainShort(int i) => plainShortPool.substring(0, 18) + ' 第' + i + '条';

String _simplify(String text) {
  return text
      .replaceAll('**', '')
      .replaceAll('##', '')
      .replaceAll(_fence('dart'), '')
      .replaceAll('\x60\x60\x60', '')
      .replaceAll('|', ' ')
      .replaceAll(RegExp(r'[#*\[\]()_$@\\]'), '');
}

Map<String, dynamic> _mainRow(int i, V15Variant variant, String prefix) {
  final kind = i % 8;
  final id = prefix + '$i';
  final createdAtMs = 1700000000000 + i * 60000 + (i % 13 == 0 ? 600000 : 0);
  Map<String, dynamic> base(String role, String text) => {
    'id': id,
    'role': role,
    'createdAtMs': createdAtMs,
    'text': text,
  };
  if (variant == V15Variant.plainShort) {
    final role = kind == 0 || kind == 5 ? 'user' : 'assistant';
    final row = base(role, _plainShort(i));
    if (kind == 5 && variant != V15Variant.noImages) {
      row.addAll({
        'file': 'thumb_$i.png',
        'fileKind': 'local',
        'fileSize': 8 * 1024,
        'fileThumb': v15PngBase64(8, 8, seed: i % 17 + 1),
      });
    }
    if (kind == 6 && variant != V15Variant.noToolCards) {
      row['ask'] = {
        'status': 'answered',
        'permission': {'requestId': 'p$i', 'decision': 'allow'},
      };
    }
    return row;
  }
  switch (kind) {
    case 0:
      return base('user', variant == V15Variant.plainSyntax ? _simplify(_plainShort(i)) : _plainShort(i));
    case 1:
      return base('assistant', _markdownLong(i, plain: variant == V15Variant.plainSyntax));
    case 2:
      return base('assistant', variant == V15Variant.plainSyntax ? _repeatTo(plainLongPool, 700) : _codeText(i));
    case 3:
      return base('assistant', variant == V15Variant.plainSyntax ? _simplify(_tableText(i)) : _tableText(i));
    case 4:
      return base('assistant', variant == V15Variant.plainSyntax ? _repeatTo(plainLongPool, 500) : _formulaText(i));
    case 5:
      final row = base('user', _plainShort(i));
      if (variant != V15Variant.noImages) {
        row.addAll({
          'file': 'thumb_$i.png',
          'fileKind': 'local',
          'fileSize': 8 * 1024,
          'fileThumb': v15PngBase64(8, 8, seed: i % 17 + 1),
        });
      }
      return row;
    case 6:
      final row = base('assistant', _plainShort(i + 1000));
      if (variant != V15Variant.noToolCards) {
        row['ask'] = {
          'status': 'answered',
          'permission': {'requestId': 'p$i', 'decision': 'allow'},
        };
      }
      return row;
    default:
      return base('assistant', _plainShort(i + 2000));
  }
}

/// Rows served by FakeBunnyClient state (library == loaded for this fixture).
List<Map<String, dynamic>> buildMainMessages(
  int n, {
  V15Variant variant = V15Variant.mixed,
  int seed = v15Seed,
  String prefix = 'm',
}) {
  V15Rng(seed);
  return List<Map<String, dynamic>>.generate(n, (i) => _mainRow(i, variant, prefix));
}

Map<String, dynamic> taskSummaryForV15(int n) => {
  'sessionId': 'job',
  'title': '合成任务时间线 $n',
  'state': 'completed',
  'createdAtMs': 1700000000000,
  'updatedAtMs': 1700000000000 + n * 1000,
  'latestSeq': n,
  'space': {'id': 'space-1', 'name': '默认空间'},
  'model': {'providerId': 'p', 'modelId': 'Worker'},
  'userWords': '合成任务说明，仅用于离线测试。',
  'goal': '验证任务时间线渲染与缓存生命周期。',
  'doneWhen': ['记录可复现', '无外网与真实账号'],
  'assignedAtMs': 1700000000000 - 10000,
};

Map<String, dynamic> _taskEvent(
  int seq,
  String type,
  Map<String, dynamic> payload, {
  String sessionId = 'job',
}) => {
  'eventId': '$sessionId:$seq',
  'sessionId': sessionId,
  'seq': seq,
  'type': type,
  'createdAtMs': 1700000000000 + seq * 1000 + (seq % 17 == 0 ? 600000 : 0),
  'payload': payload,
};

/// Mixed task events include message.user / message.assistant / tool pairs /
/// artifacts. Tool pairs are always adjacent seq values when n allows.
List<Map<String, dynamic>> buildTaskEvents(
  int n, {
  V15Variant variant = V15Variant.mixed,
  int seed = v15Seed,
  String sessionId = 'job',
}) {
  V15Rng(seed);
  final out = <Map<String, dynamic>>[];
  var seq = 1;
  var msg = 0;
  while (seq <= n) {
    if (seq % 7 == 0 && seq + 1 <= n) {
      final id = 'tool-$seq';
      out.add(_taskEvent(seq, 'tool.started', {
        'toolCallId': id,
        'name': 'read',
        'description': '读取合成文件 $msg',
        'args': {'path': 'fixtures/file_$msg.txt'},
      }, sessionId: sessionId));
      out.add(_taskEvent(seq + 1, 'tool.finished', {
        'toolCallId': id,
        'name': 'read',
        'status': 'completed',
        'durationMs': 12,
      }, sessionId: sessionId));
      seq += 2;
      continue;
    }
    if (seq % 11 == 0 && variant != V15Variant.noToolCards) {
      out.add(_taskEvent(seq, 'artifact.delivered', {
        'artifactId': 'art-$seq',
        'name': 'report_$seq.md',
        'folder': 'deliverables',
        'size': 2048,
        'created': true,
      }, sessionId: sessionId));
      seq += 1;
      continue;
    }
    final kind = msg % 8;
    final isUser = kind == 0 || kind == 5;
    final role = isUser ? 'user' : 'assistant';
    String content;
    if (variant == V15Variant.plainShort) {
      content = _plainShort(msg);
    } else if (variant == V15Variant.plainSyntax) {
      content = kind == 1
          ? _markdownLong(msg, plain: true)
          : kind == 2
          ? _repeatTo(plainLongPool, 700)
          : kind == 3
          ? _simplify(_tableText(msg))
          : kind == 4
          ? _repeatTo(plainLongPool, 500)
          : _plainShort(msg);
    } else {
      content = switch (kind) {
        1 => _markdownLong(msg),
        2 => _codeText(msg),
        3 => _tableText(msg),
        4 => _formulaText(msg),
        _ => _plainShort(msg),
      };
    }
    out.add(_taskEvent(seq, isUser ? 'message.user' : 'message.assistant', {
      'text': content,
      'messageId': 'msg-$msg',
      if (kind == 5) ...{
        'file': 'thumb_$msg.png',
        'fileThumb': v15PngBase64(8, 8, seed: msg % 17 + 1),
        'fileSize': 8 * 1024,
        'fileKind': 'local',
      },
    }, sessionId: sessionId));
    msg++;
    seq++;
  }
  return out;
}

/// Response matching BunnyTaskDetailPage call('task', body) contract.
Map<String, dynamic> buildTaskResponse(
  int n, {
  V15Variant variant = V15Variant.mixed,
  int seed = v15Seed,
}) {
  final events = buildTaskEvents(n, variant: variant, seed: seed);
  return {
    'task': taskSummaryForV15(n),
    'events': events,
    'nextCursor': events.isEmpty ? 0 : events.last['seq'],
    'hasMore': false,
  };
}
