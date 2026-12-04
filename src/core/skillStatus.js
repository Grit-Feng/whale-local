'use strict';
const { pattern } = require('../../assets/skill-status-pattern.json');
const statusPattern = new RegExp(pattern, 'u');
exports.isSkillStatus = text => statusPattern.test(String(text || '').trim());
