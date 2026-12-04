'use strict';

const { sendDenial } = require('../core/wechatSendPolicy');
const crypto = require('node:crypto');

/**
 * 通用 HTTP 网关适配器：把微信中转服务发来的 JSON 变成统一消息，
 * 再把鲸鲸的回复 POST 回中转服务。
 *
 * 收消息：POST /webhook/{platform}  （协议见 docs/GATEWAY.md）
 * 发消息：POST {gateway.outboundUrl}  JSON:
 *   { platform, chat_id, chat_type, text, bubbles, reply_to, bot }
 */
const http = require('node:http');
const https = require('node:https');
const { URL } = require('node:url');

// 只保留微信：抖音桥接早已不适配，代码删掉后不再留一个永远连不上的平台名。
const PLATFORMS = ['wechat'];

function firstDefined(obj, keys) {
  for (const k of keys) {
    const v = obj?.[k];
    if (v !== undefined && v !== null && v !== '') return v;
  }
  return undefined;
}

function toBool(v) {
  return v === true || v === 1 || v === '1' || v === 'true' || v === 'yes';
}

// 媒体事实是有界元数据，不允许桥接载荷把文件路径或异常堆栈带入上下文。
function normalizeMedia(media) {
  if (!media || typeof media !== 'object' || Array.isArray(media)) return undefined;
  if (!['image','voice','emoji','video','file','location','contact','miniapp','attachment','channel_video','link'].includes(media.type)
    || !['recognized','unavailable','unsupported'].includes(media.status)) return undefined;
  return {type:media.type,status:media.status,...(media.errorCode==='media_unavailable'?{errorCode:'media_unavailable'}:{})};
}

/** 从网关发来的任意 JSON 里提取统一消息 */
function normalizeInbound(payload, platform) {
  const root = payload && typeof payload === 'object' ? payload : {};
  const body = root.data && typeof root.data === 'object' && !Array.isArray(root.data) ? { ...root, ...root.data } : root;
  const rawChatId = firstDefined(body, ['chat_id', 'chatId', 'room_id', 'roomId', 'conversation_id', 'group_id', 'from_chat_id', 'session_id']);
  const explicitType = String(firstDefined(body, ['chat_type', 'chatType', 'type']) || '').toLowerCase();
  const hasRoom = Boolean(firstDefined(body, ['room_id', 'roomId', 'group_id', 'groupName', 'group_name']));
  const isGroup = explicitType === 'group' || explicitType === '群' || toBool(firstDefined(body, ['is_group', 'isGroup', 'from_group'])) || hasRoom;
  const text =
    firstDefined(body, ['text', 'content', 'message', 'msg', 'body', 'payload', 'text_content']) ?? '';
  const atMe = toBool(firstDefined(body, ['at_me', 'atMe', 'is_at', 'isAt', 'at', 'mentioned', 'addressed']));
  const replyToBot = toBool(firstDefined(body, ['reply_to_bot', 'replyToBot', 'quote_from_bot', 'is_reply_to_bot']));
  const replyToName = firstDefined(body, ['reply_to_name', 'replyToName', 'quote_sender_name', 'quoted_sender_name']);
  const replyToUserId = firstDefined(body, ['reply_to_user_id', 'replyToUserId', 'quote_sender_id', 'quoted_sender_id']);
  const mentions = firstDefined(body, ['mentioned_names', 'mentionedNames', 'mention_names', 'mentions']);
  const noReply = toBool(firstDefined(body, ['no_reply', 'noReply']));

  return {
    platform,
    chatId: String(rawChatId ?? firstDefined(body, ['sender_id', 'user_id', 'from', 'sender']) ?? 'unknown'),
    chatType: isGroup ? 'group' : 'private',
    senderId: String(firstDefined(body, ['sender_id', 'user_id', 'userId', 'sender', 'from', 'wxid', 'author_id']) ?? 'unknown'),
    senderName: String(firstDefined(body, ['nickname', 'sender_name', 'senderName', 'user_name', 'userName', 'name', 'display_name', 'from_name']) ?? '群友'),
    text: typeof text === 'string' ? text : JSON.stringify(text),
    atMe,
    mentionMetadata: ['valid', 'invalid'].includes(body.mention_metadata) ? body.mention_metadata : 'absent',
    replyToBot,
    replyToName: String(replyToName || ''),
    replyToUserId: String(replyToUserId || ''),
    mentionedNames: Array.isArray(mentions) ? mentions : [],
    msgId: String(firstDefined(body, ['msg_id', 'msgId', 'message_id', 'messageId', 'id']) ?? ''),
    sourceIds: (Array.isArray(body.source_ids) ? body.source_ids : Array.isArray(body.sourceIds) ? body.sourceIds : []).filter(x=>typeof x==='string' && x.length<=512).slice(0,200),
    media: normalizeMedia(body.media),
    chatTitle: String(firstDefined(body, ['chat_title', 'chatTitle', 'room_name', 'roomName', 'group_name', 'groupName', 'title']) ?? ''),
    noReply,
  };
}

