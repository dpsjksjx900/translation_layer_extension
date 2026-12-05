import {db} from './db.js';
import {FITS, httpUrl, transform, MAX_ASSET} from './model.js';
import {rasterBlob} from './raster.js';
import {$, element, button, checkbox, request, showError} from './ui.js';

let data, packagePage = 0, dragged, busy = false;
const pageSize = 40;
const originalTab = Number(new URL(location.href).searchParams.get('tab'));

function control(label, input) {
  const field = element('label', label);
  field.append(input);
  return field;
}

function selectFit(value) {
  const select = element('select');
  for (const fit of FITS) select.append(element('option', fit, {value: fit}));
  select.value = value;
  return select;
}

function number(value, min, max, step = 1) {
  return element('input', undefined, {type: 'number', value, min, max, step, required: true});
}

async function update(action) {
  if (busy) return;
  busy = true;
  $('#notice').textContent = 'Working…';
  try {
    await action();
    await load();
    $('#notice').textContent = 'Updated';
  } catch (error) {
    await load().catch(() => {});
    showError(error);
  }
  finally { busy = false; }
}

function packages() {
  const term = $('#search').value.trim().toLowerCase();
  const filter = $('#filter').value;
  const language = $('#language').value;
  const disabled = new Set(data.disabled);
  const filtered = data.packages.filter(({key, source, path, manifest, error, missing}) => {
    if (language && language !== manifest?.language) return false;
    if (filter === 'enabled' && disabled.has(key) || filter === 'disabled' && !disabled.has(key) ||
        filter === 'errors' && !error && !missing) return false;
    return [source, path, manifest?.title, manifest?.id, manifest?.translator, manifest?.creator,
      manifest?.language].some(value => value?.toLowerCase().includes(term));
  });
  $('#library-count').textContent = filtered.length + ' of ' + data.packages.length + ' packages';
  const container = $('#packages');
  container.replaceChildren();
  packagePage = Math.min(packagePage, Math.max(0, Math.ceil(filtered.length / pageSize) - 1));
  if (!filtered.length) container.append(element('p', data.packages.length
    ? 'No packages match the current filters.' : 'Add a translation source to populate your library.', {className: 'muted'}));
  for (const item of filtered.slice(packagePage * pageSize, (packagePage + 1) * pageSize)) {
    const {manifest, key} = item;
    const card = element('details', undefined, {className: 'item'});
    card.append(element('summary', (manifest?.title ?? manifest?.id ?? item.path) + ' · ' + item.source));
    const metadata = [manifest?.creator && 'Creator ' + manifest.creator,
      manifest?.translator && 'Translator ' + manifest.translator,
      manifest?.language && 'Language ' + manifest.language,
      manifest && new Set(manifest.pairs.map(pair => pair.layer)).size + ' layers'].filter(Boolean);
    card.append(element('p', metadata.join(' · '), {className: 'muted'}));
    if (item.error) card.append(element('p', item.error, {className: 'error'}));
    if (item.missing) card.append(element('p', item.missing + ' mappings have unavailable assets.', {className: 'error'}));
    if (item.layerErrors?.length) {
      const errors = element('ul', undefined, {className: 'error'});
      for (const reason of item.layerErrors) errors.append(element('li', reason));
      card.append(errors);
    }
    if (manifest) {
      const targets = element('ul');
      for (const target of manifest.targets) targets.append(element('li', target.url ?? target.urlPattern));
      card.append(targets, checkbox('Enable package', !disabled.has(key), enabled =>
        void update(() => request('package-toggle', {key, enabled}))));
    }
    container.append(card);
  }
  const nav = $('#pagination');
  nav.replaceChildren();
  if (filtered.length > pageSize) nav.append(
    button('Previous', () => { packagePage--; packages(); }, {disabled: packagePage === 0}),
    element('span', 'Page ' + (packagePage + 1) + ' of ' + Math.ceil(filtered.length / pageSize)),
    button('Next', () => { packagePage++; packages(); }, {disabled: (packagePage + 1) * pageSize >= filtered.length})
  );
}

function sourcePatch(id, patch) {
  return update(() => request('source-update', {id, patch}));
}

function reorder(id, position) {
  const order = data.sources.map(source => source.id);
  order.splice(order.indexOf(id), 1);
  order.splice(position, 0, id);
  return update(() => request('reorder', {order}));
}

async function pickLocal(type) {
  if (type === 'zip') {
    const [handle] = await window.showOpenFilePicker({
      types: [{description: 'ZIP archive', accept: {'application/zip': ['.zip']}}],
      excludeAcceptAllOption: true
    });
    return handle;
  }
  return window.showDirectoryPicker({mode: 'read'});
}

