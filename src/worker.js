import {db, writeSnapshot} from './db.js';
import {DEFAULT_SETTINGS, FITS, httpUrl, targetMatches, MAX_ASSET} from './model.js';
import {localProvider, scanLibrary} from './providers.js';
import {MAX_ZIP, readZipEntry} from './zip.js';
import {rasterInfo, serializeBlob} from './raster.js';

const snapshots = new Map();
const jobs = new Map();
const sourceEpochs = new Map();
const downloads = new Map();
const recentAssets = new Map();
const assetCacheLimit = 4 * 1024 * 1024;
let cachedAssetChars = 0;
let notification;
const deniedAssets = new Set();
const tickets = new Map();
let sources, settings, disabled, index;
const workerInstance = crypto.randomUUID();
let revision = 0;
let mutations = Promise.resolve();
const runScan = concurrencyLimit(4);
const runDownload = concurrencyLimit(2);

const ready = (async () => {
  await chrome.storage.local.setAccessLevel({accessLevel: 'TRUSTED_CONTEXTS'});
  const saved = await chrome.storage.local.get(['sources', 'settings', 'disabled', 'driveDisconnected']);
  const storedSources = Array.isArray(saved.sources) ? saved.sources : [];
  sources = storedSources.filter(source => source.type === 'local' || source.type === 'zip');
  const storedSettings = saved.settings && typeof saved.settings === 'object' ? saved.settings : {};
  settings = {...DEFAULT_SETTINGS, ...Object.fromEntries(
    Object.entries(storedSettings).filter(([key]) => Object.hasOwn(DEFAULT_SETTINGS, key))
  )};
  disabled = new Set(Array.isArray(saved.disabled) ? saved.disabled : []);
  if (sources.length !== storedSources.length) {
    const retainedIds = new Set(sources.map(source => source.id));
    const removedIds = new Set(storedSources.map(source => source.id).filter(id => !retainedIds.has(id)));
    disabled = new Set([...disabled].filter(key => !removedIds.has(JSON.parse(key)[0])));
    await Promise.all([...removedIds].map(id => writeSnapshot(id, undefined, undefined)));
    await chrome.storage.local.set({sources, disabled: [...disabled]});
  }
  if ('cacheMB' in storedSettings) await chrome.storage.local.set({settings});
  if ('driveDisconnected' in saved) await chrome.storage.local.remove('driveDisconnected');
  await Promise.all(sources.map(async source => {
    const [snapshot, status] = await Promise.all([
      db('snapshots', 'get', source.id), db('snapshot-status', 'get', source.id)
    ]);
    if (status) snapshots.set(source.id, {packages: snapshot?.packages, ...status});
    else if (snapshot) snapshots.set(source.id, snapshot);
  }));
  if (!await chrome.alarms.get('library-sync')) await chrome.alarms.create('library-sync', {periodInMinutes: 1});
})();

/** @template T @param {() => Promise<T>} task */
function mutate(task) {
  const result = mutations.then(task);
  mutations = result.then(() => {}, () => {});
  return result;
}

function concurrencyLimit(maximum) {
  let running = 0;
  const waiting = [];
  /** @template T @param {() => Promise<T>} task @returns {Promise<T>} */
  return async task => {
    if (running === maximum) await new Promise(resolve => waiting.push(resolve));
    else running++;
    try { return await task(); }
    finally {
      const next = waiting.shift();
      if (next) next();
      else running--;
    }
  };
}

const saveSources = () => chrome.storage.local.set({sources});
const packageKey = (sourceId, item) => JSON.stringify([sourceId, item.manifestId]);
const sourceById = id => sources.find(source => source.id === id);
const providerFor = async source => localProvider(await db('handles', 'get', source.id));
const usable = snapshot => snapshot && snapshot.kind !== 'access';

