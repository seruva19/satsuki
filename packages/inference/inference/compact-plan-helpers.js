import { LINE_PLAN_VERSION } from '@satsuki/ir/contracts/line-grammar.js';

export const COMPACT_PLAN_PREFIX_TEXT = LINE_PLAN_VERSION;

function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Resolves and verifies the exact token IDs for a compact-plan prefix.
 */
export function resolveForcedPrefixIds(tokenizer, prefixText = COMPACT_PLAN_PREFIX_TEXT) {
  const raw = tokenizer.encode(prefixText, { add_special_tokens: false });
  const ids = Array.from(raw, Number);
  const decoded = tokenizer.decode(ids, { skip_special_tokens: true });
  if (decoded !== prefixText) {
    throw new Error(
      `Forced prefix round-trip mismatch: expected ${JSON.stringify(prefixText)}, got ${JSON.stringify(decoded)}`,
    );
  }
  return ids;
}

/**
 * Concatenates forced prefix token IDs onto `input_ids` and extends `attention_mask` with `1n`.
 * Does not mutate the original `inputs` tensors.
 */
export function appendPrefixToInputs(inputs, prefixIds, TensorCtor) {
  if (!prefixIds?.length) return inputs;
  const origIds = inputs.input_ids;
  const batchSize = origIds.dims?.[0] ?? 1;
  if (batchSize !== 1) {
    throw new Error(`appendPrefixToInputs only supports batch_size=1, got ${batchSize}`);
  }
  const promptLen = origIds.dims[1];
  const totalLen = promptLen + prefixIds.length;

  const nextIdsData = new BigInt64Array(totalLen);
  for (let i = 0; i < promptLen; i += 1) {
    nextIdsData[i] = BigInt(origIds.data[i]);
  }
  for (let i = 0; i < prefixIds.length; i += 1) {
    nextIdsData[promptLen + i] = BigInt(prefixIds[i]);
  }

  const nextMaskData = new BigInt64Array(totalLen);
  if (inputs.attention_mask?.data) {
    for (let i = 0; i < promptLen; i += 1) {
      nextMaskData[i] = BigInt(inputs.attention_mask.data[i]);
    }
  } else {
    nextMaskData.fill(1n, 0, promptLen);
  }
  nextMaskData.fill(1n, promptLen, totalLen);

  return {
    ...inputs,
    input_ids: new TensorCtor('int64', nextIdsData, [1, totalLen]),
    attention_mask: new TensorCtor('int64', nextMaskData, [1, totalLen]),
  };
}

/**
 * Incrementally decodes newly emitted compact-plan tokens and detects terminal
 * plan states without decoding the complete output on every token.
 */
export class IncrementalCompactPlanTracker {
  constructor({ tokenizer, eosIds = [], initialText = '', prefixText = COMPACT_PLAN_PREFIX_TEXT, onLine = null } = {}) {
    this.tokenizer = tokenizer;
    this.prefixText = prefixText;
    const specialIds = tokenizer?.all_special_ids ?? [];
    this.ignoreIds = new Set([...eosIds, ...specialIds].map(Number));
    this.committedLines = [];
    this.carryText = initialText;
    this.pendingTokens = [];
    this.stoppedReason = null;
    this.tokenCount = 0;
    this.onLine = onLine;
  }

  pushToken(rawTokenId) {
    if (this.stoppedReason) return true;
    const tokenId = Number(rawTokenId);
    if (this.ignoreIds.has(tokenId)) return false;

    this.tokenCount += 1;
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
        if (this.onLine) {
          this.onLine(parts[i], this.committedLines.length, this.committedLines.join('\n'));
        }
      }
      this.carryText = parts[parts.length - 1];
      this.pendingTokens = [];
    }

    const activeLine = this.pendingTokens.length ? combined : this.carryText;
    if (
      /^end\s*$/.test(activeLine) ||
      (this.committedLines.length > 0 && /^end\s*$/.test(this.committedLines[this.committedLines.length - 1]))
    ) {
      this.stoppedReason = 'end';
      return true;
    }

    const unsupportedFirstLine = `${this.prefixText} unsupported`;
    if (
      (this.committedLines.length === 1 &&
        this.committedLines[0] === unsupportedFirstLine &&
        /^reason "(?:[^"\\\n]|\\.)+"\s*$/.test(activeLine)) ||
      (this.committedLines.length === 2 &&
        this.committedLines[0] === unsupportedFirstLine &&
        /^reason "(?:[^"\\\n]|\\.)+"\s*$/.test(this.committedLines[1]) &&
        activeLine.trim() === '')
    ) {
      this.stoppedReason = 'unsupported_reason';
      return true;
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
    const activeLine = this.carryText + chunk;
    return [...this.committedLines, activeLine].join('\n');
  }
}

