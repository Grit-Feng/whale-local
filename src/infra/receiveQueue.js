'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const TERMINAL = new Set(['completed', 'failed', 'expired', 'rejected', 'cancelled']);
const ACTIVE = new Set(['pending', 'processing', 'retry']);
const lockWait = new Int32Array(new SharedArrayBuffer(4));

function stableId(input) {
  const value = input && typeof input === 'object' ? input : { sourceMessageId: input };
  const accountId = String(value.accountId ?? value.username ?? '');
  const sessionId = String(value.sessionId ?? value.chatId ?? '');
  const shard = String(value.shard ?? '');
  const localId = String(value.localId ?? value.sourceMessageId ?? value.msgId ?? value.messageId ?? '');
  if (!accountId || !sessionId || !localId) {
    const error = new Error('accountId、sessionId 和 localId 是稳定幂等键必需字段');
    error.code = 'INVALID_IDEMPOTENCY_KEY';
    throw error;
  }
  return crypto.createHash('sha256')
    .update(JSON.stringify(value.route ? [accountId, sessionId, shard, localId, value.route] : [accountId, sessionId, shard, localId]))
    .digest('hex');
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function asPositive(value, fallback) {
  return Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
}

class ReceiveQueue {
  constructor(options = {}) {
    this.filePath = path.resolve(options.filePath || options.path || path.join(process.cwd(), 'data', 'receive-queue.json'));
    this.capacity = asPositive(options.capacity, 1000);
    this.ttlMs = asPositive(options.ttlMs, 24 * 60 * 60 * 1000);
    this.leaseMs = asPositive(options.leaseMs, 60 * 1000);
    this.maxAttempts = Math.max(1, Math.floor(asPositive(options.maxAttempts, 3)));
    this.concurrency = Math.max(1, Math.floor(asPositive(options.concurrency, 4)));
    this.lockTimeoutMs = asPositive(options.lockTimeoutMs, 5000);
    this.lockStaleMs = asPositive(options.lockStaleMs, 30000);
    this.lockPath = `${this.filePath}.lock`;
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
    this.logger = options.logger || null;
    this.records = new Map();
    this.nextSequence = 1;
    this.recover();
  }

  enqueue(message, options = {}) {
    return this._mutate(() => this._enqueue(message, options));
  }

  _enqueue(message, options = {}) {
    const source = message && typeof message === 'object' ? message : { payload: message };
    const id = options.id || stableId({ ...source, ...options });
    let existing = this.records.get(id);
    if (!existing && source.route && !options.id) {
      const legacy = this.records.get(stableId({ ...source, route: undefined }));
      if (legacy && !legacy.route && (!legacy.payload?.platform || legacy.payload.platform === source.payload?.platform)) {
        legacy.route = source.route;
        this.dirty = true;
      }
      if (legacy?.route === source.route) existing = legacy;
    }
    if (existing) return { accepted: existing.status !== 'rejected', duplicate: true, record: clone(existing) };

    const now = this.now();
    this._expire(now);
    const activeCount = this._activeCount();
    if (activeCount >= this.capacity) {
      const rejected = this._newRecord({ ...source, ...options }, id, now, 'rejected');
      rejected.reason = 'capacity';
      rejected.capacity = this.capacity;
      this.records.set(id, rejected);
      this.dirty = true;
      this._log('warn', 'receive_queue_rejected', { reason: 'capacity', activeCount, capacity: this.capacity });
      return { accepted: false, duplicate: false, record: clone(rejected) };
    }

    const record = this._newRecord({ ...source, ...options }, id, now, 'pending');
    this.records.set(id, record);
    this.dirty = true;
    return { accepted: true, duplicate: false, record: clone(record) };
  }

  claim(options = {}) {
    return this._mutate(() => this._claim(options));
  }

  _claim(options = {}) {
    const now = this.now();
    this._recover(now);
    const limit = Math.min(this.concurrency, Math.max(1, Math.floor(asPositive(options.limit, this.concurrency))));
    const workerId = String(options.workerId || `worker-${process.pid}`);
    const claimed = [];
    const statusOnly=Boolean(options.through?.statusOnly);
    const slots = (statusOnly ? 1 : this.concurrency) - [...this.records.values()].filter(r => r.status === 'processing' && Boolean(r.statusOnly)===statusOnly).length;
    const candidates = [...this.records.values()]
      .filter((record) => record.status === 'pending' || record.status === 'retry')
      .sort((a, b) => a.sequence - b.sequence);
    for (const record of candidates) {
      if(Boolean(record.statusOnly)!==statusOnly && options.through) continue;
      if (claimed.length >= Math.min(slots, limit)) break;
      if (options.through && (record.accountId !== options.through.accountId ||
          record.sessionId !== options.through.sessionId || record.route !== options.through.route ||
          record.sequence > options.through.sequence)) continue;
      if (record.status === 'retry' && record.retryAt > now) continue;
      if (this._blockedByEarlier(record)) continue;
      if (record.expiresAt <= now) {
        this._transition(record, 'expired', now, 'ttl');
        continue;
      }
      record.status = 'processing';
      record.claimedAt = now;
      record.leaseUntil = now + this.leaseMs;
      record.workerId = workerId;
      record.updatedAt = now;
      claimed.push(clone(record));
    }
    if (claimed.length || candidates.some((record) => record.status === 'expired')) this.dirty = true;
    return claimed;
  }

  claimOne(options = {}) {
    return this.claim({ ...options, limit: 1 })[0] || null;
  }

  renew(id, options) {
    return this._mutate(() => {
      const record = this._get(id);
      this._assertClaim(record, options);
      if (record.expiresAt <= this.now()) throw Object.assign(new Error('队列消息已过期'), { code: 'RECEIVE_QUEUE_EXPIRED' });
      record.leaseUntil = this.now() + this.leaseMs;
      this.dirty = true;
    });
  }

  claimSkillProgress(id, options) {
    return this._mutate(() => {
      const record = this._get(id);
      this._assertClaim(record, options);
      if (record.skillProgressClaimed || record.expiresAt <= this.now()) return false;
      record.skillProgressClaimed = true;
      this.dirty = true;
      return true;
    });
  }

  ack(id, options = {}) {
    return this._mutate(() => this._ack(id, options));
  }

  _ack(id, options = {}) {
    const record = this._get(id);
    if (record.status === 'completed') return clone(record);
    this._assertClaim(record, options);
    this._transition(record, 'completed', this.now(), options.reason || 'ack');
    this.dirty = true;
    return clone(record);
  }

  retry(id, options = {}) {
    return this._mutate(() => this._retry(id, options));
  }

  _retry(id, options = {}) {
    const record = this._get(id);
    this._assertClaim(record, options);
    const now = this.now();
    record.attempts += 1;
    record.lastError = String(options.reason || 'retry');
    if (options.deadLetter || record.attempts >= this.maxAttempts) {
      record.deadLetter = true;
      this._transition(record, 'failed', now, record.lastError);
    } else {
      record.status = 'retry';
      record.retryAt = now + Math.max(0, Number(options.delayMs) || 0);
      record.leaseUntil = 0;
      record.workerId = '';
      record.updatedAt = now;
    }
    this.dirty = true;
    return clone(record);
  }

  reject(id, reason = 'rejected') {
    return this._mutate(() => this._reject(id, reason));
  }

  _reject(id, reason = 'rejected') {
    const record = this._get(id);
    if (TERMINAL.has(record.status) && record.status !== 'rejected') return clone(record);
    this._transition(record, 'rejected', this.now(), reason);
    this.dirty = true;
    return clone(record);
  }

  expire(now = this.now()) {
    return this._mutate(() => this._expire(now));
  }

  _expire(now = this.now()) {
    let changed = false;
    for (const record of this.records.values()) {
      if (!TERMINAL.has(record.status) && record.expiresAt <= now) {
        this._transition(record, 'expired', now, 'ttl');
        changed = true;
      }
    }
    if (changed) this.dirty = true;
    return changed;
  }

  recover(now = this.now()) {
    return this._mutate(() => this._recover(now));
  }

  _recover(now = this.now()) {
    let changed = false;
    for (const record of this.records.values()) {
      if (record.status === 'processing' && record.leaseUntil <= now) {
        if (record.expiresAt <= now) this._transition(record, 'expired', now, 'lease_expired_ttl');
        else {
          record.status = 'retry';
          record.retryAt = now;
          record.leaseUntil = 0;
          record.workerId = '';
          record.updatedAt = now;
        }
        changed = true;
      } else if (!TERMINAL.has(record.status) && record.expiresAt <= now) {
        this._transition(record, 'expired', now, 'ttl');
        changed = true;
      }
    }
    if (changed) this.dirty = true;
    return changed;
  }

  get(id) {
    this._refresh();
    const record = this.records.get(String(id));
    return record ? clone(record) : null;
  }

  cancel(id, reason = 'cancelled') {
    return this._mutate(() => this._cancel(id, reason));
  }

  _cancel(id, reason = 'cancelled') {
    const record = this._get(id);
    if (record.status === 'cancelled') return clone(record);
    if (record.status === 'processing') {
      const error = new Error('处理中记录不能取消，必须等待租约完成或恢复');
      error.code = 'RECEIVE_QUEUE_CANCEL_CONFLICT';
      throw error;
    }
    if (TERMINAL.has(record.status)) {
      const error = new Error('队列记录已进入终态，不能取消');
      error.code = 'RECEIVE_QUEUE_CANCEL_TERMINAL';
      throw error;
    }
    this._transition(record, 'cancelled', this.now(), reason);
    this.dirty = true;
    return clone(record);
  }

  list(options = {}) {
    this._refresh();
    const records = [...this.records.values()]
      .filter((record) => !options.status || record.status === options.status)
      .sort((a, b) => a.sequence - b.sequence);
    return records.map(clone);
  }

  stats() {
    this._refresh();
    const result = {};
    for (const record of this.records.values()) result[record.status] = (result[record.status] || 0) + 1;
    return result;
  }

  close() { /* All transitions are committed synchronously. */ }

  saveResponse(id, response, options) {
    return this._mutate(() => {
      const record = this._get(id);
      this._assertClaim(record, options);
      record.status = 'response_ready';
      record.reason = 'awaiting_original_request';
      record.updatedAt = this.now();
      record.workerId = '';
      record.leaseUntil = 0;
      record.pendingResponse = clone(response);
      this.dirty = true;
    });
  }

  takeResponse(id) {
    return this._mutate(() => {
      this._expire(this.now());
      const record = this._get(id);
      if (record.status !== 'response_ready') return null;
      const result = record.pendingResponse;
      this._transition(record, 'completed', this.now(), 'response_handed_off');
      this.dirty = true;
      return result;
    });
  }

  _newRecord(input, id, now, status) {
    const accountId = String(input.accountId ?? input.username ?? '');
    const sessionId = String(input.sessionId ?? input.chatId ?? '');
    const payload = Object.prototype.hasOwnProperty.call(input, 'payload') ? input.payload : input;
    return {
      id, sequence: this.nextSequence++, accountId, sessionId,
      ...(input.route ? { route: input.route } : {}),
      ...(input.statusOnly===true ? {statusOnly:true} : {}),
      shard: String(input.shard ?? ''), localId: String(input.localId ?? input.sourceMessageId ?? input.msgId ?? input.messageId ?? ''),
      payload: clone(payload), status, attempts: 0, createdAt: now, updatedAt: now,
      expiresAt: now + this.ttlMs, claimedAt: 0, leaseUntil: 0, workerId: '', retryAt: 0,
      reason: '', lastError: '', deadLetter: false,
    };
  }

  _blockedByEarlier(record) {
    return [...this.records.values()].some((other) => other.accountId === record.accountId && other.sessionId === record.sessionId &&
      other.route === record.route && Boolean(other.statusOnly)===Boolean(record.statusOnly) && other.sequence < record.sequence && ACTIVE.has(other.status));
  }

  _activeCount() {
    let count = 0;
    for (const record of this.records.values()) if (ACTIVE.has(record.status) || record.status === 'response_ready') count++;
    return count;
  }

  _get(id) {
    const record = this.records.get(String(id));
    if (!record) {
      const error = new Error('队列记录不存在');
      error.code = 'RECEIVE_QUEUE_NOT_FOUND';
      throw error;
    }
    return record;
  }

  _assertClaim(record, options) {
    if (record.status !== 'processing') {
      const error = new Error('队列记录未处于处理中');
      error.code = 'RECEIVE_QUEUE_NOT_PROCESSING';
      throw error;
    }
    if (record.leaseUntil <= this.now()) {
      const error = new Error('队列租约已过期');
      error.code = 'RECEIVE_QUEUE_LEASE_EXPIRED';
      throw error;
    }
    if (options.workerId && record.workerId !== String(options.workerId)) {
      const error = new Error('队列租约不属于当前 worker');
      error.code = 'RECEIVE_QUEUE_LEASE_OWNER';
      throw error;
    }
  }

  _transition(record, status, now, reason) {
    record.status = status;
    record.updatedAt = now;
    record.reason = String(reason || '');
    if (TERMINAL.has(status)) {
      delete record.pendingResponse;
      record.completedAt = status === 'completed' ? now : 0;
      record.leaseUntil = 0;
      record.workerId = '';
    }
  }

  _mutate(fn) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    this._acquireLock();
    try {
      this._refresh();
      this.dirty = false;
      const result = fn();
      if (this.dirty) this._persist();
      return result;
    } finally {
      this._releaseLock();
    }
  }

  _persist() {
    const temporary = `${this.filePath}.${process.pid}.${crypto.randomUUID()}.tmp`;
    const body = JSON.stringify({ version: 1, nextSequence: this.nextSequence, records: [...this.records.values()] });
    try {
      const handle = fs.openSync(temporary, 'wx', 0o600);
      try {
        fs.writeFileSync(handle, body, 'utf8');
        fs.fsyncSync(handle);
      } finally {
        fs.closeSync(handle);
      }
      fs.renameSync(temporary, this.filePath);
    } finally {
      fs.rmSync(temporary, { force: true });
    }
    try {
      const directory = fs.openSync(path.dirname(this.filePath), 'r');
      try { fs.fsyncSync(directory); } finally { fs.closeSync(directory); }
    } catch { /* Directory fsync is unavailable on Windows. */ }
  }

  _refresh() {
    const disk = this._readPersisted();
    this.records = new Map(disk.records.filter((record) => record && record.id).map((record) => [String(record.id), record]));
    this.nextSequence = Number(disk.nextSequence) || 1;
    for (const record of this.records.values()) this.nextSequence = Math.max(this.nextSequence, Number(record.sequence || 0) + 1);
  }

  _readPersisted() {
    if (!fs.existsSync(this.filePath)) return { version: 1, nextSequence: 1, records: [] };
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8'));
    } catch (cause) {
      const error = new Error('接收队列持久化文件损坏');
      error.code = 'RECEIVE_QUEUE_CORRUPT';
      error.cause = cause;
      throw error;
    }
    if (!parsed || parsed.version !== 1 || !Array.isArray(parsed.records)) {
      const error = new Error('接收队列持久化文件契约无效');
      error.code = 'RECEIVE_QUEUE_SCHEMA';
      throw error;
    }
    return { version: 1, nextSequence: Number(parsed.nextSequence) || 1, records: parsed.records };
  }

  _acquireLock() {
    const started = Date.now();
    while (true) {
      try {
        const handle = fs.openSync(this.lockPath, 'wx', 0o600);
        try { fs.writeFileSync(handle, JSON.stringify({ pid: process.pid }), 'utf8'); }
        finally { fs.closeSync(handle); }
        return;
      } catch (error) {
        // Windows can report EPERM while another process is releasing a lock.
        const releasing = process.platform === 'win32' && ['EPERM', 'EBUSY'].includes(error.code);
        if (error.code !== 'EEXIST' && !releasing) {
          error.code = error.code || 'RECEIVE_QUEUE_LOCK_ERROR';
          throw error;
        }
        if (Date.now() - started >= this.lockTimeoutMs) {
          const timeout = new Error('接收队列写锁获取超时');
          timeout.code = 'RECEIVE_QUEUE_LOCK_TIMEOUT';
          throw timeout;
        }
        if (!releasing && this._reapAbandonedLock(started)) continue;
        Atomics.wait(lockWait, 0, 0, 5);
      }
    }
  }

  _reapAbandonedLock(started) {
    const guard = this.lockPath + '.reap';
    let handle;
    try {
      if (started - fs.statSync(this.lockPath).mtimeMs <= this.lockStaleMs) return false;
      handle = fs.openSync(guard, 'wx', 0o600);
      if (started - fs.statSync(this.lockPath).mtimeMs <= this.lockStaleMs) return false;
      let owner;
      try { owner = JSON.parse(fs.readFileSync(this.lockPath, 'utf8')); }
      catch (err) { if (!(err instanceof SyntaxError)) throw err; }
      if (Number.isSafeInteger(owner?.pid) && owner.pid > 0) {
        try { process.kill(owner.pid, 0); return false; }
        catch (err) { if (err.code !== 'ESRCH') return false; }
      }
      fs.unlinkSync(this.lockPath);
      return true;
    } catch (err) {
      if (err.code === 'ENOENT') return true;
      if (['EEXIST', 'EPERM', 'EBUSY'].includes(err.code)) return false;
      throw err;
    } finally {
      if (handle !== undefined) {
        fs.closeSync(handle);
        fs.unlinkSync(guard);
      }
    }
  }

  _releaseLock() {
    try { fs.unlinkSync(this.lockPath); } catch (error) {
      if (error.code !== 'ENOENT') this._log('warn', 'receive_queue_lock_release_failed', { code: error.code });
    }
  }

  _log(level, event, data) {
    if (this.logger && typeof this.logger[level] === 'function') this.logger[level](event, data);
  }
}

module.exports = { ReceiveQueue, createReceiveQueue: (options) => new ReceiveQueue(options), stableId, STATUS: { response_ready: 'response_ready', pending: 'pending', processing: 'processing', completed: 'completed', retry: 'retry', failed: 'failed', expired: 'expired', rejected: 'rejected', cancelled: 'cancelled' } };
