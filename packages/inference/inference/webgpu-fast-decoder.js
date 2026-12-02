import {
  buildActiveExtraVocabIds,
  buildKvCropOnnxBytes,
  cropCpuKvMap,
  createHybridSpeculativeDrafter,
} from './speculative-helpers.js';

/**
 * Zero-allocation greedy argmax directly over logits buffer, skipping EOS IDs.
 * Supports Uint16Array IEEE-754 float16 bit representation (exact -0/+0 parity)
 * as well as Float16Array / Float32Array.
 */
export function argmaxFp16ExcludingEos(data, eosSet, startOffset = 0, length = data.length - startOffset) {
  let bestIdx = -1;

  if (data instanceof Uint16Array) {
    let bestKey = -Infinity;
    for (let i = 0; i < length; i += 1) {
      if (eosSet && eosSet.has(i)) continue;
      const u = data[startOffset + i];
      const abs = u & 0x7fff;
      if (abs > 0x7c00) continue;
      const key = abs === 0 ? 0 : (u & 0x8000 ? -abs : u);
      if (key > bestKey) {
        bestKey = key;
        bestIdx = i;
      }
    }
  } else {
    let bestVal = -Infinity;
    for (let i = 0; i < length; i += 1) {
      if (eosSet && eosSet.has(i)) continue;
      const v = data[startOffset + i];
      if (Number.isNaN(v)) continue;
      if (v > bestVal) {
        bestVal = v;
        bestIdx = i;
      }
    }
  }

  if (bestIdx >= 0) return bestIdx;
  for (let i = 0; i < length; i += 1) {
    if (!eosSet || !eosSet.has(i)) return i;
  }
  return 0;
}

/**
 * Returns true iff `prefixIds` is a strict non-empty token-for-token prefix of `fullIds`.
 */
export function isExactTokenPrefix(fullIds, prefixIds) {
  if (!prefixIds || prefixIds.length === 0 || prefixIds.length >= fullIds.length) {
    return false;
  }
  for (let i = 0; i < prefixIds.length; i += 1) {
    if (fullIds[i] !== prefixIds[i]) return false;
  }
  return true;
}

function findMatchedPrefix(tokenizer, fullText, marker, includeMarker, fullPromptIds) {
  if (!marker) return null;
  const idx = fullText.indexOf(marker);
  if (idx <= 0) return null;
  const endPos = includeMarker ? idx + marker.length : idx;
  const sliceStr = fullText.slice(0, endPos);
  if (!sliceStr) return null;
  const encoded = Array.from(
    tokenizer.encode(sliceStr, { add_special_tokens: false }),
    Number,
  );
  if (isExactTokenPrefix(fullPromptIds, encoded)) {
    return encoded;
  }
  if (encoded.length > 1) {
    const trimmed = encoded.slice(0, -1);
    if (isExactTokenPrefix(fullPromptIds, trimmed)) {
      return trimmed;
    }
  }
  return null;
}

function sceneProbeMatches(sceneProbePattern, text) {
  if (!sceneProbePattern) return false;
  if (sceneProbePattern instanceof RegExp) return sceneProbePattern.test(text);
  if (typeof sceneProbePattern === 'function') return sceneProbePattern(text) === true;
  return String(text).includes(String(sceneProbePattern));
}

/**
 * Extracts token-verified system and context prefix IDs from formatted chat messages.
 * Chat/scene markers are host-supplied; absent markers disable the corresponding cache probe.
 */
export function extractContextPrefixIds(
  tokenizer,
  messages,
  fullPromptIds,
  {
    enableThinking = false,
    systemEndMarker = null,
    sceneSplitMarker = null,
    sceneProbePattern = null,
  } = {},
) {
  let fullText = null;
  try {
    fullText = tokenizer.apply_chat_template(messages, {
      add_generation_prompt: true,
      enable_thinking: enableThinking,
      tokenize: false,
    });
  } catch {
    return { systemPrefixIds: null, contextPrefixIds: null };
  }
  if (typeof fullText !== 'string') {
    return { systemPrefixIds: null, contextPrefixIds: null };
  }

  const systemPrefixIds = findMatchedPrefix(tokenizer, fullText, systemEndMarker, true, fullPromptIds);
  const userContent = messages?.[1]?.content;
  const reqOffset = typeof userContent === 'string' && sceneSplitMarker
    ? userContent.indexOf(sceneSplitMarker)
    : -1;
  const contextPart = typeof userContent === 'string'
    ? (reqOffset > 0 ? userContent.slice(0, reqOffset) : userContent)
    : '';
  const hasSceneContext = sceneProbeMatches(sceneProbePattern, contextPart);
  const contextPrefixIds = hasSceneContext
    ? findMatchedPrefix(tokenizer, fullText, sceneSplitMarker, false, fullPromptIds)
    : null;
  return { systemPrefixIds, contextPrefixIds };
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1));
  return sorted[idx];
}

export function discoverKvLayout(session, modelConfig) {
  let maxLayer = -1;
  let kvHeads = modelConfig?.num_key_value_heads ?? 8;
  let headDim = modelConfig?.head_dim ?? 128;

  for (const name of session.inputNames ?? []) {
    const m = /^past_key_values\.(\d+)\.key$/.exec(name);
    if (m) {
      const idx = Number(m[1]);
      if (idx > maxLayer) maxLayer = idx;
    }
  }
  const metaList = Array.isArray(session.inputMetadata)
    ? session.inputMetadata
    : Object.values(session.inputMetadata ?? {});
  for (const meta of metaList) {
    if (meta?.name === 'past_key_values.0.key') {
      const shape = meta.shape ?? meta.dimensions;
      if (Array.isArray(shape) && shape.length === 4) {
        if (typeof shape[1] === 'number' && shape[1] > 0) kvHeads = shape[1];
        if (typeof shape[3] === 'number' && shape[3] > 0) headDim = shape[3];
      }
      break;
    }
  }
  const numLayers = maxLayer >= 0 ? maxLayer + 1 : (modelConfig?.num_hidden_layers ?? 28);
  return { numLayers, kvHeads, headDim };
}

