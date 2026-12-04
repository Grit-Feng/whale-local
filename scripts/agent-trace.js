'use strict';
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const {createInterface} = require('node:readline/promises');
const {TRACE_KEEP_MS} = require('../src/agentRuntime/runTrace');

// Do not let untrusted model/tool strings write terminal control sequences.
function printable(value) {
  return String(value ?? '').replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ');
}
function clock(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? '?' : date.toLocaleString('sv-SE', {timeZone:'Asia/Shanghai'});
}
async function inventory(root,now=Date.now()) {
  let days;
  try { days = await fs.promises.readdir(root, {withFileTypes:true}); }
  catch (e) { if (e.code === 'ENOENT') return []; throw e; }
  const runs = [];
  for (const day of days) {
    if (!day.isDirectory() || !/^\d{4}-\d{2}-\d{2}$/.test(day.name)) continue;
    const dir = path.join(root, day.name);
    for (const file of await fs.promises.readdir(dir, {withFileTypes:true})) {
      if (!file.isFile() || !file.name.endsWith('.jsonl')) continue;
      const name = path.join(dir, file.name);
      try {
        const stat = await fs.promises.lstat(name);
        if (!stat.isFile() || stat.mtimeMs <= now-TRACE_KEEP_MS) continue;
        runs.push({id:file.name.slice(0,-6), name, updated:stat.mtimeMs});
      } catch (e) { if (e.code !== 'ENOENT') throw e; }
    }
  }
  return runs.sort((a,b)=>b.updated-a.updated || a.id.localeCompare(b.id));
}
async function* events(name) {
  const stream = fs.createReadStream(name, {encoding:'utf8'});
  const lines = readline.createInterface({input:stream, crlfDelay:Infinity});
  try {
    let lineNumber = 0;
    for await (const line of lines) {
      lineNumber++;
      if (!line.trim()) continue;
      let event;
      try { event = JSON.parse(line); } catch {}
      yield event && typeof event === 'object' && !Array.isArray(event)
        ? event : {type:'unreadable_line',lineNumber};
    }
  } finally { lines.close(); stream.destroy(); }
}
const titles = {
  run_start:'收到任务', dsh_start:'开始 Agent 执行', model_start:'请求模型', model_result:'模型返回',
  model_error:'模型请求出错',tool_start:'执行工具',tool_result:'工具结果',dsh_end:'Agent 执行结束',
  task_start:'开始子任务', task_result:'子任务结果', task_end:'最终处理结果',tool_skipped:'工具已跳过',
  unreadable_line:'记录行不完整或格式错误'
};
function format(event) {
  const {at,seq,type,step,runId,source,...fields} = event;
  const prefix = [seq == null ? '' : '#'+seq, at ? clock(at) : '', step == null ? '' : '第 '+step+' 轮',
    titles[type] || type].filter(Boolean).map(printable).join('  ');
  const details = JSON.stringify(fields, null, 2).split('\n').map(printable).join('\n');
  return details === '{}' ? prefix : prefix+'\n'+details;
}
async function list(runs) {
  console.log('最近的任务（按最后更新时间）');
  for (const [index,run] of runs.slice(0,30).entries()) {
    let first;
    for await (const event of events(run.name)) { first=event; break; }
    const question=first?.metadata?.question;
    const preview=typeof question==='string'?question.slice(0,100):question?.chars!=null?'问题长度 '+question.chars+' 字':'';
    console.log([index+1,clock(run.updated),first?.source,run.id,preview].map(printable).join('  '));
  }
}
async function show(run) {
  console.log('\n任务 '+printable(run.id));
  let finished=false;
  for await (const event of events(run.name)) {
    if (event.type==='task_end') finished=true;
    console.log(format(event));
  }
  if (!finished) console.log('尚无任务结束记录。任务可能仍在执行，也可能已中断。');
}
async function main(args,root=path.resolve(__dirname,'../data/agent-traces'),now=Date.now()) {
  const runs = await inventory(root,now);
  if (!runs.length) { console.log('暂无 Agent 链路。记录位置 '+root); return; }
  const [cmd,id] = args;
  if (cmd === 'latest') return show(runs[0]);
  if (cmd === 'show') {
    const run = runs.find(item=>item.id === id);
    if (!run) throw Error('未找到该任务 ID');
    return show(run);
  }
  if (cmd && cmd !== 'list' && cmd !== 'browse') throw Error('可用命令：list、latest、show <任务ID>、browse');
  await list(runs);
  if (cmd === 'list' || !process.stdin.isTTY) return;
  const prompt = createInterface({input:process.stdin, output:process.stdout});
  try {
    const answer = (await prompt.question('输入编号或任务 ID，直接回车查看最近一次：')).trim();
    const run = answer ? runs.find(item=>item.id===answer) || (/^[1-9]\d*$/.test(answer) && runs[Number(answer)-1]) : runs[0];
    if (!run) throw Error('未找到该任务');
    await show(run);
  } finally { prompt.close(); }
}
if (require.main === module) main(process.argv.slice(2)).catch(error=>{
  console.error(printable(error.message));
  process.exitCode=1;
});
module.exports={inventory,events,format,main};
