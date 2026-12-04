'use strict';

const {wechatSessionKey} = require('../core/sessionKey');
const {datesFrom,dateOnlyAnswer} = require('../skills/runner');
const {isWholeMonthReply,wholeMonthOf} = require('../skills/calendarMonth');

const analytics = /查|分析|统计|计算|复盘|排查|明细|多少/;
const asksForDetail = /请(?:问|提供|补充|确认)|需要.{0,8}(?:补充|提供|明确)|你给|你想|按哪|哪个|哪天|哪段|缺.{0,8}(?:规则|口径|范围|日期|参数)|[？?]/;
const dateToken = /20\d{2}[-/.年]\d{1,2}[-/.月]\d{1,2}[日号]?|\d{1,2}月\d{1,2}[号日]?|\d{1,2}[./-]\d{1,2}[号日]|(?:最近|过去|近)\s*\d+\s*天|前天|昨天|昨日|今天|今日|上星期|上周|本周|这周/g;

function asksForDate(text) {
  const request=String(text || '').trim().split(/\n+/).at(-1);
  return /日期|哪天|哪[一段个]*时|统计日|时间范围|起止日|哪个月|月份/.test(request) &&
    (asksForDetail.test(request) || /请给出|请告诉我/.test(request));
}

function compatibleClarification(question, reply, now) {
  if (!question || /取消|算了|别查|先不查|不用(?:再)?查|换个话题|不必|不需要|暂不|提醒我|定时|闹钟/.test(question)) return false;
  const request = reply.trim().split(/\n+/).at(-1);
  const units = /分钟|小时|秒钟|间隔|时间窗|分波|一波/;
  if (asksForDetail.test(request) && units.test(request) && /^(?:(?:就|请|还是|改为|用|按|每|间隔|相邻|不超过|最多|以)\s*)*(?:\d+(?:\.\d+)?|[一二两三四五六七八九十百半]+)\s*(?:分钟|小时|秒钟?)(?:\s*(?:以?[内外]|之内|以内|为|算|作|作为|并|在|的|一波|一次|一组|一批|间隔|重算|统计|吧|好了|即可|就行|再查|重新算|[，,。！! ]))*$/u.test(question)) return true;
  if (asksForDate(request) &&
      (isWholeMonthReply(question) || dateOnlyAnswer(question,now) ||
       datesFrom(question,now) && /^(?:按|从|查|就|统计日|改成|改为|到|至|[年月日号\d./\-—~～\s，。]|今天|昨天|前天|上周|本周|近|天)+$/.test(question))) return true;
  if (asksForDetail.test(request)) {
    if (/去重|统计口径|汇总|分组|拆分/.test(request) &&
        /^(?:就|按|用|以|只按)[\p{L}\d、和与+]{1,18}(?:去重|分组|汇总|统计|为准|计算)[吧。！!]?$/u.test(question)) return true;
    if (/主体|营期|班级|账号|渠道|部门/.test(request) &&
        /^(?:主体|营期|班级|账号|渠道|部门)(?:是|选|用|为|：|:)\s*[^，。？！?\n]{1,60}$/.test(question)) return true;
    if (/^(?:继续(?:查|分析|统计|计算)|按刚才(?:的)?(?:口径|规则)(?:重算|计算|统计)?)[吧。！!]*$/.test(question)) return true;
  }
  return false;
}

// Old agents sometimes submitted their acknowledgement as the final answer.
// Only skip that pair on an exact retry. The preceding skill turn must still
// independently establish the pending question and accept the clarification.
function isUnfulfilledRetry(reply, previous, latest) {
  if (reply.agentSkillReply || reply.agentNeedsInput || reply.skillMessageId || previous !== latest) return false;
  const normalized = text => text.replace(/[\s，,。！!]/g,'').replace(/以内/g,'内');
  let body = normalized(String(reply.text || '')).replace(/^(?:好的?|收到|行|明白了?)/,'');
  const echoed = normalized(previous);
  if (echoed && body.startsWith(echoed)) body=body.slice(echoed.length);
  return /^我(?:现在|再|这就)?(?:去|来|帮你)(?:看(?:看)?(?:时间字段能不能拿到|能不能拿到时间字段)|查(?:一下|一查)?|核对(?:一下)?|重新(?:分析|计算|统计))$/.test(body);
}

function resolveSkillContinuation({history = [],context = {},question,receivedAt} = {}) {
  const {accountId,chatId,chatType,senderId} = context;
  if (!accountId || !chatId || !senderId || !['group','private'].includes(chatType) || !Number.isFinite(receivedAt)) return null;
  const keys = new Set([wechatSessionKey(context), 'wechat:'+(chatType==='group'?'g':'u')+':'+chatId,chatId].filter(Boolean));
  const rows = history.filter(m=>!m.error && !m.historical && m.ts>receivedAt-7*86400000 && m.accountId===accountId && keys.has(m.chatId) &&
    (m.role==='user' ? m.uid===senderId : m.role==='assistant' && m.replyToUserId===senderId));
  let i=rows.length-1;
  const latest=String(question||'').trim();
  const parts=[{text:latest,ts:receivedAt}];
  let origin;
  while(i>=1) {
    const reply=rows[i], user=rows[i-1];
    if (reply.role!=='assistant'||user.role!=='user'||!Number.isFinite(user.ts)||!Number.isFinite(reply.ts)||
        user.ts>reply.ts||reply.ts>receivedAt) break;
    const prior=String(user.text||'').trim(), report=String(reply.text||'').trim();
    if (i===rows.length-1 && isUnfulfilledRetry(reply,prior,latest)) {
      i-=2;
      continue;
    }
    const legacyReport = analytics.test(prior) && report.includes('【归因结论】') && report.includes('【关键数据】') && report.includes('【处理建议】');
    if (!(reply.agentSkillReply===true || reply.agentNeedsInput===true || reply.skillMessageId || legacyReport) ||
        !compatibleClarification(parts[0].text, report, new Date(parts[0].ts))) break;
    origin=user;
    parts.unshift({text:prior,ts:user.ts});
    i-=2;
  }
  if (!origin) return null;
  // A relative date belongs to the message that supplied it. Canonicalizing only
  // that date keeps a clarification received after midnight on the original day.
  const anchored=parts.map(({text:s,ts})=>({s,parsed:datesFrom(s,new Date(ts))}));
  const lastDate=anchored.findLastIndex(x=>x.parsed && !x.parsed.error);
  const dateRange=isWholeMonthReply(latest) ? wholeMonthOf(anchored[lastDate]?.parsed) : anchored[lastDate]?.parsed;
  if (isWholeMonthReply(latest) && !dateRange) return {clarificationQuestion:'你想查哪个月？请告诉我月份。'};
  const combined=anchored.map(({s,parsed},index)=>{
    if (lastDate<0 || !parsed || parsed.error) return s;
    const dayRange=dateRange.start_day===dateRange.end_day?dateRange.start_day:dateRange.start_day+' 至 '+dateRange.end_day;
    return s.replace(dateToken,'')+(index===lastDate?'（查询日期 '+dayRange+'）':'');
  }).join('\n本次补充：');
  return {question:combined,dateRange,receivedAt,previousQuestion:origin.text,clarification:latest,sourceMessageId:origin.msgId||origin.id};
}

module.exports={resolveSkillContinuation,asksForDate};
