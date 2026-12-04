'use strict';
const {spawn}=require('node:child_process');
const path=require('node:path');
const fs=require('node:fs');
const {randomUUID}=require('node:crypto');
const DEFAULT_LIMITS=Object.freeze({maxRows:100000,maxPages:200,maxBytes:128*1024*1024,maxTotalBytes:1024*1024*1024});
class SkillDatasetStore {
  constructor({root=process.cwd(),directory,python,limits={},now=()=>Date.now()}={}) {
    this.directory=path.resolve(directory||path.join(root,'data','skills','datasets'));
    this.python=python||path.join(root,'runtime','python','python.exe');
    this.limits={...DEFAULT_LIMITS,...limits};this.now=now;this.owner=randomUUID();
  }
  async _call(action,payload={}) {
    const {signal,...data}=payload;
    if(signal?.aborted)throw Object.assign(new Error('cancelled'),{code:'cancelled'});
    if(!fs.existsSync(this.python))throw Object.assign(new Error('dataset_runtime_missing'),{code:'dataset_runtime_missing'});
    return new Promise((resolve,reject)=>{
      let done=false,out='',size=0;
      const p=spawn(this.python,['-B',path.join(__dirname,'dataset_worker.py')],{shell:false,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONUTF8:'1'}});
      const finish=(error,result)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);error?reject(error):resolve(result);};
      const fail=code=>finish(Object.assign(new Error(code),{code}));
      const abort=()=>{p.kill();fail('cancelled');};
      const timer=setTimeout(()=>{p.kill();fail('dataset_timeout');},30000);
      signal?.addEventListener('abort',abort,{once:true});
      if(signal?.aborted)abort();
      p.stdout.setEncoding('utf8');p.stdout.on('data',chunk=>{size+=Buffer.byteLength(chunk);if(size>1024*1024){p.kill();fail('dataset_output_limit');}else out+=chunk;});
      p.stderr.resume();p.on('error',()=>fail('dataset_runtime_missing'));
      p.on('close',()=>{if(done)return;try{const r=JSON.parse(out);r.ok?finish(null,r.result):fail(r.error||'dataset_failed');}catch{fail('dataset_failed');}});
      p.stdin.on('error',()=>{});
      p.stdin.end(JSON.stringify({action,directory:this.directory,now:new Date(this.now()).getTime(),owner:this.owner,pid:process.pid,limits:this.limits,...data}));
    });
  }
  create(options){return this._call('create',options);}
  async reserveSnapshot({authorize,deadline,...options}){
    let waitFor;
    while(Date.now()<deadline){
      await authorize();
      const result=await this._call('reserve',{...options,waitFor});
      if(result.state!=='waiting')return result;
      waitFor=result.id;
      await require('node:timers/promises').setTimeout(150,undefined,{signal:options.signal});
    }
    throw Object.assign(new Error('dataset_timeout'),{code:'dataset_timeout'});
  }
  appendPage(id,options){return this._call('append', {...options,id});}
  finalize(id,options){return this._call('finalize',{...options,id});}
  analyze(id,options){return this._call('analyze',{...options,id});}
  latest(options){return this._call('latest',options);}
  recordSummary(options){return this._call('summary',options);}
  cleanup(options={}){return this._call('cleanup',options);}
}
module.exports={SkillDatasetStore,DEFAULT_LIMITS};
