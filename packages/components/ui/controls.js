import { resolvePath, setPath } from '@satsuki/renderer/core/schema.js';
import { display, updateVariantClasses } from './utils.js';

export const buttonAdapter = {
  name: 'button',
  tag: 'button',
  isContainer: false,
  properties: ['text', 'label', 'action', 'disabled', 'loading'],
  mount(node, context) {
    const element = context.document.createElement('button');
    element.type = 'button';
    element.classList.add('satsuki-node', 'satsuki-button');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    if (node.tone) element.classList.add(`satsuki-tone-${node.tone}`);
    if (node.size) element.classList.add(`satsuki-size-${node.size}`);
    element.dataset.satsukiId = node.id;
    element.disabled = Boolean(node.disabled || node.loading);
    if (node.loading) element.classList.add('satsuki-loading');

    const nextLabel = node.label ?? node.text ?? '';
    if (!nextLabel) element.setAttribute('aria-label', node.id);
    element.setAttribute('aria-busy', String(Boolean(node.loading)));
    if (node.loading) {
      const spinner = context.document.createElement('span');
      spinner.className = 'satsuki-spinner';
      spinner.setAttribute('aria-hidden', 'true');
      element.append(spinner, context.document.createTextNode(nextLabel));
    } else {
      element.textContent = nextLabel;
    }
    element._satsukiNode = node;
    context.listen(element, 'click', (e) => {
      const cur = element._satsukiNode;
      if (cur?.disabled || cur?.loading) {
        e.preventDefault();
        return;
      }
      if (cur?.action) context.dispatchAction(cur, 'action', { event: 'activate', value: null });
    });
    return element;
  },
  update(element, node, context) {
    element._satsukiNode = node;
    updateVariantClasses(element, node.variant);
    if (node.tone) element.classList.add(`satsuki-tone-${node.tone}`);
    if (node.size) element.classList.add(`satsuki-size-${node.size}`);
    element.disabled = Boolean(node.disabled || node.loading);
    element.setAttribute('aria-busy', String(Boolean(node.loading)));
    element.classList.toggle('satsuki-loading', Boolean(node.loading));

    const nextLabel = node.label ?? node.text ?? '';
    if (nextLabel) element.removeAttribute('aria-label');
    else element.setAttribute('aria-label', node.id);
    if (node.loading) {
      let spinner = element.querySelector('.satsuki-spinner');
      if (!spinner) {
        spinner = (context?.document || element.ownerDocument || document).createElement('span');
        spinner.className = 'satsuki-spinner';
        spinner.setAttribute('aria-hidden', 'true');
      }
      element.textContent = '';
      element.append(spinner, (context?.document || element.ownerDocument || document).createTextNode(nextLabel));
    } else {
      element.textContent = nextLabel;
    }
  },
  unmount(element) {
    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
  },
};