function changed() {
  revision++;
  index = undefined;
  tickets.clear();
  recentAssets.clear();
  cachedAssetChars = 0;
  if (!notification) notification = setTimeout(() => {
    notification = undefined;
    void chrome.tabs.query({}).then(tabs => Promise.allSettled(tabs.map(tab =>
      chrome.tabs.sendMessage(tab.id, {type: 'library-changed'}, {frameId: 0})
    ))).catch(() => {});
  }, 100);
}

function makeIndex() {
  const exact = new Map();
  const patterns = new Map();
  for (const [rank, source] of sources.entries()) {
    const snapshot = snapshots.get(source.id);
    if (!source.enabled || !usable(snapshot)) continue;
    for (const item of snapshot.packages ?? []) {
      const key = packageKey(source.id, item);
      if (!item.manifest || disabled.has(key)) continue;
      for (const target of item.manifest.targets) {
        const table = target.url ? exact : patterns;
        const address = target.url ?? target.origin;
        if (!table.has(address)) table.set(address, []);
        table.get(address).push({source, key, rank, item, target});
      }
    }
  }
  return {exact, patterns};
}

function samePackages(current, previous) {
  if (current === previous) return true;
  if (!current || !previous || current.length !== previous.length) return false;
  return current.every((item, i) => {
    const old = previous[i];
    if (item.path !== old.path || item.manifestId !== old.manifestId || item.version !== old.version ||
        item.manifest !== old.manifest || item.error !== old.error) return false;
    const layers = Object.entries(item.layers ?? {});
    const oldLayers = old.layers ?? {};
    if (layers.length !== Object.keys(oldLayers).length) return false;
    for (const [path, layer] of layers) {
      if (layer.id !== oldLayers[path]?.id || layer.version !== oldLayers[path]?.version) return false;
    }
    const errors = Object.entries(item.layerErrors ?? {});
    const oldErrors = old.layerErrors ?? {};
    return errors.length === Object.keys(oldErrors).length &&
      errors.every(([path, reason]) => oldErrors[path] === reason);
  });
}

function sync(id) {
  if (jobs.has(id)) return jobs.get(id);
  const task = runScan(async () => {
    const source = sourceById(id);
    if (!source) return;
    const previous = snapshots.get(id) ?? {};
    let result;
    try {
      result = {...await scanLibrary(await providerFor(source), previous), synced: Date.now(), attempts: 0};
    } catch (error) {
      let kind = error.kind ?? 'temporary';
      if (['NotAllowedError', 'SecurityError', 'NotFoundError'].includes(error.name)) kind = 'access';
      if (!usable(previous) && kind === 'temporary' && previous.kind) kind = previous.kind;
      result = {...previous, kind, error: error.message, attempts: (previous.attempts ?? 0) + 1};
    }
    result.checked = Date.now();
    return mutate(async () => {
      const current = sourceById(id);
      if (!current || current.folder !== source.folder) return;
      const {packages, ...status} = result;
      const changedPackages = !samePackages(packages, previous.packages);
      const previouslyUsable = Boolean(usable(previous) && previous.packages);
      const nowUsable = Boolean(usable(result) && result.packages);
      await writeSnapshot(id, changedPackages ? {packages} : undefined, status);
      if (!changedPackages) result.packages = previous.packages;
      snapshots.set(id, result);
      if (changedPackages || previouslyUsable !== nowUsable || (previous.error && !result.error)) changed();
      return result;
    });
  }).finally(() => jobs.delete(id));
  jobs.set(id, task);
  return task;
}

function isDue(source, snapshot) {
  const interval = (source.interval || settings.interval) * 60000;
  const backoff = Math.min(60, 2 ** Math.min(6, snapshot?.attempts ?? 0)) * 60000;
  return Date.now() - (snapshot?.checked ?? 0) >= (snapshot?.error ? backoff : interval);
}

function refreshDue(force = false) {
  return Promise.allSettled(sources.filter(source => source.enabled &&
    (force || source.auto && isDue(source, snapshots.get(source.id)))).map(source => sync(source.id)));
}

function identify(sender) {
  return sender.id === chrome.runtime.id && sender.tab && sender.frameId === 0 &&
    /^https?:\/\//.test(sender.url ?? '') && sender.documentId;
}

