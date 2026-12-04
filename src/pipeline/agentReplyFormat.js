'use strict';
const { LIMITS } = require('../memory/constants');
const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' });
const countChars = text => Array.from(segmenter.segment(text)).length;
function replyLimits(config, msg) {
  const chat = config.chat || {};
  const cap = msg.discussion ? LIMITS.maxOutputDiscussion : LIMITS.maxOutputNormal;
  const configured = msg.discussion ? chat.discussionMaxChars : msg.chatType === 'group' ? chat.groupMaxChars : chat.privateMaxChars;
  return { maxChars: Math.max(1, Math.floor(Math.min(Number(configured) || cap, cap))), maxBubbles: Math.max(1, Math.min(8, Math.floor(Number(chat.maxBubbles) || 2))) };
}
// 只验证草稿，不替模型删改内容。超过限制由同一 Agent loop 重写。
function validateAgentReply(text, bubbles, limits, { exception, canException = false } = {}) {
  if (typeof text !== 'string' || bubbles !== undefined && (!Array.isArray(bubbles) || bubbles.some(b => typeof b !== 'string' || !b.trim()))) return { accepted: false, reason: 'invalid_draft' };
  const parts = bubbles === undefined ? text.split(/\n+/).map(b => b.trim()).filter(Boolean) : bubbles.map(b => b.trim());
  const finalText = parts.join('\n');
  const actual = { chars: parts.reduce((sum, b) => sum + countChars(b), 0), bubbles: parts.length };
  let reason = finalText.length > 12000 ? 'reply_hard_limit' : !parts.length ? 'empty_reply' : bubbles !== undefined && text.trim() !== finalText ? 'text_bubbles_mismatch' : actual.bubbles > limits.maxBubbles ? 'bubble_count_exceeded' : actual.chars > LIMITS.maxTurnChars ? 'reply_hard_limit' : null;
  let approvedException;
  if (!reason && actual.chars > limits.maxChars) {
    const concrete = value => typeof value === 'string' && value.trim().length >= 8 && value.length <= 240 && !/^(?:因为|由于)?(?:内容|信息|问题|情况|事情|表达)?(?:比较|非常|太|很|较)?(?:复杂|多|重要|无法压缩|不能压缩)[。！!\s]*$/.test(value.trim());
    if (!canException || !exception) reason = 'total_chars_exceeded';
    else if (!['reason','necessaryInformation','compressionLoss'].every(key => concrete(exception[key]))) reason = 'length_exception_not_specific';
    else approvedException = {reason:exception.reason.trim(),necessaryInformation:exception.necessaryInformation.trim(),compressionLoss:exception.compressionLoss.trim(),targetChars:limits.maxChars,actualChars:actual.chars};
  }
  return reason ? { accepted: false, status: 'needs_revision', reason, limits, actual, instruction: '请在同一轮内按原事实压缩重写，保留关键数字及不确定性，不要机械截断。气泡数是硬限制；字数是应认真遵守的目标。经过一次压缩仍确实无法完整表达时，可提交lengthException，具体说明原因、必须保留的信息和再压缩会丢失什么。普通内容不要申请例外，正文不得超过1800字。重新调用submit_response。' } : { accepted: true, text: finalText, bubbles: parts, ...(approvedException?{lengthException:approvedException}:{}) };
}
module.exports = { replyLimits, validateAgentReply, countChars };
