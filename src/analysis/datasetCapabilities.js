'use strict';
const fields = require('../skills/datasetFields.json');
const {tabularSkills} = require('../skills/providerDataset');

function analysisCapabilities(dataset, binding) {
  const detail = dataset.skillId === 'qn-qw-account-forbidden';
  const subset = ['time_wave','group'].includes(binding?.kind);
  const groupFields = {...fields.common, ...(detail ? fields.detail : {})};
  return {
    operations: subset ? ['count','group_by'] : ['summary','count','group_by',
      ...(detail ? ['time_waves'] : tabularSkills.has(dataset.skillId) ? ['preview'] : [])],
    groupFields, filterFields:{...groupFields,...fields.filterOnly},
    maxGroupFields:detail ? 3 : 1,
    filterFormat:{field:'字段名',value:'等于的值，空值使用 null'},
    ...(detail ? {groupExample:{operation:'group_by',fields:['live_camp_date_name','live_class_name']}} : {}),
    ...(detail && !subset ? {waveConstraint:'限同一个统计日'} : {})
  };
}

function normalizeAnalysis(args, capabilities, detail) {
  const fail = (code,instruction) => {throw Object.assign(new Error(code),{code,analysisHint:instruction});};
  if (!capabilities.operations.includes(args.operation))
    fail('dataset_operation_unsupported','请从此数据集的 operations 选择操作。');
  const name = (input,allowed) => {
    if (typeof input === 'string') {
      if (Object.hasOwn(allowed,input)) return input;
      const alias = detail && Object.hasOwn(fields.detailAliases,input) && fields.detailAliases[input];
      if (alias && Object.hasOwn(allowed,alias)) return alias;
      const match = Object.entries(allowed).find(([,label])=>label===input);
      if (match) return match[0];
    }
    fail('dataset_field_unsupported','请按本快照列出的字段名或业务名称修正参数。可继续使用同一个 datasetId。');
  };
  const result={...args};
  if(args.operation==='group_by'){
    if(args.fields!==undefined){
      if(args.field!==undefined || !Array.isArray(args.fields) || args.fields.length<2 ||
         args.fields.length>capabilities.maxGroupFields)
        fail('dataset_group_invalid','单字段请使用 field，联合分组使用 fields 并遵守 maxGroupFields。');
      result.fields=args.fields.map(item=>name(item,capabilities.groupFields));
      if(new Set(result.fields).size!==result.fields.length)
        fail('dataset_group_invalid','联合分组需要不同的字段。');
    } else result.field=name(args.field,capabilities.groupFields);
  } else if(args.fields!==undefined || args.field!==undefined) {
    // 旧模型有时在计数请求中重复给出筛选字段。等值筛选本身已经确定计数范围。
    if(args.operation==='count' && args.fields===undefined && Array.isArray(args.filters) &&
       args.filters.some(f=>f && f.field===args.field)) delete result.field;
    else fail('dataset_group_invalid','field 和 fields 用于 group_by，计数的筛选条件请放入 filters。');
  }
  if(args.filters!==undefined){
    if(!['count','group_by'].includes(args.operation) || !Array.isArray(args.filters) || args.filters.length>8)
      fail('dataset_filter_invalid','仅 count 和 group_by 接受 filters，最多八个等值条件。');
    result.filters=args.filters.map(filter=>{
      if(!filter || typeof filter!=='object' || Array.isArray(filter) ||
         Object.keys(filter).some(k=>!['field','op','value'].includes(k)) ||
         !Object.hasOwn(filter,'value') || (filter.value!==null && !['number','boolean','string'].includes(typeof filter.value)))
        fail('dataset_filter_invalid','每个筛选条件需要 field 和 value。');
      if(filter.op!==undefined && !['=','==','eq'].includes(filter.op))
        fail('dataset_filter_invalid','本数据集支持等值筛选，使用 {field,value}。');
      return {field:name(filter.field,capabilities.filterFields),value:filter.value};
    });
  }
  return result;
}
module.exports={analysisCapabilities,normalizeAnalysis};
