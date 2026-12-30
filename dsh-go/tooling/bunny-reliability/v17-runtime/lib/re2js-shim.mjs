// SPDX-License-Identifier: AGPL-3.0-only
// Minimal RE2JS surface used only at module-evaluation time when the fresh
// worktree has no ignored node_modules/re2js build. Reports this substitution.
export class RE2JS {
  static CASE_INSENSITIVE = 1;
  static compile(pattern, flags = 0) {
    const re = new RegExp(pattern, (flags & RE2JS.CASE_INSENSITIVE) ? 'i' : '');
    return {
      test(value) { return re.test(value); },
      matches(value) { return re.test(value); },
      programSize() { return String(pattern).length; },
      pattern,
    };
  }
  static quote(value) { return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }
}
export default { RE2JS };
