import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {crc32, deflateRawSync} from 'node:zlib';
import {SourceError, localProvider, scanLibrary, withZip} from '../src/providers.js';
import {rasterBlob, serializeBlob} from '../src/raster.js';

const manifest = (layer = 'caption.png') => JSON.stringify({
  schemaVersion: 1, id: 'same-id', targets: [{url: 'https://example.com/'}],
  pairs: [{original: {collection: '#pages img', index: 0}, layer}]
});
const file = (name, id, version, content, extra = {}) => ({name, id, version, content, ...extra});
const dir = (name, id, children = []) => ({name, id, children, directory: true});

function fake(root, reads = []) {
  return {
    root: async () => root,
    async *children(item) { yield* item.children; },
    async read(item) {
      reads.push(item.id);
      if (item.content instanceof Error) throw item.content;
      return new Blob([item.content]);
    }
  };
}

function zip(entries) {
  const data = [];
  const directory = [];
  let offset = 0;
  let size = 0;
  for (const [path, text, method = 8] of entries) {
    const name = Buffer.from(path);
    const content = Buffer.from(text);
    const compressed = method === 8 ? deflateRawSync(content) : content;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(crc32(content), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(content.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    local.copy(central, 6, 4, 28);
    central.writeUInt32LE(offset, 42);
    data.push(local, name, compressed);
    directory.push(central, name);
    offset += local.length + name.length + compressed.length;
    size += central.length + name.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(size, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...data, ...directory, end]);
}

test('nested and standalone ZIP sources index packages and load layers after a restart', async () => {
  const content = zip([
    ['작품/translations.json', manifest('layers/caption.png')],
    ['작품/layers/caption.png', 'deflated layer'],
    ['translations.json', manifest(), 0],
    ['caption.png', 'stored layer', 0],
    ['../translations.json', manifest()],
    ['작품/../layers/caption.png', 'unsafe']
  ]);
  const archive = file('pack.ZIP', 'stable-id', '1', content);
  const reads = [];
  const provider = fake(dir('root', 'root', [dir('sub', 'sub', [
    archive, file('broken.zip', 'broken', '1', 'invalid'),
    dir('loose', 'loose', [file('translations.json', 'loose-id', '1', manifest())])
  ])]), reads);
  const snapshot = await scanLibrary(provider);
  assert.deepEqual(snapshot.packages.map(item => item.path), [
    'sub/broken.zip', 'sub/loose/translations.json', 'sub/pack.ZIP/translations.json',
    'sub/pack.ZIP/작품/translations.json'
  ]);
  assert.match(snapshot.packages[0].error, /Invalid/);
  assert.equal(snapshot.packages[1].manifest.id, 'same-id');
  const asset = structuredClone(snapshot.packages[3].layers['layers/caption.png']);
  assert.equal(await (await withZip(provider).read(asset, 64)).text(), 'deflated layer');
  await assert.rejects(withZip(provider).read(asset, 1), /size limit/);
  const local = localProvider({kind: 'file', queryPermission: async () => 'granted',
    getFile: async () => new File([content], 'pack.ZIP', {lastModified: 1})});
  const standalone = await scanLibrary(local);
  assert.equal(standalone.packages.length, 2);
  assert.equal(await (await withZip(local).read(standalone.packages[0].layers['caption.png'], 64)).text(), 'stored layer');
  archive.version = '2';
  archive.content = zip([['translations.json', manifest()], ['caption.png', 'updated layer']]);
  const refreshed = await scanLibrary(provider, snapshot);
  assert.notEqual(refreshed.packages[2].layers['caption.png'].version, snapshot.packages[2].layers['caption.png'].version);
  assert.equal(refreshed.packages.length, 3);
});

test('recursive discovery, incremental manifests, asset replacement, rename and confirmed deletion', async () => {
  const reads = [];
  const json = file('translations.json', 'manifest-id', '1', manifest());
  const image = file('caption.png', 'image-id', '1', 'image');
  const work = dir('work', 'folder-id', [json, image]);
  const library = dir('root', 'root-id', [dir('nested', 'nested-id', [work])]);
  const provider = fake(library, reads);
  let snapshot = await scanLibrary(provider);
  assert.equal(snapshot.packages[0].path, 'nested/work/translations.json');
  assert.deepEqual(reads, ['manifest-id']);
  assert.equal(snapshot.packages[0].layers['caption.png'].version, '1');
  work.name = 'renamed';
  image.version = '2';
  work.children.push(dir('new-package', 'nested-work-folder', [
    file('translations.json', 'new-package-manifest', '1', manifest())
  ]));
  snapshot = await scanLibrary(provider, snapshot);
  assert.deepEqual(reads, ['manifest-id', 'new-package-manifest']);
  assert.equal(snapshot.packages.length, 2);
  const existing = snapshot.packages.find(item => item.manifestId === 'manifest-id');
  assert.equal(existing.path, 'nested/renamed/translations.json');
  assert.equal(existing.layers['caption.png'].version, '2');
  json.version = '2';
  json.content = manifest('replacement.png');
  image.name = 'replacement.png';
  work.children.pop();
  snapshot = await scanLibrary(provider, snapshot);
  assert.equal(snapshot.packages.length, 1);
  assert.equal(snapshot.packages[0].layers['replacement.png'].id, 'image-id');
  assert.deepEqual(reads, ['manifest-id', 'new-package-manifest', 'manifest-id']);
  work.children.splice(1);
  snapshot = await scanLibrary(provider, snapshot);
  assert.deepEqual(snapshot.packages[0].layers, {});
  assert.equal(snapshot.packages[0].layerErrors['replacement.png'], 'File not found: nested/renamed/replacement.png');
  library.children = [];
  assert.deepEqual(await scanLibrary(provider, snapshot), {packages: []});
});

test('invalid manifests and missing, oversized, or ambiguous assets surface independently', async () => {
  const root = dir('root', 'root', [
    dir('a', 'a', [file('translations.json', 'a1', '1', '{}')]),
    dir('b', 'b', [
      file('translations.json', 'b1', '1', manifest())
    ]),
    dir('c', 'c', [file('translations.json', 'c1', '1', manifest()),
      file('caption.png', 'c2', '1', ''), file('caption.png', 'c3', '1', '')]),
    dir('d', 'd', [file('translations.json', 'd1', '1', manifest()),
      file('caption.png', 'd2', '1', '', {size: 13 * 1048576})])
  ]);
  const result = await scanLibrary(fake(root));
  assert.match(result.packages[0].error, /schemaVersion/);
  assert.deepEqual(result.packages[1].layers, {});
  assert.deepEqual(result.packages[2].layers, {});
  assert.equal(result.packages[1].layerErrors['caption.png'], 'File not found: b/caption.png');
  assert.equal(result.packages[2].layerErrors['caption.png'], 'Duplicate file or folder path: c/caption.png');
  assert.deepEqual(result.packages[3].layers, {});
  assert.equal(result.packages[3].layerErrors['caption.png'], 'File exceeds 12 MiB (13.0 MiB): d/caption.png');
});

test('same-name directories cannot combine manifests and assets from different packages', async () => {
  const root = dir('root', 'root', [
    dir('duplicate', 'a', [file('translations.json', 'a1', '1', manifest())]),
    dir('duplicate', 'b', [file('caption.png', 'b1', '1', '')])
  ]);
  const result = await scanLibrary(fake(root));
  assert.match(result.packages[0].error, /Duplicate/);
  assert.equal(result.packages[0].manifest, undefined);
});

test('temporary manifest errors fail the scan instead of committing deletions', async () => {
  const root = dir('root', 'root', [
    file('translations.json', 'file', '2', new SourceError('Failed to read', 'temporary'))
  ]);
  await assert.rejects(scanLibrary(fake(root)), error => error.kind === 'temporary');
  await assert.rejects(localProvider({queryPermission: async () => 'denied'}).root(), error => error.kind === 'access');
});

test('PNG and WebP headers are checked before decoding and SVG is rejected', async () => {
  const bytes = await readFile(new URL('../examples/library-primary/nested/sample/caption-a.png', import.meta.url));
  const image = await rasterBlob(new Blob([bytes]), 'layer.png');
  assert.equal(image.type, 'image/png');
  assert.equal((await serializeBlob(image)).base64, bytes.toString('base64'));
  const webp = Buffer.alloc(30);
  webp.write('RIFF', 0);
  webp.write('WEBPVP8X', 8);
  assert.equal((await rasterBlob(new Blob([webp]), 'layer.webp')).type, 'image/webp');
  await assert.rejects(rasterBlob(new Blob(['<svg onload="alert(1)"/>']), 'fake.png'));
  const massive = Buffer.from(bytes);
  massive.writeUInt32BE(100000, 16);
  await assert.rejects(rasterBlob(new Blob([massive]), 'massive.png'), /oversized/);
});

