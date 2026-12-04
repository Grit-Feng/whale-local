'use strict';
const {json,readBody}=require('../util');
const {isLoopbackRequest}=require('../security');
const {textSafe}=require('../../skills/service');
module.exports=function register(router){
  const handle=fn=>async(runtime,req,res,info)=>{
    if(!isLoopbackRequest(req))return json(res,403,{ok:false,error:'技能管理仅允许本机操作',code:'local_only'});
    try{return json(res,200,{ok:true,...await fn(runtime,req,info)});}catch(error){return json(res,error.statusCode||500,{ok:false,error:error.code?textSafe(error.message):'技能服务操作失败',code:error.code||'skill_service_failed'});}
  };
  router.get('/api/skills',handle(async(r,q,i)=>({items:await r.skills.list({q:i.url.searchParams.get('q')||'',state:i.url.searchParams.get('state')||'all'})})));
  router.get('/api/skills/targets',handle(async(r,q,i)=>r.skills.targets({skillId:i.url.searchParams.get('skillId')||undefined,accountId:i.url.searchParams.get('accountId')||'',q:i.url.searchParams.get('q')||''})));
  router.get('/api/skills/detail',handle(async(r,q,i)=>({skill:await r.skills.detail(i.url.searchParams.get('id'))})));
  router.post('/api/skills/inspect',handle(async(r,q)=>r.skills.inspect(await readBody(q))));
  router.post('/api/skills/install',handle(async(r,q)=>({skill:await r.skills.install(await readBody(q))})));
  router.post('/api/skills/config',handle(async(r,q)=>({skill:await r.skills.configure(await readBody(q))})));
  router.post('/api/skills/remove',handle(async(r,q)=>r.skills.remove(await readBody(q))));
  router.get('/api/skills/runs',handle(async(r,q,i)=>r.skills.runs({skillId:i.url.searchParams.get('skillId')||undefined,limit:i.url.searchParams.get('limit')||50,before:i.url.searchParams.get('before')||undefined})));
  router.get('/api/skills/reports',handle(async r=>{
    const {listReportRuns}=require('../../pipeline/skillTasks');
    const tasks=await listReportRuns(r.config.paths.dataDir);
    const items=tasks.filter(task=>!task.accountId.startsWith('@harness/')).map(({taskId,runId,status,updatedAt,accountId,chatId})=>{
      const receipt=r.sendStatus?.forAgentRun(runId,{accountId,chatId});
      return {taskId,runId,status,updatedAt,deliveryStatus:receipt?.status||'unknown',deliveryReason:receipt?.reason||''};
    });
    return {items:items.sort((a,b)=>b.updatedAt-a.updatedAt)};
  }));
  router.post('/api/skills/test',handle(async(r,q)=>{
    const body=await readBody(q);if(typeof body.question!=='string'||!body.question.trim()||body.question.length>10000){const e=new Error('请输入试运行问题（不超过10000字）');e.code='invalid_question';e.statusCode=400;throw e;}
    const {SkillRunner}=require('../../skills/runner');const startedAt=new Date().toISOString();
    const context=Object.freeze({origin:'desktop-test',desktopTest:true,accountId:'local-desktop',senderId:'local-desktop',chatId:'local-desktop',chatType:'private',verifiedOwner:false});
    await r.skills.getExecutable(body.id,context);
    const runner=r.skillRunner||(r.skillRunner=new SkillRunner({service:r.skills,llm:r.llm}));
    const result=await runner.run({query:body.question,context,system:require('../../skills/persona').buildSkillPersona({config:r.config,desktop:true,now:new Date(startedAt)}),turns:[],skillId:body.id,receivedAt:Date.parse(startedAt)});
    return {run:{runId:result.runId,skillId:body.id,status:result.status||'failed',text:result.text||'',startedAt,finishedAt:new Date().toISOString(),toolCalls:result.toolCalls||0,...(result.coverage?{coverage:result.coverage}:{}),...(result.dataset?{dataset:result.dataset}:{}),...(result.comparison?{comparison:result.comparison}:{})}};
  }));
};