function pageAddress(sender, address) {
  const senderUrl = httpUrl(sender.url);
  const url = address === undefined ? senderUrl : httpUrl(address);
  if (url.origin !== senderUrl.origin) throw new Error('Page context changed');
  return url;
}

async function pageRules(sender, url, manual) {
  const documentId = identify(sender);
  if (!await chrome.permissions.contains({origins: [permissionPattern(url.href)]})) {
    throw new Error('Permanent website access is required');
  }
  if (!settings.checkOnNavigation && !manual) {
    return {visit: null, settings, packages: 0, rules: [], checkPaused: true};
  }
  const visit = JSON.stringify([workerInstance, revision, url.href]);
  let entry = tickets.get(documentId);
  if (entry?.visit === visit) return entry.result;
  index ??= makeIndex();
  const packages = new Map();
  const targetsForPage = [
    ...(index.exact.get(url.href.split('#')[0]) ?? []),
    ...(url.href.includes('#') ? index.exact.get(url.href) ?? [] : []),
    ...(index.patterns.get(url.origin) ?? [])
  ];
  for (const {source, key, rank, item, target} of targetsForPage) {
    if (!targetMatches(target, url.href)) continue;
    if (!packages.has(key)) packages.set(key, {source, key, rank, item, targets: new Set()});
    packages.get(key).targets.add(target.id);
  }
  for (const source of sources) {
    const snapshot = snapshots.get(source.id);
    if (!source.enabled || !source.auto || !isDue(source, snapshot)) continue;
    const relevant = !snapshot?.packages || snapshot.packages.some(item =>
      item.manifest?.targets.some(target => target.origin === url.origin && targetMatches(target, url.href)));
    if (relevant) void sync(source.id).catch(console.error);
  }
  const grants = new Map();
  const rules = [];
  for (const {source, key, rank, item, targets} of packages.values()) {
    for (const [i, pair] of item.manifest.pairs.entries()) {
      if (pair.targets && !pair.targets.some(id => targets.has(id))) continue;
      const grant = rules.length;
      grants.set(grant, {sourceId: source.id, manifestId: item.manifestId, layer: pair.layer, key});
      const transform = {fit: settings.fit, ...item.manifest.defaults, ...pair.transform};
      const title = item.manifest.title ?? item.manifest.id ?? item.path;
      const asset = item.layers?.[pair.layer];
      const revision = JSON.stringify([key, i, pair.original, pair.layer, asset?.id, asset?.version, sourceEpochs.get(source.id),
        item.layerErrors?.[pair.layer], rank, item.manifest.priority, source.name, title, transform]);
      rules.push({grant, revision, ...pair, rank, priority: item.manifest.priority,
        source: source.name, title, transform});
    }
  }
  rules.sort((a, b) => a.rank - b.rank || b.priority - a.priority);
  const result = {visit, settings, packages: packages.size, rules};
  entry = {visit, grants, result, tabId: sender.tab.id, url: url.href};
  tickets.delete(documentId);
  tickets.set(documentId, entry);
  if (tickets.size > 256) tickets.delete(tickets.keys().next().value);
  return result;
}

function indexedLayer(grant) {
  const source = sourceById(grant.sourceId);
  const snapshot = snapshots.get(grant.sourceId);
  if (!source?.enabled || !usable(snapshot) || disabled.has(grant.key)) throw new Error('Source or package unavailable');
  const record = snapshot.packages.find(record => record.manifestId === grant.manifestId);
  const item = record?.layers?.[grant.layer];
  if (!item) throw new Error(record?.layerErrors?.[grant.layer] ??
    'Layer unavailable: ' + grant.layer + '. Rescan to check the file.');
  return {source, item, key: JSON.stringify([source.id, sourceEpochs.get(source.id), item.id, item.version])};
}

