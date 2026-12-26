// SPDX-License-Identifier: AGPL-3.0-only
import 'dart:async';
import 'dart:convert';
import 'dart:io';
import 'dart:typed_data';

typedef RepoSnapshot = ({String sha, String bytes, String subdir});

class GitSource {
  GitSource._(this.repo, this.ref, this.subdir, this.gitlab);
  final bool gitlab;
  String get host => gitlab ? "gitlab.com" : "github.com";
  final String repo, ref, subdir;
  static GitSource parse(String text) {
    final raw = text.trim();
    final gitlab = raw.startsWith('https://gitlab.com/');
    final match = gitlab
        ? RegExp(
            r'^https://gitlab\.com/([a-zA-Z0-9_.-]+(?:/[a-zA-Z0-9_.-]+)*?)/([a-zA-Z0-9_.-]+?)(?:/-/tree/([a-zA-Z0-9_.-]+)(?:/([^?#]+?))?)?/?$',
          ).firstMatch(raw)
        : RegExp(
            r'^https://(?:www\.)?github\.com/([a-zA-Z0-9-]+)/([a-zA-Z0-9_.-]+)(?:/tree/([a-zA-Z0-9_.-]+)(?:/([^?#]+?))?)?/?$',
          ).firstMatch(raw);
    if (match == null || raw.length > 2048) throw const FormatException();
    final name = match[2]!.replaceFirst(RegExp(r'\.git$'), '');
    final ref = match[3] ?? 'HEAD';
    final path = Uri.decodeComponent(match[4] ?? '');
    for (final part in [...match[1]!.split('/'), name, ref, if (path.isNotEmpty) ...path.split('/')]) {
      if (part.isEmpty || part == '.' || part == '..' || part == '-' || RegExp(r'[\x00-\x1f\\:]').hasMatch(part))
        throw const FormatException();
    }
    return GitSource._('${match[1]}/$name', ref, path, gitlab);
  }

  Uri get commitUri => gitlab
      ? Uri(scheme: 'https', host: host, pathSegments: ['api', 'v4', 'projects', repo, 'repository', 'commits', ref])
      : Uri.https('api.github.com', '/repos/$repo/commits/$ref');
  Uri archiveUri(String sha) => gitlab
      ? Uri(
          scheme: 'https',
          host: host,
          pathSegments: ['api', 'v4', 'projects', repo, 'repository', 'archive.zip'],
          queryParameters: {'sha': sha},
        )
      : Uri.https('codeload.github.com', '/$repo/zip/$sha');

  // Only the settings UI can fetch. No provider headers, browser cookies or Git executable.
  Future<RepoSnapshot> download() async {
    final http = HttpClient()
      ..connectionTimeout = const Duration(seconds: 10)
      ..autoUncompress = false;
    Future<Uint8List> get(Uri uri, int limit) async {
      final req = await http.getUrl(uri);
      req.followRedirects = false;
      req.headers.set('Accept-Encoding', 'identity');
      req.headers.set('User-Agent', 'Bunny-Mobile');
      final res = await req.close();
      if (res.statusCode != 200) throw HttpException('HTTP ${res.statusCode}');
      if (res.contentLength > limit) throw StateError('LIMIT');
      final bytes = BytesBuilder(copy: false);
      await for (final chunk in res) {
        if (bytes.length + chunk.length > limit) throw StateError('LIMIT');
        bytes.add(chunk);
      }
      return bytes.takeBytes();
    }

    try {
      final info = await get(commitUri, 2097152).timeout(const Duration(seconds: 20));
      final sha = jsonDecode(utf8.decode(info))[gitlab ? 'id' : 'sha'] as String;
      if (!RegExp(r'^[a-f0-9]{40}$').hasMatch(sha)) throw const FormatException();
      final zip = await get(archiveUri(sha), 8388608).timeout(const Duration(seconds: 45));
      return (sha: sha, bytes: base64Encode(zip), subdir: subdir);
    } finally {
      http.close(force: true);
    }
  }
}
