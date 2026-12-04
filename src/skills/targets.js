'use strict';
// Skill scope selectors read only metadata already produced by the bridge. They
// never scan/decrypt WeChat databases or switch the active WeChat account.
const fs = require('node:fs');
const path = require('node:path');
const { fileFor } = require('../services/contactPartitions');

function scopeError(code, message, statusCode = 400) {
  return Object.assign(new Error(message), { code, statusCode });
}
function accountIdValid(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}$/.test(id) && id !== '.' && id !== '..';
}
function groupIdValid(id) {
  return typeof id === 'string' && /^[^\s\\/:\x00-\x1f]{1,120}@chatroom$/i.test(id);
}
function metadata(file) {
  try {
    if (fs.statSync(file).size > 4 * 1024 * 1024) throw Error('oversized');
    const result = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (!result || typeof result !== 'object' || Array.isArray(result)) throw Error('invalid');
    return result;
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw scopeError('targets_storage_failed', '微信账号或群目录缓存无法读取，请到微信连接页检查。', 500);
  }
}
function boundText(value, length = 120) {
  return typeof value === 'string' ? value.replace(/[\x00-\x1f]/g, '').slice(0, length) : '';
}
function accountRules(scope) {
  return scope?.accountGroups && typeof scope.accountGroups === 'object' && !Array.isArray(scope.accountGroups)
    ? scope.accountGroups : {};
}
function readTargets({ config, liveAccountId = '', liveAccountName = '', accountId = '', q = '', skill } = {}) {
  const dataDir = config.paths?.dataDir || path.join(config.root, 'data');
  const accountCache = metadata(path.join(dataDir, 'accounts.json'));
  if (accountCache && !Array.isArray(accountCache.accounts)) throw scopeError('targets_storage_failed','账号目录缓存格式无效',500);
  let latest = null, latestError = null;
  try {
    latest = metadata(path.join(dataDir, 'contacts-cache.json'));
    if (latest && (!Array.isArray(latest.items) || !accountIdValid(latest.account))) throw Error('invalid');
  } catch { latest = null; latestError = '最近账号目录缓存无法读取'; }
  const current = accountIdValid(liveAccountId) ? liveAccountId : '';
  const byId = new Map();
  const add = (id, name = '', wxid = '') => {
    if (!accountIdValid(id)) return;
    const old = byId.get(id);
    byId.set(id, { id, name: boundText(name) || old?.name || id, wxid: boundText(wxid) || old?.wxid || '', current: id === current, connected: id === current });
  };
  for (const row of accountCache?.accounts || []) add(row.account,row.nick,row.wxid);
  if (latest) add(latest.account);
  for (const id of Object.keys(accountRules(skill?.scope))) add(id);
  for (const id of skill?.scope?.privateAccountIds || []) add(id);
  for (const id of skill?.scope?.groupAccountIds || []) add(id);
  for (const target of skill?.scope?.groupTargets || []) add(target.accountId);
  if (current) add(current,liveAccountName);
  if (accountId && !byId.has(accountId)) throw scopeError('unknown_account','此账号尚无可靠的本机记录。',409);
  const search = String(q).slice(0,100).toLowerCase();
  const allGroups = [], directoryStatuses = [];
  for (const account of byId.values()) {
    let cache = null, cacheStatus = 'missing', error = '';
    try {
      cache = metadata(fileFor(dataDir, account.id));
      if (cache && (cache.account !== account.id || !Array.isArray(cache.items))) throw Error('invalid partition');
      if (!cache) {
        if (latestError) throw Error(latestError);
        if (latest?.account === account.id) cache = latest;
        else if (latest) cacheStatus = 'mismatch';
      }
      if (cache) cacheStatus = account.connected ? 'live' : 'cached';
    } catch { cache = null; cacheStatus = 'error'; error = '此账号的群目录缓存损坏或无法读取。'; }
    directoryStatuses.push({accountId:account.id,cacheStatus,updatedAt:cache?Number(cache.updatedAt)||0:0,available:!!cache,message:error || (!cache?'此账号尚无可用群目录缓存。':'')});
    const seen = new Set();
    for (const row of cache?.items || []) {
      const id = row.wxid || row.username;
      if (!groupIdValid(id) || seen.has(id)) continue;
      seen.add(id);
      const name = boundText(row.name || row.nick_name || row.nickName), remark = boundText(row.remark);
      const label = remark || name || id;
      if (search && ![account.id,account.name,id,name,remark].some(v=>v.toLowerCase().includes(search))) continue;
      allGroups.push({accountId:account.id,accountName:account.name,id,name,remark,label});
    }
  }
  allGroups.sort((a,b)=>a.accountName.localeCompare(b.accountName,'zh-CN')||a.label.localeCompare(b.label,'zh-CN')||a.accountId.localeCompare(b.accountId)||a.id.localeCompare(b.id));
  const selectedAccountId = accountId || current || '';
  const selected = directoryStatuses.find(x=>x.accountId===selectedAccountId);
  const groupState = groupView(skill?.scope);
  return {
    accounts:[...byId.values()],currentAccountId:current,selectedAccountId,
    connected:!!selectedAccountId&&selectedAccountId===current,canConfigureGroups:!!selectedAccountId,
    groupsAvailable:!!selected?.available,cacheStatus:selected?.cacheStatus||'missing',updatedAt:selected?.updatedAt||0,
    groups:allGroups.filter(x=>x.accountId===selectedAccountId).map(({id,name,remark,label})=>({id,name,remark,label})),
    allGroups,directoryStatuses,message:!byId.size?'暂无本机微信账号记录。':selected?.message||'',
    legacyPrivateNeedsAccountBinding:skill?.scope?.private===true&&!Object.hasOwn(skill.scope,'privateAccountIds'),
    legacyNeedsAccountBinding:!!skill?.scope?.groups&&!Object.keys(accountRules(skill?.scope)).length,
    legacyGroupModeConflict:groupState.groupMode==='legacy',
  };
}

