'use strict';

const manifest = require('./manifest');
const skillhubCatalog = require('./skillhubCatalog');

const CONTRACT_RE = /^[a-z][a-z0-9-]{2,79}$/;
const PROVIDER_RE = /^[a-z][a-z0-9-]{1,39}$/;

function invalid(message, code = 'invalid_provider_manifest') {
  throw Object.assign(new Error(message), { code, statusCode: 409 });
}

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function matches(schema, value) {
  if (schema.enum && !schema.enum.includes(value)) return false;
  if (schema.anyOf && !schema.anyOf.some(branch=>matches(branch,value))) return false;
  if (schema.required && (!value || schema.required.some(key=>!Object.hasOwn(value,key)))) return false;
  if (schema.type === 'string') {
    if (typeof value !== 'string' || value.length < schema.minLength) return false;
    if (schema.pattern && !new RegExp(schema.pattern).test(value)) return false;
    if (schema.format === 'date') return /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0,10)===value;
  }
  if (schema.type === 'boolean') return typeof value === 'boolean';
  if (schema.type === 'integer') return Number.isSafeInteger(value) && !(value<schema.minimum || value>schema.maximum);
  if (schema.type === 'array') return Array.isArray(value) && !(value.length<schema.minItems || value.length>schema.maxItems) && (!schema.items || value.every(item=>matches(schema.items,item)));
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
    const props = schema.properties || {};
    return Object.entries(value).every(([key,v])=>Object.hasOwn(props,key) ? matches(props[key],v) : schema.additionalProperties!==false);
  }
  return true;
}
function validateArguments(schema,value) {return schema?.type==='object' && matches(schema,value);}

/**
 * In-process registry for managed data providers. Registration is deliberately
 * declarative: it carries public schemas and a dataset contract, never a path,
 * command, URL or credential. Adapters remain application-owned code.
 */
class ProviderRegistry {
  constructor() {
    this.providers = new Map();
    this.register({
      providerId: 'skillhub', adapter: 'skillhub',
      skills: [{ skillId: manifest.ID, datasetContract: 'forbidden-detail-v1', tools: manifest.tools }, ...skillhubCatalog.skills],
    });
  }

  register(definition) {
    if (!definition || typeof definition !== 'object' || Array.isArray(definition)) invalid('Provider清单必须为对象');
    const { providerId, adapter, skills } = definition;
    if (typeof providerId !== 'string' || !PROVIDER_RE.test(providerId)) invalid('Provider标识无效');
    if (typeof adapter !== 'string' || !PROVIDER_RE.test(adapter) || adapter !== 'skillhub') invalid('Provider适配器未注册', 'unsupported_provider');
    if (!Array.isArray(skills) || !skills.length || skills.length > 100) invalid('Provider技能清单无效');
    const normalized = skills.map(skill => {
      if (!skill || typeof skill !== 'object' || typeof skill.skillId !== 'string' || !/^[a-z0-9][a-z0-9-]{0,79}$/.test(skill.skillId)) invalid('技能标识无效');
      if (typeof skill.datasetContract !== 'string' || !CONTRACT_RE.test(skill.datasetContract)) invalid('缺少受支持的数据契约', 'unsupported_dataset_capability');
      if (!Array.isArray(skill.tools) || !skill.tools.length || skill.tools.length > 30) invalid('公开工具Schema无效');
      const tools = skill.tools.map(tool => {
        if (!tool || tool.type !== 'function' || !tool.function || typeof tool.function.name !== 'string' || !/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(tool.function.name)) invalid('工具Schema无效');
        return clone(tool);
      });
      return { skillId: skill.skillId, version: typeof skill.version === 'string' ? skill.version.slice(0, 80) : null, datasetContract: skill.datasetContract, tools };
    });
    if (new Set(normalized.map(x => x.skillId)).size !== normalized.length) invalid('Provider技能不能重复');
    this.providers.set(providerId, { providerId, adapter, skills: normalized });
    return this.get(providerId);
  }

  get(providerId) { const provider = this.providers.get(providerId); return provider ? clone(provider) : null; }

  resolve({ providerId = 'skillhub', skillId } = {}) {
    const provider = this.providers.get(providerId);
    if (!provider) invalid('Provider未注册', 'unsupported_provider');
    const skill = provider.skills.find(item => item.skillId === skillId);
    if (!skill) invalid('技能未声明数据契约', 'unsupported_dataset_capability');
    return clone({ ...skill, providerId: provider.providerId, adapter: provider.adapter });
  }
}

module.exports = { ProviderRegistry, CONTRACT_RE, validateArguments };
