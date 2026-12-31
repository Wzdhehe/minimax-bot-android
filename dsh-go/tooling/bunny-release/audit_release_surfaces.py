#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Read-only Release surface audit for Bunny Android V20.2.

Checks source-level Release concerns that an APK scan alone cannot prove:
debug-only probes, WebView debugging, opt-in frame/UI tracing, performance
sampling defaults and export wiring, debug port literals, and loopback-only
local servers. It never edits source files and never emits a pass for a
missing required file.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

REPORT_SCHEMA = 'bunny-release-surface-audit-v1'
DEBUG_ENV_NAMES = ('DSH_FRAME_PROBE', 'DSH_UI_TRACE', 'DSH_UI_NO_BLUR', 'DSH_PHONE_TURN_TRACE')
DEBUG_PORT_RE = re.compile(
    r'\b(?:9222|9229|5037|5858)\b|0\.0\.0\.0|INADDR_ANY|remote-debugging-port|--inspect\b'
)
LOG_VERBOSE_RE = re.compile(r'\bLog\.[idv]\(')
INTERPOLATION_RE = re.compile(r'\$[{A-Za-z_(]')


def is_comment(line: str) -> bool:
    stripped = line.lstrip()
    return stripped.startswith(('//', '*', '/*', '#'))


def read_tree(root: Path, relative: str, suffixes: tuple[str, ...]) -> dict[str, str]:
    base = root / relative
    result = {}
    if not base.is_dir():
        return result
    for path in sorted(base.rglob('*')):
        if path.is_file() and path.suffix in suffixes:
            try:
                result[path.relative_to(root).as_posix()] = path.read_text(encoding='utf-8', errors='replace')
            except OSError:
                continue
    return result


def find_text(files: dict[str, str], suffix: str) -> str | None:
    for path, text in files.items():
        if path.endswith(suffix):
            return text
    return None


def guarded(text: str, index: int, tokens: tuple[str, ...], window: int = 4) -> bool:
    lines = text.splitlines()
    start = max(0, index - window)
    return any(any(token in line for token in tokens) for line in lines[start:index + 1])


def check_probe_guards(android_files: dict[str, str]) -> list[dict]:
    failures: list[dict] = []
    requirements = [
        ('phone/a11y/PhoneA11yService.kt', 'A11yProbe(', 'A11yProbe registration'),
        ('pet/PetOverlay.kt', 'PetOverlayProbe.register(', 'PetOverlayProbe registration'),
        ('nativemedia/NativeMediaPlugin.kt', 'NativeMediaProbe.register(', 'NativeMediaProbe registration'),
    ]
    tokens = ('FLAG_DEBUGGABLE', 'BuildConfig.DEBUG')
    for suffix, needle, label in requirements:
        text = find_text(android_files, suffix)
        if text is None:
            failures.append({'code': 'probe_guard_missing_source', 'detail': label + ': ' + suffix})
            continue
        lines = text.splitlines()
        occurrences = 0
        for index, line in enumerate(lines):
            if needle not in line or is_comment(line):
                continue
            occurrences += 1
            if not guarded(text, index, tokens):
                failures.append({'code': 'unguarded_debug_probe',
                                 'detail': f'{suffix}:{index + 1}: {line.strip()[:160]}'})
        if occurrences == 0:
            failures.append({'code': 'probe_guard_missing_source', 'detail': label + ': no registration found'})
    launcher = find_text(android_files, 'icons/LauncherIconProbe.kt')
    if launcher is None:
        failures.append({'code': 'probe_guard_missing_source', 'detail': 'LauncherIconProbe.kt'})
    else:
        match = re.search(r'fun register\([^)]*\)[^{]*\{', launcher)
        if match is None:
            failures.append({'code': 'probe_guard_missing_source', 'detail': 'LauncherIconProbe.register not found'})
        else:
            body = launcher[match.start():match.start() + 700]
            if 'FLAG_DEBUGGABLE' not in body or 'return null' not in body:
                failures.append({'code': 'unguarded_debug_probe',
                                 'detail': 'LauncherIconProbe.register lacks FLAG_DEBUGGABLE guard'})
    main_activity = find_text(android_files, '/MainActivity.kt')
    if main_activity is not None:
        for probe in ('A11yProbe', 'PetOverlayProbe', 'NativeMediaProbe', 'LauncherIconProbe'):
            if probe in main_activity:
                failures.append({'code': 'probe_guard_missing_source',
                                 'detail': 'MainActivity must not register ' + probe})
    return failures


