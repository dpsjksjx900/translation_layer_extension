import {safePart, MAX_MANIFEST, MAX_ASSET, parseManifest} from './model.js';
import {MAX_ZIP, zipEntries, readZipEntry} from './zip.js';

export class SourceError extends Error {
  constructor(message, kind) {
    super(message);
    this.kind = kind;
  }
}

const isZip = name => typeof name === 'string' && /\.zip$/i.test(name);
const localVersion = file => file.lastModified + ':' + file.size;

export function localProvider(handle) {
  const rasterFiles = new WeakMap();
  return {
    async root() {
      if (!handle || await handle.queryPermission({mode: 'read'}) !== 'granted') {
        throw new SourceError('Reconnect the local source to grant read access', 'access');
      }
      return {handle, id: ''};
    },
    async *children(parent) {
      if (parent.handle.kind === 'file') {
        const file = await parent.handle.getFile();
        yield {name: file.name, id: file.name, size: file.size, version: localVersion(file)};
        return;
      }
      for await (const [name, child] of parent.handle.entries()) {
        const id = parent.id ? parent.id + '/' + name : name;
        if (child.kind === 'directory') yield {name, id, directory: true, handle: child};
        else if (name === 'translations.json' || isZip(name)) {
          const file = await child.getFile();
          yield {name, id, size: file.size, version: localVersion(file)};
        } else if (/\.(png|webp)$/i.test(name)) {
          const item = {name, id};
          rasterFiles.set(item, child);
          yield item;
        }
      }
    },
    async metadata(item) {
      const handle = rasterFiles.get(item);
      if (!handle) return item;
      const file = await handle.getFile();
      return {...item, size: file.size, version: localVersion(file)};
    },
    async read(item, max) {
      const parts = item.id.split('/');
      if (!parts.every(safePart)) throw new SourceError('Invalid local path', 'invalid');
      let fileHandle = handle;
      if (handle.kind !== 'file') {
        let directory = handle;
        const filename = parts.pop();
        for (const part of parts) directory = await directory.getDirectoryHandle(part);
        fileHandle = await directory.getFileHandle(filename);
      }
      const file = await fileHandle.getFile();
      if (file.size > max) throw new SourceError('File exceeds the size limit', 'invalid');
      if (localVersion(file) !== item.version) {
        throw new SourceError('Local file changed. Refresh the source.', 'temporary');
      }
      return file;
    }
  };
}

export function withZip(provider) {
  let current;
  function archiveBlob(archive) {
    if (current?.id !== archive.id || current?.version !== archive.version) {
      current = {id: archive.id, version: archive.version, blob: provider.read(archive, MAX_ZIP)};
    }
    return current.blob;
  }
  return {
    ...provider,
    async entries(archive) {
      const entries = [];
      for await (const entry of zipEntries(await archiveBlob(archive))) {
        entries.push({entry, archive, id: JSON.stringify([archive.id, entry.path]),
          version: JSON.stringify([archive.version, entry.crc, entry.size]),
          size: entry.size});
      }
      return entries;
    },
    async read(item, max) {
      return item.archive
        ? readZipEntry(await archiveBlob(item.archive), item.entry, max)
        : provider.read(item, max);
    }
  };
}

export async function scanLibrary(provider, previous = {}) {
  provider = withZip(provider);
  const root = await provider.root();
  const files = new Map();
  const directoryCounts = new Map();
  const manifests = new Set();
  const fileMetadata = new WeakMap();
  const packages = [];
  let count = 0;
  function addFile(path, item) {
    if (!files.has(path)) files.set(path, []);
    files.get(path).push(item);
    if (path.endsWith('/translations.json') || path === 'translations.json') manifests.add(path);
  }
  async function walk(parent, path, depth) {
    if (depth > 64) throw new Error('Folder tree exceeds 64 levels');
    for await (const item of provider.children(parent)) {
      if (++count > 200000) throw new Error('Folder tree exceeds 200,000 entries');
      if (!safePart(item.name)) continue;
      const fullPath = path + item.name;
      if (item.directory) {
        directoryCounts.set(fullPath, (directoryCounts.get(fullPath) ?? 0) + 1);
        await walk(item, fullPath + '/', depth + 1);
      } else if (isZip(item.name)) {
        directoryCounts.set(fullPath, (directoryCounts.get(fullPath) ?? 0) + 1);
        let entries;
        try {
          entries = await provider.entries(item);
          if (!entries.some(({entry}) => entry.path.split('/').at(-1) === 'translations.json')) {
            throw new Error('No translations.json found in ZIP');
          }
        } catch (error) {
          if (error.kind === 'temporary' || error instanceof TypeError ||
            error.name === 'TimeoutError') throw error;
          packages.push({path: fullPath, manifestId: item.id, version: item.version, error: error.message});
          continue;
        }
        count += entries.length;
        if (count > 200000) throw new Error('Folder tree exceeds 200,000 entries');
        for (const entry of entries) addFile(fullPath + '/' + entry.entry.path, entry);
      } else if (item.name === 'translations.json' || /\.(png|webp)$/i.test(item.name)) {
        addFile(fullPath, item);
      }
    }
  }
  await walk(root, '', 0);
  function ambiguousDirectory(path) {
    for (let end = path.indexOf('/'); end !== -1; end = path.indexOf('/', end + 1)) {
      if (directoryCounts.get(path.slice(0, end)) > 1) return true;
    }
    return false;
  }
  const old = new Map((previous.packages ?? []).map(item => [item.manifestId, item]));
  for (const path of manifests) {
    const items = files.get(path);
    const item = items[0];
    const prior = old.get(item.id);
    const dir = path.slice(0, -'translations.json'.length);
    const record = {path, manifestId: item.id, version: item.version};
    packages.push(record);
    try {
      if (items.length > 1 || ambiguousDirectory(path)) throw new Error('Duplicate manifest or parent directory path');
      const manifest = prior?.version === item.version && prior.manifest
        ? prior.manifest : parseManifest(await (await provider.read(item, MAX_MANIFEST)).text());
      const layers = {};
      const layerErrors = {};
      for (const {layer} of manifest.pairs) {
        const absolute = dir + layer;
        const matches = files.get(absolute);
        if (ambiguousDirectory(absolute) || matches?.length > 1) {
          layerErrors[layer] = 'Duplicate file or folder path: ' + absolute;
        } else if (!matches?.length) {
          layerErrors[layer] = 'File not found: ' + absolute;
        } else {
          const file = matches[0];
          if (provider.metadata && !file.version && !fileMetadata.has(file)) {
            fileMetadata.set(file, provider.metadata(file).catch(error => {
              throw new SourceError(error.message,
                ['NotAllowedError', 'SecurityError', 'NotFoundError'].includes(error.name) ? 'access' : 'temporary');
            }));
          }
          const metadata = fileMetadata.has(file) ? await fileMetadata.get(file) : file;
          if (Number(metadata.size) > MAX_ASSET) {
            const size = (Number(metadata.size) / 1048576).toFixed(1);
            layerErrors[layer] = 'File exceeds ' + MAX_ASSET / 1048576 + ' MiB (' + size + ' MiB): ' + absolute;
          } else layers[layer] = metadata;
        }
      }
      Object.assign(record, {manifest, layers, layerErrors});
    } catch (error) {
      if (['temporary', 'access'].includes(error.kind) || error instanceof TypeError || error.name === 'TimeoutError') throw error;
      record.error = error.message;
    }
  }
  packages.sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path));
  return {packages};
}