async function loadLayer(grant) {
  const {source, item, key} = indexedLayer(grant);
  const folder = source.folder;
  const stillCurrent = () => {
    try {
      const latest = indexedLayer(grant);
      return latest.key === key && latest.source.folder === folder;
    } catch { return false; }
  };
  if (!downloads.has(key)) {
    const task = runDownload(async () => {
      const local = await providerFor(source);
      let raster;
      try {
        await local.root();
        const bytes = await local.read(item.archive ?? item, item.archive ? MAX_ZIP : MAX_ASSET);
        const cached = recentAssets.get(key);
        if (cached) {
          recentAssets.delete(key);
          recentAssets.set(key, cached);
          return cached;
        }
        const blob = item.archive ? await readZipEntry(bytes, item.entry, MAX_ASSET) : bytes;
        raster = await rasterInfo(blob, grant.layer);
      } catch (error) {
        if (error.kind === 'access' || ['NotFoundError', 'NotAllowedError'].includes(error.name)) {
          if (!deniedAssets.has(key)) {
            deniedAssets.add(key);
            if (deniedAssets.size > 4096) deniedAssets.delete(deniedAssets.values().next().value);
            changed();
          }
          void sync(source.id).catch(console.error);
        }
        throw error;
      }
      // A source may have been updated or removed while the read was in flight.
      if (!stillCurrent()) throw new Error('Source changed during loading');
      deniedAssets.delete(key);
      const {blob, width, height} = raster;
      const result = {...await serializeBlob(blob), width, height};
      if (!stillCurrent()) throw new Error('Source changed during loading');
      const chars = result.base64.length;
      if (chars <= assetCacheLimit) {
        while (cachedAssetChars + chars > assetCacheLimit || recentAssets.size >= 64) {
          const oldest = recentAssets.keys().next().value;
          cachedAssetChars -= recentAssets.get(oldest).base64.length;
          recentAssets.delete(oldest);
        }
        recentAssets.set(key, result);
        cachedAssetChars += chars;
      }
      return result;
    }).finally(() => downloads.delete(key));
    downloads.set(key, task);
  }
  return downloads.get(key);
}

function permissionPattern(value) {
  const url = httpUrl(value);
  return url.protocol + '//' + url.hostname + '/*';
}

