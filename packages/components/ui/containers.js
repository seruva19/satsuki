import { updateVariantClasses } from './utils.js';

export const columnAdapter = {
  name: 'column',
  tag: 'div',
  isContainer: true,
  properties: ['children'],
  mount(node, context, visitChild) {
    const element = context.document.createElement('div');
    element.classList.add('satsuki-node', 'satsuki-column');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;
    for (const child of node.children ?? []) {
      element.append(visitChild(child));
    }
    return element;
  },
  update(element, node) {
    updateVariantClasses(element, node.variant);
  },
};

export const rowAdapter = {
  name: 'row',
  tag: 'div',
  isContainer: true,
  properties: ['children'],
  mount(node, context, visitChild) {
    const element = context.document.createElement('div');
    element.classList.add('satsuki-node', 'satsuki-row');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;
    for (const child of node.children ?? []) {
      const childEl = visitChild(child);
      if (child.flex !== undefined && child.flex !== null) {
        childEl.style.flex = String(child.flex);
        childEl.style.minWidth = '0';
      }
      element.append(childEl);
    }
    return element;
  },
  update(element, node) {
    updateVariantClasses(element, node.variant);
  },
};

export const gridAdapter = {
  name: 'grid',
  tag: 'div',
  isContainer: true,
  properties: ['children', 'columns'],
  mount(node, context, visitChild) {
    const element = context.document.createElement('div');
    element.classList.add('satsuki-node', 'satsuki-grid');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;
    if (node.columns) {
      element.style.gridTemplateColumns = `repeat(${node.columns}, minmax(0, 1fr))`;
    }
    for (const child of node.children ?? []) {
      element.append(visitChild(child));
    }
    return element;
  },
  update(element, node) {
    updateVariantClasses(element, node.variant);
    if (node.columns) {
      element.style.gridTemplateColumns = `repeat(${node.columns}, minmax(0, 1fr))`;
    } else {
      element.style.gridTemplateColumns = '';
    }
  },
};

export const cardAdapter = {
  name: 'card',
  tag: 'section',
  isContainer: true,
  properties: ['children'],
  mount(node, context, visitChild) {
    const element = context.document.createElement('section');
    element.classList.add('satsuki-node', 'satsuki-card');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;
    for (const child of node.children ?? []) {
      element.append(visitChild(child));
    }
    return element;
  },
  update(element, node) {
    updateVariantClasses(element, node.variant);
  },
};

export const accordionAdapter = {
  name: 'accordion',
  tag: 'details',
  isContainer: true,
  properties: ['title', 'open', 'children'],
  mount(node, context, visitChild) {
    const details = context.document.createElement('details');
    details.classList.add('satsuki-node', 'satsuki-accordion');
    if (node.variant) details.classList.add(`satsuki-variant-${node.variant}`);
    details.dataset.satsukiId = node.id;
    if (node.open) details.open = true;

    const summary = context.document.createElement('summary');
    summary.className = 'satsuki-accordion-summary';
    if (!node.title) summary.setAttribute('aria-label', node.id);

    const titleEl = context.document.createElement('span');
    titleEl.className = 'satsuki-accordion-title';
    titleEl.textContent = node.title ?? '';

    const chevron = context.document.createElement('span');
    chevron.className = 'satsuki-accordion-chevron';
    chevron.setAttribute('aria-hidden', 'true');
    chevron.textContent = '›';

    summary.append(titleEl, chevron);
    details.append(summary);

    const content = context.document.createElement('div');
    content.className = 'satsuki-accordion-content';
    for (const child of node.children ?? []) {
      content.append(visitChild(child));
    }
    details.append(content);

    return details;
  },
  update(element, node) {
    updateVariantClasses(element, node.variant);
    const titleEl = element.querySelector('.satsuki-accordion-title');
    if (titleEl && titleEl.textContent !== (node.title ?? '')) {
      titleEl.textContent = node.title ?? '';
    }
    const summary = element.querySelector('.satsuki-accordion-summary');
    if (summary) {
      if (node.title) summary.removeAttribute('aria-label');
      else summary.setAttribute('aria-label', node.id);
    }
    if (node.open !== undefined && element.open !== node.open) {
      element.open = node.open;
    }
  },
  getChildrenContainer(element) {
    return element.querySelector('.satsuki-accordion-content') ?? element;
  },
};