async function addLocal(type, handle) {
  const id = crypto.randomUUID();
  await db('handles', 'put', handle, id);
  await request('add-source', {id, name: handle.name, sourceType: type});
}

async function chooseLocal(type) {
  await addLocal(type, await pickLocal(type));
}

async function reconnect(source) {
  let handle = await db('handles', 'get', source.id);
  try {
    if (!handle || await handle.requestPermission({mode: 'read'}) !== 'granted') handle = undefined;
    else if (handle.kind === 'file') await handle.getFile();
    else for await (const _item of handle.entries()) break;
  } catch { handle = undefined; }
  if (!handle) {
    try { handle = await pickLocal(source.type); }
    catch (error) {
      if (error.name === 'SecurityError') throw new Error('Use Replace folder or Replace ZIP to choose the source again.');
      throw error;
    }
    await db('handles', 'put', handle, source.id);
    await request('local-replaced', {id: source.id});
    return;
  }
  await request('refresh', {id: source.id});
}

function sourceList() {
  const list = $('#source-list');
  list.replaceChildren();
  if (!data.sources.length) list.append(element('li', 'No sources registered.', {className: 'muted'}));
  for (const [i, source] of data.sources.entries()) {
    const row = element('li', undefined, {className: 'source'});
    const handle = element('span', '⠿', {draggable: true, title: 'Drag to change priority'});
    handle.addEventListener('dragstart', event => {
      dragged = source.id;
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('text/plain', source.id);
    });
    handle.addEventListener('dragend', () => { dragged = undefined; });
    row.addEventListener('dragover', event => {
      if (!dragged) return;
      event.preventDefault();
      row.classList.add('over');
    });
    row.addEventListener('dragleave', () => row.classList.remove('over'));
    row.addEventListener('drop', event => {
      if (!dragged) return;
      event.preventDefault();
      row.classList.remove('over');
      const id = dragged;
      dragged = undefined;
      if (id !== source.id) void reorder(id, i);
    });
    const name = element('input', undefined, {value: source.name, maxLength: 160, className: 'source-name'});
    name.setAttribute('aria-label', 'Name for ' + source.name);
    name.addEventListener('change', () => void sourcePatch(source.id, {name: name.value}));
    const status = source.error ? source.kind === 'temporary' ? 'Retry scheduled' : 'Needs attention'
      : source.synced ? 'Connected' : 'Waiting for sync';
    const header = element('div', undefined, {className: 'toolbar'});
    const kinds = {local: 'Local folder', zip: 'ZIP'};
    header.append(handle, name, element('strong', kinds[source.type]), element('span', status));
    row.append(header, element('p', source.count + ' packages · ' + source.layers + ' layers' +
      (source.synced ? ' · Synced ' + new Date(source.synced).toLocaleString() : ''), {className: 'muted'}));
    if (source.error) row.append(element('p', source.error, {className: 'error'}));
    const actions = element('div', undefined, {className: 'toolbar'});
    const interval = number(source.interval, 0, 10080);
    interval.title = '0 uses the default interval';
    interval.addEventListener('change', () => {
      if (interval.reportValidity()) void sourcePatch(source.id, {interval: interval.valueAsNumber});
    });
    actions.append(
      checkbox('Enabled', source.enabled, enabled => void sourcePatch(source.id, {enabled})),
      checkbox('Auto sync', source.auto, auto => void sourcePatch(source.id, {auto})),
      control('Interval (min, 0 = default)', interval),
      button('Move up', () => void reorder(source.id, i - 1), {disabled: i === 0}),
      button('Move down', () => void reorder(source.id, i + 1), {disabled: i === data.sources.length - 1}),
      button('Refresh', () => void update(() => request('refresh', {id: source.id}))),
      button('Reconnect', () => void update(() => reconnect(source)))
    );
    actions.append(button(source.type === 'zip' ? 'Replace ZIP' : 'Replace folder', () => void update(async () => {
      const handle = await pickLocal(source.type);
      await db('handles', 'put', handle, source.id);
      await request('local-replaced', {id: source.id});
    })));
    actions.append(button('Remove', () => void update(() => request('remove-source', {id: source.id}))));
    row.append(actions);
    list.append(row);
  }
}

