import { resolvePath } from '@satsuki/renderer/core/schema.js';
import { display, parseTrend, updateVariantClasses, createSparklineSvg } from './utils.js';

function resolveBound(bind, context) {
  if (!bind) return { found: false, value: undefined };
  let res = resolvePath(context.data, bind);
  if (!res.found) res = resolvePath(context.state, bind);
  return res;
}

export const headingAdapter = {
  name: 'heading',
  tag: 'h2',
  isContainer: false,
  properties: ['text', 'bind'],
  mount(node, context) {
    const element = context.document.createElement('h2');
    element.classList.add('satsuki-node', 'satsuki-heading');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;
    element.textContent = node.bind
      ? display(resolveBound(node.bind, context).value)
      : (node.text ?? '');
    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        element.textContent = display(newVal);
      });
    }
    return element;
  },
  update(element, node, context) {
    updateVariantClasses(element, node.variant);
    const nextText = node.bind
      ? display(resolveBound(node.bind, context).value)
      : (node.text ?? '');
    if (element.textContent !== nextText) {
      element.textContent = nextText;
    }
    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        element.textContent = display(newVal);
      });
    }
  },
  unmount(element) {
    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
  },
};

export const textAdapter = {
  name: 'text',
  tag: 'p',
  isContainer: false,
  properties: ['text', 'bind'],
  mount(node, context) {
    const element = context.document.createElement('p');
    element.classList.add('satsuki-node', 'satsuki-text');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;
    element.textContent = node.bind
      ? display(resolveBound(node.bind, context).value)
      : (node.text ?? '');
    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        element.textContent = display(newVal);
      });
    }
    return element;
  },
  update(element, node, context) {
    updateVariantClasses(element, node.variant);
    const nextText = node.bind
      ? display(resolveBound(node.bind, context).value)
      : (node.text ?? '');
    if (element.textContent !== nextText) {
      element.textContent = nextText;
    }
    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        element.textContent = display(newVal);
      });
    }
  },
  unmount(element) {
    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
  },
};

export const metricAdapter = {
  name: 'metric',
  tag: 'div',
  isContainer: false,
  properties: ['label', 'value', 'bind', 'trend', 'unit', 'sparkline'],
  mount(node, context) {
    const element = context.document.createElement('div');
    element.classList.add('satsuki-node', 'satsuki-metric');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;

    const labelEl = context.document.createElement('span');
    labelEl.className = 'satsuki-metric-label';
    labelEl.textContent = node.label ?? '';

    const bodyEl = context.document.createElement('div');
    bodyEl.className = 'satsuki-metric-body';

    const val = node.bind
      ? display(resolveBound(node.bind, context).value)
      : display(node.value);

    const valEl = context.document.createElement('span');
    valEl.className = 'satsuki-metric-value';
    valEl.textContent = val;
    bodyEl.append(valEl);

    if (node.unit) {
      const unitEl = context.document.createElement('span');
      unitEl.className = 'satsuki-metric-unit';
      unitEl.textContent = node.unit;
      bodyEl.append(unitEl);
    }

    element.append(labelEl, bodyEl);

    const trendData = parseTrend(node.trend);
    if (trendData) {
      const trendEl = context.document.createElement('span');
      trendEl.className = `satsuki-metric-trend satsuki-trend-${trendData.direction}`;
      const arrow = trendData.direction === 'up' ? '↑' : trendData.direction === 'down' ? '↓' : '→';
      trendEl.textContent = `${arrow} ${trendData.value}`;
      element.append(trendEl);
    }

    if (Array.isArray(node.sparkline) && node.sparkline.length >= 2) {
      const sparklineSvg = createSparklineSvg(context.document, node.sparkline, { direction: trendData?.direction });
      if (sparklineSvg) element.append(sparklineSvg);
    }

    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        valEl.textContent = display(newVal);
      });
    }

    return element;
  },
  update(element, node, context) {
    updateVariantClasses(element, node.variant);

    const labelEl = element.querySelector('.satsuki-metric-label');
    if (labelEl && labelEl.textContent !== (node.label ?? '')) {
      labelEl.textContent = node.label ?? '';
    }

    const val = node.bind
      ? display(resolveBound(node.bind, context).value)
      : display(node.value);

    const valEl = element.querySelector('.satsuki-metric-value');
    if (valEl && valEl.textContent !== val) {
      valEl.textContent = val;
    }

    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        const vEl = element.querySelector('.satsuki-metric-value');
        if (vEl) vEl.textContent = display(newVal);
      });
    }

    let unitEl = element.querySelector('.satsuki-metric-unit');
    if (node.unit) {
      if (!unitEl) {
        unitEl = context.document.createElement('span');
        unitEl.className = 'satsuki-metric-unit';
        element.querySelector('.satsuki-metric-body')?.append(unitEl);
      }
      if (unitEl.textContent !== node.unit) unitEl.textContent = node.unit;
    } else if (unitEl) {
      unitEl.remove();
    }

    const trendData = parseTrend(node.trend);
    let trendEl = element.querySelector('.satsuki-metric-trend');
    if (trendData) {
      if (!trendEl) {
        trendEl = context.document.createElement('span');
        element.append(trendEl);
      }
      trendEl.className = `satsuki-metric-trend satsuki-trend-${trendData.direction}`;
      const arrow = trendData.direction === 'up' ? '↑' : trendData.direction === 'down' ? '↓' : '→';
      trendEl.textContent = `${arrow} ${trendData.value}`;
    } else if (trendEl) {
      trendEl.remove();
    }

    let sparklineEl = element.querySelector('.satsuki-metric-sparkline');
    if (Array.isArray(node.sparkline) && node.sparkline.length >= 2) {
      const nextSvg = createSparklineSvg(context.document, node.sparkline, { direction: trendData?.direction });
      if (nextSvg) {
        if (sparklineEl) {
          sparklineEl.replaceWith(nextSvg);
        } else {
          element.append(nextSvg);
        }
      } else if (sparklineEl) {
        sparklineEl.remove();
      }
    } else if (sparklineEl) {
      sparklineEl.remove();
    }
  },
  unmount(element) {
    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
  },
};

