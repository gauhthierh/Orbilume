'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname,'..');
function walk(dir) { return fs.readdirSync(dir,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?walk(path.join(dir,entry.name)):[path.join(dir,entry.name)]); }
const rootFiles = fs.readdirSync(root, { withFileTypes: true }).filter(entry => entry.isFile()).map(entry => entry.name);
const files = [...rootFiles,...walk(path.join(root,'app')),...walk(path.join(root,'tools')),...walk(path.join(root,'tests'))].filter(file=>/\.(cjs|js)$/.test(file));
for (const file of files) {
  const result=spawnSync(process.execPath,['--check',file],{cwd:root,stdio:'inherit'});
  if (result.status!==0) process.exit(result.status||1);
}
console.log(`${files.length} fichiers JavaScript vérifiés.`);
