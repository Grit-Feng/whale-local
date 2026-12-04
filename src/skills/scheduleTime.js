'use strict';
function invalid(message){throw Object.assign(new Error(message),{code:'invalid_schedule',statusCode:400});}
const OFFSET=8*3600000;
function normalizeSchedule(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(k=>!['type','timezone','at','time','weekdays'].includes(k)))invalid('计划字段无效');
  if(value.timezone!=='Asia/Shanghai')invalid('当前支持北京时间 Asia/Shanghai');
  if(value.type==='once'){
    if(typeof value.at!=='string'||!/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,9})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value.at)||!Number.isFinite(Date.parse(value.at)))invalid('单次时间须包含明确时区');
    const date=value.at.slice(0,10);if(!/^\d{4}-\d{2}-\d{2}T/.test(value.at)||!Number.isFinite(Date.parse(date))||new Date(date).toISOString().slice(0,10)!==date)invalid('单次计划日期无效');
    if(value.time||value.weekdays)invalid('单次计划不能同时设置重复时间');
    return {type:'once',timezone:'Asia/Shanghai',at:new Date(value.at).toISOString()};
  }
  if(!['daily','weekly'].includes(value.type)||typeof value.time!=='string'||!/^([01]\d|2[0-3]):[0-5]\d$/.test(value.time)||value.at)invalid('重复计划须设置 HH:mm 北京时间');
  const out={type:value.type,timezone:'Asia/Shanghai',time:value.time};
  if(value.type==='weekly'){
    if(!Array.isArray(value.weekdays)||!value.weekdays.length||value.weekdays.some(n=>!Number.isInteger(n)||n<1||n>7))invalid('请选择星期一至星期日');
    out.weekdays=[...new Set(value.weekdays)].sort();
  }else if(value.weekdays)invalid('每日计划无需星期设置');
  return out;
}
function nextOccurrence(schedule,after){
  if(schedule.type==='once'){const at=Date.parse(schedule.at);return at>after?at:null;}
  const local=new Date(after+OFFSET),start=Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate())-OFFSET;
  const [hours,minutes]=schedule.time.split(':').map(Number);
  for(let day=0;day<=7;day++){
    const at=start+day*86400000+hours*3600000+minutes*60000;
    if(at<=after)continue;
    const weekday=(new Date(at+OFFSET).getUTCDay()+6)%7+1;
    if(schedule.type==='daily'||schedule.weekdays.includes(weekday))return at;
  }
  return null;
}
module.exports={normalizeSchedule,nextOccurrence};