async function siteScripts() {
  const {origins = []} = await chrome.permissions.getAll();
  const matches = origins.filter(origin => /^(https?:|\*:)\/\//.test(origin));
  const registered = await chrome.scripting.getRegisteredContentScripts({ids: ['translation-page']});
  if (matches.length) {
    /** @type {chrome.scripting.RegisteredContentScript[]} */
    const scripts = [{
      id: 'translation-page', matches, js: ['page-entry.js'], runAt: 'document_idle'
    }];
    if (registered.length) await chrome.scripting.updateContentScripts(scripts);
    else await chrome.scripting.registerContentScripts(scripts);
  } else if (registered.length) {
    await chrome.scripting.unregisterContentScripts({ids: ['translation-page']});
  }
  return matches;
}

async function inject(tabId) {
  await chrome.scripting.executeScript({target: {tabId}, files: ['page-entry.js']});
}

async function siteChanged() {
  const matches = await mutate(siteScripts);
  const tabs = matches.length ? await chrome.tabs.query({url: matches}) : [];
  await Promise.allSettled(tabs.map(tab => inject(tab.id)));
  changed();
}

async function extensionMessage(message) {
  switch (message.type) {
    case 'manager': {
      const packages = [];
      const rows = sources.map(source => {
        const snapshot = snapshots.get(source.id);
        for (const item of snapshot?.packages ?? []) {
          packages.push({key: packageKey(source.id, item), source: source.name, path: item.path,
            error: item.error ?? (usable(snapshot) ? undefined : snapshot.error), manifest: item.manifest,
            missing: item.manifest?.pairs.filter(pair => !item.layers?.[pair.layer]).length,
            layerErrors: Object.values(item.layerErrors ?? {})});
        }
        return {...source, folder: source.type === 'local' ? source.folder : undefined,
          ...Object.fromEntries(['kind','error','synced','checked'].map(key => [key, snapshot?.[key]])),
          count: snapshot?.packages?.length ?? 0,
          layers: snapshot?.packages?.reduce((total, item) => total + Object.keys(item.layers ?? {}).length, 0) ?? 0};
      });
      return {sources: rows, packages, settings, disabled: [...disabled],
        origins: (await chrome.permissions.getAll()).origins ?? []};
    }
    case 'add-source': {
      const {id, name, sourceType} = message;
      if (!/^[a-f0-9-]{36}$/.test(id) || !name?.trim() || !['local', 'zip'].includes(sourceType)) throw new Error('Invalid source');
      const handle = await db('handles', 'get', id);
      if (handle?.kind !== (sourceType === 'zip' ? 'file' : 'directory')) throw new Error('Invalid local source handle');
      await mutate(async () => {
        if (sourceById(id)) throw new Error('Source already exists');
        sources.push({id, name: name.trim().slice(0, 160), type: sourceType, folder: name, enabled: true, auto: true, interval: 0});
        await saveSources();
      });
      await sync(id);
      return true;
    }
    case 'source-update': return mutate(async () => {
      const source = sourceById(message.id);
      if (!source) throw new Error('Unknown source');
      const {name, enabled, auto, interval} = message.patch;
      if (typeof name === 'string' && name.trim()) source.name = name.trim().slice(0, 160);
      if (typeof enabled === 'boolean') source.enabled = enabled;
      if (typeof auto === 'boolean') source.auto = auto;
      if (Number.isInteger(interval) && interval >= 0 && interval <= 10080) source.interval = interval;
      await saveSources();
      changed();
      return true;
    });
    case 'reorder': return mutate(async () => {
      const order = message.order;
      if (order.length !== sources.length || new Set(order).size !== sources.length ||
        order.some(id => !sourceById(id))) throw new Error('Source list changed. Reload and try again.');
      sources = order.map(sourceById);
      await saveSources();
      changed();
      return true;
    });
    case 'remove-source': return mutate(async () => {
      sources = sources.filter(source => source.id !== message.id);
      disabled = new Set([...disabled].filter(key => JSON.parse(key)[0] !== message.id));
      await chrome.storage.local.set({sources, disabled: [...disabled]});
      snapshots.delete(message.id);
      sourceEpochs.delete(message.id);
      changed();
      await Promise.all([writeSnapshot(message.id, undefined, undefined), db('handles', 'delete', message.id)]);
      return true;
    });
    case 'refresh': {
      const selected = message.id ? sources.filter(source => source.id === message.id) : [...sources];
      if (message.id && !selected.length) throw new Error('Unknown source');
      const results = await Promise.allSettled(selected.map(source => sync(source.id)));
      const failures = results.flatMap((result, i) => {
        const reason = result.status === 'rejected' ? result.reason.message :
          result.value ? result.value.error : 'Source changed during refresh';
        return reason ? [selected[i].name + ' (' + reason + ')'] : [];
      });
      if (failures.length) throw new Error('Refresh failed for ' + failures.join(', '));
      return true;
    }
    case 'package-toggle': return mutate(async () => {
      if (message.enabled) disabled.delete(message.key);
      else disabled.add(message.key);
      await chrome.storage.local.set({disabled: [...disabled]});
      changed();
      return true;
    });
    case 'settings': return mutate(async () => {
      const {enabled, translated, opacity, fit, interval, diagnostics, checkOnNavigation} = message.patch;
      const next = {...settings};
      for (const [key, value] of Object.entries({enabled, translated, diagnostics, checkOnNavigation})) {
        if (typeof value === 'boolean') next[key] = value;
      }
      if (Number.isFinite(opacity) && opacity >= 0 && opacity <= 1) next.opacity = opacity;
      if (FITS.includes(fit)) next.fit = fit;
      if (Number.isInteger(interval) && interval >= 1 && interval <= 10080) next.interval = interval;
      const redrawOnly = Object.keys(message.patch).every(key => key === 'opacity' || key === 'translated');
      settings = next;
      await chrome.storage.local.set({settings});
      if (redrawOnly) {
        for (const entry of tickets.values()) entry.result.settings = settings;
        void chrome.tabs.query({}).then(tabs => Promise.allSettled(tabs.map(tab =>
          chrome.tabs.sendMessage(tab.id, {type: 'view-settings', settings}, {frameId: 0})
        ))).catch(() => {});
      } else changed();
      return settings;
    });
    case 'tab': {
      const tab = await chrome.tabs.get(message.tabId);
      let pattern;
      try { pattern = permissionPattern(tab.url); } catch {}
      return {settings, url: tab.url, pattern,
        permitted: Boolean(pattern && await chrome.permissions.contains({origins: [pattern]}))};
    }
    case 'inject': await inject(message.tabId); return true;
    case 'local-replaced': {
      await jobs.get(message.id)?.catch(() => {});
      await mutate(async () => {
        const source = sourceById(message.id);
        if (!source) throw new Error('Unknown local source');
        snapshots.delete(source.id);
        sourceEpochs.set(source.id, (sourceEpochs.get(source.id) ?? 0) + 1);
        await writeSnapshot(source.id, undefined, undefined);
        changed();
      });
      await sync(message.id);
      return true;
    }
    case 'site-changed': await siteChanged(); return true;
    default: throw new Error('Unknown extension action');
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  const internal = sender.id === chrome.runtime.id && sender.url?.startsWith(chrome.runtime.getURL('')) &&
    ['/manager.html', '/popup.html'].includes(new URL(sender.url).pathname);
  if (!internal && !identify(sender)) return false;
  (async () => {
    await ready;
    if (internal) return extensionMessage(message);
    const url = pageAddress(sender, message.url);
    if (message.type === 'page-rules') return pageRules(sender, url, message.manual === true);
    if (!await chrome.permissions.contains({origins: [permissionPattern(url.href)]})) throw new Error('Website access was removed');
    const ticket = tickets.get(sender.documentId);
    if (!ticket || ticket.visit !== message.visit || ticket.url !== url.href) throw new Error('Page context changed');
    if (message.type === 'layer') {
      const grant = ticket.grants.get(message.grant);
      if (!grant) throw new Error('Layer is unavailable on this page');
      const result = await loadLayer(grant);
      if (tickets.get(sender.documentId) !== ticket) throw new Error('Page context changed');
      return result;
    }
    throw new Error('Unauthorized page action');
  })().then(value => respond({value}), error => respond({error: error.message}));
  return true;
});

chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'library-sync') void ready.then(() => refreshDue());
});
chrome.runtime.onStartup.addListener(() => void ready.then(() => refreshDue(true)));
chrome.runtime.onInstalled.addListener(() => void ready.then(siteChanged));
chrome.permissions.onAdded.addListener(() => void ready.then(siteChanged));
chrome.permissions.onRemoved.addListener(() => void ready.then(siteChanged));
chrome.tabs.onRemoved.addListener(tabId => {
  for (const [id, ticket] of tickets) if (ticket.tabId === tabId) tickets.delete(id);
});
function navigation(details) {
  if (details.frameId !== 0 || details.documentLifecycle !== 'active') return;
  void (async () => {
    const target = {documentId: details.documentId};
    try {
      await chrome.tabs.sendMessage(details.tabId, {type: 'page-navigated'}, target);
    } catch {
      await ready;
      if (!settings.checkOnNavigation) return;
      if (!await chrome.permissions.contains({origins: [permissionPattern(details.url)]})) return;
      await chrome.scripting.executeScript({
        target: {tabId: details.tabId, documentIds: [details.documentId]}, files: ['page-entry.js']
      });
    }
  })().catch(() => {});
}
const webPages = {url: [{schemes: ['http', 'https']}]};
chrome.webNavigation.onCompleted.addListener(navigation, webPages);
chrome.webNavigation.onHistoryStateUpdated.addListener(navigation, webPages);
chrome.webNavigation.onReferenceFragmentUpdated.addListener(navigation, webPages);

