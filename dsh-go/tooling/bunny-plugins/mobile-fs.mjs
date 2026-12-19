// SPDX-License-Identifier: AGPL-3.0-only
// Only the pinned reader and package parser are linked to this scratch volume.
import { fs } from "memfs";
export const {
  constants,
  promises,
  readdirSync,
  statSync,
  watch,
  createWriteStream,
  closeSync,
  existsSync,
  fsyncSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} = fs;
export const {
  lstat,
  mkdir,
  mkdtemp,
  open,
  opendir,
  rename,
  rm,
  readdir,
  realpath,
  stat,
  writeFile,
  readFile,
} = promises;
