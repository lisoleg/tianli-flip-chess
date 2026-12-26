#!/usr/bin/env node
/* 静态语法检查：抽取 index.html 内联脚本并逐块编译（只查语法，不执行） */
const fs = require('fs');
const path = require('path');

const target = path.join(__dirname, 'index.html');
const html = fs.readFileSync(target, 'utf8');
const re = /<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g;
let m, i = 0, bad = 0;
while ((m = re.exec(html))) {
  i++;
  const code = m[1];
  const line = html.slice(0, m.index).split('\n').length;
  try {
    new Function(code);
  } catch (e) {
    bad++;
    console.error(`内联脚本 #${i}（约第 ${line} 行）语法错误: ${e.message}`);
  }
}
if (bad) {
  console.error(`✗ ${bad}/${i} 个脚本块存在语法错误`);
  process.exit(1);
}
console.log(`✓ ${i} 个内联脚本块语法检查通过`);
