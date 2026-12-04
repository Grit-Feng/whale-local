'use strict';

const fs=require('node:fs/promises');
const path=require('node:path');
const crypto=require('node:crypto');
const {datasetScopeRef,waveScopeRefs}=require('../analysis/toolbox');
const {TRACE_KEEP_MS}=require('../agentRuntime/runTrace');
const day=new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const hash=s=>crypto.createHash('sha256').update(s).digest('hex').slice(0,16);

// 仅用原运行确认的快照身份。最新数据集只能用来核对脱敏指纹。
async function descriptor(token,context,skillId,version,datasets,signal) {
  if(typeof token!=='string')return null;
  if(uuid.test(token)) {
    const result=await datasets.analyze(token,{context,operation:'count',signal});
    return result.dataset?.id===token?result.dataset:null;
  }
  const latest=await datasets.latest({context,skillId,version,signal});
  if(!latest || !uuid.test(latest.id))return null;
  const masked=latest.id.replace(/(?<!\d)(?:1[3-9]\d{9}|\d{17}[\dXx])(?!\d)/g,v=>'id#'+hash(v));
  return token===masked || token==='id#'+hash(latest.id)?latest:null;
}

async function recoverLegacyTaskScopes({prior,context,skills,dataDir,receivedAt,signal}) {
  if (!prior || !dataDir || !skills?.datasets || prior.status!=='generated' || !uuid.test(prior.runId) ||
      !Number.isFinite(receivedAt) || !Number.isFinite(prior.receivedAt) || prior.receivedAt>receivedAt ||
      prior.receivedAt<=receivedAt-TRACE_KEEP_MS ||
      !['accountId','senderId','chatId','chatType'].every(k=>prior[k] && prior[k]===context?.[k]))return [];
  try {
    const file=path.join(dataDir,'agent-traces',day.format(prior.receivedAt),prior.runId+'.jsonl');
    if ((await fs.stat(file)).size>16*1024*1024)return [];
    const events=(await fs.readFile(file,'utf8')).trim().split('\n').map(JSON.parse);
    if (!events.every(e=>e.runId===prior.runId && e.source==='wechat') ||
        events[0].type!=='run_start' || events[0].metadata?.restricted ||
        events.at(-1).type!=='task_end' || events.at(-1).status!=='reply') return [];
    const calls=new Map();
    const refs=new Map();
    const parents=new Map();
    for(const e of events) {
      if(e.type==='tool_start'){calls.set(e.callId,e);continue;}
      const call=calls.get(e.callId);
      if(e.type!=='tool_result'||e.status!=='success'||!call||call.name!==e.name)continue;
      const token=e.result?.datasetId;
      const args=call.arguments;
      if(e.name==='call_skill' && token && prior.skillIds?.includes(args.skillId)){
        const ex=await skills.getExecutable(args.skillId,context);
        let meta;
        try { meta=await descriptor(token,context,args.skillId,ex.version,skills.datasets,signal); }
        catch(error){if(signal?.aborted)throw error;continue;}
        if(!meta || meta.skillId!==args.skillId || meta.version!==ex.version || meta.status!=='complete' ||
            !meta.rawAvailable || !meta.coverage?.complete || !(Date.parse(meta.expiresAt)>receivedAt) ||
            !ex.tools?.some(t=>t.function?.name===args.toolName)) continue;
        const ref=datasetScopeRef({datasetId:meta.id,skillId:meta.skillId,version:meta.version,
          toolName:args.toolName,count:meta.rows});
        parents.set(token,ref);
        refs.set(ref.id,ref);
      } else if(e.name==='dataset_analyze' && args?.operation==='time_waves' && args.datasetId===token) {
        const parent=parents.get(token);
        if(parent && e.result.result?.complete && e.result.result.operation==='time_waves' &&
            e.result.result.gapMinutes===args.gapMinutes && Array.isArray(e.result.result.waves))
          for(const ref of waveScopeRefs(parent,e.result.result))refs.set(ref.id,ref);
      }
    }
    return [...refs.values()].slice(0,128);
  } catch(error) {
    if(signal?.aborted)throw error;
    return [];
  }
}

module.exports={recoverLegacyTaskScopes};
