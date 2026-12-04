import assert from 'node:assert/strict';
import {readdir, readFile} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

const root = new URL('../', import.meta.url);
for (const directory of ['src', 'tools', 'test', 'dist']) {
  for (const name of await readdir(new URL(directory + '/', root))) {
    if (!/\.[cm]?js$/.test(name)) continue;
    const result = spawnSync(process.execPath, ['--check', fileURLToPath(new URL(directory + '/' + name, root))], {stdio: 'inherit'});
    assert.equal(result.status, 0, name);
  }
}
const manifest = JSON.parse(await readFile(new URL('dist/manifest.json', root)));
assert.equal(typeof manifest.name, 'string');
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.background.type, 'module');
for (const file of [manifest.background.service_worker, manifest.action.default_popup, manifest.options_ui.page]) {
  assert.equal(typeof file, 'string');
  assert.ok((await readFile(new URL('dist/' + file, root))).length);
}
console.log('Syntax and build contract checks passed');