export const badgeAdapter = {
  name: 'badge',
  tag: 'span',
  isContainer: false,
  properties: ['text', 'bind'],
  mount(node, context) {
    const element = context.document.createElement('span');
    element.classList.add('satsuki-node', 'satsuki-badge');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;
    element.textContent = node.bind
      ? display(resolveBound(node.bind, context).value)
      : (node.text ?? '');
    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        element.textContent = display(newVal);
      });
    }
    return element;
  },
  update(element, node, context) {
    updateVariantClasses(element, node.variant);
    const nextText = node.bind
      ? display(resolveBound(node.bind, context).value)
      : (node.text ?? '');
    if (element.textContent !== nextText) {
      element.textContent = nextText;
    }
    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        element.textContent = display(newVal);
      });
    }
  },
  unmount(element) {
    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
  },
};

function scopeTemplateNode(tmpl, idx) {
  const cloned = { ...tmpl };
  if (cloned.id) cloned.id = `${cloned.id}-${idx}`;
  if (Array.isArray(cloned.children)) {
    cloned.children = cloned.children.map((c) => scopeTemplateNode(c, idx));
  }
  return cloned;
}

function createScopedContext(context, item) {
  const scopedData = (typeof item === 'object' && item !== null)
    ? { ...context.data, ...item, item }
    : { ...context.data, item, value: item };
  return {
    ...context,
    data: scopedData,
  };
}

