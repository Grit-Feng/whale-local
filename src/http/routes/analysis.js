'use strict';
const {json,readBody}=require('../util');
const {isLoopbackRequest}=require('../security');
const {AnalysisService}=require('../../analysis/service');
function service(r){return r.analysis||(r.analysis=new AnalysisService({root:r.skills.root,skills:r.skills,llm:r.llm,config:r.config}));}
module.exports=function register(router){
 const handle=(fn,status=200)=>async(r,q,s,i)=>{if(!isLoopbackRequest(q))return json(s,403,{ok:false,error:'分析仅允许本机操作',code:'local_only'});try{return json(s,status,{ok:true,...await fn(service(r),q,i)});}catch(e){return json(s,e.statusCode||500,{ok:false,error:e.code?e.message:'分析服务操作失败',code:e.code||'analysis_failed'});}};
 router.get('/api/analysis/profiles',handle(s=>s.profiles()));
 router.get('/api/analysis/profile',handle((s,q,i)=>({profile:s.profile(i.url.searchParams.get('id'))})));
 router.post('/api/analysis/profile',handle(async(s,q)=>({profile:await s.configure(await readBody(q))})));
 router.post('/api/analysis/runs',handle(async(s,q)=>({run:await s.start(await readBody(q))}),202));
 router.get('/api/analysis/run',handle(async(s,q,i)=>{const id=i.url.searchParams.get('id');await s.authorizeRun(id);return {run:s.get(id)};}));
 router.get('/api/analysis/runs',handle(async(s,q,i)=>{const items=s.list(i.url.searchParams.get('profileId'));for(const run of items)await s.authorizeRun(run.runId);return {items};}));
 router.post('/api/analysis/cancel',handle(async(s,q)=>{const b=await readBody(q);const run=s.cancel(b.runId);await s.authorizeRun(b.runId);return {run};}));
};
