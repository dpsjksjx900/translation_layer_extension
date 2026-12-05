import {matchUrl, resolveCandidates} from './model.js';
import {objectRect, layerRect, intersect, subtractRect} from './geometry.js';

const entries = new Map();
const visible = new Set();
const hosts = new Map();
const pending = new Set();
const overlays = new Set();
const parked = new Map();
const parkedPixelLimit = 4_000_000;
let parkedPixels = 0;
let mediaIndex;
let hasSelectors = false;
let state, generation = 0, scanTimer, frame, running = 0;
let href = location.href;
let manualCheck = false;
const overlayElements = new WeakSet();
async function send(message) {
  const result = await chrome.runtime.sendMessage(message);
  if (!result || result.error) throw new Error(result?.error ?? 'Extension unavailable');
  return result.value;
}

const nearby = new IntersectionObserver(changes => {
  for (const {target, isIntersecting} of changes) {
    if (isIntersecting) visible.add(target);
    else {
      visible.delete(target);
      pending.delete(target);
      const record = entries.get(target);
      if (record?.canvas) park(record);
      if (record?.retries) {
        clearTimeout(record.retryTimer);
        record.retryTimer = undefined;
        record.retries = 0;
        record.done = false;
      }
    }
  }
  for (const {target, isIntersecting} of changes) {
    if (!isIntersecting) continue;
    const record = entries.get(target);
    if (parked.has(record)) {
      unpark(record);
      overlays.add(record);
      drawSoon();
    } else enqueue(target);
  }
}, {rootMargin: '400px'});
const resize = new ResizeObserver(drawSoon);
let documentRoot = document.documentElement;
resize.observe(documentRoot);

function unpark(record) {
  if (parked.has(record)) {
    parkedPixels -= parked.get(record);
    parked.delete(record);
  }
}

function park(record) {
  overlays.delete(record);
  record.clip.remove();
  const pixels = record.canvas.width * record.canvas.height;
  parked.set(record, pixels);
  parkedPixels += pixels;
  while (parkedPixels > parkedPixelLimit || parked.size > 8) {
    const oldest = parked.keys().next().value;
    clearOverlay(oldest);
    oldest.done = false;
    oldest.candidate = undefined;
  }
  drawSoon();
}

function clearOverlay(record) {
  unpark(record);
  overlays.delete(record);
  record.canvas?.remove();
  if (record.canvas) {
    record.canvas.width = 0;
    record.canvas.height = 0;
  }
  record.clip?.remove();
  record.canvas = record.clip = undefined;
}

function remove(image) {
  const record = entries.get(image);
  if (record) {
    clearTimeout(record.retryTimer);
    clearOverlay(record);
  }
  entries.delete(image);
  nearby.unobserve(image);
  resize.unobserve(image);
  visible.delete(image);
  pending.delete(image);
}

function reset() {
  mediaIndex = undefined;
  for (const image of entries.keys()) remove(image);
  for (const host of hosts.values()) host.element.remove();
  hosts.clear();
}

function sourcesFor(image) {
  const srcset = [image, ...(image.parentElement?.tagName === 'PICTURE'
    ? image.parentElement.querySelectorAll('source') : [])];
  const candidates = [image.currentSrc, image.getAttribute('src'), image.getAttribute('data-src'),
    image.getAttribute('data-original'), image.getAttribute('data-lazy-src')];
  for (const node of srcset) {
    for (const name of ['srcset', 'data-srcset']) {
      const input = node.getAttribute(name);
      if (!input) continue;
      // A trailing comma ends a descriptorless URL. Internal commas belong to the URL.
      let rest = input;
      while (rest) {
        rest = rest.replace(/^[,\t\n\f\r ]+/, '');
        const token = rest.match(/^[^\t\n\f\r ]+/)?.[0];
        if (!token) break;
        rest = rest.slice(token.length);
        if (!token.startsWith('data:')) candidates.push(token.replace(/,+$/, ''));
        if (!token.endsWith(',')) {
          const end = rest.indexOf(',');
          rest = end < 0 ? '' : rest.slice(end + 1);
        }
      }
    }
  }
  return [...new Set(candidates.filter(Boolean).flatMap(candidate => {
    try { return [new URL(candidate, document.baseURI).href]; } catch { return []; }
  }))];
}

