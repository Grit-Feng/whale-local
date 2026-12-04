'use strict';

const path = require('node:path');
const {resource} = require('../analysis/catalog');
const skillId = 'wechat-skill-format';
const root = path.resolve(__dirname, '../../assets/skills');

function wechatFormatInstructions() {
  return resource(root, skillId).replace(/^---[\s\S]*?\r?\n---\s*/, '').trim();
}

function paragraph(line, width) {
  if (line.length <= width || /^[•\d]+[.、 ]/.test(line)) return line;
  const blocks = [];
  let current = '';
  for (const sentence of line.split(/(?<=[。！？；])(?=[^”’」』])/u)) {
    if (current && current.length + sentence.length > width) {
      blocks.push(current);
      current = '';
    }
    current += sentence;
  }
  if (current) blocks.push(current);
  return blocks.join('\n\n');
}

function tableCells(line) {
  if (!/^\s*\|.*\|\s*$/u.test(line) || line.includes('\\|') || line.includes('\x60')) return null;
  return line.trim().slice(1,-1).split('|').map(cell=>cell.trim());
}

function formatTables(lines, marker) {
  const output=[];
  for (let i=0;i<lines.length;i++) {
    const headers=tableCells(lines[i]);
    const divider=headers && tableCells(lines[i+1] || '');
    if (!divider || headers.some(h=>!h) || headers.length!==divider.length ||
        !divider.every(cell=>/^:?-{3,}:?$/.test(cell))) {
      output.push(lines[i]);
      continue;
    }
    const rows=[];
    let next=i+2;
    while(next<lines.length) {
      const cells=tableCells(lines[next]);
      if (!cells || cells.length!==headers.length) break;
      rows.push(marker+' '+headers.map((header,n)=>header+'：'+cells[n]).join('；'));
      next++;
    }
    if (rows.length && !(lines[next] || '').trimStart().startsWith('|')) {
      output.push(...rows);
      i=next-1;
    } else output.push(lines[i]);
  }
  return output;
}

function formatWechatSkillReply(text, {trace} = {}) {
  const instructions = wechatFormatInstructions();
  const width = Number(instructions.match(/^- 长段分段参考：(\d+)/m)?.[1]) || 80;
  const marker = instructions.match(/^- 项目标记：(\S+)/m)?.[1] || '•';
  const normalized = String(text ?? '').replace(/\r\n?/g, '\n')
    .replace(/^[ \t]*#{1,6}[ \t]+(.+?)\s*$/gm, (_, title) => '【' + title.replace(/^【|】$/g,'') + '】')
    .replace(/\*\*([^*\n]+)\*\*/g, '$1')
    .replace(/^[ \t]*[-*][ \t]+/gm, marker + ' ')
    .replace(/(【(?:归因结论|关键数据|处理建议|结论|数据来源|统计口径|查询结果|覆盖范围)】)[ \t]*[:：]?[ \t]*/g, '\n\n$1\n');
  const result = formatTables(normalized.split('\n'),marker).map(line => paragraph(line.trimEnd(),width))
    .join('\n').replace(/(】)\n{2,}/g,'$1\n').replace(/\n{3,}/g,'\n\n').trim();
  trace?.({type:'skill_format',skillId,status:'success',inputChars:String(text ?? '').length,outputChars:result.length});
  return result;
}

module.exports = {formatWechatSkillReply,wechatFormatInstructions};
