import {
  DSL_EXTRA_VOCAB_BASE_LIMIT,
  DSL_EXTRA_VOCAB_IDS,
  DSL_NGRAM_ENTRIES,
} from './dsl-ngram-table.js';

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
 * Builds an in-memory ONNX graph (~11 KB) that slices every past KV layer along axis=2 to `ends`.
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

function encodeIds(tokenizer, text) {
  try {
    return Array.from(tokenizer.encode(text, { add_special_tokens: false }), Number);
  } catch {
    return [];
  }
}

const ANCHOR_TOKEN_CACHE = new WeakMap();

function getTokenizerAnchors(tokenizer) {
  if (!tokenizer || typeof tokenizer.encode !== 'function') return null;
  let cached = ANCHOR_TOKEN_CACHE.get(tokenizer);
  if (cached) return cached;
  const tok1 = (s) => {
    const ids = encodeIds(tokenizer, s);
    return ids.length === 1 ? ids[0] : null;
  };
  const nlToks = new Set([198]);
  for (const nlStr of ['"\n', '"]\n', ' edit\n', 'edit\n']) {
    const id = tok1(nlStr);
    if (id !== null) nlToks.add(id);
  }
  const attrNameToks = new Set();
  for (const attr of [' label', ' text', ' title', ' placeholder']) {
    const id = tok1(attr);
    if (id !== null) attrNameToks.add(id);
  }
  const editTrigs = ['set', 'unset', 'remove', 'move', 'replace']
    .map((v) => ({ nl: encodeIds(tokenizer, `\n${v}`), bare: encodeIds(tokenizer, v) }))
    .filter((p) => p.nl.length > 0 || p.bare.length > 0);

  cached = {
    createTok: tok1(' create'),
    bindTok: tok1(' bind'),
    actionTok: tok1(' action'),
    optionsTok: tok1(' options'),
    minTok: tok1(' min'),
    attrQTok: tok1('="'),
    attrNameToks,
    editTrigs,
    nlToks,
  };
  ANCHOR_TOKEN_CACHE.set(tokenizer, cached);
  return cached;
}

function endsWithSeq(seq, suffix) {
  if (!suffix?.length || seq.length < suffix.length) return false;
  const off = seq.length - suffix.length;
  for (let i = 0; i < suffix.length; i += 1) {
    if (seq[off + i] !== suffix[i]) return false;
  }
  return true;
}

function containsSubseq(haystack, subseq) {
  if (!subseq?.length || haystack.length < subseq.length) return false;
  for (let i = 0; i <= haystack.length - subseq.length; i += 1) {
    let ok = true;
    for (let j = 0; j < subseq.length; j += 1) {
      if (haystack[i + j] !== subseq[j]) {
        ok = false;
        break;
      }
    }
    if (ok) return true;
  }
  return false;
}

function parseUserContextAndRequest(promptText) {
  if (!promptText) return { ctx: null, request: '' };
  const ctxMarker = '\nContext: ';
  const altMarker = 'Context: ';
  const mIdx = promptText.indexOf(ctxMarker);
  let start = mIdx >= 0 ? mIdx + ctxMarker.length : promptText.indexOf(altMarker);
  if (mIdx < 0 && start >= 0) start += altMarker.length;
  if (start < 0) return { ctx: null, request: promptText };
  const reqMarker = '\nRequest: ';
  const reqIdx = promptText.indexOf(reqMarker, start);
  const jsonStr = reqIdx >= 0 ? promptText.slice(start, reqIdx) : promptText.slice(start);
  let request = reqIdx >= 0 ? promptText.slice(reqIdx + reqMarker.length) : '';
  const imEnd = request.indexOf('<|im_end|>');
  if (imEnd >= 0) request = request.slice(0, imEnd);
  let ctx = null;
  try {
    ctx = JSON.parse(jsonStr);
  } catch {
    ctx = null;
  }
  return { ctx, request };
}