export const listAdapter = {
  name: 'list',
  tag: 'ul',
  isContainer: false,
  properties: ['bind', 'itemTemplate'],
  mount(node, context, visitChild) {
    const element = context.document.createElement('ul');
    element.classList.add('satsuki-node', 'satsuki-list');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;

    const render = (itemsList) => {
      const items = itemsList ?? resolveBound(node.bind, context).value ?? [];
      context.disposeOwnedChildren?.();
      element.replaceChildren();
      if (node.itemTemplate && typeof visitChild === 'function') {
        for (let i = 0; i < items.length; i++) {
          const item = items[i];
          const li = context.document.createElement('li');
          li.className = 'satsuki-list-item satsuki-template-item';
          li.dataset.satsukiItemIndex = String(i);
          const scopedCtx = createScopedContext(context, item);
          const childEl = visitChild(scopeTemplateNode(node.itemTemplate, i), scopedCtx);
          li.append(childEl);
          element.append(li);
        }
      } else {
        for (const item of items) {
          const listItem = context.document.createElement('li');
          listItem.className = 'satsuki-list-item';
          listItem.textContent = item !== null && typeof item === 'object' ? JSON.stringify(item) : display(item);
          element.append(listItem);
        }
      }
    };

    render();

    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newItems) => {
        render(Array.isArray(newItems) ? newItems : undefined);
      });
    }
    return element;
  },
  update(element, node, context, visitChild) {
    updateVariantClasses(element, node.variant);
    const items = resolveBound(node.bind, context).value ?? [];
    context.disposeOwnedChildren?.();
    if (node.itemTemplate && typeof visitChild === 'function') {
      element.replaceChildren();
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const li = context.document.createElement('li');
        li.className = 'satsuki-list-item satsuki-template-item';
        li.dataset.satsukiItemIndex = String(i);
        const scopedCtx = createScopedContext(context, item);
        const childEl = visitChild(scopeTemplateNode(node.itemTemplate, i), scopedCtx);
        li.append(childEl);
        element.append(li);
      }
    } else {
      const currentLis = Array.from(element.children);
      for (let i = 0; i < items.length; i++) {
        const item = items[i];
        const text = item !== null && typeof item === 'object' ? JSON.stringify(item) : display(item);
        if (i < currentLis.length) {
          if (currentLis[i].textContent !== text) {
            currentLis[i].textContent = text;
          }
        } else {
          const listItem = context.document.createElement('li');
          listItem.className = 'satsuki-list-item';
          listItem.textContent = text;
          element.append(listItem);
        }
      }
      while (element.children.length > items.length) {
        element.lastElementChild.remove();
      }
    }

    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newItems) => {
        const nextItems = Array.isArray(newItems) ? newItems : (resolveBound(node.bind, context).value ?? []);
        if (node.itemTemplate && typeof visitChild === 'function') {
          context.disposeOwnedChildren?.();
          element.replaceChildren();
          for (let i = 0; i < nextItems.length; i++) {
            const item = nextItems[i];
            const li = context.document.createElement('li');
            li.className = 'satsuki-list-item satsuki-template-item';
            li.dataset.satsukiItemIndex = String(i);
            const scopedCtx = createScopedContext(context, item);
            const childEl = visitChild(scopeTemplateNode(node.itemTemplate, i), scopedCtx);
            li.append(childEl);
            element.append(li);
          }
        }
      });
    }
  },
  unmount(element) {
    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
  },
};

