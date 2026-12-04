'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const STATUS = Object.freeze({
  SEND_REQUESTED: 'send_requested',
  LOCALLY_PERSISTED: 'locally_persisted',
  BRIDGE_ACCEPTED: 'bridge_accepted',
  SENT_UNCONFIRMED: 'sent_unconfirmed',
  DELIVERY_CONFIRMED: 'delivery_confirmed',
  SEND_FAILED: 'send_failed',
  SEND_EXPIRED: 'send_expired',
  SEND_CANCELLED: 'send_cancelled'
});

const TERMINAL = new Set([
  STATUS.DELIVERY_CONFIRMED,
  STATUS.SEND_FAILED,
  STATUS.SEND_EXPIRED,
  STATUS.SEND_CANCELLED
]);

const BACKUP_REASONS = new Set([...Object.values(STATUS), 'cancelled', 'retry_requested', 'retry_exhausted',
  'confirmation_timeout', 'confirmation_timeout_after_restart', 'bridge_disconnected', 'outbound_failed',
  'bridge_not_selected', 'outbound_partial', 'outbound_unknown', 'legacy_dispatch_unknown', 'dispatch_started',
  'local_handoff_pending', 'delivery_receipt_validated', 'restore_dispatch_unknown', 'restore_confirmation_unverified']);
const EVENT_TYPES = new Set([...Object.values(STATUS), 'failed', 'expired', 'dispatch_started', 'dispatch_unknown']);
const HASH = /^[a-f0-9]{64}$/;
const BRIDGE_FAILURES = new Set(['draft_preexisting','draft_unreadable','draft_changed','draft_cleanup_failed',
  'chat_mismatch','draft_text_mismatch','send_button_missing','input_dirty','input_not_empty','content_mismatch','rate_limited']);
const BRIDGE_UNCERTAIN = new Set(['click_uncertain','residue_left','partial','unverified']);
function chatScope(accountId, chatId) {
  return crypto.createHash('sha256').update(JSON.stringify([accountId, chatId])).digest('hex');
}

function invalidSnapshot() {
  throw Object.assign(new Error('发送状态备份记录无效'), {code: 'SEND_STATUS_SNAPSHOT_INVALID'});
}

function snapshotRecord(row) {
  if (!row || typeof row.sendId !== 'string' || !HASH.test(row.sendId)
      || typeof row.fingerprint !== 'string' || !HASH.test(row.fingerprint) || !Object.values(STATUS).includes(row.status)
      || !Number.isSafeInteger(row.attempt) || row.attempt < 0 || !Array.isArray(row.attempts)
      || !Array.isArray(row.receiptIds) || !Number.isFinite(row.createdAt) || !Number.isFinite(row.updatedAt)) invalidSnapshot();
  const result = { version: 2, sendId: row.sendId, fingerprint: row.fingerprint, status: row.status,
    reason: BACKUP_REASONS.has(row.reason) ? row.reason : row.status, attempt: row.attempt,
    dispatchPending: row.dispatchPending === true, createdAt: row.createdAt, updatedAt: row.updatedAt };
  for (const field of ['retryCount', 'retryAt', 'awaitingUntil', 'expiredAt', 'failedAt', 'confirmedAt', 'cancelledAt']) {
    if (row[field] === undefined) continue;
    if (!Number.isFinite(row[field]) || row[field] < 0) invalidSnapshot();
    result[field] = row[field];
  }
  if (Object.values(STATUS).includes(row.snapshotStatus)) result.snapshotStatus = row.snapshotStatus;
  result.receiptIds = row.receiptIds.map(id => {
    if (typeof id !== 'string' || !id) invalidSnapshot();
    return /^sha256:[a-f0-9]{64}$/.test(id) ? id : 'sha256:' + crypto.createHash('sha256').update(id).digest('hex');
  });
  if (row.status === STATUS.DELIVERY_CONFIRMED && (!row.attempt || !row.confirmedAt || !result.receiptIds.length)) invalidSnapshot();
  result.attempts = row.attempts.map(a => {
    if (!a || !Number.isSafeInteger(a.attempt) || a.attempt < 1 || !Number.isFinite(a.startedAt) || !Array.isArray(a.events)) invalidSnapshot();
    const events = a.events.map(e => {
      if (!e || !EVENT_TYPES.has(e.type) || !Number.isFinite(e.at)) invalidSnapshot();
      const event = { type: e.type, at: e.at };
      if (BACKUP_REASONS.has(e.reason)) event.reason = e.reason;
      return event;
    });
    return { attempt: a.attempt, startedAt: a.startedAt, events };
  });
  return result;
}

