import { validateSpec, resolvePath, setPath, deletePath } from './schema.js';
import { validatePropertyValue } from '@satsuki/ir/contracts/capabilities.js';
import { createEventPayload, eventDescriptorsCompatible } from '@satsuki/ir/contracts/events.js';

function getNodeElementId(element) {
  if (!element || element.nodeType !== 1) return null;
  if (element.dataset.satsukiId) return element.dataset.satsukiId;
  if (element.dataset.satsukiWrapperId) return element.dataset.satsukiWrapperId;
  if (element._satsukiNodeId) return element._satsukiNodeId;
  const inner = element.querySelector?.(':scope > [data-satsuki-id]');
  return inner?.dataset?.satsukiId ?? null;
}

function getNodeElementType(element) {
  if (!element || element.nodeType !== 1) return null;
  return element._satsukiNodeType ?? null;
}

function isPlainStatePatch(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function createRenderer(target, options = {}) {
  if (!target || typeof target.replaceChildren !== 'function') {
    throw new TypeError('target must be a DOM element');
  }

  const catalog = options.catalog;
  if (!catalog || typeof catalog.get !== 'function') throw new TypeError('Renderer requires an explicitly supplied component catalog');
  const inputValues = new Map();
  const boundInputIds = new Set();
  let destroyed = false;
  let committedSpec = null;

  const context = {
    data: options.data ?? {},
    actions: options.actions ?? {},
    actionDescriptors: options.actionDescriptors ?? {},
    resourcePolicy: options.resourcePolicy,
    state: options.state ?? {},
    catalog,
    document: target.ownerDocument || globalThis.document,
    inputValues,
    boundInputIds,
  };

  const trustedActionContext = Object.freeze({ state: context.state, data: context.data });

  context.dispatchAction = (node, eventProperty, { event, value, legacy = {} } = {}) => {
    if (activeCommit) throw new Error('Actions cannot be dispatched during a render commit');
    if (!node || typeof node !== 'object' || typeof eventProperty !== 'string') {
      throw new TypeError('dispatchAction requires a node and event property');
    }
    const actionName = node[eventProperty];
    const callback = context.actions[actionName];
    if (typeof actionName !== 'string' || typeof callback !== 'function') {
      throw new TypeError(`Unknown action "${String(actionName)}"`);
    }
    const componentEvent = catalog.getDescriptor?.(node.type)?.events?.[eventProperty];
    if (!componentEvent || componentEvent.event !== event) {
      throw new TypeError(`Component "${String(node.type)}" emitted an undeclared event`);
    }
    const actionDescriptor = context.actionDescriptors[actionName];
    if (actionDescriptor && !eventDescriptorsCompatible(componentEvent, actionDescriptor)) {
      throw new TypeError(`Action "${actionName}" has an incompatible event payload descriptor`);
    }
    const payload = createEventPayload({ event, source: { id: node.id, type: node.type }, value }, componentEvent.payloadType);
    if (actionDescriptor) {
      const errors = validatePropertyValue(payload, actionDescriptor.payloadType, 'eventPayload');
      if (errors.length > 0) throw new TypeError(`Invalid payload for action "${actionName}": ${errors.join('; ')}`);
      return callback(payload, trustedActionContext);
    }
    return callback({ state: context.state, data: context.data, node, ...legacy });
  };

  const keySubscribers = new Map();

  function subscribeKey(key, callback) {
    if (!keySubscribers.has(key)) keySubscribers.set(key, new Set());
    keySubscribers.get(key).add(callback);
    return () => {
      const set = keySubscribers.get(key);
      if (set) {
        set.delete(callback);
        if (set.size === 0) keySubscribers.delete(key);
      }
    };
  }

  context.subscribeKey = subscribeKey;

  function createLifecycleContext(parentContext = context) {
    const cleanups = new Set();
    const ownedNodes = new Set();
    const childContexts = new Map();
    let defaultChildContext = null;
    let disposed = false;
    let lifecycle;

    function onCleanup(callback) {
      if (typeof callback !== 'function') throw new TypeError('cleanup must be a function');
      if (disposed) {
        callback();
        return () => {};
      }
      let active = true;
      const ownedCleanup = () => {
        if (!active) return;
        active = false;
        cleanups.delete(ownedCleanup);
        callback();
      };
      cleanups.add(ownedCleanup);
      return ownedCleanup;
    }

    const lifecycleContext = { ...context, ...parentContext };
    lifecycleContext.onCleanup = onCleanup;
    lifecycleContext.subscribeKey = (key, callback) => onCleanup(subscribeKey(key, callback));
    lifecycleContext.listen = (eventTarget, type, callback, options) => {
      if (!eventTarget || typeof eventTarget.addEventListener !== 'function') {
        throw new TypeError('event target must support addEventListener');
      }
      eventTarget.addEventListener(type, callback, options);
      return onCleanup(() => eventTarget.removeEventListener(type, callback, options));
    };
    lifecycleContext.disposeOwnedChildren = () => lifecycle.disposeOwnedNodes();

    lifecycle = {
      context: lifecycleContext,
      ownNode(element) {
        if (!element || element.nodeType !== 1) throw new TypeError('owned child must be a DOM element');
        if (element._satsukiOwner && element._satsukiOwner !== lifecycle) {
          element._satsukiOwner.releaseNode(element);
        }
        ownedNodes.add(element);
        element._satsukiOwner = lifecycle;
        return element;
      },
      releaseNode(element) {
        ownedNodes.delete(element);
        if (element?._satsukiOwner === lifecycle) delete element._satsukiOwner;
      },
      rememberChildContext(id, childContext) {
        if (id) childContexts.set(id, childContext);
        defaultChildContext = childContext;
      },
      getChildContext(id) {
        return childContexts.get(id) ?? defaultChildContext ?? lifecycleContext;
      },
      disposeOwnedNodes() {
        const errors = [];
        for (const element of Array.from(ownedNodes).reverse()) {
          try { unmountNode(element); } catch (error) { errors.push(error); }
        }
        ownedNodes.clear();
        if (errors.length > 0) {
          const error = errors[0];
          if (errors.length > 1) error.cleanupErrors = errors.slice(1);
          throw error;
        }
      },
      checkpoint() {
        return {
          cleanups: new Set(cleanups),
          ownedNodes: new Set(ownedNodes),
          childContexts: new Map(childContexts),
          defaultChildContext,
        };
      },
      rollback(checkpoint) {
        if (disposed) return;
        const errors = [];
        for (const element of Array.from(ownedNodes).reverse()) {
          if (!checkpoint.ownedNodes.has(element)) {
            try { unmountNode(element); } catch (error) { errors.push(error); }
          }
        }
        for (const cleanup of Array.from(cleanups).reverse()) {
          if (!checkpoint.cleanups.has(cleanup)) {
            try { cleanup(); } catch (error) { errors.push(error); }
          }
        }
        childContexts.clear();
        for (const [id, childContext] of checkpoint.childContexts) childContexts.set(id, childContext);
        defaultChildContext = checkpoint.defaultChildContext;
        if (errors.length > 0) {
          const error = errors[0];
          if (errors.length > 1) error.cleanupErrors = errors.slice(1);
          throw error;
        }
      },
      dispose() {
        if (disposed) return;
        disposed = true;
        const errors = [];
        try { lifecycle.disposeOwnedNodes(); } catch (error) { errors.push(error); }
        for (const cleanup of Array.from(cleanups).reverse()) {
          try { cleanup(); } catch (error) { errors.push(error); }
        }
        cleanups.clear();
        if (errors.length > 0) {
          const error = errors[0];
          if (errors.length > 1) error.cleanupErrors = errors.slice(1);
          throw error;
        }
      },
    };
    return lifecycle;
  }

  function evaluateShowIf(showIf) {
    if (!showIf || typeof showIf !== 'string') return true;
    const isNegated = showIf.startsWith('!');
    const path = isNegated ? showIf.slice(1) : showIf;
    let res = resolvePath(context.state, path);
    if (!res.found) res = resolvePath(context.data, path);
    const truthy = Boolean(res.value);
    return isNegated ? !truthy : truthy;
  }

  function applyShowIf(element, node) {
    if (!element) return;
    if (!node?.showIf) {
      if (element.classList?.contains('satsuki-hidden')) {
        element.classList.remove('satsuki-hidden');
        element.style?.removeProperty('display');
      }
      return;
    }
    const visible = evaluateShowIf(node.showIf);
    if (visible) {
      element.classList?.remove('satsuki-hidden');
      element.style?.removeProperty('display');
    } else {
      element.classList?.add('satsuki-hidden');
      if (element.style) element.style.display = 'none';
    }
  }

  context.notifyKey = (key, value) => {
    for (const [subscribedKey, callbacks] of Array.from(keySubscribers)) {
      if (subscribedKey === key || subscribedKey.startsWith(`${key}.`) || key.startsWith(`${subscribedKey}.`)) {
        const currentValue = subscribedKey === key ? value : resolvePath(context.state, subscribedKey).value;
        for (const callback of Array.from(callbacks)) {
          try { callback(currentValue, subscribedKey); } catch (err) { console.error('Error in key subscriber:', err); }
        }
      }
    }
    if (target.querySelectorAll) {
      const elementsToCheck = target.querySelectorAll('[data-satsuki-id], [data-satsuki-wrapper-id]');
      for (const el of elementsToCheck) {
        const node = el._satsukiNode;
        if (node?.showIf) {
          const cleanPath = node.showIf.startsWith('!') ? node.showIf.slice(1) : node.showIf;
          if (cleanPath === key || key.startsWith(`${cleanPath}.`) || cleanPath.startsWith(`${key}.`)) {
            applyShowIf(el, node);
          }
        }
      }
    }
    if (target.firstElementChild?._satsukiNode?.showIf) {
      applyShowIf(target.firstElementChild, target.firstElementChild._satsukiNode);
    }
    if (typeof options.onStateChange === 'function') {
      try { options.onStateChange(key, value, context.state); } catch (err) { console.error(err); }
    }
  };

  function rememberInputs() {
    for (const input of target.querySelectorAll('input[data-satsuki-id]')) {
      const id = input.dataset.satsukiId;
      if (!boundInputIds.has(id)) {
        if (input.type === 'checkbox') {
          inputValues.set(id, input.checked);
        } else {
          inputValues.set(id, input.value);
        }
      }
    }
  }

  let activeCommit = null;

  function trackUpdate(element) {
    if (activeCommit && element?._satsukiLifecycle && !activeCommit.updated.has(element)) {
      activeCommit.updated.set(element, element._satsukiLifecycle.checkpoint());
    }
  }

  function createChildVisitor(ownerLifecycle, defaultContext) {
    return (child, childContext) => {
      const resolvedContext = childContext ?? defaultContext;
      ownerLifecycle.rememberChildContext(child.id, resolvedContext);
      return ownerLifecycle.ownNode(mountNode(child, resolvedContext));
    };
  }

  function mountNode(node, currentContext = context) {
    const adapter = catalog.get(node.type);
    if (!adapter) throw new Error(`Unknown component type "${node.type}"`);
    const lifecycle = createLifecycleContext(currentContext);
    let element;
    try {
      element = adapter.mount(node, lifecycle.context, createChildVisitor(lifecycle, lifecycle.context));
      if (!element || element.nodeType !== 1) throw new TypeError(`Adapter for "${node.type}" must mount a DOM element`);
    } catch (error) {
      try { lifecycle.dispose(); } catch (cleanupError) { error.cleanupError = cleanupError; }
      throw error;
    }
    element._satsukiLifecycle = lifecycle;
    element._satsukiContext = lifecycle.context;
    element._satsukiNodeType = node.type;
    element._satsukiNodeId = node.id;
    element._satsukiNode = node;
    applyShowIf(element, node);
    activeCommit?.created.add(element);
    return element;
  }

  function unmountNode(element) {
    if (!element || element._satsukiUnmounted) return;
    element._satsukiUnmounted = true;
    element._satsukiOwner?.releaseNode(element);
    const adapter = catalog.get(getNodeElementType(element));
    const errors = [];
    if (adapter?.isContainer) {
      let container = element;
      let useDescendantFallback = false;
      if (typeof adapter.getChildrenContainer === 'function') {
        try { container = adapter.getChildrenContainer(element); }
        catch (error) {
          errors.push(error);
          useDescendantFallback = true;
        }
      }
      const children = useDescendantFallback
        ? Array.from(element.querySelectorAll?.('*') ?? []).filter((child) => getNodeElementType(child))
        : Array.from(container?.children ?? []);
      for (const child of children) {
        if (getNodeElementType(child)) {
          try { unmountNode(child); } catch (error) { errors.push(error); }
        }
      }
    }
    if (adapter?.unmount) {
      try { adapter.unmount(element); } catch (error) { errors.push(error); }
    }
    if (element._satsukiLifecycle) {
      try { element._satsukiLifecycle.dispose(); } catch (error) { errors.push(error); }
    }
    if (errors.length > 0) {
      const error = errors[0];
      if (errors.length > 1) error.cleanupErrors = errors.slice(1);
      throw error;
    }
  }

  function reconcileChildren(containerElement, childNodes, ownerElement) {
    const ownerLifecycle = ownerElement?._satsukiLifecycle;
    const existingMap = new Map();
    const existingChildren = Array.from(containerElement.children);
    for (const child of existingChildren) {
      const id = getNodeElementId(child);
      if (id) existingMap.set(id, child);
    }

    const resultElements = [];
    const keptElements = new Set();

    for (const childNode of childNodes) {
      const existing = existingMap.get(childNode.id);
      const adapter = catalog.get(childNode.type);
      if (!adapter) throw new Error(`Unknown component type "${childNode.type}"`);

      let el;
      if (existing && !existing._satsukiUnmounted && getNodeElementType(existing) === childNode.type && typeof adapter.update === 'function') {
        const elementContext = existing._satsukiContext ?? context;
        trackUpdate(existing);
        adapter.update(existing, childNode, elementContext, createChildVisitor(existing._satsukiLifecycle, elementContext));
        existing._satsukiNode = childNode;
        applyShowIf(existing, childNode);
        if (adapter.isContainer) {
          const containerEl = typeof adapter.getChildrenContainer === 'function' ? adapter.getChildrenContainer(existing) : existing;
          reconcileChildren(containerEl, childNode.children ?? [], existing);
        }
        el = existing;
        keptElements.add(existing);
      } else {
        const childContext = ownerLifecycle?.getChildContext(childNode.id) ?? ownerElement?._satsukiContext ?? context;
        el = mountNode(childNode, childContext);
        ownerLifecycle?.ownNode(el);
        if (existing) {
          try { unmountNode(existing); } finally { existing.remove(); }
          existingMap.delete(childNode.id);
        }
        keptElements.add(el);
      }
      resultElements.push(el);
    }

    // Unmount and remove children no longer in spec
    for (const [, childEl] of existingMap.entries()) {
      if (!keptElements.has(childEl)) {
        try { unmountNode(childEl); } finally { childEl.remove(); }
      }
    }

    // Reorder children to match spec
    for (let i = 0; i < resultElements.length; i++) {
      const expected = resultElements[i];
      const current = containerElement.children[i];
      if (current !== expected) {
        containerElement.insertBefore(expected, current || null);
      }
    }
  }

  function findNodeElement(id) {
    if (getNodeElementId(target.firstElementChild) === id) return target.firstElementChild;
    return Array.from(target.querySelectorAll('[data-satsuki-id], [data-satsuki-wrapper-id]'))
      .find((element) => getNodeElementId(element) === id) ?? null;
  }

  function captureInteraction(preserve) {
    const doc = target.ownerDocument || globalThis.document;
    const active = doc?.activeElement;
    const focusId = preserve && target.contains(active) && active?.dataset?.satsukiId;
    const selection = focusId && typeof active?.selectionStart === 'number'
      ? [active.selectionStart, active.selectionEnd]
      : null;
    const scroll = [];
    if (preserve) {
      scroll.push({ element: target, id: null, type: null, top: target.scrollTop, left: target.scrollLeft });
      for (const element of target.querySelectorAll('[data-satsuki-id], [data-satsuki-wrapper-id]')) {
        scroll.push({
          element,
          id: getNodeElementId(element),
          type: getNodeElementType(element),
          top: element.scrollTop,
          left: element.scrollLeft,
        });
      }
    }
    return { active, focusId, selection, scroll };
  }

  function restoreInteraction(snapshot) {
    const doc = target.ownerDocument || globalThis.document;
    if (snapshot.focusId) {
      const next = Array.from(target.querySelectorAll('[data-satsuki-id]'))
        .find((element) => element.dataset.satsukiId === snapshot.focusId);
      if (next) {
        if (doc?.activeElement !== next && typeof next.focus === 'function') next.focus();
        if (snapshot.selection && typeof next.setSelectionRange === 'function' && typeof next.selectionStart === 'number') {
          try { next.setSelectionRange(...snapshot.selection); } catch { /* Selection is unsupported for this control type. */ }
        }
      }
    }
    // Focusing a retained control can scroll its ancestors. Restore captured scroll
    // positions after focus/selection so reconciliation itself never moves the view.
    for (const item of snapshot.scroll) {
      const element = item.id == null ? target : findNodeElement(item.id);
      if (element && (item.id == null || getNodeElementType(element) === item.type)) {
        element.scrollTop = item.top;
        element.scrollLeft = item.left;
      }
    }
  }

  function cleanupCreated(elements) {
    const errors = [];
    for (const element of Array.from(elements).reverse()) {
      if (!element._satsukiUnmounted) {
        try { unmountNode(element); } catch (error) { errors.push(error); }
      }
    }
    return errors;
  }

  function rollbackUpdated(updated) {
    const errors = [];
    for (const [element, checkpoint] of Array.from(updated.entries()).reverse()) {
      try { element._satsukiLifecycle?.rollback(checkpoint); } catch (error) { errors.push(error); }
    }
    return errors;
  }

  function applySpec(spec, preserve) {
    const currentRoot = target.firstElementChild;
    let rootElement;

    if (preserve && currentRoot && !currentRoot._satsukiUnmounted
        && getNodeElementId(currentRoot) === spec.root.id && getNodeElementType(currentRoot) === spec.root.type
        && typeof catalog.get(spec.root.type)?.update === 'function') {
      const adapter = catalog.get(spec.root.type);
      const elementContext = currentRoot._satsukiContext ?? context;
      trackUpdate(currentRoot);
      adapter.update(currentRoot, spec.root, elementContext, createChildVisitor(currentRoot._satsukiLifecycle, elementContext));
      currentRoot._satsukiNode = spec.root;
      applyShowIf(currentRoot, spec.root);
      if (adapter.isContainer) {
        const containerEl = typeof adapter.getChildrenContainer === 'function' ? adapter.getChildrenContainer(currentRoot) : currentRoot;
        reconcileChildren(containerEl, spec.root.children ?? [], currentRoot);
      }
      rootElement = currentRoot;
    } else {
      rootElement = mountNode(spec.root);
      if (currentRoot && getNodeElementType(currentRoot)) unmountNode(currentRoot);
      target.replaceChildren(rootElement);
    }
    return rootElement;
  }

  function restorePreviousSceneInPlace(previousSpec) {
    const recoveryCommit = { created: new Set(), updated: new Map() };
    const outerCommit = activeCommit;
    activeCommit = recoveryCommit;
    try {
      return applySpec(previousSpec, true);
    } catch (error) {
      const cleanupErrors = [
        ...rollbackUpdated(recoveryCommit.updated),
        ...cleanupCreated(recoveryCommit.created),
      ];
      if (cleanupErrors.length > 0) error.cleanupErrors = cleanupErrors;
      throw error;
    } finally {
      activeCommit = outerCommit;
    }
  }

  function restorePreviousScene(previousSpec, inputSnapshot) {
    const errors = [];
    const currentRoot = target.firstElementChild;
    if (currentRoot && getNodeElementType(currentRoot)) {
      try { unmountNode(currentRoot); } catch (error) { errors.push(error); }
    }
    target.replaceChildren();
    inputValues.clear();
    for (const [key, value] of inputSnapshot) inputValues.set(key, value);
    boundInputIds.clear();
    if (previousSpec) {
      const recoveryCommit = { created: new Set(), updated: new Map() };
      const outerCommit = activeCommit;
      activeCommit = recoveryCommit;
      try {
        target.replaceChildren(mountNode(previousSpec.root));
      } catch (error) {
        errors.push(error, ...cleanupCreated(recoveryCommit.created));
        target.replaceChildren();
      } finally {
        activeCommit = outerCommit;
      }
    }
    if (errors.length > 0) {
      const error = errors[0];
      if (errors.length > 1) error.cleanupErrors = errors.slice(1);
      throw error;
    }
  }

  function commit(spec, preserve) {
    if (destroyed) throw new Error('renderer has been destroyed');
    const validation = validateSpec(spec, context);
    if (!validation.valid) {
      const error = new TypeError(`Invalid Satsuki spec: ${validation.errors.join('; ')}`);
      error.errors = validation.errors;
      throw error;
    }

    const previousSpec = committedSpec ? structuredClone(committedSpec) : null;
    const interaction = captureInteraction(preserve || Boolean(previousSpec));

    if (preserve || previousSpec) rememberInputs();
    const inputSnapshot = new Map(inputValues);
    if (!preserve) inputValues.clear();
    boundInputIds.clear();

    const commitScope = { created: new Set(), updated: new Map() };
    activeCommit = commitScope;
    try {
      const rootElement = applySpec(spec, preserve);

      if (preserve) restoreInteraction(interaction);
      committedSpec = structuredClone(spec);
      return rootElement;
    } catch (error) {
      const cleanupErrors = [
        ...rollbackUpdated(commitScope.updated),
        ...cleanupCreated(commitScope.created),
      ];
      if (cleanupErrors.length > 0) error.cleanupErrors = cleanupErrors;
      if (previousSpec) {
        inputValues.clear();
        for (const [key, value] of inputSnapshot) inputValues.set(key, value);
        boundInputIds.clear();
        try { restorePreviousSceneInPlace(previousSpec); }
        catch (inPlaceError) {
          try { restorePreviousScene(previousSpec, inputSnapshot); }
          catch (rollbackError) {
            inPlaceError.rollbackError = rollbackError;
            error.rollbackError = inPlaceError;
          }
        }
        restoreInteraction(interaction);
      } else {
        inputValues.clear();
        for (const [key, value] of inputSnapshot) inputValues.set(key, value);
        boundInputIds.clear();
      }
      throw error;
    } finally {
      activeCommit = null;
    }
  }

  return {
    render(spec) { return commit(spec, false); },
    update(spec) { return commit(spec, true); },
    updateTransaction(spec, { localDefaults = {}, localRemovals = [] } = {}) {
      if (destroyed) throw new Error('renderer has been destroyed');
      const hadLocal = Object.hasOwn(context.state, 'uiLocal');
      const previousLocal = context.state.uiLocal;
      const local = structuredClone(previousLocal ?? {});
      for (const [path, value] of Object.entries(localDefaults)) {
        const parts = path.split('.');
        if (parts.length !== 2 || parts[0] !== 'uiLocal' || !parts[1] || ['__proto__', 'prototype', 'constructor'].includes(parts[1])) {
          throw new TypeError(`Invalid local default path: ${path}`);
        }
        if (!Object.hasOwn(local, parts[1])) local[parts[1]] = structuredClone(value);
      }
      for (const path of localRemovals) {
        const parts = path.split('.');
        if (parts.length !== 2 || parts[0] !== 'uiLocal' || !parts[1]) throw new TypeError(`Invalid local removal path: ${path}`);
        delete local[parts[1]];
      }
      const changesLocal = Object.keys(localDefaults).length > 0 || localRemovals.length > 0;
      const validation = validateSpec(spec, { ...context, state: changesLocal ? { ...context.state, uiLocal: local } : context.state });
      if (!validation.valid) throw new TypeError(`Invalid Satsuki transaction: ${validation.errors.join('; ')}`);
      const previousSpec = committedSpec;
      if (changesLocal) context.state.uiLocal = local;
      try {
        const element = commit(spec, true);
        return { element, stateChanged: changesLocal };
      } catch (error) {
        if (hadLocal) context.state.uiLocal = previousLocal;
        else delete context.state.uiLocal;
        if (previousSpec) {
          try { commit(previousSpec, true); }
          catch (rollbackError) { error.rollbackError = rollbackError; }
        }
        throw error;
      }
    },
    getState() { return context.state; },
    setState(patchOrKey, val) {
      if (destroyed) throw new Error('renderer has been destroyed');
      if (typeof patchOrKey === 'string') {
        setPath(context.state, patchOrKey, val);
        context.notifyKey(patchOrKey, val);
      } else if (isPlainStatePatch(patchOrKey)) {
        Object.assign(context.state, patchOrKey);
        for (const [k, v] of Object.entries(patchOrKey)) {
          context.notifyKey(k, v);
        }
      } else throw new TypeError('renderer state patch must be a plain object or a path string');
    },
    deleteState(path) {
      if (destroyed) throw new Error('renderer has been destroyed');
      const deleted = deletePath(context.state, path);
      if (deleted) context.notifyKey(path, undefined);
      return deleted;
    },
    notifyState(key, value) {
      if (destroyed) throw new Error('renderer has been destroyed');
      context.notifyKey(key, value);
    },
    catalog,
    destroy() {
      let teardownError = null;
      if (!destroyed) {
        const currentRoot = target.firstElementChild;
        if (currentRoot) {
          try { unmountNode(currentRoot); } catch (error) { teardownError = error; }
        }
        target.replaceChildren();
      }
      keySubscribers.clear();
      inputValues.clear();
      boundInputIds.clear();
      destroyed = true;
      if (teardownError) throw teardownError;
    },
  };
}
