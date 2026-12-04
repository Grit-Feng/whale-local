'use strict';
const {createHash, randomUUID} = require('node:crypto');
const {collectFacts} = require('./resultFacts');

const tabularSkills = new Set(['qn-qw-ban-wave', 'qn-xiaobai-live', 'qn-xiaobai-chat', 'ewp-wechat-chat', 'qn-mingli-xiaoyuan']);
const fault = code => Object.assign(new Error(code), {code});
function providerSnapshotArgs(toolName,args) {
  const criteria = Object.entries(args).filter(([k]) => !['offset','limit'].includes(k)).sort(([a],[b]) => a.localeCompare(b));
  const queryHash = createHash('sha256').update(JSON.stringify(criteria)).digest('hex');
  return {offset:args.offset || 0, tool:toolName, queryHash};
}
function isSnapshotRefresh(question) {
  if(/(?:之前|刚才|上次|刚刚).{0,12}(?:怎么|是否|有没有|为什么|刷新.{0,3}[吗没]|重新.{0,8}[吗没])|(?:是否|有没有|为什么|怎么)(?:已经|刚才|之前|要)?刷新/u.test(question))return false;
  const withoutNegation=String(question||'').replace(/(?:不用|不要|无需|别)(?:再|重新)?(?:刷新|拉取|取数)(?:数据|缓存|快照)?/gu,'');
  return /刷新(?:数据|缓存|快照)?|重新(?:从源端|从原始数据源)?(?:拉取|拉一遍|取数)|强制更新数据/u.test(withoutNegation);
}

// The legacy forbidden-detail reducer has a fixed grain and fixed columns.
// Other registered tools use their own tabular result and parameter contract.
async function queryProviderDataset({skills, skillId, toolName, args, context, question, executable,
  signal, authorize, deadline, runId = randomUUID(), first, reserved}) {
  const tool = executable.tools.find(t => t.function.name === toolName);
  if (!tool || !tabularSkills.has(skillId)) throw fault('tool_denied');
  const paginated = Object.hasOwn(tool.function.parameters.properties, 'offset');
  const fetchPage = async params => {
    await authorize();
    const response = await skills.executeTool({skillId, toolName, arguments:params, context, question, runId, signal});
    if (!response.ok) throw fault(['permission_denied','forbidden'].includes(response.error?.code)?'upstream_permission_denied':response.error?.code || 'tool_failed');
    return response;
  };
  let notice = null;
  const page = response => {
    const data = response.data;
    if (!Array.isArray(data?.rows)) throw fault('invalid_page');
    if (data.notice || (!paginated && data.has_more === true)) {
      // A source notice can echo the filters or personal details from this query.
      notice = skillId === 'qn-mingli-xiaoyuan' || !data.notice
        ? '上游提示结果可能不完整。' : String(data.notice).slice(0, 500);
    }
    return {ok:true, data:{...data, has_more:paginated ? data.has_more : false}};
  };
  const store = skills.datasets;
  const dataset = reserved || await store.create({context, skillId, version:executable.version, runId,
    args:providerSnapshotArgs(toolName,args), signal});
  let coverage;
  try {
    const initial = page(first || await fetchPage(args));
    const result = await collectFacts({first:initial, args, authorize, signal, deadline,
      maxPages:200, maxRows:100000, maxBytes:128*1024*1024, fields:[],
      fetchPage:async params => page(await fetchPage(params)),
      onPage:async p => {
        // Non-paginated rosters can contain more than 500 rows in one response.
        for (let n=0; n<Math.max(1,p.rows.length); n+=500) {
          await authorize();
          await store.appendPage(dataset.id, {...p, rows:p.rows.slice(n,n+500), offset:p.offset+n, context, signal});
        }
      }});
    coverage = result.coverage;
    if (notice) Object.assign(coverage, {complete:false, partialReason:'source_notice',notice});
    await authorize();
    const completed = await store.finalize(dataset.id, {context,status:coverage.complete?'complete':'partial',coverage,signal});
    coverage = completed.coverage;
    const {facts} = await store.analyze(dataset.id, {context,operation:'summary',signal});
    const archive = await store.recordSummary({context,skillId,version:executable.version,runId,datasetId:dataset.id,
      status:coverage.complete?'success':'partial',coverage,facts,source:'remote',signal});
    const {result:projection} = await store.analyze(dataset.id,{context,operation:'preview',signal});
    await authorize();
    return {dataset:completed, datasetId:dataset.id, facts:{...facts, projection}, comparison:archive.comparison};
  } catch (e) {
    await store.finalize(dataset.id,{context,status:signal?.aborted?'cancelled':'failed',
      coverage:coverage || {complete:false,partialReason:'page_failed'},signal:AbortSignal.timeout(3000)}).catch(()=>{});
    throw e;
  }
}
module.exports = {tabularSkills,queryProviderDataset,providerSnapshotArgs,isSnapshotRefresh};
