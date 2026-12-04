'use strict';

const chineseMonths = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
const monthMention = /(?<![\d一二三四五六七八九十百千零〇两])(?:(?:(20\d{2})\s*年\s*|(今年|去年|明年)\s*)?(\d{1,2}|十一|十二|[一二三四五六七八九十])\s*月份?|(上上|上|本|这|下)个?月)/gu;

function monthRange(year, month) {
  return {
    start_day: new Date(Date.UTC(year, month - 1, 1)).toISOString().slice(0, 10),
    end_day: new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10),
  };
}

function wholeMonthOf(range) {
  const {start_day: start, end_day: end} = range || {};
  const valid = day => typeof day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(day)
    && Number.isFinite(Date.parse(day)) && new Date(day).toISOString().slice(0, 10) === day;
  if (!valid(start) || !valid(end) || start > end || start.slice(0, 7) !== end.slice(0, 7)) return null;
  return monthRange(Number(start.slice(0, 4)), Number(start.slice(5, 7)));
}

function isWholeMonthReply(text) {
  return /^(?:就|查|看|要|按|是|用|改成|改为|查一下|我要查)*(?:整个月|整个自然月|整月|全月)(?:的|吧|就行|即可)*[。！!，,？?]*$/.test(String(text || '').replace(/\s/g, ''));
}

// A month range is reliable only when the query specifies one unqualified month.
function parseCalendarMonth(source, shanghaiDate) {
  const matches = [...source.matchAll(monthMention)];
  if (matches.length !== 1) return null;
  const match = matches[0];
  const before = source.slice(0, match.index);
  const after = source.slice(match.index + match[0].length);
  const durationOrRange = /(?:最近|近|过去|连续|未来|每隔|长达|为期|时长|\d年|[〇零一二三四五六七八九十]年|[\d一二三四五六七八九十]\s*(?:到|至|[~～—-]))\s*$/;
  const partialMonth = /^\s*(?:的\s*)?(?:[上中下]旬|[上下前后]半|[初末底]|中(?!的|共|有)|第\s*[\d一二三四五六七八九十]+\s*[天周]|[\d一二三四五六七八九十]+\s*[日号]|[前后]\s*[\d一二三四五六七八九十]+\s*天|以来|之前|之后|以前|以后|至今|截至|截止|[至到~～—-])/;
  if (durationOrRange.test(before) || partialMonth.test(after)) return null;
  const [, year, relativeYear, namedMonth, relativeMonth] = match;
  const currentYear = Number(shanghaiDate.slice(0, 4));
  if (relativeMonth) {
    const month = Number(shanghaiDate.slice(5, 7)) + ({上上:-2, 上:-1, 本:0, 这:0, 下:1})[relativeMonth];
    return { token: match[0], range: monthRange(currentYear, month) };
  }
  const month = Number(namedMonth) || chineseMonths.indexOf(namedMonth) + 1;
  if (month < 1 || month > 12) return null;
  const resolvedYear = year ? Number(year) : currentYear + ({去年:-1, 明年:1}[relativeYear] || 0);
  return { token: match[0], range: monthRange(resolvedYear, month) };
}

module.exports = {parseCalendarMonth, wholeMonthOf, isWholeMonthReply};
