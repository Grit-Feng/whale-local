'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
function fileFor(dataDir, account) {
  return path.join(dataDir, 'contacts-accounts', crypto.createHash('sha256').update(account, 'utf8').digest('hex') + '.json');
}
function persistAccount(dataDir, snapshot) {
  if (!snapshot || typeof snapshot.account !== 'string' || !snapshot.account.trim() || !Array.isArray(snapshot.items)) return;
  const file = fileFor(dataDir, snapshot.account);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.tmp-' + crypto.randomUUID();
  try {
    fs.writeFileSync(temp, JSON.stringify({ account: snapshot.account, updatedAt: Number(snapshot.updatedAt) || 0, items: snapshot.items }), 'utf8');
    fs.renameSync(temp, file);
  } finally { try { fs.unlinkSync(temp); } catch {} }
}
module.exports = { fileFor, persistAccount };