export const tableAdapter = {
  name: 'table',
  tag: 'div',
  isContainer: false,
  properties: ['label', 'bind', 'columns', 'itemTemplate'],
  mount(node, context, visitChild) {
    const container = context.document.createElement('div');
    container.classList.add('satsuki-node', 'satsuki-table-wrapper');
    if (node.variant) container.classList.add(`satsuki-variant-${node.variant}`);
    container.dataset.satsukiId = node.id;

    const table = context.document.createElement('table');
    table.className = 'satsuki-table';
    const caption = context.document.createElement('caption');
    caption.className = 'satsuki-visually-hidden satsuki-table-caption';
    caption.textContent = node.label ?? 'Data table';
    table.append(caption);

    const items = resolveBound(node.bind, context).value ?? [];
    let columns = node.columns;
    if (!Array.isArray(columns) || columns.length === 0) {
      if (items.length > 0 && typeof items[0] === 'object' && items[0] !== null) {
        columns = Object.keys(items[0]);
      } else {
        columns = ['Value'];
      }
    }

    const thead = context.document.createElement('thead');
    const headerRow = context.document.createElement('tr');
    for (const col of columns) {
      const th = context.document.createElement('th');
      th.scope = 'col';
      th.textContent = col;
      headerRow.append(th);
    }
    thead.append(headerRow);
    table.append(thead);

    const tbody = context.document.createElement('tbody');
    const renderRows = (currentItems) => {
      context.disposeOwnedChildren?.();
      tbody.replaceChildren();
      const list = currentItems ?? resolveBound(node.bind, context).value ?? [];
      for (let i = 0; i < list.length; i++) {
        const item = list[i];
        const tr = context.document.createElement('tr');
        if (node.itemTemplate && typeof visitChild === 'function') {
          tr.className = 'satsuki-table-row satsuki-template-row';
          const td = context.document.createElement('td');
          if (columns.length > 1) td.colSpan = columns.length;
          const scopedCtx = createScopedContext(context, item);
          const childEl = visitChild(scopeTemplateNode(node.itemTemplate, i), scopedCtx);
          td.append(childEl);
          tr.append(td);
        } else {
          for (const col of columns) {
            const td = context.document.createElement('td');
            const cellVal = (typeof item === 'object' && item !== null) ? item[col] : item;
            td.textContent = display(cellVal);
            tr.append(td);
          }
        }
        tbody.append(tr);
      }
    };

    renderRows(items);
    table.append(tbody);
    container.append(table);

    if (node.bind && typeof context.subscribeKey === 'function') {
      container._unsubscribe = context.subscribeKey(node.bind, (newItems) => {
        renderRows(Array.isArray(newItems) ? newItems : undefined);
      });
    }
    return container;
  },
  update(element, node, context, visitChild) {
    updateVariantClasses(element, node.variant);
    const items = resolveBound(node.bind, context).value ?? [];
    let columns = node.columns;
    if (!Array.isArray(columns) || columns.length === 0) {
      if (items.length > 0 && typeof items[0] === 'object' && items[0] !== null) {
        columns = Object.keys(items[0]);
      } else {
        columns = ['Value'];
      }
    }

    const table = element.querySelector('.satsuki-table');
    if (!table) return;
    const caption = table.querySelector('.satsuki-table-caption');
    if (caption) caption.textContent = node.label ?? 'Data table';

    const thead = table.querySelector('thead');
    if (thead) {
      const headerRow = context.document.createElement('tr');
      for (const col of columns) {
        const th = context.document.createElement('th');
        th.scope = 'col';
        th.textContent = col;
        headerRow.append(th);
      }
      thead.replaceChildren(headerRow);
    }

    let tbody = table.querySelector('tbody');
    if (!tbody) {
      tbody = context.document.createElement('tbody');
      table.append(tbody);
    }
    context.disposeOwnedChildren?.();
    tbody.replaceChildren();
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const tr = context.document.createElement('tr');
      if (node.itemTemplate && typeof visitChild === 'function') {
        tr.className = 'satsuki-table-row satsuki-template-row';
        const td = context.document.createElement('td');
        if (columns.length > 1) td.colSpan = columns.length;
        const scopedCtx = createScopedContext(context, item);
        const childEl = visitChild(scopeTemplateNode(node.itemTemplate, i), scopedCtx);
        td.append(childEl);
        tr.append(td);
      } else {
        for (const col of columns) {
          const td = context.document.createElement('td');
          const cellVal = (typeof item === 'object' && item !== null) ? item[col] : item;
          td.textContent = display(cellVal);
          tr.append(td);
        }
      }
      tbody.append(tr);
    }

    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newItems) => {
        const nextItems = Array.isArray(newItems) ? newItems : (resolveBound(node.bind, context).value ?? []);
        context.disposeOwnedChildren?.();
        tbody.replaceChildren();
        for (let i = 0; i < nextItems.length; i++) {
          const item = nextItems[i];
          const tr = context.document.createElement('tr');
          if (node.itemTemplate && typeof visitChild === 'function') {
            tr.className = 'satsuki-table-row satsuki-template-row';
            const td = context.document.createElement('td');
            if (columns.length > 1) td.colSpan = columns.length;
            const scopedCtx = createScopedContext(context, item);
            const childEl = visitChild(scopeTemplateNode(node.itemTemplate, i), scopedCtx);
            td.append(childEl);
            tr.append(td);
          } else {
            for (const col of columns) {
              const td = context.document.createElement('td');
              const cellVal = (typeof item === 'object' && item !== null) ? item[col] : item;
              td.textContent = display(cellVal);
              tr.append(td);
            }
          }
          tbody.append(tr);
        }
      });
    }
  },
  unmount(element) {
    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
  },
};

export const calloutAdapter = {
  name: 'callout',
  tag: 'div',
  isContainer: false,
  properties: ['title', 'text', 'bind'],
  mount(node, context) {
    const element = context.document.createElement('div');
    element.classList.add('satsuki-node', 'satsuki-callout');
    element.setAttribute('role', 'note');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;

    if (node.title) {
      const titleEl = context.document.createElement('strong');
      titleEl.className = 'satsuki-callout-title';
      titleEl.textContent = node.title;
      element.append(titleEl);
    }

    const bodyEl = context.document.createElement('p');
    bodyEl.className = 'satsuki-callout-text';
    bodyEl.textContent = node.bind
      ? display(resolveBound(node.bind, context).value)
      : (node.text ?? '');
    element.append(bodyEl);

    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        bodyEl.textContent = display(newVal);
      });
    }

    return element;
  },
  update(element, node, context) {
    updateVariantClasses(element, node.variant);

    let titleEl = element.querySelector('.satsuki-callout-title');
    if (node.title) {
      if (!titleEl) {
        titleEl = context.document.createElement('strong');
        titleEl.className = 'satsuki-callout-title';
        element.prepend(titleEl);
      }
      titleEl.textContent = node.title;
    } else if (titleEl) {
      titleEl.remove();
    }

    const bodyEl = element.querySelector('.satsuki-callout-text');
    const nextText = node.bind
      ? display(resolveBound(node.bind, context).value)
      : (node.text ?? '');
    if (bodyEl && bodyEl.textContent !== nextText) {
      bodyEl.textContent = nextText;
    }

    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        if (bodyEl) bodyEl.textContent = display(newVal);
      });
    }
  },
  unmount(element) {
    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
  },
};

