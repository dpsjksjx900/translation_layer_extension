import {$, checkbox, request, showError} from './ui.js';

const [tab] = await chrome.tabs.query({active: true, currentWindow: true});
let details;
let interval;
const settings = patch => request('settings', {patch}).catch(showError);

async function display() {
  details = await request('tab', {tabId: tab.id});
  let page;
  try { page = await chrome.tabs.sendMessage(tab.id, {type: 'inspect-page'}, {frameId: 0}); } catch {}
  const {pattern, permitted} = details;
  if (!pattern) $('#availability').textContent = 'This page cannot be translated';
  else if (!page && !permitted) $('#availability').textContent = 'Site access is off';
  else if (page?.checkPaused || (!page && !details.settings.checkOnNavigation)) {
    $('#availability').textContent = 'Automatic page checks are off. Use Rescan to check this page.';
  }
  else if (!page) $('#availability').textContent = 'Waiting for page access';
  else $('#availability').textContent = page.available
    ? page.available + (page.available === 1 ? ' matching package' : ' matching packages')
    : 'No packages target this page';
  $('#counts').textContent = page ? page.matched + ' matched · ' + page.translated + ' translated nearby' : '';
  const layerStatus = $('#layer-status');
  const blockedReason = page?.blockedReason ?? '';
  if (layerStatus.textContent !== blockedReason) layerStatus.textContent = blockedReason;
  layerStatus.hidden = !blockedReason;
  $('#active').textContent = page?.active?.join(' · ') ?? '';
  $('#grant').hidden = !pattern || permitted;
  $('#refresh').disabled = !pattern;
  return details;
}

try {
  const initial = await display();
  $('#site').textContent = (() => { try { return new URL(initial.url).host; } catch { return 'Current tab'; } })();
  $('#toggles').append(
    checkbox('Enable translations', initial.settings.enabled, enabled => settings({enabled})),
    checkbox('Show translated view', initial.settings.translated, translated => settings({translated}))
  );
  $('#opacity').value = Math.round(initial.settings.opacity * 100);
  $('#opacity-value').textContent = $('#opacity').value + '%';
  $('#popup-controls').hidden = false;
  if (initial.permitted) void request('inject', {tabId: tab.id}).then(display).catch(() => {});
  interval = setInterval(() => void display().catch(showError), 700);
} catch (error) { showError(error); }

$('#grant').onclick = async () => {
  try {
    if (!await chrome.permissions.request({origins: [details.pattern]})) return;
    await request('site-changed');
    await display();
  } catch (error) { showError(error); }
};
$('#opacity').oninput = () => {
  $('#opacity-value').textContent = $('#opacity').value + '%';
  void settings({opacity: Number($('#opacity').value) / 100});
};
$('#refresh').onclick = async () => {
  $('#refresh').disabled = true;
  try {
    const refreshError = await request('refresh').then(() => undefined, error => error);
    await request('inject', {tabId: tab.id});
    await chrome.tabs.sendMessage(tab.id, {type: 'check-page'}, {frameId: 0});
    await display();
    if (refreshError) showError(refreshError);
  } catch (error) { showError(error); }
  finally { $('#refresh').disabled = !details?.pattern; }
};
$('#manager').onclick = () => chrome.tabs.create({url: chrome.runtime.getURL('manager.html?tab=' + tab.id)});
window.addEventListener('pagehide', () => clearInterval(interval));

