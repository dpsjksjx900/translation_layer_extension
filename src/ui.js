export const $ = (selector, root = document) => root.querySelector(selector);

export function element(tag, text, attrs = {}) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  Object.assign(node, attrs);
  return node;
}

export function button(text, action, attrs) {
  const control = element('button', text, {type: 'button', ...attrs});
  control.addEventListener('click', action);
  return control;
}

export async function request(type, data = {}) {
  const result = await chrome.runtime.sendMessage({type, ...data});
  if (!result || result.error) throw new Error(result?.error ?? 'Extension is unavailable');
  return result.value;
}

export function checkbox(text, initial, change) {
  const label = element('label', undefined, {className: 'toggle'});
  const box = element('input', undefined, {type: 'checkbox', checked: initial});
  box.addEventListener('change', () => change(box.checked));
  label.append(box, element('span', text));
  return label;
}

export function showError(error, selector = '#notice') {
  $(selector).textContent = error.message;
}

