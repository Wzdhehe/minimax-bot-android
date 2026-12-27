// SPDX-License-Identifier: AGPL-3.0-only
export const sensitive = text => /密码|口令|密钥|令牌|验证码|校验码|动态码|助记词|私钥|安全码|复原码|身份证|银行卡|bearer|cookie|token|api.?key|secret|password|passcode|passphrase|github_pat_|sk-|gh[pousr]_|private key|verification code|one.time code|\b(?:otp|pin|cvv|2fa|mfa)\b|(?:\d[\s-]*){6}/iu.test(text.normalize('NFKC'));
// Eligibility is a privacy/size boundary only. The idle model chooses rows.
export function memoryStatement(text) {
  if (typeof text !== 'string' || text.length>160 || sensitive(text) ||
      /[\p{C}\p{Zl}\p{Zp}<>@]|https?:/iu.test(text.normalize('NFKC'))) return;
  return text.trim() || undefined;
}
export const normalized=text=>text.normalize('NFKC').trim()
  .replace(/\s+/gu,' ').replace(/[\s。.!！]+$/u,'');

// Read-only compatibility with deletion tombstones written before V5.
// Never use this lossy key for matching, merging or selecting a candidate.
export const legacyDeletionKey=text=>text.normalize('NFKC').toLowerCase().trim()
  .replace(/^(?:请记住[，：,: ]*|我(?:更)?(?:喜欢|偏好|习惯)|i prefer |please remember (?:that )?)\s*/iu,'')
  .replace(/\s+/gu,' ').replace(/[\s。.!！]+$/u,'');
