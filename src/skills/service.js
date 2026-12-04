'use strict';
const { isSecretPlaceholder } = require('../infra/secretState');
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {SkillHubAdapter}=require('./skillhub');
const manifest=require('./manifest');
const skillhubCatalog=require('./skillhubCatalog');
const {ProviderRegistry,validateArguments}=require('./providerRegistry');
const managedCatalog=require('../analysis/catalog');
const {SkillDatasetStore}=require('./datasetStore');
const {readTargets,groupAllowed,accountRules,validStoredScope,accountIdValid,groupView,replaceGroupScope}=require('./targets');
const BASE='https://data-agent.lzzg365.com';
const copy=x=>JSON.parse(JSON.stringify(x));
function fault(code,message,statusCode=400){return Object.assign(new Error(message),{code,statusCode});}
function atomic(file,value){fs.mkdirSync(path.dirname(file),{recursive:true});const temp=file+'.tmp-'+crypto.randomUUID();try{fs.writeFileSync(temp,JSON.stringify(value,null,2),'utf8');fs.renameSync(temp,file);}finally{try{fs.unlinkSync(temp);}catch{}}}
function read(file,fallback){try{return JSON.parse(fs.readFileSync(file,'utf8').replace(/^\uFEFF/,''));}catch(e){if(e.code==='ENOENT')return fallback;throw fault('storage_failed','技能存储无法读取，请检查文件。',500);}}
function textSafe(value,max=1000){return String(value||'').replace(/(?:sk-[\w-]+|Bearer\s+\S+|(?:api[_-]?key|token|secret)\s*[:=]\s*[^\s,;]+)/gi,'[已隐藏]').slice(0,max);}
function validId(id){if(typeof id!=='string'||!/^[a-z0-9][a-z0-9-]{0,79}$/.test(id))throw fault('invalid_id','技能标识无效');return id;}
function requirements(id) {
  return id === manifest.ID ? ['SkillHub API Key','用户明确提供的起止日期'] : ['SkillHub API Key'];
}
function checkPackage(capability, instructions) {
  if (capability.providerId !== 'skillhub') return;
  const frontMatter = instructions.match(/^---\r?\n([\s\S]*?)\r?\n---/);
  const packageId = frontMatter?.[1].match(/^name:\s*([a-z0-9-]+)\s*$/m)?.[1];
  const words = new Set(instructions.match(/[A-Za-z0-9_]+/g));
  if ((packageId && packageId!==capability.skillId) || capability.tools.some(tool => !words.has(tool.function.name))) {
    throw fault('adapter_mismatch','技能说明与已核验工具适配器不一致。',409);
  }
}
class SkillService {
  constructor({root,config={},logger,adapter,python,getAccountId,datasetStore,providers=[]}={}){
    this.root=root;this.config=config;this.logger=logger;this.hasVerifiedAccountSource=typeof getAccountId==='function';this.getAccountId=getAccountId||(()=>String(this.config.wechat?.account||''));this.directory=path.join(config.paths?.dataDir||path.join(root,'data'),'skills');
    this.registryFile=path.join(this.directory,'registry.json');this.runsFile=path.join(this.directory,'runs.json');
    this.managedRoot=path.resolve(root,'assets','skills');
    this.providers=new ProviderRegistry();
    for(const provider of providers)this.providers.register(provider);
    this.adapter=adapter||new SkillHubAdapter({root,directory:this.directory,python});this.datasets=datasetStore||new SkillDatasetStore({root,directory:path.join(this.directory,'datasets'),python});this.inspections=new Map();this.running=new Map();this.queue=Promise.resolve();
  }
  startDatasetCleanup(){
    if(this.datasetCleanupTimer)return;
    this.datasetCleanupAbort=new AbortController();
    const sweep=()=>{if(this.datasetCleanupRunning)return;this.datasetCleanupRunning=this.datasets.cleanup({signal:this.datasetCleanupAbort.signal}).catch(()=>{this.logger?.warn?.('本地技能明细清理暂未完成，将在下次重试。');}).finally(()=>{this.datasetCleanupRunning=null;});};
    sweep();this.datasetCleanupTimer=setInterval(sweep,60*60*1000);this.datasetCleanupTimer.unref?.();
  }
  close(){clearInterval(this.datasetCleanupTimer);this.datasetCleanupTimer=null;this.datasetCleanupAbort?.abort();}
  _registry(){const r=read(this.registryFile,{schemaVersion:1,items:[]});if(r.schemaVersion!==1||!Array.isArray(r.items)||r.items.some(x=>!x||typeof x.id!=='string'||!/^[a-z0-9][a-z0-9-]{0,79}$/.test(x.id)||!Number.isInteger(x.revision)||!validStoredScope(x.scope))||new Set(r.items.map(x=>x.id)).size!==r.items.length)throw fault('storage_failed','技能注册文件格式不受支持。',500);return r;}
  _item(id){validId(id);const item=this._registry().items.find(x=>x.id===id);if(!item)throw fault('not_found','技能不存在',404);return item;}
  _serial(fn){const work=this.queue.then(fn);this.queue=work.catch(()=>{});return work;}
  _credential(id){return fs.existsSync(path.join(this.directory,'credentials',id+'.key'));}
  _summary(item){const runs=read(this.runsFile,[]);const last=runs.filter(x=>x.skillId===item.id).sort((a,b)=>b.startedAt.localeCompare(a.startedAt))[0];return {id:item.id,name:item.name,description:item.description,provider:item.provider,version:this._version(item.id)||item.version||null,enabled:item.enabled===true,configured:item.adapter==='skillhub'&&this._credential(item.id),revision:item.revision,scope:{...copy(item.scope),...groupView(item.scope),privateAccountIds:copy(item.scope.privateAccountIds||[]),accountGroups:copy(accountRules(item.scope))},ownerOnly:item.ownerOnly!==false,credentialConfigured:this._credential(item.id),lastRun:last?{runId:last.runId,status:last.status,startedAt:last.startedAt}:null};}
  _builtInSummary(item){return {id:item.id,name:item.name,description:item.description,provider:'内置',version:item.version,enabled:true,configured:true,builtIn:true,revision:0,scope:{private:false,privateAccountIds:[],groupMode:'off',groupAccountIds:[],groupTargets:[],groups:false,groupIds:[],accountGroups:{}},ownerOnly:true,credentialConfigured:false,lastRun:null};}
  _instructions(id){const file=path.join(this.directory,'packages',id,'SKILL.md');try{if(fs.lstatSync(file).isSymbolicLink()||fs.statSync(file).size>128*1024)throw Error();return fs.readFileSync(file,'utf8').replace(/^\uFEFF/,'');}catch{throw fault('package_invalid','技能说明文件缺失或无效。',409);}}
  _version(id){try{return fs.readFileSync(path.join(this.directory,'packages',id,'.skillhub-version'),'utf8').trim()||null;}catch{return null;}}
  async list({q='',state='all'}={}){if(!['all','enabled','disabled','needs_config'].includes(state))throw fault('invalid_filter','不支持的筛选状态');const needle=String(q).toLowerCase();const installed=this._registry().items.map(x=>this._summary(x));const installedIds=new Set(installed.map(x=>x.id));const builtIns=managedCatalog.catalog(this.managedRoot).filter(x=>!installedIds.has(x.id)).map(x=>this._builtInSummary(x));return [...builtIns,...installed].filter(x=>(!needle||(x.name+' '+x.description+' '+x.id).toLowerCase().includes(needle))&&(x.builtIn===true||state==='all'||state==='enabled'&&x.enabled||state==='disabled'&&!x.enabled||state==='needs_config'&&!x.configured));}
  async detail(id){
    const builtIn=managedCatalog.catalog(this.managedRoot).find(x=>x.id===id);
    if(builtIn)return {...this._builtInSummary(builtIn),instructions:textSafe(builtIn.content,128*1024),requirements:['由 Agent 按需加载','需要可用的数据 Skill'],tools:[]};
    const item=this._item(id);
    const capability=this.providers.resolve({providerId:item.provider||'skillhub',skillId:id});
    return {...this._summary(item),instructions:textSafe(this._instructions(id),128*1024),requirements:requirements(id),tools:capability.tools};
  }
  async inspect({sourceType,source,baseUrl}={}){
    if(typeof source!=='string'||source.length>32768)throw fault('invalid_source','请输入受支持的技能来源');
    if(baseUrl&&baseUrl.replace(/\/$/,'')!==BASE)throw fault('unsupported_source','目前仅支持已核验的 HTTPS SkillHub 来源',409);
    let id,localPath=null,digest=null;
    if(sourceType==='skillhub'){
      if(/^https?:/i.test(source)){let u;try{u=new URL(source);}catch{throw fault('invalid_source','来源地址无效');}if(u.origin!==BASE||u.username||u.password||u.search||u.hash)throw fault('unsupported_source','不支持该来源地址',409);id=u.pathname.match(/^\/skillhub\/skills\/([a-z0-9-]+)\/?$/)?.[1];}else id=source.trim();
    }else if(sourceType==='instructions'){
      // Extract only a declared install identifier. Never execute or retain pasted commands/keys.
      const urls=source.match(/https?:\/\/[^\s'";]+/g)||[];
      if(urls.some(x=>{try{return new URL(x).origin!==BASE;}catch{return true;}}))throw fault('unsupported_source','安装说明包含未支持的外部来源',409);
      const ids=[...source.matchAll(/\bskillhub\s+install\s+([a-z0-9][a-z0-9-]{0,79})(?=\s|$|[;])/g)].map(x=>x[1]);
      if(new Set(ids).size!==1)throw fault('unsupported_source','请提供单个 skillhub install 技能标识；不会执行粘贴脚本。',409);id=ids[0];
    }else if(sourceType==='local'){
      localPath=path.resolve(source);let raw,md;
      try{const files=['manifest.json','SKILL.md'].map(n=>path.join(localPath,n));if(fs.lstatSync(localPath).isSymbolicLink()||files.some(f=>fs.lstatSync(f).isSymbolicLink()||fs.statSync(f).size>128*1024))throw Error();raw=fs.readFileSync(files[0],'utf8');md=fs.readFileSync(files[1],'utf8');const m=JSON.parse(raw.replace(/^\uFEFF/,''));if(m.adapter!=='skillhub'||m.provider!=='skillhub'||m.baseUrl!==BASE)throw Error();id=m.id;digest=crypto.createHash('sha256').update(raw+'\0'+md).digest('hex');}catch{throw fault('unsupported_source','本地包须为含 SKILL.md、manifest.json 的普通文件夹；manifest 必须声明受支持的 skillhub adapter/provider/baseUrl/id。',409);}
    }else throw fault('unsupported_source','不支持的技能来源类型',409);
    validId(id);
    if(!this.providers.get('skillhub')?.skills.some(skill=>skill.skillId===id))throw fault('adapter_missing','这个技能尚无已注册工具适配器，不能安装运行。',409);
    const inspectionId=crypto.randomUUID();const skill={id,name:id,description:'待填写凭据后读取技能说明',provider:'skillhub',version:null};
    if(this.inspections.size>100)this.inspections.delete(this.inspections.keys().next().value);
    this.inspections.set(inspectionId,{...skill,sourceType,localPath,digest,expires:Date.now()+10*60*1000});
    return {inspectionId,skill,requirements:requirements(id),warnings:['尚未验证远程包；安装时使用凭据读取真实技能说明。','安装后默认停用；仅已验证主人可调用。','本地包仅支持已注册的 SkillHub 适配器；不执行任意脚本。']};
  }
  async install({inspectionId,apiKey}={}){return this._serial(async()=>{
    const check=this.inspections.get(inspectionId);if(!check||check.expires<Date.now())throw fault('inspection_expired','检查已过期，请重新检查来源。',409);
    const registry=this._registry();if(registry.items.some(x=>x.id===check.id))throw fault('already_installed','技能已安装，请在配置中修改。',409);
    if(typeof apiKey!=='string'||!apiKey.trim())throw fault('credential_required','请配置 SkillHub API Key');
    if(isSecretPlaceholder(apiKey))throw fault('invalid_credential','密钥占位符不能保存，请填写新 API Key。');
    if(check.localPath){const recheck=await this.inspect({sourceType:'local',source:check.localPath});const newCheck=this.inspections.get(recheck.inspectionId);this.inspections.delete(recheck.inspectionId);if(newCheck.digest!==check.digest)throw fault('inspection_changed','本地包已改变，请重新检查。',409);}
    let result=await this.adapter.call('save-key',{skillId:check.id,apiKey});if(!result.ok)throw fault(result.error?.code||'credential_failed',result.error?.message||'凭据保存失败',409);
    try{
      result=await this.adapter.call(check.localPath?'local':'install',{skillId:check.id,...(check.localPath?{source:check.localPath}:{})});this._requireAdapter(result);
      result=await this.adapter.call('list',{skillId:check.id});this._requireAdapter(result);if(!result.installed)throw fault('install_failed','CLI 尚未确认安装完成',502);
      const instructions=this._instructions(check.id);
      checkPackage(this.providers.resolve({skillId:check.id}),instructions);
      const item={id:check.id,name:textSafe(instructions.match(/^#\s+(.+)$/m)?.[1]||check.id,100),description:textSafe(instructions.match(/^description:\s*(.+)$/m)?.[1]||'',1000),provider:'skillhub',adapter:'skillhub',version:this._version(check.id),enabled:false,ownerOnly:true,revision:1,scope:{private:true,privateAccountIds:[],groupMode:"off",groupAccountIds:[],groupTargets:[]}};
      registry.items.push(item);atomic(this.registryFile,registry);this.inspections.delete(inspectionId);return this.detail(item.id);
    }catch(error){await this.adapter.call('delete-key',{skillId:check.id});throw error;}
  });}
  _requireAdapter(result){if(!result?.ok)throw fault(result?.error?.code||'upstream_failed',textSafe(result?.error?.message||'技能服务调用失败'),result?.error?.code==='timeout'?504:502);}
  async configure({id,revision,patch}={}){return this._serial(async()=>{
    const registry=this._registry(),item=registry.items.find(x=>x.id===validId(id));if(!item)throw fault('not_found','技能不存在',404);if(revision!==item.revision)throw fault('revision_conflict','配置已变化，请重新读取后保存。',409);
    if(!patch||typeof patch!=='object'||Array.isArray(patch)||Object.keys(patch).some(k=>!['enabled','scope','ownerOnly','apiKey'].includes(k)))throw fault('invalid_patch','配置字段不支持');
    const next=copy(item);
    for(const k of ['enabled','ownerOnly'])if(k in patch){if(typeof patch[k]!=='boolean')throw fault('invalid_patch','开关须为布尔值');next[k]=patch[k];}
    if ('scope' in patch) {
      const scope = patch.scope;
      if (!scope || typeof scope !== 'object' || Array.isArray(scope) || Object.keys(scope).some(key => !['private', 'privateAccountIds', 'groupMode', 'groupAccountIds', 'groupTargets'].includes(key))) throw fault('invalid_scope', '请使用按微信账号保存的群聊范围；旧群聊字段不能继续授权。');
      if ('private' in scope) {
        if (typeof scope.private !== 'boolean') throw fault('invalid_scope', '私聊开关须为布尔值');
        next.scope.private = scope.private;
      }
      if ('privateAccountIds' in scope) {
        const ids = scope.privateAccountIds;
        if (!Array.isArray(ids) || ids.length > 200 || ids.some(value => !accountIdValid(value))) throw fault('invalid_scope', '请选择有效的私聊微信账号');
        const oldIds = item.scope.privateAccountIds || [];
        for (const accountId of ids) if (!oldIds.includes(accountId)) this._targets({skill:item,accountId});
        next.scope.privateAccountIds = [...new Set(ids)];
      }
      if (('private' in scope || 'privateAccountIds' in scope) && next.scope.private && !next.scope.privateAccountIds?.length) throw fault('private_accounts_required','请选择允许私聊调用的微信账号。');
      if (['groupMode','groupAccountIds','groupTargets'].some(key=>key in scope)) Object.assign(next.scope,replaceGroupScope(item.scope,scope,this._targets({skill:item})));
    }
    if('apiKey'in patch && typeof patch.apiKey!=='string')throw fault('invalid_patch','凭据须为文本');
    if(isSecretPlaceholder(patch.apiKey))throw fault('invalid_credential','密钥占位符不能保存，请填写新 API Key。');
    if(next.enabled&&!this._credential(id)&&!patch.apiKey?.trim())throw fault('credential_required','请先配置凭据',409);
    if(patch.apiKey?.trim())this._requireAdapter(await this.adapter.call('save-key',{skillId:id,apiKey:patch.apiKey}));
    next.revision++;registry.items[registry.items.indexOf(item)]=next;atomic(this.registryFile,registry);if(!next.enabled||'scope'in patch||'ownerOnly'in patch)this._abort(id);return this.detail(id);
  });}
  _abort(id){for(const run of this.running.values())if(run.skillId===id)run.controller.abort();}
  async remove({id,revision}={}){return this._serial(async()=>{const registry=this._registry();const item=registry.items.find(x=>x.id===validId(id));if(!item)throw fault('not_found','技能不存在',404);if(item.revision!==revision)throw fault('revision_conflict','配置已变化，请重新读取。',409);this._abort(id);item.enabled=false;item.revision++;atomic(this.registryFile,registry);this._requireAdapter(await this.adapter.call('delete-key',{skillId:id}));const packagePath=path.join(this.directory,'packages',id);if(fs.existsSync(packagePath)){if(fs.lstatSync(packagePath).isSymbolicLink())fs.unlinkSync(packagePath);else fs.rmSync(packagePath,{recursive:true,force:true});}registry.items=registry.items.filter(x=>x.id!==id);atomic(this.registryFile,registry);return {id,removed:true};});}
  _authorized(item,context){if(context?.origin==='desktop-test'&&context.desktopTest===true)return true;const scheduled=context?.origin==='schedule'&&this.scheduleAuthority?.({...context,requestedSkillId:item.id})===true;if(!item.enabled||(!scheduled&&context?.origin!=='message')||!context.accountId||!context.senderId||!context.chatId)return false;if(!this.hasVerifiedAccountSource||!this.getAccountId()||String(context.accountId)!==String(this.getAccountId()))return false;if(item.ownerOnly!==false&&!scheduled&&context.verifiedOwner!==true)return false;if(context.chatType==='private')return item.scope.private===true&&Array.isArray(item.scope.privateAccountIds)&&item.scope.privateAccountIds.includes(context.accountId);if(context.chatType==='group')return groupAllowed(item.scope,context.accountId,context.chatId);return false;}
  _targets({skill,accountId='',q=''}={}) {
    return readTargets({config:{...this.config,root:this.root,paths:{...this.config.paths,dataDir:path.dirname(this.directory)}},liveAccountId:this.hasVerifiedAccountSource?this.getAccountId():'',skill,accountId,q});
  }
  async targets({skillId,accountId='',q=''}={}) {
    return this._targets({skill:skillId?this._item(skillId):undefined,accountId,q});
  }
  async listForMessage(context){return this._registry().items.filter(x=>this._authorized(x,context)&&this._credential(x.id)).map(x=>this._summary(x));}
  async getExecutable(id,context){
    const item=this._item(id);
    if(!this._authorized(item,context))throw fault('scope_denied','当前身份或会话不可调用此技能。',403);
    if(!this._credential(id))throw fault('credential_required','技能尚未配置凭据',409);
    const capability=this.providers.resolve({providerId:item.provider||'skillhub',skillId:id});
    const instructions=this._instructions(id);
    checkPackage(capability,instructions);
    return {id,name:item.name,description:item.description,revision:item.revision,version:this._version(id)||item.version,instructions,datasetContract:capability.datasetContract,tools:capability.tools,providerId:capability.providerId};
  }
  async executeTool({skillId,toolName,arguments:args,question,context,signal,runId}={}){
    let executable;try{executable=await this.getExecutable(skillId,context);}catch(e){return {ok:false,status:'failed',error:{code:e.code||'scope_denied',message:e.message,retryable:false}};}
    const declared=executable.tools.find(tool=>tool?.function?.name===toolName);if(!declared)return {ok:false,status:'failed',error:{code:'tool_not_allowed',message:'Provider未声明此工具',retryable:false}};
    const schema=declared.function.parameters;
    let invalid;
    if(skillId===manifest.ID && toolName==='forbidden_detail'){
      invalid=manifest.validate(args);
    }else{
      const question=executable.providerId==='skillhub' && skillhubCatalog.skills.some(skill=>skill.skillId===skillId)
        && skillhubCatalog.requiredInput(skillId,schema,args,toolName);
      if(question)invalid={code:'needs_input',message:question};
      else if(!validateArguments(schema,args))invalid={code:'invalid_arguments',message:'工具参数不符合Provider声明'};
    }
    if(invalid)return {ok:false,status:invalid.code==='needs_input'?'needs_input':'failed',question:invalid.message,error:{...invalid,retryable:false}};
    const controller=new AbortController();const abort=()=>controller.abort();signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)controller.abort();const key=crypto.randomUUID();this.running.set(key,{skillId,controller});
    try{
      let result=await this.adapter.call('sync',{skillId},controller.signal);if(!result.ok)return result;
      // Never send stale model parameters after a version change. Runner must reread instructions first.
      const version=this._version(skillId)||result.version||executable.version;
      if(version!==executable.version)return {ok:false,status:'updated',version,error:{code:'skill_updated',message:'技能说明已更新，请重新读取后执行。',retryable:false}};
      await this.getExecutable(skillId,context);if(controller.signal.aborted)return {ok:false,status:'failed',error:{code:'cancelled',message:'技能调用已取消',retryable:false}};
      result=await this.adapter.call('run',{skillId,toolName,arguments:args,question:String(question||context?.query||'').slice(0,10000)},controller.signal);
      if(controller.signal.aborted)throw fault('cancelled','技能调用已取消',409);
      await this.getExecutable(skillId,context);
      return result;
    }catch(e){return {ok:false,status:'failed',error:{code:e.code||'execution_failed',message:textSafe(e.code?e.message:'技能执行失败'),retryable:false}};}finally{this.running.delete(key);signal?.removeEventListener('abort',abort);}
  }
  async recordRun(record){return this._serial(async()=>{const items=read(this.runsFile,[]);const startedAt=Number.isFinite(Date.parse(record.startedAt))?new Date(record.startedAt).toISOString():new Date().toISOString();const finishedAt=Number.isFinite(Date.parse(record.finishedAt))?new Date(record.finishedAt).toISOString():new Date().toISOString();const item={runId:String(record.runId||crypto.randomUUID()).slice(0,80),skillId:validId(record.skillId),skillName:textSafe(record.skillName||'',100),version:textSafe(record.version||this._version(record.skillId)||'',80)||null,trigger:record.trigger==='schedule'?'schedule':record.trigger==='desktop-test'||record.origin==='desktop-test'?'desktop-test':'message',chatType:['group','private'].includes(record.chatType)?record.chatType:'desktop',status:['success','needs_input','failed','cancelled','updated'].includes(record.status)?record.status:'failed',startedAt,finishedAt,toolCalls:Math.max(0,Math.min(10000,Number(record.toolCalls)||0)),errorCode:textSafe(record.errorCode||record.error?.code||'',80)||null};if(record.coverage&&typeof record.coverage==='object'){const c=record.coverage;item.coverage={complete:c.complete===true,partialReason:['page_limit','row_limit','byte_limit','time_limit','page_failed','source_changed','invalid_page','nonzero_offset','unknown_pagination','unknown_total'].includes(c.partialReason)?c.partialReason:null,offsetStart:Math.max(0,Number(c.offsetStart)||0),nextOffset:Math.max(0,Number(c.nextOffset)||0),pages:Math.max(0,Math.min(1000000,Number(c.pages)||0)),fetchedRows:Math.max(0,Math.min(Number.MAX_SAFE_INTEGER,Number(c.fetchedRows)||0)),sourceTotal:Number.isSafeInteger(c.sourceTotal)&&c.sourceTotal>=0?c.sourceTotal:null,sourceTotalChanged:c.sourceTotalChanged===true,hasMore:typeof c.hasMore==='boolean'?c.hasMore:null,snapshot:false};}const kept=items.filter(x=>x.runId!==item.runId);kept.push(item);atomic(this.runsFile,kept.sort((a,b)=>b.startedAt.localeCompare(a.startedAt)||b.runId.localeCompare(a.runId)).slice(0,500));});}
  async runs({skillId,limit=50,before}={}){limit=Number(limit);if(!Number.isInteger(limit)||limit<1||limit>100)throw fault('invalid_limit','记录数量应为1至100');let items=read(this.runsFile,[]).filter(x=>!skillId||x.skillId===skillId).sort((a,b)=>b.startedAt.localeCompare(a.startedAt)||b.runId.localeCompare(a.runId));if(before){let cursor;try{cursor=JSON.parse(Buffer.from(before,'base64url').toString());if(typeof cursor.at!=='string'||typeof cursor.id!=='string')throw Error();}catch{throw fault('invalid_cursor','分页游标无效');}items=items.filter(x=>x.startedAt<cursor.at||x.startedAt===cursor.at&&x.runId<cursor.id);}const page=items.slice(0,limit);const last=page.at(-1);return {items:copy(page),nextCursor:items.length>limit?Buffer.from(JSON.stringify({at:last.startedAt,id:last.runId})).toString('base64url'):null};}
}
module.exports={SkillService,fault,textSafe};