function postJson(urlString, payload, headers = {}, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let url;
    try {
      url = new URL(urlString);
    } catch {
      return reject(new Error('outboundUrl 不是合法地址：' + urlString));
    }
    const mod = url.protocol === 'http:' ? http : https;
    const body = JSON.stringify(payload);
    const req = mod.request(
      {
        hostname: url.hostname,
        port: url.port || (url.protocol === 'http:' ? 80 : 443),
        path: url.pathname + url.search,
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(body),
          ...headers,
        },
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('aborted', () => reject(new Error('outbound_response_aborted')));
        res.on('error', reject);
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let refused = false;
          try { refused = JSON.parse(text)?.ok === false; } catch { /* Relay may acknowledge with an empty or plain text body. */ }
          resolve({ ok: !refused && res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body: text.slice(0, 500) });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('发送超时')));
    req.on('error', reject);
    req.end(body);
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Gateway {
  constructor({ platform, options = {}, bot, logger, receiveQueue = null, sendStatus = null }) {
    this.platform = platform;
    this.options = {
      enabled: true,
      inboundToken: '',
      outboundUrl: '',
      outboundHeaders: {},
      sendBubbles: false,
      ...options,
    };
    this.bot = bot;
    this.logger = logger;
    this.receiveQueue = receiveQueue;
    this.queueLanes = new Map();
    this.sendStatus = sendStatus;
    if(platform==='wechat' && bot?.messageAgent && sendStatus) {
      bot.messageAgent.deliveryForRun=(id,scope)=>sendStatus.forAgentRun?.(id,scope);
    }
    this.stats = { received: 0, replied: 0, sent: 0, failed: 0, lastMessageAt: 0, lastError: '' };
    // 本地桥接的存活信息：桥接每 20 秒来一次心跳，状态接口据此报告「桥接在线 / 离线」
    this.bridge = {
      lastSeen: 0, uia: null, rest: false, listener: null, ffmpeg: null,
      // 多账号：桥接当前用的是哪个号、窗口认没认出来
      account: '', accountNick: '', accountOk: null, accountWhy: '', accountGuard: true,
      // 微信主窗现场（可见 / 最小化 / 托盘 / 句柄失效）：诊断包和自检都要它
      window: '',
    };
  }

  /** 桥接心跳：带 UIA / ffmpeg 状态，方便在状态接口里一眼看出「能不能发出去」 */
  heartbeat(info = {}) {
    const now = Date.now();
    this.bridge = {
      lastSeen: now,
      uia: typeof info.uia === 'boolean' ? info.uia : (info.uia === null ? null : this.bridge.uia),
      rest: typeof info.rest === 'boolean' ? info.rest : Boolean(this.bridge.rest),
      listener: typeof info.listener === 'boolean' ? info.listener : this.bridge.listener,
      ffmpeg: typeof info.ffmpeg === 'boolean' ? info.ffmpeg : this.bridge.ffmpeg,
      account: String(info.account || this.bridge.account || ''),
      accountNick: String(info.account_nick || this.bridge.accountNick || ''),
      accountOk: typeof info.account_ok === 'boolean' ? info.account_ok : this.bridge.accountOk,
      accountWhy: String(info.account_why || this.bridge.accountWhy || ''),
      accountGuard: typeof info.account_guard === 'boolean' ? info.account_guard : this.bridge.accountGuard,
      window: String(info.window || this.bridge.window || ''),
    };
    return { ok: true, online: true, serverTime: now };
  }

  /**
   * 桥接当前的可用状态：在线 / UIA 能不能用 / ffmpeg 找没找到。
   * 复用心跳里已有的字段，不另存一份，免得界面显示和提示词里的说法对不上。
   * 20 秒一次心跳，45 秒没动静就算掉线（和 status() 同一口径）。
   */
  bridgeStatus() {
    const ageSec = this.bridge.lastSeen ? Math.round((Date.now() - this.bridge.lastSeen) / 1000) : null;
    const online = ageSec !== null && ageSec <= 45;
    return {
      online,
      // Authenticated bridge heartbeat owns account identity; inbound message fields never override it.
      account: online && this.bridge.accountOk === true ? this.bridge.account : '',
      accountOk: online ? this.bridge.accountOk : null,
      uia: online ? this.bridge.uia : null,
      ffmpeg: online ? this.bridge.ffmpeg : null,
    };
  }

  verifyToken(req, body) {
    const expected = String(this.options.inboundToken || '');
    if (!expected.trim()) return false; // 空凭据不能变成免鉴权入口。
    if (/^change-me-wechat$/.test(expected)) {
      const ip = String(req.socket && req.socket.remoteAddress || '');
      if (!['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip)) return false;
    }
    const header = req.headers['x-bot-token'] || req.headers['x-bot-signature'];
    const query = req.url && req.url.includes('token=')
      ? new URL(req.url, 'http://localhost').searchParams.get('token')
      : null;
    const fromBody = body && (body.token || body.verify_token || body.signature);
    return [header, query, fromBody].some((v) => String(v || '') === expected);
  }

  handleDeliveryReceipt(receipt) {
    const pending = this.sendStatus.get(receipt?.sendId);
    if (pending && pending.dispatchScope !== this.dispatchScope()) {
      throw Object.assign(new Error('回执来自已切换的发送配置'), { code: 'STALE_SEND_SCOPE' });
    }
    const record = this.sendStatus.confirmDelivery(receipt);
    return { ok: true, sendId: record.sendId, sendStatus: record.status };
  }

  dispatchScope() {
    const headers = Object.entries(this.options.outboundHeaders || {}).sort(([a], [b]) => a.localeCompare(b));
    return crypto.createHash('sha256').update(JSON.stringify([
      this.platform, this.bridgeStatus().account, this.options.outboundUrl, headers, this.options.inboundToken,
    ])).digest('hex');
  }

  async handleInbound(payload, { local = false, signal, onProgress } = {}) {
    if (!this.receiveQueue) return this._handleInbound(payload, { local, signal });
    if (local) this.bridge.lastSeen = Date.now();
    const msg = normalizeInbound(payload, this.platform);
    const accountId = String((local ? this.bridgeStatus().account : payload?.account_id || payload?.accountId) || this.platform);
    const localId = msg.msgId || String(payload?.event_id || payload?.eventId || '') ||
      crypto.createHash('sha256').update(JSON.stringify({ platform: this.platform, chatId: msg.chatId, senderId: msg.senderId, text: msg.text, media: msg.media })).digest('hex');
    const route = this.queueRoute(local);
    const statusOnly=Boolean(local && this.platform==='wechat' && this.bot?.messageAgent &&
      msg.chatType==='private' && require('../core/skillStatus').isSkillStatus(msg.text));
    const queued = this.receiveQueue.enqueue({
      accountId, sessionId: msg.chatId, shard: String(payload?.shard || payload?.partition || ''), route,
      localId, sourceIds: msg.sourceIds, payload: msg, statusOnly,
    });
    if (!queued.accepted) return { ok: false, queueStatus: queued.record.status, errorCode: 'RECEIVE_QUEUE_CAPACITY' };
    const lane = JSON.stringify([accountId, msg.chatId, route, Boolean(queued.record.statusOnly)]);
    const previous = this.queueLanes.get(lane);
    const run = (previous || Promise.resolve()).catch(() => {}).then(() => this._drainThrough(queued, local, signal, onProgress));
    this.queueLanes.set(lane, run);
    try { return await run; }
    finally { if (this.queueLanes.get(lane) === run) this.queueLanes.delete(lane); }
  }

  queueRoute(local) {
    return JSON.stringify([this.platform, local ? 'local' : 'relay', this.dispatchScope()]);
  }

  async _drainThrough(queued, local, signal, onProgress) {
    const target = queued.record;
    const queue = this.receiveQueue;
    const workerId = crypto.randomUUID();
    while (!signal?.aborted && target.route === this.queueRoute(local)) {
      const saved = queue.takeResponse(target.id);
      if (saved) return { ...saved, queueStatus: 'completed', queueRecordId: target.id };
      const current = queue.get(target.id);
      if (!['pending', 'processing', 'retry'].includes(current.status)) break;
      const claimed = queue.claimOne({ workerId, through: target });
      if (!claimed) {
        // Another process or a different conversation may hold the available leases.
        if (!queue.list({ status: 'processing' }).length) break;
        await sleep(Math.min(100, Math.max(10, Math.floor(queue.leaseMs / 3))));
        continue;
      }
      const own = claimed.id === target.id;
      const controller = new AbortController();
      const abort = () => controller.abort();
      if (own) signal?.addEventListener('abort', abort, { once: true });
      const renew = setInterval(() => {
        try { queue.renew(claimed.id, { workerId }); } catch { abort(); }
      }, Math.max(1, Math.floor(queue.leaseMs / 3)));
      renew.unref();
      try {
        const metadata = { account_id: claimed.accountId, shard: claimed.shard, event_id: claimed.localId };
        const result = await this._handleInbound(metadata, {
          local, signal: controller.signal, normalized: claimed.payload,
          onProgress: own && onProgress && (frame => {
            if (signal?.aborted || claimed.route !== this.queueRoute(local) || !queue.claimSkillProgress(claimed.id,{workerId})) return false;
            return onProgress(frame);
          }),
          beforeDispatch: () => {
            if (claimed.route !== this.queueRoute(local)) throw Object.assign(new Error('发送配置已切换'), { code: 'QUEUE_ROUTE_CHANGED' });
            queue.renew(claimed.id, { workerId });
          },
        });
        if (controller.signal.aborted || result?.reason === 'cancelled') {
          const state = queue.retry(claimed.id, { workerId, reason: 'cancelled_before_processing_complete' });
          if (own) return { ...result, queueStatus: state.status, queueRecordId: claimed.id };
          break;
        }
        if (!own && result.action === 'reply' && (local || result.outbound?.dryRun)) {
          queue.saveResponse(claimed.id, result, { workerId });
        } else {
          queue.ack(claimed.id, { workerId, reason: 'processed' });
        }
        if (own) return { ...result, queueStatus: 'completed', queueRecordId: target.id };
      } catch (error) {
        try { queue.retry(claimed.id, { workerId, reason: error.code || 'processing_failed' }); }
        catch (leaseError) { if (!controller.signal.aborted) throw leaseError; }
        if (own) throw error;
        if (controller.signal.aborted) break;
      } finally {
        clearInterval(renew);
        signal?.removeEventListener('abort', abort);
      }
    }
    const status = queue.get(target.id).status;
    return { ok: true, ...(signal?.aborted ? { action: 'ignore', reason: 'cancelled' } : {}),
      queueStatus: status, duplicate: queued.duplicate, queueRecordId: target.id };
  }

  async _handleInbound(payload, { local = false, signal, normalized, beforeDispatch, onProgress } = {}) {
    if (signal?.aborted) return { ok: true, action: 'ignore', reason: 'cancelled' };
    const msg = normalized || normalizeInbound(payload, this.platform);
    if (local) {
      // 桥接来取消息也算一次心跳（它一定是活着的）
      this.bridge.lastSeen = Date.now();
    }
    // 桥接状态跟着这一条消息走：管线的提示词尾部据此说「现在能不能发出去」，
    // 不用模型自己猜，也不会把「桥接离线」当成「消息已发出」。
    msg.bridgeStatus = this.bridgeStatus();
    this.stats.received += 1;
    this.stats.lastMessageAt = Date.now();
    if (msg.noReply) return { ok: true, skipped: 'no_reply_flag' };
    this.logger &&
      this.logger.info(
        `[${this.platform}] 收到 ${msg.chatType === 'group' ? '群' : '私聊'}消息 ${msg.senderName}（${String(msg.text).length} 字）`
      );
    const localWechat = local && this.platform === 'wechat';
    let active = true;
    const onSkillProgress = localWechat && !this.options.outboundUrl && onProgress ? ({ text, runId, signal: taskSignal }) => {
      const bridge = this.bridgeStatus();
      if (!active || signal?.aborted || taskSignal?.aborted || !bridge.accountOk || !bridge.account ||
          bridge.account !== msg.bridgeStatus.account || !this.options.enabled) return false;
      const target = { id: msg.chatId, names: [msg.chatTitle], isGroup: msg.chatType === 'group', platform: this.platform };
      if (sendDenial(this.bot.config, target)) return false;
      return onProgress({ type: 'skill_progress', accountId: bridge.account, chatId: msg.chatId, messageId: msg.msgId, text, runId });
    } : undefined;
    let result;
    try { result = await this.bot.handle(msg, { localWechat, signal, onSkillProgress }); }
    finally { active = false; }
    if (signal?.aborted) return { ok: true, action: 'ignore', reason: 'cancelled' };
    if (result.action !== 'reply' || !result.reply) {
      return { ok: true, action: 'ignore', reason: result.reason || 'ignored' };
    }
    const reason = sendDenial(this.bot.config, { id: msg.chatId, names: [msg.chatTitle], isGroup: msg.chatType === 'group', platform: this.platform });
    if (reason) return { ok: true, action: 'ignore', reason };
    beforeDispatch?.();
    const stickerOnly = localWechat && result.reason === 'sticker_request' && Boolean(result.sticker);
    const bubbles = result.bubbles || [result.reply];
    let binding = null;
    let record = null;
    if (this.sendStatus) {
      if (msg.bridgeStatus.account !== this.bridgeStatus().account) {
        return { ok: true, action: 'ignore', reason: 'bridge_account_changed' };
      }
      const sourceMessageId = msg.msgId || payload?.event_id || payload?.eventId ||
        crypto.createHash('sha256').update(JSON.stringify([msg.senderId, msg.sourceIds, msg.text, msg.media])).digest('hex');
      record = this.sendStatus.request({
        accountId: (local ? msg.bridgeStatus.account : (payload?.account_id || payload?.accountId)) || this.platform,
        sessionId: msg.chatId,
        agentRunId: localWechat && !this.options.outboundUrl ? result.agentRunId : undefined,
        sourceMessageId,
        requestKey: String(payload?.shard || payload?.partition || ''),
        content: result.reply,
      });
      if (record.status === 'send_requested') this.sendStatus.markLocallyPersisted(record.sendId);
      const localHandoff = stickerOnly || (local && !this.options.outboundUrl);
      const claim = this.sendStatus.claimDispatch(record.sendId, {
        dispatchScope: this.dispatchScope(),
        reason: localHandoff ? 'local_handoff_pending' : 'dispatch_started',
      });
      record = claim.record;
      if (!claim.claimed) {
        return { ok: true, action: 'ignore', duplicate: true, sendId: record.sendId, sendStatus: record.status };
      }
      binding = { attempt: record.attempt, attemptToken: record.attemptToken };
    }

    const out = stickerOnly ? { ok: true, local: true, dryRun: true } : await this.send({
      chatId: msg.chatId, chatType: msg.chatType, text: result.reply, bubbles,
      replyTo: msg.msgId, senderName: msg.senderName, local,
      dispatch: record ? { sendId: record.sendId, ...binding } : null,
    });
    const stranded = out.dryRun && !out.local;
    let sendStatus = stranded ? 'blocked' : out.ok ? 'sent_unconfirmed' : 'send_failed';
    if (this.sendStatus) {
      if (stranded || (!out.ok && !out.unknown)) {
        record = this.sendStatus.fail(record.sendId, stranded ? 'bridge_not_selected' : 'outbound_failed', binding);
      } else if (out.unknown) {
        record = this.sendStatus.markDispatchUnknown(record.sendId, out.reason, binding);
      } else if (!out.dryRun) {
        this.sendStatus.markBridgeAccepted(record.sendId, binding);
        record = this.sendStatus.markSentUnconfirmed(record.sendId, binding);
      }
      sendStatus = stranded ? 'blocked' : record.status;
    }
    if (stickerOnly) {
      return { ok: true, action: 'reply', reply: result.reply, stickerOnly: true, sticker: result.sticker,
        ...(record ? { sendId: record.sendId } : {}), sendStatus };
    }
    if (local && !out.dryRun) {
      return { ok: out.ok, action: 'ignore', reason: 'outbound_owns_dispatch',
        ...(record ? { sendId: record.sendId } : {}), sendStatus, outbound: out };
    }
    // 文字回执：发成功的她自己能从聊天记录里看见，不用记账；
    // 只有「根本没到微信」和「发失败」记下来，否则下一轮她会以为消息已经发出去了。
    try {
      const store = this.bot && this.bot.store;
      const failed = out && out.ok === false;
      const stranded = out && out.dryRun && !out.local;
      if (store && (failed || stranded)) {
        const key = result.key || (typeof this.bot.sessionKey === 'function' ? this.bot.sessionKey(msg) : '');
        store.appendEvent(key, {
          type: 'send',
          detail: `${(result.bubbles || [result.reply]).length} 条`,
          status: sendStatus,
        });
      }
    } catch { /* 记账失败不影响发送 */ }
    // 表情包（实验性）：总闸关着返回 null，桥接就看不到这个字段
    let sticker = null;
    try {
      if (localWechat && result.reason !== 'sticker_request' && result.reason !== 'command'
          && typeof this.bot.stickerFor === 'function') {
        sticker = this.bot.stickerFor({
          msg,
          stickerCategory: result.stickerCategory,
          stickerDemand: Boolean(result.stickerDemand),
          error: Boolean(result.error),
        }, result.reply);
      }
    } catch (err) {
      this.logger && this.logger.warn && this.logger.warn('挑表情包失败：' + (err && err.message ? err.message : err));
    }
    return {
      ok: true,
      action: 'reply',
      reply: result.reply,
      bubbles: result.bubbles || [result.reply],
      ...(sticker ? { sticker } : {}),
      ...(localWechat && result.skillFormatted === true ? { skillFormatted: true } : {}),
      ...(localWechat && result.separateText ? { separateText: true } : {}),
      // 群里要真的 @ 某人时，桥接据此调 at_member
      mention: result.mention || '',
      ...(result.commandType ? { commandType: result.commandType } : {}),
      // 演示模式（没配 Key，说的是内置台词）：桥接据此在日志里提醒一次，
      // 不然用户会以为「没填 Key 居然也能真聊」。
      mock: Boolean(this.bot && this.bot.llm && this.bot.llm.isMock),
      ...(record?.agentRunId && localWechat && out.local ? {localReceipt: {
        agentRunId: record.agentRunId, sendId: record.sendId, accountId: msg.bridgeStatus.account,
        chatId: msg.chatId, ...binding
      }} : {}),
      sendStatus,
      ...(record ? { sendId: record.sendId } : {}),
      outbound: out,
    };
  }

  async send({ chatId, chatType, text, bubbles = [text], replyTo = '', senderName = '', local = false, dispatch = null }) {
    const payload = {
      platform: this.platform,
      chat_id: chatId,
      chat_type: chatType,
      text,
      bubbles,
      reply_to: replyTo,
      reply_to_name: senderName,
      bot: '鲸鲸',
      ts: Date.now(),
      ...(dispatch ? { dispatch } : {}),
    };
    const lines = this.options.sendBubbles && Array.isArray(bubbles) && bubbles.length > 1 ? bubbles : [text];
    if (!this.options.outboundUrl) {
      // 本地桥接（examples/wechatauto_bridge.py）模式下，回复是通过这个 HTTP 响应交还给桥接、
      // 由桥接用 UIA 发出去的 —— 没配 outboundUrl 属于正常。以前这里一律打 WARN「只打印在控制台」，
      // 害得用户以为没发出去（实际发了，或者根本没开桥接）。
      if (local) {
        this.logger && this.logger.info(`[${this.platform}] 回复已交给本地桥接发送（${bubbles.length} 条）`);
      } else {
        this.logger &&
          this.logger.warn(
            `[${this.platform}] 这条回复不会到微信：既没有 gateway.outboundUrl，也不是本地桥接请求。` +
            `本地用法请在启动器里点「启动」拉起桥接；自建中转才需要 outboundUrl。长度：${String(text).length} 字`
          );
      }
      return { ok: true, dryRun: true, local };
    }
    const results = [];
    for (let i = 0; i < lines.length; i++) {
      const linePayload = lines.length === 1 ? payload : { ...payload, text: lines[i], bubbles: [lines[i]] };
      if (dispatch) linePayload.part = { index: i, count: lines.length };
      let response;
      try {
        response = await postJson(this.options.outboundUrl, linePayload, this.options.outboundHeaders || {});
      } catch {
        response = { ok: false, status: 0 };
      }
      results.push({ ok: response.ok, status: response.status });
      if (!response.ok) {
        // Resending an interrupted POST can repeat an already executed side effect.
        const unknown = i > 0 || !response.status || response.status >= 500 || response.status === 408;
        const reason = i > 0 ? 'outbound_partial' : unknown ? 'outbound_unknown' : 'outbound_failed';
        this.stats.failed += 1;
        this.stats.lastError = reason;
        this.logger?.error?.(`[${this.platform}] ${reason} (HTTP ${response.status})`);
        return { ok: false, unknown, reason, results };
      }
      this.stats.sent += 1;
      this.stats.lastError = '';
      if (i < lines.length - 1) await sleep(400);
    }
    return { ok: true, results };
  }

  status() {
    const ageSec = this.bridge.lastSeen ? Math.round((Date.now() - this.bridge.lastSeen) / 1000) : null;
    // 20 秒一次心跳，45 秒没动静就算掉线（给一点网络抖动余量）
    const online = ageSec !== null && ageSec <= 45;
    return {
      platform: this.platform,
      enabled: Boolean(this.options.enabled),
      outboundConfigured: Boolean(this.options.outboundUrl),
      inboundPath: `/webhook/${this.platform}`,
      // 启动器据此显示「桥接在线 · UIA 正常 / 桥接离线」，以及「当前用的是哪个号」
      bridge: {
        online,
        lastSeenSec: ageSec,
        uia: online ? this.bridge.uia : null,
        rest: online ? Boolean(this.bridge.rest) : false,
        listener: online ? this.bridge.listener : null,
        ffmpeg: online ? this.bridge.ffmpeg : null,
        account: this.bridge.account,
        accountNick: this.bridge.accountNick,
        accountOk: this.bridge.accountOk,
        accountWhy: this.bridge.accountWhy,
        accountGuard: this.bridge.accountGuard,
        window: online ? this.bridge.window : '',
      },
      ...this.stats,
    };
  }
}

function createGateways({ config, bot, logger, receiveQueue = null, sendStatus = null }) {
  const gateways = new Map();
  for (const platform of PLATFORMS) {
    const options = config.gateway?.[platform];
    if (!options) continue;
    const gateway = new Gateway({ platform, options, bot, logger, receiveQueue, sendStatus });
    gateways.set(platform, gateway);
  }
  return gateways;
}

module.exports = { Gateway, createGateways, normalizeInbound, postJson, PLATFORMS };
