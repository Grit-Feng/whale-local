'use strict';
const fs = require('node:fs');
const path = require('node:path');
const INTRO_REQUEST = /(?:^|[，,。！!\n])\s*(?:(?:请|麻烦|劳驾)(?:你)?\s*)?(?:你\s*)?(?:给我|帮我)?\s*(?:用语音|语音)\s*(?:(?:做|来)(?:个|一个|一段)?\s*)?(?:自我介绍|介绍)(?!功能|方式|方法|是什么|是什么意思)/u;
function requested(text) {
  const value = String(text || '');
  return Array.from(value).length <= 500 && !/不要|别(?:再)?|不想|不用|不能|怎么|如何|他说|她说|有人说|对方说|别人说|你(?:之前|刚才|刚刚)说|你说过|关闭|取消|["'“”‘’]/u.test(value)
    && (/(?:发|来|说|讲|回复)(?:给我|个|一条|一句|句|段|一段|条|一下|点|一段话|个回复|次|一)?\s*语音|用语音(?:回|说|讲)|语音(?:回我|回复|说一句)/u.test(value) || INTRO_REQUEST.test(value));
}
function enabled(config, isGroup) {
  try {
    const value = JSON.parse(fs.readFileSync(path.join(config.paths.dataDir, 'voice-send.json'), 'utf8').replace(/^\uFEFF/, ''));
    const scope = value[isGroup ? 'Groups' : 'Private'];
    return value.Enabled === true && (scope === undefined || scope === true);
  } catch { return false; }
}
/** Generation-time capability is not a transport receipt. Probability stays in the sender. */
function capabilityPrompt(config, msg = {}) {
  if (msg.platform !== 'wechat' || !enabled(config, msg.chatType === 'group')) return '';
  const lines = [
    '【当前微信语音能力】此会话已启用语音发送：本产品的发送层可以将回复正文合成为语音，并通过微信语音通道发送。',
    '你负责生成要表达的内容；不要因为模型本身只输出文字，就说本产品不能发语音、没有语音功能或只能发文字。普通回复也可能按发送策略转成语音，不必额外解释发送方式。',
    '已启用不代表本次已发送或已送达。真实发送失败或未确认时仍应如实说明这一轮的状态，不能掩盖失败；历史中的一次失败或旧的能力否认不等于当前永久不支持。',
  ];
  if (requested(msg.cleanText || msg.text)) lines.push('用户明确希望用语音回复：直接生成你此刻要说的自然正文，发送层会把正文转成语音；不要只承诺稍后发送，也不要提前宣称已经发送。');
  return lines.join('\n');
}
module.exports = { requested, enabled, capabilityPrompt };
