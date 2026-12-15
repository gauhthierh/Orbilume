'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const child = spawn(process.execPath, ['--test', ...process.argv.slice(2), 'script.integration.test.js', 'startup.integration.test.js'], {
  cwd: path.resolve(__dirname, '..'), stdio: 'inherit', windowsHide: true,
  env: { ...process.env, COMET_OFFLINE_TESTS: '1' }
});
child.once('error', error => { console.error(error.message); process.exitCode = 1; });
child.once('exit', (code, signal) => { process.exitCode = signal ? 1 : code ?? 1; });
