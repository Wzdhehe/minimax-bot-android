// SPDX-License-Identifier: AGPL-3.0-only
// Preview-only deliverables library. Text files live in the preview main
// database so the library survives a reopen and stays searchable; no shell or
// arbitrary host path is ever touched.
import { ubuntuFiles } from './bunny-ubuntu-files.mjs';
import { createHash, randomUUID } from 'node:crypto';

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

function fileVersion(row) {
  return createHash('sha256').update(JSON.stringify({
    id: row.id, name: row.name, folder: row.folder, mime: row.mime,
    size: row.size, source: row.source, updatedAt: row.updated_at,
    content: createHash('sha256').update(String(row.content ?? '')).digest('hex'),
  })).digest('hex');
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
  const selectTarget = db.prepare('SELECT * FROM preview_files WHERE folder=? AND name=? ORDER BY id LIMIT 1');
  // Bound metadata scans separately from file contents. A single search must
  // never materialize the whole contents of the deliverable library.
  const selectPaths = db.prepare(`SELECT id,name,folder,size,updated_at AS updated FROM preview_files
    WHERE ?='' OR folder=? OR substr(folder,1,length(?)+1)=?||'/' OR
      (CASE WHEN folder='' THEN name ELSE folder||'/'||name END)=?
    ORDER BY folder,name,id LIMIT 10001`);
  function scanPaths(path) {
    const rows = selectPaths.all(path,path,path,path,path);
    if (rows.length > 10000) throw Error('search_limit');
    return rows.map(row => ({...row,path:joinFolder(row.folder,row.name)}));
  }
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

  const {binary,binaryPart,publishUbuntu}=ubuntuFiles({
    db,insertFile,selectTarget,selectFile,selectFolders,rowMeta,cleanName,publishNew,
  });

  function rowMeta(row) {
    return {
      id: row.id, name: row.name, folder: row.folder,
      path: row.folder ? row.folder + '/' + row.name : row.name,
      mime: row.mime, size: row.size,
      type: fileType(row.name, row.mime), createdAt: row.created_at, updatedAt: row.updated_at,
      source: row.source, version: fileVersion(row),
    };
  }

  function folderVersion(path, folderRows = selectFolders.all(), fileRows = selectAllFiles.all()) {
    const clean = cleanFolder(path);
    const prefix = clean ? clean + '/' : '';
    const folders = folderRows
      .filter(row => !clean || row.path === clean || row.path.startsWith(prefix))
      .map(row => ({ path: row.path, updatedAt: row.updated_at }))
      .sort((a, b) => a.path.localeCompare(b.path));
    const files = fileRows
      .filter(row => !clean || row.folder === clean || row.folder.startsWith(prefix))
      .map(row => ({ id: row.id, name: row.name, folder: row.folder, version: fileVersion(row) }))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
    return createHash('sha256').update(JSON.stringify({ path: clean, folders, files })).digest('hex');
  }

  function folderRow(path, createdAt, updatedAt, version) {
    return { path, name: baseName(path), parent: parentPath(path), createdAt, updatedAt, version };
  }

  function ensureFolder(path) {
    if (!path) return;
    const now = Date.now();
    const parts = path.split('/');
    for (let i = 1; i <= parts.length; i++) {
      const partial = parts.slice(0, i).join('/');
      if (selectTarget.get(parentPath(partial),baseName(partial))) throw Error('name_conflict');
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
    const folderRows = selectFolders.all();
    const allRows = selectAllFiles.all();
    const folders = folderRows.map(row => folderRow(row.path, row.created_at, row.updated_at,
      folderVersion(row.path, folderRows, allRows)));
    let rows = allRows;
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

  function targetState({ name, folder } = {}) {
    const clean = cleanName(name);
    const dir = cleanFolder(folder ?? '');
    const row = selectTarget.get(dir,clean) ?? null;
    return {
      name: clean, folder: dir, target: joinFolder(dir, clean),
      exists: Boolean(row), id: row?.id ?? null,
      version: row ? fileVersion(row) : 'absent',
    };
  }

  function deliver({ name, content, folder, source = 'agent', baseVersion } = {}, recordCommit) {
    const clean = cleanName(name);
    const dir = cleanFolder(folder ?? '');
    if (typeof content !== 'string' || content.length > MAX_CONTENT || !content.length) throw Error('invalid_content');
    if (baseVersion !== undefined && typeof baseVersion !== 'string') throw Error('version_conflict');
    const mime = fileMime(clean);
    const size = Buffer.byteLength(content, 'utf8');
    return db.transaction(() => {
      const existing = selectTarget.get(dir,clean);
      const current = existing ? fileVersion(existing) : 'absent';
      if (baseVersion !== undefined && baseVersion !== current) throw Error('version_conflict');
      const now = Date.now();
      if (existing) {
        if (binary(existing.id)) throw Error('name_conflict');
        updateFileContent.run(mime, size, now, source, content, existing.id);
        const row = { ...rowMeta(selectFile.get(existing.id)), created: false };
        recordCommit?.([row]);
        return row;
      }
      if (selectFolders.all().some(row => row.path === joinFolder(dir, clean))) throw Error('name_conflict');
      ensureFolder(dir);
      const id = 'file_' + randomUUID();
      insertFile.run(id, clean, dir, mime, size, now, now, source, content);
      const row = { ...rowMeta(selectFile.get(id)), created: true };
      recordCommit?.([row]);
      return row;
    })();
  }

  function publishNew({ baseFolder = '', outputs = [], source = 'code' } = {}, recordCommit) {
    if (typeof baseFolder !== 'string') throw Error('invalid_folder');
    const base = cleanFolder(baseFolder);
    if (!Array.isArray(outputs) || !outputs.length || outputs.length > 64) throw Error('invalid_request');
    const cleanSource = typeof source === 'string' && source ? source.replace(/[^\w:.-]/g, '').slice(0, 120) || 'code' : 'code';
    const entries = outputs.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error('invalid_request');
      if (typeof item.path !== 'string' || !item.path) throw Error('invalid_output_path');
      const parts = item.path.split('/');
      const rawName = parts.pop();
      const dir = parts.join('/');
      let folder; let name;
      try {
        folder = cleanFolder([base, dir].filter(Boolean).join('/'));
        name = cleanName(rawName);
      } catch { throw Error('invalid_output_path'); }
      if (name !== rawName) throw Error('invalid_output_path');
      const content = item.content;
      if (typeof content !== 'string' || !content.length || content.length > MAX_CONTENT) throw Error('invalid_content');
      return { name, folder, content, source: cleanSource, mime: fileMime(name), size: Buffer.byteLength(content, 'utf8') };
    });
    const targets = new Set();
    for (const entry of entries) {
      const key = joinFolder(entry.folder, entry.name);
      if (targets.has(key)) throw Error('duplicate_output');
      targets.add(key);
    }
    return db.transaction(() => {
      const existingFiles = selectAllFiles.all();
      const existingFolders = selectFolders.all();
      const existingPaths = new Set(existingFiles.map(row => joinFolder(row.folder, row.name)));
      const folderPaths = new Set(existingFolders.map(row => row.path));
      for (const key of targets) {
        if (existingPaths.has(key)) throw Error('target_exists');
        if (folderPaths.has(key)) throw Error('name_conflict');
      }
      const newFolders = new Set();
      for (const entry of entries) {
        if (!entry.folder) continue;
        const parts = entry.folder.split('/');
        for (let index = 1; index <= parts.length; index += 1) newFolders.add(parts.slice(0, index).join('/'));
      }
      for (const prefix of newFolders) {
        if (existingPaths.has(prefix) || targets.has(prefix)) throw Error('name_conflict');
      }
      const now = Date.now();
      const rows = entries.map(entry => {
        ensureFolder(entry.folder);
        const id = 'file_' + randomUUID();
        insertFile.run(id, entry.name, entry.folder, entry.mime, entry.size, now, now, entry.source, entry.content);
        return { ...rowMeta(selectFile.get(id)), created: true };
      });
      recordCommit?.(rows);
      return rows;
    })();
  }

  function read(id) {
    const row = selectFile.get(id);
    if (!row) throw Error('file_missing');
    return { ...rowMeta(row), text: row.content, ...(binary(id)?{binary:true}:{}) };
  }

  function editFile({ id, oldText, newText, version, replaceAll = false, source } = {}, recordCommit) {
    if (typeof id !== 'string' || !id) throw Error('file_missing');
    if (typeof oldText !== 'string' || !oldText) throw Error('invalid_request');
    if (typeof newText !== 'string') throw Error('invalid_request');
    return db.transaction(() => {
      const row = selectFile.get(id);
      if (!row) throw Error('file_missing');
      requireFileVersion(row, version);
      const content = String(row.content ?? '');
      const first = content.indexOf(oldText);
      if (first < 0) throw Error('text_not_found');
      if (replaceAll !== true && content.indexOf(oldText, first + 1) >= 0) throw Error('text_not_unique');
      // Check expansion before allocating the replacement, including repeated one-byte matches.
      let count = 1;
      if (replaceAll === true) {
        for (let at = first; (at = content.indexOf(oldText, at + oldText.length)) !== -1;) count++;
      }
      if (content.length + count * (newText.length - oldText.length) > MAX_CONTENT) throw Error('invalid_content');
      const next = replaceAll === true ? content.split(oldText).join(newText)
        : content.slice(0, first) + newText + content.slice(first + oldText.length);
      if (!next.length || next.length > MAX_CONTENT) throw Error('invalid_content');
      const now = Date.now();
      const mime = fileMime(row.name);
      const size = Buffer.byteLength(next, 'utf8');
      updateFileContent.run(mime, size, now, source ?? row.source, next, id);
      const updated = rowMeta(selectFile.get(id));
      recordCommit?.([updated]);
      return updated;
    })();
  }

  function mkdir({ parent, name } = {}) {
    const dir = cleanFolder(parent ?? '');
    const clean = cleanName(name);
    const path = joinFolder(dir, clean);
    return db.transaction(() => {
      if (selectFolders.all().some(row => row.path === path) ||
          selectAllFiles.all().some(row => joinFolder(row.folder, row.name) === path)) {
        throw Error('name_conflict');
      }
      ensureFolder(path);
      const folderRows = selectFolders.all();
      const row = folderRows.find(item => item.path === path);
      return { folder: folderRow(row.path, row.created_at, row.updated_at,
        folderVersion(path, folderRows, selectAllFiles.all())) };
    })();
  }

  function requireFileVersion(row, version) {
    if (typeof version !== 'string' || !version || version !== fileVersion(row)) throw Error('version_conflict');
  }

  function renameFile({ id, name, version } = {}) {
    return db.transaction(() => {
      const row = selectFile.get(id);
      if (!row) throw Error('file_missing');
      requireFileVersion(row, version);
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
    })();
  }

  function moveFile({ id, folder, version } = {}) {
    return db.transaction(() => {
      const row = selectFile.get(id);
      if (!row) throw Error('file_missing');
      requireFileVersion(row, version);
      const dir = cleanFolder(folder ?? '');
      if (dir === row.folder) return rowMeta(row);
      if (selectAllFiles.all().some(item => item.id !== id && item.folder === dir && item.name === row.name)) throw Error('name_conflict');
      if (selectFolders.all().some(item => item.path === joinFolder(dir, row.name))) throw Error('name_conflict');
      ensureFolder(dir);
      updateFileFolder.run(dir, Date.now(), id);
      return rowMeta(selectFile.get(id));
    })();
  }

  function requireFolderVersion(version, expected) {
    if (typeof version !== 'string' || !version || version !== expected) throw Error('version_conflict');
  }

  function renameFolder({ path, name, version } = {}) {
    const oldPath = cleanFolder(path);
    if (!oldPath) throw Error('invalid_folder');
    const clean = cleanName(name);
    const parent = parentPath(oldPath);
    const nextPath = joinFolder(parent, clean);
    return db.transaction(() => {
      const folders = selectFolders.all();
      const files = selectAllFiles.all();
      if (!folders.some(row => row.path === oldPath)) throw Error('folder_missing');
      requireFolderVersion(version, folderVersion(oldPath, folders, files));
      if (nextPath === oldPath) return { path: oldPath, version };
      if (folders.some(row => row.path === nextPath) ||
          files.some(row => joinFolder(row.folder, row.name) === nextPath)) {
        throw Error('name_conflict');
      }
      const now = Date.now();
      for (const row of folders) {
        if (row.path === oldPath) {
          renameFolderRows.run(nextPath, now, oldPath);
        } else if (row.path.startsWith(oldPath + '/')) {
          moveFolderSubfolders.run(nextPath + row.path.slice(oldPath.length), now, row.path);
        }
      }
      for (const row of files) {
        if (row.folder === oldPath || row.folder.startsWith(oldPath + '/')) {
          const moved = nextPath + row.folder.slice(oldPath.length);
          updateFileFolder.run(moved, now, row.id);
        }
      }
      return { path: nextPath, version: folderVersion(nextPath) };
    })();
  }

  function moveFolder({ path, parent, version } = {}) {
    const oldPath = cleanFolder(path);
    if (!oldPath) throw Error('invalid_folder');
    const targetParent = cleanFolder(parent ?? '');
    if (targetParent === oldPath || targetParent.startsWith(oldPath + '/')) throw Error('invalid_folder');
    const nextPath = joinFolder(targetParent, baseName(oldPath));
    return db.transaction(() => {
      const folders = selectFolders.all();
      const files = selectAllFiles.all();
      if (!folders.some(row => row.path === oldPath)) throw Error('folder_missing');
      requireFolderVersion(version, folderVersion(oldPath, folders, files));
      if (nextPath === oldPath) return { path: oldPath, version };
      if (folders.some(row => row.path === nextPath) ||
          files.some(row => joinFolder(row.folder, row.name) === nextPath)) {
        throw Error('name_conflict');
      }
      ensureFolder(targetParent);
      const now = Date.now();
      for (const row of folders) {
        if (row.path === oldPath) {
          renameFolderRows.run(nextPath, now, oldPath);
        } else if (row.path.startsWith(oldPath + '/')) {
          moveFolderSubfolders.run(nextPath + row.path.slice(oldPath.length), now, row.path);
        }
      }
      for (const row of files) {
        if (row.folder === oldPath || row.folder.startsWith(oldPath + '/')) {
          const moved = nextPath + row.folder.slice(oldPath.length);
          updateFileFolder.run(moved, now, row.id);
        }
      }
      return { path: nextPath, version: folderVersion(nextPath) };
    })();
  }

  // Trash lives outside the active tables. All model reads, path scans and
  // mirror exports continue to see only live items. Never retain a device path.
  db.exec('CREATE TABLE IF NOT EXISTS preview_trash (' +
    'id TEXT PRIMARY KEY,kind TEXT NOT NULL,path TEXT NOT NULL,deleted_at INTEGER NOT NULL,' +
    'version TEXT NOT NULL,file_count INTEGER NOT NULL,bytes INTEGER NOT NULL)');
  db.exec('CREATE TABLE IF NOT EXISTS preview_trash_files (' +
    'entry TEXT NOT NULL,id TEXT PRIMARY KEY,name TEXT NOT NULL,folder TEXT NOT NULL,mime TEXT NOT NULL,' +
    'size INTEGER NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,source TEXT NOT NULL,content TEXT NOT NULL)');
  db.exec('CREATE INDEX IF NOT EXISTS preview_trash_by_entry ON preview_trash_files(entry)');
  db.exec('CREATE TABLE IF NOT EXISTS preview_trash_folders (' +
    'entry TEXT NOT NULL,path TEXT NOT NULL,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,PRIMARY KEY(entry,path))');
  const archiveFile = db.prepare('INSERT INTO preview_trash_files SELECT ?,id,name,folder,mime,size,created_at,updated_at,source,content FROM preview_files WHERE id=?');
  const archiveFolder = db.prepare('INSERT INTO preview_trash_folders SELECT ?,path,created_at,updated_at FROM preview_folders WHERE path=?');
  const trashRows = db.prepare('SELECT id,kind,path,deleted_at AS deletedAt,version,file_count AS files,bytes FROM preview_trash ORDER BY deleted_at DESC,id');
  const trashRow = db.prepare('SELECT * FROM preview_trash WHERE id=?');
  const restoreFile = db.prepare('INSERT INTO preview_files(id,name,folder,mime,size,created_at,updated_at,source,content) ' +
    'SELECT id,?,?,mime,size,created_at,max(updated_at+1,?),source,content FROM preview_trash_files WHERE entry=? AND id=?');
  const restoreFolder = db.prepare('INSERT INTO preview_folders(path,created_at,updated_at) VALUES(?,?,?)');

  function archive(kind, path, files, folders) {
    const entry = 'trash_' + randomUUID();
    db.prepare('INSERT INTO preview_trash VALUES(?,?,?,?,?,?,?)').run(
      entry, kind, path, Date.now(), randomUUID(), files.length, files.reduce((sum, row) => sum + row.size, 0));
    for (const row of files) {
      if (archiveFile.run(entry, row.id).changes !== 1) throw Error('version_conflict');
      deleteFileRow.run(row.id);
    }
    for (const row of folders) {
      if (archiveFolder.run(entry, row.path).changes !== 1) throw Error('version_conflict');
      deleteFolderRow.run(row.path);
    }
  }

  function listTrash() {
    const items = trashRows.all();
    const version = createHash('sha256').update(JSON.stringify(items.map(item => item.version))).digest('hex');
    return { items, version };
  }

  function discard(entry) {
    db.prepare('DELETE FROM ubuntu_binary WHERE id IN (SELECT id FROM preview_trash_files WHERE entry=?) AND id NOT IN (SELECT id FROM preview_files)').run(entry);
    db.prepare('DELETE FROM preview_trash_files WHERE entry=?').run(entry);
    db.prepare('DELETE FROM preview_trash_folders WHERE entry=?').run(entry);
    db.prepare('DELETE FROM preview_trash WHERE id=?').run(entry);
  }

  // Preserve both versions if another file or directory took the original path.
  function restorePath(path, folder) {
    const parent = parentPath(path);
    const name = baseName(path);
    const dot = folder ? -1 : name.lastIndexOf('.');
    const suffix = dot > 0 ? name.slice(dot) : '';
    const stem = dot > 0 ? name.slice(0, dot) : name;
    const dir = db.prepare('SELECT 1 FROM preview_folders WHERE path=?');
    ensureFolder(parent);
    for (let i = 1; i <= 10000; i++) {
      const candidate = i === 1 ? name : stem + ' (' + i + ')' + suffix;
      const full = joinFolder(parent, candidate);
      if (!dir.get(full) && !selectTarget.get(parent, candidate)) {
        if (folder) cleanFolder(full);
        else cleanName(candidate);
        return full;
      }
    }
    throw Error('name_conflict');
  }

  function changeTrash({ op, id, version }) {
    return db.transaction(() => {
      if (op === 'emptyTrash') {
        const snapshot = listTrash();
        if (snapshot.version !== version) throw Error('version_conflict');
        for (const item of snapshot.items) discard(item.id);
        return { purged: snapshot.items.length };
      }
      const entry = typeof id === 'string' && trashRow.get(id);
      if (!entry || entry.version !== version) throw Error('version_conflict');
      if (op === 'purgeTrash') {
        discard(id);
        return { purged: 1 };
      }
      const folder = entry.kind === 'folder';
      const target = restorePath(entry.path, folder);
      const now = Date.now();
      const folders = db.prepare('SELECT * FROM preview_trash_folders WHERE entry=? ORDER BY path').all(id);
      const files = db.prepare('SELECT id,name,folder FROM preview_trash_files WHERE entry=?').all(id);
      if (files.length !== entry.file_count || (folder && !folders.some(row => row.path === entry.path))) {
        throw Error('version_conflict');
      }
      const rebase = path => {
        if (path !== entry.path && !path.startsWith(entry.path + '/')) throw Error('invalid_folder');
        return cleanFolder(target + path.slice(entry.path.length));
      };
      for (const row of folders) {
        restoreFolder.run(rebase(row.path), row.created_at, Math.max(now, row.updated_at + 1));
      }
      for (const row of files) {
        const name = folder ? row.name : baseName(target);
        const dir = folder ? rebase(row.folder) : parentPath(target);
        if (selectTarget.get(dir, name) || restoreFile.run(name, dir, now, id, row.id).changes !== 1) {
          throw Error('version_conflict');
        }
      }
      discard(id);
      return { path: target };
    })();
  }

  function deleteFile({ id, version } = {}) {
    return db.transaction(() => {
      if (typeof id !== 'string' || !id) throw Error('file_missing');
      const row = selectFile.get(id);
      if (!row) throw Error('file_missing');
      requireFileVersion(row, version);
      archive('file', joinFolder(row.folder, row.name), [row], []);
      return rowMeta(row);
    })();
  }

  function deleteFolder({ path, version } = {}) {
    const oldPath = cleanFolder(path);
    if (!oldPath) throw Error('invalid_folder');
    return db.transaction(() => {
      const folders = selectFolders.all();
      const files = selectAllFiles.all();
      if (!folders.some(row => row.path === oldPath)) throw Error('folder_missing');
      requireFolderVersion(version, folderVersion(oldPath, folders, files));
      const inside = value => value === oldPath || value.startsWith(oldPath + '/');
      archive('folder', oldPath, files.filter(row => inside(row.folder)), folders.filter(row => inside(row.path)));
      return { path: oldPath };
    })();
  }

  function exportAll() {
    return {
      folders: selectFolders.all().map(row => row.path),
      files: selectAllFiles.all().map(row => ({ ...rowMeta(row), text: row.content, ...(binary(row.id)?{binary:true}:{}) })),
    };
  }

  // Retention is opt-in. Sweep at startup and on access, including after
  // a long period with no Android process running.
  db.exec('CREATE TABLE IF NOT EXISTS preview_trash_policy (id INTEGER PRIMARY KEY, days INTEGER NOT NULL)');
  const policy = db.prepare('SELECT days FROM preview_trash_policy WHERE id=1');
  function retention() { return policy.get()?.days ?? 0; }
  function sweepTrash(days) {
    if (!days) return 0;
    const expired = db.prepare('SELECT id FROM preview_trash WHERE deleted_at <= ?').all(Date.now()-days*86400000);
    for (const row of expired) discard(row.id);
    return expired.length;
  }
  const sweep = db.transaction(() => sweepTrash(retention()));
  sweep();

  function trashFiles(items) {
    if (!Array.isArray(items) || !items.length) throw Error('invalid_request');
    return db.transaction(() => {
      for (const item of items) {
        const row = typeof item?.id === 'string' && selectFile.get(item.id);
        if (!row) throw Error('version_conflict');
        requireFileVersion(row,item.version);
        archive('file', joinFolder(row.folder, row.name), [row], []);
      }
      return { moved:items.length };
    })();
  }

  function handle(body) {
    if (!body || typeof body !== 'object') throw Error('invalid_request');
    switch (body.op) {
      case 'list': sweep(); return list(body);
      case 'trashFiles': return trashFiles(body.items);
      case 'retention': return {days:retention()};
      case 'setRetention': {
        if (![0,1,3,7,14,30,60,90].includes(body.days)) throw Error('invalid_request');
        return db.transaction(() => {
          db.prepare('INSERT OR REPLACE INTO preview_trash_policy VALUES (1,?)').run(body.days);
          return {days:body.days,purged:sweepTrash(body.days)};
        })();
      }
      case 'listTrash': sweep(); return listTrash();
      case 'purgeTrash':
      case 'emptyTrash':
      case 'restoreTrash': return changeTrash(body);
      case 'binaryPart': return binaryPart(body);
      case 'export': return exportAll();
      case 'read': return read(body.id);
      case 'mkdir': return mkdir(body);
      case 'renameFile': return { file: renameFile(body) };
      case 'moveFile': return { file: moveFile(body) };
      case 'trashFile':
      case 'deleteFile': return { file: deleteFile(body) };
      case 'renameFolder': return { folder: renameFolder(body) };
      case 'moveFolder': return { folder: moveFolder(body) };
      case 'trashFolder':
      case 'deleteFolder': return { folder: deleteFolder(body) };
      default: throw Error('invalid_request');
    }
  }

  // List cards only need metadata. Do not read or hash content for the list.
  function projectTaskFiles(rows){
    if(!rows?.length)return;
    const owners=new Map(rows.map(row=>['task:'+row.sessionId,row.files=[]]));
    const entries=db.prepare(`SELECT source,id,name,mime,size,updated_at AS updatedAt
      FROM preview_files WHERE source IN (SELECT value FROM json_each(?)) ORDER BY source,id`);
    for(const {source,...file} of entries.all(JSON.stringify([...owners.keys()])))owners.get(source)?.push(file);
  }
  return { get, scanPaths, filesMeta, projectTaskFiles, list, exportAll, deliver, publishNew, publishUbuntu, read, editFile, mkdir, renameFile, moveFile, deleteFile, renameFolder, moveFolder, deleteFolder, handle, targetState, folderVersion };
}
