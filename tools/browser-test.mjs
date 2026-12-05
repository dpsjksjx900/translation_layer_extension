import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdir, readFile, rm, cp, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {demoServer} from './demo.mjs';

const executable = process.env.CHROME_BIN ?? (process.platform === 'win32'
  ? join(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe') : 'google-chrome');
const profile = resolve('.browser-test-' + process.pid);
const droppedZip = profile + '.zip';
const extension = resolve('dist');
const fixtureBuild = resolve(profile, 'fixture-extension');
const server = demoServer();
await new Promise((done, reject) => {
  server.once('error', reject);
  server.listen(8765, '127.0.0.1', done);
});
await mkdir(profile);
let child, exited, wroteDroppedZip = false;
let stderr = '';
let sequence = 0;
const pending = new Map();
function rejectAll(error) {
  for (const {reject} of pending.values()) reject(error);
}

function launch() {
  stderr = '';
  let buffer = '';
  child = spawn(executable, [
    '--headless=new', '--no-first-run', '--no-default-browser-check',
    '--disable-background-networking', '--disable-breakpad', '--disable-crash-reporter', '--remote-debugging-pipe',
    '--enable-unsafe-extension-debugging', '--user-data-dir=' + profile, 'about:blank'
  ], {stdio: ['ignore', 'ignore', 'pipe', 'pipe', 'pipe'], windowsHide: true});
  exited = new Promise(done => child.once('close', done));
  child.stderr.setEncoding('utf8').on('data', data => { stderr = (stderr + data).slice(-4000); });
  child.on('error', rejectAll);
  child.on('exit', code => rejectAll(new Error('Chrome exited (' + code + ')\n' + stderr)));
  child.stdio[4].setEncoding('utf8').on('data', data => {
    buffer += data;
    let end;
    while ((end = buffer.indexOf('\0')) !== -1) {
      const message = JSON.parse(buffer.slice(0, end));
      buffer = buffer.slice(end + 1);
      const entry = pending.get(message.id);
      if (!entry) continue;
      if (message.error) entry.reject(new Error(message.error.message));
      else entry.resolve(message.result);
    }
  });
}

async function closeChrome() {
  if (!child) return;
  if (child.exitCode === null && child.signalCode === null) await cdp('Browser.close').catch(() => {});
  const killer = setTimeout(() => child.kill(), 5000);
  await exited;
  clearTimeout(killer);
  child = undefined;
}

function cdp(method, params = {}, sessionId) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Timed out: ' + method + '\n' + stderr)), 12000);
    pending.set(id, {resolve, reject});
    child.stdio[3].write(JSON.stringify({id, method, params, sessionId}) + '\0', error => {
      if (error) reject(error);
    });
    pending.get(id).finish = () => clearTimeout(timer);
  }).finally(() => {
    pending.get(id)?.finish();
    pending.delete(id);
  });
}

async function context(url) {
  const {targetId} = await cdp('Target.createTarget', {url});
  const {sessionId} = await cdp('Target.attachToTarget', {targetId, flatten: true});
  return {targetId, sessionId};
}
async function evaluate(session, expression, userGesture = false) {
  const result = await cdp('Runtime.evaluate', {expression, awaitPromise: true, returnByValue: true, userGesture}, session)
    .catch(error => { throw new Error(expression.slice(0, 120) + '\n' + error.message); });
  if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text);
  return result.result.value;
}
async function waitUntil(label, fn) {
  let last;
  for (let i = 0; i < 70; i++) {
    try { if (await fn()) return; } catch (error) { last = error; }
    await new Promise(done => setTimeout(done, 125));
  }
  throw new Error('Timed out waiting for ' + label + (last ? '\n' + last : ''));
}
const fixture = async path => (await readFile(new URL('../examples/' + path, import.meta.url))).toString('base64');