function preferences() {
  const form = $('#preferences');
  form.replaceChildren();
  const {settings, origins} = data;
  for (const [key, label] of [
    ['enabled', 'Enable translations'], ['translated', 'Show translated view'],
    ['checkOnNavigation', 'Automatically check new pages on allowed sites'],
    ['diagnostics', 'Collect tab diagnostics']
  ]) {
    const input = element('input', undefined, {type: 'checkbox', name: key, checked: settings[key]});
    const wrapper = element('label', undefined, {className: 'toggle'});
    wrapper.append(input, element('span', label));
    form.append(wrapper);
  }
  const fit = selectFit(settings.fit);
  fit.name = 'fit';
  form.append(control('Default rendering mode', fit));
  for (const [key, label, min, max, step, value] of [
    ['opacity', 'Overlay opacity (%)', 0, 100, 1, Math.round(settings.opacity * 100)],
    ['interval', 'Default sync interval (min)', 1, 10080, 1, settings.interval]
  ]) {
    const input = number(value, min, max, step);
    input.name = key;
    form.append(control(label, input));
  }
  const siteList = $('#origins');
  siteList.replaceChildren();
  for (const origin of origins) {
    const row = element('li');
    row.append(element('span', origin + ' '), button('Remove access', () => void update(async () => {
      await chrome.permissions.remove({origins: [origin]});
      await request('site-changed');
    })));
    siteList.append(row);
  }
}

async function load() {
  data = await request('manager');
  const language = $('#language');
  const previous = language.value;
  language.replaceChildren(element('option', 'All languages', {value: ''}));
  for (const code of [...new Set(data.packages.map(item => item.manifest?.language).filter(Boolean))].sort()) {
    language.append(element('option', code, {value: code}));
  }
  if ([...language.options].some(option => option.value === previous)) language.value = previous;
  packages();
  sourceList();
  preferences();
}

for (const id of ['#search', '#filter', '#language']) $(id).addEventListener('input', () => {
  packagePage = 0;
  if (data) packages();
});
$('#add-local').onclick = () => void update(() => chooseLocal('local'));
$('#add-zip').onclick = () => void update(() => chooseLocal('zip'));
const sourcesPanel = $('#sources');
const zipDropHint = $('#zip-drop-hint');
sourcesPanel.addEventListener('dragover', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
  zipDropHint.classList.toggle('over', !busy);
});
sourcesPanel.addEventListener('dragleave', event => {
  if (!sourcesPanel.contains(event.relatedTarget)) zipDropHint.classList.remove('over');
});
sourcesPanel.addEventListener('drop', event => {
  if (!event.dataTransfer.types.includes('Files')) return;
  event.preventDefault();
  zipDropHint.classList.remove('over');
  const files = [...event.dataTransfer.items].filter(item => item.kind === 'file');
  void update(async () => {
    if (files.length !== 1) throw new Error('Drop one ZIP file at a time.');
    // The handle must be requested before the drop event returns.
    const handle = await files[0].getAsFileSystemHandle();
    if (handle?.kind !== 'file' || !/\.zip$/i.test(handle.name)) throw new Error('Drop a ZIP file to add a source.');
    await addLocal('zip', handle);
  });
});
$('#refresh-all').onclick = () => void update(() => request('refresh'));
$('#save').onclick = () => {
  const form = $('#preferences');
  if (!form.reportValidity()) return;
  const fields = form.elements;
  void update(() => request('settings', {patch: {
    enabled: fields.enabled.checked, translated: fields.translated.checked, diagnostics: fields.diagnostics.checked,
    checkOnNavigation: fields.checkOnNavigation.checked,
    fit: fields.fit.value, opacity: fields.opacity.valueAsNumber / 100,
    interval: fields.interval.valueAsNumber
  }}));
};
$('#site-form').onsubmit = event => {
  event.preventDefault();
  void update(async () => {
    const site = httpUrl($('#site-url').value);
    if (await chrome.permissions.request({origins: [site.protocol + '//' + site.hostname + '/*']})) {
      await request('site-changed');
      $('#site-url').value = '';
    }
  });
};

async function inspect() {
  const tab = Number($('#inspect-tab').value);
  const container = $('#conflict-results');
  container.replaceChildren();
  try {
    const status = await chrome.tabs.sendMessage(tab, {type: 'inspect-page'}, {frameId: 0});
    if (!status) throw new Error('Allow access to the page or open the extension popup on that tab.');
    container.append(element('p', status.matched + ' matched · ' + status.translated + ' translated nearby'));
    for (const {original, selected, fallback, candidates} of status.results) {
      const result = element('details', undefined, {className: 'item'});
      result.append(element('summary', original || 'Image matched by selector'),
        element('p', selected ? 'Selected ' + selected + (fallback ? ' (fallback)' : '') : 'No layer selected'));
      const list = element('ul');
      for (const candidate of candidates) list.append(element('li',
        [candidate.source, candidate.package, candidate.layer, 'source priority ' + candidate.priority,
          'package priority ' + candidate.packagePriority, candidate.reason].join(' · ')));
      result.append(list);
      container.append(result);
    }
    for (const issue of status.issues) container.append(element('p',
      [issue.source, issue.title, issue.layer, issue.reason].filter(Boolean).join(' · '), {className: 'error'}));
    if (!status.results.length && status.matched) container.append(element('p', 'Enable tab diagnostics in Settings.'));
  } catch { container.append(element('p', 'Open the extension popup on that tab or grant website access.')); }
}

