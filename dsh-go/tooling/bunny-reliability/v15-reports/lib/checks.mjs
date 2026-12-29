// SPDX-License-Identifier: AGPL-3.0-only
export function createChecks() {
  const checks = [];
  const check = (name, ok, expected, actual, detail) => {
    const entry = {name, ok: Boolean(ok), expected, actual, ...(detail !== undefined ? {detail} : {})};
    checks.push(entry);
    return entry;
  };
  const status = () => (checks.some((c) => !c.ok) ? 'FAIL' : 'PASS');
  return {checks, check, status};
}
