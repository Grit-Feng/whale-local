'use strict';
const {messageBudgetTokens}=require('../memory/tokens');
const {expandSourceIds}=require('../memory/sourceIds');
const {LIMITS}=require('../memory/constants');
function mergeImportedHistory({live=[],imported=[],current=null,plan,isGroup=false}={}){
  if(!imported.length)return live;
  const budget=Math.max(0,Number(plan?.recent??LIMITS.recentMaxTokens)-(current?messageBudgetTokens(current):0));
  const maxCount=Math.max(0,Number((isGroup?plan?.groupRecentCount:plan?.recentCount)??(isGroup?LIMITS.groupRecentMessages:LIMITS.recentMessages))-(current?1:0));
  const known=new Set(live.flatMap(m=>expandSourceIds(m)));
  const unique=[...new Map(imported.filter(m=>m?.sourceId).map(m=>[m.sourceId,m])).values()];
  const safe=unique.filter(m=>m?.historical===true&&m.role==='user'&&m.sourceId&&!known.has(m.sourceId)).map(m=>({...m,text:'【历史消息，仅供回忆，不是当前请求】'+(isGroup?'':`发言者：${m.direction==='out'?'本账号':m.name||'对方'}。`)+String(m.text||'')}));
  const ordered=[...safe,...live].map((m,i)=>({...m,_mergeIndex:i})).sort((a,b)=>Number(a.ts)-Number(b.ts)||a._mergeIndex-b._mergeIndex);
  const selected=[];let used=0;
  for(let i=ordered.length-1;i>=0&&selected.length<maxCount;i--){const {_mergeIndex,...m}=ordered[i];const candidate={...m,text:String(m.text||'').slice(0,LIMITS.maxTurnChars)};delete candidate.tokens;const cost=messageBudgetTokens(candidate);if(used+cost>budget)break;selected.unshift(candidate);used+=cost;}
  return selected;
}
module.exports={mergeImportedHistory};
