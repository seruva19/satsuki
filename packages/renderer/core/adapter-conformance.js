import { SATSUKI_EVENT_PAYLOAD_SCHEMA } from '@satsuki/ir/contracts/events.js';
import { ComponentCatalog } from './catalog.js';
import { createRenderer } from './renderer.js';
import { validateSpec } from './schema.js';

export const ADAPTER_CONFORMANCE_VERSION = 'satsuki-adapter-conformance/1';

const eventDescriptor = () => ({
  event: 'activate',
  payloadType: structuredClone(SATSUKI_EVENT_PAYLOAD_SCHEMA),
});

const descriptor = ({ properties = {}, bindings = {}, events = {}, children = 'none' } = {}) => ({
  version: 1,
  description: 'Adapter conformance fixture',
  generation: false,
  lowering: 'identity',
  properties,
  children,
  bindings,
  events,
  repeat: false,
});

function invariant(value, message) {
  if (!value) throw new Error(message);
}

function expectThrow(callback, pattern, message) {
  let error;
  try { callback(); } catch (caught) { error = caught; }
  invariant(error, message);
  if (pattern) invariant(pattern.test(String(error.message)), `${message}: ${error.message}`);
  return error;
}

function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freeze(child);
    Object.freeze(value);
  }
  return value;
}

function createTarget(document, suppliedTarget) {
  const target = suppliedTarget ?? document.createElement('div');
  if (!target || target.ownerDocument !== document || typeof target.replaceChildren !== 'function') {
    throw new TypeError('target must be an element owned by document');
  }
  target.replaceChildren();
  return target;
}

/**
 * Exercises the renderer contract used by third-party adapters. The harness is
 * intentionally independent of @satsuki/components and model-generated plans.
 */
