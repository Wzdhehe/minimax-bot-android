// SPDX-License-Identifier: AGPL-3.0-only
// Known defect reproduction: MobileAdmin.updateRepository rejects valid Git updates because preview revision is a review hash, not the list state revision.
// Companion server evidence: t01b_defect_git_update_revision.test.mjs.
import 'dart:convert';

import 'package:dsh_app/bunny/plugin_compat/git_source.dart';
import 'package:dsh_app/bunny/plugin_compat/mobile_bridge.dart';
import 'package:dsh_app/bunny/plugin_compat/plugins_page.dart';
import 'package:flutter_test/flutter_test.dart';

import '../../../app/test/support/test_fonts.dart';
import 'mobile_backend.dart';

class GitAdmin extends MobileAdmin {
  GitAdmin(super.call, this.snapshot);
  final RepoSnapshot snapshot;
  int fetchCount = 0;
  @override
  Future<RepoSnapshot> fetchGit(GitSource source) async {
    fetchCount++;
    return snapshot;
  }
}

Map<String, dynamic> gitInstalled(String revision) => {
      'name': 'demo',
      'title': 'Demo',
      'description': 'desc',
      'version': '1.0.0',
      'source': 'local',
      'enabled': true,
      'revision': revision,
      'skills': ['demo:review'],
      'servers': [],
      'unsupported': [],
      'scriptCount': 0,
      'git': {
        'host': 'github.com',
        'repo': 'owner/demo',
        'ref': 'HEAD',
        'commit': 'b' * 40,
        'subdir': '',
        'path': 'plugins/demo',
      },
    };

Map<String, dynamic> repoPlan(String revision) => {
      'name': 'demo',
      'previous': '1.0.0',
      'version': '2.0.0',
      'revision': revision,
      'digest': 'digest-repo',
      'added': <String>[],
      'removed': <String>[],
      'dependencies': <String>[],
      'unsupported': <String>[],
    };

void main() {
  setUpAll(() async => loadTestFonts());

  testWidgets('DEFECT T04 Git update: preview review hash differs from list revision so real MobileAdmin always throws CONFLICT', (t) async {
    final backend = MobileBackend();
    backend.installed['plugin:demo'] = gitInstalled('state-revision-hash');
    backend.updatePlanTemplate = repoPlan('review-hash');
    backend.installChannelMocks();
    final snapshot = (sha: 'a' * 40, bytes: base64Encode(utf8.encode('synthetic-zip')), subdir: '');
    final admin = GitAdmin(backend.plugins, snapshot);
    final item = (await admin.list()).single;
    expect(item['revision'], 'state-revision-hash');
    var decisive = 0;
    Object? error;
    try {
      await admin.updateRepository(item, (plan) async {
        decisive++;
        return true;
      });
    } catch (e) {
      error = e;
    }
    expect(admin.fetchCount, 1);
    final calls = backend.pluginCalls.where((c) => c['op'] == 'repository').toList();
    expect(
      error,
      isNull,
      reason: 'preview revision review-hash is compared with list revision state-revision-hash; '
          'updateRepository threw $error after preview=${calls.length} '
          'confirm=${calls.where((c) => c.containsKey('confirm')).length}',
    );
    expect(decisive, 1, reason: 'valid update should reach UI confirmation');
    expect(calls, hasLength(2), reason: 'preview then confirm');
    expect(calls.single['commit'], 'a' * 40);
    expect(calls.single['repo'], 'owner/demo');
    expect(calls.single['host'], 'github.com');
    expect(calls.single['ref'], 'HEAD');
    expect(calls.single['subdir'], '');
    expect(calls.single['path'], 'plugins/demo');
    expect(calls.last.containsKey('confirm'), isTrue);
    // The server returns review-hash; the client compares it with state-revision-hash.
    expect(calls.last['expectedRevision'], 'review-hash');
  });

  testWidgets('T04 control: matching revision reaches confirmation and sends confirm digest + expectedRevision', (t) async {
    final backend = MobileBackend();
    backend.installed['plugin:demo'] = gitInstalled('same-revision');
    backend.updatePlanTemplate = repoPlan('same-revision');
    backend.installChannelMocks();
    final snapshot = (sha: 'a' * 40, bytes: base64Encode(utf8.encode('synthetic-zip')), subdir: '');
    final admin = GitAdmin(backend.plugins, snapshot);
    final item = (await admin.list()).single;
    Map<String, dynamic>? shown;
    await admin.updateRepository(item, (plan) async {
      shown = plan;
      return true;
    });
    expect(shown, isNotNull);
    final plan = shown!;
    expect(plan['name'], 'demo');
    expect(plan['previous'], '1.0.0');
    expect(plan['version'], '2.0.0');
    expect(plan['commit'], 'a' * 40);
    final calls = backend.pluginCalls.where((c) => c['op'] == 'repository').toList();
    expect(calls, hasLength(2));
    expect(calls[0].containsKey('confirm'), isFalse);
    expect(calls[1]['confirm'], 'digest-repo');
    expect(calls[1]['expectedRevision'], 'same-revision');
    expect(calls[1]['bytes'], base64Encode(utf8.encode('synthetic-zip')));

    // Cancel path: decide false sends no confirm.
    final cancelBackend = MobileBackend();
    cancelBackend.installed['plugin:demo'] = gitInstalled('same-revision');
    cancelBackend.updatePlanTemplate = repoPlan('same-revision');
    cancelBackend.installChannelMocks();
    final cancelAdmin = GitAdmin(cancelBackend.plugins, snapshot);
    final cancelItem = (await cancelAdmin.list()).single;
    await cancelAdmin.updateRepository(cancelItem, (plan) async => false);
    final cancelCalls = cancelBackend.pluginCalls.where((c) => c['op'] == 'repository').toList();
    expect(cancelCalls, hasLength(1));
  });
}
