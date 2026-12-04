'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {chatHash} = require('../memory/hash');
const {wechatSessionKey} = require('../core/sessionKey');
const {TRACE_KEEP_MS} = require('../agentRuntime/runTrace');
const {isSkillStatus} = require('./skillTasks');

const day = new Intl.DateTimeFormat('sv-SE', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const digest = text => crypto.createHash('sha256').update(text).digest('hex').slice(0,16);

function readMatchingTrace(folder, filename, source, reply) {
  const file = path.join(folder, filename);
  const fd = fs.openSync(file,'r');
  try {
    // 每次只读其他运行的首帧，匹配原消息才读取该次工具链。
    const head = Buffer.alloc(8192);
    const bytes = fs.readSync(fd,head,0,head.length,0);
    const end = head.subarray(0,bytes).indexOf(10);
    if (end < 0) return null;
    const start = JSON.parse(head.toString('utf8',0,end));
    const meta = start.metadata;
    if (start.source !== 'wechat' || start.type !== 'run_start' || start.runId+'.jsonl' !== filename ||
        meta?.restricted || meta?.chatType !== 'private' || meta.sourceMessageId !== source) return null;
    const events = fs.readFileSync(fd,'utf8').trim().split('\n').map(JSON.parse);
    const finish = events.at(-1);
    if (!events.every(e => e.runId === start.runId && e.source === 'wechat') ||
        finish.type !== 'task_end' || finish.status !== 'reply' || finish.reason !== 'agent_reply' ||
        finish.historyRef?.messageId !== reply.id || finish.historyRef.chatHash !== chatHash(reply.chatId)) return null;
    const sameText = typeof finish.text === 'string' ? finish.text === reply.text :
      finish.text?.chars === reply.text.length && finish.text.hash === digest(reply.text);
    if (!sameText) return null;
    const calls = new Map();
    const skillIds = new Set();
    for (const e of events.filter(e => e.name === 'call_skill')) {
      if (e.type === 'tool_start') calls.set(e.callId,e.arguments?.skillId);
      if (e.type === 'tool_result' && e.status === 'success') {
        const skillId = calls.get(e.callId);
        if (!skillId) return null;
        skillIds.add(skillId);
      }
    }
    return skillIds.size ? {runId:start.runId,skillIds:[...skillIds]} : null;
  } finally { fs.closeSync(fd); }
}

function findLegacySkillTask({context,history=[],dataDir,receivedAt}={}) {
  if (!context || context.chatType !== 'private' || !context.senderId || !dataDir || !Number.isFinite(receivedAt)) return null;
  const key = wechatSessionKey(context);
  if (!key) return null;
  const rows = history.filter(m => !m.historical && m.chatId === key && m.accountId === context.accountId &&
    Number.isFinite(m.ts) && m.ts > receivedAt-TRACE_KEEP_MS && m.ts <= receivedAt &&
    (m.role === 'user' ? m.uid === context.senderId : m.role === 'assistant' && m.replyToUserId === context.senderId));
  // 跳过旧版把“查到了吗”当新任务而写下的回复。遇到更新的实质请求就停，避免串到更早的报告。
  const i = rows.findLastIndex(m => m.role === 'user' && !isSkillStatus(m.text));
  if (i < 0) return null;
  const user = rows[i], reply = rows[i+1];
  if (!user.msgId || !user.text || user.error || !reply?.id || reply.error || reply.role !== 'assistant' ||
      !reply.agentSkillReply || reply.agentNeedsInput || !reply.text || reply.ts < user.ts) return null;
  const source = 'id#'+digest(String(user.msgId));
  const root = path.join(dataDir,'agent-traces');
  try {
    if (!fs.lstatSync(root).isDirectory()) return null;
    for (const date of new Set([day.format(user.ts), day.format(reply.ts)])) {
      const folder = path.join(root,date);
      if (!fs.existsSync(folder) || !fs.lstatSync(folder).isDirectory()) continue;
      for (const entry of fs.readdirSync(folder,{withFileTypes:true})) {
        if (!entry.isFile() || !/^[a-f\d-]{36}\.jsonl$/i.test(entry.name)) continue;
        let match;
        try { match = readMatchingTrace(folder,entry.name,source,reply); } catch { continue; }
        if (match) return {...match,taskId:match.runId,chatType:'private',accountId:context.accountId,
          chatId:context.chatId,senderId:context.senderId,question:user.text,receivedAt:user.ts,
          updatedAt:reply.ts,status:'generated',report:reply.text};
      }
    }
  } catch { /* 旧日志已轮转或不可读时保持未知。 */ }
  return null;
}

module.exports = {findLegacySkillTask};
