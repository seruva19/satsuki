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