export const progressAdapter = {
  name: 'progress',
  tag: 'div',
  isContainer: false,
  properties: ['label', 'value', 'bind', 'max'],
  mount(node, context) {
    const element = context.document.createElement('div');
    element.classList.add('satsuki-node', 'satsuki-progress');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;

    const bound = node.bind ? resolveBound(node.bind, context).value : node.value;
    const val = Number(bound ?? 0);
    const max = Number(node.max ?? 100);
    const pct = Math.min(100, Math.max(0, Math.round((val / (max || 1)) * 100)));
    element.setAttribute('role', 'progressbar');
    element.setAttribute('aria-label', node.label ?? node.id);
    element.setAttribute('aria-valuemin', '0');
    element.setAttribute('aria-valuemax', String(max));
    element.setAttribute('aria-valuenow', String(Math.min(max, Math.max(0, val))));
    element.setAttribute('aria-valuetext', `${pct}%`);

    if (node.label) {
      const header = context.document.createElement('div');
      header.className = 'satsuki-progress-header';
      const labelEl = context.document.createElement('span');
      labelEl.className = 'satsuki-progress-label';
      labelEl.textContent = node.label;
      const valEl = context.document.createElement('span');
      valEl.className = 'satsuki-progress-value satsuki-progress-pct';
      valEl.textContent = `${pct}%`;
      header.append(labelEl, valEl);
      element.append(header);
    }

    const track = context.document.createElement('div');
    track.className = 'satsuki-progress-track';
    const fill = context.document.createElement('div');
    fill.className = 'satsuki-progress-fill';
    fill.style.width = `${pct}%`;
    track.append(fill);
    element.append(track);

    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        const v = Number(newVal ?? 0);
        const m = Number(node.max ?? 100);
        const p = Math.min(100, Math.max(0, Math.round((v / (m || 1)) * 100)));
        element.setAttribute('aria-valuenow', String(Math.min(m, Math.max(0, v))));
        element.setAttribute('aria-valuetext', `${p}%`);
        const valEl = element.querySelector('.satsuki-progress-value');
        if (valEl) valEl.textContent = `${p}%`;
        const f = element.querySelector('.satsuki-progress-fill');
        if (f) f.style.width = `${p}%`;
      });
    }

    return element;
  },
  update(element, node, context) {
    updateVariantClasses(element, node.variant);
    const bound = node.bind ? resolveBound(node.bind, context).value : node.value;
    const val = Number(bound ?? 0);
    const max = Number(node.max ?? 100);
    const pct = Math.min(100, Math.max(0, Math.round((val / (max || 1)) * 100)));
    element.setAttribute('aria-label', node.label ?? node.id);
    element.setAttribute('aria-valuemax', String(max));
    element.setAttribute('aria-valuenow', String(Math.min(max, Math.max(0, val))));
    element.setAttribute('aria-valuetext', `${pct}%`);

    const labelEl = element.querySelector('.satsuki-progress-label');
    if (labelEl && node.label && labelEl.textContent !== node.label) {
      labelEl.textContent = node.label;
    }
    const valEl = element.querySelector('.satsuki-progress-value');
    if (valEl) valEl.textContent = `${pct}%`;

    const fill = element.querySelector('.satsuki-progress-fill');
    if (fill) fill.style.width = `${pct}%`;

    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        const v = Number(newVal ?? 0);
        const m = Number(node.max ?? 100);
        const p = Math.min(100, Math.max(0, Math.round((v / (m || 1)) * 100)));
        element.setAttribute('aria-valuenow', String(Math.min(m, Math.max(0, v))));
        element.setAttribute('aria-valuetext', `${p}%`);
        const ve = element.querySelector('.satsuki-progress-value');
        if (ve) ve.textContent = `${p}%`;
        const f = element.querySelector('.satsuki-progress-fill');
        if (f) f.style.width = `${p}%`;
      });
    }
  },
  unmount(element) {
    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
  },
};

