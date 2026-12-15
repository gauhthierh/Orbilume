'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync } = require('node:child_process');
const { once } = require('node:events');
const { createHash, randomUUID } = require('node:crypto');
const { build, Platform, Arch } = require('electron-builder');
const { _electron: electron } = require('playwright');

const root = path.resolve(__dirname, '..');

async function executableHash(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function verifyInstalledExecutable(installed, built) {
  const actual = fs.statSync(installed).size;
  const expected = fs.statSync(built).size;
  assert.equal(actual, expected, 'Le fichier Electron installé est tronqué. Vérifiez l’espace disponible sur le disque de test.');
  assert.equal(await executableHash(installed), await executableHash(built), 'Le fichier Electron installé diffère du binaire empaqueté.');
}

async function run() {
  if (process.platform !== 'win32') throw new Error('Cet essai nécessite Windows.');
  const scratchRoot = fs.realpathSync(process.env.COMET_UPDATE_TMP || os.tmpdir());
  const scratch = fs.mkdtempSync(path.join(scratchRoot, 'Comet update test '));
  const source = path.join(scratch, 'source');
  const installation = path.join(scratch, 'installation');
  const profile = path.join(scratch, 'profile');
  const productName = 'Comet Update Test ' + randomUUID().slice(0, 8);
  const packageName = productName.toLowerCase().replaceAll(' ', '-');
  const files = new Map();
  const requests = [];
  const server = http.createServer((request, response) => {
    const pathname = new URL(request.url, 'http://127.0.0.1').pathname;
    requests.push(pathname);
    const file = files.get(pathname);
    if (!file) { response.writeHead(404).end(); return; }
    response.writeHead(200, { 'Content-Length': fs.statSync(file).size });
    fs.createReadStream(file).pipe(response);
  });
  let app;
  let passed = false;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    fs.mkdirSync(source);
    for (const name of ['app', 'assets', 'build', 'package.json', 'package-lock.json', 'script.js', 'startup.js', 'assistant-panel.js', 'AssistantPanel.cs']) {
      fs.cpSync(path.join(root, name), path.join(source, name), { recursive: true });
    }
    // Ce paquet temporaire essaie le flux local dans un profil de test. Le paquet officiel
    // conserve la désactivation de l'updater pour tous les profils de test.
    const main = path.join(source, 'app', 'main.cjs');
    const mainSource = fs.readFileSync(main, 'utf8');
    const profileGuard = 'app.isPackaged && !process.env.COMET_STUDIO_TEST_DATA &&';
    const profileEntry = 'if (process.env.COMET_STUDIO_TEST_DATA) app.setPath';
    assert.ok(mainSource.includes(profileGuard));
    assert.ok(mainSource.includes(profileEntry));
    const pollInterval = 'automaticInstall ? 5 * 60 * 1000';
    assert.ok(mainSource.includes(pollInterval));
    const isolatedSource = mainSource.replace(pollInterval, 'automaticInstall ? 500')
      .replace(profileEntry, `process.env.COMET_STUDIO_TEST_DATA = ${JSON.stringify(profile)};\n${profileEntry}`);
    fs.writeFileSync(main, isolatedSource.replace(profileGuard, 'app.isPackaged && Boolean(process.env.COMET_STUDIO_TEST_DATA) &&') + `
app.once('browser-window-created', (_event, browser) => {
  if (process.argv.includes('--comet-update-e2e-ui')) return;
  browser.once('show', () => {
    fs.writeFileSync(path.join(app.getPath('userData'), 'restarted.txt'), app.getVersion());
    app.quit();
  });
});
`);
    execFileSync(process.env.ComSpec || 'cmd.exe', ['/d', '/c', 'npm ci --include=dev --no-audit --no-fund'], { cwd: source, stdio: 'inherit' });

    const manifestFile = path.join(source, 'package.json');
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    const buildConfig = { ...manifest.build };
    // Le canal de test HTTP doit être indépendant du fournisseur GitHub de production.
    delete buildConfig.publish;
    const version = manifest.version;
    const nextVersion = version.replace(/\d+$/, patch => String(Number(patch) + 1));
    assert.notEqual(nextVersion, version);
    const buildVersion = async value => {
      fs.writeFileSync(manifestFile, JSON.stringify({ ...manifest, name: packageName, version: value, build: buildConfig }));
      const output = path.join(scratch, value);
      await build({
        projectDir: source, targets: Platform.WINDOWS.createTarget(['nsis'], Arch.x64), publish: 'never',
        config: {
          ...buildConfig,
          appId: `fr.cometstudio.updatetest.${productName.split(' ').at(-1)}`,
          productName,
          win: { ...buildConfig.win, executableName: value === version ? productName : 'Orbilume Update Test' },
          directories: { output },
          nsis: { ...manifest.build.nsis, artifactName: 'Comet-Test-${version}.${ext}',
            shortcutName: productName, uninstallDisplayName: productName,
            runAfterFinish: false, createDesktopShortcut: false, createStartMenuShortcut: false },
          publish: { provider: 'generic', url: `http://127.0.0.1:${server.address().port}/` }
        }
      });
      return output;
    };
    const old = await buildVersion(version);
    const next = await buildVersion(nextVersion);
    const installer = path.join(old, `Comet-Test-${version}.exe`);
    const latest = path.join(next, 'latest.yml');
    // Commencer avec N comme dernière version, puis basculer le catalogue vers N+1.
    files.set('/latest.yml', path.join(old, 'latest.yml'));
    for (const output of [old, next]) {
      for (const name of fs.readdirSync(output).filter(name => /^Comet-Test-.*\.exe(\.blockmap)?$/.test(name))) {
        files.set('/' + name, path.join(output, name));
      }
    }
    const localData = path.join(scratch, 'local data');
    fs.mkdirSync(localData);
    const environment = {
      ...process.env, COMET_STUDIO_TEST_DATA: profile, LOCALAPPDATA: localData, TEMP: scratch, TMP: scratch
    };
    // Pour NSIS, /D=... doit rester le dernier argument et ne doit pas être entouré de guillemets.
    execFileSync(installer, ['/S', '/D=' + installation], { argv0: `"${installer}"`, env: environment, timeout: 60000, windowsVerbatimArguments: true });

    const executableName = productName + '.exe';
    const executablePath = path.join(installation, executableName);
    await verifyInstalledExecutable(executablePath, path.join(old, 'win-unpacked', executableName));
    const launch = (target = executablePath) => electron.launch({ executablePath: target, args: ['--comet-update-e2e-ui'], env: environment, timeout: 30000 });
    app = await launch();
    const page = await app.firstWindow();
    await page.waitForFunction(value => document.querySelector('#version').textContent === 'v' + value, version);
    await page.locator('#try-demo').click();
    await page.locator('#start').click();
    await page.waitForFunction(() => document.querySelector('#run-status').textContent === 'Terminée');
    await page.locator('.nav-item[data-view="settings"]').click();
    await page.locator('#cdp-url').fill('http://127.0.0.1:9333');
    await page.locator('#save-settings').click();
    await page.waitForFunction(() => document.querySelector('#toast').textContent === 'Réglages enregistrés.');
    await page.locator('.nav-item[data-view="dashboard"]').click();
    await page.locator('#limit').selectOption('0');
    await page.locator('#start').click();
    await page.waitForFunction(() => document.querySelector('#run-status').textContent === 'En cours');
    await page.locator('#pause').click();
    await page.waitForFunction(() => document.querySelector('#run-status').textContent === 'En pause');
    await page.locator('.nav-item[data-view="settings"]').click();
    files.set('/latest.yml', latest);
    try {
      await page.locator('#install-update').waitFor({ state: 'visible', timeout: 60000 });
    } catch (error) {
      throw new Error(`État de la mise à jour : ${await page.locator('#update-status').textContent()}. Fichiers demandés : ${requests.join(', ')}.`, { cause: error });
    }
    await page.locator('#install-update').click();
    await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('Terminez les sessions'));
    assert.equal(app.process().exitCode, null);
    await page.locator('.nav-item[data-view="dashboard"]').click();
    const exited = once(app.process(), 'exit', { signal: AbortSignal.timeout(60000) });
    await page.locator('#stop').click({ noWaitAfter: true }).catch(error => {
      if (!page.isClosed()) throw error;
    });
    await exited;
    app = null;

    const deadline = Date.now() + 60000;
    while (true) {
      try {
        if (fs.readFileSync(path.join(profile, 'restarted.txt'), 'utf8') === nextVersion) break;
      } catch { /* L'installateur n'a pas encore redémarré l'application. */ }
      if (Date.now() > deadline) throw new Error('La nouvelle version n’a pas confirmé son redémarrage.');
      await new Promise(resolve => setTimeout(resolve, 500));
    }
    const renamed = 'Orbilume Update Test.exe';
    const updatedExecutable = path.join(installation, renamed);
    await verifyInstalledExecutable(updatedExecutable, path.join(next, 'win-unpacked', renamed));
    assert.equal(fs.existsSync(executablePath), false, 'L’ancien exécutable doit être remplacé.');
    app = await launch(updatedExecutable);
    const updatedPage = await app.firstWindow();
    await updatedPage.waitForFunction(value => document.querySelector('#version').textContent === 'v' + value, nextVersion);
    await updatedPage.locator('.nav-item[data-view="settings"]').click();
    assert.equal(await updatedPage.locator('#cdp-url').inputValue(), 'http://127.0.0.1:9333');
    await updatedPage.locator('.nav-item[data-view="history"]').click();
    assert.equal(await updatedPage.locator('#history-rows tr').count(), 2);
    console.log(`PASS: NSIS ${version} → ${nextVersion}, profil et historique conservés dans un chemin avec espaces.`);
    passed = true;
  } finally {
    await app?.close().catch(() => {});
    server.close();
    const uninstaller = fs.existsSync(installation) ? fs.readdirSync(installation)
      .filter(name => /^Uninstall (?:Comet|Orbilume) Update Test.*\.exe$/i.test(name))
      .map(name => path.join(installation, name)).find(file => fs.existsSync(file)) : null;
    if (uninstaller) {
      const process = spawn(uninstaller, ['/S'], { windowsHide: true, stdio: 'ignore' });
      const [code] = await once(process, 'exit', { signal: AbortSignal.timeout(30000) });
      if (code !== 0) throw new Error(`Le programme de désinstallation a quitté avec le code ${code}.`);
    }
    if (passed && path.dirname(fs.realpathSync(scratch)) === scratchRoot) {
      try {
        // NSIS peut encore tenir des fichiers ouverts après la sortie de son lanceur.
        await fs.promises.rm(scratch, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
      } catch (error) {
        console.warn(`Nettoyage différé (${error.code}) des fichiers temporaires : ${scratch}`);
      }
    } else {
      console.log('Fichiers temporaires de vérification : ' + scratch);
    }
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