function indexImages() {
  const images = Array.from(document.images, image => ({
    image, urls: sourcesFor(image), active: image.currentSrc || image.src
  }));
  const byUrl = new Map();
  for (const image of images) {
    for (const url of new Set(image.urls.map(value => value.split('#')[0]))) {
      if (!byUrl.has(url)) byUrl.set(url, []);
      byUrl.get(url).push(image);
    }
  }
  return {images, byUrl, byImage: new Map(images.map(entry => [entry.image, entry])),
    urlMatches: new WeakMap()};
}

function matchImages({images, byUrl, byImage, urlMatches}) {
  const candidates = new Map();
  const issues = [];
  const select = new Map();
  const selections = query => {
    if (!select.has(query)) {
      const nodes = [...document.querySelectorAll(query)].filter(node => node instanceof HTMLImageElement);
      select.set(query, {nodes, set: new Set(nodes)});
    }
    return select.get(query);
  };
  for (const rule of state.rules) {
    const condition = rule.original;
    let possible;
    try {
      possible = urlMatches.get(condition);
      if (!possible) {
        const collection = condition.collection ?
          byImage.get(selections(condition.collection).nodes[condition.index]) : undefined;
        const selection = condition.selector ? selections(condition.selector).set : undefined;
        const exact = condition.url && !condition.ignoreQuery?.length;
        let available = images;
        if (condition.collection) available = collection ? [collection] : [];
        else if (exact) available = byUrl.get(condition.url.split('#')[0]) ?? [];
        else if (selection) available = Array.from(selection, image => byImage.get(image)).filter(Boolean);
        possible = available.filter(({image, urls}) =>
          (!selection || selection.has(image)) && matchUrl(condition, urls));
        if (!condition.collection && !condition.selector) urlMatches.set(condition, possible);
      }
    } catch {
      issues.push({source: rule.source, title: rule.title, reason: 'Invalid CSS selector'});
      continue;
    }
    // Repeated elements are safe only if they report the same active original.
    const distinct = new Set(possible.map(({image, urls, active}) => active || urls[0] || image));
    if (distinct.size > 1) {
      issues.push({source: rule.source, title: rule.title, reason: 'Rule matches distinct originals', layer: rule.layer});
      continue;
    }
    for (const {image} of possible) {
      if (!candidates.has(image)) candidates.set(image, []);
      candidates.get(image).push(rule);
    }
  }
  return {candidates, issues};
}

let matchingIssues = [];
function scan() {
  clearTimeout(scanTimer);
  scanTimer = undefined;
  if (href !== location.href) {
    void refresh();
    return;
  }
  if (!state?.settings.enabled || !state.rules.length) {
    reset();
    return;
  }
  const {candidates, issues} = matchImages(mediaIndex ??= indexImages());
  matchingIssues = issues;
  for (const image of entries.keys()) if (!candidates.has(image)) remove(image);
  for (const [image, rules] of candidates) {
    const record = entries.get(image);
    const original = image.currentSrc || image.src;
    if (record?.original !== original || record?.rules.length !== rules.length ||
        rules.some((rule, i) => rule.revision !== record.rules[i].revision)) {
      remove(image);
      entries.set(image, {original, rules, image, done: false});
      nearby.observe(image);
      resize.observe(image);
    } else record.rules = rules;
    enqueue(image);
  }
  drawSoon();
}

function scanSoon() {
  if (!scanTimer) scanTimer = setTimeout(scan, 80);
}

function mediaChanged() {
  mediaIndex = undefined;
  scanSoon();
}

function enqueue(image) {
  const record = entries.get(image);
  if (state?.settings.translated && state.settings.opacity > 0 && visible.has(image) && image.complete && image.naturalWidth && record && !record.done &&
      !record.loading && !record.retryTimer) {
    pending.add(image);
    pump();
  }
}

