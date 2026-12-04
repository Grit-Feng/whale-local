'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const {expandSourceIds}=require('../memory/sourceIds');
const { accountIdValid, groupIdValid } = require('../skills/targets');
const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
const fault = (code, message, statusCode = 400) => Object.assign(new Error(message), { code, statusCode });
const iso = value => Number.isFinite(value) && value >= 0 ? new Date(value).toISOString() : null;
const targetKey = value => JSON.stringify([value.chatType, value.chatId]);
function instant(value) {
  if(typeof value!=='string')return NaN;
  const m=value.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,7})?)?(Z|[+-]\d{2}:\d{2})$/);
  if(!m||Number(m[2])<1||Number(m[2])>12||Number(m[3])<1||Number(m[3])>new Date(Date.UTC(Number(m[1]),Number(m[2]),0)).getUTCDate()||Number(m[4])>23||Number(m[5])>59||Number(m[6]||0)>59)return NaN;
  return Date.parse(value);
}
function validTarget(x) { return x && ['private','group'].includes(x.chatType) && typeof x.chatId === 'string' && /^[^\s\\/:\x00-\x1f]{1,160}$/.test(x.chatId) && (x.chatType === 'group') === groupIdValid(x.chatId); }
function cursorKey(c) {
  if (!c || typeof c.seq!=='string' || typeof c.id!=='string' || !/^-?\d{1,30}$/.test(c.seq) || !/^-?\d{1,30}$/.test(c.id) || typeof c.shard !== 'string' || !c.shard || c.shard.length > 180) throw fault('invalid_cursor','补读游标无效');
  return [BigInt(c.seq), c.shard, BigInt(c.id)];
}
function compare(a, b) { const x = cursorKey(a), y = cursorKey(b); for (let i=0;i<3;i++) { if (x[i] < y[i]) return -1; if (x[i] > y[i]) return 1; } return 0; }
function sourceKey(accountId, chatId, row) { return hash([accountId, chatId, row.shard, row.id, row.seq]); }
function atomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp-' + crypto.randomUUID();
  let fd;
  try { fd = fs.openSync(tmp, 'wx', 0o600); fs.writeFileSync(fd, JSON.stringify(value)); fs.fsyncSync(fd); fs.closeSync(fd); fd = undefined; fs.renameSync(tmp,file); }
  finally { if (fd !== undefined) fs.closeSync(fd); try { fs.unlinkSync(tmp); } catch {} }
}
function read(file) { try { return JSON.parse(fs.readFileSync(file,'utf8')); } catch(e) { if(e.code==='ENOENT') return null; throw fault('memory_storage_failed','历史补读文件损坏或无法读取。',500); } }

