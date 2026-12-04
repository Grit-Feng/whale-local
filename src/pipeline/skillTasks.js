'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isSkillStatus } = require('../core/skillStatus');
const sevenDays = 7 * 86400000;
const running = new Set();
function scopeKey(context) {
  const { accountId, chatType, chatId, senderId } = context;
  return crypto.createHash('sha256').update(JSON.stringify([accountId,chatType,chatId,senderId])).digest('hex');
}
function saveTask(dataDir, task) {
  if (!dataDir) return;
  const dir = path.join(dataDir,'skill-tasks',scopeKey(task));
  fs.mkdirSync(dir,{recursive:true,mode:0o700});
  const dest = path.join(dir,task.runId+'.json');
  const tmp = dest+'.tmp';
  fs.writeFileSync(tmp, JSON.stringify(task), {mode:0o600});
  fs.renameSync(tmp,dest);
}
function readTasks(dir,now) {
  if (!fs.existsSync(dir)) return [];
  const tasks=[];
  for (const entry of fs.readdirSync(dir,{withFileTypes:true})) {
    if (!entry.isFile() || !/^[a-f0-9-]{36}\.json$/.test(entry.name)) continue;
    const file=path.join(dir,entry.name);
    try {
      const task=JSON.parse(fs.readFileSync(file,'utf8'));
      if (task.updatedAt <= now-sevenDays) {fs.unlinkSync(file);continue;}
      if (task.status==='running' && !running.has(task.runId)) task.status='interrupted';
      tasks.push(task);
    } catch (error) { if(error.code!=='ENOENT') throw error; }
  }
  return tasks;
}
function recentTasks(dataDir,context,now=Date.now()) {
  if (!dataDir || context.chatType!=='private') return [];
  return readTasks(path.join(dataDir,'skill-tasks',scopeKey(context)),now)
    .filter(t=>t.receivedAt<=now && scopeKey(t)===scopeKey(context))
    .sort((a,b)=>b.receivedAt-a.receivedAt);
}
function latestTask(dataDir,context,now=Date.now()) {
  return recentTasks(dataDir,context,now)[0] || null;
}
function listReportRuns(dataDir,now=Date.now()) {
  const root=path.join(dataDir,'skill-tasks');
  if(!fs.existsSync(root)) return [];
  const rows=[];
  for (const scope of fs.readdirSync(root,{withFileTypes:true})) {
    if(!scope.isDirectory() || !/^[a-f0-9]{64}$/.test(scope.name)) continue;
    for(const {runId,taskId,status,updatedAt,accountId,chatId} of readTasks(path.join(root,scope.name),now)) {
      rows.push({runId,taskId,status,updatedAt,accountId,chatId});
    }
  }
  return rows.sort((a,b)=>b.updatedAt-a.updatedAt);
}
function pruneTasks(dataDir,match=null,now=Date.now()) {
  const root=path.join(dataDir,'skill-tasks');
  if(!fs.existsSync(root)) return;
  for(const scope of fs.readdirSync(root,{withFileTypes:true})){
    if(!scope.isDirectory() || !/^[a-f0-9]{64}$/.test(scope.name)) continue;
    const dir=path.join(root,scope.name);
    for(const entry of fs.readdirSync(dir,{withFileTypes:true})){
      if(!entry.isFile() || !/^[a-f0-9-]{36}\.json(?:\.tmp)?$/.test(entry.name)) continue;
      const file=path.join(dir,entry.name);
      if(fs.statSync(file).mtimeMs<=now-sevenDays){fs.unlinkSync(file);continue;}
      if(match && !entry.name.endsWith('.tmp')){
        const task=JSON.parse(fs.readFileSync(file,'utf8'));
        if(Object.entries(match).every(([key,value])=>task[key]===value)) fs.unlinkSync(file);
      }
    }
    if(!fs.readdirSync(dir).length) fs.rmdirSync(dir);
  }
}
async function canReadTask(task,skills,context) {
  if (!task || !task.skillIds?.length || !skills?.getExecutable) return false;
  try {
    for (const id of task.skillIds) if(!await skills.getExecutable(id,context)) return false;
    return true;
  } catch { return false; }
}
function statusReply(task,delivery) {
  if (!task) return '当前会话里没有可取回的查询结果。请告诉我要查哪一项。';
  if (task.status==='running') {
    if(task.stage==='analyzing') return '已经取到明细，正在计算统计结果。';
    if(task.stage==='has_data') return '已经取到部分数据，正在继续分析，完整报告还没有生成。';
    return '正在查询数据，完成后会把结果发到这里。';
  }
  if (task.status==='needs_input') return task.report || '这项查询还需要补充条件。';
  if (task.status==='interrupted') return '上次查询中途停止了，尚未生成报告。';
  if (task.status!=='generated') return '上次查询未能生成完整报告。';
  const summary=task.report.trim().split(/\n(?=【)/u)[0].replace(/^【[^】]+】\s*/u,'').trim();
  const brief=summary.length>220 ? summary.slice(0,219)+'…' : summary;
  if (delivery?.status==='send_failed') return '查到了。上次完整报告发送失败。\n\n'+brief;
  if (delivery?.status==='delivery_confirmed') return '查到了，完整报告已确认送达。\n\n'+brief;
  return '查到了，完整报告的送达状态还未确认。\n\n'+brief;
}
module.exports={isSkillStatus,saveTask,recentTasks,latestTask,listReportRuns,pruneTasks,canReadTask,statusReply,running,scopeKey};
