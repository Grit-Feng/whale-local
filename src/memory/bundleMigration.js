'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { validateBundle } = require('./backup');
const OLD_KIND = 'whale-girl-memory';
const NEW_KIND = 'whale-grit-memory';
const fail = code => { throw Object.assign(new Error(code), { code }); };
const hash = bytes => crypto.createHash('sha256').update(bytes).digest('hex');

// Locate the root value without reserializing message bodies or large numeric IDs.
function rootKindSpan(text) {
  let depth = 0, expectingKey = false, kind = null;
  const keys = new Set();
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === '"') {
      const start = i++;
      for (; i < text.length; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '"') break;
      }
      if (depth === 1 && expectingKey) {
        const key = JSON.parse(text.slice(start, i + 1));
        if (keys.has(key)) fail('duplicate_root_key');
        keys.add(key);
        expectingKey = false;
        if (key === 'kind') {
          let from = i + 1;
          while (/\s/.test(text[from] || '') || text[from] === ':') from++;
          let to = from + 1;
          if (text[from] !== '"') fail('invalid_kind');
          for (; to < text.length; to++) {
            if (text[to] === '\\') to++;
            else if (text[to] === '"') break;
          }
          kind = [from, to + 1];
        }
      }
    } else if (c === '{' || c === '[') {
      depth++;
      if (depth === 1) expectingKey = true;
    } else if (c === '}' || c === ']') depth--;
    else if (c === ',' && depth === 1) expectingKey = true;
  }
  return kind;
}

function convertBundle(bytes) {
  const raw = bytes.toString('utf8');
  if (!Buffer.from(raw, 'utf8').equals(bytes)) fail('invalid_utf8');
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : '';
  const text = raw.slice(bom.length);
  let bundle;
  try { bundle = JSON.parse(text); } catch { fail('invalid_json'); }
  if (!bundle || Array.isArray(bundle) || typeof bundle !== 'object') fail('invalid_bundle');
  const span = rootKindSpan(text);
  if (!span || ![OLD_KIND, NEW_KIND].includes(bundle.kind)) fail('unsupported_kind');
  if (![1, 2].includes(bundle.version)) fail('unsupported_version');
  try { validateBundle({ ...bundle, kind: NEW_KIND }); } catch { fail('invalid_bundle'); }
  if (bundle.kind === NEW_KIND) return { status: 'already_current', bytes, beforeHash: hash(bytes), afterHash: hash(bytes) };
  const converted = Buffer.from(bom + text.slice(0, span[0]) + JSON.stringify(NEW_KIND) + text.slice(span[1]), 'utf8');
  return { status: 'ready', bytes: converted, beforeHash: hash(bytes), afterHash: hash(converted) };
}

function safePath(root, target) {
  root = path.resolve(root);
  target = path.resolve(target);
  const rel = path.relative(root, target);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) fail('outside_root');
  // Reject links in every existing component, including the declared root's parents.
  let current = path.parse(target).root;
  for (const part of target.slice(current.length).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) fail('symlink_not_allowed');
  }
  return target;
}

function writeDurable(file, bytes) {
  const fd = fs.openSync(file, 'wx', 0o600);
  try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function migrateFile(file, { root, apply = false } = {}) {
  if (!root) fail('root_required');
  file = safePath(root, file);
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.nlink > 1) fail('not_regular_file');
  const original = fs.readFileSync(file);
  const converted = convertBundle(original);
  const report = { file, status: converted.status, beforeHash: converted.beforeHash, afterHash: converted.afterHash };
  if (!apply || converted.status === 'already_current') return report;
  const lock = file + '.kind-migration.lock';
  const tmp = file + '.' + crypto.randomUUID() + '.tmp';
  let locked = false;
  try {
    writeDurable(lock, Buffer.from('offline memory kind migration'));
    locked = true;
    const backupDir = path.join(path.dirname(file), '.memory-kind-backups');
    fs.mkdirSync(backupDir, { recursive: true });
    safePath(root, backupDir);
    const backup = path.join(backupDir, path.basename(file) + '.' + converted.beforeHash + '.bak');
    if (fs.existsSync(backup)) {
      safePath(root, backup);
      if (!fs.readFileSync(backup).equals(original)) fail('backup_conflict');
    } else writeDurable(backup, original);
    if (!fs.readFileSync(backup).equals(original)) fail('backup_verification_failed');
    writeDurable(tmp, converted.bytes);
    // Offline operation: cooperating converter lock + last-moment source check.
    safePath(root, file);
    const current = fs.lstatSync(file);
    if (current.nlink > 1 || current.ino !== stat.ino || current.mtimeMs !== stat.mtimeMs || !fs.readFileSync(file).equals(original)) fail('source_changed');
    fs.renameSync(tmp, file);
    if (!fs.readFileSync(file).equals(converted.bytes)) fail('verification_failed');
    return { ...report, status: 'migrated', backup };
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
    if (locked) fs.unlinkSync(lock);
  }
}

module.exports = { convertBundle, migrateFile, safePath };
