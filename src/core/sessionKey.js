'use strict';
const validAccount=value=>typeof value==='string'&&/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,119}$/.test(value)&&value!=='.'&&value!=='..';
function wechatSessionKey({accountId,chatId,chatType='private'}={}){if(!validAccount(accountId)||typeof chatId!=='string'||!chatId)return null;return `wechat:a:${encodeURIComponent(accountId)}:${chatType==='group'?'g':'u'}:${chatId}`;}
function parseWechatSessionKey(key){const match=/^wechat:a:([^:]+):([gu]):(.+)$/.exec(String(key||''));if(!match)return null;try{const accountId=decodeURIComponent(match[1]);return validAccount(accountId)?{accountId,chatId:match[3],chatType:match[2]==='g'?'group':'private'}:null;}catch{return null;}}
module.exports={wechatSessionKey,parseWechatSessionKey};