export const inputAdapter = {
  name: 'input',
  tag: 'input',
  isContainer: false,
  properties: ['label', 'value', 'bind', 'inputType', 'placeholder', 'required', 'disabled'],
  mount(node, context) {
    const input = context.document.createElement('input');
    input.classList.add('satsuki-node', 'satsuki-input');
    input.type = node.inputType ?? 'text';
    if (node.placeholder) input.placeholder = node.placeholder;
    if (node.required) input.required = true;
    if (node.disabled) input.disabled = true;
    if (node.variant) input.classList.add(`satsuki-variant-${node.variant}`);
    input.dataset.satsukiId = node.id;
    input.setAttribute('aria-label', node.label ?? node.id);

    const bound = node.bind ? resolvePath(context.state, node.bind).value : undefined;
    if (node.bind) context.boundInputIds?.add(node.id);
    input.value = node.bind
      ? display(bound)
      : (context.inputValues?.has(node.id) ? context.inputValues.get(node.id) : display(node.value));

    input._satsukiNode = node;
    context.listen(input, 'input', () => {
      const cur = input._satsukiNode;
      if (cur?.bind) {
        setPath(context.state, cur.bind, input.value);
        context.notifyKey?.(cur.bind, input.value);
      } else if (context.inputValues) {
        context.inputValues.set(cur.id, input.value);
      }
    });

    if (node.bind && typeof context.subscribeKey === 'function') {
      input._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        if (context.document.activeElement !== input) {
          input.value = display(newVal);
        }
      });
    }

    if (node.label) {
      const wrapper = context.document.createElement('label');
      wrapper.className = 'satsuki-input-label';
      wrapper.dataset.satsukiWrapperId = node.id;
      wrapper._satsukiNode = node;
      const labelText = context.document.createElement('span');
      labelText.className = 'satsuki-input-label-text';
      labelText.textContent = node.label;
      wrapper.append(labelText, input);
      return wrapper;
    }
    return input;
  },
  update(element, node, context) {
    const isWrapped = element.classList.contains('satsuki-input-label');
    const input = isWrapped ? element.querySelector('input') : element;
    if (!input) return;

    element._satsukiNode = node;
    input._satsukiNode = node;
    input.type = node.inputType ?? 'text';
    if (node.placeholder) input.placeholder = node.placeholder;
    else input.removeAttribute('placeholder');
    input.required = Boolean(node.required);
    input.disabled = Boolean(node.disabled);

    input.setAttribute('aria-label', node.label ?? node.id);
    updateVariantClasses(input, node.variant);

    if (isWrapped) {
      const labelText = element.querySelector('.satsuki-input-label-text');
      if (labelText && labelText.textContent !== node.label) {
        labelText.textContent = node.label ?? '';
      }
    }

    if (input._unsubscribe) { input._unsubscribe(); delete input._unsubscribe; }
    if (node.bind && typeof context.subscribeKey === 'function') {
      input._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        if (context.document.activeElement !== input) {
          input.value = display(newVal);
        }
      });
    }

    if (node.bind) context.boundInputIds?.add(node.id);
    const bound = node.bind ? resolvePath(context.state, node.bind).value : undefined;
    const targetValue = node.bind
      ? display(bound)
      : (context.inputValues?.has(node.id) ? context.inputValues.get(node.id) : display(node.value));

    if (input.value !== targetValue && context.document.activeElement !== input) {
      input.value = targetValue;
    }
  },
  unmount(element) {
    const input = element.querySelector?.('input') || element;
    if (input?._unsubscribe) { input._unsubscribe(); delete input._unsubscribe; }
  },
};