export const avatarAdapter = {
  name: 'avatar',
  tag: 'div',
  isContainer: false,
  properties: ['name', 'src', 'status', 'size'],
  mount(node, context) {
    const element = context.document.createElement('div');
    element.classList.add('satsuki-node', 'satsuki-avatar');
    element.setAttribute('role', 'img');
    element.setAttribute('aria-label', `${node.name ?? 'Avatar'}${node.status ? `, ${node.status}` : ''}`);
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    if (node.size) element.classList.add(`satsuki-size-${node.size}`);
    element.dataset.satsukiId = node.id;

    if (node.src) {
      const img = context.document.createElement('img');
      img.className = 'satsuki-avatar-img';
      img.src = node.src;
      img.alt = '';
      element.append(img);
    } else {
      const fallback = context.document.createElement('span');
      fallback.className = 'satsuki-avatar-fallback';
      fallback.setAttribute('aria-hidden', 'true');
      const initials = (node.name ?? '?')
        .split(' ')
        .map((s) => s[0])
        .slice(0, 2)
        .join('')
        .toUpperCase();
      fallback.textContent = initials || '?';
      element.append(fallback);
    }

    if (node.status) {
      const statusEl = context.document.createElement('span');
      statusEl.className = `satsuki-avatar-status satsuki-status-${node.status} is-${node.status}`;
      statusEl.setAttribute('aria-hidden', 'true');
      element.append(statusEl);
    }

    return element;
  },
  update(element, node) {
    updateVariantClasses(element, node.variant);
    element.setAttribute('aria-label', `${node.name ?? 'Avatar'}${node.status ? `, ${node.status}` : ''}`);
    let img = element.querySelector('.satsuki-avatar-img');
    if (node.src) {
      if (!img) {
        element.querySelector('.satsuki-avatar-fallback')?.remove();
        img = document.createElement('img');
        img.className = 'satsuki-avatar-img';
        element.prepend(img);
      }
      img.src = node.src;
      img.alt = '';
    } else {
      img?.remove();
      let fallback = element.querySelector('.satsuki-avatar-fallback');
      if (!fallback) {
        fallback = document.createElement('span');
        fallback.className = 'satsuki-avatar-fallback';
        fallback.setAttribute('aria-hidden', 'true');
        element.prepend(fallback);
      }
      const initials = (node.name ?? '?')
        .split(' ')
        .map((s) => s[0])
        .slice(0, 2)
        .join('')
        .toUpperCase();
      fallback.textContent = initials || '?';
    }

    let statusEl = element.querySelector('.satsuki-avatar-status');
    if (node.status) {
      if (!statusEl) {
        statusEl = document.createElement('span');
        statusEl.setAttribute('aria-hidden', 'true');
        element.append(statusEl);
      }
      statusEl.className = `satsuki-avatar-status satsuki-status-${node.status}`;
    } else if (statusEl) {
      statusEl.remove();
    }
  },
};

export const dividerAdapter = {
  name: 'divider',
  tag: 'div',
  isContainer: false,
  properties: ['text', 'label'],
  mount(node, context) {
    const element = context.document.createElement('div');
    element.classList.add('satsuki-node', 'satsuki-divider');
    element.setAttribute('role', 'separator');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;

    const labelText = node.label ?? node.text;
    if (labelText) element.setAttribute('aria-label', labelText);
    if (labelText) {
      const line1 = context.document.createElement('span');
      line1.className = 'satsuki-divider-line';
      const label = context.document.createElement('span');
      label.className = 'satsuki-divider-text satsuki-divider-label';
      label.textContent = labelText;
      const line2 = context.document.createElement('span');
      line2.className = 'satsuki-divider-line';
      element.append(line1, label, line2);
    } else {
      element.classList.add('satsuki-divider-plain');
    }
    return element;
  },
  update(element, node) {
    updateVariantClasses(element, node.variant);
    const labelText = node.label ?? node.text;
    if (labelText) element.setAttribute('aria-label', labelText);
    else element.removeAttribute('aria-label');
    const label = element.querySelector('.satsuki-divider-text, .satsuki-divider-label');
    if (label && labelText && label.textContent !== labelText) {
      label.textContent = labelText;
    }
  },
};

