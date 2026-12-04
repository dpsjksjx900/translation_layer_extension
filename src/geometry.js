const keywords = {left: '0%', top: '0%', center: '50%', right: '100%', bottom: '100%'};

function offset(token, free, scale) {
  const value = keywords[token] ?? token;
  let result = 0;
  for (const match of value.matchAll(/([+-]?)\s*(\d*\.?\d+)(%|px)/g)) {
    const [, sign, number, unit] = match;
    result += (sign === '-' ? -1 : 1) * Number(number) * (unit === '%' ? free / 100 : scale);
  }
  return result;
}

function positionTokens(value) {
  let parts = value.match(/calc\([^)]*\)|\S+/g) ?? [];
  if (parts.length === 1) {
    parts = /^(top|bottom)$/.test(parts[0]) ? ['center', parts[0]] : [parts[0], 'center'];
  }
  if (parts.length <= 2) {
    if (/^(top|bottom)$/.test(parts[0]) || /^(left|right)$/.test(parts[1])) parts.reverse();
    return parts;
  }
  /** @type {(string | string[])[]} */
  const axes = ['center', 'center'];
  for (let i = 0; i < parts.length; i++) {
    const side = parts[i];
    if (side === 'center') continue;
    const axis = /^(left|right)$/.test(side) ? 0 : 1;
    const amount = parts[i + 1];
    const isLength = amount && /^(calc\(|[-+\d.])/.test(amount);
    if (isLength) {
      axes[axis] = /^(right|bottom)$/.test(side) ? ['100%', amount] : ['0%', amount];
      i++;
    } else axes[axis] = side;
  }
  return axes;
}

export function objectRect(box, natural, fit, position = '50% 50%', scale = [1, 1]) {
  let width = box.width, height = box.height;
  const actualWidth = natural.width * scale[0], actualHeight = natural.height * scale[1];
  if (fit !== 'fill' && actualWidth && actualHeight) {
    const contain = Math.min(width / actualWidth, height / actualHeight);
    const factor = fit === 'contain' ? contain
      : fit === 'cover' ? Math.max(width / actualWidth, height / actualHeight)
      : fit === 'scale-down' ? Math.min(1, contain) : 1;
    width = actualWidth * factor;
    height = actualHeight * factor;
  }
  const [x = '50%', y = '50%'] = positionTokens(position);
  function displacement(value, free, ratio) {
    if (!Array.isArray(value)) return offset(value, free, ratio);
    return value[0] === '100%' ? free - offset(value[1], free, ratio) : offset(value[1], free, ratio);
  }
  return {x: box.x + displacement(x, box.width - width, scale[0]),
    y: box.y + displacement(y, box.height - height, scale[1]), width, height};
}

export function layerRect(original, transform) {
  const {x = 0, y = 0, width = 1, height = 1} = transform;
  return {x: original.x + x * original.width, y: original.y + y * original.height,
    width: width * original.width, height: height * original.height};
}

export function intersect(a, b) {
  const x = Math.max(a.x, b.x), y = Math.max(a.y, b.y);
  return {x, y, width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y)};
}


export function subtractRect(rect, cover) {
  const cut = intersect(rect, cover);
  if (!cut.width || !cut.height) return [rect];
  const right = rect.x + rect.width, bottom = rect.y + rect.height;
  const cutRight = cut.x + cut.width, cutBottom = cut.y + cut.height;
  return [
    {x: rect.x, y: rect.y, width: rect.width, height: cut.y - rect.y},
    {x: rect.x, y: cutBottom, width: rect.width, height: bottom - cutBottom},
    {x: rect.x, y: cut.y, width: cut.x - rect.x, height: cut.height},
    {x: cutRight, y: cut.y, width: right - cutRight, height: cut.height}
  ].filter(({width, height}) => width > 0 && height > 0);
}