function messageText(messages) {
  return Array.isArray(messages)
    ? messages.map((message) => (typeof message?.content === 'string' ? message.content : '')).join('\n')
    : '';
}

function isAbortSignalSet(abortSignal) {
  return abortSignal?.aborted === true;
}

class NeutralLineTracker {
  constructor({ tokenizer, eosIds = [], initialText = '', onLine = null } = {}) {
    this.tokenizer = tokenizer;
    this.eosSet = new Set((Array.isArray(eosIds) ? eosIds : [eosIds]).map(Number));
    this.ignoreIds = new Set([...this.eosSet, ...(tokenizer?.all_special_ids ?? []).map(Number)]);
    this.committedLines = [];
    this.carryText = initialText;
    this.pendingTokens = [];
    this.stoppedReason = null;
    this.onLine = onLine;
  }

  pushToken(rawTokenId) {
    if (this.stoppedReason) return true;
    const tokenId = Number(rawTokenId);
    if (this.eosSet.has(tokenId)) {
      this.stoppedReason = 'eos';
      return true;
    }
    if (this.ignoreIds.has(tokenId)) return false;
    this.pendingTokens.push(tokenId);
    const chunk = this.tokenizer.decode(this.pendingTokens, {
      skip_special_tokens: true,
      clean_up_tokenization_spaces: false,
    });
    const combined = this.carryText + chunk;
    if (combined.includes('\n') && !combined.endsWith('\uFFFD')) {
      const parts = combined.split('\n');
      for (let i = 0; i < parts.length - 1; i += 1) {
        this.committedLines.push(parts[i]);
        this.onLine?.(parts[i], this.committedLines.length, this.committedLines.join('\n'));
      }
      this.carryText = parts[parts.length - 1];
      this.pendingTokens = [];
    }
    return false;
  }

  getTextSoFar() {
    if (!this.pendingTokens.length) {
      return this.carryText
        ? [...this.committedLines, this.carryText].join('\n')
        : this.committedLines.join('\n');
    }
    const chunk = this.tokenizer.decode(this.pendingTokens, {
      skip_special_tokens: true,
      clean_up_tokenization_spaces: false,
    });
    return [...this.committedLines, this.carryText + chunk].join('\n');
  }
}

function createTracker(factory, args) {
  if (!factory) return new NeutralLineTracker(args);
  if (/^class\s/.test(Function.prototype.toString.call(factory))) {
    return new factory(args);
  }
  return factory(args);
}

function decodeTokenBatch(tokenizer, ids) {
  return tokenizer.decode(ids, {
    skip_special_tokens: true,
    clean_up_tokenization_spaces: false,
  });
}

function createIncrementalDeltaDecoder(tokenizer) {
  const pending = [];
  return {
    push(ids) {
      pending.push(...ids);
      if (!pending.length || typeof tokenizer?.decode !== 'function') return '';
      const decoded = decodeTokenBatch(tokenizer, pending);
      if (decoded.endsWith('\uFFFD')) return '';
      pending.length = 0;
      return decoded;
    },
    flush() {
      if (!pending.length || typeof tokenizer?.decode !== 'function') return '';
      const decoded = decodeTokenBatch(tokenizer, pending);
      pending.length = 0;
      return decoded;
    },
  };
}

/**
 * Direct ORT WebGPU decode loop with zero-copy FP16 argmax / GPU ArgMax support,
 * immutable-prefix KV-cache slots, and optional speculative verification.
 * Protocol-specific extraction, tracking, prefix, vocabulary, and drafting
 * behavior is injected through the options below.
 */
