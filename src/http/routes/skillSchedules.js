'use strict';
const {json,readBody}=require('../util');
const {isLoopbackRequest}=require('../security');
module.exports=function register(router){
  const handle=(action,bridge=false)=>async(r,req,res,info)=>{
    if(!isLoopbackRequest(req))return json(res,403,{ok:false,code:'local_only',error:'仅允许本机操作'});
    try{
      let accountId='';
      if(bridge){const gateway=r.gateways?.get('wechat');if(r.configOnly||!gateway?.verifyToken(req,null))return json(res,403,{ok:false,code:'bridge_only',error:'仅允许本机已验证桥接'});accountId=gateway.bridgeStatus()?.account||'';if(!accountId)return json(res,409,{ok:false,code:'account_offline',error:'微信账号尚未通过验证'});}
      return json(res,200,{ok:true,...await action(r.skillSchedules,req,info,accountId)});
    }catch(e){return json(res,e.statusCode||500,{ok:false,code:e.code||'schedule_failed',error:e.code?e.message:'定时技能操作失败'});}
  };
  const base='/api/skills/schedules';
  for(const kind of ['schedule','condition']){
    const prefix=kind==='condition'?'/api/skills/conditions':base;
    const ensure=async(s,id)=>{const task=await s.detail(id);if((task.kind||'schedule')!==kind)throw Object.assign(new Error('任务类型不匹配'),{code:'task_kind_mismatch',statusCode:404});return task;};
    router.get(prefix,handle(async s=>({items:await s.list(kind)})));
    router.get(prefix+'/detail',handle(async(s,q,i)=>({task:await ensure(s,i.url.searchParams.get('id'))})));
    router.get(prefix+'/runs',handle(async(s,q,i)=>s.runs({taskId:i.url.searchParams.get('taskId')||undefined,limit:i.url.searchParams.get('limit')||50,before:i.url.searchParams.get('before')||undefined,kind})));
    router.get(prefix+'/targets',handle(async(s,q,i)=>s.targets({accountId:i.url.searchParams.get('accountId')||'',q:i.url.searchParams.get('q')||''})));
    if(kind==='condition')router.post(prefix+'/parse',handle(async(s,q)=>s.parseCondition(await readBody(q))));
    router.post(prefix+'/create',handle(async(s,q)=>({task:kind==='condition'?await s.saveConditionPlan(await readBody(q)):await s.create(await readBody(q),kind)})));
    router.post(prefix+'/update',handle(async(s,q)=>{const b=await readBody(q);await ensure(s,b.id);return {task:kind==='condition'?await s.saveConditionPlan(b,true):await s.update(b)};}));
    router.post(prefix+'/state',handle(async(s,q)=>{const b=await readBody(q);await ensure(s,b.id);return {task:await s.state(b)};}));
    router.post(prefix+'/test',handle(async(s,q)=>{const b=await readBody(q);await ensure(s,b.id);return {run:await s.test(b.id)};}));
  }
  router.get(base+'/dispatch/pending',handle(async(s,q,i,a)=>({items:await s.pending(a)}),true));
  router.post(base+'/dispatch/claim',handle(async(s,q,i,a)=>({dispatch:await s.claim((await readBody(q)).id,a)}),true));
  router.post(base+'/dispatch/authorize',handle(async(s,q,i,a)=>{const b=await readBody(q);return {dispatch:await s.authorize(b.id,b.claimToken,a)};} ,true));
  router.post(base+'/dispatch/ack',handle(async(s,q,i,a)=>({run:await s.ack(await readBody(q),a)}),true));
};
