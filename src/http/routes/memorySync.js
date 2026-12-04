'use strict';
const {json,readBody}=require('../util');
const {isLoopbackRequest}=require('../security');
module.exports=function register(router){
  const handle=(action,bridge=false)=>async(runtime,req,res,info)=>{
    if(!isLoopbackRequest(req))return json(res,403,{ok:false,code:'local_only',error:'仅允许本机操作'});
    try{
      if(!runtime.memorySync)return json(res,503,{ok:false,code:'memory_unavailable',error:'历史补读未启用'});
      const body=req.method==='GET'?Object.fromEntries(info.url.searchParams):await readBody(req);
      if(bridge){const gateway=runtime.gateways?.get('wechat');if(runtime.configOnly||!gateway?.verifyToken(req,null))return json(res,403,{ok:false,code:'bridge_only',error:'仅允许已验证微信桥接'});const accountId=gateway.bridgeStatus()?.account;if(!accountId||body.accountId!==accountId)return json(res,409,{ok:false,code:'account_mismatch',error:'微信账号尚未通过当前连接验证。'});}
      return json(res,200,{ok:true,...await action(runtime.memorySync,body)});
    }catch(e){return json(res,e.statusCode||500,{ok:false,code:e.code||'memory_sync_failed',error:e.code?e.message:'历史补读操作失败，请检查存储状态。'});}
  };
  const base='/api/memory-sync';
  router.get(base+'/config',handle((s,b)=>({config:s.config(b)})));
  router.post(base+'/config',handle(async(s,b)=>({config:await s.saveConfig(b)})));
  router.get(base+'/targets',handle(async(s,b)=>{const value=await s.targets(b);return {...value,items:value.items.filter(t=>!b.type||(b.type==='group'?t.chatType==='group':t.chatType==='private'))};}));
  router.get(base+'/status',handle((s,b)=>({status:s.status(b)})));
  router.post(base+'/history',handle((s,b)=>s.history(b)));
  router.post(base+'/sync',handle((s,b)=>s.sync(b)));
  router.post(base+'/cancel',handle((s,b)=>s.cancel(b)));
  // Launcher calls immediately before stopping/restarting the bridge. The
  // caller cannot nominate an account or forge a source-message batch here.
  router.post(base+'/stop',handle(s=>s.stopCurrent()));
  router.get(base+'/plan',handle((s,b)=>s.plan(b),true));
  router.post(base+'/batch',handle((s,b)=>s.batch(b),true));
  router.post(base+'/checkpoint',handle((s,b)=>s.checkpoint(b),true));
};