function flattenStateEntries(obj, prefixPath = '', out = []) {
  if (!obj || typeof obj !== 'object') return out;
  if (Array.isArray(obj)) {
    for (const item of obj) {
      if (typeof item === 'string') out.push({ path: item, type: 'unknown' });
    }
    return out;
  }
  for (const [k, v] of Object.entries(obj)) {
    const next = prefixPath ? `${prefixPath}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length > 0) {
      flattenStateEntries(v, next, out);
    } else {
      out.push({ path: next, type: typeof v });
    }
  }
  return out;
}

function collectSceneInfo(node, out = { ids: [], labels: [], options: [] }) {
  if (!node || typeof node !== 'object') return out;
  if (node.id) out.ids.push(String(node.id));
  if (node.label) out.labels.push(String(node.label));
  if (node.text) out.labels.push(String(node.text));
  if (node.title) out.labels.push(String(node.title));
  if (node.placeholder) out.labels.push(String(node.placeholder));
  if (Array.isArray(node.options)) out.options.push(JSON.stringify(node.options));
  if (Array.isArray(node.children)) {
    for (const ch of node.children) collectSceneInfo(ch, out);
  }
  return out;
}

function wordsOf(str) {
  return String(str)
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length >= 2);
}

/**
 * Extracts per-request DSL slot candidates (`bind`, `action`, `options`, quotes, ranges, scene IDs)
 * aligned to Qwen BPE token boundaries for speculative drafting.
 */
export function prepareRequestSpecContext({
  tokenizer,
  messages = null,
  promptIds = null,
  eosIds = [151645, 151643],
} = {}) {
  const anchors = getTokenizerAnchors(tokenizer);
  if (!anchors) return null;

  const eosSet = new Set(Array.isArray(eosIds) ? eosIds.map(Number) : [Number(eosIds)]);
  const encodeAfter = (anchorStr, restStr) => {
    const anchor = encodeIds(tokenizer, anchorStr);
    const full = encodeIds(tokenizer, `${anchorStr}${restStr}`);
    if (anchor.length !== 1 || full.length <= 1 || full[0] !== anchor[0]) return null;
    const seq = [];
    for (let i = 1; i < full.length; i += 1) {
      if (eosSet.has(full[i])) break;
      seq.push(full[i]);
    }
    return seq.length > 0 ? seq : null;
  };

  let promptText = '';
  if (typeof messages?.[1]?.content === 'string') {
    promptText = messages[1].content;
  } else if (Array.isArray(messages)) {
    promptText = messages.map((m) => (typeof m?.content === 'string' ? m.content : '')).join('\n');
  } else if (promptIds?.length && typeof tokenizer.decode === 'function') {
    promptText = tokenizer.decode(promptIds, { skip_special_tokens: false });
  }
  const { ctx, request } = parseUserContextAndRequest(promptText);

  const stateEntries = flattenStateEntries(ctx?.state);
  const actions = Array.isArray(ctx?.actions) ? ctx.actions.map(String) : [];
  const candidateIds = Array.isArray(ctx?.candidateIds) ? ctx.candidateIds.map(String) : [];
  const sceneInfo = collectSceneInfo(ctx?.scene);

  const quoted = [];
  const quotedSet = new Set();
  for (const m of request.matchAll(/"([^"\n]{1,64})"|'([^'\n]{1,64})'/g)) {
    const q = m[1] ?? m[2];
    if (q && !quotedSet.has(q)) {
      quotedSet.add(q);
      quoted.push(q);
    }
  }
  for (const s of sceneInfo.labels) {
    if (s && !quotedSet.has(s)) {
      quotedSet.add(s);
      quoted.push(s);
    }
  }

  const listSnip = [];
  for (const lm of request.matchAll(/(?:"[^"\n]{1,32}"(?:\s*,\s*(?:or\s+|and\s+)?|\s+(?:or|and)\s+))+"[^"\n]{1,32}"/gi)) {
    const items = [...lm[0].matchAll(/"([^"\n]{1,32})"/g)].map((x) => x[1]);
    if (items.length >= 2) listSnip.push(JSON.stringify(items));
  }

  const rangeAfterMin = [];
  for (const rm of request.matchAll(/(?:from|between|min)\s+(-?\d+(?:\.\d+)?)\s+(?:to|and|max)\s+(-?\d+(?:\.\d+)?)(?:[^.\n]{0,24}?step(?:\s+of)?\s+(-?\d+(?:\.\d+)?))?/gi)) {
    const step = rm[3] ? ` step=${rm[3]}` : '';
    const seq = encodeAfter(' min', `=${rm[1]} max=${rm[2]}${step}\n`);
    if (seq) rangeAfterMin.push(seq);
  }

  let layoutAfterCreate = null;
  if (!ctx?.scene) {
    for (const lay of ['column', 'row', 'card', 'grid', 'dashboard']) {
      if (new RegExp(`\\b${lay}\\b`, 'i').test(request)) {
        layoutAfterCreate = encodeAfter(' create', ` ${lay}\n`);
        break;
      }
    }
  }

  const bindCands = stateEntries
    .map((e) => ({ name: e.path, words: wordsOf(e.path), valType: e.type, seq: encodeAfter(' bind', `=${e.path}`) }))
    .filter((c) => c.seq);

  const actionCands = actions
    .map((a) => ({ name: a, words: wordsOf(a), seq: encodeAfter(' action', `=${a}`) }))
    .filter((c) => c.seq);

  const optionsCands = [...sceneInfo.options, ...listSnip]
    .map((o) => ({ words: wordsOf(o), seq: encodeAfter(' options', `=${o}\n`) }))
    .filter((c) => c.seq);

  const quotedCands = [];
  for (const q of quoted) {
    const seq = encodeAfter('="', `${q}"`);
    const seqNl = encodeAfter('="', `${q}"\n`);
    if (seq) quotedCands.push({ name: q, words: wordsOf(q), seq, seqNl });
  }

  const sceneIdCands = [...sceneInfo.ids, ...candidateIds]
    .map((id) => ({ name: id, words: wordsOf(id), seq: encodeAfter('set', ` ${id}`) }))
    .filter((c) => c.seq);

  return {
    anchors,
    layoutAfterCreate,
    bindCands,
    actionCands,
    optionsCands,
    quotedCands,
    sceneIdCands,
    rangeAfterMin,
    decodeLine(generated) {
      if (typeof tokenizer.decode !== 'function' || !generated?.length) return '';
      let start = 0;
      for (let i = generated.length - 1; i >= 0; i -= 1) {
        if (anchors.nlToks.has(generated[i])) {
          start = i + 1;
          break;
        }
      }
      const slice = generated.slice(start);
      return slice.length ? tokenizer.decode(slice, { skip_special_tokens: false }).toLowerCase() : '';
    },
  };
}