export const toggleAdapter = {
  name: 'toggle',
  tag: 'label',
  isContainer: false,
  properties: ['label', 'bind', 'value', 'action'],
  mount(node, context) {
    const wrapper = context.document.createElement('label');
    wrapper.className = 'satsuki-toggle-label';
    wrapper.dataset.satsukiWrapperId = node.id;
    if (node.variant) wrapper.classList.add(`satsuki-variant-${node.variant}`);

    const input = context.document.createElement('input');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.classList.add('satsuki-node', 'satsuki-toggle');
    input.dataset.satsukiId = node.id;
    input.setAttribute('aria-label', node.label ?? node.id);

    const bound = node.bind ? resolvePath(context.state, node.bind).value : undefined;
    if (node.bind) context.boundInputIds?.add(node.id);
    input.checked = node.bind
      ? Boolean(bound)
      : (context.inputValues?.has(node.id) ? Boolean(context.inputValues.get(node.id)) : Boolean(node.value));

    input._satsukiNode = node;
    context.listen(input, 'change', () => {
      const cur = input._satsukiNode;
      if (cur?.bind) {
        setPath(context.state, cur.bind, input.checked);
        context.notifyKey?.(cur.bind, input.checked);
      } else if (context.inputValues) {
        context.inputValues.set(cur.id, input.checked);
      }
      if (cur?.action) context.dispatchAction(cur, 'action', {
        event: 'activate', value: input.checked, legacy: { checked: input.checked },
      });
    });

    if (node.bind && typeof context.subscribeKey === 'function') {
      input._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        input.checked = Boolean(newVal);
      });
    }

    const track = context.document.createElement('span');
    track.className = 'satsuki-toggle-track';
    track.setAttribute('aria-hidden', 'true');

    const thumb = context.document.createElement('span');
    thumb.className = 'satsuki-toggle-thumb';
    track.append(thumb);

    const text = context.document.createElement('span');
    text.className = 'satsuki-toggle-text';
    text.textContent = node.label ?? '';

    wrapper.append(input, track, text);
    return wrapper;
  },
  update(element, node, context) {
    const isWrapped = element.classList.contains('satsuki-toggle-label');
    const input = isWrapped ? element.querySelector('input') : element;
    if (!input) return;

    element._satsukiNode = node;
    input._satsukiNode = node;
    input.setAttribute('aria-label', node.label ?? node.id);
    updateVariantClasses(element, node.variant);

    if (isWrapped) {
      const text = element.querySelector('.satsuki-toggle-text');
      if (text && text.textContent !== (node.label ?? '')) {
        text.textContent = node.label ?? '';
      }
    }

    if (input._unsubscribe) { input._unsubscribe(); delete input._unsubscribe; }
    if (node.bind && typeof context.subscribeKey === 'function') {
      input._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        input.checked = Boolean(newVal);
      });
    }

    if (node.bind) context.boundInputIds?.add(node.id);
    const bound = node.bind ? resolvePath(context.state, node.bind).value : undefined;
    const targetChecked = node.bind
      ? Boolean(bound)
      : (context.inputValues?.has(node.id) ? Boolean(context.inputValues.get(node.id)) : Boolean(node.value));

    if (input.checked !== targetChecked) {
      input.checked = targetChecked;
    }
  },
  unmount(element) {
    const input = element.querySelector?.('input') || element;
    if (input?._unsubscribe) { input._unsubscribe(); delete input._unsubscribe; }
  },
};

export const sliderAdapter = {
  name: 'slider',
  tag: 'label',
  isContainer: false,
  properties: ['label', 'bind', 'value', 'min', 'max', 'step', 'action'],
  mount(node, context) {
    const wrapper = context.document.createElement('label');
    wrapper.className = 'satsuki-slider-label';
    wrapper.dataset.satsukiWrapperId = node.id;
    if (node.variant) wrapper.classList.add(`satsuki-variant-${node.variant}`);

    const header = context.document.createElement('div');
    header.className = 'satsuki-slider-header';

    const text = context.document.createElement('span');
    text.className = 'satsuki-slider-text';
    text.textContent = node.label ?? '';

    const valueDisplay = context.document.createElement('span');
    valueDisplay.className = 'satsuki-slider-value-display';

    header.append(text, valueDisplay);

    const input = context.document.createElement('input');
    input.type = 'range';
    input.classList.add('satsuki-node', 'satsuki-slider');
    input.dataset.satsukiId = node.id;
    input.min = node.min != null ? String(node.min) : '0';
    input.max = node.max != null ? String(node.max) : '100';
    if (node.step != null) input.step = String(node.step);
    input.setAttribute('aria-label', node.label ?? node.id);

    const bound = node.bind ? resolvePath(context.state, node.bind).value : undefined;
    if (node.bind) context.boundInputIds?.add(node.id);
    const initialVal = node.bind
      ? (bound != null ? Number(bound) : 0)
      : (context.inputValues?.has(node.id) ? context.inputValues.get(node.id) : (node.value != null ? Number(node.value) : 0));

    input.value = String(initialVal);
    valueDisplay.textContent = String(initialVal);

    input._satsukiNode = node;
    context.listen(input, 'input', () => {
      const cur = input._satsukiNode;
      const num = Number(input.value);
      valueDisplay.textContent = input.value;
      if (cur?.bind) {
        setPath(context.state, cur.bind, num);
        context.notifyKey?.(cur.bind, num);
      } else if (context.inputValues) {
        context.inputValues.set(cur.id, num);
      }
      if (cur?.action) context.dispatchAction(cur, 'action', {
        event: 'activate', value: num, legacy: { value: num },
      });
    });

    if (node.bind && typeof context.subscribeKey === 'function') {
      input._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        const valNum = Number(newVal);
        input.value = String(valNum);
        valueDisplay.textContent = String(valNum);
      });
    }

    wrapper.append(header, input);
    return wrapper;
  },
  update(element, node, context) {
    const isWrapped = element.classList.contains('satsuki-slider-label');
    const input = isWrapped ? element.querySelector('input') : element;
    if (!input) return;

    element._satsukiNode = node;
    input._satsukiNode = node;
    if (node.min != null) input.min = String(node.min);
    if (node.max != null) input.max = String(node.max);
    if (node.step != null) input.step = String(node.step);
    updateVariantClasses(element, node.variant);

    if (isWrapped) {
      const text = element.querySelector('.satsuki-slider-text');
      if (text && text.textContent !== (node.label ?? '')) {
        text.textContent = node.label ?? '';
      }
    }

    const valDisplay = element.querySelector('.satsuki-slider-value-display');
    if (input._unsubscribe) { input._unsubscribe(); delete input._unsubscribe; }
    if (node.bind && typeof context.subscribeKey === 'function') {
      input._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        const valNum = Number(newVal);
        input.value = String(valNum);
        if (valDisplay) valDisplay.textContent = String(valNum);
      });
    }

    if (node.bind) context.boundInputIds?.add(node.id);
    const bound = node.bind ? resolvePath(context.state, node.bind).value : undefined;
    const targetVal = node.bind
      ? (bound != null ? Number(bound) : 0)
      : (context.inputValues?.has(node.id) ? context.inputValues.get(node.id) : (node.value != null ? Number(node.value) : 0));

    if (input.value !== String(targetVal)) {
      input.value = String(targetVal);
    }
    if (valDisplay) valDisplay.textContent = String(targetVal);
  },
  unmount(element) {
    const input = element.querySelector?.('input') || element;
    if (input?._unsubscribe) { input._unsubscribe(); delete input._unsubscribe; }
  },
};

