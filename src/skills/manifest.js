'use strict';
const ID = 'qn-qw-account-forbidden';
const lists = ['corp_names','qw_accounts','qw_names','sale_names','sales_account_ids','forbidden_types','camp_names',
  'class_names','dept_paths_l2','account_roles','real_names','host_platforms','last_login_devices',
  'private_kw_levels','group_kw_levels','camp_prefixes','ban_sources'];
const flags = ['is_new','is_deleted','is_forever_forbidden','is_yunque','real_name_banned','is_juzi','is_hosted','same_script_burst','is_first_ban'];
const properties = {
  start_day:{type:'string',description:'必填统计起始日 YYYY-MM-DD。用户未提供日期必须追问，不可默认。'},
  end_day:{type:'string',description:'必填统计结束日 YYYY-MM-DD，跨度不超过366天。'},
  order_by:{type:'string',enum:['stat_date','forbidden_time','created_time','total_forbidden_cnt','current_friend_num',
    'send_cnt_1h','send_cnt_day','peak_1m','notice_cnt','recover_time','camp_add_friend_n','ban_group_n']},
  order:{type:'string',enum:['asc','desc']}, limit:{type:'integer',minimum:1,maximum:500},offset:{type:'integer',minimum:0},include_total:{type:'boolean'}
};
for (const key of lists) properties[key] = {type:'array',maxItems:200,items:{type:'string'}};
for (const key of flags) properties[key] = {type:'string',enum:['是','否']};
const tools = [{type:'function',function:{name:'forbidden_detail',description:'按明确日期范围查询企微账号封禁明细；返回统计日账号明细，不等于独立账号数。',parameters:{type:'object',properties,required:['start_day','end_day'],additionalProperties:false}}}];
function validate(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) return {code:'invalid_arguments',message:'工具参数必须为对象'};
  const missing = ['start_day','end_day'].filter(k=>!args[k]);
  if (missing.length) return {code:'needs_input',message:'请提供要查询的起始日期和结束日期（YYYY-MM-DD，范围不超过366天）。',missing};
  for (const [key,value] of Object.entries(args)) {
    const s = properties[key];
    if (!s) return {code:'invalid_arguments',message:'包含不支持的查询字段'};
    if (s.type === 'array' ? !Array.isArray(value) || value.length>200 || value.some(x=>typeof x!=='string'||x.length>500) : s.type === 'integer' ? !Number.isSafeInteger(value)||value<(s.minimum||0)||value>(s.maximum||Number.MAX_SAFE_INTEGER) : typeof value !== s.type) return {code:'invalid_arguments',message:'查询字段类型或范围不正确：'+key};
    if (s.enum && !s.enum.includes(value)) return {code:'invalid_arguments',message:'查询字段取值不正确：'+key};
  }
  const day = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
  if (!day(args.start_day)||!day(args.end_day)) return {code:'invalid_arguments',message:'日期须为合法的 YYYY-MM-DD'};
  const days=(Date.parse(args.end_day)-Date.parse(args.start_day))/86400000;
  if (days<0||days>=366) return {code:'needs_input',message:'请提供顺序正确且不超过366天的日期范围。'};
  return null;
}
module.exports={ID,tools,validate};