class MemorySyncService {
  constructor({ root, config, targets, now = Date.now, getAccountId = null, startedAt } = {}) {
    this.directory = path.join(config?.paths?.dataDir || path.join(root,'data'), 'memory-sync');
    this.targetProvider = targets; this.now = now; this.getAccountId=getAccountId; this.startedAt = Number.isSafeInteger(startedAt)&&startedAt>0?startedAt:now(); this.active = new Map(); this.recordCache = new Map();
  }
  _dir(accountId) { if (!accountIdValid(accountId)) throw fault('invalid_account','请选择微信账号'); return path.join(this.directory,hash(accountId)); }
  _read(accountId) {
    const value = read(path.join(this._dir(accountId),'state.json'));
    if (!value) return {version:1,accountId,revision:0,targets:[],epochs:{},firstStartedAt:0,lastStopAt:0,lastCheckpointAt:0,session:null,jobs:[]};
    if (value.version!==1 || value.accountId!==accountId || !Number.isInteger(value.revision) || !Array.isArray(value.targets) || value.targets.some(t=>!validTarget(t)||!Number.isSafeInteger(t.selectedAt)) || !Array.isArray(value.jobs) || value.jobs.some(j=>!j.id||!Array.isArray(j.tasks))) throw fault('memory_storage_failed','历史补读状态格式损坏。',500);
    if(value.epochs===undefined)value.epochs={};
    if(!value.epochs||Array.isArray(value.epochs)||typeof value.epochs!=='object'||Object.values(value.epochs).some(n=>!Number.isSafeInteger(n)||n<0))throw fault('memory_storage_failed','历史来源版本损坏。',500);
    return value;
  }
  _write(state) { atomic(path.join(this._dir(state.accountId),'state.json'),state); }
  _mutate(accountId, action) {
    const dir=this._dir(accountId); fs.mkdirSync(dir,{recursive:true}); const lock=path.join(dir,'.lock'); let fd;
    try { fd=fs.openSync(lock,'wx',0o600); fs.writeFileSync(fd,String(process.pid)); }
    catch(e) {
      if(e.code!=='EEXIST') throw e;
      const pid=Number(fs.readFileSync(lock,'utf8')); let stale=false;
      if(Number.isInteger(pid)&&pid>0)try{process.kill(pid,0);}catch(ex){stale=ex.code==='ESRCH';}
      if(stale){fs.unlinkSync(lock);return this._mutate(accountId,action);}
      throw fault('memory_busy','补读状态正在保存，请稍后重试。',409);
    }
    try { const state=this._read(accountId), result=action(state); this._write(state); return clone(result); }
    finally {fs.closeSync(fd);fs.unlinkSync(lock);}
  }
  config({accountId}) { const s=this._read(accountId); return {accountId,revision:s.revision,targets:s.targets.map(({chatId,chatType,name})=>({chatId,chatType,name}))}; }
  async targets(query={}) { return this.targetProvider(query); }
  async _targets(accountId, values, previous=[]) {
    if(!Array.isArray(values)||values.length>1000||values.some(x=>!validTarget(x))||new Set(values.map(targetKey)).size!==values.length)throw fault('invalid_targets','请选择有效且不重复的会话');
    const old=new Map(previous.map(t=>[targetKey(t),t]));
    let catalog; if(values.some(t=>!old.has(targetKey(t)))) catalog=await this.targets({accountId,q:''});
    return values.map(t=>{
      const known=catalog?.items.find(x=>(x.chatId||x.id)===t.chatId&&x.chatType===t.chatType);
      const saved=old.get(targetKey(t)); if(!known&&!saved)throw fault('unknown_target','会话不在该微信账号的目录中。',409);
      return {chatId:t.chatId,chatType:t.chatType,name:known?.name||known?.label||saved?.name||t.chatId,selectedAt:saved?.selectedAt??this.now()};
    });
  }
  async saveConfig({accountId,revision,targets}) {
    const before=this._read(accountId); const normalized=await this._targets(accountId,targets,before.targets);
    return this._mutate(accountId,s=>{
      if(s.revision!==revision)throw fault('revision_conflict','补读范围已变化，请刷新后保存。',409);
      s.targets=normalized;s.revision++;
      const allowed=new Set(normalized.map(targetKey));
      for(const job of s.jobs)if(!this._accountJob(job,accountId)&&['pending','running','failed'].includes(job.status)) { for(const t of job.tasks)if(!allowed.has(targetKey(t)))t.cancelled=true; if(job.tasks.every(t=>t.done||t.cancelled))job.status='cancelled'; }
      return {accountId,revision:s.revision,targets:normalized.map(({selectedAt,...t})=>t)};
    });
  }
  _quickBounds(s) {
    const session=s.session, active=this.active.get(s.accountId);
    const identityReady=this.getAccountId?this.getAccountId()===s.accountId:active?.instanceId===session?.instanceId;
    if(!identityReady||!session||session.startedAt!==this.startedAt||s.lastStopAt>=session.loginAt)return {quickAvailable:false,gapFrom:null,loginAt:null,quickReason:'请先连接所选微信账号。'};
    if(!Number.isSafeInteger(session.gapFrom)||!Number.isSafeInteger(session.loginAt)||session.gapFrom>=session.loginAt)return {quickAvailable:false,gapFrom:null,loginAt:iso(session.loginAt),quickReason:'首次同步请展开高级设置，选择时间范围。'};
    return {quickAvailable:true,gapFrom:iso(session.gapFrom),loginAt:iso(session.loginAt),quickReason:session.gapSource==='checkpoint'?'上次未正常结束，将从最后检查点重叠补读并自动去重。':'同步上次结束至本次连接确认之间的记录。'};
  }
  async sync(input) {
    if(input?.selection==='account')return this._syncAccount(input);
    if(!input||typeof input!=='object'||Array.isArray(input)||Object.keys(input).some(k=>!['accountId','revision','chatType','targets','mode','from','to'].includes(k)))throw fault('invalid_sync','同步参数无效');
    const {accountId,revision,chatType,targets,mode,from,to}=input;
    if(!['private','group'].includes(chatType)||!['range','all','quick'].includes(mode)||!Number.isInteger(revision)||!Array.isArray(targets)||!targets.length||targets.some(t=>!t||typeof t!=='object'||Array.isArray(t)||Object.keys(t).some(k=>k!=='chatId')||!validTarget({chatId:t.chatId,chatType})))throw fault('invalid_sync','请选择账号、场景及有效会话');
    const requestNow=this.now();let lower,upper;
    if(mode==='range'){
      if(typeof from!=='string'||typeof to!=='string')throw fault('invalid_range','请选择同步时间范围');
      lower=instant(from);upper=instant(to);
      if(!Number.isSafeInteger(lower)||!Number.isSafeInteger(upper)||lower<0||upper<=lower||upper>requestNow)throw fault('invalid_range','同步时间范围无效或晚于当前时间');
    }else if(from!==undefined||to!==undefined)throw fault('invalid_sync','全部记录和快速同步不接受客户端时间边界');
    if(mode==='all'){lower=0;upper=requestNow;}
    const before=this._read(accountId),normalized=await this._targets(accountId,targets.map(t=>({chatId:t.chatId,chatType})),before.targets);
    return this._mutate(accountId,s=>{
      if(mode==='quick'){
        const bounds=this._quickBounds(s);
        if(!bounds.quickAvailable)throw fault('quick_not_available',bounds.quickReason,409);
        lower=s.session.gapFrom;upper=s.session.loginAt;
      }
      const signature=hash([mode,lower,upper,normalized.map(t=>[t.chatType,t.chatId,s.epochs[targetKey(t)]||0]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)))]);
      const existing=mode==='quick'?s.jobs.find(j=>j.syncKey===signature&&j.tasks.every(t=>!t.cancelled)):null;
      const selectedKeys=normalized.map(targetKey).sort(),scopeKeys=s.targets.filter(t=>t.chatType===chatType).map(targetKey).sort();
      if(s.revision!==revision)throw fault('revision_conflict','同步范围已变化，请刷新后重试。',409);
      if(existing&&JSON.stringify(selectedKeys)===JSON.stringify(scopeKeys)){
        if(['failed','cancelled'].includes(existing.status)){existing.status='pending';existing.errorCode='';}
        return {config:this._config(s),job:this._publicJob(existing),reused:true};
      }
      // Selection and job are committed together. The other scene is retained.
      s.targets=[...s.targets.filter(t=>t.chatType!==chatType),...normalized];s.revision++;
      const allowed=new Set(s.targets.map(targetKey));
      for(const j of s.jobs)if(!this._accountJob(j,accountId)&&['pending','running','failed'].includes(j.status)){for(const t of j.tasks)if(!allowed.has(targetKey(t)))t.cancelled=true;if(j.tasks.every(t=>t.done||t.cancelled))j.status='cancelled';}
      const job=this._job('history',normalized,lower,upper,s.epochs);job.mode=mode;job.syncKey=signature;job.requestRevision=revision;s.jobs.push(job);
      return {config:this._config(s),job:this._publicJob(job),reused:false};
    });
  }
  _accountJob(job,accountId) {
    const a=job?.authorization;
    return job?.selection==='account'&&a?.version===1&&a.kind==='account-directory'&&a.accountId===accountId&&a.fromMs===job.from&&a.untilMs===job.to&&a.targetsHash===hash(job.tasks.map(t=>[t.chatType,t.chatId,t.epoch||0]).sort((x,y)=>JSON.stringify(x).localeCompare(JSON.stringify(y))));
  }
  _defaultBounds(s,requestNow) {
    const session=s.session,active=this.active.get(s.accountId);
    const identityReady=this.getAccountId?this.getAccountId()===s.accountId:active?.instanceId===session?.instanceId;
    if(!identityReady||!session||session.startedAt!==this.startedAt||!Number.isSafeInteger(session.loginAt)||session.loginAt>requestNow||s.lastStopAt>=session.loginAt)throw fault('quick_not_available','请先连接所选微信账号。',409);
    const initial=session.firstConnection===true||(session.firstConnection===undefined&&s.firstStartedAt===session.startedAt&&Array.isArray(session.retired)&&session.retired.length===0);
    if(session.gapFrom===null&&!initial||session.gapFrom===undefined)throw fault('memory_storage_failed','历史同步边界缺失，请检查本机同步状态。',500);
    const from=session.gapFrom===null?0:session.gapFrom;
    if(!Number.isSafeInteger(from)||from<0||from>=requestNow)throw fault('sync_boundary_invalid','同步时间范围暂不可用，请稍后重试。',409);
    return {from,to:requestNow,instanceId:session.instanceId,loginAt:session.loginAt};
  }
  async _syncAccount(input) {
    if(!input||Array.isArray(input)||Object.keys(input).some(k=>!['accountId','revision','selection','mode'].includes(k))||input.mode!=='quick'||!Number.isInteger(input.revision))throw fault('invalid_sync','默认同步只接受账号和快速同步模式；筛选请使用高级设置。');
    const {accountId,revision}=input,requestNow=this.now(),before=this._read(accountId),bounds=this._defaultBounds(before,requestNow);
    if(before.revision!==revision)throw fault('revision_conflict','同步配置已变化，请刷新后重试。',409);
    // Resolve the reliable same-account directory exactly once. This is a
    // snapshot of known cached chats, never a claim that all live chats were scanned.
    const catalog=await this.targets({accountId,q:''});
    if(!catalog||catalog.available!==true||catalog.selectedAccountId!==accountId||!Array.isArray(catalog.accounts)||!catalog.accounts.some(a=>a.id===accountId)||!Array.isArray(catalog.items)||['error','missing','mismatch'].includes(catalog.cacheStatus))throw fault('directory_unavailable','该微信账号的会话目录尚不可用，请先连接并更新目录。',409);
    const selected=new Map();
    for(const item of catalog.items){
      const t={chatId:item.chatId||item.id,chatType:item.chatType};
      if(item.accountId!==accountId||!validTarget(t))throw fault('directory_invalid','会话目录账号或标识不一致，无法开始账号同步。',409);
      selected.set(targetKey(t),{...t,name:String(item.label||item.name||t.chatId).slice(0,200),selectedAt:this.now()});
    }
    if(!selected.size)throw fault('directory_empty','该账号目录中没有可同步的会话。',409);
    if(selected.size>10000)throw fault('directory_too_large','该账号会话过多，请在高级设置中选择需要同步的会话。',409);
    const normalized=[...selected.values()];
    return this._mutate(accountId,s=>{
      if(s.revision!==revision)throw fault('revision_conflict','同步配置已变化，请刷新后重试。',409);
      const current=this._defaultBounds(s,requestNow);
      // Directory resolution may have awaited I/O; do not silently transfer a
      // click to a newer login window while it was in flight.
      if(current.from!==bounds.from||current.loginAt!==bounds.loginAt||current.instanceId!==bounds.instanceId)throw fault('connection_changed','微信连接已变化，请重新点击同步。',409);
      const {from,to}=bounds;
      const targetsHash=hash(normalized.map(t=>[t.chatType,t.chatId,s.epochs[targetKey(t)]||0]).sort((x,y)=>JSON.stringify(x).localeCompare(JSON.stringify(y))));
      const signature=hash(['account',accountId,'quick',from,to,targetsHash]);
      const previous=s.jobs.find(j=>this._accountJob(j,accountId)&&j.authorization.targetsHash===targetsHash&&j.tasks.every(t=>!t.cancelled)&&(['pending','running','failed','cancelled'].includes(j.status)||j.status==='completed'&&j.to>=to&&j.from<=from));
      if(previous){if(['failed','cancelled'].includes(previous.status)){previous.status='pending';previous.errorCode='';}return {config:this._config(s),job:this._publicJob(previous),reused:true};}
      const job=this._job('history',normalized,from,to,s.epochs);
      job.mode='quick';job.selection='account';job.syncKey=signature;
      job.authorization={version:1,kind:'account-directory',accountId,fromMs:from,untilMs:to,targetsHash,directoryUpdatedAt:Number(catalog.updatedAt)||0};
      s.jobs.push(job);
      return {config:this._config(s),job:this._publicJob(job),reused:false};
    });
  }
  _config(s) {return {accountId:s.accountId,revision:s.revision,targets:s.targets.map(({chatId,chatType,name})=>({chatId,chatType,name}))};}
  _job(kind, targets, from, to, epochs={}) {
    return {id:crypto.randomUUID(),kind,status:'pending',from,to,readCount:0,storedCount:0,errorCode:'',tasks:targets.map(t=>({...t,epoch:epochs[targetKey(t)]||0,fromMs:kind==='startup'?Math.max(from,t.selectedAt):from,untilMs:to,cursor:null,done:false,cancelled:false}))};
  }
  async history({accountId,revision,targets,from,to,confirm}) {
    const lower=Date.parse(from),upper=Date.parse(to), now=this.now();
    if(confirm!==true||!Number.isSafeInteger(lower)||!Number.isSafeInteger(upper)||lower<0||upper<=lower||upper>now)throw fault('history_confirmation_required','请选择历史时间范围并明确确认读取。');
    const s=this._read(accountId); if(!targets?.length)throw fault('invalid_targets','请选择历史读取会话');
    // History is separately consented, but restricted to the saved current scope.
    if(targets.some(t=>!s.targets.some(o=>targetKey(o)===targetKey(t))))throw fault('target_not_selected','请先将会话加入补读范围。',409);
    const selected=await this._targets(accountId,targets,s.targets);
    return this._mutate(accountId,state=>{if(state.revision!==revision)throw fault('revision_conflict','补读范围已变化。',409);const job=this._job('history',selected,lower,upper,state.epochs);state.jobs.push(job);return {job:this._publicJob(job)};});
  }
  _publicJob(j) {return {id:j.id,kind:j.kind,...(j.mode?{mode:j.mode}:{}),...(j.selection==='account'?{selection:'account'}:{}),status:j.status,from:iso(j.from),to:iso(j.to),targets:j.tasks.map(({chatId,chatType,name})=>({chatId,chatType,name})),readCount:j.readCount,storedCount:j.storedCount,errorCode:j.errorCode};}
  status({accountId}) {
    const s=this._read(accountId);
    return {accountId,configured:!!s.targets.length,firstRun:!s.firstStartedAt,sessionStartedAt:iso(s.session?.startedAt),lastStopAt:s.lastStopAt?iso(s.lastStopAt):null,lastCheckpointAt:s.lastCheckpointAt?iso(s.lastCheckpointAt):null,...this._quickBounds(s),jobs:s.jobs.map(j=>this._publicJob(j)),message:s.targets.length||s.jobs.some(j=>this._accountJob(j,accountId))?'历史只恢复所选会话的上下文，不补发旧消息。':'尚未选择补读会话，不读取历史。'};
  }
  cancel({accountId,jobId}) { return this._mutate(accountId,s=>{const job=s.jobs.find(j=>j.id===jobId);if(!job)throw fault('not_found','补读任务不存在',404);if(!['completed','cancelled'].includes(job.status))job.status='cancelled';return {job:this._publicJob(job)};}); }
  plan({accountId,instanceId}) {
    if(typeof instanceId!=='string'||!/^[-\w]{1,100}$/.test(instanceId))throw fault('invalid_instance','桥接实例无效');
    // Session upper is received once and bounded by server time; subsequent
    // requests cannot enlarge it. Old or foreign instances cannot write batches.
    const now=this.now(), start=this.startedAt;
    return this._mutate(accountId,s=>{
      if(!s.session||s.session.startedAt!==start){
        const first=!s.firstStartedAt;
        const lower=Math.max(s.firstStartedAt,s.lastStopAt||(s.lastCheckpointAt? s.lastCheckpointAt-30000:start));
        const gapFrom=first?null:(s.lastStopAt||s.lastCheckpointAt?lower:null),gapSource=s.lastStopAt?'stop':'checkpoint';
        if(first)s.firstStartedAt=start;
        s.session={instanceId,startedAt:start,retired:[],gapFrom,loginAt:now,gapSource,firstConnection:first};s.lastStopAt=0;s.lastCheckpointAt=now;
        if(!first&&s.targets.length&&lower<s.session.startedAt){const job=this._job('startup',s.targets,lower,s.session.startedAt,s.epochs);job.tasks=job.tasks.filter(t=>t.fromMs<t.untilMs);if(job.tasks.length)s.jobs.push(job);}
      }
      if(s.session.instanceId!==instanceId){if((s.session.retired||[]).includes(instanceId))throw fault('stale_instance','旧桥接实例已失效',409);s.session.retired=[...(s.session.retired||[]),s.session.instanceId];s.session.instanceId=instanceId;s.session.gapFrom=s.lastStopAt||s.lastCheckpointAt?Math.max(s.firstStartedAt,s.lastStopAt||(s.lastCheckpointAt-30000)):null;s.session.gapSource=s.lastStopAt?'stop':'checkpoint';s.session.loginAt=now;s.session.firstConnection=false;s.lastStopAt=0;s.lastCheckpointAt=now;}
      // Only one account is currently trusted by the bridge. Switching away
      // leaves that account's last real checkpoint, never a later synthetic stop.
      for(const id of this.active.keys())if(id!==accountId)this.active.delete(id);
      this.active.set(accountId,{instanceId,lastSeenAt:now});
      const job=s.jobs.find(j=>['pending','running','failed'].includes(j.status));
      if(!job)return {plan:null};
      const independent=this._accountJob(job,accountId);
      for(const t of job.tasks)if(!t.done&&!t.cancelled&&((t.epoch||0)!==(s.epochs[targetKey(t)]||0)||(!independent&&!s.targets.some(selected=>targetKey(selected)===targetKey(t)))))t.cancelled=true;
      const task=job.tasks.find(t=>!t.done&&!t.cancelled);
      if(!task){job.status=job.tasks.some(t=>t.cancelled)?'cancelled':'completed';return {plan:null};}
      job.status='running';job.errorCode='';
      return {plan:{jobId:job.id,chatId:task.chatId,chatType:task.chatType,fromMs:task.fromMs,untilMs:task.untilMs,cursor:task.cursor}};
    });
  }
  checkpoint({accountId,instanceId,stopped=false}) {
    return this._mutate(accountId,s=>{if(s.session?.instanceId!==instanceId)throw fault('stale_instance','桥接实例已变化',409);s.lastCheckpointAt=this.now();if(stopped){s.lastStopAt=s.lastCheckpointAt;this.active.delete(accountId);}else this.active.set(accountId,{instanceId,lastSeenAt:s.lastCheckpointAt});return {checkpointAt:s.lastCheckpointAt};});
  }
  stopCurrent() {
    const accountId=this.getAccountId?.();
    if(!accountId)return {stopped:false};
    const state=this._read(accountId);
    if(!state.session)return {stopped:false};
    return {stopped:true,...this.checkpoint({accountId,instanceId:state.session.instanceId,stopped:true})};
  }
  batch({accountId,instanceId,jobId,chatId,messages,cursor,done,errorCode}) {
    return this._mutate(accountId,s=>{
      if(s.session?.instanceId!==instanceId)throw fault('stale_instance','桥接实例已变化',409);
      const job=s.jobs.find(j=>j.id===jobId), task=job?.tasks.find(t=>t.chatId===chatId);
      if(!task||job.status==='cancelled'||task.cancelled||(task.epoch||0)!==(s.epochs[targetKey(task)]||0)||(!this._accountJob(job,accountId)&&!s.targets.some(t=>targetKey(t)===targetKey(task))))throw fault('job_inactive','补读任务已取消或范围已变化',409);
      if(errorCode){job.status='failed';job.errorCode='source_read_failed';return {accepted:false};}
      if(!Array.isArray(messages)||messages.length>500||typeof done!=='boolean')throw fault('invalid_batch','补读批次无效');
      let previous=null;
      const rows=messages.map(m=>{
        cursorKey(m);
        if(previous&&compare(m,previous)<=0)throw fault('invalid_order','补读消息未按稳定顺序排列'); previous=m;
        if(!Number.isSafeInteger(m.ts)||m.ts<task.fromMs||m.ts>=task.untilMs||typeof m.text!=='string'||m.text.length>8000||typeof m.senderId!=='string'||m.senderId.length>160)throw fault('invalid_message','补读消息超出范围或格式无效');
        if(!['in','out','unknown'].includes(m.direction))throw fault('invalid_message','历史消息方向无效');
        return {sourceKey:sourceKey(accountId,chatId,m),shard:m.shard,id:m.id,seq:m.seq,ts:m.ts,senderId:m.senderId,direction:m.direction,text:m.text,type:String(m.type||'unknown').slice(0,40)};
      });
      if(rows.length&&(!cursor||compare(cursor,rows.at(-1))!==0)||!rows.length&&(!done||JSON.stringify(cursor)!==JSON.stringify(task.cursor)))throw fault('invalid_cursor','补读游标不匹配');
      if(task.cursor&&rows.length&&compare(rows[0],task.cursor)<=0) {
        // An acknowledged batch may be retried after its HTTP response was lost.
        if(compare(cursor,task.cursor)<=0)return {accepted:true,committedCursor:task.cursor,done:task.done,storedCount:job.storedCount};
        throw fault('invalid_cursor','补读批次跨越已提交游标');
      }
      if(task.done) return {accepted:true,committedCursor:task.cursor,done:true,storedCount:job.storedCount};
      const folder=this._chatDir(accountId,task.chatType,chatId,task.epoch||0);
      const known=this._records(accountId,task.chatType,chatId,task.epoch||0);
      const unique=rows.filter(m=>!known.has(m.sourceKey));
      // Persist the bounded data page first. If metadata write fails, replay
      // finds these exact source keys and advances only after the retry succeeds.
      let added=unique.length;
      if(rows.length){const file=path.join(folder,hash([jobId,task.cursor,cursor])+'.json');const existing=read(file);if(existing){if(JSON.stringify(existing.rows)!==JSON.stringify(rows))throw fault('batch_conflict','补读重试数据发生变化',409);added=existing.newCount;}else atomic(file,{version:1,accountId,chatId,chatType:task.chatType,rows,newCount:added});for(const row of rows)known.add(row);}
      job.readCount+=rows.length;job.storedCount+=added;task.cursor=cursor;task.done=done;job.errorCode='';
      if(job.tasks.every(t=>t.done||t.cancelled))job.status='completed';
      return {accepted:true,committedCursor:task.cursor,done:task.done,storedCount:job.storedCount};
    });
  }
  _chatDir(accountId,chatType,chatId,epoch=0) {const base=path.join(this._dir(accountId),'chats',hash([chatType,chatId]));return epoch?path.join(base,'epoch-'+epoch):base;}
  _records(accountId,chatType,chatId,epoch=0) {
    const folder=this._chatDir(accountId,chatType,chatId,epoch);
    let records=this.recordCache.get(folder);
    if(records)this.recordCache.delete(folder);
    // Compact identity index plus a bounded projection window. Text from old
    // pages is not retained in RAM or re-scanned for every following batch.
    if(!records){const keys=new Set(), recent=new Map();records={files:new Set(),has:key=>keys.has(key),values:()=>recent.values(),add:row=>{keys.add(row.sourceKey);recent.set(row.sourceKey,row);if(recent.size>200){const oldest=[...recent.values()].sort((a,b)=>a.ts-b.ts||compare(a,b))[0];recent.delete(oldest.sourceKey);}}};}
    this.recordCache.set(folder,records);while(this.recordCache.size>4)this.recordCache.delete(this.recordCache.keys().next().value);
    if(!fs.existsSync(folder))return records;
    try{for(const name of fs.readdirSync(folder).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)&&!records.files.has(n))){const page=read(path.join(folder,name));if(!page||page.version!==1||page.accountId!==accountId||page.chatId!==chatId||page.chatType!==chatType||!Array.isArray(page.rows))throw fault('memory_storage_failed','历史补读分页文件损坏。',500);for(const row of page.rows){if(row.sourceKey!==sourceKey(accountId,chatId,row))throw fault('memory_storage_failed','历史来源身份损坏。',500);records.add(row);}records.files.add(name);}}catch(e){this.recordCache.delete(folder);throw e;}
    return records;
  }
  context({accountId,chatId,chatType,beforeMs=Infinity,maxChars=4000,liveMessages=[],senderId}={}) {
    if(!accountIdValid(accountId)||!validTarget({chatId,chatType}))return [];
    const state=this._read(accountId);
    if(!state.targets.some(t=>t.chatId===chatId&&t.chatType===chatType)&&!state.jobs.some(j=>this._accountJob(j,accountId)&&j.tasks.some(t=>t.chatId===chatId&&t.chatType===chatType&&!t.cancelled&&(t.epoch||0)===(state.epochs[targetKey(t)]||0))))return [];
    const seen=new Set(liveMessages.flatMap(m=>expandSourceIds(m,chatId)));
    const rows=[...this._records(accountId,chatType,chatId,state.epochs[targetKey({chatType,chatId})]||0).values()].filter(m=>m.ts<beforeMs&&(!senderId||m.senderId===senderId)&&!seen.has(`${chatId}:${m.shard}:${m.id}`)).sort((a,b)=>a.ts-b.ts||compare(a,b));
    let budget=Math.max(0,Math.min(12000,Number(maxChars)||0));const out=[];
    for(let i=rows.length-1;i>=0&&out.length<100;i--){const r=rows[i];if(!r.text)continue;const text=r.text.slice(0,Math.min(1800,budget));if(!text)break;out.unshift({role:'user',text,ts:r.ts,uid:r.senderId,senderId:r.senderId,name:r.direction==='out'?'本账号（历史发言）':'历史参与者',direction:r.direction,sourceId:`${chatId}:${r.shard}:${r.id}`,historical:true});budget-=text.length;if(budget<=0)break;}
    return out;
  }
  clearMatching({accountId,chatId,chatType}={}) {
    this._dir(accountId); // Never permit an unscoped cross-account erase.
    if(chatType&&!['private','group'].includes(chatType))throw fault('invalid_target','会话类型无效');
    if(chatId&&!validTarget({chatId,chatType:chatType||(groupIdValid(chatId)?'group':'private')}))throw fault('invalid_target','会话无效');
    const removed=this._mutate(accountId,s=>{
      const matches=t=>(!chatId||t.chatId===chatId)&&(!chatType||t.chatType===chatType);
      const all=new Map([...s.targets,...s.jobs.flatMap(j=>j.tasks)].filter(matches).map(t=>[targetKey(t),t]));
      if(chatId){const t={chatId,chatType:chatType||(groupIdValid(chatId)?'group':'private')};all.set(targetKey(t),t);}
      const paths=[];
      for(const [key,t] of all){const epoch=s.epochs[key]||0;paths.push(this._chatDir(accountId,t.chatType,t.chatId,epoch));s.epochs[key]=epoch+1;}
      for(const t of s.targets)if(matches(t))t.selectedAt=this.now();
      for(const j of s.jobs){for(const t of j.tasks)if(matches(t))t.cancelled=true;if(j.tasks.every(t=>t.cancelled||t.done)&&j.tasks.some(t=>t.cancelled))j.status='cancelled';}
      s.revision++;return paths;
    });
    // Epoch/tombstone is durable before deleting old pages. A crash or cleanup
    // failure cannot make old data visible or allow an in-flight page to revive it.
    for(const folder of removed){this.recordCache.delete(folder);if(fs.existsSync(folder))for(const name of fs.readdirSync(folder).filter(n=>/^[a-f0-9]{64}\.json$/.test(n)))fs.unlinkSync(path.join(folder,name));}
    return {clearedChats:removed.length};
  }
  accountIds() {
    if(!fs.existsSync(this.directory))return [];
    const ids=[];
    for(const name of fs.readdirSync(this.directory).filter(n=>/^[a-f0-9]{64}$/.test(n))){
      const state=read(path.join(this.directory,name,'state.json'));
      if(!state)continue;
      if(!accountIdValid(state.accountId)||hash(state.accountId)!==name)throw fault('memory_storage_failed','历史补读账号身份损坏。',500);
      this._read(state.accountId);ids.push(state.accountId);
    }
    return ids;
  }
  clearAll() {
    // Only the existing explicit "clear all memory" action calls this method.
    let clearedChats=0,clearedAccounts=0;
    for(const accountId of this.accountIds()){clearedChats+=this.clearMatching({accountId}).clearedChats;clearedAccounts++;}
    return {clearedChats,clearedAccounts};
  }
  // A process closing is not proof of a normal bridge stop: it may have died
  // seconds earlier. Only explicit stopCurrent/stopped commits exact stop time.
  close() {this.active.clear();this.recordCache.clear();}
}
module.exports={MemorySyncService,sourceKey,compare};
