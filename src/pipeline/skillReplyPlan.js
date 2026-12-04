'use strict';

// A model can try to submit a conversational answer before looking up the
// requested records. Review that early submission against the current catalog.
async function reviewEarlyReply({question, catalog, llm, signal, trace}) {
  const ids = catalog.map(skill => skill.id);
  const name = 'select_data_skills';
  const tool = {type:'function', function:{name, description:'识别本条请求需要实际查询的已授权数据技能。', parameters:{
    type:'object', additionalProperties:false, required:['skillIds'],
    properties:{skillIds:{type:'array', items:{type:'string', enum:ids}}}
  }}};
  const task = 'select_data_skills';
  trace?.({type:'task_start',task,availableSkills:ids,question});
  let response;
  try {
    response = await llm.completeWithTools({
    messages:[
      {role:'system',content:'只根据当前问题选择必须查询的数据技能，可多选。需要实际统计、计数或明细的重复提问也需重新查询。普通闲聊、解释用法或明确要求不查询时返回空数组。不要猜测未授权技能。'},
      {role:'user',content:JSON.stringify({question,catalog:catalog.map(({id,name,description})=>({id,name,description}))})}
    ], tools:[tool], toolChoice:'required', maxTokens:256, signal
    });
  } catch (error) {
    trace?.({type:'task_result',task,status:signal?.aborted?'cancelled':'failed',errorCode:error.code || 'model_failed'});
    throw error;
  }
  const call=(response?.message || response)?.tool_calls?.[0]?.function;
  let selection;
  if (call?.name === name) {
    try { selection=JSON.parse(call.arguments).skillIds; } catch { /* Invalid selection falls back to the existing review path. */ }
  }
  const valid=Array.isArray(selection);
  const skillIds=valid ? ids.filter(id=>selection.includes(id)) : [];
  trace?.({type:'task_result',task,status:valid?'success':'invalid_selection',skillIds,usage:response?.usage});
  return skillIds;
}

module.exports={reviewEarlyReply};
