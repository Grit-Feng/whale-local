'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const {TRACE_KEEP_MS} = require('../agentRuntime/runTrace');
const day = new Intl.DateTimeFormat('sv-SE',{timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'});
const identifier = value => typeof value === 'string' && /^[a-z][a-z0-9_]{0,79}$/.test(value) && !/(?:wxid_|\d{10}|^sk_)/.test(value) ? value : '';
const localErrors = new Set(['dataset_field_denied','dataset_operation_denied','invalid_arguments','invalid_tool_arguments']);

// 只存操作名、字段和计数。过滤值、行内容和模型草稿不属于执行说明。
function executionRecorder() {
  const pending = new Map(), steps = [];
  return {steps, record(event) {
    if (!['call_skill','dataset_analyze'].includes(event.name)) return;
    if (event.type === 'tool_start') { pending.set(event.callId,event.arguments || {}); return; }
    if (event.type !== 'tool_result' || !pending.has(event.callId)) return;
    const args = pending.get(event.callId), output = event.result || {}, result = output.result || {};
    pending.delete(event.callId);
    const op = event.name === 'call_skill' ? args.toolName : args.operation;
    const step = {tool:event.name,operation:identifier(op),ok:event.status==='success' && output.ok!==false};
    if (event.name === 'dataset_analyze') {
      const fields = result.fields || (result.field ? [result.field] : args.fields || [args.field]);
      step.fields = Array.isArray(fields) ? fields.map(identifier).filter(Boolean).slice(0,3) : [];
    }
    if (['cache','remote'].includes(output.source)) step.source=output.source;
    if (identifier(output.cacheReason)) step.cacheReason=output.cacheReason;
    const count=output.facts?.coverage?.fetchedRows ?? result.count;
    if (Number.isSafeInteger(count) && count>=0) step.rows=count;
    const blank=result.groups?.find?.(g=>g.value===null || Array.isArray(g.value) && g.value.every(x=>x===null));
    if (blank && Number.isSafeInteger(blank.count)) step.blank=blank.count;
    if (!step.ok) step.code=identifier(event.errorCode || output.error?.code) || 'unknown';
    if(output.error?.category==='local_analysis_schema') step.category='local_analysis_schema';
    steps.push(step);
  }};
}

async function priorSteps(task,dataDir,channel,now) {
  if (!Number.isFinite(task.receivedAt) ||
      task.receivedAt<=now-TRACE_KEEP_MS || task.receivedAt>now) return [];
  if (Array.isArray(task.execution)) return task.execution;
  if (!dataDir || !/^[a-f0-9-]{36}$/i.test(task.runId)) return [];
  const file=path.join(dataDir,'agent-traces',day.format(task.receivedAt),task.runId+'.jsonl');
  try {
    if ((await fs.stat(file)).size>16*1024*1024) return [];
    const events=(await fs.readFile(file,'utf8')).trim().split('\n').map(JSON.parse);
    if (!events.length || events[0].type!=='run_start' || events[0].metadata?.restricted ||
        events.some(e=>e.runId!==task.runId || e.source!==channel)) return [];
    const recorder=executionRecorder();
    events.forEach(e=>recorder.record(e));
    return recorder.steps;
  } catch { return []; }
}

function describe(steps) {
  if (!steps.length) return '上一轮没有可核验的取数或本地分析步骤。';
  const lines=steps.map(s=>{
    const name=s.operation || s.tool;
    const field=s.fields?.length ? '（'+s.fields.join('、')+'）' : '';
    if (!s.ok) {
      if(s.code==='dataset_filter_invalid') return '本地 '+name+field+' 的筛选参数格式无效。';
      if(s.code==='dataset_field_unsupported') return '本地 '+name+field+' 使用了此快照不支持的字段。';
      if(s.code==='dataset_operation_unsupported' || s.code==='dataset_operation_denied') return '此快照不支持本地 '+name+' 操作。';
      if(s.tool==='dataset_analyze' && (s.category==='local_analysis_schema' || localErrors.has(s.code)))
        return '本地 '+name+field+' 的字段、操作或参数未通过校验。';
      if(s.code==='upstream_permission_denied') return name+' 收到数据源拒绝访问的回执。';
      if(s.code==='query_filter_mismatch') return name+' 的筛选值与本轮授权查询条件未匹配。';
      return name+field+' 未完成（'+(s.code||'unknown')+'）。';
    }
    const source=s.tool==='dataset_analyze'?'本地分析':s.source==='cache'?'复用本地快照':s.source==='remote'?'从数据源取数':'调用数据工具';
    return source+' '+name+field+(s.rows!==undefined?'，共 '+s.rows+' 行':'')+(s.blank!==undefined?'，分组字段全为空的有 '+s.blank+' 行':'')+'。';
  });
  return '执行记录\n'+lines.map((line,i)=>(i+1)+'. '+line).join('\n');
}

function unsupportedPermissionClaim(draft,steps) {
  if (!steps.length) return false;
  const assertion=/(?:权限|授权|访问权).{0,12}?(?:不足|被(?:拒|拦|禁|挡)|缺失|受限|限制|不够|未开|没开|拒绝)|(?:无|没(?:有)?|缺少|缺乏|需要|申请|开通|开(?:放)?|授予|补充).{0,14}?(?:权限|访问权)|未获授权|无权(?:限|访问|查询|查看|获取|读取)|拒绝访问|access denied|permission denied/i;
  if (!assertion.test(draft)) return false;
  const failures=steps.filter(s=>!s.ok);
  return !failures.length || !failures.every(s=>s.code==='upstream_permission_denied');
}

module.exports={executionRecorder,priorSteps,describe,unsupportedPermissionClaim};
