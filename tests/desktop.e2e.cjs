'use strict';
const { _electron: electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const runFile = promisify(execFile);
(async () => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(),'comet-desktop-'));
  const artifacts = path.resolve(process.env.COMET_TEST_ARTIFACTS || '.test-artifacts');
  fs.mkdirSync(artifacts,{recursive:true});
  const root = path.resolve(__dirname, '..');
  const env = { ...process.env, COMET_STUDIO_TEST_DATA: data };
  if (process.platform === 'win32') env.COMET_TEST_INSTANCE_LOCK = '1';
  const launch = () => electron.launch({
    executablePath: process.env.COMET_TEST_EXECUTABLE || undefined,
    args: [...(process.env.COMET_TEST_NO_SANDBOX ? ['--no-sandbox'] : []), ...(process.env.COMET_TEST_EXECUTABLE ? [] : [path.resolve(__dirname,'..')])],
    env, timeout:30000
  });
  let app;
  try {
    app=await launch(); let page=await app.firstWindow();
    const errors=[];page.on('pageerror',error=>errors.push(error.message));
    await page.waitForFunction(()=>document.querySelector('#start')&&!document.querySelector('#start').disabled);
    assert.equal(await page.locator('h1').first().innerText(),'Chaque session, sous contrôle.');
    if (process.platform === 'win32') {
      const executable = process.env.COMET_TEST_EXECUTABLE;
      const duplicate = () => executable
        ? runFile(executable, [], { env, timeout: 15000 })
        : runFile(process.execPath, [path.join(root, 'tools', 'launch.cjs')], {
          cwd: os.tmpdir(), env: { ...env, ELECTRON_RUN_AS_NODE: '1' }, timeout: 15000
        });
      const windows = () => app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().map(window => ({ visible: window.isVisible(), minimized: window.isMinimized() })));
      await duplicate();
      assert.deepEqual(await windows(), [{ visible: true, minimized: false }]);
      await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].minimize());
      assert.equal((await windows())[0].minimized, true);
      await duplicate();
      assert.deepEqual(await windows(), [{ visible: true, minimized: false }]);
      console.log('PASS: Windows single instance, including restore from minimized.');
    }
    await page.screenshot({path:path.join(artifacts,'dashboard.png'),fullPage:true});
    assert.equal(await page.evaluate(()=>typeof require),'undefined');
    await page.locator('[data-mode="afk"]').click();
    assert.equal(await page.locator('#limit').inputValue(), 'duration');
    await page.locator('#duration-unit').selectOption('60');
    assert.equal(await page.locator('#duration-minutes').inputValue(), '3');
    await page.locator('#duration-unit').selectOption('1');
    assert.equal(await page.locator('#duration-minutes').inputValue(), '180');
    await page.locator('#try-demo').click();
    assert.equal(await page.locator('[data-mode="afk"]').isVisible(), false);
    await page.locator('[data-mode="choose"]').click();
    await page.locator('#limit').selectOption('0');
    await page.locator('#start').click();
    await page.locator('#courses-dialog').waitFor({state:'visible'});
    await page.getByRole('button',{name:/Parcours de démonstration/}).click();
    await page.locator('#pause').click();
    await page.waitForFunction(()=>document.querySelector('#run-status').textContent==='En pause');
    await page.screenshot({path:path.join(artifacts,'paused.png'),fullPage:true});
    await page.locator('#pause').click();
    await page.waitForFunction(()=>document.querySelector('#run-status').textContent==='En cours');
    await page.locator('#stop').click();
    await page.waitForFunction(()=>document.querySelector('#run-status').textContent==='Arrêtée'&&!document.querySelector('#start').disabled);
    await page.locator('[data-mode="resume"]').click();
    await page.locator('#limit').selectOption('1');
    await page.locator('#start').click();
    await page.waitForFunction(()=>document.querySelector('#run-status').textContent==='Terminée'&&!document.querySelector('#start').disabled);
    await page.locator('.nav-item[data-view="history"]').click();
    await page.waitForFunction(()=>document.querySelectorAll('#history-rows tr').length===2);
    await page.getByRole('button',{name:'Voir le rapport'}).first().click();
    assert.match(await page.locator('#report-content').textContent(),/"demo": true/);
    await page.locator('#close-report').click();
    await page.locator('.nav-item[data-view="settings"]').click();
    await page.locator('#cdp-url').fill('[Connexion locale](http://127.0.0.1:9333/)');
    await page.locator('#save-settings').click();
    await page.waitForFunction(()=>document.querySelector('#toast').textContent==='Réglages enregistrés.');
    await page.waitForFunction(()=>document.querySelector('#cdp-url').value==='http://127.0.0.1:9333');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);
    await app.evaluate(({BrowserWindow})=>BrowserWindow.getAllWindows()[0].setSize(920,780));
    await page.screenshot({path:path.join(artifacts,'settings-small.png'),fullPage:true});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>window.innerWidth),false);
    await app.close();
    app=await launch();page=await app.firstWindow();
    await page.locator('.nav-item[data-view="settings"]').click();
    await page.waitForFunction(()=>document.querySelector('#cdp-url').value==='http://127.0.0.1:9333');
    await page.locator('.nav-item[data-view="history"]').click();
    await page.waitForFunction(()=>document.querySelectorAll('#history-rows tr').length===2);
    const exported = path.join(data, 'exported report.json');
    await app.evaluate(({ dialog }, filePath) => {
      dialog.showSaveDialog = async () => ({ canceled: false, filePath });
    }, exported);
    await page.getByRole('button', { name: 'Voir le rapport' }).first().click();
    await page.locator('#export-report').click();
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('export'));
    assert.equal(JSON.parse(fs.readFileSync(exported, 'utf8')).demo, true);
    await page.locator('#close-report').click();
    assert.deepEqual(errors,[]);

    await app.close();
    app = null;
    if (process.platform === 'win32' && !process.env.COMET_TEST_EXECUTABLE) {
      const badProfile = path.join(data, 'invalid profile');
      fs.mkdirSync(badProfile);
      fs.writeFileSync(path.join(badProfile, 'sessions'), '');
      const boot = path.join(data, 'startup-failure.cjs');
      fs.writeFileSync(boot, `
        require('electron').dialog.showErrorBox = (title, message) => console.error(title, message);
        require(${JSON.stringify(path.join(root, 'app', 'main.cjs'))});
      `);
      await assert.rejects(runFile(require('electron'), [boot], {
        env: { ...env, COMET_STUDIO_TEST_DATA: badProfile, COMET_TEST_INSTANCE_LOCK: '0' },
        timeout: 15000
      }), error => {
        assert.equal(error.code, 1, error.stderr);
        assert.match(error.stderr, /démarrage impossible/);
        assert.match(error.stderr, /EEXIST/);
        return true;
      });
      console.log('PASS: startup profile error reports the fault and exits with code 1.');
    }

    console.log('PASS: desktop launch, isolated renderer, course selection, pause/resume/stop, demo completion, reports, settings persistence and compact layout.');
  } finally {
    await app?.close().catch(()=>{});
    fs.rmSync(data,{recursive:true,force:true});
  }
})().catch(error=>{console.error(error);process.exitCode=1;});