async function tabList() {
  const tabs = await chrome.tabs.query({});
  const select = $('#inspect-tab');
  select.replaceChildren();
  for (const tab of tabs.filter(tab => tab.id === originalTab || !tab.url || /^https?:/.test(tab.url))) {
    select.append(element('option', tab.title ?? tab.url ?? 'Tab ' + (tab.index + 1), {value: tab.id}));
  }
  if (originalTab && [...select.options].some(option => Number(option.value) === originalTab)) select.value = originalTab;
}
$('#inspect').onclick = () => void inspect();

const form = $('#transform');
const defaults = {x: 0, y: 0, width: 1, height: 1, fit: 'stretch', rotation: 0, opacity: 1};
const alignmentInputs = {};
/** @type {[string, string, number?, number?, number?][]} */
const fields = [
  ['x', 'Horizontal offset', -100, 100, .001], ['y', 'Vertical offset', -100, 100, .001],
  ['width', 'Width', .001, 100, .001], ['height', 'Height', .001, 100, .001],
  ['fit', 'Fit'], ['rotation', 'Rotation (degrees)', -36000, 36000, .1], ['opacity', 'Opacity', 0, 1, .01]
];
for (const [key, label, min, max, step] of fields) {
  const input = key === 'fit' ? selectFit(defaults[key]) : number(Number(defaults[key]), min, max, step);
  alignmentInputs[key] = input;
  form.append(control(label, input));
}

function alignment() {
  const values = transform(Object.fromEntries(Object.entries(alignmentInputs)
    .map(([key, input]) => [key, key === 'fit' ? input.value : input.valueAsNumber])));
  const layer = $('#layer-preview');
  for (const [property, key] of [['left', 'x'], ['top', 'y'], ['width', 'width'], ['height', 'height']]) {
    layer.style[property] = values[key] * 100 + '%';
  }
  layer.style.objectFit = values.fit === 'stretch' ? 'fill' : values.fit;
  layer.style.transform = 'rotate(' + values.rotation + 'deg)';
  layer.style.opacity = values.opacity;
  const json = JSON.stringify(values, null, 2);
  $('#transform-json').textContent = json;
  return json;
}

form.oninput = () => {
  try { alignment(); $('#alignment-error').textContent = ''; }
  catch (error) { showError(error, '#alignment-error'); }
};
form.onsubmit = event => event.preventDefault();
$('#align-reset').onclick = () => {
  for (const [key, value] of Object.entries(defaults)) alignmentInputs[key].value = value;
  form.oninput();
};
$('#align-copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText(alignment());
    $('#alignment-error').textContent = 'Transformation copied';
  } catch (error) { showError(error, '#alignment-error'); }
};
$('#align-export').onclick = () => {
  try {
    const url = URL.createObjectURL(new Blob([alignment()], {type: 'application/json'}));
    element('a', undefined, {href: url, download: 'transform.json'}).click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { showError(error, '#alignment-error'); }
};

const previews = new Map();
function bindPreview(field, image, layer = false) {
  let version = 0;
  $(field).addEventListener('change', async event => {
    const current = ++version;
    const file = event.target.files[0];
    if (previews.has(image)) URL.revokeObjectURL(previews.get(image));
    previews.delete(image);
    $(image).removeAttribute('src');
    $(layer ? image : '#preview').hidden = true;
    if (!file) return;
    try {
      if (file.size > (layer ? MAX_ASSET : 32 * 1048576)) throw new Error('Preview file is too large');
      const blob = layer ? await rasterBlob(file, file.name) : file;
      if (current !== version) return;
      const url = URL.createObjectURL(blob);
      previews.set(image, url);
      $(image).src = url;
      await $(image).decode();
      if (current !== version) return;
      $(layer ? image : '#preview').hidden = false;
      $('#alignment-error').textContent = '';
    } catch (error) { if (current === version) showError(error, '#alignment-error'); }
  });
}
bindPreview('#original-file', '#original-preview');
bindPreview('#layer-file', '#layer-preview', true);
window.addEventListener('pagehide', () => previews.forEach(url => URL.revokeObjectURL(url)));

alignment();
await Promise.all([load(), tabList()]).catch(showError);
if (originalTab) void inspect();

