'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { cleanText } = require('../skills/conversationStore');

const day = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit'});
const TRACE_KEEP_MS = 7 * 86400000;
const lastPruned = new Map();
const safeId = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,95}$/;
const protectedKey = /api[_-]?key|password|passwd|secret|authorization|cookie|credential|^(?:access|refresh|session|auth|schedule|attempt)[_-]?token$|^token$|private[_-]?key/i;
const privateKey = /^(?:accountId|chatId|senderId|senderName|sourceMessageId|msgId|sourceIds|wxid|qw_accounts?|qw_names?|sale_names?|sales_account_ids|phone_numbers?|user_wechat_ids?|mobile_encrypt|phone_group|phone|mobile|real_names?|id_card)$/i;
const hiddenKey = /^(?:system|systemPrompt|reasoning.*|thinking.*|chain_of_thought|history|rawMessages|headers|rawBody|spell)$/i;

function digest(value) {
  return createHash('sha256').update(String(value)).digest('hex').slice(0, 16);
}

function safeText(value, secrets) {
  return cleanText(value, secrets)
    .replace(/\b(?:cookie|set-cookie)\s*:\s*[^\r\n]+/gi,'Cookie: [隐藏]')
    .replace(/\bBasic\s+[A-Za-z0-9+/=]+/gi,'Basic [隐藏]')
    .replace(/\bwxid_[a-z0-9_]+/gi,v=>'wx#'+digest(v))
    .replace(/(?<!\d)(?:1[3-9]\d{9}|\d{17}[\dXx])(?!\d)/g,v=>'id#'+digest(v))
    .replace(/<think(?:ing)?>[\s\S]*?(?:<\/think(?:ing)?>|$)/gi,'');
}

function sanitize(value, secrets, key = '', metadataOnly = false) {
  if (hiddenKey.test(key)) return undefined;
  if (protectedKey.test(key)) return '[隐藏]';
  if (privateKey.test(key) && value != null) {
    return Array.isArray(value) ? value.map(v=>'id#'+digest(v)) : 'id#'+digest(value);
  }
  if (key === 'bans' && Array.isArray(value)) {
    return value.map(v=>{const [corp,account,time]=String(v).split('|');return {corp:'id#'+digest(corp),account:'id#'+digest(account),time:/^[0-9 :.-]+$/.test(time)?time:null};});
  }
  // Private chat history and repeated Skill bodies already have their own source.
  const body = /^(?:question|message|text|bubbles|content|answer|reply|summary|output|conclusion|query|snippet|title|description|detail|body|notice|instruction|necessaryInformation|compressionLoss)$/i;
  if ((['context','instructions','article'].includes(key) || (metadataOnly && body.test(key))) && typeof value === 'string') {
    return {chars:value.length, hash:digest(value)};
  }
  if (typeof value === 'string') {
    // Adapters may return function arguments as a JSON string rather than an object.
    if (key === 'arguments') {
      try { return sanitize(JSON.parse(value), secrets,'',metadataOnly); } catch { return {invalidJson:true,chars:value.length}; }
    }
    return safeText(value,secrets);
  }
  if (Array.isArray(value)) return value.map(v=>sanitize(v,secrets,key,metadataOnly));
  if (value && typeof value === 'object') {
    const entries = [];
    for (const [childKey,child] of Object.entries(value)) {
      if (hiddenKey.test(childKey)) continue;
      // Retain the counts the model saw, together with a pointer to the underlying dataset.
      if (childKey === 'rows' && Array.isArray(child)) {
        const fields = [...new Set(child.flatMap(r=>Object.keys(r || {})))].map(k=>safeText(k,secrets));
        const metrics = child.map(r=>Object.fromEntries(Object.entries(r || {}).filter(([k,v])=>
          !protectedKey.test(k) && !hiddenKey.test(k) && !privateKey.test(k) &&
          (k === 'section' || /^(stat_date|stat_day|forbidden_time)$/.test(k) ||
           (typeof v === 'number' && !/id|account|phone(?!_n$)|mobile|identity/i.test(k) && Math.abs(v) < 1e10))
        ).map(([k,v])=>[safeText(k,secrets),sanitize(v,secrets,k)])));
        entries.push([childKey,{count:child.length,fields,metrics}]);
        continue;
      }
      entries.push([safeText(childKey,secrets),sanitize(child,secrets,childKey,metadataOnly)]);
    }
    return Object.fromEntries(entries);
  }
  return value;
}

function pruneRunTraces(dataDir, now=Date.now()) {
  if (!dataDir) return;
  const root=path.join(dataDir,'agent-traces');
  if (!fs.existsSync(root) || !fs.lstatSync(root).isDirectory()) return;
  if (now - (lastPruned.get(root) || 0) < 60000) return;
  lastPruned.set(root,now);
  const oldestDay = day.format(now - TRACE_KEEP_MS);
  for (const dir of fs.readdirSync(root,{withFileTypes:true})) {
    if (!dir.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(dir.name) || dir.name > oldestDay) continue;
    const folder = path.join(root,dir.name);
    for (const entry of fs.readdirSync(folder,{withFileTypes:true})) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const file = path.join(folder,entry.name);
      if (fs.lstatSync(file).mtimeMs <= now - TRACE_KEEP_MS) fs.unlinkSync(file);
    }
    if (!fs.readdirSync(folder).length) fs.rmdirSync(folder);
  }
}

function startRunTraceCleanup(dataDir,additionalCleanup) {
  const sweep=()=>{try { pruneRunTraces(dataDir); additionalCleanup?.(dataDir); } catch { /* Retry on next sweep. */ }};
  sweep();
  const timer=setInterval(sweep,60000);
  timer.unref();
  return ()=>clearInterval(timer);
}

function createRunTrace({dataDir,runId,source,secrets=[],metadata={},metadataOnly=false} = {}) {
  const disabled = () => false;
  if (!dataDir || typeof runId !== 'string' || !safeId.test(runId)) return disabled;
  try {
    const root = path.join(dataDir,'agent-traces');
    const now = Date.now();
    const folder = path.join(root,day.format(now));
    for (const dir of [root,folder]) {
      fs.mkdirSync(dir,{recursive:true,mode:0o700});
      if (!fs.lstatSync(dir).isDirectory()) return disabled;
    }
    try { pruneRunTraces(dataDir,now); } catch { /* Cleanup is retried on future runs. */ }
    const file = path.join(folder,runId+'.jsonl');
    fs.closeSync(fs.openSync(file,'wx',0o600));
    let seq = 0;
    const record = event => {
      try {
        const row = {...sanitize(event,secrets,'',metadataOnly),runId,source,seq:++seq,at:new Date().toISOString()};
        fs.appendFileSync(file,JSON.stringify(row)+'\n','utf8');
        return true;
      } catch { return false; }
    };
    record.filePath = file;
    record({type:'run_start',metadata});
    return record;
  } catch { return disabled; }
}

module.exports = {createRunTrace,pruneRunTraces,startRunTraceCleanup,TRACE_KEEP_MS};
