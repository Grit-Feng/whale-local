'use strict';
const crypto=require('node:crypto');
const fail=message=>Object.assign(new Error(message),{code:'invalid_condition',statusCode:400});
const clock=/^(?:[01]\d|2[0-3]):[0-5]\d$/;
function keys(value,allowed){return value&&typeof value==='object'&&!Array.isArray(value)&&Object.keys(value).every(k=>allowed.includes(k));}
function normalizeConditionFields(value){
  const check=value.check||{intervalMinutes:30,timezone:'Asia/Shanghai',window:{enabled:false,start:'00:00',end:'00:00'}};
  const condition=value.condition;
  const limits=value.limits||{cooldownMinutes:60,dailyCap:3};
  if(!keys(check,['intervalMinutes','timezone','window'])||!Number.isInteger(check.intervalMinutes)||check.intervalMinutes<5||check.intervalMinutes>1440||check.timezone!=='Asia/Shanghai')throw fail('检测间隔为5至1440分钟，时区为北京时间');
  const w=check.window;if(!keys(w,['enabled','start','end'])||typeof w.enabled!=='boolean'||!clock.test(w.start)||!clock.test(w.end)||w.enabled&&w.start===w.end)throw fail('检测时间窗无效；全天请关闭时间窗限制');
  if(!keys(condition,['mode','metric','operator','value'])||condition.metric!=='detail_count'||!['threshold','change'].includes(condition.mode))throw fail('当前只支持完整查询的明细行数阈值或变化');
  if(condition.mode==='threshold'&&(!['gt','gte','lt','lte','eq','neq'].includes(condition.operator)||!Number.isSafeInteger(condition.value)||condition.value<0))throw fail('请设置有效比较符与非负整数阈值');
  if(condition.mode==='change'&&('operator'in condition||'value'in condition))throw fail('数量变化条件无需阈值');
  if(!keys(limits,['cooldownMinutes','dailyCap'])||!Number.isSafeInteger(limits.cooldownMinutes)||limits.cooldownMinutes<1||limits.cooldownMinutes>525600||!Number.isInteger(limits.dailyCap)||limits.dailyCap<1||limits.dailyCap>100)throw fail('冷却期为1至525600分钟，每日上限为1至100次');
  return {check:structuredClone(check),condition:structuredClone(condition),limits:structuredClone(limits)};
}
function inWindow(check,time){if(!check.window.enabled)return true;const d=new Date(time+8*3600000),v=d.getUTCHours()*60+d.getUTCMinutes();const minutes=s=>Number(s.slice(0,2))*60+Number(s.slice(3));const a=minutes(check.window.start),b=minutes(check.window.end);return a<b?v>=a&&v<b:v>=a||v<b;}
function nextCheck(check,after){let next=after+check.intervalMinutes*60000;if(inWindow(check,next))return next;const local=new Date(next+8*3600000),day=Date.UTC(local.getUTCFullYear(),local.getUTCMonth(),local.getUTCDate())-8*3600000;const [h,m]=check.window.start.split(':').map(Number);let start=day+h*3600000+m*60000;if(start<=next)start+=86400000;return start;}
function canonical(value){if(Array.isArray(value))return value.map(canonical).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));if(value&&typeof value==='object')return Object.fromEntries(Object.keys(value).sort().map(k=>[k,canonical(value[k])]));return value;}
function observationFromFacts(facts,version){const filters={...(facts?.filters||{})};for(const key of ['offset','limit','order','order_by','include_total'])delete filters[key];const c=facts?.coverage;const valid=!!c&&c.complete===true&&c.offsetStart===0&&c.sourceTotalChanged===false&&c.hasMore===false&&Number.isSafeInteger(c.fetchedRows)&&c.fetchedRows>=0&&Number.isSafeInteger(c.sourceTotal)&&c.sourceTotal===c.fetchedRows;
  return {metric:'detail_count',valid,complete:valid,observedAt:new Date().toISOString(),sourceTotalVerified:c?.sourceTotal!==null,coverage:c?structuredClone(c):null,value:valid?c.fetchedRows:null,queryFingerprint:crypto.createHash('sha256').update(JSON.stringify(canonical({version:version||null,filters}))).digest('hex'),reason:valid?null:'incomplete_observation'};}
function truth(condition,value){const n=condition.value;return ({gt:()=>value>n,gte:()=>value>=n,lt:()=>value<n,lte:()=>value<=n,eq:()=>value===n,neq:()=>value!==n}[condition.operator]||(()=>false))();}
function evaluateCondition(task,observation,now){
  const state=structuredClone(task.conditionState||{baseline:null,lastReservationAt:null,dayReservations:{day:'',count:0}});
  if(observation?.complete!==true||observation?.valid===false||observation.metric!=='detail_count'||!Number.isSafeInteger(observation.value)||observation.value<0||!/^[a-f0-9]{64}$/.test(observation.queryFingerprint||''))return {state,decision:'indeterminate',trigger:false};
  const previous=state.baseline,currentTruth=task.condition.mode==='threshold'?truth(task.condition,observation.value):null;
  state.baseline={value:observation.value,truth:currentTruth,observedAt:new Date(now).toISOString(),queryFingerprint:observation.queryFingerprint};
  if(!previous||previous.queryFingerprint!==observation.queryFingerprint)return {state,decision:'baseline',trigger:false};
  const edge=task.condition.mode==='threshold'?previous.truth===false&&currentTruth===true:previous.value!==observation.value;
  if(!edge)return {state,decision:'not_triggered',trigger:false};
  if(!inWindow(task.check,now))return {state,decision:'outside_window',trigger:false};
  if(state.lastReservationAt!==null&&now-Date.parse(state.lastReservationAt)<task.limits.cooldownMinutes*60000)return {state,decision:'suppressed_cooldown',trigger:false};
  const day=new Date(now+8*3600000).toISOString().slice(0,10);const count=state.dayReservations.day===day?state.dayReservations.count:0;
  if(count>=task.limits.dailyCap)return {state,decision:'suppressed_daily_cap',trigger:false};
  state.lastReservationAt=new Date(now).toISOString();state.dayReservations={day,count:count+1};
  return {state,decision:'triggered',trigger:true};
}
module.exports={normalizeConditionFields,inWindow,nextCheck,observationFromFacts,evaluateCondition};
