'use strict';

const { createHash } = require('node:crypto');
const { MessageAgent } = require('../pipeline/messageAgent');

// 消息由连接器提供。身份、授权和历史只能由验证过连接器的宿主注入。
async function runHarnessTurn(executor, turn, host) {
  const { channel, text, messageId, receivedAt = Date.now() } = turn;
  const { identity, authorize } = host;
  if (!/^[a-z][a-z0-9_-]{0,31}$/.test(channel || '') || typeof text !== 'string'
      || !Number.isFinite(receivedAt) || !['private','group'].includes(identity?.chatType)
      || ![identity?.accountId, identity?.senderId, identity?.chatId].every(id => typeof id === 'string' && id.trim())
      || typeof authorize !== 'function') throw new TypeError('invalid_harness_turn');
  // 旧微信记录使用原始账号作为分区；新渠道使用保留前缀，不会借用微信的技能授权或数据。
  if (channel === 'wechat' && identity.accountId.startsWith('@harness/')) throw new TypeError('invalid_harness_account');
  const accountId = channel === 'wechat' ? identity.accountId
    : '@harness/' + channel + '/' + createHash('sha256').update(identity.accountId).digest('hex');
  const context = Object.freeze({origin:'message',channel,accountId,chatType:identity.chatType,
    chatId:identity.chatId,senderId:identity.senderId,verifiedOwner:identity.verifiedOwner === true});
  const msg = {...turn.message,platform:channel,text,cleanText:text,msgId:messageId,chatId:context.chatId,
    chatType:context.chatType,senderId:context.senderId};
  const allowed = async () => (await authorize(context)) === true;
  const canReply = host.canReply !== false && await allowed();
  if (!canReply && channel !== 'wechat') return {action:'ignore',reason:'agent_permission_denied'};
  const result = await executor.run({...host,msg,context,receivedAt,canReply,authorize:allowed,
    memory:host.memory || (async () => []),onSkillProgress:host.onProgress});
  if (result.action === 'reply' && (!canReply || !await allowed())) {
    return {action:'ignore',reason:'agent_permission_denied'};
  }
  return result;
}

class AgentHarness extends MessageAgent {
  runTurn(turn, host) { return runHarnessTurn(this, turn, host); }
}

module.exports = { AgentHarness, runHarnessTurn };
