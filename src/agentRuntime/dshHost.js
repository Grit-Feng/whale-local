'use strict';
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const { createRequire }=require('node:module');
const DSH_VERSION='0.2.2-rc.5';
const textOf=c=>typeof c==='string'?c:Array.isArray(c)?c.filter(x=>x?.type==='text').map(x=>x.text||'').join(''):'';
const error=code=>Object.assign(new Error(code),{code});
function decodeTraceValue(value) {
 if (typeof value !== 'string') return value;
 try { return JSON.parse(value); } catch { return value; }
}
function projectSchema(schema){
 const bounds=new Set(['minimum','maximum','exclusiveMinimum','exclusiveMaximum','multipleOf','minLength','maxLength','pattern','minItems','maxItems','uniqueItems','minProperties','maxProperties']);
 const out={};for(const [k,v] of Object.entries(schema)){
  if(bounds.has(k))continue;
  out[k]=k==='properties'?Object.fromEntries(Object.entries(v).map(([n,s])=>[n,projectSchema(s)])):k==='items'?projectSchema(v):k==='oneOf'?v.map(projectSchema):v;
 }return out;
}
function bounded(promise,signal){if(signal.aborted)return Promise.reject(signal.reason);return new Promise((resolve,reject)=>{const abort=()=>reject(signal.reason||error('cancelled'));signal.addEventListener('abort',abort,{once:true});Promise.resolve(promise).then(resolve,reject).finally(()=>signal.removeEventListener('abort',abort));});}
function openAiMessages(messages){return messages.map(m=>{const content=textOf(m.content);if(m.role==='tool')return {role:'tool',tool_call_id:m.toolCallId||m.source?.callId,content};if(m.role==='assistant'){const calls=(m.content||[]).filter(b=>b.type==='tool-call').map(b=>({id:b.id,type:'function',function:{name:b.name,arguments:b.arguments}}));return {role:'assistant',content:content||null,...(calls.length?{tool_calls:calls}:{})};}return {role:m.role,content};});}
async function imp(root,name){return import(pathToFileURL(path.join(root,'runtime/dsh/node_modules',...name.split('/'),'lib/index.js')).href);}
class DshHost{
 constructor({root}={}){this.root=root||process.cwd();this.loading=null;}
 async _load(){if(this.loading)return this.loading;const names=['cordis','dsh-session','dsh-agent','dsh-agent-loop','dsh-llm','dsh-tools','dsh-system-prompt','dsh-session-projection','dsh-tool-executor-native'];this.loading=(async()=>{for(const name of names.filter(n=>n.startsWith('dsh-'))){const pkg=JSON.parse(fs.readFileSync(path.join(this.root,'runtime/dsh/node_modules/@deepseek-ai',name,'package.json'),'utf8'));if(pkg.version!==DSH_VERSION)throw error('runtime_version_mismatch');}const [cordis,session,agent,loop,llm,tools,prompt,projections,native]=await Promise.all(names.map(n=>imp(this.root,'@deepseek-ai/'+n)));return {cordis,session,agent,loop,llm,tools,prompt,projections,native};})();try{return await this.loading;}catch(e){this.loading=null;throw e;}}
 async status(){try{await this._load();return {available:true,version:DSH_VERSION};}catch(e){return {available:false,version:DSH_VERSION,errorCode:e.code||'runtime_unavailable'};}}
 // 同步轻检查（给状态接口用）：只核对包是否在位且版本一致，不 import；30 秒缓存。
 installed(){const now=Date.now();if(this._inst&&now-this._inst.at<30000)return this._inst.value;let value={available:true};try{for(const name of ['dsh-session','dsh-agent','dsh-agent-loop','dsh-llm','dsh-tools','dsh-system-prompt','dsh-session-projection','dsh-tool-executor-native']){const pkg=JSON.parse(fs.readFileSync(path.join(this.root,'runtime/dsh/node_modules/@deepseek-ai',name,'package.json'),'utf8'));if(pkg.version!==DSH_VERSION){value={available:false,errorCode:'runtime_version_mismatch'};break;}}}catch{value={available:false,errorCode:'runtime_missing'};}this._inst={at:now,value};return value;}
 async run({runId='run-'+Date.now(),sessionId=runId,system='',input='',skills=[],tools=[],llm,signal,budgets={},onEvent,trace}={}){
  const ctrl=new AbortController(),abort=()=>ctrl.abort(error('cancelled'));signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();
  const limit=(key,fallback,max)=>Math.min(max,Math.max(1,Number(budgets[key])||fallback));
  const maxSteps=limit('maxSteps',24,128),maxCalls=limit('maxToolCalls',40,256),maxTokens=budgets.maxTokens===null?Infinity:limit('maxTokens',64000,256000),outputTokens=limit('maxOutputTokens',2400,8192),maxOutputChars=limit('maxToolResultChars',24000,100000),timeout=limit('timeoutMs',110000,900000);
  const timer=setTimeout(()=>ctrl.abort(error('timeout')),timeout);let ctx,handle,steps=0,calls=0,tokens=0,lastText='',failure=null,terminalOutcome=null;const fibers=[];
  const check=()=>{if(ctrl.signal.aborted)throw ctrl.signal.reason;};
  const fail=code=>{failure=code;ctrl.abort(error(code));throw error(code);};
  const emit=e=>{try{Promise.resolve(onEvent?.({...e,runId})).catch(()=>{});}catch{}};
  const pendingCalls=new Map();
  let traceClosed=false;
  function record(event){
   if (!trace || traceClosed) return;
   try { Promise.resolve(trace({...event,runId,sessionId})).catch(()=>{}); } catch {}
  }
  function endTrace(status,errorCode){
   for (const [callId,call] of pendingCalls) {
    record({type:'tool_result',...call,callId,status:'interrupted',errorCode:errorCode||'no_tool_receipt'});
   }
   record({type:'dsh_end',status,errorCode,usage:{steps,toolCalls:calls,totalTokens:tokens}});
   traceClosed=true;
  }
  record({type:'dsh_start'});
  try{
   check();const p=await bounded(this._load(),ctrl.signal);if(typeof llm!=='function'&&typeof llm?.completeWithTools!=='function')throw error('model_unavailable');
   const callback=typeof llm==='function'?llm:r=>llm.completeWithTools(r);
   ctx=new p.cordis.Context();
   // Mount core services only: no shell, filesystem discovery or persistence.
   for(const [plugin,config] of [[p.prompt.SystemPrompt,{includeHarnessIdentity:false,includeRuntimeContext:false}],[p.session.SessionStore],[p.projections.SessionProjectionRegistry],[p.agent.AgentRegistry],[p.llm.LlmRuntime],[p.tools.ToolsService],[p.loop.AgentLoop,{agents:[],maxParallelToolCalls:1}]])fibers.push(await bounded(ctx.plugin(plugin,config),ctrl.signal));
   fibers.push(await bounded(ctx.inject(p.native.inject,p.native.apply),ctrl.signal));
   // Native session receipts include rejected/unknown calls that never reach the application tool.
   if (trace) ctx.on('session/event',(session,event)=>{
    if(session.id!==sessionId || traceClosed) return;
    const data=event.data;
    if(event.type==='tool/call') {
     const call={step:steps,name:data.name};
     pendingCalls.set(data.callId,call);
     record({type:'tool_start',...call,callId:data.callId,arguments:decodeTraceValue(data.arguments)});
    } else if(event.type==='tool/result') {
     const message=data.message;
     const callId=message.toolCallId||message.source?.callId;
     const call=pendingCalls.get(callId);
     if(!call) return;
     pendingCalls.delete(callId);
     const result=decodeTraceValue(textOf(message.content));
     const failed=message.isError||result?.ok===false;
     const status=result?.skipped || data.error?.code==='TOOL_ABORTED_BEFORE_DISPATCH'?'skipped':failed?'failed':'success';
     record({type:'tool_result',...call,callId,status,result,errorCode:data.error?.code||result?.error?.code});
    }
   });
   // The factory is registered by asynchronous service initialization.
   await bounded(new Promise(r=>setTimeout(r,0)),ctrl.signal);
   class Adapter extends p.llm.LlmAdapter{
    async resolveModel(provider,id){return {provider,id,name:id};}
    async *stream(options){
     check();if(++steps>maxSteps)fail('step_limit');emit({type:'model_step',step:steps});
     const messages=openAiMessages(options.messages),wireTools=(options.tools||[]).map(t=>({type:'function',function:{name:t.name,description:t.description,parameters:wireSchemas.get(t.name)||t.parameters}}));
     record({type:'model_start',step:steps,tools:wireTools.map(t=>t.function.name)});
     const estimate=Math.ceil(JSON.stringify({messages,tools:wireTools}).length/2);if(tokens+estimate+outputTokens>maxTokens)fail('token_limit');
     let response;
     try {
      response=await bounded(callback({messages,tools:wireTools,toolChoice:'auto',maxTokens:outputTokens,signal:ctrl.signal,step:steps}),ctrl.signal);
      check();
     } catch(e) {
      record({type:'model_error',step:steps,errorCode:e?.code||'model_failed'});
      throw e;
     }
     const message=response?.message||response||{},tc=message.tool_calls||message.toolCalls||[];lastText=textOf(message.content||message.text||'');
     if(trace) record({type:'model_result',step:steps,text:lastText,toolCalls:tc.map(c=>{
      const fn=c?.function||c||{};
      return {callId:c?.id,name:fn.name,arguments:decodeTraceValue(fn.arguments)};
     }),usage:response?.usage && {totalTokens:response.usage.total_tokens??response.usage.totalTokens}});
     if(tc.length>maxCalls-calls)fail('tool_limit');
     const usage=Number(response?.usage?.total_tokens||response?.usage?.totalTokens);tokens+=Number.isFinite(usage)&&usage>0?usage:estimate+Math.ceil(JSON.stringify(message).length/2);if(tokens>maxTokens)fail('token_limit');
     if(lastText.length>maxOutputChars)fail('output_limit');
     let index=0;
     if(lastText){yield {type:'block-start',index,blockType:'text'};yield {type:'text-delta',index,text:lastText};yield {type:'block-end',index,block:{type:'text',text:lastText}};index++;}
     for(const c of tc){const fn=c.function||c;if(!c.id||typeof fn.name!=='string')fail('invalid_tool_call');const args=typeof fn.arguments==='string'?fn.arguments:JSON.stringify(fn.arguments||{});yield {type:'block-start',index,blockType:'tool-call'};yield {type:'tool-call-delta',index,id:c.id,name:fn.name,argumentsDelta:args};yield {type:'block-end',index,block:{type:'tool-call',id:c.id,name:fn.name,arguments:args}};index++;}
     yield {type:'finish',reason:{kind:tc.length?'tool-calls':'stop'}};
    }
   }
   ctx.llm.registerAdapter(['callback'],new Adapter());
   const Ajv=createRequire(path.join(this.root,'runtime/dsh/package.json'))('ajv');const ajv=new Ajv({strict:false,allErrors:true});
   const names=new Set();const wireSchemas=new Map();
   for(const t of tools){if(!t||!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(t.name)||names.has(t.name)||typeof t.execute!=='function')throw error('invalid_tool_definition');names.add(t.name);
    const original=t.parameters?.type==='object'?t.parameters:p.tools.parameterSchemaSpecToJsonSchema(t.parameters||{});const validate=ajv.compile(original);const validateOutput=t.outputSchema?ajv.compile(t.outputSchema):null;const parameters=projectSchema(original);p.tools.assertObjectJsonSchema(parameters);wireSchemas.set(t.name,original);
    ctx.tools.register({name:t.name,description:String(t.description||t.name),parameters,output:{schema:{},render:(_a,v)=>[{type:'text',text:JSON.stringify(v)}]},execute:async(args,exec)=>{check();if(terminalOutcome){emit({type:'tool_skipped',name:t.name,reason:'turn_concluded'});return {skipped:true,reason:'turn_concluded'};}if(++calls>maxCalls)fail('tool_limit');if(!validate(args))throw error('invalid_arguments');emit({type:'tool_call',name:t.name,toolCall:calls});try{const value=await bounded(t.execute(args,{signal:ctrl.signal,step:steps,callId:exec.callId}),ctrl.signal);check();const serialized=JSON.stringify(value??null);if(serialized.length>maxOutputChars)fail('tool_result_limit');const detached=JSON.parse(serialized);if(validateOutput&&!validateOutput(detached))throw error('invalid_tool_output');if(typeof t.finishTurn==='function'){const outcome=t.finishTurn(args,detached);if(outcome){if(!['success','failed'].includes(outcome.status)||outcome.status==='failed'&&!/^[a-z_]{1,64}$/.test(outcome.errorCode||''))throw error('invalid_terminal_outcome');terminalOutcome={status:outcome.status,...(outcome.errorCode?{errorCode:outcome.errorCode}:{})};exec.concludeTurn();}}return detached;}catch(e){check();return {ok:false,error:{code:typeof e.code==='string'&&/^[a-z_]{1,64}$/.test(e.code)?e.code:'tool_failed'}};}}});
   }
   if(system.length>64000||String(input).length>10000)throw error('input_limit');
   ctx.systemPrompt.section({name:'whale:system',order:5000,text:system,interpolate:false});
   // Catalog only. Skill bodies are loaded by an application-owned tool.
   if(skills.length)ctx.systemPrompt.section({name:'whale:catalog',order:5100,text:JSON.stringify(skills.map(s=>({id:s.id,name:s.name,description:s.description}))),interpolate:false});
   handle=await bounded(ctx.agents.create({sessionId,agentOptions:{provider:'callback',model:'callback',maxTokens:outputTokens},signal:ctrl.signal,setup:(_c,a)=>a.model.select({provider:'callback',model:'callback'})}),ctrl.signal);
   const cancelAgent=()=>handle.agent.cancel({kind:'user'});ctrl.signal.addEventListener('abort',cancelAgent,{once:true});
   try{check();handle.agent.followup(p.llm.createUserMessage({content:[{type:'text',text:String(input)}],source:{kind:'user'}}));await bounded(handle.agent.whenIdle(),ctrl.signal);check();
    const end=handle.agent.session.snapshotEvents().filter(e=>e.type==='turn/end').at(-1)?.data?.reason;
    if(end?.kind!=='completed')throw error(end?.error?.code||'dsh_turn_failed');if(terminalOutcome?.status==='failed')throw error(terminalOutcome.errorCode);if(!terminalOutcome&&!lastText.trim())throw error('empty_response');
    emit({type:'completed'});endTrace('success');return {status:'success',text:lastText,usage:{totalTokens:tokens,steps,toolCalls:calls},runId,sessionId};
   }finally{ctrl.signal.removeEventListener('abort',cancelAgent);}
  }catch(e){const code=failure||ctrl.signal.reason?.code||e.code||'dsh_run_failed';const status=code==='cancelled'?'cancelled':'failed';endTrace(status,code);return {status,errorCode:code,usage:{totalTokens:tokens,steps,toolCalls:calls},runId,sessionId};}
  finally{clearTimeout(timer);signal?.removeEventListener('abort',abort);if(!ctrl.signal.aborted)ctrl.abort(error('disposed'));if(handle){try{await handle.dispose();}catch{}}for(const fiber of fibers.reverse()){try{await fiber.dispose();}catch{}}}
 }
}
module.exports={DshHost,DSH_VERSION};
