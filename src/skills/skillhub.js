'use strict';
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
class SkillHubAdapter {
  constructor({root,directory,python}={}) {this.directory=directory;this.python=python || path.join(root,'runtime','python','python.exe');}
  async call(action,payload={},signal) {
    if (!fs.existsSync(this.python)) return {ok:false,status:'failed',error:{code:'runtime_missing',message:'缺少项目 Python 运行时，请安装完整运行环境。',retryable:false}};
    return new Promise(resolve=>{
      let done=false,out='',size=0;
      const proc=spawn(this.python,['-B',path.join(__dirname,'skillhub_wrapper.py')],{shell:false,windowsHide:true,stdio:['pipe','pipe','pipe'],env:{...process.env,PYTHONUTF8:'1',PYTHONIOENCODING:'utf-8'}});
      const finish=r=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);resolve(r);};
      const fail=code=>finish({ok:false,status:'failed',error:{code,message:code==='timeout'?'技能执行超时，本次不自动重试。':'技能执行中止或运行环境不可用。',retryable:false}});
      const abort=()=>{proc.kill();fail('cancelled');};
      const timer=setTimeout(()=>{proc.kill();fail('timeout');},90000);
      signal?.addEventListener('abort',abort,{once:true});
      if(signal?.aborted){abort();return;}
      proc.stdout.setEncoding('utf8');
      proc.stdout.on('data',chunk=>{size+=Buffer.byteLength(chunk,'utf8');if(size>4*1024*1024){proc.kill();fail('result_too_large');}else out+=chunk.toString('utf8');});
      proc.stderr.resume(); // Never copy CLI stderr or raw command lines into application logs.
      proc.on('error',()=>fail('runtime_missing'));
      proc.on('close',()=>{if(done)return;try{finish(JSON.parse(out));}catch{fail('adapter_failed');}});
      proc.stdin.on('error',()=>{});
      proc.stdin.end(JSON.stringify({action,directory:this.directory,...payload}));
    });
  }
}
module.exports={SkillHubAdapter};