def check_webview_debug(android_files: dict[str, str], dart_files: dict[str, str]) -> list[dict]:
    failures: list[dict] = []
    pattern = re.compile(r'setWebContentsDebuggingEnabled\s*\(\s*true')
    for source in (android_files, dart_files):
        for path, text in source.items():
            for index, line in enumerate(text.splitlines()):
                if is_comment(line):
                    continue
                if pattern.search(line):
                    failures.append({'code': 'webview_debugging_enabled',
                                     'detail': f'{path}:{index + 1}'})
    return failures


def check_debug_env_guards(dart_files: dict[str, str]) -> list[dict]:
    failures: list[dict] = []
    pattern = re.compile(r"fromEnvironment\(\s*['\"](" + '|'.join(DEBUG_ENV_NAMES) + r")['\"]")
    for path, text in dart_files.items():
        lines = text.splitlines()
        for index, line in enumerate(lines):
            if is_comment(line):
                continue
            match = pattern.search(line)
            if not match:
                continue
            context = '\n'.join(lines[max(0, index - 2):index + 1])
            if '!kReleaseMode' not in context:
                failures.append({'code': 'unguarded_debug_env',
                                 'detail': f'{path}:{index + 1} {match.group(1)}'})
    return failures


def check_frame_probe(dart_files: dict[str, str]) -> list[dict]:
    failures: list[dict] = []
    text = find_text(dart_files, '/dev/frame_probe.dart')
    if text is None:
        return [{'code': 'frame_probe_missing', 'detail': 'lib/dev/frame_probe.dart'}]
    if not re.search(r"const _enabled\s*=\s*!kReleaseMode\s*&&\s*bool\.fromEnvironment\('DSH_FRAME_PROBE'\)", text):
        failures.append({'code': 'frame_probe_not_release_gated',
                         'detail': '_enabled must be !kReleaseMode && DSH_FRAME_PROBE'})
    short = text.find('if (!_enabled) return startApp();')
    periodic = text.find('Timer.periodic(')
    if short < 0 or periodic < 0 or short > periodic:
        failures.append({'code': 'frame_probe_timer_unconditional',
                         'detail': 'runWithFrameProbe must return before creating its periodic timer'})
    return failures


