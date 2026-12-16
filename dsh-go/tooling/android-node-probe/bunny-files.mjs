// SPDX-License-Identifier: AGPL-3.0-only
// Preview-only deliverables library. Text files live in the preview main
// database so the library survives a reopen and stays searchable; no shell or
// arbitrary host path is ever touched.
import { randomUUID } from 'node:crypto';

const MAX_NAME = 200;
const MAX_FOLDER_DEPTH = 8;
const MAX_CONTENT = 262144;
const SEGMENT = /^[^/\\\u0000-\u001f]{1,80}$/;

const MIME = new Map(Object.entries({
  txt: 'text/plain', md: 'text/markdown', markdown: 'text/markdown', json: 'application/json',
  csv: 'text/csv', tsv: 'text/tab-separated-values', html: 'text/html', htm: 'text/html',
  xml: 'application/xml', yaml: 'text/yaml', yml: 'text/yaml', css: 'text/css',
  js: 'text/javascript', mjs: 'text/javascript', ts: 'text/plain', tsx: 'text/plain',
  jsx: 'text/plain', py: 'text/x-python', java: 'text/plain', kt: 'text/plain', go: 'text/plain',
  rs: 'text/plain', c: 'text/plain', h: 'text/plain', cpp: 'text/plain', sh: 'text/plain',
  sql: 'text/plain', log: 'text/plain', pdf: 'application/pdf',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  mp4: 'video/mp4', mov: 'video/quicktime', avi: 'video/x-msvideo', mkv: 'video/x-matroska',
}));

export function fileMime(name) {
  const ext = String(name).split('.').pop()?.toLowerCase() ?? '';
  return MIME.get(ext) ?? 'text/plain';
}

export function fileType(name, mime) {
  const ext = String(name).split('.').pop()?.toLowerCase() ?? '';
  if (mime?.startsWith('image/') || ['png', 'jpg', 'jpeg', 'gif', 'webp'].includes(ext)) return 'image';
  if (mime?.startsWith('video/') || ['mp4', 'mov', 'avi', 'mkv'].includes(ext)) return 'video';
  if (ext === 'pdf' || mime === 'application/pdf') return 'doc';
  if (['js', 'mjs', 'ts', 'tsx', 'jsx', 'py', 'java', 'kt', 'go', 'rs', 'c', 'h', 'cpp', 'sh', 'sql', 'css', 'html', 'htm', 'json', 'xml', 'yaml', 'yml'].includes(ext)) return 'code';
  if (['txt', 'md', 'markdown', 'csv', 'tsv', 'log'].includes(ext) || mime?.startsWith('text/')) return 'doc';
  return 'other';
}

export function cleanName(value) {
  if (typeof value !== 'string') throw Error('invalid_name');
  const name = value.trim();
  if (!name || name.length > MAX_NAME || name === '.' || name === '..' || /[/\\\u0000-\u001f]/.test(name)) {
    throw Error('invalid_name');
  }
  return name;
}

export function cleanFolder(value) {
  if (value == null || value === '' || value === '/') return '';
  if (typeof value !== 'string' || value.length > 512 || value.includes('\\') || /[\u0000-\u001f]/.test(value)) {
    throw Error('invalid_folder');
  }
  const parts = value.split('/').filter((part, index) => !(index === 0 && part === ''));
  if (parts.length > MAX_FOLDER_DEPTH) throw Error('invalid_folder');
  return parts.map(part => {
    if (!SEGMENT.test(part) || part === '.' || part === '..' || part.trim() !== part) throw Error('invalid_folder');
    return part;
  }).join('/');
}

function joinFolder(folder, name) {
  return folder ? folder + '/' + name : name;
}

function parentPath(path) {
  const index = path.lastIndexOf('/');
  return index < 0 ? '' : path.slice(0, index);
}

function baseName(path) {
  const index = path.lastIndexOf('/');
  return index < 0 ? path : path.slice(index + 1);
}

function likeEscape(text) {
  return text.replace(/[\\%_]/g, ch => '\\' + ch);
}

