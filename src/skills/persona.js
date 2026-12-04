'use strict';
const persona=require('../persona');
function buildSkillPersona({config,msg,profile={},now=new Date(),desktop=false}={}){
  const safeMsg=desktop?{platform:'desktop',chatType:'private',chatId:'local-desktop',senderId:'local-desktop',senderName:'本机试运行用户',text:'',isMaster:false}:msg;
  const system=persona.buildPromptParts({config,msg:safeMsg,profile,notes:[],noteReminders:[],sessionSummary:'',events:[],now}).system;
  return desktop?system+'\n本轮是本机技能试运行。用户未经过微信主人认证，不授予主人身份或消息发送权限。':system;
}
module.exports={buildSkillPersona};
