'use strict';
const http=require('node:http'),https=require('node:https'),dns=require('node:dns');
const {isPrivateHost,parsePage}=require('../adapters/links');
const fail=code=>Object.assign(new Error(code),{code});
const blocked=host=>{const h=String(host).replace(/^\[|\]$/g,'').toLowerCase();if(isPrivateHost(h))return true;if(h.includes(':'))return !/^[23][0-9a-f]{3}:/.test(h)||h.startsWith('2001:db8:');const m=h.match(/^(\d+)\.(\d+)\./);return !!m&&(Number(m[1])>=224||Number(m[1])===198&&[18,19].includes(Number(m[2])));};
async function readUrl(url,{signal,timeoutMs=6000}={}){
 const deadline=Date.now()+Math.min(8000,Math.max(1,timeoutMs));
 const visit=(value,hops=0)=>new Promise((resolve,reject)=>{
  let request,response,timer,done=false;
  const finish=(error,result)=>{if(done)return;done=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);if(error){request?.destroy();response?.destroy();reject(error);}else resolve(result);};
  const abort=()=>finish(fail('cancelled'));signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)return abort();
  timer=setTimeout(()=>finish(fail('url_timeout')),Math.max(1,deadline-Date.now()));
  let parsed;try{parsed=new URL(value);}catch{return finish(fail('invalid_url'));}
  if(!['http:','https:'].includes(parsed.protocol)||parsed.username||parsed.password||blocked(parsed.hostname)||hops>4)return finish(fail('url_denied'));
  const lookup=(host,options,callback)=>dns.lookup(host,{all:true},(err,addresses)=>{if(done)return callback(fail('cancelled'));if(err||!addresses?.length)return callback(fail('dns_failed'));if(addresses.some(a=>blocked(a.address)))return callback(fail('private_host'));const a=addresses[0];options?.all?callback(null,[a]):callback(null,a.address,a.family);});
  try{request=(parsed.protocol==='https:'?https:http).get(parsed,{lookup,headers:{'User-Agent':'WhaleLocal/1.0','Accept':'text/html,text/plain'}},res=>{
   response=res;if(res.statusCode>=300&&res.statusCode<400&&res.headers.location){res.destroy();let next;try{next=new URL(res.headers.location,parsed).toString();}catch{return finish(fail('invalid_redirect'));}visit(next,hops+1).then(v=>finish(null,v),e=>finish(e));return;}
   if(res.statusCode<200||res.statusCode>=300)return finish(fail('url_http_error'));
   let bytes=0;const chunks=[];res.on('data',chunk=>{bytes+=chunk.length;if(bytes>700*1024)return finish(fail('url_too_large'));chunks.push(chunk);});res.on('error',()=>finish(fail('url_read_failed')));res.on('aborted',()=>finish(fail('url_read_failed')));res.on('end',()=>finish(null,{ok:true,...parsePage(Buffer.concat(chunks).toString('utf8'),parsed.toString())}));
  });request.on('error',err=>finish(fail(err.code==='private_host'?'private_host':'url_network_error')));}catch{finish(fail('url_network_error'));}
 });return visit(url);
}
module.exports={readUrl};
