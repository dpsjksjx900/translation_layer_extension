import {mkdir, readFile, writeFile, readdir, copyFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';
import {resolve, sep} from 'node:path';

const source = new URL('../src/', import.meta.url);
const destination = process.argv[2]
  ? pathToFileURL(resolve(process.argv[2]) + sep)
  : new URL('../dist/', import.meta.url);
await mkdir(destination, {recursive: true});
const read = path => readFile(new URL(path, source), 'utf8');
const write = (path, value) => writeFile(new URL(path, destination), value);
await copyFile(new URL('manifest.json', source), new URL('manifest.json', destination));
for (const name of await readdir(source)) {
  if (name.endsWith('.d.ts') || ['page.js', 'page-entry.js', 'geometry.js', 'manifest.json'].includes(name)) continue;
  await copyFile(new URL(name, source), new URL(name, destination));
}
const files = await Promise.all(['model.js', 'geometry.js', 'page.js'].map(read));
const bundle = files.map(content => content.replace(/^import .*\r?\n/gm, '').replace(/^export /gm, '')).join('\n');
const entry = await read('page-entry.js');
await write('page-entry.js', entry.replace('/* PAGE_BUNDLE */', () => bundle));
console.log('Built unpacked extension.');

