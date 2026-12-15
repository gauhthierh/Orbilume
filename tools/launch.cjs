'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync, spawn } = require('node:child_process');
const root = path.resolve(__dirname,'..');
process.chdir(root);
// Réparer aussi le lanceur si le premier démarrage utilise Node directement.
if (process.platform === 'darwin') {
  const launcher = path.join(root, 'Lancer-Comet-macOS.command');
  try { fs.chmodSync(launcher, fs.statSync(launcher).mode | 0o100); }
  catch (error) { console.error('Droit d’exécution du lanceur Mac non réparé : ' + error.message); }
}
if (Number(process.versions.node.split('.')[0])<22) { console.error('Installez Node.js 22 ou plus récent, puis relancez Comet Studio.'); process.exit(1); }
const manifest=JSON.parse(fs.readFileSync(path.join(root,'package.json'),'utf8'));
function installNeeded() {
  try {
    for (const name of ['electron','playwright']) {
      const expected=manifest.dependencies?.[name]||manifest.devDependencies[name];
      if (require(`${name}/package.json`).version!==expected) return true;
    }
    const electron=require('electron'); return !fs.existsSync(electron);
  } catch { return true; }
}
if (installNeeded()) {
  console.log('Premier lancement : installation des composants de Comet Studio…');
  const args=['ci','--include=dev','--no-audit','--no-fund'];
  // Windows distribue npm sous la forme npm.cmd. Tous les arguments sont fixes.
  const result=spawnSync(process.platform==='win32'?'npm.cmd':'npm',args,{cwd:root,stdio:'inherit',shell:process.platform==='win32'});
  if (result.status !== 0) {
    console.error('Installation npm impossible : ' + (result.error?.message ?? result.signal ?? ('code ' + result.status)));
    process.exit(1);
  }
  // Certains environnements désactivent les scripts postinstall.
  try { if (!fs.existsSync(require('electron'))) throw new Error('Electron incomplet'); } catch {
    const installed=spawnSync(process.execPath,[path.join(root,'node_modules/electron/install.js')],{stdio:'inherit'});
    if (installed.status !== 0) {
      console.error('Installation Electron impossible : ' + (installed.error?.message ?? installed.signal ?? ('code ' + installed.status)));
      process.exit(1);
    }
  }
}
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(require('electron'), [root], { cwd: root, stdio: 'inherit', env });
child.on('error',error=>{console.error('Lancement impossible : '+error.message);process.exitCode=1;});
child.on('exit', (code, signal) => {
  if (code !== 0) console.error('Electron s’est arrêté : ' + (signal ?? ('code ' + code)));
  process.exitCode = signal ? 1 : code ?? 1;
});
