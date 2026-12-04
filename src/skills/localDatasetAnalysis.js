'use strict';
const fields=['stat_date','corp_name','forbidden_type','is_new','is_deleted','is_forever_forbidden','is_yunque'];
const labels={stat_date:'统计日',corp_name:'主体',forbidden_type:'封禁类型',is_new:'新建',is_deleted:'已删除',is_forever_forbidden:'永久封禁',is_yunque:'云雀',qw_account:'企微账号'};
const localTool={type:'function',function:{name:'analyze_local_dataset',description:'仅分析本会话刚才取得的本地明细；不查询远端。计数或按字段分组，筛选必须来自本次明确问题。',parameters:{type:'object',properties:{operation:{type:'string',enum:['summary','count','group_by']},field:{type:'string',enum:fields},filters:{type:'array',maxItems:8,items:{type:'object',properties:{field:{type:'string',enum:[...fields,'qw_account']},value:{type:['string','null']}},required:['field','value'],additionalProperties:false}},limit:{type:'integer',minimum:1,maximum:20}},required:['operation'],additionalProperties:false}}};
function localRequested(query,origin){return origin!=='schedule'&&!/刷新|重新(?:查|获取)|最新|继续(?:获取|拉取)/.test(query)&&/基于(?:刚才|上次|本地)|(?:读取|分析|统计|使用|查看).{0,8}本地(?:数据|结果)|(?:刚才|上次)的?(?:查询)?结果/.test(query);}
function validateLocal(args,query){if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!['operation','field','filters','limit'].includes(k))||!['summary','count','group_by'].includes(args.operation))return false;if(args.field!==undefined&&!fields.includes(args.field))return false;if(args.operation==='group_by'&&!args.field)return false;if(args.limit!==undefined&&(!Number.isInteger(args.limit)||args.limit<1||args.limit>20))return false;if(args.filters!==undefined&&(!Array.isArray(args.filters)||args.filters.length>8||args.filters.some(f=>!f||Object.keys(f).some(k=>!['field','value'].includes(k))||![...fields,'qw_account'].includes(f.field)||(f.value===null?!/缺失|为空|空值|null/i.test(query):(typeof f.value!=='string'||!f.value||!query.includes(f.value))))))return false;return true;}
function localBody(result){if(!result||!Number.isSafeInteger(result.count))throw Object.assign(Error(),{code:'invalid_local_result'});if(result.operation==='group_by')return `本地明细按${labels[result.field]||result.field}分组：`+(result.groups||[]).map(g=>`${g.value===null?'字段缺失':String(g.value)} ${g.count}行`).join('、')+`。筛选后共${result.count}行。`;return `本地明细筛选后共${result.count}行。`;}
function publicDataset(d,source){return {id:d.id,capturedAt:d.capturedAt||d.createdAt,expiresAt:d.expiresAt,status:d.status,rows:d.rows??d.coverage?.fetchedRows,pages:d.pages??d.coverage?.pages,source,snapshot:false};}
function displayTime(value){const date=new Date(value);return Number.isFinite(date.getTime())?new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hour12:false}).format(date)+'（北京时间）':'未知';}
function provenance(d,source){return `${source==='local-analysis'?'基于本地已保存明细，未重新查询远端':'本次查询明细已保存到本地'}；抓取时间：${displayTime(d.capturedAt||d.createdAt)}。`;}
function comparisonText(c,p){
  if(c?.comparable===true&&Number.isSafeInteger(c.deltaRows)&&Number.isSafeInteger(p?.coverage?.fetchedRows)){
    const previous=p.coverage.fetchedRows,current=previous+c.deltaRows;
    return `前次同口径完整查询：${displayTime(p.capturedAt)}，${previous}行；本次${current}行，${c.deltaRows===0?'明细行数不变':c.deltaRows>0?'增加'+c.deltaRows+'行':'减少'+(-c.deltaRows)+'行'}。`;
  }
  return '暂无可比的前次完整汇总（需日期、筛选、版本及统计口径一致）。';
}
module.exports={localTool,localRequested,validateLocal,localBody,publicDataset,provenance,comparisonText};
