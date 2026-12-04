'use strict';
const { loadSettings, resolveRuntime, PROVIDERS } = require('./config');

// UI masks are display-only; these are full masks and the existing maskKey formats.
function isSecretPlaceholder(value) {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  return /^[*•●]{4,}$/.test(text)
    || /^[^\s*•●]{2}\*{4}$/.test(text)
    || /^[^\s*•●]{5}\*{4}[^\s*•●]{4}$/.test(text);
}
function assertRealSecret(value) {
  if (isSecretPlaceholder(value)) {
    throw Object.assign(new Error('密钥占位符不能保存，请填写新 API Key 或保持原配置。'), { statusCode: 400 });
  }
}

// Expose presence only. Once the provider ledger exists, a removed entry stays absent.
function providerSecrets(config) {
  const saved = loadSettings(config);
  const active = resolveRuntime(config);
  const configured = String(config.provider || config.deepseek?.provider || 'deepseek');
  const present = value => Boolean(String(value || '').trim());
  const hasLedger = saved.keys && typeof saved.keys === 'object' && !Array.isArray(saved.keys);
  const result = {};
  for (const provider of Object.keys(PROVIDERS)) {
    result[provider] = provider === active.provider ? present(active.apiKey)
      : present(saved.keys?.[provider]) || (!hasLedger && (
        (provider === configured && present(config.llm?.apiKey))
        || (provider === 'deepseek' && present(config.deepseek?.apiKey || config.env?.DEEPSEEK_API_KEY))));
  }
  return result;
}
module.exports = { isSecretPlaceholder, assertRealSecret, providerSecrets };
