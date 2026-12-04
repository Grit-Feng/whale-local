'use strict';
const {createHash}=require('node:crypto');
const FIELDS=['stat_date','corp_name','forbidden_type','is_new','is_deleted','is_forever_forbidden','is_yunque'];
const LABELS={stat_date:'统计日',corp_name:'主体',forbidden_type:'封禁类型',is_new:'新建',is_deleted:'已删除',is_forever_forbidden:'永久封禁',is_yunque:'云雀'};
const REASONS={page_limit:'达到分页上限',row_limit:'达到处理行数上限',byte_limit:'达到原始数据大小上限',time_limit:'达到本次处理时限',page_failed:'后续分页失败，未重试',source_changed:'分页期间来源分页不稳定或出现重复页',invalid_page:'后续分页结构不完整',nonzero_offset:'从指定偏移开始，未包含之前记录',unknown_pagination:'来源未明确后续分页状态'};
function error(code){return Object.assign(new Error(code),{code});}
function abortIf(signal){if(signal?.aborted)throw error('cancelled');}
function wait(promise,signal){if(signal?.aborted)return Promise.reject(error('cancelled'));return new Promise((resolve,reject)=>{const abort=()=>reject(error('cancelled'));signal?.addEventListener('abort',abort,{once:true});Promise.resolve(promise).then(resolve,reject).finally(()=>signal?.removeEventListener('abort',abort));});}
function boundedLabel(value,sanitize){if(value===undefined||value===null||value==='')return null;if(!['string','number','boolean'].includes(typeof value))return '[非标量值]';const text=sanitize(String(value));if(text.length>96||/[\r\n]|忽略.*(?:指令|规则)|system\s*:|assistant\s*:|ignore.*instruction/i.test(text))return '[过长或异常值]';return text;}
async function collectFacts({first,args,fetchPage,authorize,signal,sanitize=x=>String(x),maxPages=10,maxRows=1000,maxBytes=4*1024*1024,deadline=Date.now()+45000,now=Date.now,includeSamples=false,fields=FIELDS,onPage}={}){
  const initialOffset=args.offset||0,limit=args.limit||50;
  const coverage={complete:false,partialReason:null,offsetStart:initialOffset,nextOffset:initialOffset,pages:0,fetchedRows:0,sourceTotal:null,sourceTotalChanged:false,hasMore:null,snapshot:false};
  const counts=Object.fromEntries(fields.map(f=>[f,{values:new Map(),other:0,missing:0}]));
  const observedTotals=new Set(),pageHashes=new Set();let bytes=0,result=first,nextArgs={...args};const samples=[];
  while(true){
    abortIf(signal);
    if(!result?.ok){if(result?.error?.code==='cancelled'||['scope_denied','credential_required','not_found'].includes(result?.error?.code))throw error(result.error.code);coverage.partialReason=result?.status==='updated'?'source_changed':'page_failed';if(coverage.partialReason==='source_changed')coverage.sourceTotalChanged=true;break;}
    let data=result.data;
    if(data&&Object.hasOwn(data,'code')&&data.code!==0){coverage.partialReason='invalid_page';break;}
    if(data&&!Array.isArray(data.rows)&&data.data&&Array.isArray(data.data.rows))data=data.data;
    if(!data||Object.hasOwn(data,'code')&&data.code!==0||!Array.isArray(data.rows)){coverage.partialReason='invalid_page';break;}
    const raw=JSON.stringify(data);const pageHash=createHash('sha256').update(raw).digest('hex');
    if(pageHashes.has(pageHash)&&data.rows.length){coverage.partialReason='source_changed';coverage.sourceTotalChanged=true;break;}pageHashes.add(pageHash);
    coverage.pages++;
    const total=Number.isSafeInteger(data.total_count)&&data.total_count>=0?data.total_count:null;
    if(total!==null){observedTotals.add(total);if(coverage.sourceTotal===null)coverage.sourceTotal=total;if(observedTotals.size>1){coverage.sourceTotalChanged=true;coverage.partialReason='source_changed';}}
    coverage.hasMore=typeof data.has_more==='boolean'?data.has_more:null;
    const envelopeBytes=Buffer.byteLength(JSON.stringify({...data,rows:[]}),'utf8');bytes+=envelopeBytes;
    let processed=0;
    for(const row of data.rows){
      if(coverage.fetchedRows>=maxRows){coverage.partialReason='row_limit';break;}
      const rowBytes=Buffer.byteLength(JSON.stringify(row),'utf8')+(processed?1:0);if(bytes+rowBytes>maxBytes){coverage.partialReason='byte_limit';break;}bytes+=rowBytes;
      if(!row||typeof row!=='object'||Array.isArray(row)){coverage.partialReason='invalid_page';break;}
      for(const field of fields){const bucket=counts[field],label=boundedLabel(row[field],sanitize);if(label===null)bucket.missing++;else if(bucket.values.has(label))bucket.values.set(label,bucket.values.get(label)+1);else if(bucket.values.size<20)bucket.values.set(label,1);else bucket.other++;}
      if(includeSamples&&samples.length<3)samples.push(Object.fromEntries(['stat_date','corp_name','qw_account','forbidden_type'].map(key=>[key,boundedLabel(row[key],sanitize)]).filter(([,value])=>value!==null)));
      processed++;coverage.fetchedRows++;
    }
    if(onPage) { await wait(authorize(),signal); await onPage({offset:coverage.nextOffset,rows:data.rows.slice(0,processed),totalCount:total,hasMore:coverage.hasMore,coverage:{...coverage,nextOffset:coverage.nextOffset+processed}}); }
    coverage.nextOffset+=(processed);
    if(processed<data.rows.length)break;
    if(coverage.sourceTotalChanged)break;
    if(data.has_more===false){
      if(coverage.sourceTotal!==null&&coverage.sourceTotal!==coverage.nextOffset){coverage.partialReason='source_changed';coverage.sourceTotalChanged=true;}
      else if(initialOffset!==0)coverage.partialReason='nonzero_offset';
      else coverage.complete=true;
      break;
    }
    if(data.has_more!==true){coverage.partialReason='unknown_pagination';break;}
    if(!processed){coverage.partialReason='invalid_page';break;}
    if(coverage.pages>=maxPages){coverage.partialReason='page_limit';break;}
    if(coverage.fetchedRows>=maxRows){coverage.partialReason='row_limit';break;}
    if(now()>=deadline){coverage.partialReason='time_limit';break;}
    nextArgs={...args,offset:coverage.nextOffset,limit:Math.min(limit,maxRows-coverage.fetchedRows)};
    try{await wait(authorize(),signal);abortIf(signal);result=await wait(fetchPage(nextArgs),signal);}
    catch(e){if(signal?.aborted||['cancelled','scope_denied','credential_required','not_found'].includes(e.code))throw e;coverage.partialReason=now()>=deadline?'time_limit':'page_failed';break;}
  }
  if(!coverage.pages||coverage.partialReason==='invalid_page'&&!coverage.fetchedRows)throw error('invalid_page');
  abortIf(signal);await wait(authorize(),signal);
  const dimensions=Object.fromEntries(fields.map(field=>[field,{counts:[...counts[field].values].sort((a,b)=>b[1]-a[1]||a[0].localeCompare(b[0])).map(([value,count])=>({value,count})),other:counts[field].other,missing:counts[field].missing}]));
  const filters=Object.fromEntries(Object.entries(args).filter(([k])=>!['offset','limit'].includes(k)));
  return {samples,grain:'统计日上的企微账号明细行；不是独立账号数',filters,coverage,dimensions,rawBytes:bytes};
}
function renderFacts(facts){
  const c=facts.coverage,d=facts.dimensions,filterParts=[];
  const top=field=>{const dim=d[field],shown=dim.counts.slice(0,3),other=dim.other+dim.counts.slice(3).reduce((n,x)=>n+x.count,0);return [...shown.map(x=>`${x.value.length>32?'（名称较长）':x.value} ${x.count}行`),...(other?[`其它 ${other}行`]:[]),...(dim.missing?[`字段缺失 ${dim.missing}行`]:[])].join('、');};
  const lines=[];
  if(top('forbidden_type'))lines.push('已处理明细的封禁类型：'+top('forbidden_type')+'。');
  if(top('corp_name'))lines.push('已处理明细的主体：'+top('corp_name')+'。');
  if(!lines.length)lines.push(c.fetchedRows?'已按收到的明细完成统计；来源未提供可展示的主体或封禁类型。':'本次返回0行明细。');
  for(const [key,value] of Object.entries(facts.filters))if(!['start_day','end_day','order','order_by','include_total'].includes(key))filterParts.push(`${key}=${JSON.stringify(value)}`);
  if(facts.samples?.length)lines.push('明细样例（不代表完整明细）：'+facts.samples.map(row=>Object.values(row).join(' / ')).join('；'));
  const filters=filterParts.join('；');
  const note=[`查询日期：${facts.filters.start_day} 至 ${facts.filters.end_day}`,`已处理${c.fetchedRows}行，${c.pages}页；来源总明细行数${c.sourceTotal===null?'未知':c.sourceTotal}${c.sourceTotalChanged?'（分页中变化，非稳定总量）':''}。`,c.complete?'已扫描到末页；这些是明细行数，不是独立账号数。':`仅为部分明细：${REASONS[c.partialReason]||'尚未确认完整覆盖'}；偏移${c.offsetStart}至${c.nextOffset}，不能作为全量统计。`,c.pages>1?'分页查询不提供同一时点快照。':'',filters?'筛选：'+(filters.length<=1000?filters:'筛选项较多，沿用本次明确请求，未改变任何过滤条件。'):''].filter(Boolean).join('\n');
  return {body:lines.join('\n'),note};
}
function validPolish(text,facts){
  if(typeof text!=='string'||!text.trim()||text.length>180)return false;
  // Numeric facts and coverage are always rendered deterministically, not edited
  // by a model. The model may only add a short persona-styled introduction/advice.
  if(/[0-9]|全量|全部|完整|所有|总共|总数|占比|百分|最多|最少|增加|下降|上升|翻倍|没有匹配|无匹配|零条|无记录|已发送|主人|去重|独立账号|unique|distinct|system\s*:|忽略.*(?:规则|指令)/i.test(text))return false;
  if(/[一二三四五六七八九十百千万两]+(?:行|条|个|家|成|倍)/.test(text))return false;
  return true;
}

module.exports={collectFacts,renderFacts,validPolish};
