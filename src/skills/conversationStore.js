'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const queues = new Map();
const clone = value => JSON.parse(JSON.stringify(value));
function fault(code, message) { return Object.assign(new Error(message), { code }); }
function collectSecrets(value, found = new Set(), parent = '', seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return [...found];
  seen.add(value);
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === 'string' && item.length >= 6 && (/api.?key|password|secret|token|authorization/i.test(key) || parent === 'keys')) found.add(item);
    else if (item && typeof item === 'object') collectSecrets(item, found, key, seen);
  }
  return [...found];
}
function cleanText(value, secrets = []) {
  return secrets.reduce((out, secret) => typeof secret === 'string' && secret ? out.split(secret).join('[已隐藏密钥]') : out, String(value ?? '').replace(/\b(?:sk-|ark-)[A-Za-z0-9_-]{12,}\b/g, '[已隐藏密钥]')
    .replace(/\bBearer\s+\S+/gi, 'Bearer [已隐藏]')
    .replace(/((?:api[_-]?key|token|secret|password)\s*["']?\s*[:=]\s*)["']?[^\s,"'}]+/gi, '$1[已隐藏]'));
}
function identityFor(context, { skillId = '' } = {}) {
  const origin = context?.origin;
  if (!['message', 'desktop-test', 'schedule'].includes(origin) || !['private', 'group'].includes(context?.chatType)
      || ['accountId', 'chatId', 'senderId'].some(k => typeof context?.[k] !== 'string' || !context[k] || context[k].length > 300 || ['unknown', 'anonymous', 'default'].includes(context[k]))) {
    throw fault('conversation_identity_missing', '技能会话缺少可信账号或发起人身份。');
  }
  const tuple = [origin, context.accountId, context.chatType, context.chatId, context.senderId];
  if (origin === 'desktop-test') {
    if (context.desktopTest !== true || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(skillId)) throw fault('conversation_identity_missing', '本机试运行缺少可信技能标识。');
    tuple.push(skillId);
  }
  if(origin==='schedule'){if(typeof context.taskId!=='string'||typeof context.occurrenceId!=='string'||typeof context.scheduleToken!=='symbol')throw fault('conversation_identity_missing','定时任务缺少本机委托标识。');tuple.push(context.taskId,context.occurrenceId,skillId);}
  return tuple;
}
function normalizedRecord(record, identity, secrets = []) {
  if (!record || !['user', 'assistant'].includes(record.role) || typeof record.sourceKey !== 'string' || !record.sourceKey
      || typeof record.text !== 'string' || !Number.isFinite(record.ts) || record.ts < 0 || !Number.isFinite(record.sequence)
      || record.accountId !== identity[1] || record.chatId !== undefined && record.chatId !== identity[3]
      || record.chatType !== undefined && record.chatType !== identity[2]) return null;
  if (record.role === 'user' && record.senderId !== identity[4]) return null;
  // Even private histories require an explicit counterpart. Never infer an old
  // assistant's target from adjacent messages or a shared display name.
  if (record.role === 'assistant' && record.explicitReplyToUserId !== identity[4]) return null;
  if (record.text.length > 10000) throw fault('conversation_message_limit', '历史消息超过技能上下文单条长度上限。');
  return { sourceKey: record.sourceKey, role: record.role, text: cleanText(record.text, secrets), ts: record.ts,
    sequence: record.sequence, accountId: record.accountId, senderId: record.senderId || '',
    ...(record.role === 'assistant' ? { explicitReplyToUserId: record.explicitReplyToUserId } : {}),
    ...(record.taskId ? { taskId: String(record.taskId) } : {}), source: String(record.source || 'skill') };
}
class SkillConversationStore {
  constructor({ root, dataDir, directory, secrets = () => [], lockTimeoutMs = 120000 } = {}) {
    if (!directory && !dataDir && !root) throw fault('conversation_storage_missing', '未配置技能会话存储目录。');
    this.directory = path.resolve(directory || path.join(dataDir || path.join(root, 'data'), 'skills', 'conversations'));
    this.lockTimeoutMs = lockTimeoutMs;
    this.secrets = typeof secrets === 'function' ? secrets : () => secrets;
  }
  pathFor(context, options = {}) {
    const identity = identityFor(context, options);
    return path.join(this.directory, crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex') + '.json');
  }
  _matchingFiles({ origin = 'message', accountId, chatId, chatType } = {}) {
    if (!fs.existsSync(this.directory)) return [];
    const targets = [];
    for (const name of fs.readdirSync(this.directory).filter(n => /^[0-9a-f]{64}\.json$/.test(n))) {
      const file = path.join(this.directory, name);
      let state;
      try { state = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { throw fault('conversation_storage_failed', '技能对话损坏，无法确认清理范围。'); }
      const id = state.identity;
      if (!Array.isArray(id)) throw fault('conversation_storage_failed', '技能对话身份无效。');
      if (id[0] !== origin || accountId && id[1] !== accountId || chatId && id[3] !== chatId || chatType && id[2] !== chatType) continue;
      targets.push(file);
    }
    return targets;
  }
  hasMatching(options = {}) { return this._matchingFiles(options).length > 0; }
  clearMatching(options = {}) {
    const targets = this._matchingFiles(options);
    const locks = [];
    try {
      for (const file of targets) {
        if (queues.has(file)) throw fault('conversation_busy', '技能正在处理该会话，请结束后再清空记忆。');
        let fd;
        try { fd = fs.openSync(file + '.lock', 'wx', 0o600); }
        catch { throw fault('conversation_busy', '技能正在处理该会话，请结束后再清空记忆。'); }
        locks.push({ file, fd });
        fs.writeFileSync(fd, JSON.stringify({ pid: process.pid }));
      }
      for (const file of targets) fs.unlinkSync(file);
    } finally {
      for (const { file, fd } of locks) { fs.closeSync(fd); fs.unlinkSync(file + '.lock'); }
    }
  }
  async withSession(context, options, action) {
    if (typeof options === 'function') { action = options; options = {}; }
    options ||= {};
    const identity = identityFor(context, options);
    const file = this.pathFor(context, options);
    const previous = queues.get(file) || Promise.resolve();
    const work = previous.catch(() => {}).then(() => this._locked(file, identity, options.signal, action));
    const settled = work.then(() => null, () => null);
    queues.set(file, settled);
    try { return await work; } finally { if (queues.get(file) === settled) queues.delete(file); }
  }
  async _locked(file, identity, signal, action) {
    if (signal?.aborted) throw fault('cancelled', '已取消');
    fs.mkdirSync(this.directory, { recursive: true });
    if (fs.lstatSync(this.directory).isSymbolicLink()) throw fault('conversation_storage_failed', '技能会话目录不能是链接。');
    const lock = file + '.lock';
    const deadline = Date.now() + this.lockTimeoutMs;
    let lockFd;
    while (lockFd === undefined) {
      if (signal?.aborted) throw fault('cancelled', '已取消');
      try { lockFd = fs.openSync(lock, 'wx', 0o600); fs.writeFileSync(lockFd, JSON.stringify({ pid: process.pid })); }
      catch (error) {
        if (error.code !== 'EEXIST') throw fault('conversation_storage_failed', '无法锁定技能会话存储。');
        // Only a dead process lock may be reclaimed; conversation age never expires.
        try {
          const owner = JSON.parse(fs.readFileSync(lock, 'utf8'));
          if (Number.isInteger(owner.pid) && owner.pid > 0) {
            try { process.kill(owner.pid, 0); } catch (e) { if (e.code === 'ESRCH') { fs.unlinkSync(lock); continue; } }
          }
        } catch { /* A corrupt/contended lock is reported, never silently overwritten. */ }
        if (Date.now() >= deadline) throw fault('conversation_busy', '该技能会话正在处理中，请稍后再试。');
        await delay(25, undefined, signal ? { signal } : {}).catch(() => { throw fault('cancelled', '已取消'); });
      }
    }
    try {
      let state;
      try {
        if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size > 4 * 1024 * 1024) throw Error('invalid file');
        state = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch (error) {
        if (error.code === 'ENOENT') state = { schemaVersion: 1, revision: 0, identity, messages: [], pending: null };
        else throw fault('conversation_storage_failed', '技能对话文件损坏或无法读取，请检查本机数据；本次未执行查询。');
      }
      if (state.schemaVersion !== 1 || !Number.isInteger(state.revision) || JSON.stringify(state.identity) !== JSON.stringify(identity)
          || !Array.isArray(state.messages) || state.messages.length > 100
          || state.messages.some(m => !normalizedRecord(m, identity))
          || state.pending !== null && (!state.pending || typeof state.pending.taskId !== 'string' || typeof state.pending.rootQuestion !== 'string'
              || !Array.isArray(state.pending.clarifications) || typeof state.pending.skillId !== 'string')) {
        throw fault('conversation_storage_failed', '技能对话格式或身份不匹配，请检查本机数据；本次未执行查询。');
      }
      if (new Set(state.messages.map(m => m.sourceKey)).size !== state.messages.length) throw fault('conversation_storage_failed', '技能对话包含重复来源记录。');
      if (state.pending) {
        const p = state.pending;
        const timeValid = value => Number.isFinite(typeof value === 'number' ? value : Date.parse(value));
        if (p.status !== 'needs_input' || !p.taskId || !p.skillId || typeof p.validatedConstraints !== 'object' || !p.validatedConstraints
            || Array.isArray(p.validatedConstraints) || !timeValid(p.createdAt) || !timeValid(p.updatedAt)
            || p.clarifications.some(c => !c || typeof c.text !== 'string' || typeof c.sourceKey !== 'string' || !timeValid(c.ts))) {
          throw fault('conversation_storage_failed', '技能待补任务格式损坏，本次未查询。');
        }
      }
      state.messages = state.messages.map(m => normalizedRecord(m, identity, this.secrets()));
      const tx = {
        read: () => clone(state),
        append: records => {
          const merged = new Map(state.messages.map(m => [m.sourceKey, m]));
          for (const record of records) {
            const normalized = normalizedRecord(record, identity, this.secrets());
            if (normalized) merged.set(normalized.sourceKey, normalized);
          }
          state.messages = [...merged.values()].sort((a, b) => a.ts - b.ts || a.sequence - b.sequence || a.sourceKey.localeCompare(b.sourceKey)).slice(-100);
        },
        setPending: task => {
          state.pending = task === null ? null : clone(task);
          if (state.pending) {
            state.pending.rootQuestion = cleanText(state.pending.rootQuestion, this.secrets());
            state.pending.clarifications = state.pending.clarifications.map(c => ({ ...c, text: cleanText(c.text, this.secrets()) }));
          }
        },
        commit: () => {
          const next = { ...state, revision: state.revision + 1 };
          const temp = file + '.' + crypto.randomUUID() + '.tmp';
          try {
            const fd = fs.openSync(temp, 'wx', 0o600);
            try { fs.writeFileSync(fd, JSON.stringify(next), 'utf8'); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
            fs.renameSync(temp, file);
            state = next;
          } catch { throw fault('conversation_storage_failed', '技能对话保存失败；本次结果未确认为可恢复状态，请检查本机数据。'); }
          finally { try { fs.unlinkSync(temp); } catch {} }
        },
      };
      return await action(tx);
    } finally {
      fs.closeSync(lockFd);
      fs.unlinkSync(lock);
    }
  }
}
module.exports = { SkillConversationStore, identityFor, normalizedRecord, cleanText, collectSecrets };