export const selectAdapter = {
  name: 'select',
  tag: 'label',
  isContainer: false,
  properties: ['label', 'options', 'value', 'bind', 'action'],
  mount(node, context) {
    const wrapper = context.document.createElement('label');
    wrapper.className = 'satsuki-select-label';
    wrapper.dataset.satsukiWrapperId = node.id;
    if (node.variant) wrapper.classList.add(`satsuki-variant-${node.variant}`);

    if (node.label) {
      const labelText = context.document.createElement('span');
      labelText.className = 'satsuki-select-label-text';
      labelText.textContent = node.label;
      wrapper.append(labelText);
    }

    const selectBox = context.document.createElement('div');
    selectBox.className = 'satsuki-select-wrapper';

    const select = context.document.createElement('select');
    select.classList.add('satsuki-node', 'satsuki-select');
    select.dataset.satsukiId = node.id;
    select.setAttribute('aria-label', node.label ?? node.id);

    const bound = node.bind ? resolvePath(context.state, node.bind).value : undefined;
    if (node.bind) context.boundInputIds?.add(node.id);
    const initialVal = node.bind ? display(bound) : (context.inputValues?.has(node.id) ? context.inputValues.get(node.id) : display(node.value));

    const options = Array.isArray(node.options) ? node.options : [];
    for (const opt of options) {
      const optEl = context.document.createElement('option');
      const val = typeof opt === 'object' && opt !== null ? (opt.value ?? opt.label) : opt;
      const text = typeof opt === 'object' && opt !== null ? (opt.label ?? opt.value) : opt;
      optEl.value = String(val);
      optEl.textContent = String(text);
      if (String(val) === String(initialVal)) optEl.selected = true;
      select.append(optEl);
    }
    select.value = String(initialVal);

    select._satsukiNode = node;
    context.listen(select, 'change', () => {
      const cur = select._satsukiNode;
      if (cur?.bind) {
        setPath(context.state, cur.bind, select.value);
        context.notifyKey?.(cur.bind, select.value);
      } else if (context.inputValues) {
        context.inputValues.set(cur.id, select.value);
      }
      if (cur?.action) context.dispatchAction(cur, 'action', {
        event: 'activate', value: select.value, legacy: { value: select.value },
      });
    });

    if (node.bind && typeof context.subscribeKey === 'function') {
      select._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        select.value = String(newVal);
      });
    }

    const arrow = context.document.createElement('span');
    arrow.className = 'satsuki-select-arrow';
    arrow.setAttribute('aria-hidden', 'true');
    arrow.textContent = '▾';

    selectBox.append(select, arrow);
    wrapper.append(selectBox);
    return wrapper;
  },
  update(element, node, context) {
    const isWrapped = element.classList.contains('satsuki-select-label');
    const select = isWrapped ? element.querySelector('select') : element;
    if (!select) return;

    element._satsukiNode = node;
    select._satsukiNode = node;
    select.setAttribute('aria-label', node.label ?? node.id);
    updateVariantClasses(element, node.variant);

    if (isWrapped) {
      const labelText = element.querySelector('.satsuki-select-label-text');
      if (labelText && labelText.textContent !== (node.label ?? '')) {
        labelText.textContent = node.label ?? '';
      }
    }

    if (select._unsubscribe) { select._unsubscribe(); delete select._unsubscribe; }
    if (node.bind && typeof context.subscribeKey === 'function') {
      select._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        select.value = String(newVal);
      });
    }

    if (node.bind) context.boundInputIds?.add(node.id);
    const bound = node.bind ? resolvePath(context.state, node.bind).value : undefined;
    const targetVal = node.bind ? display(bound) : (context.inputValues?.has(node.id) ? context.inputValues.get(node.id) : display(node.value));

    const options = Array.isArray(node.options) ? node.options : [];
    select.replaceChildren();
    for (const opt of options) {
      const optEl = context.document.createElement('option');
      const val = typeof opt === 'object' && opt !== null ? (opt.value ?? opt.label) : opt;
      const text = typeof opt === 'object' && opt !== null ? (opt.label ?? opt.value) : opt;
      optEl.value = String(val);
      optEl.textContent = String(text);
      if (String(val) === String(targetVal)) optEl.selected = true;
      select.append(optEl);
    }
    select.value = String(targetVal);
  },
  unmount(element) {
    const select = element.querySelector?.('select') || element;
    if (select?._unsubscribe) { select._unsubscribe(); delete select._unsubscribe; }
  },
};