export function finalizeCompactPlanText(rawDecoded, prefixText = COMPACT_PLAN_PREFIX_TEXT) {
  const trimmed = String(rawDecoded ?? '').trim();
  const unsupportedPattern = new RegExp(`^${escapeRegExp(prefixText)} unsupported\\nreason "(?:[^"\\\\\\n]|\\\\.)+"$`);
  if (unsupportedPattern.test(trimmed)) {
    return `${trimmed}\nend`;
  }
  return trimmed;
}

function encodeSpecIds(tokenizer, text) {
  try {
    return Array.from(tokenizer.encode(text, { add_special_tokens: false }), Number);
  } catch {
    return [];
  }
}

const COMPACT_PLAN_ANCHOR_CACHE = new WeakMap();

function getCompactPlanAnchors(tokenizer) {
  if (!tokenizer || typeof tokenizer.encode !== 'function') return null;
  let cached = COMPACT_PLAN_ANCHOR_CACHE.get(tokenizer);
  if (cached) return cached;
  const tok1 = (s) => {
    const ids = encodeSpecIds(tokenizer, s);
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
    .map((v) => ({ verb: v, nl: encodeSpecIds(tokenizer, `\n${v}`), bare: encodeSpecIds(tokenizer, v) }))
    .filter((p) => p.nl.length > 0 || p.bare.length > 0);

  const controlMap = new Map();
  for (const [ctrl, attr] of [
    ['heading', ' text="'],
    ['text', ' text="'],
    ['card', ' title="'],
    ['input', ' label="'],
    ['select', ' label="'],
    ['slider', ' label="'],
    ['toggle', ' label="'],
    ['button', ' label="'],
  ]) {
    for (const prefixStr of [ctrl, ` ${ctrl}`]) {
      const id = tok1(prefixStr);
      if (id !== null) controlMap.set(id, { ctrl, attr });
    }
  }

  cached = {
    createTok: tok1(' create'),
    bindTok: tok1(' bind'),
    actionTok: tok1(' action'),
    optionsTok: tok1(' options'),
    minTok: tok1(' min'),
    attrQTok: tok1('="'),
    jsonColonQTok: tok1('":"'),
    closeQTok: tok1('"'),
    spaceTok: tok1(' '),
    attrNameToks,
    editTrigs,
    controlMap,
    nlToks,
  };
  COMPACT_PLAN_ANCHOR_CACHE.set(tokenizer, cached);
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

function collectSceneInfo(node, out = { ids: [], nodes: [], labels: [], options: [] }) {
  if (!node || typeof node !== 'object') return out;
  if (node.root && typeof node.root === 'object') {
    collectSceneInfo(node.root, out);
  }
  if (node.id) {
    const id = String(node.id);
    const labelText = node.label ?? node.text ?? node.title ?? node.placeholder ?? '';
    out.ids.push(id);
    out.nodes.push({
      id,
      type: node.type ? String(node.type) : '',
      labelText: String(labelText),
    });
  }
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
 * Extracts per-request compact-plan DSL slot candidates (`bind`, `action`, `options`,
 * quotes, ranges, scene IDs) aligned to tokenizer boundaries for speculative drafting.
 */
export function prepareCompactPlanSpecContext({
  tokenizer,
  messages = null,
  promptIds = null,
  eosIds = [151645, 151643],
} = {}) {
  const anchors = getCompactPlanAnchors(tokenizer);
  if (!anchors) return null;

  const eosSet = new Set(Array.isArray(eosIds) ? eosIds.map(Number) : [Number(eosIds)]);
  const encodeAfter = (anchorStr, restStr) => {
    const anchor = encodeSpecIds(tokenizer, anchorStr);
    const full = encodeSpecIds(tokenizer, `${anchorStr}${restStr}`);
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
  const listSnipSet = new Set();
  const pushListSnip = (items) => {
    if (items.length < 2) return;
    const json = JSON.stringify(items);
    if (!listSnipSet.has(json)) {
      listSnipSet.add(json);
      listSnip.push(json);
    }
  };
  for (const lm of request.matchAll(/(?:"[^"\n]{1,32}"(?:\s*,\s*(?:or\s+|and\s+)?|\s+(?:or|and)\s+))+"[^"\n]{1,32}"/gi)) {
    const items = [...lm[0].matchAll(/"([^"\n]{1,32})"/g)].map((x) => x[1]);
    pushListSnip(items);
  }
  for (const um of request.matchAll(/\boptions?\s*(?::|\s)\s*([^).\n;]{3,120})/gi)) {
    const body = um[1].split(/\b(?:bound\s+to|default|value|selected|bind)\b/i)[0];
    const items = body
      .split(/\s*,\s*|\s+\bor\b\s+|\s+\band\b\s+/i)
      .map((s) => s.trim().replace(/^["']|["']$/g, '').trim())
      .filter((s) => s.length >= 1 && s.length <= 32 && !/\s{2,}/.test(s));
    pushListSnip(items);
  }

  const rangeAfterMin = [];
  for (const rm of request.matchAll(/(?:(?:from|between|min)\s+|\(\s*)(-?\d+(?:\.\d+)?)\s*(?:to|and|max|[-–])\s*(-?\d+(?:\.\d+)?)(?:[^.\n)]{0,24}?step(?:\s+of)?\s+(-?\d+(?:\.\d+)?))?/gi)) {
    const step = rm[3] ? ` step=${rm[3]}` : '';
    const seq = encodeAfter(' min', `=${rm[1]} max=${rm[2]}${step}\n`);
    if (seq) rangeAfterMin.push({ min: rm[1], max: rm[2], step: rm[3] ?? '', seq, fullSeq: encodeSpecIds(tokenizer, ` min=${rm[1]} max=${rm[2]}${step}\n`) });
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
    .map((e) => ({
      name: e.path,
      words: wordsOf(e.path),
      valType: e.type,
      seq: encodeAfter(' bind', `=${e.path}`),
      fullSeq: encodeSpecIds(tokenizer, ` bind=${e.path}`),
    }))
    .filter((c) => c.seq);

  const actionCands = actions
    .map((a) => ({
      name: a,
      words: wordsOf(a),
      seq: encodeAfter(' action', `=${a}`),
      fullSeq: encodeSpecIds(tokenizer, ` action=${a}`),
    }))
    .filter((c) => c.seq);

  const optionsCands = [...sceneInfo.options, ...listSnip]
    .map((o) => ({
      words: wordsOf(o),
      seq: encodeAfter(' options', `=${o}\n`),
      fullSeq: encodeSpecIds(tokenizer, ` options=${o}\n`),
    }))
    .filter((c) => c.seq);

  const sceneLabelSet = new Set(sceneInfo.labels);
  const quotedCands = [];
  for (const q of quoted) {
    const seq = encodeAfter('="', `${q}"`);
    const seqNl = encodeAfter('="', `${q}"\n`);
    const seqJson = encodeAfter('":"', `${q}"}\n`);
    if (seq) {
      quotedCands.push({
        name: q,
        words: wordsOf(q),
        inScene: sceneLabelSet.has(q),
        seq,
        seqNl,
        seqJson,
      });
    }
  }

  const requestLower = request.toLowerCase();
  const requestWords = new Set(wordsOf(request));
  const sceneNodeMap = new Map(sceneInfo.nodes.map((n) => [n.id, n]));
  const allSceneIds = Array.from(new Set([...sceneInfo.ids, ...candidateIds]));
  const sceneIdCands = allSceneIds
    .map((id) => {
      const node = sceneNodeMap.get(id);
      const idWords = wordsOf(id);
      const labelWords = node?.labelText ? wordsOf(node.labelText) : [];
      let reqScore = 0;
      if (node?.labelText && requestLower.includes(node.labelText.toLowerCase())) reqScore += 30;
      if (requestLower.includes(id.toLowerCase())) reqScore += 25;
      for (const w of idWords) {
        if (requestWords.has(w)) reqScore += 5;
      }
      for (const w of labelWords) {
        if (requestWords.has(w)) reqScore += 4;
      }
      if (node?.type && requestWords.has(node.type.toLowerCase())) reqScore += 6;
      return {
        name: id,
        type: node?.type ?? '',
        words: [...idWords, ...labelWords],
        reqScore,
        seq: encodeAfter('set', ` ${id}`),
      };
    })
    .filter((c) => c.seq);

  const controlAttrSeqs = new Map();
  for (const [tokId, meta] of anchors.controlMap.entries()) {
    const attrIds = encodeSpecIds(tokenizer, meta.attr);
    if (attrIds.length) controlAttrSeqs.set(tokId, { ...meta, attrIds });
  }

  return {
    anchors,
    requestLower,
    layoutAfterCreate,
    bindCands,
    actionCands,
    optionsCands,
    quotedCands,
    sceneIdCands,
    rangeAfterMin,
    controlAttrSeqs,
    encodeText: (s) => encodeSpecIds(tokenizer, s),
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

function pickBestSlotCandidateObj(cands, generated, lineText, kind = null) {
  if (!cands?.length) return null;
  const trimmedLine = lineText ? lineText.trimStart() : '';
  const lineWords = trimmedLine ? new Set(wordsOf(trimmedLine)) : null;
  let best = null;
  let bestScore = -1e9;
  for (let i = 0; i < cands.length; i += 1) {
    const c = cands[i];
    const used =
      containsSubseq(generated, c.seq) ||
      (c.seqNl && containsSubseq(generated, c.seqNl)) ||
      (c.seqJson && containsSubseq(generated, c.seqJson));
    let score = used ? -100 : 0;
    if (typeof c.reqScore === 'number') score += c.reqScore;
    if (lineWords && c.words?.length) {
      for (const w of c.words) {
        if (lineWords.has(w) || (w.length >= 3 && trimmedLine.includes(w))) score += 10;
      }
    }
    if (kind === 'bind') {
      if (trimmedLine.startsWith('toggle') && c.valType === 'boolean') score += 8;
      else if (trimmedLine.startsWith('slider') && c.valType === 'number') score += 8;
      else if ((trimmedLine.startsWith('input') || trimmedLine.startsWith('select')) && c.valType === 'string') score += 4;
    }
    if (kind === 'quote' && (trimmedLine.startsWith('heading') || trimmedLine.startsWith('text') || trimmedLine.startsWith('card')) && c.seqNl) {
      score += 1;
    }
    if (kind === 'json_quote' && c.inScene) {
      score -= 20;
    }
    score -= i * 0.01;
    if (score > bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

function buildFollowupAfterQuote(ctrl, quoteText, generated, requestContext, cap) {
  if (cap <= 0) return [];
  const lineHint = `${ctrl} ${quoteText || ''}`.toLowerCase();
  if (ctrl === 'heading' || ctrl === 'text' || ctrl === 'card') {
    return requestContext.encodeText('\n').slice(0, cap);
  }
  if (ctrl === 'button') {
    const act = pickBestSlotCandidateObj(requestContext.actionCands, generated, lineHint, 'action');
    if (act?.fullSeq?.length) return act.fullSeq.slice(0, cap);
    return [];
  }
  if (ctrl === 'input') {
    const qLow = (quoteText || '').toLowerCase();
    const idx = qLow ? requestContext.requestLower.indexOf(qLow) : -1;
    const windowStr = idx >= 0 ? requestContext.requestLower.slice(idx, idx + 120) : requestContext.requestLower;
    if (windowStr.includes('placeholder') && !lineHint.includes('placeholder')) {
      const phSeq = requestContext.encodeText(' placeholder="');
      const phCand = requestContext.quotedCands.find(
        (c) => c.name.toLowerCase() !== qLow && !containsSubseq(generated, c.seq) && windowStr.includes(c.name.toLowerCase()),
      );
      if (phCand) return [...phSeq, ...phCand.seq].slice(0, cap);
      return phSeq.slice(0, cap);
    }
  }
  if (ctrl === 'input' || ctrl === 'select' || ctrl === 'slider' || ctrl === 'toggle') {
    const bind = pickBestSlotCandidateObj(requestContext.bindCands, generated, lineHint, 'bind');
    if (bind?.fullSeq?.length) {
      const out = [...bind.fullSeq];
      if (out.length < cap && ctrl === 'slider' && requestContext.rangeAfterMin.length) {
        const range = requestContext.rangeAfterMin[0];
        if (range?.fullSeq?.length) out.push(...range.fullSeq);
      } else if (out.length < cap && ctrl === 'select' && requestContext.optionsCands.length) {
        const opt = pickBestSlotCandidateObj(requestContext.optionsCands, generated, lineHint, 'options');
        if (opt?.fullSeq?.length) out.push(...opt.fullSeq);
      }
      return out.slice(0, cap);
    }
  }
  return [];
}

function buildBindOrActionChain(kind, cand, generated, lineText, requestContext, cap) {
  const out = [...cand.seq];
  if (out.length >= cap) return out.slice(0, cap);
  const trimmed = lineText.trimStart();
  if (kind === 'bind') {
    if (trimmed.startsWith('slider') && requestContext.rangeAfterMin.length) {
      out.push(...requestContext.rangeAfterMin[0].fullSeq);
    } else if (trimmed.startsWith('select') && requestContext.optionsCands.length) {
      const opt = pickBestSlotCandidateObj(requestContext.optionsCands, generated, trimmed, 'options');
      if (opt?.fullSeq?.length) out.push(...opt.fullSeq);
    } else if (trimmed.startsWith('toggle') || trimmed.startsWith('input')) {
      out.push(...requestContext.encodeText('\n'));
    }
  } else if (kind === 'action') {
    const reqLow = requestContext.requestLower;
    const actLow = cand.name.toLowerCase();
    const idx = reqLow.indexOf(actLow);
    const win = idx >= 0 ? reqLow.slice(Math.max(0, idx - 60), idx + 40) : '';
    if (/\bstrong\b/.test(win)) {
      out.push(...requestContext.encodeText(' variant="strong"\n'));
    } else if (/\bquiet\b/.test(win)) {
      out.push(...requestContext.encodeText(' variant="quiet"\n'));
    } else {
      out.push(...requestContext.encodeText('\n'));
    }
  }
  return out.slice(0, cap);
}

function pickBestSlotCandidate(cands, generated, lineText, cap, kind = null, requestContext = null) {
  const best = pickBestSlotCandidateObj(cands, generated, lineText, kind);
  if (!best) return null;
  const trimmedLine = lineText ? lineText.trimStart() : '';
  if (kind === 'json_quote' && best.seqJson) {
    return best.seqJson.slice(0, cap);
  }
  if (kind === 'quote') {
    const ctrl = trimmedLine.split(/\s+/)[0] || '';
    if ((ctrl === 'heading' || ctrl === 'text' || ctrl === 'card') && best.seqNl) {
      return best.seqNl.slice(0, cap);
    }
    if (requestContext && best.seq.length < cap) {
      if (trimmedLine.includes('placeholder=')) {
        const bind = pickBestSlotCandidateObj(requestContext.bindCands, generated, trimmedLine, 'bind');
        if (bind?.fullSeq?.length) {
          return [...best.seq, ...bind.fullSeq, ...requestContext.encodeText('\n')].slice(0, cap);
        }
      } else {
        const tail = buildFollowupAfterQuote(ctrl, best.name, generated, requestContext, cap - best.seq.length);
        if (tail.length) return [...best.seq, ...tail].slice(0, cap);
      }
    }
    return best.seq.slice(0, cap);
  }
  if ((kind === 'bind' || kind === 'action') && requestContext) {
    return buildBindOrActionChain(kind, best, generated, trimmedLine, requestContext, cap);
  }
  return best.seq.slice(0, cap);
}

function matchPartialSlotPrefix(anchorTok, cands, generated, requestContext, cap, kind = null, maxDist = 4) {
  if (anchorTok === null || !cands?.length) return null;
  const gLen = generated.length;
  for (let dist = 1; dist <= maxDist && dist < gLen; dist += 1) {
    if (generated[gLen - 1 - dist] === anchorTok) {
      const matched = [];
      for (const c of cands) {
        const baseSeq = kind === 'json_quote' && c.seqJson ? c.seqJson : c.seq;
        if (baseSeq && baseSeq.length > dist) {
          let ok = true;
          for (let j = 0; j < dist; j += 1) {
            if (baseSeq[j] !== generated[gLen - dist + j]) {
              ok = false;
              break;
            }
          }
          if (ok) {
            matched.push({
              ...c,
              seq: baseSeq.slice(dist),
              seqNl: c.seqNl && c.seqNl.length > dist ? c.seqNl.slice(dist) : null,
              seqJson: c.seqJson && c.seqJson.length > dist ? c.seqJson.slice(dist) : null,
            });
          }
        }
      }
      if (matched.length > 0) {
        return pickBestSlotCandidate(matched, generated, requestContext.decodeLine(generated), cap, kind, requestContext);
      }
    }
  }
  return null;
}

function matchPartialEditSceneId(anchors, sceneIdCands, generated, requestContext, cap) {
  if (!sceneIdCands?.length) return null;
  const gLen = generated.length;
  for (let dist = 1; dist <= 5 && dist < gLen; dist += 1) {
    const prefixSlice = generated.slice(0, gLen - dist);
    let hitTrig = false;
    for (const { nl, bare } of anchors.editTrigs) {
      if (nl.length > 0 && endsWithSeq(prefixSlice, nl)) {
        hitTrig = true;
        break;
      }
      if (
        bare.length > 0 &&
        prefixSlice.length > bare.length &&
        endsWithSeq(prefixSlice, bare) &&
        anchors.nlToks.has(prefixSlice[prefixSlice.length - bare.length - 1])
      ) {
        hitTrig = true;
        break;
      }
    }
    if (!hitTrig) continue;
    const matched = [];
    for (const c of sceneIdCands) {
      if (c.seq.length > dist) {
        let ok = true;
        for (let j = 0; j < dist; j += 1) {
          if (c.seq[j] !== generated[gLen - dist + j]) {
            ok = false;
            break;
          }
        }
        if (ok) matched.push({ ...c, seq: c.seq.slice(dist) });
      }
    }
    if (matched.length > 0) {
      return pickBestSlotCandidate(matched, generated, requestContext.decodeLine(generated), cap, 'scene', requestContext);
    }
  }
  return null;
}

/**
 * Matches compact-plan DSL slots against the current generated token prefix
 * for zero-GPU lossless speculative drafting.
 */
export function matchCompactPlanRequestSlot(generated, cap, requestContext, eosSet) {
  const { anchors } = requestContext ?? {};
  if (!anchors || !generated?.length) return null;
  const lastTok = generated[generated.length - 1];
  const prevTok = generated.length >= 2 ? generated[generated.length - 2] : -1;

  let raw = null;
  if (lastTok === anchors.createTok && requestContext.layoutAfterCreate) {
    raw = requestContext.layoutAfterCreate.slice(0, cap);
  } else if (lastTok === anchors.bindTok && requestContext.bindCands.length) {
    raw = pickBestSlotCandidate(requestContext.bindCands, generated, requestContext.decodeLine(generated), cap, 'bind', requestContext);
  } else if (lastTok === anchors.actionTok && requestContext.actionCands.length) {
    raw = pickBestSlotCandidate(requestContext.actionCands, generated, requestContext.decodeLine(generated), cap, 'action', requestContext);
  } else if (lastTok === anchors.optionsTok && requestContext.optionsCands.length) {
    raw = pickBestSlotCandidate(requestContext.optionsCands, generated, requestContext.decodeLine(generated), cap, 'options', requestContext);
  } else if (lastTok === anchors.minTok && requestContext.rangeAfterMin.length) {
    raw = requestContext.rangeAfterMin[0].seq.slice(0, cap);
  } else if (lastTok === anchors.attrQTok && anchors.attrNameToks.has(prevTok) && requestContext.quotedCands.length) {
    raw = pickBestSlotCandidate(requestContext.quotedCands, generated, requestContext.decodeLine(generated), cap, 'quote', requestContext);
  } else if (lastTok === anchors.jsonColonQTok && requestContext.quotedCands.length) {
    raw = pickBestSlotCandidate(requestContext.quotedCands, generated, requestContext.decodeLine(generated), cap, 'json_quote', requestContext);
  } else if (requestContext.controlAttrSeqs?.has(lastTok)) {
    const lineText = requestContext.decodeLine(generated).trimStart();
    const meta = requestContext.controlAttrSeqs.get(lastTok);
    if (lineText === meta.ctrl) {
      const out = [...meta.attrIds];
      if (out.length < cap && requestContext.quotedCands.length) {
        const qCand = pickBestSlotCandidateObj(requestContext.quotedCands, generated, lineText, 'quote');
        if (qCand) {
          const isLeaf = meta.ctrl === 'heading' || meta.ctrl === 'text' || meta.ctrl === 'card';
          if (isLeaf && qCand.seqNl) {
            out.push(...qCand.seqNl);
          } else {
            out.push(...qCand.seq);
            if (out.length < cap) {
              out.push(...buildFollowupAfterQuote(meta.ctrl, qCand.name, generated, requestContext, cap - out.length));
            }
          }
        }
      }
      raw = out.slice(0, cap);
    }
  } else if (lastTok === anchors.closeQTok) {
    const lineText = requestContext.decodeLine(generated).trimStart();
    const ctrl = lineText.split(/\s+/)[0] || '';
    if (['heading', 'text', 'card', 'input', 'select', 'slider', 'toggle', 'button'].includes(ctrl)) {
      if (lineText.includes('placeholder="')) {
        const bind = pickBestSlotCandidateObj(requestContext.bindCands, generated, lineText, 'bind');
        if (bind?.fullSeq?.length) raw = bind.fullSeq.slice(0, cap);
      } else if (!lineText.includes('variant="')) {
        const qMatch = lineText.match(/"([^"]+)"\s*$/);
        const tail = buildFollowupAfterQuote(ctrl, qMatch ? qMatch[1] : '', generated, requestContext, cap);
        if (tail.length) raw = tail;
      }
    }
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
        raw = pickBestSlotCandidate(requestContext.sceneIdCands, generated, requestContext.decodeLine(generated), cap, 'scene', requestContext);
        break;
      }
    }
  }
  if (!raw) {
    raw =
      matchPartialSlotPrefix(anchors.bindTok, requestContext.bindCands, generated, requestContext, cap, 'bind') ??
      matchPartialSlotPrefix(anchors.actionTok, requestContext.actionCands, generated, requestContext, cap, 'action') ??
      matchPartialSlotPrefix(anchors.optionsTok, requestContext.optionsCands, generated, requestContext, cap, 'options') ??
      matchPartialSlotPrefix(anchors.attrQTok, requestContext.quotedCands, generated, requestContext, cap, 'quote') ??
      matchPartialSlotPrefix(anchors.jsonColonQTok, requestContext.quotedCands, generated, requestContext, cap, 'json_quote') ??
      matchPartialEditSceneId(anchors, requestContext.sceneIdCands, generated, requestContext, cap);
  }
  if (!raw?.length) return null;
  const clean = [];
  for (const tok of raw) {
    if (eosSet?.has(tok)) break;
    clean.push(tok);
  }
  return clean.length > 0 ? clean : null;
}