export function createFastWebGpuDecoder({
  model,
  tokenizer,
  TensorCtor,
  eosIds = [],
  enableThinking = false,
  systemEndMarker = null,
  sceneSplitMarker = null,
  sceneProbePattern = null,
  forcedPrefixIds = null,
  forcedPrefixText = null,
  resolveForcedPrefixIds = null,
  createLineTracker = null,
  finalizeText = null,
  systemPrompt = null,
  maxCachedSceneTokens = 1536,
  speculative = true,
  maxDraftTokens = 7,
  specMinConfidence = 0.55,
  specDrafter = null,
  speculativeEntries = [],
  matchRequestSlot = null,
  prepareSpecContext = null,
  cropKvFn = null,
  baseVocabSize: initialBaseVocabSize = 0,
  buildExtraVocabIds = null,
  warmupFallbackTokens = null,
} = {}) {
  const session = model.sessions?.model;
  if (!session) {
    throw new Error('Model session "model" is unavailable');
  }
  if (!TensorCtor) throw new TypeError('TensorCtor is required');

  const inputNameSet = new Set(session.inputNames ?? []);
  const outputNameSet = new Set(session.outputNames ?? []);
  const hasGpuArgMax = outputNameSet.has('next_token_id');
  const hasExtraVocabIds = inputNameSet.has('extra_vocab_ids');
  const hasNumLogitsToKeep = inputNameSet.has('num_logits_to_keep');
  const hasPositionIds = inputNameSet.has('position_ids');
  const hasUseCacheBranch = inputNameSet.has('use_cache_branch');
  const defaultSpeculative = Boolean(speculative && !hasGpuArgMax);
  const drafter = specDrafter ?? (
    defaultSpeculative
      ? createHybridSpeculativeDrafter({
          entries: speculativeEntries,
          eosIds,
          maxDraftTokens,
          minConfidence: specMinConfidence,
          matchRequestSlot,
        })
      : null
  );

  const { numLayers, kvHeads, headDim } = discoverKvLayout(session, model.config);
  const eosSet = new Set(Array.isArray(eosIds) ? eosIds.map(Number) : [Number(eosIds)]);

  const sampleWrapper = new TensorCtor('int64', new BigInt64Array(1), [1, 1]);
  const OrtTensor = sampleWrapper.ort_tensor.constructor;

  const kvInputNames = [];
  const kvOutputNames = [];
  const emptyKv = Object.create(null);
  for (let i = 0; i < numLayers; i += 1) {
    const kIn = `past_key_values.${i}.key`;
    const vIn = `past_key_values.${i}.value`;
    kvInputNames.push([kIn, `present.${i}.key`], [vIn, `present.${i}.value`]);
    kvOutputNames.push(`present.${i}.key`, `present.${i}.value`);
    emptyKv[kIn] = new OrtTensor('float16', new Uint16Array(0), [1, kvHeads, 0, headDim]);
    emptyKv[vIn] = new OrtTensor('float16', new Uint16Array(0), [1, kvHeads, 0, headDim]);
  }
  const kvOutSet = new Set(kvOutputNames);

  const falseBoolTensor = hasUseCacheBranch ? new OrtTensor('bool', new Uint8Array([0]), [1]) : null;
  const trueBoolTensor = hasUseCacheBranch ? new OrtTensor('bool', new Uint8Array([1]), [1]) : null;
  const keepOneTensor = hasNumLogitsToKeep ? new OrtTensor('int64', new BigInt64Array([1n]), []) : null;
  const dummyExtraVocabTensor = hasExtraVocabIds ? new OrtTensor('int64', new BigInt64Array([0n]), [1, 1]) : null;

  let systemCache = null;
  let sceneCache = null;
  let supportsSpecLogits = null;
  let baseVocabSize = Number.isInteger(initialBaseVocabSize) && initialBaseVocabSize > 0
    ? initialBaseVocabSize
    : null;
  let cropSession = null;
  let cropSessionPromise = null;
  let resolvedForcedPrefixIds = Array.isArray(forcedPrefixIds)
    ? forcedPrefixIds.map(Number)
    : null;

  function getForcedPrefixIds() {
    if (resolvedForcedPrefixIds?.length) return resolvedForcedPrefixIds;
    if (typeof resolveForcedPrefixIds === 'function') {
      resolvedForcedPrefixIds = Array.from(
        resolveForcedPrefixIds(tokenizer, forcedPrefixText),
        Number,
      );
    }
    return resolvedForcedPrefixIds;
  }

  function extractionOptions() {
    return { enableThinking, systemEndMarker, sceneSplitMarker, sceneProbePattern };
  }

  async function getCropSession() {
    if (cropSession) return cropSession;
    if (cropKvFn || typeof session.constructor?.create !== 'function') return null;
    if (!cropSessionPromise) {
      const kvPrefLoc = Object.fromEntries(kvOutputNames.map((name) => [name, 'gpu-buffer']));
      const cropBytes = buildKvCropOnnxBytes({ numLayers, kvHeads, headDim });
      cropSessionPromise = session.constructor.create(cropBytes, {
        executionProviders: ['webgpu'],
        preferredOutputLocation: kvPrefLoc,
      }).then((created) => {
        cropSession = created;
        return created;
      });
    }
    return cropSessionPromise;
  }

  async function cropKv(kvMap, keepLen) {
    if (cropKvFn) {
      return cropKvFn(kvMap, keepLen, OrtTensor);
    }
    const activeCrop = await getCropSession();
    if (!activeCrop) {
      return cropCpuKvMap(kvMap, keepLen, OrtTensor);
    }
    const feeds = {
      ends: new OrtTensor('int64', new BigInt64Array([BigInt(keepLen)]), [1]),
    };
    for (let i = 0; i < kvInputNames.length; i += 1) {
      const pastName = kvInputNames[i][0];
      feeds[pastName] = kvMap[pastName];
    }
    const croppedOut = await activeCrop.run(feeds);
    return extractPresentAsPast(croppedOut);
  }

  function getProtectedSet() {
    const protectedSet = new Set();
    if (systemCache?.kv) {
      for (const t of Object.values(systemCache.kv)) protectedSet.add(t);
    }
    if (sceneCache?.kv) {
      for (const t of Object.values(sceneCache.kv)) protectedSet.add(t);
    }
    return protectedSet;
  }

  function disposeTensor(t) {
    if (t && t.location === 'gpu-buffer' && typeof t.dispose === 'function') {
      t.dispose();
    }
  }

  function disposeTransientKv(kvMap, protectedSet) {
    if (!kvMap) return;
    for (const t of Object.values(kvMap)) {
      if (!protectedSet || !protectedSet.has(t)) {
        disposeTensor(t);
      }
    }
  }

  function disposeCacheSlot(slot) {
    if (!slot?.kv) return;
    for (const t of Object.values(slot.kv)) {
      disposeTensor(t);
    }
  }

  function extractPresentAsPast(outputs) {
    const nextKv = Object.create(null);
    for (let i = 0; i < kvInputNames.length; i += 1) {
      const [pastName, presentName] = kvInputNames[i];
      nextKv[pastName] = outputs[presentName];
    }
    return nextKv;
  }

  function disposeNonKvOutputs(outputs) {
    for (const [k, t] of Object.entries(outputs)) {
      if (!kvOutSet.has(k)) {
        disposeTensor(t);
      }
    }
  }

  function buildFeeds(tokenIdsArr, totalSeqLen, pastKv, pastSeqLen, extraVocabTensor = dummyExtraVocabTensor) {
    const seqLen = tokenIdsArr.length;
    const idsBuf = new BigInt64Array(seqLen);
    for (let i = 0; i < seqLen; i += 1) idsBuf[i] = BigInt(tokenIdsArr[i]);
    const maskBuf = new BigInt64Array(totalSeqLen).fill(1n);

    const feeds = {
      input_ids: new OrtTensor('int64', idsBuf, [1, seqLen]),
      attention_mask: new OrtTensor('int64', maskBuf, [1, totalSeqLen]),
    };
    if (hasExtraVocabIds) feeds.extra_vocab_ids = extraVocabTensor;
    if (hasPositionIds) {
      const posBuf = new BigInt64Array(seqLen);
      for (let i = 0; i < seqLen; i += 1) posBuf[i] = BigInt(pastSeqLen + i);
      feeds.position_ids = new OrtTensor('int64', posBuf, [1, seqLen]);
    }
    if (hasNumLogitsToKeep) feeds.num_logits_to_keep = keepOneTensor;
    if (hasUseCacheBranch) feeds.use_cache_branch = pastSeqLen > 0 ? trueBoolTensor : falseBoolTensor;

    const srcKv = pastKv ?? emptyKv;
    for (let i = 0; i < kvInputNames.length; i += 1) {
      const pastName = kvInputNames[i][0];
      feeds[pastName] = srcKv[pastName];
    }
    return feeds;
  }

  async function selectTokenFromOutputs(outputs, extraVocabIds = null, localEosSet = eosSet) {
    if (hasGpuArgMax) {
      const tokTensor = outputs.next_token_id;
      const data = tokTensor.location === 'gpu-buffer' ? await tokTensor.getData() : tokTensor.data;
      return Number(data[0]);
    }
    const logits = outputs.logits;
    const data = logits.location === 'gpu-buffer' ? await logits.getData() : logits.data;
    const vocab = logits.dims.at(-1);
    const seqOut = logits.dims.length >= 2 ? logits.dims.at(-2) : 1;
    const activeBase = hasExtraVocabIds
      ? (baseVocabSize ?? (extraVocabIds ? vocab - extraVocabIds.length : vocab))
      : vocab;
    if (hasExtraVocabIds && baseVocabSize === null && extraVocabIds) {
      baseVocabSize = activeBase;
    }
    const localIdx = argmaxFp16ExcludingEos(data, localEosSet, (seqOut - 1) * vocab, vocab);
    if (hasExtraVocabIds && localIdx >= activeBase) {
      return extraVocabIds ? extraVocabIds[localIdx - activeBase] : 0;
    }
    return localIdx;
  }

  async function warmup({ systemPrompt: overrideSystemPrompt = systemPrompt, abortSignal = null } = {}) {
    const t0 = performance.now();
    if (isAbortSignalSet(abortSignal)) return { aborted: true };
    const prefixIds = getForcedPrefixIds();
    const warmTokens = prefixIds?.length >= 2 && prefixIds.length <= 8
      ? prefixIds
      : (Array.isArray(warmupFallbackTokens) && warmupFallbackTokens.length > 0 ? warmupFallbackTokens.map(Number) : [0]);
    const warmExtraIds = hasExtraVocabIds ? [0] : null;
    let curKv = null;
    try {
      if (
        typeof overrideSystemPrompt === 'string' &&
        overrideSystemPrompt.length > 0 &&
        typeof tokenizer?.apply_chat_template === 'function'
      ) {
        const dummyMsgs = [
          { role: 'system', content: overrideSystemPrompt },
          { role: 'user', content: 'x' },
        ];
        const dummyChat = tokenizer.apply_chat_template(dummyMsgs, {
          add_generation_prompt: true,
          enable_thinking: enableThinking,
          tokenize: true,
          return_dict: true,
          return_tensors: 'pt',
        });
        const dummyFullIds = Array.from(dummyChat.input_ids.data, Number);
        const { systemPrefixIds } = extractContextPrefixIds(tokenizer, dummyMsgs, dummyFullIds, extractionOptions());
        if (systemPrefixIds && systemPrefixIds.length >= 32) {
          if (isAbortSignalSet(abortSignal)) return { aborted: true };
          disposeCacheSlot(systemCache);
          systemCache = null;
          const sysFeeds = buildFeeds(systemPrefixIds, systemPrefixIds.length, null, 0);
          const sysOut = await session.run(sysFeeds);
          const sysKv = extractPresentAsPast(sysOut);
          disposeNonKvOutputs(sysOut);
          systemCache = { tokenIds: systemPrefixIds, kv: sysKv, seqLen: systemPrefixIds.length };
        }
      }

      if (isAbortSignalSet(abortSignal)) return { aborted: true };
      const baseKv = systemCache?.kv ?? null;
      const baseLen = systemCache?.seqLen ?? 0;
      const afterPrefillLen = baseLen + warmTokens.length;
      const feeds0 = buildFeeds(warmTokens, afterPrefillLen, baseKv, baseLen, dummyExtraVocabTensor);
      const out0 = await session.run(feeds0);
      const logitsSeqOut = out0.logits?.dims?.length >= 2 ? out0.logits.dims.at(-2) : 1;
      supportsSpecLogits = Boolean(!hasGpuArgMax && logitsSeqOut === warmTokens.length);
      const nextTok = await selectTokenFromOutputs(out0, warmExtraIds, eosSet);
      curKv = extractPresentAsPast(out0);
      disposeNonKvOutputs(out0);

      if (isAbortSignalSet(abortSignal)) return { aborted: true };
      const feeds1 = buildFeeds([nextTok], afterPrefillLen + 1, curKv, afterPrefillLen, dummyExtraVocabTensor);
      const out1 = await session.run(feeds1);
      const nextTok2 = await selectTokenFromOutputs(out1, warmExtraIds, eosSet);
      disposeTransientKv(curKv, getProtectedSet());
      curKv = extractPresentAsPast(out1);
      disposeNonKvOutputs(out1);

      if (defaultSpeculative && supportsSpecLogits && !isAbortSignalSet(abortSignal)) {
        await getCropSession();
        const verifyCount = Math.min(maxDraftTokens + 1, 8);
        const verifyToks = new Array(verifyCount).fill(nextTok2);
        const verifyFeeds = buildFeeds(
          verifyToks,
          afterPrefillLen + 1 + verifyCount,
          curKv,
          afterPrefillLen + 1,
          dummyExtraVocabTensor,
        );
        const outVerify = await session.run(verifyFeeds);
        await selectTokenFromOutputs(outVerify, warmExtraIds, eosSet);
        disposeTransientKv(curKv, getProtectedSet());
        const verifyKv = extractPresentAsPast(outVerify);
        curKv = verifyKv;
        disposeNonKvOutputs(outVerify);

        const cropped = await cropKv(verifyKv, afterPrefillLen + 1);
        disposeTransientKv(verifyKv, getProtectedSet());
        curKv = cropped;
      }
    } finally {
      disposeTransientKv(curKv, getProtectedSet());
    }
    if (isAbortSignalSet(abortSignal)) return { aborted: true };
    return +(performance.now() - t0).toFixed(2);
  }

  async function generate({
    messages,
    maxNewTokens = 256,
    forcedPrefix = true,
    useKvCache = true,
    speculative = defaultSpeculative,
    onLine = null,
    onToken = null,
    abortSignal = null,
  } = {}) {
    const t0 = performance.now();
    const chatInputs = tokenizer.apply_chat_template(messages, {
      add_generation_prompt: true,
      enable_thinking: enableThinking,
      tokenize: true,
      return_dict: true,
      return_tensors: 'pt',
    });
    const tokenizeMs = +(performance.now() - t0).toFixed(2);

    if (isAbortSignalSet(abortSignal)) {
      return { aborted: true };
    }

    const rawPromptIds = Array.from(chatInputs.input_ids.data, Number);
    const prefixIds = getForcedPrefixIds();
    const useForcedPrefix = Boolean(forcedPrefix && prefixIds?.length);
    const promptIds = useForcedPrefix ? [...rawPromptIds, ...prefixIds] : rawPromptIds;
    const effectiveMaxNewTokens = useForcedPrefix
      ? Math.max(1, maxNewTokens - prefixIds.length)
      : maxNewTokens;

    let extraVocabIds = null;
    let extraVocabTensor = dummyExtraVocabTensor;
    let activeEosSet = eosSet;
    if (hasExtraVocabIds) {
      const resolvedBase = baseVocabSize ?? 0;
      const buildIds = buildExtraVocabIds ?? buildActiveExtraVocabIds;
      extraVocabIds = buildIds({
        tokenizer,
        text: messageText(messages),
        promptIds: rawPromptIds,
        messages,
        rawPromptIds,
        baseVocabSize: resolvedBase,
        eosIds,
      });
      extraVocabTensor = new OrtTensor(
        'int64',
        BigInt64Array.from(extraVocabIds, BigInt),
        [1, extraVocabIds.length],
      );
      if (baseVocabSize === null) {
        activeEosSet = new Set(eosSet);
      } else {
        activeEosSet = new Set();
        for (const e of eosSet) {
          if (e < resolvedBase) activeEosSet.add(e);
        }
        for (let j = 0; j < extraVocabIds.length; j += 1) {
          if (eosSet.has(extraVocabIds[j])) activeEosSet.add(resolvedBase + j);
        }
      }
    }

    let matchedSlot = 'none';
    let matchedLen = 0;
    let matchedKv = null;

    let forwardTotalMs = 0;
    let argmaxTotalMs = 0;
    let trackerTotalMs = 0;
    let curKv = null;

    try {
      if (useKvCache) {
        if (sceneCache && isExactTokenPrefix(promptIds, sceneCache.tokenIds)) {
          matchedSlot = 'scene';
          matchedLen = sceneCache.seqLen;
          matchedKv = sceneCache.kv;
        } else if (systemCache && isExactTokenPrefix(promptIds, systemCache.tokenIds)) {
          matchedSlot = 'system';
          matchedLen = systemCache.seqLen;
          matchedKv = systemCache.kv;
        }

        if (!systemCache || matchedSlot === 'none') {
          const { systemPrefixIds, contextPrefixIds } = extractContextPrefixIds(
            tokenizer,
            messages,
            promptIds,
            extractionOptions(),
          );

          if (!systemCache && systemPrefixIds && systemPrefixIds.length >= 32) {
            if (isAbortSignalSet(abortSignal)) return { aborted: true };
            const tf0 = performance.now();
            const sysFeeds = buildFeeds(systemPrefixIds, systemPrefixIds.length, null, 0);
            const sysOut = await session.run(sysFeeds);
            forwardTotalMs += performance.now() - tf0;
            const sysKv = extractPresentAsPast(sysOut);
            disposeNonKvOutputs(sysOut);
            systemCache = { tokenIds: systemPrefixIds, kv: sysKv, seqLen: systemPrefixIds.length };
            if (isExactTokenPrefix(promptIds, systemCache.tokenIds)) {
              matchedSlot = 'system';
              matchedLen = systemCache.seqLen;
              matchedKv = systemCache.kv;
            }
          }

          if (
            contextPrefixIds &&
            contextPrefixIds.length >= (systemCache?.seqLen ?? 0) + 32 &&
            contextPrefixIds.length <= maxCachedSceneTokens &&
            !(sceneCache && isExactTokenPrefix(promptIds, sceneCache.tokenIds))
          ) {
            if (isAbortSignalSet(abortSignal)) return { aborted: true };
            const baseKv = (systemCache && isExactTokenPrefix(contextPrefixIds, systemCache.tokenIds))
              ? systemCache.kv
              : null;
            const baseLen = baseKv ? systemCache.seqLen : 0;
            const ctxDelta = contextPrefixIds.slice(baseLen);
            const tf0 = performance.now();
            const ctxFeeds = buildFeeds(ctxDelta, contextPrefixIds.length, baseKv, baseLen);
            const ctxOut = await session.run(ctxFeeds);
            forwardTotalMs += performance.now() - tf0;
            const ctxKv = extractPresentAsPast(ctxOut);
            disposeNonKvOutputs(ctxOut);
            const prevScene = sceneCache;
            sceneCache = { tokenIds: contextPrefixIds, kv: ctxKv, seqLen: contextPrefixIds.length };
            disposeCacheSlot(prevScene);
            matchedSlot = 'scene';
            matchedLen = sceneCache.seqLen;
            matchedKv = sceneCache.kv;
          }
        } else if (matchedSlot === 'system') {
          const { contextPrefixIds } = extractContextPrefixIds(tokenizer, messages, promptIds, extractionOptions());
          if (
            contextPrefixIds &&
            contextPrefixIds.length >= matchedLen + 32 &&
            contextPrefixIds.length <= maxCachedSceneTokens
          ) {
            if (isAbortSignalSet(abortSignal)) return { aborted: true };
            const ctxDelta = contextPrefixIds.slice(matchedLen);
            const tf0 = performance.now();
            const ctxFeeds = buildFeeds(ctxDelta, contextPrefixIds.length, matchedKv, matchedLen);
            const ctxOut = await session.run(ctxFeeds);
            forwardTotalMs += performance.now() - tf0;
            const ctxKv = extractPresentAsPast(ctxOut);
            disposeNonKvOutputs(ctxOut);
            const prevScene = sceneCache;
            sceneCache = { tokenIds: contextPrefixIds, kv: ctxKv, seqLen: contextPrefixIds.length };
            disposeCacheSlot(prevScene);
            matchedSlot = 'scene';
            matchedLen = sceneCache.seqLen;
            matchedKv = sceneCache.kv;
          }
        }
      }

      if (isAbortSignalSet(abortSignal)) {
        return { aborted: true };
      }

      let firstLineMs = null;
      const tracker = createTracker(createLineTracker, {
        tokenizer,
        eosIds,
        initialText: useForcedPrefix ? (forcedPrefixText ?? '') : '',
        onLine: (line, linesCount, textSoFar) => {
          const elapsedMs = +(performance.now() - t0).toFixed(2);
          if (firstLineMs === null) firstLineMs = elapsedMs;
          onLine?.(line, linesCount, textSoFar, elapsedMs);
        },
      });

      const decodeStepIds = [];
      const tokenTimes = [];
      const prefillDelta = promptIds.slice(matchedLen);
      let useSpec = Boolean(
        speculative &&
        !hasGpuArgMax &&
        drafter &&
        maxDraftTokens > 0 &&
        supportsSpecLogits !== false,
      );
      let specForwardSteps = 0;
      let specDraftedTokens = 0;
      let specAcceptedTokens = 0;
      let specCropCount = 0;
      let specCropTotalMs = 0;

      const tfPrefill0 = performance.now();
      const prefillFeeds = buildFeeds(prefillDelta, promptIds.length, matchedKv, matchedLen, extraVocabTensor);
      const prefillOut = await session.run(prefillFeeds);
      forwardTotalMs += performance.now() - tfPrefill0;

      const prefillLogitsSeq = prefillOut.logits?.dims?.length >= 2 ? prefillOut.logits.dims.at(-2) : 1;
      if (supportsSpecLogits === null && !hasGpuArgMax && prefillDelta.length >= 2 && prefillDelta.length <= 8) {
        supportsSpecLogits = prefillLogitsSeq === prefillDelta.length;
        if (!supportsSpecLogits) useSpec = false;
      }

      const ta0 = performance.now();
      let nextToken = await selectTokenFromOutputs(prefillOut, extraVocabIds, activeEosSet);
      argmaxTotalMs += performance.now() - ta0;

      curKv = extractPresentAsPast(prefillOut);
      disposeNonKvOutputs(prefillOut);

      const deltaDecoder = createIncrementalDeltaDecoder(tokenizer);
      const emitTokenBatch = (ids) => {
        if (!ids.length || typeof onToken !== 'function') return;
        const delta = deltaDecoder.push(ids);
        onToken(delta, [...ids]);
      };

      const tFirstTok = performance.now();
      tokenTimes.push(tFirstTok);
      decodeStepIds.push(nextToken);
      const allGeneratedIds = useForcedPrefix ? [...prefixIds, nextToken] : [nextToken];
      emitTokenBatch([nextToken]);

      const tt0 = performance.now();
      tracker.pushToken(nextToken);
      trackerTotalMs += performance.now() - tt0;

      const requestSpecContext = useSpec && typeof prepareSpecContext === 'function'
        ? prepareSpecContext({ tokenizer, messages, promptIds, eosIds })
        : null;
      const maxStepTokens = maxDraftTokens + 1;
      const stepIdsBuf = new BigInt64Array(maxStepTokens);
      const maxTotalLen = promptIds.length + effectiveMaxNewTokens + maxStepTokens;
      const fullMaskBuf = new BigInt64Array(maxTotalLen).fill(1n);
      const posBuf = hasPositionIds ? new BigInt64Array(maxStepTokens) : null;

      let totalLen = promptIds.length;
      while (
        !tracker.stoppedReason &&
        !isAbortSignalSet(abortSignal) &&
        decodeStepIds.length < effectiveMaxNewTokens
      ) {
        const remaining = effectiveMaxNewTokens - decodeStepIds.length;
        const draft = useSpec && remaining > 1
          ? drafter.draft(promptIds, allGeneratedIds, Math.min(maxDraftTokens, remaining - 1), requestSpecContext)
          : [];
        const stepLen = 1 + draft.length;
        specForwardSteps += 1;
        specDraftedTokens += draft.length;

        stepIdsBuf[0] = BigInt(nextToken);
        for (let d = 0; d < draft.length; d += 1) {
          stepIdsBuf[1 + d] = BigInt(draft[d]);
        }
        const stepFeeds = {
          input_ids: new OrtTensor('int64', stepIdsBuf.subarray(0, stepLen), [1, stepLen]),
          attention_mask: new OrtTensor('int64', fullMaskBuf.subarray(0, totalLen + stepLen), [1, totalLen + stepLen]),
        };
        if (hasExtraVocabIds) stepFeeds.extra_vocab_ids = extraVocabTensor;
        if (hasPositionIds) {
          for (let i = 0; i < stepLen; i += 1) posBuf[i] = BigInt(totalLen + i);
          stepFeeds.position_ids = new OrtTensor('int64', posBuf.subarray(0, stepLen), [1, stepLen]);
        }
        if (hasNumLogitsToKeep) {
          stepFeeds.num_logits_to_keep = stepLen === 1
            ? keepOneTensor
            : new OrtTensor('int64', new BigInt64Array([BigInt(stepLen)]), []);
        }
        if (hasUseCacheBranch) stepFeeds.use_cache_branch = trueBoolTensor;
        for (let i = 0; i < kvInputNames.length; i += 1) {
          const pastName = kvInputNames[i][0];
          stepFeeds[pastName] = curKv[pastName];
        }

        const tf0 = performance.now();
        const stepOut = await session.run(stepFeeds);
        forwardTotalMs += performance.now() - tf0;

        disposeTransientKv(curKv, getProtectedSet());
        const stepKv = extractPresentAsPast(stepOut);
        curKv = stepKv;

        let finished = false;
        let accepted = 0;
        let nextVerifiedToken = null;
        const stepNewTokenIds = [];
        if (hasGpuArgMax) {
          const ts0 = performance.now();
          const verifiedTok = await selectTokenFromOutputs(stepOut);
          argmaxTotalMs += performance.now() - ts0;
          tokenTimes.push(performance.now());
          decodeStepIds.push(verifiedTok);
          allGeneratedIds.push(verifiedTok);
          stepNewTokenIds.push(verifiedTok);
          const tk0 = performance.now();
          tracker.pushToken(verifiedTok);
          trackerTotalMs += performance.now() - tk0;
          if (
            tracker.stoppedReason ||
            eosSet.has(verifiedTok) ||
            isAbortSignalSet(abortSignal) ||
            decodeStepIds.length >= effectiveMaxNewTokens
          ) {
            finished = true;
          } else {
            nextVerifiedToken = verifiedTok;
          }
        } else {
          const logitsTensor = stepOut.logits;
          const logitsData = logitsTensor.location === 'gpu-buffer'
            ? await logitsTensor.getData()
            : logitsTensor.data;
          const vocab = logitsTensor.dims.at(-1);
          const seqOut = logitsTensor.dims.length >= 2 ? logitsTensor.dims.at(-2) : 1;
          if (stepLen > 1 && seqOut < stepLen) {
            supportsSpecLogits = false;
            disposeNonKvOutputs(stepOut);
            throw new Error(`Speculative verify expected ${stepLen} logits rows, received ${seqOut}`);
          }
          if (stepLen > 1 && supportsSpecLogits === null) {
            supportsSpecLogits = true;
          }
          const verifyCount = Math.min(seqOut, stepLen);
          const activeBase = hasExtraVocabIds ? (baseVocabSize ?? (vocab - (extraVocabIds?.length ?? 0))) : vocab;
          if (hasExtraVocabIds && baseVocabSize === null && extraVocabIds) {
            baseVocabSize = activeBase;
          }
          for (let i = 0; i < verifyCount; i += 1) {
            const ts0 = performance.now();
            const localIdx = argmaxFp16ExcludingEos(logitsData, activeEosSet, i * vocab, vocab);
            const verifiedTok = (hasExtraVocabIds && localIdx >= activeBase)
              ? extraVocabIds[localIdx - activeBase]
              : localIdx;
            argmaxTotalMs += performance.now() - ts0;

            tokenTimes.push(performance.now());
            decodeStepIds.push(verifiedTok);
            allGeneratedIds.push(verifiedTok);
            stepNewTokenIds.push(verifiedTok);

            const tk0 = performance.now();
            tracker.pushToken(verifiedTok);
            trackerTotalMs += performance.now() - tk0;

            const draftHit = i < draft.length && verifiedTok === draft[i];
            if (draftHit) {
              accepted += 1;
              specAcceptedTokens += 1;
            }
            if (
              tracker.stoppedReason ||
              isAbortSignalSet(abortSignal) ||
              decodeStepIds.length >= effectiveMaxNewTokens
            ) {
              finished = true;
              break;
            }
            if (!draftHit) {
              nextVerifiedToken = verifiedTok;
              break;
            }
          }
        }
        disposeNonKvOutputs(stepOut);
        emitTokenBatch(stepNewTokenIds);

        if (isAbortSignalSet(abortSignal)) {
          return { aborted: true };
        }
        if (finished) {
          break;
        }
        nextToken = nextVerifiedToken;
        const keepLen = totalLen + 1 + accepted;
        if (draft.length > 0 && accepted < draft.length) {
          const tc0 = performance.now();
          const croppedKv = await cropKv(stepKv, keepLen);
          specCropTotalMs += performance.now() - tc0;
          specCropCount += 1;
          disposeTransientKv(stepKv, getProtectedSet());
          curKv = croppedKv;
        }
        totalLen = keepLen;
      }

      if (isAbortSignalSet(abortSignal)) {
        return { aborted: true };
      }

      if (typeof onToken === 'function') {
        const trailing = deltaDecoder.flush();
        if (trailing) onToken(trailing, []);
      }

      const tEnd = performance.now();
      const fullTokenIds = useForcedPrefix
        ? [...prefixIds, ...decodeStepIds]
        : decodeStepIds;
      const rawDecoded = tokenizer.decode(fullTokenIds, {
        skip_special_tokens: true,
        clean_up_tokenization_spaces: false,
      });
      const finalize = finalizeText ?? ((value) => String(value ?? '').trim());
      const text = finalize(rawDecoded);

      const totalGenMs = +(tEnd - t0).toFixed(2);
      const ttftMs = tokenTimes.length ? +(tokenTimes[0] - t0).toFixed(2) : totalGenMs;
      const decodeMs = tokenTimes.length > 1 ? +(tokenTimes.at(-1) - tokenTimes[0]).toFixed(2) : 0;
      const interTokenDeltas = [];
      for (let i = 1; i < tokenTimes.length; i += 1) {
        interTokenDeltas.push(tokenTimes[i] - tokenTimes[i - 1]);
      }
      const decodeSteps = decodeStepIds.length;
      const tokens = fullTokenIds.length;
      const decodeTps = decodeMs > 0 && decodeSteps > 1
        ? +(((decodeSteps - 1) / decodeMs) * 1000).toFixed(2)
        : 0;
      const overallTps = totalGenMs > 0 ? +((tokens / totalGenMs) * 1000).toFixed(2) : 0;
      const specDecodeTokens = Math.max(0, decodeSteps - 1);
      const specTokensPerStep = specForwardSteps > 0
        ? +(specDecodeTokens / specForwardSteps).toFixed(2)
        : 1;

      return {
        aborted: false,
        stoppedReason: tracker.stoppedReason ?? null,
        text,
        tokens,
        decodeSteps,
        promptTokens: promptIds.length,
        tokenizeMs,
        ttftMs,
        decodeMs,
        totalGenMs,
        decodeTps,
        overallTps,
        interTokenP50Ms: +percentile(interTokenDeltas, 50).toFixed(2),
        interTokenP95Ms: +percentile(interTokenDeltas, 95).toFixed(2),
        firstLineMs: firstLineMs ?? totalGenMs,
        kvCacheHitLen: matchedLen,
        kvCacheSlot: matchedSlot,
        forwardTotalMs: +forwardTotalMs.toFixed(2),
        argmaxTotalMs: +argmaxTotalMs.toFixed(2),
        trackerTotalMs: +trackerTotalMs.toFixed(2),
        hasGpuArgMax,
        specEnabled: useSpec,
        specForwardSteps,
        specDraftedTokens,
        specAcceptedTokens,
        specCropCount,
        specCropTotalMs: +specCropTotalMs.toFixed(2),
        specTokensPerStep,
        activeVocabSize: hasExtraVocabIds && baseVocabSize !== null
          ? baseVocabSize + (extraVocabIds?.length ?? 0)
          : null,
        stoppedReason: tracker.stoppedReason ?? null,
        generatedTokenIds: fullTokenIds,
      };
    } finally {
      disposeTransientKv(curKv, getProtectedSet());
    }
  }

  function clearKvCache() {
    disposeCacheSlot(systemCache);
    disposeCacheSlot(sceneCache);
    systemCache = null;
    sceneCache = null;
  }

  async function dispose() {
    clearKvCache();
    const pending = cropSessionPromise;
    cropSession = null;
    cropSessionPromise = null;
    if (pending) {
      try {
        const created = await pending;
        await created?.release?.();
      } catch {
        // Crop-session cleanup must not mask decoder disposal.
      }
    }
  }

  return {
    warmup,
    generate,
    clearKvCache,
    dispose,
    getCacheStats: () => ({
      systemSeqLen: systemCache?.seqLen ?? 0,
      sceneSeqLen: sceneCache?.seqLen ?? 0,
      hasGpuArgMax,
      hasExtraVocabIds,
      baseVocabSize: baseVocabSize ?? initialBaseVocabSize,
      supportsSpecLogits,
    }),
  };
}