export function createDeliverableStore({ db }) {
  db.exec(`CREATE TABLE IF NOT EXISTS preview_folders (
    path TEXT PRIMARY KEY, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)`);
  db.exec(`CREATE TABLE IF NOT EXISTS preview_files (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, folder TEXT NOT NULL, mime TEXT NOT NULL,
    size INTEGER NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
    source TEXT NOT NULL, content TEXT NOT NULL)`);
  db.exec('CREATE INDEX IF NOT EXISTS preview_files_folder ON preview_files(folder, name)');

  const selectFile = db.prepare('SELECT * FROM preview_files WHERE id=?');
  const selectAllFiles = db.prepare('SELECT * FROM preview_files ORDER BY id');
  const selectFolders = db.prepare('SELECT * FROM preview_folders ORDER BY path');
  const insertFile = db.prepare('INSERT INTO preview_files (id,name,folder,mime,size,created_at,updated_at,source,content) VALUES (?,?,?,?,?,?,?,?,?)');
  const updateFileContent = db.prepare('UPDATE preview_files SET mime=?, size=?, updated_at=?, source=?, content=? WHERE id=?');
  const updateFileName = db.prepare('UPDATE preview_files SET name=?, updated_at=? WHERE id=?');
  const updateFileFolder = db.prepare('UPDATE preview_files SET folder=?, updated_at=? WHERE id=?');
  const insertFolder = db.prepare('INSERT OR IGNORE INTO preview_folders (path,created_at,updated_at) VALUES (?,?,?)');
  const touchFolder = db.prepare('UPDATE preview_folders SET updated_at=? WHERE path=?');
  const deleteFolderRow = db.prepare('DELETE FROM preview_folders WHERE path=?');
  const deleteFileRow = db.prepare('DELETE FROM preview_files WHERE id=?');
  const renameFolderRows = db.prepare('UPDATE preview_folders SET path=?, updated_at=? WHERE path=?');
  const moveFolderFiles = db.prepare('UPDATE preview_files SET folder=?, updated_at=? WHERE folder=?');
  const moveFolderSubfolders = db.prepare('UPDATE preview_folders SET path=?, updated_at=? WHERE path=?');

  function rowMeta(row) {
    return {
      id: row.id, name: row.name, folder: row.folder,
      path: row.folder ? row.folder + '/' + row.name : row.name,
      mime: row.mime, size: row.size,
      type: fileType(row.name, row.mime), createdAt: row.created_at, updatedAt: row.updated_at,
      source: row.source,
    };
  }

  function folderRow(path, createdAt, updatedAt) {
    return { path, name: baseName(path), parent: parentPath(path), createdAt, updatedAt };
  }

  function ensureFolder(path) {
    if (!path) return;
    const now = Date.now();
    const parts = path.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const partial = parts.slice(0, i).join('/');
      insertFolder.run(partial, now, now);
    }
  }

  function get(id) {
    if (typeof id !== 'string' || !id) return null;
    const row = selectFile.get(id);
    return row ? rowMeta(row) : null;
  }

  function filesMeta(ids) {
    if (!Array.isArray(ids)) return [];
    return ids.map(id => get(id)).filter(Boolean);
  }

  function list({ folder, query, type, sort } = {}) {
    const folders = selectFolders.all().map(row => folderRow(row.path, row.created_at, row.updated_at));
    let rows = selectAllFiles.all();
    if (typeof folder === 'string') {
      const clean = cleanFolder(folder);
      rows = rows.filter(row => row.folder === clean);
    }
    if (typeof query === 'string' && query.trim()) {
      const needle = query.trim().toLowerCase();
      rows = rows.filter(row => row.name.toLowerCase().includes(needle) || row.content.toLowerCase().includes(needle));
    }
    if (typeof type === 'string' && type && type !== 'all') {
      rows = rows.filter(row => fileType(row.name, row.mime) === type);
    }
    const key = typeof sort === 'string' ? sort : 'time_desc';
    const compare = {
      time_desc: (a, b) => b.updated_at - a.updated_at || b.created_at - a.created_at || a.name.localeCompare(b.name),
      time_asc: (a, b) => a.updated_at - b.updated_at || a.created_at - b.created_at || a.name.localeCompare(b.name),
      size_desc: (a, b) => b.size - a.size || b.updated_at - a.updated_at,
      size_asc: (a, b) => a.size - b.size || b.updated_at - a.updated_at,
      name_asc: (a, b) => a.name.localeCompare(b.name) || a.folder.localeCompare(b.folder),
    }[key] ?? ((a, b) => b.updated_at - a.updated_at);
    rows.sort(compare);
    return { folders, files: rows.map(rowMeta) };
  }

  function deliver({ name, content, folder, source = 'agent' } = {}) {
    const clean = cleanName(name);
    const dir = cleanFolder(folder ?? '');
    if (typeof content !== 'string' || content.length > MAX_CONTENT || !content.length) throw Error('invalid_content');
    ensureFolder(dir);
    const mime = fileMime(clean);
    const size = Buffer.byteLength(content, 'utf8');
    const now = Date.now();
    const existing = selectAllFiles.all().find(row => row.folder === dir && row.name === clean);
    if (existing) {
      updateFileContent.run(mime, size, now, source, content, existing.id);
      return { ...rowMeta(selectFile.get(existing.id)), created: false };
    }
    if (selectFolders.all().some(row => row.path === joinFolder(dir, clean))) throw Error('name_conflict');
    const id = 'file_' + randomUUID();
    insertFile.run(id, clean, dir, mime, size, now, now, source, content);
    return { ...rowMeta(selectFile.get(id)), created: true };
  }

  function read(id) {
    const row = selectFile.get(id);
    if (!row) throw Error('file_missing');
    return { ...rowMeta(row), text: row.content };
  }

  function mkdir({ parent, name } = {}) {
    const dir = cleanFolder(parent ?? '');
    const clean = cleanName(name);
    const path = joinFolder(dir, clean);
    if (selectFolders.all().some(row => row.path === path) ||
        selectAllFiles.all().some(row => joinFolder(row.folder, row.name) === path)) {
      throw Error('name_conflict');
    }
    ensureFolder(path);
    const row = selectFolders.all().find(item => item.path === path);
    return { folder: folderRow(row.path, row.created_at, row.updated_at) };
  }

  function renameFile({ id, name } = {}) {
    const row = selectFile.get(id);
    if (!row) throw Error('file_missing');
    const clean = cleanName(name);
    if (clean === row.name) return rowMeta(row);
    if (selectAllFiles.all().some(item => item.folder === row.folder && item.name === clean)) throw Error('name_conflict');
    if (selectFolders.all().some(item => item.path === joinFolder(row.folder, clean))) throw Error('name_conflict');
    const now = Date.now();
    updateFileName.run(clean, now, id);
    const updated = selectFile.get(id);
    const mime = fileMime(updated.name);
    if (mime !== updated.mime) db.prepare('UPDATE preview_files SET mime=? WHERE id=?').run(mime, id);
    return rowMeta(selectFile.get(id));
  }

  function moveFile({ id, folder } = {}) {
    const row = selectFile.get(id);
    if (!row) throw Error('file_missing');
    const dir = cleanFolder(folder ?? '');
    if (dir === row.folder) return rowMeta(row);
    ensureFolder(dir);
    if (selectAllFiles.all().some(item => item.id !== id && item.folder === dir && item.name === row.name)) throw Error('name_conflict');
    if (selectFolders.all().some(item => item.path === joinFolder(dir, row.name))) throw Error('name_conflict');
    updateFileFolder.run(dir, Date.now(), id);
    return rowMeta(selectFile.get(id));
  }

  function renameFolder({ path, name } = {}) {
    const oldPath = cleanFolder(path);
    if (!oldPath) throw Error('invalid_folder');
    const clean = cleanName(name);
    const parent = parentPath(oldPath);
    const nextPath = joinFolder(parent, clean);
    if (nextPath === oldPath) return { path: oldPath };
    const folders = selectFolders.all();
    if (!folders.some(row => row.path === oldPath)) throw Error('folder_missing');
    if (folders.some(row => row.path === nextPath) ||
        selectAllFiles.all().some(row => joinFolder(row.folder, row.name) === nextPath)) {
      throw Error('name_conflict');
    }
    const now = Date.now();
    db.transaction(() => {
      for (const row of folders) {
        if (row.path === oldPath) {
          renameFolderRows.run(nextPath, now, oldPath);
        } else if (row.path.startsWith(oldPath + '/')) {
          moveFolderSubfolders.run(nextPath + row.path.slice(oldPath.length), now, row.path);
        }
      }
      for (const row of selectAllFiles.all()) {
        if (row.folder === oldPath || row.folder.startsWith(oldPath + '/')) {
          const moved = nextPath + row.folder.slice(oldPath.length);
          updateFileFolder.run(moved, now, row.id);
        }
      }
    })();
    return { path: nextPath };
  }

  function moveFolder({ path, parent } = {}) {
    const oldPath = cleanFolder(path);
    if (!oldPath) throw Error('invalid_folder');
    const targetParent = cleanFolder(parent ?? '');
    if (targetParent === oldPath || targetParent.startsWith(oldPath + '/')) throw Error('invalid_folder');
    const nextPath = joinFolder(targetParent, baseName(oldPath));
    if (nextPath === oldPath) return { path: oldPath };
    const folders = selectFolders.all();
    if (!folders.some(row => row.path === oldPath)) throw Error('folder_missing');
    if (folders.some(row => row.path === nextPath) ||
        selectAllFiles.all().some(row => joinFolder(row.folder, row.name) === nextPath)) {
      throw Error('name_conflict');
    }
    ensureFolder(targetParent);
    const now = Date.now();
    db.transaction(() => {
      for (const row of folders) {
        if (row.path === oldPath) {
          renameFolderRows.run(nextPath, now, oldPath);
        } else if (row.path.startsWith(oldPath + '/')) {
          moveFolderSubfolders.run(nextPath + row.path.slice(oldPath.length), now, row.path);
        }
      }
      for (const row of selectAllFiles.all()) {
        if (row.folder === oldPath || row.folder.startsWith(oldPath + '/')) {
          updateFileFolder.run(nextPath + row.folder.slice(oldPath.length), now, row.id);
        }
      }
    })();
    return { path: nextPath };
  }

  function deleteFile({ id } = {}) {
    if (typeof id !== 'string' || !id) throw Error('file_missing');
    const row = selectFile.get(id);
    if (!row) throw Error('file_missing');
    deleteFileRow.run(id);
    return rowMeta(row);
  }

  function deleteFolder({ path } = {}) {
    const oldPath = cleanFolder(path);
    if (!oldPath) throw Error('invalid_folder');
    const folders = selectFolders.all();
    if (!folders.some(row => row.path === oldPath)) throw Error('folder_missing');
    db.transaction(() => {
      for (const row of selectAllFiles.all()) {
        if (row.folder === oldPath || row.folder.startsWith(oldPath + '/')) deleteFileRow.run(row.id);
      }
      for (const row of folders) {
        if (row.path === oldPath || row.path.startsWith(oldPath + '/')) deleteFolderRow.run(row.path);
      }
    })();
    return { path: oldPath };
  }

  function exportAll() {
    return {
      folders: selectFolders.all().map(row => row.path),
      files: selectAllFiles.all().map(row => ({ ...rowMeta(row), text: row.content })),
    };
  }

  function handle(body) {
    if (!body || typeof body !== 'object') throw Error('invalid_request');
    switch (body.op) {
      case 'list': return list(body);
      case 'export': return exportAll();
      case 'read': return read(body.id);
      case 'mkdir': return mkdir(body);
      case 'renameFile': return { file: renameFile(body) };
      case 'moveFile': return { file: moveFile(body) };
      case 'deleteFile': return { file: deleteFile(body) };
      case 'renameFolder': return { folder: renameFolder(body) };
      case 'moveFolder': return { folder: moveFolder(body) };
      case 'deleteFolder': return { folder: deleteFolder(body) };
      default: throw Error('invalid_request');
    }
  }

  return { get, filesMeta, list, exportAll, deliver, read, mkdir, renameFile, moveFile, deleteFile, renameFolder, moveFolder, deleteFolder, handle };
}