export const codeAdapter = {
  name: 'code',
  tag: 'div',
  isContainer: false,
  properties: ['code', 'language', 'bind'],
  mount(node, context) {
    const element = context.document.createElement('div');
    element.classList.add('satsuki-node', 'satsuki-code-block');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;

    const rawCode = node.bind ? display(resolvePath(context.data, node.bind).value) : (node.code ?? '');

    if (node.language) {
      const header = context.document.createElement('div');
      header.className = 'satsuki-code-header';
      const langBadge = context.document.createElement('span');
      langBadge.className = 'satsuki-code-lang';
      langBadge.textContent = node.language;
      header.append(langBadge);
      element.append(header);
    }

    const pre = context.document.createElement('pre');
    pre.className = 'satsuki-code-pre';
    const code = context.document.createElement('code');
    code.textContent = rawCode;
    pre.append(code);
    element.append(pre);

    return element;
  },
  update(element, node, context) {
    updateVariantClasses(element, node.variant);
    const rawCode = node.bind ? display(resolvePath(context.data, node.bind).value) : (node.code ?? '');
    const codeEl = element.querySelector('code');
    if (codeEl && codeEl.textContent !== rawCode) {
      codeEl.textContent = rawCode;
    }
  },
};

export const timelineAdapter = {
  name: 'timeline',
  tag: 'div',
  isContainer: false,
  properties: ['bind', 'items'],
  mount(node, context) {
    const element = context.document.createElement('div');
    element.classList.add('satsuki-node', 'satsuki-timeline');
    element.setAttribute('role', 'list');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;

    const items = node.bind ? (resolvePath(context.data, node.bind).value ?? []) : (node.items ?? []);
    for (const item of items) {
      const itemEl = context.document.createElement('div');
      itemEl.className = 'satsuki-timeline-item';
      itemEl.setAttribute('role', 'listitem');
      if (item.status) itemEl.classList.add(`satsuki-status-${item.status}`);

      const marker = context.document.createElement('div');
      marker.className = 'satsuki-timeline-marker';
      const dot = context.document.createElement('span');
      dot.className = `satsuki-timeline-dot${item.status ? ` is-${item.status} satsuki-status-${item.status}` : ''}`;
      const line = context.document.createElement('span');
      line.className = 'satsuki-timeline-line';
      marker.append(dot, line);

      const content = context.document.createElement('div');
      content.className = 'satsuki-timeline-content';

      const header = context.document.createElement('div');
      header.className = 'satsuki-timeline-header';
      const title = context.document.createElement('span');
      title.className = 'satsuki-timeline-title';
      title.textContent = item.title ?? '';
      header.append(title);

      if (item.time) {
        const time = context.document.createElement('span');
        time.className = 'satsuki-timeline-time';
        time.textContent = item.time;
        header.append(time);
      }
      content.append(header);

      const descText = item.description ?? item.desc;
      if (descText) {
        const desc = context.document.createElement('p');
        desc.className = 'satsuki-timeline-desc';
        desc.textContent = descText;
        content.append(desc);
      }

      itemEl.append(marker, content);
      element.append(itemEl);
    }
    return element;
  },
  update(element, node, context) {
    updateVariantClasses(element, node.variant);
    const items = node.bind ? (resolvePath(context.data, node.bind).value ?? []) : (node.items ?? []);
    element.replaceChildren();
    for (const item of items) {
      const itemEl = context.document.createElement('div');
      itemEl.className = 'satsuki-timeline-item';
      itemEl.setAttribute('role', 'listitem');
      if (item.status) itemEl.classList.add(`satsuki-status-${item.status}`);

      const marker = context.document.createElement('div');
      marker.className = 'satsuki-timeline-marker';
      const dot = context.document.createElement('span');
      dot.className = `satsuki-timeline-dot${item.status ? ` is-${item.status}` : ''}`;
      const line = context.document.createElement('span');
      line.className = 'satsuki-timeline-line';
      marker.append(dot, line);

      const content = context.document.createElement('div');
      content.className = 'satsuki-timeline-content';

      const header = context.document.createElement('div');
      header.className = 'satsuki-timeline-header';
      const title = context.document.createElement('span');
      title.className = 'satsuki-timeline-title';
      title.textContent = item.title ?? '';
      header.append(title);

      if (item.time) {
        const time = context.document.createElement('span');
        time.className = 'satsuki-timeline-time';
        time.textContent = item.time;
        header.append(time);
      }
      content.append(header);

      const descText = item.description ?? item.desc;
      if (descText) {
        const desc = context.document.createElement('p');
        desc.className = 'satsuki-timeline-desc';
        desc.textContent = descText;
        content.append(desc);
      }

      itemEl.append(marker, content);
      element.append(itemEl);
    }
  },
};

