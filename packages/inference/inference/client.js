import { createModelResolver } from './model-request.js';
import { createGenerationReceipt, validateGenerationIdentity, validateGenerationMetrics, validateLoadedIdentity } from './model-identity.js';
import { assertJsonData } from '@satsuki/ir/contracts/capabilities.js';
import { validateWorkerErrorMessage } from './worker-failure-receipt.js';

const DEFAULT_LOAD_TIMEOUT = 15 * 60_000;
const DEFAULT_GENERATION_TIMEOUT = 5 * 60_000;
const DEFAULT_INPUT_BYTES = 262_144;

/**
 * @param {{modelRegistry: Array<{key: string, repo?: string, dtype?: string, device?: string, aliasFor?: string, local?: boolean, localBaseUrl?: string, networkPolicy?: string, webgpuRequiredFeatures?: string[], [key: string]: unknown}>, defaultModelKey?: string, onProgress?: (progress: any) => void, onToken?: (token: string) => void, loadTimeoutMs?: number, generationTimeoutMs?: number, maxInputBytes?: number, workerFactory?: () => Worker, lifecycleTarget?: EventTarget | null}} options
 */
export function createInferenceClient({ modelRegistry, defaultModelKey, onProgress = () => {}, onToken = () => {}, loadTimeoutMs = DEFAULT_LOAD_TIMEOUT, generationTimeoutMs = DEFAULT_GENERATION_TIMEOUT, maxInputBytes = DEFAULT_INPUT_BYTES, workerFactory = () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module', name: 'satsuki-inference' }), lifecycleTarget = globalThis } = {}) {
  if (!Number.isSafeInteger(maxInputBytes) || maxInputBytes < 1) throw new RangeError('maxInputBytes must be a positive safe integer');
  const resolveModelRequest = createModelResolver(modelRegistry, defaultModelKey);
  let worker;
  let sequence = 0;
  let loaded = null;
  let loadMs = null;
  let operation = null;
  let activeGenerateId = null;
  const pending = new Map();
  let disposed = false;

  function rejectAll(error) {
    for (const request of pending.values()) { clearTimeout(request.timer); request.reject(error); }
    pending.clear();
    activeGenerateId = null;
  }

  function ensureWorker() {
    if (disposed) throw new Error('Inference client is disposed');
    if (worker) return worker;
    worker = workerFactory();
    const ownedWorker = worker;
    ownedWorker.addEventListener('message', ({ data }) => {
      if (disposed || worker !== ownedWorker) return;
      if (data.type === 'progress') { try { onProgress(data.progress); } catch {} return; }
      if (data.type === 'token') {
        if (data.id === activeGenerateId) {
          try { onToken(data.delta); } catch {}
        }
        return;
      }
      const request = pending.get(data.id);
      if (!request) return;
      if (data.type === 'error') {
        clearTimeout(request.timer); pending.delete(data.id);
        const ownsActiveGeneration = data.id === activeGenerateId;
        if (ownsActiveGeneration) activeGenerateId = null;
        if (request.expect !== 'result' || ownsActiveGeneration || activeGenerateId == null) operation = null;
        try {
          // Old workers did not version their error messages. Preserve that
          // wire compatibility, but validate every current receipt fail-closed.
          if (data.error?.version == null) {
            const error = new Error(data.error?.message ?? 'Inference worker failed');
            error.name = data.error?.name ?? 'Error';
            request.reject(error);
          } else {
            if (request.expect !== 'result') throw new Error('Unexpected versioned generation error for a non-generation request');
            const checked = validateWorkerErrorMessage(data.error, loaded?.outputProtocol, request.diagnosticsMode ?? 'redacted');
            const error = checked.name === 'AbortError'
              ? new DOMException(checked.message, checked.name)
              : new Error(checked.message);
            Object.defineProperty(error, 'workerFailureReceipt', { value: checked.failureReceipt, enumerable: true });
            Object.defineProperty(error, 'decoderDiagnostic', { value: checked.decoderDiagnostic, enumerable: true });
            Object.defineProperty(error, 'code', { value: checked.code, enumerable: true });
            request.reject(error);
          }
        } catch (validationError) {
          request.reject(validationError);
        }
      } else if (data.type === request.expect) {
        clearTimeout(request.timer); pending.delete(data.id);
        const ownsActiveGeneration = data.id === activeGenerateId;
        if (ownsActiveGeneration) activeGenerateId = null;
        if (request.expect !== 'result' || ownsActiveGeneration || activeGenerateId == null) operation = null;
        request.resolve(data);
      }
    });
    ownedWorker.addEventListener('error', (event) => {
      if (disposed || worker !== ownedWorker) return;
      rejectAll(event.error ?? new Error(event.message || 'Inference worker failed'));
      ownedWorker.terminate(); worker = null; loaded = null; loadMs = null; operation = null; activeGenerateId = null;
    });
    return worker;
  }

  function request(type, payload, expect, timeoutMs, metadata = {}) {
    if (operation) return Promise.reject(new Error(`Cannot ${type} while ${operation} is in progress`));
    const id = ++sequence;
    if (type === 'generate') activeGenerateId = id;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const error = new Error(`${type} timed out after ${timeoutMs}ms`);
        worker?.terminate(); worker = null; loaded = null; loadMs = null; operation = null; activeGenerateId = null;
        rejectAll(error);
      }, timeoutMs);
      pending.set(id, { resolve, reject, timer, expect, ...metadata });
      operation = type;
      try { ensureWorker().postMessage({ type, id, ...payload }); }
      catch (error) {
        clearTimeout(timer); pending.delete(id);
        if (id === activeGenerateId) activeGenerateId = null;
        operation = null;
        reject(error);
      }
    });
  }

  async function load(modelKey = defaultModelKey) {
    if (disposed) throw new Error('Inference client is disposed');
    const modelRequest = resolveModelRequest(modelKey);
    if (operation) throw new Error(`Cannot load while ${operation} is in progress`);
    if (loaded?.requestedKey === modelRequest.requestedKey) return { model: loaded, loadMs };
    loaded = null; loadMs = null;
    const result = await request('load', { modelRequest }, 'loaded', loadTimeoutMs);
    loaded = validateLoadedIdentity(modelRequest, result.identity);
    loadMs = result.loadMs;
    return { model: loaded, loadMs };
  }

  /** @param {any[]} messages @param {{maxNewTokens?: number, uiConstraints?: any, outputProtocol?: string}} options */
  async function generate(messages, { maxNewTokens = 768, uiConstraints, outputProtocol, diagnostics = 'redacted' } = {}) {
    if (disposed) throw new Error('Inference client is disposed');
    if (!loaded) throw new Error('Load a model before generating');
    if (!Array.isArray(messages) || messages.length === 0) throw new TypeError('messages must be a non-empty array');
    try { assertJsonData(messages, 'messages'); assertJsonData(uiConstraints ?? null, 'uiConstraints'); }
    catch (error) { throw new TypeError(`Invalid generation input: ${error.message}`); }
    if (messages.some((message) => !message || typeof message !== 'object' || Array.isArray(message)
      || !['system', 'user', 'assistant'].includes(message.role) || typeof message.content !== 'string')) {
      throw new TypeError('messages must contain only system, user, or assistant string messages');
    }
    const selectedProtocol = loaded.outputProtocol;
    if (outputProtocol != null && (typeof outputProtocol !== 'string' || outputProtocol !== selectedProtocol.format)) {
      throw new Error(`Requested output protocol ${String(outputProtocol)} does not match loaded model protocol ${selectedProtocol.format}`);
    }
    const inputBytes = new TextEncoder().encode(JSON.stringify({ messages, uiConstraints, outputProtocol: selectedProtocol })).byteLength;
    if (inputBytes > maxInputBytes) throw new RangeError(`generation input exceeds ${maxInputBytes} bytes`);
    if (!Number.isInteger(maxNewTokens) || maxNewTokens < 1 || maxNewTokens > 4096) {
      throw new RangeError('maxNewTokens must be an integer from 1 to 4096');
    }
    if (!['redacted', 'local-full'].includes(diagnostics)) throw new TypeError('diagnostics must be redacted or local-full');
    const config = loaded;
    const measuredLoadMs = loadMs;
    const result = await request('generate', { messages, options: { maxNewTokens, uiConstraints, outputProtocol: selectedProtocol, diagnostics } }, 'result', generationTimeoutMs, { diagnosticsMode: diagnostics });
    validateGenerationIdentity(config, result.identity);
    const generationMetrics = validateGenerationMetrics(config, result.metrics);
    return { text: result.text, metrics: { loadMs: measuredLoadMs, ...generationMetrics, repo: config.repo, revision: config.revision, dtype: config.dtype, device: config.device, receipt: createGenerationReceipt(config) } };
  }

  function interruptGeneration() {
    if (operation !== 'generate' && activeGenerateId == null) return false;
    const reqId = activeGenerateId;
    if (reqId != null) {
      const req = pending.get(reqId);
      // Current workers acknowledge cancellation with a validated partial
      // receipt. Legacy workers remain bounded by the generation timeout.
    }
    activeGenerateId = null;
    operation = null;
    worker?.postMessage({ type: 'cancel', id: reqId });
    return true;
  }

  function cancel() {
    activeGenerateId = null;
    if (worker) worker.terminate();
    worker = null; loaded = null; loadMs = null; operation = null;
    rejectAll(new DOMException('Inference cancelled and model unloaded', 'AbortError'));
  }

  async function dispose() {
    if (disposed) return;
    lifecycleTarget?.removeEventListener?.('pagehide', handlePageHide);
    if (!worker) { disposed = true; return; }
    if (operation) { cancel(); disposed = true; return; }
    try { await request('dispose', {}, 'disposed', 30_000); }
    finally { if (worker) worker.terminate(); worker = null; loaded = null; loadMs = null; operation = null; activeGenerateId = null; disposed = true; }
  }

  function handlePageHide() { cancel(); }
  lifecycleTarget?.addEventListener?.('pagehide', handlePageHide, { once: false });

  function getLoadedIdentity() { return loaded; }
  function getLoadedProtocol() { return loaded?.outputProtocol ?? null; }

  return { load, generate, cancel, dispose, interruptGeneration, getLoadedIdentity, getLoadedProtocol };
}