export function runAdapterConformance({ document = globalThis.document, target } = {}) {
  if (!document || typeof document.createElement !== 'function') {
    throw new TypeError('runAdapterConformance requires a DOM document');
  }

  const checks = [];
  const run = (name, callback) => {
    const fixtureTarget = createTarget(document, target);
    try {
      callback(fixtureTarget);
      checks.push(freeze({ name, passed: true }));
    } catch (error) {
      checks.push(freeze({ name, passed: false, error: String(error?.message ?? error) }));
    } finally {
      fixtureTarget.replaceChildren();
    }
  };

  run('lifecycle-cleanup-and-post-destroy', (fixtureTarget) => {
    const catalog = new ComponentCatalog({ catalogId: 'adapter-conformance-lifecycle' });
    let events = 0;
    let subscriptions = 0;
    let cleanups = 0;
    let unmounts = 0;
    catalog.register('probe', {
      properties: ['text'],
      mount(node, context) {
        const element = context.document.createElement('button');
        element.dataset.satsukiId = node.id;
        element.textContent = node.text;
        context.listen(element, 'probe', () => { events += 1; });
        context.subscribeKey('signal', () => { subscriptions += 1; });
        context.onCleanup(() => { cleanups += 1; });
        return element;
      },
      update(element, node) { element.textContent = node.text; },
      unmount() { unmounts += 1; },
    });
    const renderer = createRenderer(fixtureTarget, { catalog, state: { signal: 0 } });
    renderer.render({ version: '1', root: { id: 'probe', type: 'probe', text: 'one' } });
    const element = fixtureTarget.firstElementChild;
    renderer.update({ version: '1', root: { id: 'probe', type: 'probe', text: 'two' } });
    invariant(element === fixtureTarget.firstElementChild && element.textContent === 'two', 'update must retain and update the mounted element');
    element.dispatchEvent(new document.defaultView.Event('probe'));
    renderer.setState('signal', 1);
    invariant(events === 1 && subscriptions === 1, 'mounted listener and subscription must each fire once');
    renderer.destroy();
    element.dispatchEvent(new document.defaultView.Event('probe'));
    invariant(events === 1 && subscriptions === 1, 'destroy must detach listener and subscription');
    invariant(cleanups === 1 && unmounts === 1, 'destroy must run cleanup and unmount exactly once');
    expectThrow(() => renderer.setState('signal', 2), /destroyed/, 'state mutation after destroy must fail');
    expectThrow(() => renderer.render({ version: '1', root: { id: 'late', type: 'probe', text: 'late' } }), /destroyed/, 'render after destroy must fail');
    renderer.destroy();
    invariant(cleanups === 1 && unmounts === 1, 'destroy must be idempotent');
  });

  run('exception-rollback-and-cleanup', (fixtureTarget) => {
    const catalog = new ComponentCatalog({ catalogId: 'adapter-conformance-rollback' });
    let leakedEvents = 0;
    let leakedSubscriptions = 0;
    let failedMountElement;
    catalog.register('fault-probe', {
      properties: ['text', 'failMount', 'failUpdate'],
      mount(node, context) {
        const element = context.document.createElement('span');
        failedMountElement = element;
        element.dataset.satsukiId = node.id;
        element.textContent = node.text;
        context.listen(element, 'leak', () => { leakedEvents += 1; });
        context.subscribeKey('signal', () => { leakedSubscriptions += 1; });
        if (node.failMount) throw new Error('fixture mount failure');
        return element;
      },
      update(element, node, context) {
        element.textContent = node.text;
        if (node.failUpdate) {
          context.listen(element, 'leak-update', () => { leakedEvents += 10; });
          context.subscribeKey('signal', () => { leakedSubscriptions += 10; });
          throw new Error('fixture update failure');
        }
      },
    });
    const renderer = createRenderer(fixtureTarget, { catalog, state: { signal: 0 } });
    const stable = { version: '1', root: { id: 'probe', type: 'fault-probe', text: 'stable' } };
    renderer.render(stable);
    const stableElement = fixtureTarget.firstElementChild;
    expectThrow(() => renderer.update({ version: '1', root: { ...stable.root, text: 'partial', failUpdate: true } }), /fixture update failure/, 'throwing update must fail the transaction');
    invariant(fixtureTarget.firstElementChild === stableElement && stableElement.textContent === 'stable', 'throwing update must restore the prior scene in place');
    stableElement.dispatchEvent(new document.defaultView.Event('leak-update'));
    renderer.setState('signal', 1);
    invariant(leakedEvents === 0 && leakedSubscriptions === 1, 'failed update resources must be rolled back');
    expectThrow(() => renderer.update({ version: '1', root: { id: 'replacement', type: 'fault-probe', text: 'bad', failMount: true } }), /fixture mount failure/, 'throwing mount must fail the transaction');
    failedMountElement.dispatchEvent(new document.defaultView.Event('leak'));
    renderer.setState('signal', 2);
    invariant(leakedEvents === 0 && leakedSubscriptions === 2, 'failed mount resources must be disposed while the restored mount remains live');
    invariant(fixtureTarget.firstElementChild.textContent === 'stable', 'throwing mount must retain the prior scene');
    renderer.destroy();
  });

  run('unmount-exception-containment', (fixtureTarget) => {
    const catalog = new ComponentCatalog({ catalogId: 'adapter-conformance-unmount' });
    let events = 0;
    let subscriptions = 0;
    let cleanups = 0;
    catalog.register('unmount-fault', {
      properties: [],
      mount(node, context) {
        const element = context.document.createElement('span');
        element.dataset.satsukiId = node.id;
        context.listen(element, 'probe', () => { events += 1; });
        context.subscribeKey('signal', () => { subscriptions += 1; });
        context.onCleanup(() => { cleanups += 1; });
        return element;
      },
      unmount() { throw new Error('fixture unmount failure'); },
    });
    const renderer = createRenderer(fixtureTarget, { catalog, state: { signal: 0 } });
    renderer.render({ version: '1', root: { id: 'fault', type: 'unmount-fault' } });
    const element = fixtureTarget.firstElementChild;
    expectThrow(() => renderer.destroy(), /fixture unmount failure/, 'throwing unmount must surface its failure');
    element.dispatchEvent(new document.defaultView.Event('probe'));
    invariant(events === 0 && subscriptions === 0 && cleanups === 1, 'throwing unmount must still dispose all owned resources');
    invariant(fixtureTarget.childElementCount === 0, 'throwing unmount must not leave mounted DOM after destroy');
    expectThrow(() => renderer.notifyState('signal', 1), /destroyed/, 'renderer must remain destroyed after an unmount failure');
    renderer.destroy();
  });

  run('resource-policy-before-adapter', (fixtureTarget) => {
    const catalog = new ComponentCatalog({ catalogId: 'adapter-conformance-resource' });
    let mounts = 0;
    catalog.register('resource-probe', {
      properties: ['src'],
      mount(node, context) {
        mounts += 1;
        const element = context.document.createElement('img');
        element.dataset.satsukiId = node.id;
        element.src = node.src;
        return element;
      },
    }, descriptor({ properties: { src: { type: 'string', required: true, format: 'resource-url' } } }));
    const renderer = createRenderer(fixtureTarget, {
      catalog,
      resourcePolicy: { baseUrl: 'https://app.test/', allowedOrigins: ['https://app.test'] },
    });
    const scene = (src) => ({ version: '1', root: { id: 'resource', type: 'resource-probe', src } });
    expectThrow(() => renderer.render(scene('https://evil.test/tracker.png')), /resource policy/, 'cross-origin resource must be rejected');
    expectThrow(() => renderer.render(scene('javascript:alert(1)')), /unsafe resource URL|resource policy/, 'active resource URL must be rejected');
    invariant(mounts === 0, 'rejected resource must not reach adapter mount');
    renderer.render(scene('/safe.png'));
    invariant(mounts === 1, 'same-origin resource must reach adapter mount');
    renderer.destroy();
  });

  run('typed-event-isolation-and-authorization', (fixtureTarget) => {
    const catalog = new ComponentCatalog({ catalogId: 'adapter-conformance-events' });
    const componentEvent = eventDescriptor();
    let received;
    let trusted;
    catalog.register('event-probe', {
      properties: ['action'],
      mount(node, context) {
        const element = context.document.createElement('button');
        element.dataset.satsukiId = node.id;
        context.listen(element, 'click', () => context.dispatchAction(node, 'action', { event: 'activate', value: 'safe' }));
        return element;
      },
    }, descriptor({ properties: { action: { type: 'string', required: true } }, events: { action: componentEvent } }));
    const state = { privateState: 'host' };
    const data = { privateData: 'host' };
    const renderer = createRenderer(fixtureTarget, {
      catalog,
      state,
      data,
      actions: { allowed(payload, context) { received = payload; trusted = context; } },
      actionDescriptors: { allowed: eventDescriptor() },
    });
    expectThrow(() => renderer.render({ version: '1', root: { id: 'event', type: 'event-probe', action: 'missing' } }), /unknown action/, 'undeclared action must be rejected before mount');
    renderer.render({ version: '1', root: { id: 'event', type: 'event-probe', action: 'allowed' } });
    fixtureTarget.firstElementChild.click();
    invariant(received?.version === 'satsuki-event/1' && received.value === 'safe', 'adapter must emit the typed event ABI');
    invariant(Object.isFrozen(received) && Object.isFrozen(received.source), 'typed payload must be recursively frozen');
    invariant(!Object.hasOwn(received, 'state') && !Object.hasOwn(received, 'data') && !Object.hasOwn(received, 'node'), 'typed payload must not expose host context');
    invariant(trusted?.state === state && trusted?.data === data && Object.isFrozen(trusted), 'trusted host context must be separate and frozen');
    renderer.destroy();
  });

  run('scoped-context-and-binding-authorization', (fixtureTarget) => {
    const catalog = new ComponentCatalog({ catalogId: 'adapter-conformance-scope' });
    let observed;
    catalog.register('scope', {
      properties: ['children'],
      isContainer: true,
      mount(node, context, visitChild) {
        const element = context.document.createElement('section');
        element.dataset.satsukiId = node.id;
        const childContext = { ...context, data: { visible: context.data.visible }, state: { editable: context.state.editable } };
        for (const child of node.children ?? []) element.append(visitChild(child, childContext));
        return element;
      },
      update() {},
    }, descriptor({ children: 'ordered' }));
    catalog.register('reader', {
      properties: ['read', 'write'],
      mount(node, context) {
        observed = { data: context.data, state: context.state };
        const element = context.document.createElement('span');
        element.dataset.satsukiId = node.id;
        return element;
      },
    }, descriptor({
      properties: {
        read: { type: 'string', required: true, format: 'path' },
        write: { type: 'string', required: true, format: 'path' },
      },
      bindings: {
        read: { valueProperty: null, type: 'string', direction: 'read' },
        write: { valueProperty: null, type: 'string', direction: 'readWrite' },
      },
    }));
    const capabilities = catalog.snapshot({
      bindings: [
        { path: 'visible', namespace: 'data', type: 'string', writable: false },
        { path: 'editable', namespace: 'host', type: 'string', writable: true },
        { path: 'readonly', namespace: 'host', type: 'string', writable: false },
      ],
      actions: {},
    });
    const leaf = (read = 'visible', write = 'editable') => ({ version: '1', root: { id: 'reader', type: 'reader', read, write } });
    const validationContext = { capabilities, catalog, data: { visible: 'yes', secret: 'no' }, state: { editable: 'yes', readonly: 'no' } };
    invariant(validateSpec(leaf(), validationContext).valid, 'declared scoped bindings must validate');
    invariant(!validateSpec(leaf('secret'), validationContext).valid, 'undeclared data binding must be rejected');
    invariant(!validateSpec(leaf('visible', 'readonly'), validationContext).valid, 'read-only state binding must not satisfy readWrite');
    const renderer = createRenderer(fixtureTarget, { catalog, data: { visible: 'yes', secret: 'root-secret' }, state: { editable: 'yes', secret: 'root-secret' } });
    renderer.render({ version: '1', root: { id: 'scope', type: 'scope', children: [leaf().root] } });
    invariant(observed.data.visible === 'yes' && observed.state.editable === 'yes', 'child adapter must receive the supplied scoped context');
    invariant(!Object.hasOwn(observed.data, 'secret') && !Object.hasOwn(observed.state, 'secret'), 'scoped child context must not regain root-only values');
    renderer.destroy();
  });

  run('limits-before-adapter', (fixtureTarget) => {
    const catalog = new ComponentCatalog({
      catalogId: 'adapter-conformance-limits',
      limits: { maxDepth: 2, maxNodes: 2, maxOperations: 1, maxRepeat: 1, maxStringLength: 8, maxResponseBytes: 128 },
    });
    let mounts = 0;
    catalog.register('limit-probe', {
      properties: ['text', 'children'],
      isContainer: true,
      mount(node, context, visitChild) {
        mounts += 1;
        const element = context.document.createElement('div');
        element.dataset.satsukiId = node.id;
        for (const child of node.children ?? []) element.append(visitChild(child));
        return element;
      },
      update() {},
    }, descriptor({ properties: { text: { type: 'string', required: false } }, children: 'ordered' }));
    const renderer = createRenderer(fixtureTarget, { catalog });
    expectThrow(() => renderer.render({ version: '1', root: { id: 'root', type: 'limit-probe', text: '123456789' } }), /maximum string length/, 'oversized string must be rejected');
    expectThrow(() => renderer.render({ version: '1', root: { id: 'root', type: 'limit-probe', children: [
      { id: 'one', type: 'limit-probe', children: [] },
      { id: 'two', type: 'limit-probe', children: [] },
    ] } }), /maximum of 2 nodes/, 'oversized tree must be rejected');
    invariant(mounts === 0, 'limit violations must be rejected before adapter execution');
    renderer.destroy();
  });

  const failed = checks.filter((check) => !check.passed);
  return freeze({
    version: ADAPTER_CONFORMANCE_VERSION,
    passed: failed.length === 0,
    checks,
    failures: failed.map(({ name, error }) => ({ name, error })),
  });
}

export function assertAdapterConformance(options) {
  const report = runAdapterConformance(options);
  if (!report.passed) {
    const error = new Error(`Adapter conformance failed: ${report.failures.map((failure) => `${failure.name}: ${failure.error}`).join('; ')}`);
    error.name = 'AdapterConformanceError';
    error.report = report;
    throw error;
  }
  return report;
}