def check_performance(lib_files: dict[str, str]) -> list[dict]:
    failures: list[dict] = []
    perf = find_text(lib_files, '/bunny/bunny_performance.dart')
    diag = find_text(lib_files, '/bunny/bunny_diagnostics.dart')
    if perf is None:
        return [{'code': 'performance_source_missing', 'detail': 'bunny_performance.dart'}]
    if diag is None:
        return [{'code': 'performance_source_missing', 'detail': 'bunny_diagnostics.dart'}]

    constructor = re.search(r'BunnyPerformance\([^)]*\)[^\n]*', perf)
    if constructor is None or any(token in constructor.group(0) for token in ('start(', 'Timer', 'addObserver')):
        failures.append({'code': 'performance_starts_by_default',
                         'detail': 'BunnyPerformance constructor must not schedule timers or observe frames'})
    required_tokens = [
        'bool get active => _end != null;',
        "if (w == null) return {'schemaVersion': 1, 'state': 'off'};",
        'void start(void Function() read, {int seconds = 60}) {',
        'void stop({bool disposing = false}) {',
        '_end!.cancel();',
        '_tick?.cancel();',
        'WidgetsBinding.instance.removeObserver(this);',
        'if (disposing) {',
        '_finishDelivery();',
    ]
    for token in required_tokens:
        if token not in perf:
            failures.append({'code': 'performance_lifecycle_missing', 'detail': token})
    poll_start = perf.find('void _poll()')
    sample_start = perf.find('void _sample()', poll_start if poll_start >= 0 else 0)
    if poll_start < 0 or sample_start < 0:
        failures.append({'code': 'performance_periodic_timer_invalid', 'detail': '_poll/_sample not found'})
    elif 'if (_visible && active)' not in perf[poll_start:sample_start] or 'Timer.periodic' not in perf[poll_start:sample_start]:
        failures.append({'code': 'performance_periodic_timer_unconditional',
                         'detail': '10s timer must live inside _poll guarded by (_visible && active)'})
    if len(re.findall(r'Timer\.periodic\(', perf)) != 1:
        failures.append({'code': 'performance_periodic_timer_unexpected',
                         'detail': 'BunnyPerformance must have exactly one periodic timer, active-only'})
    if 'FLUTTER_TEST' in perf or 'DSH_FRAME_PROBE' in perf or 'DSH_UI_TRACE' in perf:
        failures.append({'code': 'performance_test_hook_in_release',
                         'detail': 'production performance sampler must not contain test/probe switches'})
    bad_starts = []
    for path, text in lib_files.items():
        for index, line in enumerate(text.splitlines()):
            if is_comment(line):
                continue
            if re.search(r'(?:bunnyLog\.)?performance\.start\s*\(', line):
                bad_starts.append(f'{path}:{index + 1}')
    for line_no, line in enumerate(perf.splitlines(), 1):
        if '.start(' in line and not is_comment(line) and 'void start(' not in line:
            if not re.search(r'\bp\.start\(read\)', line):
                bad_starts.append(f'bunny_performance.dart:{line_no}: {line.strip()[:120]}')
    if bad_starts:
        failures.append({'code': 'performance_unexpected_start_call', 'detail': '; '.join(bad_starts[:8])})
    if not re.search(r'\bp\.start\(read\)', perf):
        failures.append({'code': 'performance_manual_start_missing', 'detail': 'PerformanceTile onTap start not found'})
    for token, code in [
        ("final performance = BunnyPerformance();", 'performance_diagnostic_missing'),
        ('performance.snapshot()', 'performance_export_missing'),
        ("'performance': perf", 'performance_export_missing'),
        ('bunnyLog.report(', 'performance_export_missing'),
        ('bunny-diagnostics-', 'performance_export_missing'),
    ]:
        haystack = diag if token != 'final performance = BunnyPerformance();' else diag
        if token not in haystack:
            failures.append({'code': code, 'detail': token})
    return failures


def check_ports(dart_files: dict[str, str], android_files: dict[str, str]) -> list[dict]:
    failures: list[dict] = []
    for path, text in {**dart_files, **android_files}.items():
        if '/dev/' in path or '/test/' in path or path.endswith('_test.dart'):
            continue
        for index, line in enumerate(text.splitlines()):
            if is_comment(line):
                continue
            match = DEBUG_PORT_RE.search(line)
            if match:
                failures.append({'code': 'debug_port_literal',
                                 'detail': f'{path}:{index + 1}: {match.group(0)}'})
    return failures


def check_servers(android_files: dict[str, str]) -> list[dict]:
    failures: list[dict] = []
    for path, text in android_files.items():
        if 'ServerSocket(' not in text:
            continue
        code_lines = [line for line in text.splitlines() if not is_comment(line)]
        if not any(token in text for token in ('127.0.0.1', 'getLoopbackAddress', 'LocalServerSocket')):
            failures.append({'code': 'server_not_loopback',
                             'detail': path + ': ServerSocket without loopback binding'})
        for index, line in enumerate(text.splitlines()):
            if is_comment(line) or 'ServerSocket(' not in line:
                continue
            match = re.search(r'ServerSocket\(\s*(0x[0-9a-fA-F]+|[0-9]+)', line)
            if match and int(match.group(1), 0) > 0:
                failures.append({'code': 'fixed_server_port',
                                 'detail': f'{path}:{index + 1}: ServerSocket({match.group(1)})'})
    return failures


