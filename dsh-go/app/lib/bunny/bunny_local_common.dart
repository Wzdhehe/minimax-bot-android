// SPDX-License-Identifier: AGPL-3.0-only
final RegExp bunnyLocalFileIdPattern = RegExp(r'^lf_[A-Za-z0-9_-]{8,120}$');

bool isBunnyLocalFileId(String? value) =>
    value != null && bunnyLocalFileIdPattern.hasMatch(value);

/// Maps host/platform errors to a small allowlist. Unknown values never leak
/// paths, URIs or platform diagnostics into UI copy.
String bunnyLocalFileError(String? code) {
  switch (code) {
    case 'insufficient_space':
    case 'local_file_revoked':
    case 'local_file_unavailable':
    case 'not_seekable':
    case 'size_unknown':
    case 'file_too_large':
    case 'invalid_image':
    case 'invalid_file':
      return code!;
    default:
      return 'local_file_unavailable';
  }
}
