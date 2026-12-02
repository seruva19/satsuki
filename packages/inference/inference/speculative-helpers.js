function encodeVarint(val) {
  let v = BigInt(val);
  const out = [];
  while (v >= 0x80n) {
    out.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  out.push(Number(v));
  return out;
}

const protoTag = (fn, wt) => encodeVarint((fn << 3) | wt);
const protoInt = (fn, val) => [...protoTag(fn, 0), ...encodeVarint(val)];
const protoBytes = (fn, bytes) => [...protoTag(fn, 2), ...encodeVarint(bytes.length), ...bytes];
const textEncoder = new TextEncoder();
const protoStr = (fn, str) => protoBytes(fn, textEncoder.encode(str));

function buildInt64Init(name, values) {
  const raw = new Uint8Array(values.length * 8);
  const view = new DataView(raw.buffer);
  for (let i = 0; i < values.length; i += 1) {
    view.setBigInt64(i * 8, BigInt(values[i]), true);
  }
  return [...protoInt(1, values.length), ...protoInt(2, 7), ...protoStr(8, name), ...protoBytes(9, raw)];
}

function buildValueInfo(name, elemType, dims) {
  const dimMsgs = dims.map((d) =>
    typeof d === 'number' ? protoBytes(1, protoInt(1, d)) : protoBytes(1, protoStr(2, d)),
  );
  const tensorType = [...protoInt(1, elemType), ...protoBytes(2, dimMsgs.flat())];
  return [...protoStr(1, name), ...protoBytes(2, protoBytes(1, tensorType))];
}

/**
 * Builds an in-memory ONNX graph that slices every past KV layer along axis=2 to `ends`.
 */
export function buildKvCropOnnxBytes({ numLayers = 28, kvHeads = 8, headDim = 128 } = {}) {
  const nodes = [];
  const inputs = [buildValueInfo('ends', 7, [1])];
  const outputs = [];
  const inits = [buildInt64Init('starts', [0]), buildInt64Init('axes', [2])];

  for (let l = 0; l < numLayers; l += 1) {
    for (const kind of ['key', 'value']) {
      const inName = `past_key_values.${l}.${kind}`;
      const outName = `present.${l}.${kind}`;
      inputs.push(buildValueInfo(inName, 10, [1, kvHeads, 'past_seq', headDim]));
      outputs.push(buildValueInfo(outName, 10, [1, kvHeads, 'new_seq', headDim]));
      nodes.push([
        ...protoStr(1, inName),
        ...protoStr(1, 'starts'),
        ...protoStr(1, 'ends'),
        ...protoStr(1, 'axes'),
        ...protoStr(2, outName),
        ...protoStr(3, `slice_${l}_${kind}`),
        ...protoStr(4, 'Slice'),
      ]);
    }
  }

  const graph = [
    ...nodes.flatMap((n) => protoBytes(1, n)),
    ...protoStr(2, 'kv_crop'),
    ...inits.flatMap((x) => protoBytes(5, x)),
    ...inputs.flatMap((x) => protoBytes(11, x)),
    ...outputs.flatMap((x) => protoBytes(12, x)),
  ];
  const opset = [...protoStr(1, ''), ...protoInt(2, 13)];
  return new Uint8Array([...protoInt(1, 8), ...protoBytes(7, graph), ...protoBytes(8, opset)]);
}

/**
 * CPU/mock fallback that crops `[1, kvHeads, pastSeq, headDim]` KV tensors along axis 2.
 */
export function cropCpuKvMap(kvMap, keepLen, OrtTensorCtor) {
  const out = Object.create(null);
  for (const [key, tensor] of Object.entries(kvMap)) {
    const [batch, heads, oldSeq, headDim] = tensor.dims;
    const src = tensor.data;
    const dst = new src.constructor(batch * heads * keepLen * headDim);
    const keepSlice = keepLen * headDim;
    const oldSlice = oldSeq * headDim;
    for (let bh = 0; bh < batch * heads; bh += 1) {
      dst.set(src.subarray(bh * oldSlice, bh * oldSlice + keepSlice), bh * keepSlice);
    }
    out[key] = new OrtTensorCtor(tensor.type, dst, [batch, heads, keepLen, headDim]);
  }
  return out;
}

function findHaystackMatch(haystack, tail, n, limit, eosSet) {
  const hLen = haystack?.length ?? 0;
  const tLen = tail.length;
  if (hLen <= n || tLen < n) return null;
  for (let i = hLen - n - 1; i >= 0; i -= 1) {
    let match = true;
    for (let j = 0; j < n; j += 1) {
      if (haystack[i + j] !== tail[tLen - n + j]) {
        match = false;
        break;
      }
    }
    if (!match) continue;
    const draft = [];
    for (let d = 0; d < limit && i + n + d < hLen; d += 1) {
      const tok = Number(haystack[i + n + d]);
      if (eosSet.has(tok)) break;
      draft.push(tok);
    }
    if (draft.length > 0) return draft;
  }
  return null;
}

function cleanDraftIds(raw, cap, eosSet) {
  if (!Array.isArray(raw)) return null;
  const clean = [];
  for (const value of raw) {
    const tok = Number(value);
    if (!Number.isInteger(tok) || eosSet.has(tok)) break;
    clean.push(tok);
    if (clean.length >= cap) break;
  }
  return clean.length > 0 ? clean : null;
}

/**
 * Creates a zero-GPU drafter combining an optional host slot matcher, recent
 * self/prompt n-grams, and an optional static n-gram table.
 */
export function createHybridSpeculativeDrafter({
  entries = [],
  eosIds = [],
  maxDraftTokens = 7,
  minConfidence = 0.55,
  maxMatchN = 5,
  matchRequestSlot = null,
} = {}) {
  const eosSet = new Set(Array.isArray(eosIds) ? eosIds.map(Number) : [Number(eosIds)]);
  const tables = [null, new Map(), new Map(), new Map(), new Map()];
  for (const [key, tok, conf] of entries) {
    if (conf < minConfidence || eosSet.has(Number(tok))) continue;
    let commaCount = 0;
    for (let i = 0; i < key.length; i += 1) {
      if (key.charCodeAt(i) === 44) commaCount += 1;
    }
    const n = commaCount + 1;
    if (n >= 1 && n <= 4) {
      tables[n].set(key, { tok: Number(tok), conf });
    }
  }

  function lookupStatic(seq) {
    const maxN = Math.min(4, seq.length);
    for (let n = maxN; n >= 1; n -= 1) {
      const key = seq.slice(seq.length - n).join(',');
      const hit = tables[n].get(key);
      if (hit) return hit;
    }
    return null;
  }

  function draft(promptIds, generatedSoFarIds, limit = maxDraftTokens, requestContext = null) {
    const cap = Math.min(limit, maxDraftTokens);
    if (cap <= 0 || !generatedSoFarIds?.length) return [];

    if (requestContext && typeof matchRequestSlot === 'function') {
      const slotHit = cleanDraftIds(
        matchRequestSlot(generatedSoFarIds, cap, requestContext, eosSet),
        cap,
        eosSet,
      );
      if (slotHit) return slotHit;
    }

    const topN = Math.min(maxMatchN, generatedSoFarIds.length);
    for (let n = topN; n >= 2; n -= 1) {
      const stepCap = n >= 3 ? cap : Math.min(4, cap);
      const selfHit = findHaystackMatch(generatedSoFarIds, generatedSoFarIds, n, stepCap, eosSet);
      if (selfHit) return selfHit;
      const promptHit = findHaystackMatch(promptIds, generatedSoFarIds, n, stepCap, eosSet);
      if (promptHit) return promptHit;
    }

    const out = [];
    const cur = generatedSoFarIds.slice(-Math.max(4, maxMatchN));
    for (let d = 0; d < cap; d += 1) {
      if (d > 0) {
        const midCap = cap - d;
        const maxMidN = Math.min(maxMatchN, cur.length);
        for (let n = maxMidN; n >= 3; n -= 1) {
          const midSelf = findHaystackMatch(generatedSoFarIds, cur, n, midCap, eosSet);
          if (midSelf) {
            out.push(...midSelf);
            return out;
          }
          const midPrompt = findHaystackMatch(promptIds, cur, n, midCap, eosSet);
          if (midPrompt) {
            out.push(...midPrompt);
            return out;
          }
        }
      }
      const pred = lookupStatic(cur);
      if (!pred || pred.conf < minConfidence || eosSet.has(pred.tok)) break;
      out.push(pred.tok);
      cur.push(pred.tok);
    }
    return out;
  }

  return { draft };
}

function defaultWordProbe(word) {
  return [word];
}

function probeWords(word, wordProbeVariants) {
  if (typeof wordProbeVariants === 'function') {
    const produced = wordProbeVariants(word);
    return Array.isArray(produced) ? produced : Array.from(produced ?? []);
  }
  if (Array.isArray(wordProbeVariants)) {
    return wordProbeVariants.map((variant) => String(variant).replaceAll('{word}', word));
  }
  return defaultWordProbe(word);
}

/**
 * Builds a sorted per-request list of token IDs at or above `baseVocabSize`
 * for hybrid output-vocabulary graphs. Probe expansion is host-controlled;
 * the neutral default only probes the observed word forms themselves.
 */
export function buildActiveExtraVocabIds({
  tokenizer,
  text = '',
  promptIds = [],
  baseVocabSize = 0,
  baseExtraIds = [],
  eosIds = [],
  wordProbeVariants = null,
} = {}) {
  const eosSet = new Set(Array.isArray(eosIds) ? eosIds.map(Number) : [Number(eosIds)]);
  const outSet = new Set();
  const addId = (rawId) => {
    const id = Number(rawId);
    if (Number.isInteger(id) && id >= baseVocabSize && !eosSet.has(id)) {
      outSet.add(id);
    }
  };

  for (const id of baseExtraIds) addId(id);
  for (const id of promptIds) addId(id);

  if (text && typeof tokenizer?.encode === 'function') {
    const words = new Set();
    const addWord = (w) => {
      if (!w || w.length > 32) return;
      words.add(w);
      const low = w.toLowerCase();
      words.add(low);
      words.add(low[0].toUpperCase() + low.slice(1));
    };
    for (const match of text.matchAll(/[A-Za-z0-9_\u0080-\uFFFF]+/g)) {
      const w = match[0];
      addWord(w);
      for (const part of w.split(/(?=[A-Z])/)) {
        if (part.length >= 2) addWord(part);
      }
    }
    for (const match of text.matchAll(/[^\s"'`,{}\[\]()=:;<>!?]{1,32}/g)) {
      words.add(match[0]);
    }

    if (words.size > 0) {
      const chunks = [];
      for (const word of words) {
        for (const probe of probeWords(word, wordProbeVariants)) {
          if (typeof probe === 'string' && probe) chunks.push(probe);
        }
      }
      if (chunks.length > 0) {
        try {
          const encoded = tokenizer.encode(chunks.join('\n'), { add_special_tokens: false });
          for (const id of encoded) addId(id);
        } catch {
          // Tokenizers are not required to encode arbitrary host probe text.
        }
      }
    }
  }

  if (outSet.size === 0) return [0];
  return Array.from(outSet).sort((a, b) => a - b);
}
