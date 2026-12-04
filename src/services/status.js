'use strict';

const { maskKey } = require('../infra/config');
const { LIMITS } = require('../memory/constants');

/** 状态接口用的精简记忆统计 */
function storeSummary(runtime) {
  if (!runtime.store) return null;
  const s = runtime.store.summary();
  return { sessions: s.sessions, messages: s.messages, notes: s.notes, totalMessages: s.totalMessages, totalReplies: s.totalReplies };
}

/**
 * 本轮用量：只回计数、命中率和价格，绝不带 API Key / 提示词 / 消息正文。
 * 字段逐个白名单输出，以后 bot.lastUsage 里多挂了什么也不会顺着接口漏出去。
 */
function usageSnapshot(runtime) {
  const u = runtime && runtime.bot && runtime.bot.lastUsage;
  if (!u) return null;
  const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const cost = u.cost && typeof u.cost === 'object'
    ? {
      cny: u.cost.cny == null ? null : num(u.cost.cny),
      band: u.cost.band === 'peak' || u.cost.band === 'idle' ? u.cost.band : null,
      model: u.cost.model == null ? null : String(u.cost.model),
    }
    : null;
  return {
    promptTokens: num(u.promptTokens),
    cacheHitTokens: num(u.cacheHitTokens),
    cacheMissTokens: num(u.cacheMissTokens),
    completionTokens: num(u.completionTokens),
    hitRate: num(u.hitRate),
    estimatedPromptTokens: num(u.estimatedPromptTokens),
    ratio: num(u.ratio),
    cost,
    at: num(u.at),
  };
}

/**
 * 单轮预算（只给内部 status / 启动器计数；不接 UI、不提供预算接口）。
 * system 只测量，不参与裁剪。
 */
function budgetSnapshot(runtime) {
  const b = runtime && runtime.bot && runtime.bot.lastBudget;
  return {
    systemTokens: b ? b.systemTokens : 0,
    dialogueBudget: b ? b.dialogueBudget : LIMITS.dialogueBudget,
    // 真实输入估算（system + 实际 turns），不再是 system + 预算上限
    estimatedPromptTokens: b ? (b.estimatedPromptTokens || b.estimatedInputTokens || 0) : 0,
    estimatedInputTokens: b ? (b.estimatedPromptTokens || b.estimatedInputTokens || 0) : 0,
    calibratedPromptTokens: b ? (b.calibratedPromptTokens || 0) : 0,
    calibrationScale: b ? (b.calibrationScale || 1) : 1,
    calibrationSamples: b ? (b.calibrationN || 0) : 0,
    hardTotalTokens: b ? b.hardTotalTokens : LIMITS.hardTotalTokens,
    memoryTokens: b ? b.memoryTokens : 0,
    summaryTokens: b ? b.summaryTokens : 0,
    recentTokens: b ? b.recentTokens : 0,
    lastUsage: usageSnapshot(runtime),
  };
}

const FAIL_TEXT = {
  http_401: 'Key 无效或已过期', http_403: 'Key 没有权限', http_402: '账户余额不足', http_404: '模型名或接口地址不对',
  http_429: '被服务商限流', network: '连不上模型服务', timeout: '请求超时', bad_url: '接口地址格式不对',
};
const clock = (ms) => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false });

/**
 * 模型真实状态（诊断页 / 状态页共用的唯一口径）：
 *   unavailable —— 消息 Agent 一定不会用模型回复（演示模式 / 缺 Key / Agent 运行时缺失 / 最近一次调用失败）
 *   callable    —— 最近一次真实调用成功
 *   configured  —— 配置齐全，但本次启动（或改配置后）还没有真实调用过，能不能用尚未验证
 * 「有 Key」不等于「能用」；演示模式一律算不可用，因为消息 Agent 会直接忽略消息。
 */