try {
  launch();
  await cdp('Browser.getVersion');
  const production = await cdp('Extensions.loadUnpacked', {path: extension});
  const productionUI = await context('chrome-extension://' + production.id + '/manager.html');
  await waitUntil('production manager', () => evaluate(productionUI.sessionId,
    "document.querySelector('#preferences input') !== null"));
  assert.equal(await evaluate(productionUI.sessionId,
    "chrome.permissions.contains({origins: ['http://127.0.0.1/*']})"), false);
  await writeFile(droppedZip, Buffer.from('504b0506' + '00'.repeat(18), 'hex'), {flag: 'wx'});
  wroteDroppedZip = true;
  const position = await evaluate(productionUI.sessionId, `(() => {
    const hint = document.querySelector('#zip-drop-hint');
    hint.scrollIntoView({block: 'center'});
    const bounds = hint.getBoundingClientRect();
    return {x: bounds.x + bounds.width / 2, y: bounds.y + bounds.height / 2};
  })()`);
  for (const type of ['dragEnter', 'dragOver', 'drop']) {
    await cdp('Input.dispatchDragEvent', {type, ...position,
      data: {items: [], files: [droppedZip], dragOperationsMask: 1}}, productionUI.sessionId);
  }
  await waitUntil('dropped ZIP source', async () => {
    const state = await evaluate(productionUI.sessionId, `({
      name: document.querySelector('#source-list .source-name')?.value,
      status: document.querySelector('#source-list').textContent,
      notice: document.querySelector('#notice').textContent
    })`);
    assert.equal(state.name, '.browser-test-' + process.pid + '.zip', JSON.stringify(state));
    assert.match(state.status, /Connected/);
    return true;
  });
  await cdp('Target.closeTarget', {targetId: productionUI.targetId});
  await cdp('Extensions.uninstall', {id: production.id});

  // Headless Chrome leaves native optional permission prompts open. Use a
  // separate test variant with only the loopback host granted at install.
  await cp(extension, fixtureBuild, {recursive: true});
  const manifestPath = join(fixtureBuild, 'manifest.json');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  manifest.host_permissions = ['http://127.0.0.1/*'];
  await writeFile(manifestPath, JSON.stringify(manifest));
  const {id} = await cdp('Extensions.loadUnpacked', {path: fixtureBuild});
  const manager = await context('chrome-extension://' + id + '/manager.html');
  const exec = expression => evaluate(manager.sessionId, expression);
  await waitUntil('manager', () => exec("document.querySelector('#preferences input') !== null"));
  assert.equal(await exec("document.title"), 'Translation Manager');

  // Seed origin-private test directories with the same FileSystemDirectoryHandle
  // interface used by the directory picker and persist their handles in IndexedDB.
  const primary = JSON.parse(await readFile('examples/library-primary/nested/sample/translations.json', 'utf8'));
  primary.targets = [
    {id: 'demo', url: 'http://127.0.0.1:8765/'},
    {id: 'viewer', urlPattern: 'http://127.0.0.1:8765/viewer.html*'},
    {id: 'spa', url: 'http://127.0.0.1:8765/?demo-spa=1'}
  ];
  for (const pair of primary.pairs) pair.targets = ['demo', 'viewer'];
  primary.pairs.push({...primary.pairs[0], targets: ['spa'], layer: 'caption-spa.png'});
  const caption = await fixture('library-primary/nested/sample/caption-a.png');
  const inputs = [
    {name: 'Primary', files: {
      'nested/sample/translations.json': Buffer.from(JSON.stringify(primary)).toString('base64'),
      'nested/sample/caption-a.png': caption,
      'nested/sample/caption-spa.png': caption,
      'nested/sample/unavailable.png': Buffer.from('malformed image').toString('base64')
    }},
    {name: 'Fallback', files: {
      'sample/translations.json': await fixture('library-fallback/sample/translations.json'),
      'sample/caption-b.png': await fixture('library-fallback/sample/caption-b.png')
    }}
  ];
  await exec(`(async () => {
    const {db} = await import('./db.js');
    const {request} = await import('./ui.js');
    const root = await navigator.storage.getDirectory();
    window.fixtureSources = {};
    for (const {name, files} of ${JSON.stringify(inputs)}) {
      const handle = await root.getDirectoryHandle(name, {create: true});
      for (const [path, data] of Object.entries(files)) {
        const parts = path.split('/');
        const filename = parts.pop();
        let folder = handle;
        for (const part of parts) folder = await folder.getDirectoryHandle(part, {create: true});
        const writable = await (await folder.getFileHandle(filename, {create: true})).createWritable();
        await writable.write(Uint8Array.from(atob(data), char => char.charCodeAt(0)));
        await writable.close();
      }
      const id = crypto.randomUUID();
      window.fixtureSources[name] = id;
      await db('handles', 'put', handle, id);
      await request('add-source', {id, name, sourceType: 'local'});
    }
  })()`);
  let registry = await exec("import('./ui.js').then(({request}) => request('manager'))");
  assert.equal(registry.packages.length, 2, JSON.stringify(registry.sources));
  assert.equal(new Set(registry.packages.map(item => item.key)).size, 2);
  assert.equal(await exec("chrome.permissions.contains({origins: ['http://127.0.0.1/*']})"), true);
  await exec("import('./ui.js').then(({request}) => request('site-changed'))");
  const demo = await context('http://127.0.0.1:8765/');
  const page = expression => evaluate(demo.sessionId, expression);
  const hosts = () => page("document.querySelectorAll('[data-translation-layer-host]').length");
  async function canvases({clip = false} = {}) {
    const {root} = await cdp('DOM.getDocument', {depth: -1, pierce: true}, demo.sessionId);
    const output = [];
    function visit(node, parent) {
      if (node.nodeName === 'CANVAS') {
        const {attributes} = clip ? parent : node;
        output.push({id: node.backendNodeId, style: attributes[attributes.indexOf('style') + 1]});
      }
      for (const child of [...(node.children ?? []), ...(node.shadowRoots ?? [])]) visit(child, node);
    }
    visit(root);
    return output;
  }
  const canvasStyles = async options => (await canvases(options)).map(({style}) => style);
  const inspect = () => exec(`(async () => {
    const [tab] = await chrome.tabs.query({url: 'http://127.0.0.1/*'});
    return tab && chrome.tabs.sendMessage(tab.id, {type: 'inspect-page'});
  })()`);
  await waitUntil('primary overlay', async () => (await inspect())?.translated === 1);
  assert.equal(await hosts(), 1);
  await waitUntil('stretch canvas placement', async () => (await canvasStyles()).some(style => style.includes('object-fit: fill')));
  const smallImage = await page(`(() => {
    const image = document.querySelector('#first');
    const host = document.querySelector('[data-translation-layer-host]');
    Object.assign(image.style, {
      width: '20.5px', height: '8px', boxSizing: 'border-box', padding: '1px', borderWidth: '1px',
      objectPosition: 'left 4px top 0px', transform: 'scale(1.25, 1.5)'
    });
    const bounds = image.getBoundingClientRect();
    const origin = host.getBoundingClientRect();
    return {left: bounds.left - origin.left + 6 * 1.25, top: bounds.top - origin.top + 2 * 1.5,
      width: 4 * image.naturalWidth / image.naturalHeight * 1.25, height: 4 * 1.5};
  })()`);
  await waitUntil('fractional image overlay placement', async () => {
    const [style] = await canvasStyles({clip: true});
    return style && Object.entries(smallImage).every(([property, expected]) => {
      const actual = parseFloat(style.match(new RegExp('(?:^|; )' + property + ': ([^;]+)'))?.[1]);
      return Math.abs(actual - expected) < 0.04;
    });
  });
  await page("document.querySelector('#first').removeAttribute('style')");
  await waitUntil('restored image overlay placement', async () => (await canvasStyles({clip: true}))
    .some(style => parseFloat(style.match(/(?:^|; )width: ([^;]+)/)?.[1]) > 100));
  assert.deepEqual(await page(`(() => {
    const image = document.querySelector('#first');
    const host = document.querySelector('[data-translation-layer-host]');
    const previousHeight = document.body.style.minHeight;
    document.body.style.minHeight = '200vh';
    const distance = () => image.getBoundingClientRect().top - host.getBoundingClientRect().top;
    const before = distance();
    window.scrollBy({top: 40, behavior: 'instant'});
    // Measure before a scroll event or animation frame can reposition the overlay.
    const result = {scrollY: window.scrollY, aligned: Math.abs(distance() - before) < 0.5};
    window.scrollTo({top: 0, behavior: 'instant'});
    document.body.style.minHeight = previousHeight;
    return result;
  })()`), {scrollY: 40, aligned: true});
  await page("document.querySelector('#first').style.opacity = '0'");
  await waitUntil('overlay hidden with its original', async () => (await inspect())?.translated === 0);
  await page("document.querySelector('#first').style.opacity = '0.4'");
  await waitUntil('opaque overlay over a faded original', async () => {
    if ((await inspect())?.translated !== 1) return false;
    const [clipStyle] = await canvasStyles({clip: true});
    return Boolean(clipStyle && !clipStyle.includes('opacity:'));
  });
  await page("document.querySelector('#first').style.removeProperty('opacity')");
  await page("document.querySelector('#insert').click()");
  await waitUntil('dynamic fallback', async () => (await inspect())?.translated === 2);
  let results = (await inspect()).results;
  assert.equal(results.find(result => result.original.endsWith('/page-a.png')).selected, 'caption-a.png');
  const fallback = results.find(result => result.original.endsWith('/page-b.png'));
  assert.equal(fallback.selected, 'caption-b.png');
  assert.equal(fallback.fallback, true);
  await waitUntil('partial contain canvas placement', async () => (await canvasStyles()).some(style => style.includes('object-fit: contain')));
  const containedCanvas = async () => (await canvasStyles()).find(style => style.includes('object-fit: contain'));
  const canvasSize = style => ['width', 'height'].map(property =>
    parseFloat(style.match(new RegExp('(?:^|; )' + property + ': ([^;]+)'))?.[1]));
  const unscaledCanvas = await containedCanvas();
  const unscaledSize = canvasSize(unscaledCanvas);
  await page("document.querySelector('#gallery img[src$=\"page-b.png\"]').style.transform = 'scale(0.8, 0.6)'");
  await waitUntil('contain uses the same layout size after unequal scaling', async () => {
    const style = await containedCanvas();
    const scale = style?.match(/scale\(([^,]+), ([^)]+)\)/);
    assert.ok(scale && Math.abs(Number(scale[1]) - 0.8) < 0.001 && Math.abs(Number(scale[2]) - 0.6) < 0.001, style);
    assert.ok(canvasSize(style).every((value, index) => Math.abs(value - unscaledSize[index]) < 0.04), style);
    return true;
  });
  await page("document.querySelector('#gallery img[src$=\"page-b.png\"]').style.removeProperty('transform')");
  await waitUntil('contain returns to its original scale', async () =>
    (await containedCanvas()) === unscaledCanvas);
  assert.match(fallback.candidates[0].reason, /invalid|corrupt/i);
  assert.equal(await hosts(), 1);
  assert.equal(await page(`(() => {
    const image = document.querySelector('#first');
    const bounds = image.getBoundingClientRect();
    return document.elementFromPoint(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2) === image;
  })()`), true);

  await page(`(() => {
    const image = document.querySelector('#first');
    const bounds = image.getBoundingClientRect();
    const cover = document.createElement('div');
    cover.id = 'overlap-test';
    cover.style.cssText = 'position:fixed;z-index:10000;background:#333;width:30px;height:30px;' +
      'left:' + bounds.left + 'px;top:' + bounds.top + 'px';
    document.body.append(cover);
  })()`);
  const clipped = async () => (await canvasStyles({clip: true})).some(style => style.includes('clip-path: path('));
  await waitUntil('corner overlap clips the translation', async () =>
    (await inspect())?.translated === 2 && await clipped());
  await page(`(() => {
    const cover = document.querySelector('#overlap-test');
    cover.style.background = 'transparent';
  })()`);
  await waitUntil('transparent empty container leaves translation unclipped', async () =>
    (await inspect())?.translated === 2 && !(await clipped()));
  await page(`document.querySelector('#overlap-test').append('Menu')`);
  await waitUntil('overlapping text clips the translation', async () =>
    (await inspect())?.translated === 2 && await clipped());
  await page(`(() => {
    const cover = document.querySelector('#overlap-test');
    const {width, height} = document.querySelector('#first').getBoundingClientRect();
    Object.assign(cover.style, {width: width + 'px', height: height + 'px', background: '#333'});
  })()`);
  await waitUntil('fully covered translation is hidden', async () => (await inspect())?.translated === 1);
  await page(`document.querySelector('#overlap-test').remove()`);
  await waitUntil('translation returns after overlap is removed', async () =>
    (await inspect())?.translated === 2 && !(await clipped()));

  const initialCanvasIds = (await canvases()).map(({id}) => id).sort();
  await page(`(() => {
    const spacer = document.createElement('div');
    spacer.style.height = '300vh';
    document.body.append(spacer);
    window.scrollTo(0, document.documentElement.scrollHeight);
  })()`);
  await waitUntil('offscreen canvases detached', async () => (await canvases()).length === 0);
  await page('window.scrollTo(0, 0)');
  await waitUntil('cached canvases restored', async () => (await inspect())?.translated === 2);
  assert.deepEqual((await canvases()).map(({id}) => id).sort(), initialCanvasIds);

  await exec("import('./ui.js').then(({request}) => request('refresh'))");
  assert.deepEqual((await canvases()).map(({id}) => id).sort(), initialCanvasIds);

  const restartPopup = await context('chrome-extension://' + id + '/popup.html');
  await waitUntil('popup', () => evaluate(restartPopup.sessionId, "document.querySelector('#popup-controls').hidden === false"));
  await cdp('Target.closeTarget', {targetId: restartPopup.targetId});

  const set = patch => exec(`import('./ui.js').then(({request}) => request('settings', {patch: ${JSON.stringify(patch)}}))`);
  await set({translated: false});
  await waitUntil('original view', async () => {
    const {root} = await cdp('DOM.getDocument', {depth: -1, pierce: true}, demo.sessionId);
    return JSON.stringify(root).includes('"hidden",""');
  });
  await set({translated: true});
  await exec("import('./ui.js').then(({request}) => request('reorder', {order: [fixtureSources.Fallback, fixtureSources.Primary]}))");
  await waitUntil('priority change on open page', async () =>
    (await inspect())?.results.find(result => result.original.endsWith('/page-a.png'))?.selected === 'caption-b.png');
  await exec("import('./ui.js').then(({request}) => request('source-update', {id: fixtureSources.Fallback, patch: {enabled: false}}))");
  await waitUntil('disable immediately changes open page', async () => (await inspect())?.translated === 1);

  const worker = (await cdp('Target.getTargets')).targetInfos.find(target => target.type === 'service_worker' && target.url.includes(id));
  assert.ok(worker);
  assert.equal((await cdp('Target.closeTarget', {targetId: worker.targetId})).success, true);
  registry = await exec("import('./ui.js').then(({request}) => request('manager'))");
  assert.equal(registry.packages.length, 2);
  await cdp('Page.reload', {}, demo.sessionId);
  await waitUntil('persisted source after service-worker restart', async () => (await inspect())?.translated === 1);

  let beforeNavigation;
  await waitUntil('canvas before navigation', async () => {
    [beforeNavigation] = await canvases();
    return Boolean(beforeNavigation);
  });
  await page(`(() => {
    const button = document.createElement('button');
    button.addEventListener('click', () => history.pushState({}, '', '/?demo-spa=1'));
    button.click();
  })()`);
  await waitUntil('overlay rebuilt after same-document navigation', async () => {
    const [canvas] = await canvases();
    const status = await inspect();
    return canvas && canvas.id !== beforeNavigation.id && status?.translated === 1 &&
      status.results.some(result => result.selected === 'caption-spa.png');
  });
  // Simulate a destination that missed automatic content-script injection.
  await exec("chrome.scripting.unregisterContentScripts({ids: ['translation-page']})");
  await page("document.querySelector('.toolbar a[href=\"/viewer.html\"]').click()");
  await waitUntil('gallery viewer', async () => page("Boolean(document.querySelector('#viewer'))"));
  await page("document.querySelector('#open').click()");
  await waitUntil('overlay inside modal viewer', async () =>
    page("document.querySelector('dialog[open] [data-translation-layer-host]') !== null"));
  await exec("import('./ui.js').then(({request}) => request('site-changed'))");

  await page(`(async () => {
    const image = new Image();
    image.src = '/originals/page-a.png';
    await image.decode();
    image.width = 240;
    const root = document.createElement('html');
    const body = document.createElement('body');
    root.append(body);
    body.append(image);
    const button = document.querySelector('dialog button');
    button.addEventListener('click', event => {
      event.preventDefault();
      document.documentElement.replaceWith(root);
    }, {once: true});
    button.click();
  })()`);
  await waitUntil('overlay after in-place document replacement', async () =>
    (await inspect())?.translated === 1);

  await waitUntil('automatic check enabled in Settings by default', () =>
    exec("document.querySelector('#preferences [name=checkOnNavigation]')?.checked"));
  await exec(`(() => {
    document.querySelector('#preferences [name=checkOnNavigation]').checked = false;
    document.querySelector('#save').click();
  })()`);
  await waitUntil('automatic check setting saved', () =>
    exec("chrome.storage.local.get('settings').then(({settings}) => settings?.checkOnNavigation === false)"));
  await page("history.pushState({}, '', '/viewer.html?manual-check=1')");
  await waitUntil('automatic check disabled after same-document navigation', async () => {
    const status = await inspect();
    return status?.checkPaused && status.matched === 0 && await hosts() === 0;
  });
  await exec(`(async () => {
    const [tab] = await chrome.tabs.query({url: 'http://127.0.0.1/*'});
    await chrome.tabs.sendMessage(tab.id, {type: 'check-page'}, {frameId: 0});
  })()`);
  await waitUntil('manual check while automatic checks are disabled', async () => (await inspect())?.translated === 1);
  await cdp('Page.navigate', {url: 'http://127.0.0.1:8765/'}, demo.sessionId);
  await waitUntil('automatic check disabled on a new document', async () => {
    const status = await inspect();
    return status?.checkPaused && status.matched === 0 && await hosts() === 0;
  });
  await set({checkOnNavigation: true});
  await waitUntil('automatic check re-enabled', async () => (await inspect())?.translated === 1);

  await set({enabled: false});
  await waitUntil('overlays removed after disabling translations', async () => await hosts() === 0);
  await set({enabled: true});

  await closeChrome();
  launch();
  await cdp('Browser.getVersion');
  // The DevTools-loaded unpacked extension is session-scoped in Headless Chrome.
  const reinstalled = await cdp('Extensions.loadUnpacked', {path: fixtureBuild});
  assert.equal(reinstalled.id, id);
  const reopened = await context('chrome-extension://' + id + '/manager.html');
  await waitUntil('persisted library after Chrome restart', async () => evaluate(reopened.sessionId,
    "document.querySelector('#library-count')?.textContent === '2 of 2 packages'"));
  const restored = await context('http://127.0.0.1:8765/');
  await waitUntil('overlay after Chrome restart', async () => evaluate(restored.sessionId,
    "document.querySelector('[data-translation-layer-host]') !== null"));
  console.log('Chrome smoke test passed: unpacked MV3 load, ZIP drag-and-drop, UI, directory handles, dynamic matching, canvas placement, fallback, live priority, and Chrome and worker restarts.');
} finally {
  await closeChrome();
  server.close();
  if (profile === resolve('.browser-test-' + process.pid)) {
    if (wroteDroppedZip) await rm(droppedZip, {force: true});
    await rm(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 200}).catch(() => {});
  }
}

