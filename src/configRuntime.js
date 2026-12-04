'use strict';
// Configuration-only runtime: never instantiate the chat store, bot, gateways or schedulers.
const { SkillService } = require('./skills/service');
const { SkillRunner } = require('./skills/runner');
const { SkillConversationStore, collectSecrets } = require('./skills/conversationStore');
const { loadConfig } = require('./infra/config');
const { createLogger } = require('./infra/logger');
const { DeepSeekClient } = require('./llm/client');
const persona = require('./persona/store');
const { ReminderService } = require('./services/reminderService');
function createConfigRuntime({ root, env = process.env } = {}) {
  const config = loadConfig({ root, env, readOnly: true });
  Object.defineProperty(config, 'readOnly', { value: true });
  persona.apply(config, persona.load(config));
  const logger = createLogger({ level: 'warn', file: null });
  const skills = new SkillService({ root: root || config.paths.root, config, logger });
  const llm = new DeepSeekClient({ config, logger });
  const skillConversations = new SkillConversationStore({ root: root || config.paths.root, dataDir: config.paths.dataDir, secrets: () => collectSecrets({ config, apiKey: llm.apiKey }) });
  skills.startDatasetCleanup();
  const skillRunner = new SkillRunner({ service: skills, llm, conversationStore: skillConversations });
  const skillSchedules = new (require('./skills/scheduler').SkillScheduleService)({root:root||config.root,config,skills,llm,runner:skillRunner,configOnly:true});
  const memorySync=new (require('./memorySync/service').MemorySyncService)({root:root||config.root,config,targets:args=>skillSchedules.targets(args)});
  const relations=new (require('./relations/service').RelationService)({root:root||config.root,config,targets:args=>skillSchedules.targets(args)});
  return { memorySync, relations, skillSchedules, config, configOnly: true, logger, skills, llm, skillConversations, skillRunner,
    reminders: new ReminderService(config), gateways: new Map(),
    startedAt: Date.now(), version: require('../package.json').version };
}
const allowed = new Set([
  'GET /api/analysis/profiles','GET /api/analysis/profile','POST /api/analysis/profile','POST /api/analysis/runs','GET /api/analysis/run','GET /api/analysis/runs','POST /api/analysis/cancel',
  'GET /api/memory-sync/config','POST /api/memory-sync/config','GET /api/memory-sync/targets','GET /api/memory-sync/status','POST /api/memory-sync/history','POST /api/memory-sync/sync','POST /api/memory-sync/cancel','POST /api/memory-sync/stop',
  'GET /api/relations','GET /api/relations/roles','GET /api/relations/detail','GET /api/relations/targets','POST /api/relations/save','POST /api/relations/remove',
  'GET /api/skills/conditions','GET /api/skills/conditions/detail','GET /api/skills/conditions/runs','GET /api/skills/conditions/targets',
  'POST /api/skills/conditions/parse','POST /api/skills/conditions/create','POST /api/skills/conditions/update','POST /api/skills/conditions/state','POST /api/skills/conditions/test',
  'GET /api/skills/schedules','GET /api/skills/schedules/detail','GET /api/skills/schedules/runs','GET /api/skills/schedules/targets',
  'POST /api/skills/schedules/create','POST /api/skills/schedules/update','POST /api/skills/schedules/state','POST /api/skills/schedules/test',
  'GET /api/skills/targets', 'GET /api/skills', 'GET /api/skills/detail', 'GET /api/skills/runs',
  'POST /api/skills/inspect', 'POST /api/skills/install', 'POST /api/skills/config', 'POST /api/skills/remove', 'POST /api/skills/test',
  'POST /api/stickers/import-presets', 'GET /api/status', 'GET /api/recent', 'GET /api/config', 'POST /api/config', 'POST /api/config/reset',
  'GET /api/settings', 'POST /api/settings', 'GET /api/features', 'POST /api/features',
  'GET /api/persona', 'POST /api/persona', 'GET /api/persona/presets', 'GET /api/persona/preset', 'POST /api/persona/preset',
  'GET /api/reminders', 'POST /api/reminders/cancel',
  'GET /api/moments/settings', 'POST /api/moments/settings'
]);
module.exports = { createConfigRuntime, allowed };