export const tabsAdapter = {
  name: 'tabs',
  tag: 'div',
  isContainer: false,
  properties: ['label', 'items', 'active', 'value', 'bind', 'action'],
  mount(node, context) {
    const element = context.document.createElement('div');
    element.classList.add('satsuki-node', 'satsuki-tabs');
    element.setAttribute('role', 'tablist');
    element.setAttribute('aria-label', node.label ?? 'Tabs');
    if (node.variant) element.classList.add(`satsuki-variant-${node.variant}`);
    element.dataset.satsukiId = node.id;

    const bound = node.bind ? resolvePath(context.state, node.bind).value : undefined;
    if (node.bind) context.boundInputIds?.add(node.id);
    const currentActive = node.bind
      ? display(bound)
      : (context.inputValues?.has(node.id) ? context.inputValues.get(node.id) : (node.active ?? node.value ?? ''));

    element._satsukiNode = node;
    const items = Array.isArray(node.items) ? node.items : [];
    for (const [index, item] of items.entries()) {
      const itemKey = String(typeof item === 'object' && item !== null ? (item.key ?? item.label) : item);
      const itemLabel = typeof item === 'object' && item !== null ? (item.label ?? item.key) : String(item);

      const btn = context.document.createElement('button');
      btn.type = 'button';
      btn.setAttribute('role', 'tab');
      btn.className = 'satsuki-tab-btn';
      btn.dataset.tabKey = itemKey;
      btn.textContent = itemLabel;

      const isActive = itemKey === currentActive || (!currentActive && index === 0);
      if (isActive) {
        btn.classList.add('active', 'is-active');
        btn.setAttribute('aria-selected', 'true');
        btn.tabIndex = 0;
      } else {
        btn.setAttribute('aria-selected', 'false');
        btn.tabIndex = -1;
      }

      context.listen(btn, 'click', () => {
        const cur = element._satsukiNode;
        for (const child of element.querySelectorAll('.satsuki-tab-btn')) {
          child.classList.remove('active', 'is-active');
          child.setAttribute('aria-selected', 'false');
          child.tabIndex = -1;
        }
        btn.classList.add('active', 'is-active');
        btn.setAttribute('aria-selected', 'true');
        btn.tabIndex = 0;

        if (cur?.bind) {
          setPath(context.state, cur.bind, itemKey);
          context.notifyKey?.(cur.bind, itemKey);
        } else if (context.inputValues) {
          context.inputValues.set(cur.id, itemKey);
        }
        if (cur?.action) context.dispatchAction(cur, 'action', {
          event: 'activate', value: itemKey, legacy: { active: itemKey, index },
        });
      });

      context.listen(btn, 'keydown', (event) => {
        const tabs = Array.from(element.querySelectorAll('[role="tab"]'));
        if (tabs.length === 0) return;
        const current = tabs.indexOf(btn);
        let targetIndex;
        if (event.key === 'ArrowRight' || event.key === 'ArrowDown') targetIndex = (current + 1) % tabs.length;
        else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') targetIndex = (current - 1 + tabs.length) % tabs.length;
        else if (event.key === 'Home') targetIndex = 0;
        else if (event.key === 'End') targetIndex = tabs.length - 1;
        else return;
        event.preventDefault();
        tabs[targetIndex].focus();
        tabs[targetIndex].click();
      });

      element.append(btn);
    }

    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        const strVal = String(newVal);
        const btns = element.querySelectorAll('.satsuki-tab-btn');
        for (const btn of btns) {
          const isActive = btn.dataset.tabKey === strVal;
          btn.classList.toggle('active', isActive);
          btn.classList.toggle('is-active', isActive);
          btn.setAttribute('aria-selected', String(isActive));
          btn.tabIndex = isActive ? 0 : -1;
        }
      });
    }

    return element;
  },
  update(element, node, context) {
    element._satsukiNode = node;
    updateVariantClasses(element, node.variant);
    element.setAttribute('aria-label', node.label ?? 'Tabs');

    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
    if (node.bind && typeof context.subscribeKey === 'function') {
      element._unsubscribe = context.subscribeKey(node.bind, (newVal) => {
        const strVal = String(newVal);
        const btns = element.querySelectorAll('.satsuki-tab-btn');
        for (const btn of btns) {
          const isActive = btn.dataset.tabKey === strVal;
          btn.classList.toggle('active', isActive);
          btn.classList.toggle('is-active', isActive);
          btn.setAttribute('aria-selected', String(isActive));
          btn.tabIndex = isActive ? 0 : -1;
        }
      });
    }

    if (node.bind) context.boundInputIds?.add(node.id);
    const bound = node.bind ? resolvePath(context.state, node.bind).value : undefined;
    const currentActive = node.bind
      ? display(bound)
      : (context.inputValues?.has(node.id) ? context.inputValues.get(node.id) : (node.active ?? node.value ?? ''));

    const btns = element.querySelectorAll('.satsuki-tab-btn');
    for (const [index, btn] of Array.from(btns).entries()) {
      const key = btn.dataset.tabKey;
      const isActive = key === currentActive || (!currentActive && index === 0);
      btn.classList.toggle('active', isActive);
      btn.classList.toggle('is-active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
      btn.tabIndex = isActive ? 0 : -1;
    }
  },
  unmount(element) {
    if (element._unsubscribe) { element._unsubscribe(); delete element._unsubscribe; }
  },
};

