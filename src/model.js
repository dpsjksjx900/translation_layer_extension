export const DEFAULT_SETTINGS = {
  enabled: true, translated: true, opacity: 1, fit: 'stretch', interval: 30,
  diagnostics: true, checkOnNavigation: true
};
export const FITS = ['stretch', 'contain', 'cover'];
export const MAX_MANIFEST = 512 * 1024;
export const MAX_ASSET = 12 * 1024 * 1024;
export const MAX_PIXELS = 24_000_000;
const failure = message => { throw new Error(message); };
const object = (value, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) failure(label + ' must be an object');
  return value;
};
const string = (value, label, max = 2048) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max) failure('Invalid ' + label);
  return value;
};
const integer = (value, label, min, max) => {
  if (!Number.isInteger(value) || value < min || value > max) failure('Invalid ' + label);
  return value;
};
const list = (value, label, min, max) => {
  if (!Array.isArray(value) || value.length < min || value.length > max) failure('Invalid ' + label);
  return value;
};

export function httpUrl(value) {
  string(value, 'URL');
  if (!/^https?:\/\//i.test(value) || /[\s\\]/u.test(value)) failure('Use an absolute HTTP(S) URL');
  const url = new URL(value);
  if (url.username || url.password) failure('Credentials are forbidden in URLs');
  return url;
}

export function targetOrigin(url) {
  const parsed = httpUrl(url);
  if (parsed.host.includes('*')) failure('Wildcards belong after the hostname');
  return parsed.origin;
}

export function safePart(name) {
  return name && name !== '.' && name !== '..' && !/[\\/:\x00-\x1f%]/u.test(name);
}

export function layerPath(value) {
  string(value, 'layer path', 512);
  if (!/\.(png|webp)$/i.test(value) || !value.split('/').every(safePart)) {
    failure('Use a package-relative PNG or WebP path');
  }
  return value;
}

export function transform(value = {}) {
  object(value, 'transform');
  const result = {};
  for (const [key, min, max] of [
    ['x', -100, 100], ['y', -100, 100], ['width', Number.MIN_VALUE, 100],
    ['height', Number.MIN_VALUE, 100], ['rotation', -36000, 36000], ['opacity', 0, 1]
  ]) {
    if (value[key] === undefined) continue;
    if (!Number.isFinite(value[key]) || value[key] < min || value[key] > max) failure('Invalid ' + key);
    result[key] = value[key];
  }
  if (value.fit !== undefined) {
    if (!FITS.includes(value.fit)) failure('Invalid rendering fit');
    result.fit = value.fit;
  }
  return result;
}

function original(value) {
  object(value, 'original rule');
  const rule = {};
  if (value.url !== undefined) rule.url = httpUrl(value.url).href;
  if (value.urlPattern !== undefined) {
    rule.urlPattern = httpUrl(value.urlPattern).href;
    targetOrigin(rule.urlPattern);
  }
  if (value.ignoreQuery !== undefined) {
    if (!rule.url && !rule.urlPattern) failure('ignoreQuery needs a URL rule');
    rule.ignoreQuery = list(value.ignoreQuery, 'ignoreQuery', 1, 64).map(key => string(key, 'query key', 128));
  }
  if (value.filename !== undefined) {
    rule.filename = string(value.filename, 'filename', 512);
    if (/[\\/]/.test(rule.filename)) failure('Filename must be a basename');
  }
  for (const key of ['selector', 'collection']) {
    if (value[key] !== undefined) rule[key] = string(value[key], key, 512);
  }
  if (value.index !== undefined) {
    if (!rule.collection) failure('index requires an explicit collection selector');
    rule.index = integer(value.index, 'image index', 0, 100000);
  } else if (rule.collection) failure('collection requires an index');
  if (!rule.url && !rule.urlPattern && !rule.filename && !rule.selector && !rule.collection) {
    failure('Provide at least one original matching condition');
  }
  return rule;
}

export function parseManifest(text) {
  const value = object(JSON.parse(text.replace(/^\uFEFF/, '')), 'manifest');
  if (value.schemaVersion !== 1) failure('Unsupported schemaVersion (expected 1)');
  const manifest = {schemaVersion: 1};
  for (const key of ['id', 'title', 'creator', 'translator', 'version', 'sourceLanguage', 'language']) {
    if (value[key] !== undefined) manifest[key] = string(value[key], key, 256);
  }
  manifest.priority = value.priority === undefined ? 0 : integer(value.priority, 'priority', -10000, 10000);
  manifest.defaults = transform(value.defaults);
  const ids = new Set();
  manifest.targets = list(value.targets, 'targets', 1, 128).map(target => {
    object(target, 'target');
    if ((target.url === undefined) === (target.urlPattern === undefined)) failure('Target needs exactly one of url or urlPattern');
    const key = target.url === undefined ? 'urlPattern' : 'url';
    const url = httpUrl(target[key]).href;
    const result = {[key]: url, origin: targetOrigin(url)};
    if (target.id !== undefined) {
      result.id = string(target.id, 'target id', 256);
      if (ids.has(result.id)) failure('Duplicate target id');
      ids.add(result.id);
    }
    return result;
  });
  manifest.pairs = list(value.pairs, 'pairs', 1, 10000).map(pair => {
    object(pair, 'pair');
    const result = {original: original(pair.original), layer: layerPath(pair.layer), transform: transform(pair.transform)};
    if (pair.targets !== undefined) {
      result.targets = list(pair.targets, 'pair targets', 1, 128);
      if (result.targets.some(id => !ids.has(id))) failure('Pair references an unknown target id');
    }
    return result;
  });
  return manifest;
}

export function glob(pattern, value) {
  // Ordered literal segments avoid regular-expression backtracking on untrusted patterns.
  const [head, ...parts] = pattern.split('*');
  if (!parts.length) return pattern === value;
  const tail = parts.pop();
  if (!value.startsWith(head) || !value.endsWith(tail)) return false;
  let offset = head.length;
  const end = value.length - tail.length;
  for (const part of parts) {
    const at = value.indexOf(part, offset);
    if (at < 0 || at + part.length > end) return false;
    offset = at + part.length;
  }
  return offset <= end;
}

export function targetMatches(target, url) {
  const value = new URL(url);
  if (value.origin !== target.origin) return false;
  const expected = target.url ?? target.urlPattern;
  if (!expected.includes('#')) value.hash = '';
  return target.url ? value.href === target.url : glob(expected, value.href);
}

function withoutQuery(url, ignored) {
  if (!ignored?.length) return url.href;
  // Preserve the raw spelling and ordering of unrelated query parameters.
  const query = url.search.slice(1).split('&').filter(part => {
    const key = new URLSearchParams(part).keys().next().value;
    return !ignored.includes(key);
  }).join('&');
  return url.origin + url.pathname + (query ? '?' + query : '') + url.hash;
}

export function matchUrl(rule, candidates) {
  if (!rule.url && !rule.urlPattern && !rule.filename) return true;
  const expected = rule.url && withoutQuery(new URL(rule.url), rule.ignoreQuery).split('#')[0];
  const pattern = rule.urlPattern && withoutQuery(new URL(rule.urlPattern), rule.ignoreQuery).split('#')[0];
  return candidates.some(candidate => {
    let url;
    try { url = httpUrl(candidate); } catch { return false; }
    url.hash = '';
    const actual = withoutQuery(url, rule.ignoreQuery);
    if (expected && actual !== expected) return false;
    if (pattern && !glob(pattern, actual)) return false;
    if (!rule.filename) return true;
    try { return decodeURIComponent(url.pathname.split('/').at(-1)) === rule.filename; }
    catch { return false; }
  });
}

/**
 * @template {{rank: number, priority: number}} Candidate
 * @template Asset
 * @param {Candidate[]} candidates
 * @param {(candidate: Candidate) => Asset | Promise<Asset>} load
 * @returns {Promise<{candidate?: Candidate, value?: Asset, decisions: {candidate: Candidate, reason: string}[]}>}
 */
export async function resolveCandidates(candidates, load) {
  const decisions = [];
  for (let i = 0; i < candidates.length;) {
    const first = candidates[i];
    const group = [];
    do { group.push(candidates[i++]); }
    while (i < candidates.length && candidates[i].rank === first.rank && candidates[i].priority === first.priority);
    const valid = [];
    for (const candidate of group) {
      try { valid.push({candidate, value: await load(candidate)}); }
      catch (error) { decisions.push({candidate, reason: error.message}); }
      if (valid.length >= 2) break;
    }
    if (valid.length > 1) {
      for (const {candidate, value} of valid) {
        if (value && typeof value === 'object' && 'close' in value && typeof value.close === 'function') value.close();
        decisions.push({candidate, reason: 'Ambiguous equal-priority layers'});
      }
      const decided = new Set(decisions.map(entry => entry.candidate));
      for (const candidate of candidates) {
        if (!decided.has(candidate)) {
          decisions.push({candidate, reason: 'Blocked by ambiguity at higher or equal priority'});
        }
      }
      return {decisions};
    }
    if (valid.length) {
      decisions.push({candidate: valid[0].candidate, reason: 'Selected'});
      for (const candidate of candidates.slice(i)) decisions.push({candidate, reason: 'Lower priority'});
      return {...valid[0], decisions};
    }
  }
  return {decisions};
}