function pump() {
  while (running < 1 && pending.size) {
    const image = pending.values().next().value;
    pending.delete(image);
    const record = entries.get(image);
    if (!record || !visible.has(image) || !state?.settings.translated || !state.settings.opacity) continue;
    running++;
    record.loading = true;
    const pageVisit = state.visit;
    void render(record, state, generation).catch(console.warn).finally(() => {
      record.loading = false;
      running--;
      if (state?.visit !== pageVisit && !record.done) enqueue(image);
      pump();
    });
  }
}

/** @typedef {{rank: number, priority: number, grant: number, transform: Record<string, number | string>}} RenderRule */

async function render(record, page, current) {
  const rules = /** @type {RenderRule[]} */ (record.rules);
  const {candidate, value, decisions} = await resolveCandidates(rules, async rule => {
    if (current !== generation || state?.visit !== page.visit || entries.get(record.image) !== record) throw new Error('Image changed');
    let asset;
    try { asset = await send({type: 'layer', url: location.href, visit: page.visit, grant: rule.grant}); }
    catch (error) {
      if (current === generation && state?.visit === page.visit && error.message === 'Page context changed') void refresh();
      throw error;
    }
    if (current !== generation || entries.get(record.image) !== record || !visible.has(record.image)) {
      throw new Error('Image changed');
    }
    const binary = atob(asset.base64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
    const scale = Math.min(1, 3200 / Math.max(asset.width, asset.height),
      Math.sqrt(4_000_000 / (asset.width * asset.height)));
    const resizeWidth = Math.max(1, Math.floor(asset.width * scale));
    const resizeHeight = Math.max(1, Math.floor(asset.height * scale));
    try {
      return await createImageBitmap(new Blob([bytes], {type: asset.type}), {resizeWidth, resizeHeight});
    } catch {
      throw new Error('Layer image is corrupt');
    }
  });
  try {
    if (current !== generation || state?.visit !== page.visit || entries.get(record.image) !== record || !visible.has(record.image)) return;
    record.done = true;
    record.candidate = candidate;
    record.decisions = decisions;
    if (!value && decisions.length && (record.retries ?? 0) < 3 &&
        !decisions.some(({reason}) => reason === 'Ambiguous equal-priority layers')) {
      record.retries = (record.retries ?? 0) + 1;
      record.done = false;
      record.retryTimer = setTimeout(() => {
        record.retryTimer = undefined;
        enqueue(record.image);
      }, 1000 * 2 ** (record.retries - 1));
    }
    if (value) {
      const clip = document.createElement('div');
      const canvas = document.createElement('canvas');
      canvas.width = value.width;
      canvas.height = value.height;
      canvas.getContext('bitmaprenderer').transferFromImageBitmap(value);
      clip.style.cssText = 'position:absolute;overflow:hidden;pointer-events:none;';
      canvas.style.cssText = 'position:absolute;display:block;pointer-events:none;max-width:none;max-height:none;';
      clip.append(canvas);
      record.clip = clip;
      record.canvas = canvas;
      overlays.add(record);
      drawSoon();
    }
  } catch (error) {
    record.candidate = undefined;
    record.decisions = [{candidate, reason: error.message}, ...decisions.filter(decision => decision.candidate !== candidate)];
  } finally { value?.close(); }
}

function overlayRoot(image) {
  const fullscreen = document.fullscreenElement;
  if (fullscreen) return fullscreen === image || !fullscreen.contains(image) ? null : fullscreen;
  for (let node = image.parentElement; node; node = node.parentElement) {
    if (node.matches('dialog:modal, :popover-open')) return node;
  }
  return document.documentElement;
}

function hostFor(key) {
  const scrollsWithDocument = key === document;
  const root = scrollsWithDocument ? document.documentElement : key;
  if (!hosts.has(key)) {
    const element = document.createElement('div');
    element.setAttribute('data-translation-layer-host', '');
    element.setAttribute('aria-hidden', 'true');
    element.style.cssText = 'all:initial!important;position:' + (scrollsWithDocument ? 'absolute' : 'fixed') +
      '!important;inset:0!important;display:block!important;pointer-events:none!important;z-index:2147483647!important;';
    overlayElements.add(element);
    const shadow = element.attachShadow({mode: 'closed'});
    hosts.set(key, {element, shadow, root});
  }
  const host = hosts.get(key);
  if (host.element.parentNode !== root) root.append(host.element);
  return host;
}

function uncoveredAreas(image, clip, blockers) {
  const left = Math.max(0, clip.x), right = Math.min(innerWidth, clip.x + clip.width);
  const top = Math.max(0, clip.y), bottom = Math.min(innerHeight, clip.y + clip.height);
  if (left >= right || top >= bottom) return [];
  // Inset the edge samples to avoid rounding onto the neighboring element.
  const insetX = Math.min(2, (right - left) / 4);
  const insetY = Math.min(2, (bottom - top) / 4);
  const centerX = (left + right) / 2, centerY = (top + bottom) / 2;
  const covers = new Set();
  for (const y of [centerY, top + insetY, bottom - insetY]) {
    for (const x of [centerX, left + insetX, right - insetX]) {
      const stack = document.elementsFromPoint(x, y);
      const originalIndex = stack.indexOf(image);
      // Rounded corners and custom clipping can omit the image at edge samples.
      if (originalIndex < 0 && x === centerX && y === centerY) return [];
      for (let i = 0; i < originalIndex; i++) {
        const hit = stack[i];
        if (hit.contains(image)) continue;
        if (!blockers.has(hit)) {
          const style = getComputedStyle(hit);
          const painted = Number(style.opacity) !== 0 && (
            Number(style.backgroundColor.match(/^rgba\(.+,\s*([\d.]+)\)$/)?.[1] ?? 1) !== 0 ||
            style.backgroundImage !== 'none' || style.backdropFilter !== 'none' ||
            hit.matches('img, video, canvas, iframe, svg, object, embed, input, button, select, textarea') ||
            Array.prototype.some.call(hit.childNodes, node => node.nodeType === Node.TEXT_NODE && node.textContent.trim())
          );
          if (painted) {
            const {x, y, width, height} = hit.getBoundingClientRect();
            blockers.set(hit, {x, y, width, height});
          } else blockers.set(hit, null);
        }
        const cover = blockers.get(hit);
        if (cover) covers.add(cover);
      }
    }
  }
  if (!covers.size) return undefined;
  let remaining = [clip];
  for (const cover of covers) {
    remaining = remaining.flatMap(rect => subtractRect(rect, cover));
    if (!remaining.length) break;
  }
  return remaining;
}

function imageGeometry(image, blockers) {
  const rect = image.getBoundingClientRect();
  if (rect.right <= 0 || rect.bottom <= 0 || rect.left >= innerWidth || rect.top >= innerHeight) return null;
  const css = getComputedStyle(image);
  if (css.visibility !== 'visible' || !rect.width || !rect.height) return null;
  const left = parseFloat(css.paddingLeft) + parseFloat(css.borderLeftWidth);
  const right = parseFloat(css.paddingRight) + parseFloat(css.borderRightWidth);
  const top = parseFloat(css.paddingTop) + parseFloat(css.borderTopWidth);
  const bottom = parseFloat(css.paddingBottom) + parseFloat(css.borderBottomWidth);
  // Preserve fractional layout dimensions when measuring viewport scale.
  const borderBox = css.boxSizing === 'border-box';
  const width = parseFloat(css.width) + (borderBox ? 0 : left + right);
  const height = parseFloat(css.height) + (borderBox ? 0 : top + bottom);
  if (!width || !height) return null;
  const scaleX = rect.width / width, scaleY = rect.height / height;
  const box = {x: rect.x + left * scaleX, y: rect.y + top * scaleY,
    width: (width - left - right) * scaleX, height: (height - top - bottom) * scaleY};
  const original = objectRect(box, {width: image.naturalWidth, height: image.naturalHeight},
    css.objectFit, css.objectPosition, [scaleX, scaleY]);
  let clip = intersect(box, original);
  let viewportPositioned = false;
  for (let node = image; node; node = node.parentElement) {
    const style = node === image ? css : getComputedStyle(node);
    if (style.position === 'fixed' || style.position === 'sticky') viewportPositioned = true;
    // A fully hidden original should not show a translation during a page fade.
    if (Number(style.opacity) === 0) return null;
    // Rotated, reflected and perspective ancestors need a full CSS transform mapping.
    if (style.transform !== 'none') {
      const matrix = new DOMMatrixReadOnly(style.transform);
      if (!matrix.is2D || matrix.b || matrix.c || matrix.a <= 0 || matrix.d <= 0) return null;
    }
    if (style.rotate !== 'none' && !/^0(?:deg|rad|turn)$/.test(style.rotate)) return null;
    if (node === image || node === document.body || node === document.documentElement) continue;
    const clipX = /hidden|clip|auto|scroll/.test(style.overflowX);
    const clipY = /hidden|clip|auto|scroll/.test(style.overflowY);
    if (clipX || clipY) {
      const bounds = node.getBoundingClientRect();
      const sx = bounds.width / (node.offsetWidth || bounds.width || 1);
      const sy = bounds.height / (node.offsetHeight || bounds.height || 1);
      clip = intersect(clip, {
        x: clipX ? bounds.x + node.clientLeft * sx : clip.x,
        y: clipY ? bounds.y + node.clientTop * sy : clip.y,
        width: clipX ? node.clientWidth * sx : clip.width,
        height: clipY ? node.clientHeight * sy : clip.height
      });
    }
  }
  const uncovered = uncoveredAreas(image, clip, blockers);
  if (uncovered && !uncovered.length) return null;
  return {original, clip, uncovered, viewportPositioned, scaleX, scaleY, radius: css.borderRadius};
}

function place(element, rect) {
  Object.assign(element.style, {left: rect.x + 'px', top: rect.y + 'px', width: rect.width + 'px', height: rect.height + 'px'});
}

function draw() {
  frame = undefined;
  const layouts = [];
  const blockers = new Map();
  const roots = new Map();
  for (const record of overlays) {
    const {image} = record;
    const root = image.isConnected && state?.settings.translated && state.settings.opacity ? overlayRoot(image) : null;
    const geometry = root && imageGeometry(image, blockers);
    if (!geometry?.clip.width || !geometry?.clip.height) {
      layouts.push({record});
      continue;
    }
    // Let the browser scroll ordinary page overlays together with their originals.
    const key = root === document.documentElement && !document.fullscreenElement && !geometry.viewportPositioned
      ? document : root;
    layouts.push({record, key, geometry});
    roots.set(key, undefined);
  }
  for (const root of roots.keys()) hostFor(root);
  for (const root of roots.keys()) {
    const host = hosts.get(root);
    const rect = host.element.getBoundingClientRect();
    const css = getComputedStyle(host.element);
    roots.set(root, {host, rect,
      sx: rect.width / (parseFloat(css.width) || rect.width || 1),
      sy: rect.height / (parseFloat(css.height) || rect.height || 1)});
  }
  for (const {record, key, geometry} of layouts) {
    const {clip, canvas, candidate} = record;
    if (!geometry) {
      clip.hidden = true;
      continue;
    }
    const {host, rect, sx, sy} = roots.get(key);
    if (clip.parentNode !== host.shadow) host.shadow.append(clip);
    clip.hidden = false;
    place(clip, {x: (geometry.clip.x - rect.x) / sx, y: (geometry.clip.y - rect.y) / sy,
      width: geometry.clip.width / sx, height: geometry.clip.height / sy});
    clip.style.borderRadius = geometry.radius;
    clip.style.clipPath = geometry.uncovered ? 'path("' + geometry.uncovered.map(rect => {
      const x = (rect.x - geometry.clip.x) / sx, y = (rect.y - geometry.clip.y) / sy;
      const w = rect.width / sx, h = rect.height / sy;
      return `M ${x.toFixed(4)} ${y.toFixed(4)} h ${w.toFixed(4)} v ${h.toFixed(4)} h ${(-w).toFixed(4)} Z`;
    }).join(' ') + '")' : '';
    const transform = candidate.transform;
    const area = layerRect(geometry.original, transform);
    const width = area.width / geometry.scaleX, height = area.height / geometry.scaleY;
    // Fit and rotate in the image's layout coordinates before applying the page scale.
    place(canvas, {x: (area.x + area.width / 2 - geometry.clip.x) / sx - width / 2,
      y: (area.y + area.height / 2 - geometry.clip.y) / sy - height / 2, width, height});
    canvas.style.objectFit = transform.fit === 'stretch' ? 'fill' : transform.fit;
    canvas.style.transform = `scale(${geometry.scaleX / sx}, ${geometry.scaleY / sy}) rotate(${transform.rotation ?? 0}deg)`;
    canvas.style.opacity = (transform.opacity ?? 1) * state.settings.opacity;
  }
  for (const [key, host] of hosts) {
    if (!host.root.isConnected || (!roots.has(key) && !host.shadow.childNodes.length)) {
      host.element.remove();
      hosts.delete(key);
    }
  }
}

function drawSoon() {
  if (!frame && (overlays.size || hosts.size)) frame = requestAnimationFrame(draw);
}

function status() {
  let translated = 0;
  for (const {clip} of overlays) {
    if (clip.isConnected && !clip.hidden && state.settings.opacity > 0) translated++;
  }
  const nearbyEntries = [...entries.values()].filter(record => visible.has(record.image));
  const failure = state?.settings.diagnostics && nearbyEntries.find(record => record.done && !record.canvas);
  let blockedReason = '';
  if (!translated && state?.settings.translated && state.settings.opacity) {
    if (failure) blockedReason = failure.decisions?.[0]?.reason ?? 'Could not render the translation layer';
    else if (overlays.size) blockedReason = 'Loaded layers could not be placed over the originals in this view';
    else if (entries.size && !nearbyEntries.length) blockedReason = 'Scroll to a matched image to load its translation';
    else if (nearbyEntries.some(({image}) => !image.complete)) blockedReason = 'Waiting for a matched original image to load';
    else if (nearbyEntries.length && nearbyEntries.every(({image}) => !image.naturalWidth)) {
      blockedReason = 'The matched original images did not load';
    }
  }
  const results = state?.settings.diagnostics ? [...entries.values()].slice(0, 150).map(record => ({
    original: record.image.currentSrc || record.image.src,
    selected: record.candidate?.layer,
    fallback: record.decisions?.some(result => result.reason !== 'Selected' && result.reason !== 'Lower priority') && Boolean(record.candidate),
    candidates: (record.decisions ?? record.rules.map(candidate => ({candidate, reason: 'Waiting for visible, loaded image'})))
      .slice(0, 30).map(({candidate, reason}) => ({
        source: candidate.source, package: candidate.title, layer: candidate.layer,
        priority: candidate.rank + 1, packagePriority: candidate.priority, reason
      }))
  })) : [];
  return {available: state?.packages ?? 0, matched: entries.size, translated, blockedReason, results,
    checkPaused: state?.checkPaused ?? false,
    issues: state?.settings.diagnostics ? matchingIssues.slice(0, 100) : [],
    active: [...new Set([...entries.values()].flatMap(record => record.candidate ?
      [record.candidate.source + ' / ' + record.candidate.title] : []))].slice(0, 15)};
}

let refreshToken = 0;
async function refresh(manual = false) {
  const token = ++refreshToken;
  const requestedUrl = location.href;
  if (href !== requestedUrl) {
    href = requestedUrl;
    manualCheck = false;
    generation++;
    reset();
    state = undefined;
    matchingIssues = [];
  }
  if (manual) manualCheck = true;
  try {
    const next = await send({type: 'page-rules', url: requestedUrl, manual: manualCheck});
    if (token !== refreshToken) return;
    if (requestedUrl !== location.href) {
      void refresh();
      return;
    }
    const rulesChanged = state?.rules.length !== next.rules.length ||
      next.rules.some((rule, i) => rule.revision !== state.rules[i].revision);
    const enabledChanged = state?.settings.enabled !== next.settings.enabled;
    if (rulesChanged || enabledChanged) {
      generation++;
      hasSelectors = next.rules.some(rule => rule.original.selector || rule.original.collection);
    }
    state = next;
    mediaIndex = undefined;
    scan();
    drawSoon();
  } catch {
    if (token !== refreshToken) return;
    if (requestedUrl !== location.href) {
      void refresh();
      return;
    }
    generation++;
    reset();
    state = undefined;
    matchingIssues = [];
  }
}

const media = 'img, picture, source, base';
const sourceAttributes = new Set(['src', 'srcset', 'sizes', 'data-src', 'data-original',
  'data-lazy-src', 'data-srcset', 'href', 'media', 'type']);

function imageMutation(record) {
  if (record.type === 'attributes') {
    return sourceAttributes.has(record.attributeName) &&
      record.target instanceof Element && record.target.matches(media);
  }
  return [...record.addedNodes, ...record.removedNodes].some(node =>
    node instanceof Element && (node.matches(media) || node.querySelector(media)));
}

const observer = new MutationObserver(records => {
  if (documentRoot !== document.documentElement) {
    if (documentRoot) resize.unobserve(documentRoot);
    documentRoot = document.documentElement;
    if (documentRoot) resize.observe(documentRoot);
    reset();
    scanSoon();
    return;
  }
  if (href !== location.href) { scanSoon(); return; }
  if (!state?.settings.enabled || !state.rules.length) return;
  const changes = records.filter(record => record.type !== 'childList' ||
    ![...record.addedNodes, ...record.removedNodes].every(node => overlayElements.has(node)));
  if (!changes.length) return;
  if (changes.some(imageMutation)) mediaChanged();
  else if (hasSelectors) scanSoon();
  drawSoon();
});
observer.observe(document, {subtree: true, childList: true, attributes: true});
for (const event of ['load', 'error']) {
  document.addEventListener(event, ({target}) => {
    if (target instanceof HTMLImageElement) mediaChanged();
    else drawSoon();
  }, true);
}
window.addEventListener('resize', mediaChanged);
window.addEventListener('scroll', drawSoon, {capture: true, passive: true});
window.visualViewport?.addEventListener('resize', drawSoon);
document.addEventListener('fullscreenchange', drawSoon);
document.addEventListener('toggle', drawSoon, true);
document.addEventListener('transitionend', drawSoon, true);
document.addEventListener('animationend', drawSoon, true);
function refreshAfterNavigation() {
  if (href !== location.href) void refresh();
}
const navigation = /** @type {Window & {navigation?: EventTarget}} */ (window).navigation;
navigation?.addEventListener('currententrychange', refreshAfterNavigation);
window.addEventListener('popstate', refreshAfterNavigation);
window.addEventListener('hashchange', refreshAfterNavigation);
window.addEventListener('pageshow', event => {
  if (!event.persisted) return;
  manualCheck = false;
  void refresh();
});
document.addEventListener('prerenderingchange', () => void refresh());
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message.type === 'library-changed') void refresh();
  if (message.type === 'check-page') {
    void refresh(true).then(() => respond(status()));
    return true;
  }
  if (message.type === 'page-navigated') {
    void refresh();
    respond(true);
  }
  if (message.type === 'view-settings' && state) {
    state.settings = message.settings;
    for (const image of visible) enqueue(image);
    drawSoon();
  }
  if (message.type === 'inspect-page') respond(status());
});
void refresh();