def collect_log_warnings(dart_files: dict[str, str], android_files: dict[str, str]) -> list[dict]:
    warnings: list[dict] = []
    for path, text in lib_files_only(dart_files).items():
        lines = text.splitlines()
        for index, line in enumerate(lines):
            if is_comment(line):
                continue
            if 'debugPrint(' not in line and not re.search(r'(?<![A-Za-z0-9_])print\(', line):
                continue
            if guarded(text, index, ('kDebugMode', '!kReleaseMode', 'uiTraceEnabled'), window=4):
                continue
            warnings.append({'rule': 'dart_debug_print', 'path': path, 'line': index + 1,
                             'code': line.strip()[:160]})
    for path, text in android_files.items():
        if path.endswith('Probe.kt'):
            continue
        for index, line in enumerate(text.splitlines()):
            if is_comment(line) or not LOG_VERBOSE_RE.search(line):
                continue
            if INTERPOLATION_RE.search(line):
                warnings.append({'rule': 'android_verbose_log_interpolation', 'path': path,
                                 'line': index + 1, 'code': line.strip()[:160]})
    return warnings


def lib_files_only(dart_files: dict[str, str]) -> dict[str, str]:
    return {path: text for path, text in dart_files.items()
            if '/dev/' not in path and not path.endswith('_test.dart')}


def audit_repo(root: Path) -> dict:
    android_files = read_tree(root, 'dsh-go/app/android/app/src/main', ('.kt', '.java'))
    dart_files = read_tree(root, 'dsh-go/app/lib', ('.dart',))
    checks = []
    failures: list[dict] = []

    def run(check_id: str, fn):
        found = fn()
        checks.append({'id': check_id, 'status': 'fail' if found else 'pass'})
        for item in found:
            failures.append({'check': check_id, **item})

    run('runtime.probe_guards', lambda: check_probe_guards(android_files))
    run('webview.debug_disabled', lambda: check_webview_debug(android_files, dart_files))
    run('debug.frame_probe_release_disabled', lambda: check_frame_probe(dart_files))
    run('debug.env_guards', lambda: check_debug_env_guards(dart_files))
    run('performance.default_off_manual_export', lambda: check_performance(dart_files))
    run('network.no_debug_ports', lambda: check_ports(dart_files, android_files))
    run('network.loopback_servers', lambda: check_servers(android_files))
    warnings = collect_log_warnings(dart_files, android_files)
    return {
        'schema': REPORT_SCHEMA,
        'root': str(root),
        'checks': checks,
        'failures': failures,
        'warnings': warnings,
        'summary': {
            'checks': len(checks),
            'failedChecks': sum(1 for c in checks if c['status'] == 'fail'),
            'failures': len(failures),
            'warnings': len(warnings),
            'androidFiles': len(android_files),
            'dartFiles': len(dart_files),
            'debugPrintFindings': sum(1 for w in warnings if w['rule'] == 'dart_debug_print'),
            'androidVerboseLogFindings': sum(1 for w in warnings if w['rule'] == 'android_verbose_log_interpolation'),
        },
        'passed': not failures,
    }


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--repo', type=Path, default=Path(__file__).resolve().parents[3])
    parser.add_argument('--out', type=Path)
    parser.add_argument('--json', action='store_true')
    args = parser.parse_args(argv)
    if (args.repo / 'dsh-go').is_dir():
        root = args.repo.resolve()
    elif (args.repo / 'app').is_dir() and (args.repo / 'app/lib').is_dir():
        # Accept dsh-go itself for convenience.
        root = args.repo.resolve()
    else:
        root = args.repo.resolve()
    report = audit_repo(root)
    if args.out:
        args.out.parent.mkdir(parents=True, exist_ok=True)
        args.out.write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    if args.json:
        print(json.dumps(report, ensure_ascii=False, indent=2))
    else:
        print('RELEASE SURFACE AUDIT', 'PASS' if report['passed'] else 'FAIL',
              f"checks={report['summary']['checks']} failures={report['summary']['failures']} "
              f"warnings={report['summary']['warnings']}")
        for failure in report['failures'][:20]:
            print(' -', failure['code'], ':', failure['detail'])
    return 0 if report['passed'] else 1


if __name__ == '__main__':
    sys.exit(main())
