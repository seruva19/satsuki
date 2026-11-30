export function display(value) {
  return value == null ? '' : String(value);
}

export function parseTrend(trend) {
  if (!trend) return null;
  if (typeof trend === 'object' && trend !== null && !Array.isArray(trend)) {
    const val = display(trend.value ?? '');
    let dir = trend.direction;
    if (!dir) {
      if (val.startsWith('+')) dir = 'up';
      else if (val.startsWith('-')) dir = 'down';
      else dir = 'neutral';
    }
    return { value: val, direction: dir };
  }
  const str = String(trend);
  let dir = 'neutral';
  if (str.startsWith('+')) dir = 'up';
  else if (str.startsWith('-')) dir = 'down';
  return { value: str, direction: dir };
}

export function updateVariantClasses(element, newVariant, prefix = 'satsuki-variant-') {
  for (const cls of Array.from(element.classList)) {
    if (cls.startsWith(prefix)) {
      element.classList.remove(cls);
    }
  }
  if (newVariant) {
    element.classList.add(`${prefix}${newVariant}`);
  }
}

export function createElement(document, tag, className, textContent = null) {
  const el = document.createElement(tag);
  if (className) el.className = className;
  if (textContent != null) el.textContent = textContent;
  return el;
}

export function createSparklineSvg(doc, points, { width = 100, height = 24, direction = 'neutral' } = {}) {
  if (!Array.isArray(points) || points.length < 2) return null;
  const createNs = (tag) => {
    return (doc.createElementNS && typeof doc.createElementNS === 'function')
      ? doc.createElementNS('http://www.w3.org/2000/svg', tag)
      : doc.createElement(tag);
  };
  const svg = createNs('svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  let cls = 'satsuki-metric-sparkline';
  if (direction === 'up') cls += ' satsuki-sparkline-up';
  else if (direction === 'down') cls += ' satsuki-sparkline-down';
  svg.setAttribute('class', cls);
  svg.setAttribute('aria-hidden', 'true');

  const min = Math.min(...points);
  const max = Math.max(...points);
  const range = max === min ? 1 : max - min;
  const pad = 3;
  const usableH = height - pad * 2;

  const coords = points.map((val, idx) => {
    const x = (idx / (points.length - 1)) * width;
    const y = height - pad - ((val - min) / range) * usableH;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const path = createNs('path');
  path.setAttribute('d', `M ${coords.join(' L ')}`);
  path.setAttribute('stroke-width', '1.5');
  path.setAttribute('stroke-linecap', 'round');
  path.setAttribute('stroke-linejoin', 'round');
  path.setAttribute('fill', 'none');
  path.setAttribute('stroke', 'currentColor');
  svg.append(path);
  return svg;
}