function normalizeRule(rule) {
  if (!rule || typeof rule !== 'object' || Array.isArray(rule) || Object.keys(rule).some(k => !['enabled', 'restrictToSelected', 'groupIds'].includes(k))) throw scopeError('invalid_scope', '群聊规则字段无效');
  if (typeof rule.enabled !== 'boolean' || typeof rule.restrictToSelected !== 'boolean' || !Array.isArray(rule.groupIds) || rule.groupIds.length > 200 || rule.groupIds.some(id => !groupIdValid(id))) throw scopeError('invalid_scope', '群聊规则需包含启用、指定范围开关及有效群 ID 列表');
  const out = { enabled: rule.enabled, restrictToSelected: rule.restrictToSelected, groupIds: [...new Set(rule.groupIds)] };
  if (out.enabled && out.restrictToSelected && !out.groupIds.length) throw scopeError('groups_required', '指定群聊调用至少需要选择一个群。');
  return out;
}
function validStoredScope(scope) {
  if (!scope || typeof scope !== 'object' || Array.isArray(scope) || typeof scope.private !== 'boolean') return false;
  if ('privateAccountIds' in scope && (!Array.isArray(scope.privateAccountIds) || scope.privateAccountIds.length > 200 || scope.privateAccountIds.some(id => !accountIdValid(id)))) return false;
  if ('groups' in scope && typeof scope.groups !== 'boolean') return false;
  if ('groupIds' in scope && (!Array.isArray(scope.groupIds) || scope.groupIds.some(id => !groupIdValid(id)))) return false;
  if (Object.hasOwn(scope,'groupMode')) { try { validateGroupFields(scope); } catch { return false; } }
  if (!('accountGroups' in scope)) return true; // Legacy state stays readable but never grants groups.
  const rules = scope.accountGroups;
  if (!rules || typeof rules !== 'object' || Array.isArray(rules) || Object.keys(rules).length > 200) return false;
  for (const [id, rule] of Object.entries(rules)) {
    if (!accountIdValid(id)) return false;
    try { normalizeRule(rule); } catch { return false; }
  }
  return true;
}
function groupView(scope) {
  if (scope && Object.hasOwn(scope,'groupMode')) return {groupMode:scope.groupMode,groupAccountIds:[...(scope.groupAccountIds||[])],groupTargets:(scope.groupTargets||[]).map(x=>({...x}))};
  const enabled = Object.entries(accountRules(scope)).filter(([,rule])=>rule.enabled);
  if (!enabled.length) return {groupMode:'off',groupAccountIds:[],groupTargets:[]};
  const all = enabled.filter(([,rule])=>!rule.restrictToSelected), selected = enabled.filter(([,rule])=>rule.restrictToSelected);
  if (all.length&&selected.length) return {groupMode:'legacy',groupAccountIds:[],groupTargets:[]};
  if (all.length) return {groupMode:'all',groupAccountIds:all.map(([id])=>id),groupTargets:[]};
  return {groupMode:'selected',groupAccountIds:[],groupTargets:selected.flatMap(([accountId,rule])=>rule.groupIds.map(groupId=>({accountId,groupId})))};
}
function validateGroupFields(scope) {
  if (!['off','all','selected'].includes(scope.groupMode)||!Array.isArray(scope.groupAccountIds)||!Array.isArray(scope.groupTargets)||scope.groupAccountIds.length>200||scope.groupTargets.length>1000) throw scopeError('invalid_scope','群聊模式和选择项无效');
  if (scope.groupAccountIds.some(id=>!accountIdValid(id))||scope.groupTargets.some(x=>!x||typeof x!=='object'||Array.isArray(x)||Object.keys(x).some(k=>!['accountId','groupId'].includes(k))||!accountIdValid(x.accountId)||!groupIdValid(x.groupId))) throw scopeError('invalid_scope','请选择有效账号和群');
  if (scope.groupMode==='off'&&(scope.groupAccountIds.length||scope.groupTargets.length)||scope.groupMode==='all'&&(!scope.groupAccountIds.length||scope.groupTargets.length)||scope.groupMode==='selected'&&(!scope.groupTargets.length||scope.groupAccountIds.length)) throw scopeError('group_mode_conflict','群模式必须互斥；全部群需选择账号，指定群需选择群。');
}
function replaceGroupScope(previous,patch,targets) {
  const keys=['groupMode','groupAccountIds','groupTargets'];
  if (!keys.every(k=>Object.hasOwn(patch,k))) throw scopeError('group_scope_incomplete','群模式与两组选择项须一起保存。');
  validateGroupFields(patch);
  const knownAccounts=new Set(targets.accounts.map(x=>x.id));
  const knownGroups=new Set(targets.allGroups.map(x=>JSON.stringify([x.accountId,x.id])));
  const old=groupView(previous);
  for(const x of old.groupTargets)knownGroups.add(JSON.stringify([x.accountId,x.groupId]));
  for(const [accountId,rule] of Object.entries(accountRules(previous)))for(const groupId of rule.groupIds)knownGroups.add(JSON.stringify([accountId,groupId]));
  if(patch.groupAccountIds.some(id=>!knownAccounts.has(id))||patch.groupTargets.some(x=>!knownAccounts.has(x.accountId)))throw scopeError('unknown_account','选择的账号尚无可靠本机记录。',409);
  if(patch.groupTargets.some(x=>!knownGroups.has(JSON.stringify([x.accountId,x.groupId]))))throw scopeError('group_directory_required','选择的群不属于对应账号的缓存目录或已保存范围。',409);
  return {groupMode:patch.groupMode,groupAccountIds:[...new Set(patch.groupAccountIds)],groupTargets:[...new Map(patch.groupTargets.map(x=>[JSON.stringify([x.accountId,x.groupId]),{accountId:x.accountId,groupId:x.groupId}])).values()]};
}
function groupAllowed(scope, accountId, groupId) {
  if (!accountIdValid(accountId)||!groupIdValid(groupId))return false;
  if (Object.hasOwn(scope,'groupMode')) {
    if(scope.groupMode==='all')return scope.groupAccountIds.includes(accountId);
    if(scope.groupMode==='selected')return scope.groupTargets.some(x=>x.accountId===accountId&&x.groupId===groupId);
    return false;
  }
  const rule=accountRules(scope)[accountId];
  return rule?.enabled===true&&(rule.restrictToSelected===false||rule.restrictToSelected===true&&rule.groupIds.includes(groupId));
}

module.exports = { readTargets, groupAllowed, accountRules, accountIdValid, groupIdValid, validStoredScope, groupView, replaceGroupScope };