function pickBestSlotCandidate(cands, generated, lineText, cap, kind = null) {
  if (!cands?.length) return null;
  const lineWords = lineText ? new Set(wordsOf(lineText)) : null;
  let best = null;
  let bestScore = -1e9;
  for (let i = 0; i < cands.length; i += 1) {
    const c = cands[i];
    const used = containsSubseq(generated, c.seq) || (c.seqNl && containsSubseq(generated, c.seqNl));
    let score = used ? -100 : 0;
    if (lineWords && c.words?.length) {
      for (const w of c.words) {
        if (lineWords.has(w) || (w.length >= 3 && lineText.includes(w))) score += 10;
      }
    }
    if (kind === 'bind') {
      if (lineText.startsWith('toggle') && c.valType === 'boolean') score += 8;
      else if (lineText.startsWith('slider') && c.valType === 'number') score += 8;
      else if ((lineText.startsWith('input') || lineText.startsWith('select')) && c.valType === 'string') score += 4;
    }
    if (kind === 'quote' && (lineText.startsWith('heading') || lineText.startsWith('text')) && c.seqNl) {
      score += 1;
    }
    score -= i * 0.01;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  if (!best) return null;
  if (kind === 'quote' && (lineText.startsWith('heading') || lineText.startsWith('text')) && best.seqNl) {
    return best.seqNl.slice(0, cap);
  }
  return best.seq.slice(0, cap);
}

function matchPartialSlotPrefix(anchorTok, cands, generated, requestContext, cap, kind = null) {
  if (anchorTok === null || !cands?.length) return null;
  const gLen = generated.length;
  for (let dist = 1; dist <= 3 && dist < gLen; dist += 1) {
    if (generated[gLen - 1 - dist] === anchorTok) {
      const matched = [];
      for (const c of cands) {
        if (c.seq.length > dist) {
          let ok = true;
          for (let j = 0; j < dist; j += 1) {
            if (c.seq[j] !== generated[gLen - dist + j]) {
              ok = false;
              break;
            }
          }
          if (ok) matched.push({ ...c, seq: c.seq.slice(dist), seqNl: null });
        }
      }
      if (matched.length > 0) {
        return pickBestSlotCandidate(matched, generated, requestContext.decodeLine(generated), cap, kind);
      }
    }
  }
  return null;
}

function matchRequestSlot(generated, cap, requestContext, eosSet) {
  const { anchors } = requestContext;
  if (!anchors) return null;
  const lastTok = generated[generated.length - 1];
  const prevTok = generated.length >= 2 ? generated[generated.length - 2] : -1;

  let raw = null;
  if (lastTok === anchors.createTok && requestContext.layoutAfterCreate) {
    raw = requestContext.layoutAfterCreate.slice(0, cap);
  } else if (lastTok === anchors.bindTok && requestContext.bindCands.length) {
    raw = pickBestSlotCandidate(requestContext.bindCands, generated, requestContext.decodeLine(generated), cap, 'bind');
  } else if (lastTok === anchors.actionTok && requestContext.actionCands.length) {
    raw = pickBestSlotCandidate(requestContext.actionCands, generated, requestContext.decodeLine(generated), cap, 'action');
  } else if (lastTok === anchors.optionsTok && requestContext.optionsCands.length) {
    raw = pickBestSlotCandidate(requestContext.optionsCands, generated, requestContext.decodeLine(generated), cap, 'options');
  } else if (lastTok === anchors.minTok && requestContext.rangeAfterMin.length) {
    raw = requestContext.rangeAfterMin[0].slice(0, cap);
  } else if (lastTok === anchors.attrQTok && anchors.attrNameToks.has(prevTok) && requestContext.quotedCands.length) {
    raw = pickBestSlotCandidate(requestContext.quotedCands, generated, requestContext.decodeLine(generated), cap, 'quote');
  } else if (requestContext.sceneIdCands.length) {
    for (const { nl, bare } of anchors.editTrigs) {
      const hitNl = nl.length > 0 && endsWithSeq(generated, nl);
      const hitBare =
        !hitNl &&
        bare.length > 0 &&
        generated.length > bare.length &&
        endsWithSeq(generated, bare) &&
        anchors.nlToks.has(generated[generated.length - bare.length - 1]);
      if (hitNl || hitBare) {
        raw = pickBestSlotCandidate(requestContext.sceneIdCands, generated, requestContext.decodeLine(generated), cap, 'scene');
        break;
      }
    }
  }
  if (!raw) {
    raw =
      matchPartialSlotPrefix(anchors.bindTok, requestContext.bindCands, generated, requestContext, cap, 'bind') ??
      matchPartialSlotPrefix(anchors.actionTok, requestContext.actionCands, generated, requestContext, cap, 'action') ??
      matchPartialSlotPrefix(anchors.optionsTok, requestContext.optionsCands, generated, requestContext, cap, 'options');
  }
  if (!raw?.length) return null;
  const clean = [];
  for (const tok of raw) {
    if (eosSet.has(tok)) break;
    clean.push(tok);
  }
  return clean.length > 0 ? clean : null;
}

/**
 * Creates a hybrid zero-GPU drafter combining optional request DSL slots, recent self/prompt n-grams, and a static DSL table.
 */
export function createHybridSpeculativeDrafter({
  entries = DSL_NGRAM_ENTRIES,
  eosIds = [151645, 151643],
  maxDraftTokens = 7,
  minConfidence = 0.55,
  maxMatchN = 5,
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

    if (requestContext) {
      const slotHit = matchRequestSlot(generatedSoFarIds, cap, requestContext, eosSet);
      if (slotHit) return slotHit;
    }

    // Prefer longest match (n=5..2), searching recent self-output before prompt.
    const topN = Math.min(maxMatchN, generatedSoFarIds.length);
    for (let n = topN; n >= 2; n -= 1) {
      const stepCap = n >= 3 ? cap : Math.min(4, cap);
      const selfHit = findHaystackMatch(generatedSoFarIds, generatedSoFarIds, n, stepCap, eosSet);
      if (selfHit) return selfHit;
      const promptHit = findHaystackMatch(promptIds, generatedSoFarIds, n, stepCap, eosSet);
      if (promptHit) return promptHit;
    }

    // Fallback: greedy static DSL n-gram rollout with confidence gating.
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

/**
 * Builds the compact per-request sorted list of token IDs >= baseVocabSize for hybrid lm_head.
 */
export function buildActiveExtraVocabIds({
  tokenizer,
  messages,
  rawPromptIds = [],
  baseVocabSize = DSL_EXTRA_VOCAB_BASE_LIMIT,
  baseExtraIds = DSL_EXTRA_VOCAB_IDS,
  eosIds = [151645, 151643],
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
  for (const id of rawPromptIds) addId(id);

  const userContent = typeof messages?.[1]?.content === 'string'
    ? messages[1].content
    : Array.isArray(messages)
      ? messages.map((m) => (typeof m?.content === 'string' ? m.content : '')).join('\n')
      : '';

  if (userContent && typeof tokenizer?.encode === 'function') {
    const words = new Set();
    const addWord = (w) => {
      if (!w || w.length > 32) return;
      words.add(w);
      const low = w.toLowerCase();
      words.add(low);
      words.add(low[0].toUpperCase() + low.slice(1));
    };
    for (const match of userContent.matchAll(/[A-Za-z0-9_\u0080-\uFFFF]+/g)) {
      const w = match[0];
      addWord(w);
      for (const part of w.split(/(?=[A-Z])/)) {
        if (part.length >= 2) addWord(part);
      }
    }
    for (const match of userContent.matchAll(/[^\s"'`,{}\[\]()=:;<>!?]{1,32}/g)) {
      words.add(match[0]);
    }

    if (words.size > 0) {
      const chunks = [];
      for (const w of words) {
        chunks.push(w, `a ${w}`, `=${w}`, `-${w}`, `"${w}`, `${w}"`, `a ${w}" `, `${w}"\n`, `.${w}`);
      }
      const encoded = tokenizer.encode(chunks.join('\n'), { add_special_tokens: false });
      for (const id of encoded) addId(id);
    }
  }

  if (outSet.size === 0) return [0];
  return Array.from(outSet).sort((a, b) => a - b);
}
