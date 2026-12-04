'use strict';
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
function denied(){throw Object.assign(new Error('Skill资源不可用'),{code:'resource_denied',statusCode:400});}
function resource(root,id,name='SKILL.md'){
 try{
 if(!/^[a-zA-Z0-9_-]{1,100}$/.test(id)||typeof name!=='string'||name.includes('\\')||path.isAbsolute(name)||name.split('/').some(x=>!x||x==='.'||x==='..')||!name.endsWith('.md'))denied();
 if(fs.lstatSync(root).isSymbolicLink())denied();const base=path.resolve(root),file=path.resolve(base,id,name);let cursor=base;
 for(const part of [id,...name.split('/')]){cursor=path.join(cursor,part);if(fs.lstatSync(cursor).isSymbolicLink())denied();}
 const realBase=fs.realpathSync(base),real=fs.realpathSync(file);if(!real.startsWith(realBase+path.sep)||!fs.statSync(real).isFile()||fs.statSync(real).size>100000)denied();
 return fs.readFileSync(real,'utf8');
 }catch{denied();}
}
function catalog(root){if(!fs.existsSync(root))return [];return fs.readdirSync(root,{withFileTypes:true}).filter(x=>x.isDirectory()&&!x.isSymbolicLink()).flatMap(x=>{try{const content=resource(root,x.name);const front=content.match(/^---\s*\n([\s\S]*?)\n---/);const value=k=>front?.[1].match(new RegExp('^'+k+':\\s*(.+)$','m'))?.[1]?.replace(/^['"]|['"]$/g,'')||'';let config={};const file=path.join(root,x.name,'agent-profile.json');if(fs.existsSync(file)){if(fs.lstatSync(file).isSymbolicLink())denied();config=JSON.parse(fs.readFileSync(file,'utf8'));}const entries=[['SKILL.md',content],['agent-profile.json',JSON.stringify(config)]];const walk=(dir,rel='')=>{for(const f of fs.readdirSync(dir,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name))){if(f.isSymbolicLink())denied();const key=rel+f.name;if(f.isDirectory())walk(path.join(dir,f.name),key+'/');else if(key.endsWith('.md')&&key!=='SKILL.md')entries.push([key,resource(root,x.name,key)]);}};walk(path.join(root,x.name));return [{id:x.name,name:config.name||value('name')||x.name,description:value('description'),content,version:crypto.createHash('sha256').update(JSON.stringify(entries)).digest('hex'),requiresData:config.requiresData===true,requiredDimensions:Array.isArray(config.requiredDimensions)?config.requiredDimensions.filter(v=>typeof v==='string').slice(0,100):[]}];}catch{return [];}});}
module.exports={catalog,resource};