function modelState(runtime) {
  const llm = runtime.llm || {};
  const out = (state, reason, detail) => ({ state, reason, label: { unavailable: '不可用', callable: '可调用', configured: '已配置' }[state], detail });
  if (!runtime.llm) return out('unavailable', 'model_unavailable', '模型模块未加载，消息 Agent 不会回复。请检查运行时安装。');
  if (llm.needsKey && !llm.apiKey) return out('unavailable', 'no_key', '还没填 Key：消息 Agent 不会回复。去「设置」填 Key。');
  if (typeof llm.isMock === 'boolean' ? llm.isMock : llm.mock) return out('unavailable', 'demo_mode', '演示模式：消息 Agent 不会回复，不会回落固定演示话术。请在「设置」配置真实模型。');
  if (typeof llm.completeWithTools !== 'function') return out('unavailable', 'model_unavailable', '模型模块缺少 Agent 调用入口，消息 Agent 不会回复。请检查运行时版本。');
  const host = runtime.messageAgent && runtime.messageAgent.host;
  const agent = host && typeof host.installed === 'function' ? host.installed() : { available: true };
  if (!agent.available) return out('unavailable', 'agent_runtime_missing', 'Agent 运行时缺失或版本不符（' + agent.errorCode + '），消息 Agent 无法回复。请重新安装。');
  const h = typeof llm.modelHealth === 'function' ? llm.modelHealth() : { okAt: 0, failAt: 0, failCode: '' };
  if (h.failAt && h.failAt >= h.okAt) {
    const why = FAIL_TEXT[h.failCode] || (/^http_5/.test(h.failCode) ? '模型服务端出错' : '调用失败');
    return { ...out('unavailable', 'last_call_failed', `最近一次调用失败（${why}，${h.failCode}，${clock(h.failAt)}）。检查「设置」里的 Key、模型名和地址。`), lastFailAt: h.failAt, failCode: h.failCode };
  }
  if (h.okAt) return { ...out('callable', 'last_call_ok', `当前配置最近一次有效模型响应成功（${clock(h.okAt)}）；不代表 Agent 工具全链或微信送达已验证。`), lastOkAt: h.okAt };
  return out('configured', 'not_verified', runtime.configOnly
    ? '已配置，未验证；配置模式下不调用模型。启动助手后可手动检测基础响应，也可直接尝试业务调用。'
    : '已配置，未验证；可手动检测基础响应，也可直接尝试业务调用。');
}

function statusPayload(runtime) {
  const { config, gateways } = runtime;
  const llm = runtime.llm || {};
  const apiKey = llm.apiKey;
  return {
    ok: true,
    runtimeMode: runtime.configOnly ? 'configuration' : 'assistant',
    name: config.persona.name,
    version: runtime.version,
    node: process.version,
    uptimeSec: Math.round((Date.now() - runtime.startedAt) / 1000),
    mock: llm.isMock,
    modelState: modelState(runtime),
    provider: llm.provider,
    providerLabel: llm.providerLabel,
    needsKey: llm.needsKey,
    model: llm.model,
    baseUrl: typeof llm.diagnosticBaseUrl === 'function' ? llm.diagnosticBaseUrl() : llm.baseUrl,
    keyMasked: maskKey(apiKey),
    hasKey: Boolean(apiKey),
    temperature: llm.temperature,
    memory: storeSummary(runtime),
    budget: budgetSnapshot(runtime),
    group: {
      requireAt: config.group.requireAt,
      freeChat: config.group.freeChat,
      freeChatChance: config.group.freeChatChance,
      cooldownSec: config.group.cooldownSec,
      maxRepliesPerMinute: config.group.maxRepliesPerMinute,
    },
    gateways: [...gateways.values()].map((g) => g.status()),
    webhookPaths: [...gateways.keys()].map((p) => `/webhook/${p}`),
  };
}

/** 最近的发言者：昵称 + 真实 senderId（主人名单照着这个填） */
function recentSenders(store, limit = 8) {
  const seen = new Map();
  if (!store || !store.sessions) return [];
  for (const sess of store.sessions.values()) {
    for (const m of sess.messages || []) {
      if (m.role !== 'user' || !m.uid) continue;
      const uid = String(m.uid);
      const ts = Number(m.ts || 0);
      const cur = seen.get(uid);
      if (cur && cur.ts >= ts) continue;
      seen.set(uid, {
        uid,
        name: String(m.name || ''),
        platform: sess.platform || '',
        chatType: sess.chatType || 'private',
        ts,
      });
    }
  }
  return [...seen.values()].sort((a, b) => b.ts - a.ts).slice(0, limit);
}

/**
 * 最近消息（跨会话，按时间倒序）：给启动器状态页的「最近动态」用。
 * 只读内存里的会话快照，不碰磁盘；正文截断，避免把长消息整段塞给界面。
 */
function recentMessages(store, limit = 10) {
  const out = [];
  if (!store || !store.sessions) return out;
  for (const sess of store.sessions.values()) {
    for (const m of sess.messages || []) {
      const text = String(m.text || '').trim();
      if (!text) continue;
      out.push({
        ts: Number(m.ts || 0),
        who: String(m.name || (m.role === 'assistant' ? '助手' : '对方')),
        text: text.slice(0, 200),
        role: m.role || 'user',
        chatType: sess.chatType || 'private',
        platform: sess.platform || '',
      });
    }
  }
  return out.sort((a, b) => b.ts - a.ts).slice(0, Math.max(1, limit));
}

function replyChannelLabel(config) {
  const g = (config.gateway && config.gateway.wechat) || {};
  if (g.outboundUrl) return `中转网关 ${g.outboundUrl}`;
  return '本地桥接（启动器里点「启动」，桥接起来后回复才发得出去）';
}

module.exports = { storeSummary, statusPayload, modelState, recentSenders, recentMessages, replyChannelLabel, budgetSnapshot, usageSnapshot };