function newerEvidence(incoming, local) {
  if (local.status === STATUS.DELIVERY_CONFIRMED) return false;
  // 无签名备份只提供历史说明；保留本地已领取尝试及其可验证的回执绑定。
  if (incoming.status === STATUS.DELIVERY_CONFIRMED) {
    return !TERMINAL.has(local.status) && !local.dispatchPending
      && [STATUS.SEND_REQUESTED, STATUS.LOCALLY_PERSISTED].includes(local.status);
  }
  if (local.status === STATUS.SEND_CANCELLED) return false;
  if (incoming.attempt !== local.attempt) return incoming.attempt > local.attempt;
  if ((incoming.retryCount || 0) !== (local.retryCount || 0)) return (incoming.retryCount || 0) > (local.retryCount || 0);
  if (TERMINAL.has(local.status)) return false;
  const stages = [STATUS.SEND_REQUESTED, STATUS.LOCALLY_PERSISTED, STATUS.BRIDGE_ACCEPTED, STATUS.SENT_UNCONFIRMED];
  if (TERMINAL.has(incoming.status)) return true;
  if (stages.indexOf(incoming.status) !== stages.indexOf(local.status)) return stages.indexOf(incoming.status) > stages.indexOf(local.status);
  return incoming.dispatchPending && !local.dispatchPending;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function text(value) {
  return String(value == null ? '' : value).trim();
}

function stableSendId(input) {
  const value = input && typeof input === 'object' ? input : {};
  const accountId = text(value.accountId);
  const sessionId = text(value.sessionId || value.chatId);
  const sourceMessageId = text(value.sourceMessageId || value.messageId || value.msgId);
  const requestKey = text(value.requestKey || value.clientRequestId);
  if (!accountId || !sessionId || !sourceMessageId) {
    const error = new Error('accountId、sessionId 和 sourceMessageId 是稳定发送幂等键必需字段');
    error.code = 'INVALID_SEND_IDEMPOTENCY_KEY';
    throw error;
  }
  return crypto.createHash('sha256')
    .update(JSON.stringify([accountId, sessionId, sourceMessageId, requestKey]))
    .digest('hex');
}

function fingerprint(input) {
  return crypto.createHash('sha256').update(JSON.stringify({
    accountId: text(input.accountId),
    sessionId: text(input.sessionId || input.chatId),
    sourceMessageId: text(input.sourceMessageId || input.messageId || input.msgId),
    requestKey: text(input.requestKey || input.clientRequestId),
    content: input.content == null ? null : input.content,
    mediaType: text(input.mediaType)
  })).digest('hex');
}

function positive(value, fallback) {
  return Number.isFinite(Number(value)) && Number(value) > 0 ? Number(value) : fallback;
}

function pendingDelete(error) {
  return process.platform === 'win32' && (error.code === 'EPERM' || error.code === 'EBUSY');
}

class SendStatusStore {
  constructor(options = {}) {
    this.filePath = path.resolve(options.filePath || options.path || path.join(process.cwd(), 'data', 'send-status.json'));
    this.lockPath = `${this.filePath}.lock`;
    this.archiveDir = `${this.filePath}.archive`;
    this.lockTimeoutMs = positive(options.lockTimeoutMs, 5000);
    this.lockStaleMs = positive(options.lockStaleMs, 30000);
    this.confirmationTimeoutMs = positive(options.confirmationTimeoutMs, 10 * 60 * 1000);
    this.maxAttempts = Math.max(1, Math.floor(positive(options.maxAttempts, 3)));
    this.maxRecords = Math.max(1, Math.floor(positive(options.maxRecords, 10000)));
    this.now = typeof options.now === 'function' ? options.now : () => Date.now();
    this.receiptValidator = typeof options.receiptValidator === 'function' ? options.receiptValidator : null;
    this.records = new Map();
    this.recover();
  }

  request(input = {}) {
    const sendId = stableSendId(input);
    if (input.sendId && input.sendId !== sendId) this._fail('INVALID_SEND_IDEMPOTENCY_KEY', 'sendId 与幂等键不匹配');
    return this._mutate((state, now) => {
      const existing = state.records.get(sendId) || this._archived(sendId);
      const fp = fingerprint(input);
      if (existing) {
        if (existing.fingerprint !== fp) this._fail('SEND_IDEMPOTENCY_CONFLICT', '稳定 sendId 对应内容不一致');
        return clone(existing);
      }
      this._makeRoom(state, 1);
      const record = {
        version: 2,
        sendId,
        fingerprint: fp,
        ...(input.agentRunId ? {agentRunId:input.agentRunId, chatScope:chatScope(input.accountId,input.sessionId)} : {}),
        status: STATUS.SEND_REQUESTED,
        reason: 'send_requested',
        createdAt: now,
        updatedAt: now,
        attempt: 0,
        attemptToken: '',
        attempts: [],
        receiptIds: []
      };
      state.records.set(sendId, record);
      return clone(record);
    });
  }

  get(sendId) {
    this._refresh();
    if (this._due(this.records.get(text(sendId)), this.now())) this.recover();
    const record = this.records.get(text(sendId)) || this._archived(text(sendId));
    return record ? clone(record) : null;
  }

  list() {
    return this._mutate(state => [...this._allRecords(state).values()].map(clone));
  }

  forAgentRun(runId, {accountId, chatId} = {}) {
    if (!runId || !accountId || !chatId) return null;
    this._refresh();
    const scope = chatScope(accountId, chatId);
    const matches = row => row.agentRunId === runId && row.chatScope === scope && row.createdAt >= this.now()-7*86400000;
    const row = [...this.records.values()].find(matches) ||
      (fs.existsSync(this.archiveDir) && [...this._allRecords({records:this.records}).values()].find(matches));
    if (!row) return null;
    let {sendId,status,reason,attempt,updatedAt,localOutcome} = this.get(row.sendId);
    // 超时只表示没有独立的送达证明；保留桥接当时实际观察到的操作。
    if (status === STATUS.SEND_EXPIRED && ['sent','unknown'].includes(localOutcome)) {
      status = STATUS.SENT_UNCONFIRMED;
      reason = row.localReason || 'unverified';
    }
    return {sendId,status,reason,attempt,updatedAt};
  }

  recordLocalOutcome(receipt, dispatchScope) {
    return this._mutate((state, now) => {
      const row = this._record(state, receipt.sendId);
      if (!row.agentRunId || row.agentRunId !== receipt.agentRunId || !row.attemptToken ||
          row.dispatchScope !== dispatchScope || row.chatScope !== chatScope(receipt.accountId,receipt.chatId) ||
          receipt.attempt !== row.attempt || receipt.attemptToken !== row.attemptToken)
        this._fail('INVALID_LOCAL_RECEIPT', '回执与原发送尝试不匹配');
      const sent = receipt.outcome === 'sent' && receipt.reason === 'sent';
      const failed = receipt.outcome === 'failed' && BRIDGE_FAILURES.has(receipt.reason);
      const unknown = receipt.outcome === 'unknown' && BRIDGE_UNCERTAIN.has(receipt.reason);
      if (!sent && !failed && !unknown) this._fail('INVALID_LOCAL_RECEIPT', '无效的桥接执行结果');
      // 只接受当前领取的一次结果。重复、相互矛盾或迟到的结果不覆盖已登记事实。
      if (row.localOutcome || TERMINAL.has(row.status)) return row.status;
      if (!row.dispatchPending || row.reason !== 'local_handoff_pending') this._fail('INVALID_LOCAL_RECEIPT', '此消息非本地桥接尝试');
      row.localOutcome = receipt.outcome;
      row.localReason = receipt.reason;
      row.reason = receipt.reason;
      row.updatedAt = now;
      row.dispatchPending = false;
      row.awaitingUntil = failed ? 0 : now + this.confirmationTimeoutMs;
      row.status = failed ? STATUS.SEND_FAILED : STATUS.SENT_UNCONFIRMED;
      if (failed) row.failedAt = now;
      this._appendAttemptEvent(row, failed ? 'failed' : unknown ? 'dispatch_unknown' : 'sent_unconfirmed', now, row.reason);
      return row.status;
    });
  }

  static validateSnapshot(snapshot) {
    if (!snapshot || snapshot.version !== 1 || !Array.isArray(snapshot.records)) invalidSnapshot();
    const records = snapshot.records.map(snapshotRecord);
    if (new Set(records.map(r => r.sendId)).size !== records.length) invalidSnapshot();
    return {version: 1, records};
  }

  snapshot() {
    return this._mutate(state => ({version: 1, records: [...this._allRecords(state).values()].map(snapshotRecord)}));
  }

  restoreSnapshot(snapshot) {
    const {records} = SendStatusStore.validateSnapshot(snapshot);
    return this._mutate((state, now) => {
      const result = {added: 0, retained: 0, updated: 0};
      for (const row of records) {
        const local = state.records.get(row.sendId) || this._archived(row.sendId);
        if (local && local.fingerprint !== row.fingerprint) this._fail('SEND_IDEMPOTENCY_CONFLICT', '备份与本地消息指纹不匹配');
        if (local && !newerEvidence(row, local)) {
          result.retained++;
          continue;
        }
        // 备份不包含发送凭据；导入未终态记录仅供追查/显式重试，绝不创建可自动领取的新工作。
        if (!TERMINAL.has(row.status) || row.status === STATUS.DELIVERY_CONFIRMED) {
          row.snapshotStatus = row.status;
          row.status = STATUS.SEND_EXPIRED;
          row.reason = row.snapshotStatus === STATUS.DELIVERY_CONFIRMED ? 'restore_confirmation_unverified' : 'restore_dispatch_unknown';
          row.expiredAt = now;
          row.updatedAt = now;
        }
        row.attemptToken = '';
        row.dispatchPending = false;
        row.awaitingUntil = 0;
        state.records.set(row.sendId, row);
        if (local) result.updated++;
        else result.added++;
      }
      if (state.records.size > this.maxRecords) {
        // 一次原子发布整个合并结果后才拆分归档；崩溃时下次打开从该提交继续。
        this._write(state);
        this._makeRoom(state, 0);
      }
      return result;
    });
  }

  markLocallyPersisted(sendId) { return this._transition(sendId, STATUS.LOCALLY_PERSISTED, 'locally_persisted'); }
  claimDispatch(sendId, options = {}) {
    return this._mutate((state, now) => {
      const record = this._record(state, sendId);
      const claimed = record.status === STATUS.LOCALLY_PERSISTED && !record.dispatchPending
        && !(record.retryAt > now);
      if (claimed) this._startAttempt(record, now, options);
      return { claimed, record: clone(record) };
    });
  }
  markBridgeAccepted(sendId, options = {}) {
    return this._beginAttempt(sendId, STATUS.BRIDGE_ACCEPTED, options, 'bridge_accepted');
  }
  markDispatchUnknown(sendId, reason, binding) {
    return this._mutate((state, now) => {
      const record = this._record(state, sendId);
      this._checkAttempt(record, binding);
      if (TERMINAL.has(record.status)) return clone(record);
      if (!record.dispatchPending) this._fail('INVALID_SEND_TRANSITION', '消息尚未领取发送');
      record.reason = reason === 'outbound_partial' ? reason : 'outbound_unknown';
      record.updatedAt = now;
      this._appendAttemptEvent(record, 'dispatch_unknown', now, record.reason);
      return clone(record);
    });
  }
  markSentUnconfirmed(sendId, options = {}) {
    return this._beginAttempt(sendId, STATUS.SENT_UNCONFIRMED, options, 'sent_unconfirmed');
  }

  fail(sendId, reason = 'send_failed', options = {}) {
    return this._mutate((state, now) => {
      const record = this._record(state, sendId);
      this._checkAttempt(record, options);
      if (TERMINAL.has(record.status)) return clone(record);
      record.status = STATUS.SEND_FAILED;
      record.reason = text(reason) || 'send_failed';
      record.updatedAt = now;
      record.failedAt = now;
      this._appendAttemptEvent(record, 'failed', now, record.reason);
      return clone(record);
    });
  }

  expire(sendId, reason = 'confirmation_timeout', options = {}) {
    return this._mutate((state, now) => {
      const record = this._record(state, sendId);
      this._checkAttempt(record, options);
      if (TERMINAL.has(record.status)) return clone(record);
      record.status = STATUS.SEND_EXPIRED;
      record.reason = text(reason) || 'confirmation_timeout';
      record.updatedAt = now;
      record.expiredAt = now;
      this._appendAttemptEvent(record, 'expired', now, record.reason);
      return clone(record);
    });
  }

  cancel(sendId, reason = 'cancelled', options = {}) {
    return this._mutate((state, now) => {
      const record = this._record(state, sendId);
      this._checkAttempt(record, options);
      if (TERMINAL.has(record.status) || record.dispatchPending ||
          [STATUS.BRIDGE_ACCEPTED, STATUS.SENT_UNCONFIRMED].includes(record.status)) {
        this._fail('SEND_CANCEL_CONFLICT', '已提交或已终止的消息不能取消');
      }
      record.status = STATUS.SEND_CANCELLED;
      record.reason = text(reason) || 'cancelled';
      record.updatedAt = now;
      record.cancelledAt = now;
      return clone(record);
    });
  }

  retry(sendId, options = {}) {
    return this._mutate((state, now) => {
      const record = this._record(state, sendId);
      if ([STATUS.DELIVERY_CONFIRMED, STATUS.SEND_CANCELLED].includes(record.status)) return clone(record);
      if (record.snapshotStatus === STATUS.DELIVERY_CONFIRMED) return clone(record);
      if (![STATUS.SEND_FAILED, STATUS.SEND_EXPIRED].includes(record.status)) {
        this._fail('INVALID_SEND_TRANSITION', '只有失败或过期的消息可重试');
      }
      if (record.attempt >= this.maxAttempts || (record.retryCount || 0) >= this.maxAttempts - 1) {
        record.status = STATUS.SEND_FAILED;
        record.reason = 'retry_exhausted';
        record.updatedAt = now;
        if (!state.records.has(record.sendId)) this._archive(record);
        return clone(record);
      }
      if (!state.records.has(record.sendId)) {
        this._makeRoom(state, 1);
        state.records.set(record.sendId, record);
      }
      record.status = STATUS.SEND_REQUESTED;
      record.retryCount = (record.retryCount || 0) + 1;
      record.reason = text(options.reason) || 'retry_requested';
      record.dispatchPending = false;
      record.attemptToken = '';
      record.awaitingUntil = 0;
      record.updatedAt = now;
      const defaultDelay = Math.min(30000, 250 * 2 ** (record.retryCount - 1));
      const delay = Number.isFinite(options.backoffMs) && options.backoffMs >= 0 ? options.backoffMs : defaultDelay;
      record.retryAt = now + delay;
      return clone(record);
    });
  }

  confirmDelivery(receipt = {}) {
    return this._mutate((state, now) => {
      const sendId = text(receipt.sendId);
      const record = state.records.get(sendId) || this._archived(sendId);
      if (!record) this._fail('UNKNOWN_DELIVERY_RECEIPT', '未知发送消息回执');
      if (!this._validReceipt(receipt, record)) this._fail('INVALID_DELIVERY_RECEIPT', '送达回执未通过校验');
      if (record.receiptIds.includes(text(receipt.receiptId))) return clone(record);
      if (record.status === STATUS.DELIVERY_CONFIRMED) this._fail('INVALID_DELIVERY_RECEIPT', '已确认消息的回执标识不匹配');
      record.status = STATUS.DELIVERY_CONFIRMED;
      record.reason = 'delivery_receipt_validated';
      record.updatedAt = now;
      record.confirmedAt = Number(receipt.deliveredAt) || now;
      record.receiptIds.push(text(receipt.receiptId));
      this._appendAttemptEvent(record, 'delivery_confirmed', now, record.reason);
      return clone(record);
    });
  }

  recover() {
    return this._mutate((state) => [...state.records.values()].map(clone));
  }

  _due(record, now) {
    return record && !TERMINAL.has(record.status) && record.awaitingUntil > 0 && record.awaitingUntil <= now;
  }

  _startAttempt(record, now, options) {
    if (record.retryAt > now) this._fail('SEND_RETRY_BACKOFF', '发送重试仍在退避期间');
    if (record.attempt >= this.maxAttempts) this._fail('SEND_RETRY_EXHAUSTED', '发送尝试次数已耗尽');
    record.attempt += 1;
    delete record.localOutcome;
    delete record.localReason;
    record.attemptToken = text(options.attemptToken) || crypto.randomBytes(16).toString('hex');
    record.dispatchScope = /^[a-f0-9]{64}$/.test(options.dispatchScope || '') ? options.dispatchScope : '';
    record.dispatchPending = true;
    record.updatedAt = now;
    record.awaitingUntil = now + this.confirmationTimeoutMs;
    record.reason = options.reason === 'local_handoff_pending' ? options.reason : 'dispatch_started';
    record.attempts.push({ attempt: record.attempt, startedAt: now, events: [{ type: 'dispatch_started', at: now, reason: record.reason }] });
  }

  _beginAttempt(sendId, status, options, reason) {
    return this._mutate((state, now) => {
      const record = this._record(state, sendId);
      if (record.dispatchPending || record.attemptToken) this._checkAttempt(record, options);
      if (record.status === STATUS.DELIVERY_CONFIRMED) return clone(record);
      if (status === STATUS.BRIDGE_ACCEPTED && record.status !== STATUS.LOCALLY_PERSISTED && record.status !== STATUS.BRIDGE_ACCEPTED) this._fail('INVALID_SEND_TRANSITION', '桥接接受必须晚于本地持久化');
      if (status === STATUS.SENT_UNCONFIRMED && ![STATUS.BRIDGE_ACCEPTED, STATUS.SENT_UNCONFIRMED].includes(record.status)) this._fail('INVALID_SEND_TRANSITION', '未确认发送必须晚于桥接接受');
      if (record.status !== status) {
        if (status === STATUS.BRIDGE_ACCEPTED && !record.dispatchPending) this._startAttempt(record, now, options);
        record.dispatchPending = false;
        record.status = status;
        record.reason = reason;
        record.updatedAt = now;
        record.awaitingUntil = now + this.confirmationTimeoutMs;
        this._appendAttemptEvent(record, status, now, reason);
      }
      return clone(record);
    });
  }

  _transition(sendId, status, reason) {
    return this._mutate((state, now) => {
      const record = this._record(state, sendId);
      if (record.status !== STATUS.SEND_REQUESTED) return clone(record);
      record.status = status;
      record.reason = reason;
      record.updatedAt = now;
      return clone(record);
    });
  }

  _validReceipt(receipt, record) {
    const explicit = receipt.type === 'delivery_receipt' || receipt.kind === 'delivery_receipt';
    const shape = explicit && text(receipt.receiptId) && text(receipt.source) === 'wechat_bridge'
      && Number(receipt.attempt) === record.attempt && text(receipt.attemptToken) === record.attemptToken
      && Number.isFinite(Number(receipt.deliveredAt)) && Number(receipt.deliveredAt) > 0
      && [STATUS.BRIDGE_ACCEPTED, STATUS.SENT_UNCONFIRMED, STATUS.DELIVERY_CONFIRMED].includes(record.status);
    return shape && this.receiptValidator && this.receiptValidator(receipt, clone(record)) === true;
  }

  _checkAttempt(record, options) {
    if (options && (options.attempt != null || options.attemptToken)) {
      if ((options.attempt != null && Number(options.attempt) !== record.attempt) || text(options.attemptToken) !== record.attemptToken) this._fail('STALE_SEND_ATTEMPT', '发送尝试号或令牌不匹配');
    }
  }

  _appendAttemptEvent(record, type, at, reason) {
    const current = record.attempts[record.attempts.length - 1];
    if (current) current.events.push({ type, at, reason });
  }

  _record(state, sendId) {
    const record = state.records.get(text(sendId)) || this._archived(text(sendId));
    if (!record) this._fail('UNKNOWN_SEND_ID', '未知 sendId');
    return record;
  }

  _fail(code, message) {
    const error = new Error(message);
    error.code = code;
    throw error;
  }

  _archivePath(id) {
    return path.join(this.archiveDir, id.slice(0, 2), id + '.json');
  }

  _archived(id) {
    if (!/^[a-f0-9]{64}$/.test(id)) return null;
    const data = this._read(this._archivePath(id), true);
    if (data === null) return null;
    const records = data.records;
    if (records.length !== 1 || records[0].sendId !== id || !TERMINAL.has(records[0].status)) {
      this._fail('SEND_STATUS_CORRUPT', '归档记录与稳定键不匹配');
    }
    return records[0];
  }

  _archive(record) {
    const target = this._archivePath(record.sendId);
    fs.mkdirSync(path.dirname(target), {recursive: true});
    this._writeJson(target, {version: 1, records: [record]});
  }

  _makeRoom(state, additional) {
    const excess = state.records.size + additional - this.maxRecords;
    if (excess <= 0) return;
    const completed = [...state.records.values()].filter(record => TERMINAL.has(record.status));
    if (additional && completed.length < excess) this._fail('SEND_STATUS_CAPACITY', '在途记录已达到发送状态容量上限');
    // 先提交归档，再缩减活跃文件。中途失败时原活跃记录优先，重试可重复写入同一归档。
    for (const record of completed.slice(0, Math.max(excess, Math.min(64, Math.ceil(this.maxRecords / 10))))) {
      this._archive(record);
      state.records.delete(record.sendId);
    }
  }

  _allRecords(state) {
    const all = new Map(state.records);
    if (!fs.existsSync(this.archiveDir)) return all;
    for (const prefix of fs.readdirSync(this.archiveDir)) {
      if (!/^[a-f0-9]{2}$/.test(prefix)) continue;
      for (const filename of fs.readdirSync(path.join(this.archiveDir, prefix))) {
        if (!/^[a-f0-9]{64}\.json$/.test(filename)) continue;
        const id = filename.slice(0, 64);
        if (id.slice(0, 2) !== prefix) this._fail('SEND_STATUS_CORRUPT', '归档索引无效');
        if (!all.has(id)) all.set(id, this._archived(id));
      }
    }
    return all;
  }

  _mutate(fn) {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const lock = this._acquireLock();
    try {
      const disk = this._read();
      const state = { records: new Map(disk.records.map((record) => [record.sendId, record])) };
      const now = this.now();
      this._makeRoom(state, 0);
      for (const record of state.records.values()) {
        if (this._due(record, now)) {
          record.status = STATUS.SEND_EXPIRED;
          record.reason = 'confirmation_timeout';
          record.expiredAt = now;
          record.updatedAt = now;
          this._appendAttemptEvent(record, 'expired', now, record.reason);
        }
      }
      const result = fn(state, now);
      this._write(state);
      this.records = state.records;
      return result;
    } finally {
      try { fs.unlinkSync(lock); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }

  _refresh() { const data = this._read(); this.records = new Map(data.records.map((record) => [record.sendId, record])); }
  _read(source = this.filePath, optional = false) {
    let raw;
    try { raw = fs.readFileSync(source, 'utf8'); } catch (error) {
      if (error.code === 'ENOENT') return optional ? null : { version: 1, records: [] };
      throw error;
    }
    let data;
    try { data = JSON.parse(raw); } catch { this._fail('SEND_STATUS_CORRUPT', '发送状态持久化文件损坏'); }
    if (!data || data.version !== 1 || !Array.isArray(data.records)) this._fail('SEND_STATUS_SCHEMA', '发送状态持久化文件契约无效');
    const ids = new Set();
    for (const record of data.records) {
      if (!record || !/^[a-f0-9]{64}$/.test(record.sendId) || ids.has(record.sendId) || !Object.values(STATUS).includes(record.status)
          || !Array.isArray(record.attempts) || !Array.isArray(record.receiptIds) || !Number.isInteger(record.attempt)
          || record.attempt < 0 || !text(record.fingerprint) || !record.attempts.every(a => a && Array.isArray(a.events))) {
        this._fail('SEND_STATUS_SCHEMA', '发送状态持久化记录无效');
      }
      ids.add(record.sendId);
      // 旧版本在发送前落盘，但没有单独的领取记录。重启后无法判定副作用是否已发生。
      if (record.version === 1 && record.status === STATUS.LOCALLY_PERSISTED) {
        record.dispatchPending = true;
        record.reason = 'legacy_dispatch_unknown';
        record.awaitingUntil = record.updatedAt + this.confirmationTimeoutMs;
      }
      record.version = 2;
      for (const key of ['accountId', 'sessionId', 'sourceMessageId', 'content', 'mediaType']) delete record[key];
      for (const attempt of record.attempts) delete attempt.token;
      if (record.status === STATUS.BRIDGE_ACCEPTED && !record.awaitingUntil) {
        record.awaitingUntil = record.updatedAt + this.confirmationTimeoutMs;
      }
    }
    return data;
  }

  _write(state) {
    this._writeJson(this.filePath, { version: 1, records: [...state.records.values()] });
  }

  _writeJson(target, data) {
    const temporary = `${target}.${process.pid}.${Date.now()}.${crypto.randomBytes(4).toString('hex')}.tmp`;
    try {
      const handle = fs.openSync(temporary, 'wx', 0o600);
      try {
        fs.writeFileSync(handle, JSON.stringify(data), 'utf8');
        fs.fsyncSync(handle);
      } finally { fs.closeSync(handle); }
      const deadline = Date.now() + this.lockTimeoutMs;
      const pause = new Int32Array(new SharedArrayBuffer(4));
      while (true) {
        try {
          fs.renameSync(temporary, target);
          break;
        } catch (error) {
          if (!pendingDelete(error) || Date.now() >= deadline) throw error;
          Atomics.wait(pause, 0, 0, 8);
        }
      }
    } finally { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); }
  }

  _acquireLock() {
    const started = Date.now();
    const pause = new Int32Array(new SharedArrayBuffer(4));
    while (true) {
      try {
        const handle = fs.openSync(this.lockPath, 'wx', 0o600);
        try { fs.writeFileSync(handle, String(process.pid)); } finally { fs.closeSync(handle); }
        return this.lockPath;
      } catch (error) {
        if (error.code !== 'EEXIST' && !pendingDelete(error)) throw error;
        if (Date.now() - started >= this.lockTimeoutMs) {
          if (pendingDelete(error)) throw error;
          this._fail('SEND_STATUS_LOCK_TIMEOUT', '发送状态写锁获取超时');
        }
        // Windows 删除仍被打开的旧锁时，同路径的独占创建可能暂时返回 EPERM。
        if (error.code === 'EEXIST' && this._reapAbandonedLock(started)) continue;
        Atomics.wait(pause, 0, 0, Math.min(8, this.lockTimeoutMs));
      }
    }
  }

  _reapAbandonedLock(started) {
    const guard = this.lockPath + '.reap';
    let handle;
    try {
      if (started - fs.statSync(this.lockPath).mtimeMs <= this.lockStaleMs) return false;
      // 只允许一个恢复者重新检查并移除死锁。恢复中断时保留保护文件，后续争用以超时结束。
      handle = fs.openSync(guard, 'wx', 0o600);
      if (started - fs.statSync(this.lockPath).mtimeMs <= this.lockStaleMs) return false;
      const pid = Number(fs.readFileSync(this.lockPath, 'utf8'));
      if (Number.isSafeInteger(pid) && pid > 0) {
        try { process.kill(pid, 0); return false; } catch (error) { if (error.code !== 'ESRCH') return false; }
      }
      fs.unlinkSync(this.lockPath);
      return true;
    } catch (error) {
      if (error.code === 'ENOENT') return true;
      if (error.code === 'EEXIST' || pendingDelete(error)) return false;
      throw error;
    } finally {
      if (handle !== undefined) {
        fs.closeSync(handle);
        fs.unlinkSync(guard);
      }
    }
  }
}

module.exports = { SendStatusStore, createSendStatusStore: (options) => new SendStatusStore(options), stableSendId, STATUS };
