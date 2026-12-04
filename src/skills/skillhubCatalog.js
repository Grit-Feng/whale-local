'use strict';

// Public query contracts transcribed from each installed Data Agent SKILL.md.
const string = {type:'string',minLength:1};
const integer = {type:'integer'};
const bool = {type:'boolean'};
const day = {type:'string',format:'date',description:'YYYY-MM-DD'};
const dates = {start_day:day,end_day:day};
const dateFields = Object.keys(dates);
const page = {limit:{type:'integer',minimum:1,maximum:500},offset:{type:'integer',minimum:0}};
const choices = options => ({type:'string',enum:options.split(' ')});
const order = choices('asc desc');
const list = (items, maxItems) => ({type:'array',items,minItems:1,...(maxItems ? {maxItems} : {})});
const ids = list({anyOf:[integer,string]});
const liveIds = list({anyOf:[integer,string]},200);
const refs = {camp_date_ids:ids,course_ids:ids,live_room_ids:liveIds,class_ids:ids,customer_ids:ids};
const smallScope = Object.keys(refs);
const chatScope = ['qw_accounts','user_wechat_ids','sale_names','sale_account_ids','group_ids','group_names','keyword'];
const anyRequired = fields => fields.map(key=>({required:[key]}));
const ewpTextList = list(string,200);
const wechatFilters = {
  ...dates, ...page, order, keyword:string,include_total:bool,
  msg_sources:list(choices('jzhd vwork wx_archive'),200),
  chat_types:list({type:'integer',enum:[0,1]},200),
  msg_types:list(choices('text file voice card chatrecord emotion image location weapp money revoke link video sphfeed call solitaire invite system todo vote collect meeting doc calendar mixed unknown'),200),
  sender_roles:list({type:'integer',enum:[0,1,2]},200),
  partner_codes:list({enum:[10000,10002,10008,'10000','10002','10008']},200),
  corp_ids:ewpTextList,corp_names:ewpTextList,qw_accounts:ewpTextList,sale_names:ewpTextList,
  sale_account_ids:list({anyOf:[integer,string]},200),user_wechat_ids:ewpTextList,group_ids:ewpTextList,group_names:ewpTextList
};
function tool(name, description, properties, required, scope) {
  return {type:'function',function:{name,description,parameters:{type:'object',properties,required,additionalProperties:false,
    ...(scope ? {anyOf:anyRequired(scope)} : {})
  }}};
}
const wave = [
  tool('corp_board','按统计日查询主体封禁分析', {stat_day:day},['stat_day']),
  tool('lead_roster','按统计日查询带班号花名册', {stat_day:day},['stat_day']),
  tool('hour_send','按统计日查询企微账号发送量', {stat_day:day},['stat_day']),
  tool('preban_send','用花名册中被封带班号查询封禁前发出量', {
    bans:list({type:'string',description:'corp_id|qw_account|YYYY-MM-DD HH:MM:SS',pattern:'^[^|]+[|][^|]+[|][0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$'})
  },['bans'])
];
const wechatChat = [
  tool('chat_board','按消息分区日汇总企微会话，最多184天', {...wechatFilters,
    group_by:list(choices('day source partner corp sale qw_account chat_type msg_type sender_role'),200),
    order_by:choices('stat_day msg_count user_count external_msg_count employee_msg_count private_msg_count group_msg_count text_msg_count')
  },dateFields),
  tool('chat_detail','查询指定对象或关键词的企微会话明细，最多184天', {
    ...wechatFilters,include_detail:bool,order_by:choices('msg_time stat_day')
  },dateFields,chatScope)
];
const xiaobaiChat = [
  tool('chat_board','汇总小白营发言条数和发言人数，最多31天', {
    ...dates,...page,...refs,keyword:string,key_speak_only:bool,first_class_only:bool,include_test:bool,
    group_by:choices('day camp course class'), order,order_by:choices('chat_count chat_user_count stat_day order_number')
  },dateFields),
  tool('chat_detail','按指定范围查询小白营发言原文，最多31天', {
    ...dates,...page,...refs,keyword:string,order_by:choices('event_time message_id')
  },dateFields,smallScope)
];
const live = [
  tool('camp_course','按日期查询营期和直播课以获取直播间ID，最多31天', {
    ...dates,...page,date_on:choices('course camp'),camp_date_ids:ids,course_ids:ids,live_room_ids:liveIds,camp_name:string,include_test:bool
  },dateFields),
  tool('watch_board','按直播间查询到课率', {
    ...page,...refs,identity_types:ids,include_test:bool,group_by:choices('course camp class'), order,
    order_by:choices('live_start_time learn_start_date come_user_count group_user_count come_rate apply_user_count order_number course_count')
  },['live_room_ids']),
  tool('watch_detail','按直播间查询入群用户听课明细', {
    ...page,live_room_ids:liveIds,customer_ids:ids,include_absent:bool,order_by:choices('duration live_start_time join_time leave_time')
  },['live_room_ids'])
];
const eventFilters = {event_names:list(string),customer_ids:ids,post_ids:ids};
const dakaFilters = {course_ids:ids,customer_ids:ids};
const period = choices('day week month');
const mingli = [
  tool('event_board','按埋点分区日汇总明礼小院事件次数、去重用户数，最多31天',dates,dateFields),
  tool('event_detail','按事件、用户或帖子查询小院埋点明细，最多31天',
    {...dates,...eventFilters},dateFields,Object.keys(eventFilters)),
  tool('event_coverage','查询小院埋点同日覆盖和播放结束占比，最多31天',dates,dateFields),
  tool('closed_course','按开课日查闭门直播或直播答疑场次及直播间，最多93天',dates,dateFields),
  tool('closed_watch','使用场次返回的直播间查询闭门或答疑听课',{live_room_ids:ids},['live_room_ids']),
  tool('daka_board','按开课日汇总主播为明礼的大咖公开课，最多93天', {...dates,course_ids:ids},dateFields),
  tool('daka_chat_detail','按公开课或用户查明礼大咖发言，最多93天',
    {...dates,...dakaFilters},dateFields,Object.keys(dakaFilters)),
  tool('daka_watch_detail','按公开课或用户查明礼大咖观看明细，最多93天',
    {...dates,...dakaFilters},dateFields,Object.keys(dakaFilters)),
  tool('board_friend','查询看板当前好友数、报名人数和好友率，无日期参数',{},[]),
  tool('board_deal','查询看板累计成交、年卡季卡和退费，省略日期使用看板默认范围',dates,[]),
  tool('board_order_trend','按日、周或月查询看板订单和收入趋势',{...dates,period},[]),
  tool('board_cover','按日、周或月查询看板好友、进入小院、闭门直播及覆盖率',{...dates,period},[]),
  tool('board_closed_live','查询看板闭门直播到课和中位观看分钟数',dates,[])
];
const skills = Object.entries({
  'qn-qw-ban-wave':wave, 'qn-xiaobai-chat':xiaobaiChat, 'ewp-wechat-chat':wechatChat, 'qn-xiaobai-live':live,
  'qn-mingli-xiaoyuan':mingli
}).map(([skillId,tools])=>({skillId,datasetContract:skillId+'-v1',tools}));

function requiredInput(skillId,schema,args,toolName) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return null;
  const empty = v=>v === undefined || v === null || typeof v==='string' && !v.trim() || Array.isArray(v) && !v.length;
  const missing = schema.required.filter(key=>empty(args[key]));
  if (missing.length) return '请补充查询必填参数 '+missing.join('、')+'。';
  const scopes = schema.anyOf?.flatMap(s=>s.required);
  if (scopes && scopes.every(key=>empty(args[key]))) return '请限定明细查询范围，至少提供 '+scopes.join('、')+' 中的一项。';
  if (typeof args.start_day!=='string' || typeof args.end_day!=='string') return null;
  const days = (Date.parse(args.end_day)-Date.parse(args.start_day))/86400000+1;
  if (!schema.required.includes('start_day')) return days<1 ? '请提供顺序正确的查询日期。' : null;
  let max = skillId==='ewp-wechat-chat' ? 184 : 31;
  if (skillId==='qn-mingli-xiaoyuan' && (toolName==='closed_course' || toolName?.startsWith('daka_'))) max=93;
  if (days<1 || days>max) return '请提供顺序正确且不超过'+max+'天的查询范围。';
  return null;
}
module.exports = {skills,requiredInput};