function renderChartSvg(doc, rawSeries, chartType) {
  if (!Array.isArray(rawSeries) || rawSeries.length === 0) return null;
  const numbers = rawSeries.map((v) => (typeof v === 'object' && v !== null ? Number(v.value ?? 0) : Number(v)));
  const createNs = (tag) => (doc.createElementNS ? doc.createElementNS('http://www.w3.org/2000/svg', tag) : doc.createElement(tag));

  const width = 300;
  const height = 120;
  const pad = 8;
  const svg = createNs('svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('class', `satsuki-chart-svg satsuki-chart-${chartType}`);
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');

  const max = Math.max(...numbers, 1);
  const min = Math.min(...numbers, 0);
  const range = max - min || 1;

  if (chartType === 'bar') {
    const barWidth = Math.max(6, Math.floor((width - (numbers.length * 6)) / numbers.length));
    const gap = 6;
    for (const [i, val] of numbers.entries()) {
      const h = Math.max(4, Math.round(((val - min) / range) * (height - pad * 2)));
      const x = i * (barWidth + gap) + pad;
      const y = height - pad - h;
      const rect = createNs('rect');
      rect.setAttribute('x', String(x));
      rect.setAttribute('y', String(y));
      rect.setAttribute('width', String(barWidth));
      rect.setAttribute('height', String(h));
      rect.setAttribute('rx', '3');
      rect.setAttribute('class', 'satsuki-chart-bar-rect');
      svg.append(rect);
    }
  } else {
    const coords = numbers.map((val, idx) => {
      const x = pad + (idx / Math.max(1, numbers.length - 1)) * (width - pad * 2);
      const y = height - pad - ((val - min) / range) * (height - pad * 2);
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const path = createNs('path');
    path.setAttribute('d', `M ${coords.join(' L ')}`);
    path.setAttribute('class', 'satsuki-chart-line-path satsuki-chart-line');
    path.setAttribute('fill', 'none');
    path.setAttribute('stroke-width', '2');
    svg.append(path);
  }

  return svg;
}

function renderChartData(doc, rawSeries) {
  const list = doc.createElement('ol');
  list.className = 'satsuki-visually-hidden satsuki-chart-data';
  for (const [index, item] of rawSeries.entries()) {
    const value = typeof item === 'object' && item !== null ? item.value : item;
    const label = typeof item === 'object' && item !== null ? item.label : null;
    const row = doc.createElement('li');
    row.textContent = `${label ?? `Item ${index + 1}`}: ${display(value)}`;
    list.append(row);
  }
  return list;
}

export const chartAdapter = {
  name: 'chart',
  tag: 'div',
  isContainer: false,
  properties: ['label', 'title', 'data', 'bind', 'chartType'],
  mount(node, context) {
    const element = context.document.createElement('div');
    element.classList.add('satsuki-node', 'satsuki-chart', 'satsuki-chart-card');
    element.setAttribute('role', 'figure');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;

    const chartTitle = node.title ?? node.label;
    element.setAttribute('aria-label', chartTitle ?? node.id);
    if (chartTitle) {
      const title = context.document.createElement('div');
      title.className = 'satsuki-chart-title satsuki-chart-label';
      title.textContent = chartTitle;
      element.append(title);
    }

    const series = node.bind ? (resolvePath(context.data, node.bind).value ?? []) : (node.data ?? []);
    const svg = renderChartSvg(context.document, series, node.chartType ?? 'bar');
    if (svg) element.append(svg);
    element.append(renderChartData(context.document, series));

    return element;
  },
  update(element, node, context) {
    updateVariantClasses(element, node.variant);
    const chartTitle = node.title ?? node.label;
    element.setAttribute('aria-label', chartTitle ?? node.id);
    const label = element.querySelector('.satsuki-chart-title, .satsuki-chart-label');
    if (label && chartTitle && label.textContent !== chartTitle) {
      label.textContent = chartTitle;
    }

    const series = node.bind ? (resolvePath(context.data, node.bind).value ?? []) : (node.data ?? []);
    let svg = element.querySelector('svg.satsuki-chart-svg');
    const nextSvg = renderChartSvg(context.document, series, node.chartType ?? 'bar');
    if (nextSvg) {
      if (svg) svg.replaceWith(nextSvg);
      else element.append(nextSvg);
    } else if (svg) {
      svg.remove();
    }
    element.querySelector('.satsuki-chart-data')?.replaceWith(renderChartData(context.document, series));
  },
};

