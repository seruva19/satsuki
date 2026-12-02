import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { AutoTokenizer, Tensor, env } from '@huggingface/transformers';
import {
  argmaxFp16ExcludingEos,
  createFastWebGpuDecoder,
  extractContextPrefixIds,
  isExactTokenPrefix,
} from '../showcase/fast-decoder.js';
import {
  buildActiveExtraVocabIds,
  buildKvCropOnnxBytes,
  cropCpuKvMap,
  createHybridSpeculativeDrafter,
  prepareRequestSpecContext,
} from '../showcase/speculative-helpers.js';
import { buildSatsukiMessages } from '../training/data/satsuki-vocab.mjs';
import {
  BlockEosLogitsProcessor,
  EXPECTED_FORCED_PREFIX_IDS,
  IncrementalDslTracker,
  SATSUKI_PREFIX_TEXT,
  SatsukiStoppingCriteria,
  appendPrefixToInputs,
  createSingleFlightController,
  finalizeDslText,
  loadShowcaseWebGpuModel,
  resolveForcedPrefixIds,
} from '../showcase/runtime-helpers.js';

function createMockTokenizer(vocabEntries) {
  const idToStr = new Map(vocabEntries);
  const strToId = new Map(vocabEntries.map(([id, s]) => [s, id]));
  return {
    all_special_ids: [151645, 151643],
    encode(text) {
      if (strToId.has(text)) return [strToId.get(text)];
      throw new Error(`Mock encode missing: ${text}`);
    },
    decode(ids, { skip_special_tokens = true } = {}) {
      const joined = ids
        .filter((id) => !(skip_special_tokens && (id === 151645 || id === 151643)))
        .map((id) => idToStr.get(Number(id)) ?? '')
        .join('');
      return joined;
    },
  };
}

test('IncrementalDslTracker + SatsukiStoppingCriteria handle create, edit, ambiguous, unsupported, split UTF-8, and abort', () => {
  const vocab = [
    [1, 'satsuki-compact-plan/1'],
    [2, ' create column\n'],
    [3, 'heading text="Hi'],
    [4, ' \\"World\\""\n'],
    [5, 'end'],
    [6, ' edit\nset h1 {"text":"New"'],
    [7, '}\nend'],
    [8, 'button label="Ok"\nend'],
    [9, ' unsupported\n'],
    [10, 'reason "no \\"video\\" tool"'],
    [11, ' ambiguous\nquestion "Which?"\ncandidates ["a","b"]\n'],
    [12, 'text text="\uFFFD'], // simulates incomplete split UTF-8 byte sequence + no flush yet
    [13, '\n\uFFFD'],          // newline followed by incomplete UTF-8 byte sequence
    [14, '🚀"'],               // completes split sequence when combined as [13, 14] -> "\n🚀\""
  ];

  const tok = {
    all_special_ids: [151645, 151643],
    decode(ids) {
      if (ids.length === 1 && ids[0] === 13) return '\n\uFFFD';
      if (ids.length === 2 && ids[0] === 13 && ids[1] === 14) return '\n🚀"';
      return ids.map((id) => vocab.find(([k]) => k === Number(id))?.[1] ?? '').join('');
    },
  };

  // 1. Standard create with escaped quotes
  {
    const lines = [];
    const tracker = new IncrementalDslTracker({
      tokenizer: tok,
      eosIds: [151645, 151643],
      initialText: SATSUKI_PREFIX_TEXT,
      onLine: (line) => lines.push(line),
    });
    const stop = new SatsukiStoppingCriteria({ promptLen: 3, tracker });
    const seq = [100n, 101n, 102n];
    for (const [tokId, expectedStop] of [[2n, false], [3n, false], [4n, false], [5n, true]]) {
      seq.push(tokId);
      assert.deepEqual(stop([seq]), [expectedStop]);
    }
    assert.equal(tracker.stoppedReason, 'end');
    assert.deepEqual(lines, [
      'satsuki-compact-plan/1 create column',
      'heading text="Hi \\"World\\""',
    ]);
    assert.equal(
      finalizeDslText(tracker.getTextSoFar()),
      'satsuki-compact-plan/1 create column\nheading text="Hi \\"World\\""\nend',
    );
  }

  // 2. Edit ending with "}\nend" in single token
  {
    const tracker = new IncrementalDslTracker({ tokenizer: tok, initialText: SATSUKI_PREFIX_TEXT });
    const stop = new SatsukiStoppingCriteria({ promptLen: 2, tracker });
    const seq = [10n, 20n, 6n];
    assert.deepEqual(stop([seq]), [false]);
    seq.push(7n);
    assert.deepEqual(stop([seq]), [true]);
    assert.equal(tracker.stoppedReason, 'end');
  }

  // 3. Quote + newline + end in single token ("Ok"\nend)
  {
    const tracker = new IncrementalDslTracker({ tokenizer: tok, initialText: SATSUKI_PREFIX_TEXT });
    const stop = new SatsukiStoppingCriteria({ promptLen: 1, tracker });
    const seq = [10n, 2n, 8n];
    assert.deepEqual(stop([seq]), [true]);
    assert.equal(tracker.stoppedReason, 'end');
  }

  // 4. Unsupported stops immediately on reason "..." with escaped quotes and finalizes with \nend
  {
    const tracker = new IncrementalDslTracker({ tokenizer: tok, initialText: SATSUKI_PREFIX_TEXT });
    const stop = new SatsukiStoppingCriteria({ promptLen: 1, tracker });
    const seq = [10n, 9n];
    assert.deepEqual(stop([seq]), [false]);
    seq.push(10n);
    assert.deepEqual(stop([seq]), [true]);
    assert.equal(tracker.stoppedReason, 'unsupported_reason');
    assert.equal(
      finalizeDslText(tracker.getTextSoFar()),
      'satsuki-compact-plan/1 unsupported\nreason "no \\"video\\" tool"\nend',
    );
  }

  // 5. Ambiguous outcome stops on end
  {
    const tracker = new IncrementalDslTracker({ tokenizer: tok, initialText: SATSUKI_PREFIX_TEXT });
    const stop = new SatsukiStoppingCriteria({ promptLen: 1, tracker });
    const seq = [10n, 11n];
    assert.deepEqual(stop([seq]), [false]);
    seq.push(5n);
    assert.deepEqual(stop([seq]), [true]);
    assert.equal(tracker.stoppedReason, 'end');
  }

  // 6. Split UTF-8 across newline does not flush incomplete U+FFFD prematurely
  {
    const lines = [];
    const tracker = new IncrementalDslTracker({
      tokenizer: tok,
      initialText: SATSUKI_PREFIX_TEXT,
      onLine: (line) => lines.push(line),
    });
    assert.equal(tracker.pushToken(2), false); // commits header line
    assert.equal(lines.length, 1);
    assert.equal(tracker.pushToken(13), false); // "\n\uFFFD" must NOT split/emit yet
    assert.equal(lines.length, 1);
    assert.equal(tracker.pushToken(14), false); // completes "\n🚀\"" -> now splits and emits blank line
    assert.equal(lines.length, 2);
    assert.equal(tracker.pushToken(8), true); // 'button label="Ok"\nend' commits '🚀"button...' and stops on end
  }

  // 7. Cooperative abort immediately stops criterion
  {
    const tracker = new IncrementalDslTracker({ tokenizer: tok, initialText: SATSUKI_PREFIX_TEXT });
    const stop = new SatsukiStoppingCriteria({ promptLen: 1, tracker });
    stop.abort();
    assert.deepEqual(stop([[10n, 2n]]), [true]);
  }
});

test('BlockEosLogitsProcessor masks only eosIds and leaves other scores intact', () => {
  const proc = new BlockEosLogitsProcessor([151645, 151643], { profile: true });
  const logitsData = new Float32Array([0.1, 2.5, -1.0, 9.9, 4.2]);
  const eosProc = new BlockEosLogitsProcessor([1, 3], { profile: true });
  const out = eosProc([[1n, 2n]], { data: logitsData });
  assert.equal(out.data[0], logitsData[0]);
  assert.equal(out.data[1], -Infinity);
  assert.equal(out.data[2], logitsData[2]);
  assert.equal(out.data[3], -Infinity);
  assert.ok(Math.abs(out.data[4] - 4.2) < 1e-6);
  assert.equal(eosProc.calls, 1);
  assert.ok(proc);
});

test('appendPrefixToInputs concatenates prefix IDs and attention mask without mutating inputs', () => {
  const mockTok = createMockTokenizer([[82, SATSUKI_PREFIX_TEXT]]);
  assert.deepEqual(resolveForcedPrefixIds(mockTok), [82]);

  const origIds = new Tensor('int64', new BigInt64Array([10n, 20n, 30n]), [1, 3]);
  const origMask = new Tensor('int64', new BigInt64Array([1n, 1n, 1n]), [1, 3]);
  const next = appendPrefixToInputs({ input_ids: origIds, attention_mask: origMask }, [82, 1862], Tensor);

  assert.deepEqual(origIds.dims, [1, 3]);
  assert.deepEqual(next.input_ids.dims, [1, 5]);
  assert.deepEqual(next.attention_mask.dims, [1, 5]);
  assert.deepEqual(Array.from(next.input_ids.data), [10n, 20n, 30n, 82n, 1862n]);
  assert.deepEqual(Array.from(next.attention_mask.data), [1n, 1n, 1n, 1n, 1n]);
});

test('Real tokenizer resolves exact forced prefix token IDs when local artifact exists', async () => {
  const modelDir = resolve('artifacts/satsuki-qwen3-0.6b-webgpu');
  if (!existsSync(resolve(modelDir, 'tokenizer.json'))) return;

  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = './artifacts/';
  const tok = await AutoTokenizer.from_pretrained('satsuki-qwen3-0.6b-webgpu');
  const ids = resolveForcedPrefixIds(tok);
  assert.deepEqual(ids, EXPECTED_FORCED_PREFIX_IDS);
});

test('createSingleFlightController serializes work, supersedes stale queued jobs, and supports abort', async () => {
  const sf = createSingleFlightController();
  const executed = [];
  let releaseFirst;
  const firstGate = new Promise((r) => {
    releaseFirst = r;
  });

  const job1 = sf.begin(1);
  const p1 = job1.run(async (entry) => {
    executed.push('start:1');
    await firstGate;
    return entry.aborted ? { aborted: true, reason: entry.reason } : { ok: 1 };
  });
  await Promise.resolve(); // let job1 enter in-flight state

  // Queue job 2 then immediately supersede with job 3 before job 1 finishes
  const job2 = sf.begin(2);
  const p2 = job2.run(async () => {
    executed.push('start:2');
    return { ok: 2 };
  });

  const job3 = sf.begin(3);
  const p3 = job3.run(async () => {
    executed.push('start:3');
    return { ok: 3 };
  });

  releaseFirst();
  const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
  assert.equal(r1.aborted, true);
  assert.equal(r1.reason, 'superseded');
  assert.equal(r2.aborted, true);
  assert.equal(r3.ok, 3);
  assert.deepEqual(executed, ['start:1', 'start:3']);

  // Explicit abort on queued job 4
  const job4 = sf.begin(4);
  sf.abort(4, 'reset');
  const r4 = await job4.run(async () => {
    executed.push('start:4');
    return { ok: 4 };
  });
  assert.equal(r4.aborted, true);
  assert.equal(r4.reason, 'reset');
  assert.deepEqual(executed, ['start:1', 'start:3']);
});


test('argmaxFp16ExcludingEos handles FP16 bit patterns (-0/+0, negatives, Inf, NaN, ties) and Float32Array', () => {
  // FP16 bit encodings:
  // +0.0 = 0x0000, -0.0 = 0x8000, -1.0 = 0xBC00, +1.0 = 0x3C00, +2.0 = 0x4000
  // -Inf = 0xFC00, +Inf = 0x7C00, NaN = 0x7E00
  const eos = new Set([1, 5]);
  const arr1 = new Uint16Array([
    0x7e00, // idx 0: NaN (skip)
    0x7c00, // idx 1: +Inf (EOS, skip)
    0xbc00, // idx 2: -1.0
    0x8000, // idx 3: -0.0
    0x0000, // idx 4: +0.0 (tie with idx 3 -> first max wins => 3)
    0x4000, // idx 5: +2.0 (EOS, skip)
  ]);
  assert.equal(argmaxFp16ExcludingEos(arr1, eos), 3);

  const arr2 = new Uint16Array([0xfc00, 0xbc00, 0x3c00, 0x4000, 0x4000]);
  assert.equal(argmaxFp16ExcludingEos(arr2, new Set()), 3);

  const arrNeg = new Uint16Array([0xfc00, 0xc000 /* -2.0 */, 0xbc00 /* -1.0 */]);
  assert.equal(argmaxFp16ExcludingEos(arrNeg, new Set()), 2);

  const f32 = new Float32Array([Number.NaN, 100.0, -5.0, 2.5, 2.5]);
  assert.equal(argmaxFp16ExcludingEos(f32, new Set([1])), 3);
});

test('isExactTokenPrefix and extractContextPrefixIds match real tokenizer chat template prefixes', async () => {
  assert.equal(isExactTokenPrefix([1, 2, 3, 4], [1, 2]), true);
  assert.equal(isExactTokenPrefix([1, 2], [1, 2]), false);
  assert.equal(isExactTokenPrefix([1, 2, 3], []), false);
  assert.equal(isExactTokenPrefix([1, 2, 3], [1, 9]), false);

  const modelDir = resolve('artifacts/satsuki-qwen3-0.6b-webgpu');
  if (!existsSync(resolve(modelDir, 'tokenizer.json'))) return;

  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = './artifacts/';
  const tok = await AutoTokenizer.from_pretrained('satsuki-qwen3-0.6b-webgpu');

  const messages = buildSatsukiMessages({
    request: 'Change the title to "Live Console".',
    state: { filters: { query: 'abc' } },
    actions: ['applyFilters'],
    currentSpec: {
      version: 'satsuki-spec/1',
      root: { id: 'col', type: 'column', children: [{ id: 'h1', type: 'heading', text: 'Old' }] },
    },
  });
  const inputs = tok.apply_chat_template(messages, {
    add_generation_prompt: true,
    enable_thinking: false,
    tokenize: true,
    return_dict: true,
    return_tensors: 'pt',
  });
  const fullPromptIds = [...Array.from(inputs.input_ids.data, Number), ...EXPECTED_FORCED_PREFIX_IDS];
  const { systemPrefixIds, contextPrefixIds } = extractContextPrefixIds(tok, messages, fullPromptIds);
  assert.ok(systemPrefixIds && systemPrefixIds.length >= 32, 'Expected systemPrefixIds >= 32 tokens');
  assert.ok(contextPrefixIds && contextPrefixIds.length > systemPrefixIds.length, 'Expected contextPrefixIds > systemPrefixIds');
  assert.equal(isExactTokenPrefix(fullPromptIds, systemPrefixIds), true);
  assert.equal(isExactTokenPrefix(fullPromptIds, contextPrefixIds), true);
});

test('createFastWebGpuDecoder manages KV-prefix slots, GPU buffer disposal, logits/next_token_id, and abort cleanly', async () => {
  const sysText = '<|im_start|>system\n' + 'sys '.repeat(40) + '<|im_end|>\n';
  const ctxA = '<|im_start|>user\nContext: {"scene":"A",' + '"k":"v",'.repeat(20) + '}';
  const ctxB = '<|im_start|>user\nContext: {"scene":"B",' + '"k":"w",'.repeat(20) + '}';

  // Map distinct token chunks for deterministic mock tokenization
  const tokenMap = new Map();
  let nextVocabId = 100;
  function getIdsForWords(str) {
    const words = str.split(/(\s+)/).filter(Boolean);
    return words.map((w) => {
      if (!tokenMap.has(w)) tokenMap.set(w, nextVocabId++);
      return tokenMap.get(w);
    });
  }

  // Reserve special/output IDs 1..10
  const OUT_CREATE = 2; // ' create column\n'
  const OUT_ITEM = 3;   // 'heading text="A"\n'
  const OUT_END = 4;    // 'end'
  const EOS_A = 151645;
  const EOS_B = 151643;

  const mockTok = {
    all_special_ids: [EOS_A, EOS_B],
    apply_chat_template(messages, opts) {
      const sysMsg = messages[0].content;
      const usrMsg = messages[1].content;
      const text = `<|im_start|>system\n${sysMsg}<|im_end|>\n<|im_start|>user\n${usrMsg}<|im_end|>\n<|im_start|>assistant\n`;
      if (opts?.tokenize === false) return text;
      const ids = getIdsForWords(text);
      return {
        input_ids: new Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
      };
    },
    encode(str) {
      return getIdsForWords(str);
    },
    decode(ids) {
      return ids
        .map((id) => {
          if (id === 82) return 'satsuki-compact-plan/1';
          if (id === OUT_CREATE) return ' create column\n';
          if (id === OUT_ITEM) return 'heading text="A"\n';
          if (id === OUT_END) return 'end';
          return '';
        })
        .join('');
    },
  };

  function makeFakeSession({ useGpuArgMax = false } = {}) {
    const liveGpuTensors = new Set();
    const disposedLog = [];
    const runCalls = [];
    let tensorSeq = 0;

    const makeGpuTensor = (tag, seqLen) => {
      const obj = {
        id: ++tensorSeq,
        tag,
        location: 'gpu-buffer',
        dims: [1, 2, seqLen, 4],
        dispose() {
          liveGpuTensors.delete(obj);
          disposedLog.push(obj.id);
        },
      };
      liveGpuTensors.add(obj);
      return obj;
    };

    const session = {
      inputNames: ['input_ids', 'attention_mask', 'past_key_values.0.key', 'past_key_values.0.value'],
      outputNames: [useGpuArgMax ? 'next_token_id' : 'logits', 'present.0.key', 'present.0.value'],
      inputMetadata: [
        { name: 'past_key_values.0.key', shape: ['batch_size', 2, 'past_sequence_length', 4] },
      ],
      async run(feeds) {
        const pastKey = feeds['past_key_values.0.key'];
        const pastLen = pastKey?.dims?.[2] ?? 0;
        const curLen = feeds.input_ids.dims[1];
        const totalLen = pastLen + curLen;
        runCalls.push({ curLen, pastLen, totalLen, pastId: pastKey?.id ?? null });

        // Assert cached tensors used as inputs were NOT already disposed
        if (pastKey?.location === 'gpu-buffer') {
          assert.equal(liveGpuTensors.has(pastKey), true, `Input GPU tensor ${pastKey.id} was already disposed!`);
        }

        // Determine scripted next token based on last input token
        const lastIn = Number(feeds.input_ids.data[curLen - 1]);
        let nextTok = OUT_CREATE;
        if (lastIn === OUT_CREATE) nextTok = OUT_ITEM;
        else if (lastIn === OUT_ITEM) nextTok = OUT_END;

        const out = {
          'present.0.key': makeGpuTensor('k', totalLen),
          'present.0.value': makeGpuTensor('v', totalLen),
        };
        if (useGpuArgMax) {
          out.next_token_id = { location: 'cpu', dims: [1], data: new BigInt64Array([BigInt(nextTok)]) };
        } else {
          const logits = new Uint16Array(151936);
          logits[EOS_A] = 0x7c00; // +Inf on EOS must be skipped!
          logits[nextTok] = 0x4000; // +2.0
          out.logits = { location: 'cpu', dims: [1, 1, 151936], data: logits };
        }
        return out;
      },
    };
    return { session, liveGpuTensors, disposedLog, runCalls };
  }

  // Case A: logits mode + system/scene KV cache hit + eviction + cleanup
  {
    const { session, liveGpuTensors, runCalls } = makeFakeSession({ useGpuArgMax: false });
    const decoder = createFastWebGpuDecoder({
      model: { sessions: { model: session }, config: { num_key_value_heads: 2, head_dim: 4 } },
      tokenizer: mockTok,
      TensorCtor: Tensor,
      eosIds: [EOS_A, EOS_B],
      forcedPrefixIds: [82],
      speculative: false,
    });

    const msgA1 = [
      { role: 'system', content: 'sys '.repeat(40) },
      { role: 'user', content: `Context: { "scene": "A", ${'"k": "v", '.repeat(20)} }\nRequest: edit 1` },
    ];
    const msgA2 = [
      { role: 'system', content: 'sys '.repeat(40) },
      { role: 'user', content: `Context: { "scene": "A", ${'"k": "v", '.repeat(20)} }\nRequest: edit 2` },
    ];
    const msgB = [
      { role: 'system', content: 'sys '.repeat(40) },
      { role: 'user', content: `Context: { "scene": "B", ${'"k": "w", '.repeat(20)} }\nRequest: edit 3` },
    ];

    const r1 = await decoder.generate({ messages: msgA1 });
    assert.equal(r1.aborted, false);
    assert.equal(r1.text, 'satsuki-compact-plan/1 create column\nheading text="A"\nend');
    assert.equal(r1.kvCacheSlot, 'scene');
    // Only systemCache (2) + sceneCache (2) = 4 GPU tensors should remain alive!
    assert.equal(liveGpuTensors.size, 4);

    // Second request on same scene A should hit sceneCache directly (0 extra cache rebuilds)
    const callsBefore2 = runCalls.length;
    const r2 = await decoder.generate({ messages: msgA2 });
    assert.equal(r2.kvCacheSlot, 'scene');
    assert.equal(r2.kvCacheHitLen, r1.kvCacheHitLen);
    assert.equal(runCalls[callsBefore2].pastLen, r1.kvCacheHitLen);
    assert.equal(liveGpuTensors.size, 4);

    // Request on scene B should hit systemCache first, evict scene A GPU buffers cleanly, and cache scene B
    const r3 = await decoder.generate({ messages: msgB });
    assert.equal(r3.kvCacheSlot, 'scene');
    assert.equal(liveGpuTensors.size, 4);

    // One-off create request (no "scene": in Context) must hit systemCache in 1 prefill pass and preserve scene B
    const msgCreate = [
      { role: 'system', content: 'sys '.repeat(40) },
      { role: 'user', content: `Context: { "state": { ${'"f": 1, '.repeat(25)} } }\nRequest: create ui` },
    ];
    const sysLen = decoder.getCacheStats().systemSeqLen;
    const sceneLenBefore = decoder.getCacheStats().sceneSeqLen;
    const callsBeforeCreate = runCalls.length;
    const rCreate = await decoder.generate({ messages: msgCreate });
    assert.equal(rCreate.kvCacheSlot, 'system');
    assert.equal(rCreate.kvCacheHitLen, sysLen);
    assert.equal(runCalls[callsBeforeCreate].pastLen, sysLen);
    assert.equal(runCalls.length - callsBeforeCreate, rCreate.decodeSteps);
    assert.equal(decoder.getCacheStats().sceneSeqLen, sceneLenBefore);
    assert.equal(liveGpuTensors.size, 4);

    // Mid-generation abort must not leak transient buffers and must keep cached prefix intact
    const abortSignal = { aborted: false };
    const rAbort = await decoder.generate({
      messages: msgB,
      abortSignal,
      onToken: () => { abortSignal.aborted = true; },
    });
    assert.equal(rAbort.aborted, true);
    assert.equal(liveGpuTensors.size, 4);

    decoder.dispose();
    assert.equal(liveGpuTensors.size, 0);
  }

  // Case B: GPU ArgMax (`next_token_id`) path
  {
    const { session, liveGpuTensors } = makeFakeSession({ useGpuArgMax: true });
    const decoder = createFastWebGpuDecoder({
      model: { sessions: { model: session }, config: { num_key_value_heads: 2, head_dim: 4 } },
      tokenizer: mockTok,
      TensorCtor: Tensor,
      eosIds: [EOS_A, EOS_B],
      forcedPrefixIds: [82],
      speculative: false,
    });
    assert.equal(decoder.getCacheStats().hasGpuArgMax, true);
    const r = await decoder.generate({
      messages: [
        { role: 'system', content: 'sys '.repeat(40) },
        { role: 'user', content: `Context: {"scene":"X",${'"k":"v",'.repeat(20)}}\nRequest: go` },
      ],
    });
    assert.equal(r.hasGpuArgMax, true);
    assert.equal(r.text, 'satsuki-compact-plan/1 create column\nheading text="A"\nend');
    decoder.dispose();
    assert.equal(liveGpuTensors.size, 0);
  }
});


test('buildKvCropOnnxBytes and cropCpuKvMap produce valid Slice graph and preserve leading KV tokens', () => {
  const bytes = buildKvCropOnnxBytes({ numLayers: 2, kvHeads: 4, headDim: 3 });
  assert.ok(bytes instanceof Uint8Array);
  assert.ok(bytes.length > 200);
  const text = Buffer.from(bytes).toString('latin1');
  for (const marker of ['kv_crop', 'ends', 'starts', 'axes', 'Slice', 'past_key_values.0.key', 'present.1.value']) {
    assert.ok(text.includes(marker), `Expected ONNX bytes to include ${marker}`);
  }

  const kvIn = {
    'past_key_values.0.key': new Tensor('float16', new Uint16Array([
      1, 2, 3, 4, 5, 6, 7, 8, 9, // head 0: 3 seq x 3 dim
      11, 12, 13, 14, 15, 16, 17, 18, 19, // head 1: 3 seq x 3 dim
    ]), [1, 2, 3, 3]),
  };
  const cropped = cropCpuKvMap(kvIn, 2, Tensor);
  assert.deepEqual(Array.from(cropped['past_key_values.0.key'].dims), [1, 2, 2, 3]);
  assert.deepEqual(
    Array.from(cropped['past_key_values.0.key'].data),
    [1, 2, 3, 4, 5, 6, 11, 12, 13, 14, 15, 16],
  );
});

test('createHybridSpeculativeDrafter prioritizes self over prompt, rolls static n-grams, and filters EOS', () => {
  const drafter = createHybridSpeculativeDrafter({
    entries: [
      ['10,11', 20, 0.9],
      ['20', 21, 0.8],
      ['21', 151645, 0.99], // EOS must be skipped
      ['30', 31, 0.4],     // below minConfidence
    ],
    eosIds: [151645, 151643],
    maxDraftTokens: 4,
    minConfidence: 0.55,
  });

  // Self match (10, 11 -> 88, 89) must override prompt match (10, 11 -> 77, 78)
  assert.deepEqual(
    drafter.draft([10, 11, 77, 78], [5, 10, 11, 88, 89, 10, 11], 4),
    [88, 89, 10, 11],
  );
  // Prompt match when self has no repeat
  assert.deepEqual(
    drafter.draft([1, 40, 41, 42, 151645, 99], [40, 41], 4),
    [42], // stopped cleanly before EOS 151645
  );
  // Static rollout stops before EOS 151645
  assert.deepEqual(drafter.draft([], [10, 11], 4), [20, 21]);
  // Confidence below threshold yields empty draft
  assert.deepEqual(drafter.draft([], [30], 4), []);
});

test('createFastWebGpuDecoder speculative path preserves exact parity, crops KV accurately, and avoids GPU leaks', async () => {
  const EOS_A = 151645;
  const baseTok = createMockTokenizer([
    [82, 'satsuki-compact-plan/1'],
    [10, ' create column\n'],
    [11, 'heading'],
    [12, ' text="A"'],
    [13, '\nbutton'],
    [14, ' label="Go"'],
    [15, ' action=go'],
    [16, '\nend'],
    [17, 'extra'],
  ]);
  const mockTok = {
    ...baseTok,
    apply_chat_template(messages, opts) {
      const text = `<|im_start|>system\n${messages[0].content}<|im_end|>\n<|im_start|>user\n${messages[1].content}<|im_end|>\n<|im_start|>assistant\n`;
      if (opts?.tokenize === false) return text;
      const ids = Array.from({ length: 12 }, (_, i) => 100 + i);
      return {
        input_ids: new Tensor('int64', BigInt64Array.from(ids, BigInt), [1, ids.length]),
      };
    },
  };
  const targetSeq = [10, 11, 12, 13, 14, 15, 16]; // 7 tokens emitted cleanly, stopping at 16 ('\nend')

  function makeSpecSession({ forceSeqOutOne = false } = {}) {
    const liveGpuTensors = new Set();
    const calls = [];
    const cropCalls = [];
    let nextId = 1;
    const makeGpuTensor = (tag, seqLen) => {
      const obj = {
        id: nextId++,
        tag,
        dims: [1, 2, seqLen, 4],
        location: 'gpu-buffer',
        dispose() { liveGpuTensors.delete(obj); },
      };
      liveGpuTensors.add(obj);
      return obj;
    };

    const predictNext = (tokId) => {
      if (tokId === 82) return 10;
      const idx = targetSeq.indexOf(tokId);
      if (idx >= 0 && idx + 1 < targetSeq.length) return targetSeq[idx + 1];
      return 17;
    };

    const session = {
      inputNames: ['input_ids', 'attention_mask', 'past_key_values.0.key', 'past_key_values.0.value'],
      outputNames: ['logits', 'present.0.key', 'present.0.value'],
      inputMetadata: [{ name: 'past_key_values.0.key', shape: ['batch_size', 2, 'past_seq', 4] }],
      async run(feeds) {
        const stepIds = Array.from(feeds.input_ids.data, Number);
        const pastLen = feeds['past_key_values.0.key'].dims[2];
        const totalLen = pastLen + stepIds.length;
        calls.push({ stepIds, pastLen, totalLen });

        const rows = (forceSeqOutOne || stepIds.length > 8) ? 1 : stepIds.length;
        const logits = new Uint16Array(rows * 151936);
        for (let r = 0; r < rows; r += 1) {
          const srcIdx = rows === 1 ? stepIds.length - 1 : r;
          const nextTok = predictNext(stepIds[srcIdx]);
          logits[r * 151936 + EOS_A] = 0x7c00;
          logits[r * 151936 + nextTok] = 0x4000;
        }
        return {
          logits: { location: 'cpu', dims: [1, rows, 151936], data: logits },
          'present.0.key': makeGpuTensor('k', totalLen),
          'present.0.value': makeGpuTensor('v', totalLen),
        };
      },
    };

    const cropKvFn = async (kvMap, keepLen) => {
      cropCalls.push({ fromLen: kvMap['past_key_values.0.key'].dims[2], keepLen });
      return {
        'past_key_values.0.key': makeGpuTensor('crop_k', keepLen),
        'past_key_values.0.value': makeGpuTensor('crop_v', keepLen),
      };
    };

    return { session, cropKvFn, liveGpuTensors, calls, cropCalls };
  }

  const msgs = [
    { role: 'system', content: 'sys '.repeat(40) },
    { role: 'user', content: `Context: {"state":{}}\nRequest: create` },
  ];

  // 1. Baseline non-speculative output
  const sBase = makeSpecSession();
  const decBase = createFastWebGpuDecoder({
    model: { sessions: { model: sBase.session }, config: { num_key_value_heads: 2, head_dim: 4 } },
    tokenizer: mockTok,
    TensorCtor: Tensor,
    eosIds: [EOS_A],
    forcedPrefixIds: [82],
    speculative: false,
    cropKvFn: sBase.cropKvFn,
  });
  await decBase.warmup();
  const baseRes = await decBase.generate({ messages: msgs, useKvCache: false });

  // 2. Speculative with scripted drafter: partial accept (step 1: [11, 99]), full accept (step 2: [13, 14]),
  // and mid-draft '\nend' hit (step 3: [16, 17] -> stops at 16 without emitting 17 or cropping)
  const scriptedDrafter = {
    draft(_prompt, genSoFar) {
      const last = genSoFar.at(-1);
      if (last === 10) return [11, 99]; // 11 hits, 99 misses -> 1 accept, crop needed
      if (last === 12) return [13, 14]; // both hit -> 2 accepts + bonus 15, NO crop
      if (last === 15) return [16, 17]; // 16 triggers '\nend', must stop before 17, NO crop
      return [];
    },
  };
  const sSpec = makeSpecSession();
  const decSpec = createFastWebGpuDecoder({
    model: { sessions: { model: sSpec.session }, config: { num_key_value_heads: 2, head_dim: 4 } },
    tokenizer: mockTok,
    TensorCtor: Tensor,
    eosIds: [EOS_A],
    forcedPrefixIds: [82],
    speculative: true,
    specDrafter: scriptedDrafter,
    cropKvFn: sSpec.cropKvFn,
  });
  await decSpec.warmup();
  assert.equal(decSpec.getCacheStats().supportsSpecLogits, true);
  const warmupCropCount = sSpec.cropCalls.length;
  const callsBeforeGen = sSpec.calls.length;
  assert.equal(warmupCropCount, 1);

  const specRes = await decSpec.generate({ messages: msgs, useKvCache: false });
  assert.equal(specRes.text, baseRes.text);
  assert.deepEqual(specRes.generatedTokenIds, baseRes.generatedTokenIds);
  assert.equal(specRes.specEnabled, true);
  assert.equal(specRes.specForwardSteps, 3);
  assert.equal(specRes.specDraftedTokens, 6);
  assert.equal(specRes.specAcceptedTokens, 4); // 11 + 13 + 14 + 16
  assert.equal(specRes.specCropCount, 1);      // ONLY step 1 needed crop!
  assert.equal(sSpec.cropCalls.length - warmupCropCount, 1);
  assert.equal(sSpec.cropCalls.at(-1).keepLen, sSpec.calls[callsBeforeGen + 1].pastLen + 2);
  assert.equal(sSpec.liveGpuTensors.size, 0);

  // 3. Stage B logits detection (rows=1) in warmup gracefully disables speculative drafting
  const sStageB = makeSpecSession({ forceSeqOutOne: true });
  const decStageB = createFastWebGpuDecoder({
    model: { sessions: { model: sStageB.session }, config: { num_key_value_heads: 2, head_dim: 4 } },
    tokenizer: mockTok,
    TensorCtor: Tensor,
    eosIds: [EOS_A],
    forcedPrefixIds: [82, 10],
    speculative: true,
    specDrafter: scriptedDrafter,
    cropKvFn: sStageB.cropKvFn,
  });
  await decStageB.warmup();
  assert.equal(decStageB.getCacheStats().supportsSpecLogits, false);
  const stageBRes = await decStageB.generate({ messages: msgs, useKvCache: false });
  assert.equal(stageBRes.specEnabled, false);
  assert.equal(sStageB.cropCalls.length, 0);
  assert.equal(sStageB.liveGpuTensors.size, 0);

  // 4. Mid-draft abort cleans up GPU tensors cleanly
  const abortController = new AbortController();
  const sAbort = makeSpecSession();
  const decAbort = createFastWebGpuDecoder({
    model: { sessions: { model: sAbort.session }, config: { num_key_value_heads: 2, head_dim: 4 } },
    tokenizer: mockTok,
    TensorCtor: Tensor,
    eosIds: [EOS_A],
    forcedPrefixIds: [82],
    speculative: true,
    specDrafter: scriptedDrafter,
    cropKvFn: sAbort.cropKvFn,
  });
  await decAbort.warmup();
  let seen = 0;
  const abortedRes = await decAbort.generate({
    messages: msgs,
    useKvCache: false,
    abortSignal: abortController.signal,
    onToken: () => {
      seen += 1;
      if (seen === 2) abortController.abort();
    },
  });
  assert.equal(abortedRes.aborted, true);
  assert.equal(sAbort.liveGpuTensors.size, 0);

  decBase.dispose();
  decSpec.dispose();
  decStageB.dispose();
  decAbort.dispose();
});

test('buildActiveExtraVocabIds captures prompt surface variants and excludes EOS IDs', async () => {
  const modelDir = resolve('artifacts/satsuki-qwen3-0.6b-webgpu');
  if (existsSync(resolve(modelDir, 'tokenizer.json'))) {
    env.allowRemoteModels = false;
    env.allowLocalModels = true;
    env.localModelPath = resolve('artifacts');
    const tok = await AutoTokenizer.from_pretrained('satsuki-qwen3-0.6b-webgpu', { local_files_only: true });
    const messages = [
      { role: 'system', content: 'sys' },
      { role: 'user', content: 'Context: {"scene":"control-plane"}\nRequest: Deploy Now with filter k and SLA 99.95%' },
    ];
    const extra = buildActiveExtraVocabIds({
      tokenizer: tok,
      messages,
      rawPromptIds: [151645, 20001],
      baseVocabSize: 16384,
      baseExtraIds: [151643, 17000],
      eosIds: [151645, 151643],
    });
    assert.ok(extra.includes(17000));
    assert.ok(extra.includes(20001));
    assert.ok(!extra.includes(151645));
    assert.ok(!extra.includes(151643));
    const expectedIds = [
      ...Array.from(tok.encode('=k', { add_special_tokens: false }), Number),
      ...Array.from(tok.encode('-plane', { add_special_tokens: false }), Number),
      ...Array.from(tok.encode('deploy', { add_special_tokens: false }), Number),
      ...Array.from(tok.encode('95%"\n', { add_special_tokens: false }), Number),
    ].filter((id) => id >= 16384);
    for (const id of expectedIds) {
      assert.ok(extra.includes(id), `Expected extra vocab to include ${id} (${tok.decode([id])})`);
    }
  } else {
    const mockTok = {
      encode(str) {
        return str.includes('=foo') ? [50, 22000] : [50];
      },
    };
    const extra = buildActiveExtraVocabIds({
      tokenizer: mockTok,
      messages: [{ role: 'system', content: 's' }, { role: 'user', content: 'foo' }],
      rawPromptIds: [21000, 151645],
      baseVocabSize: 16384,
      baseExtraIds: [18000],
      eosIds: [151645],
    });
    assert.deepEqual(extra, [18000, 21000, 22000]);
  }
});

test('createFastWebGpuDecoder remaps extra_vocab_ids identically in regular and speculative modes', async () => {
  const BASE_VOCAB = 64;
  const EOS_BASE = 2;
  const BIG_CREATE = 25000;
  const BIG_HEADING = 25010;
  const BIG_BUTTON = 25020;
  const BIG_END = 25030;
  const mockTok = {
    apply_chat_template(messages, opts) {
      const text = `<|im_start|>system\n${messages[0].content}<|im_end|>\n<|im_start|>user\n${messages[1].content}<|im_end|>\n<|im_start|>assistant\n`;
      if (opts?.tokenize === false) return text;
      return { input_ids: new Tensor('int64', BigInt64Array.from([3, 4, 5, 6], BigInt), [1, 4]) };
    },
    encode() { return [BIG_CREATE, BIG_HEADING, BIG_BUTTON, BIG_END]; },
    decode(ids) {
      const map = {
        8: 'satsuki-compact-plan/1',
        9: '9',
        [BIG_CREATE]: ' create column\n',
        [BIG_HEADING]: 'heading text="X"\n',
        [BIG_BUTTON]: 'button label="Go" action=go\n',
        [BIG_END]: 'end',
      };
      return ids.map((id) => map[id] ?? '').join('');
    },
  };

  const seqOrder = [BIG_CREATE, 9, BIG_HEADING, BIG_BUTTON, BIG_END];
  const predictNext = (tokId) => {
    if (tokId === 8) return BIG_CREATE;
    const idx = seqOrder.indexOf(tokId);
    return (idx >= 0 && idx + 1 < seqOrder.length) ? seqOrder[idx + 1] : 1;
  };

  const liveGpuTensors = new Set();
  let nextGpuId = 1;
  const makeGpu = (seqLen) => {
    const t = {
      id: nextGpuId++,
      dims: [1, 2, seqLen, 4],
      location: 'gpu-buffer',
      dispose() { liveGpuTensors.delete(t); },
    };
    liveGpuTensors.add(t);
    return t;
  };

  const session = {
    inputNames: ['input_ids', 'extra_vocab_ids', 'attention_mask', 'past_key_values.0.key', 'past_key_values.0.value'],
    outputNames: ['logits', 'present.0.key', 'present.0.value'],
    inputMetadata: [{ name: 'past_key_values.0.key', shape: ['batch_size', 2, 'past_seq', 4] }],
    async run(feeds) {
      const stepIds = Array.from(feeds.input_ids.data, Number);
      const extraIds = Array.from(feeds.extra_vocab_ids.data, Number);
      const totalLen = feeds['past_key_values.0.key'].dims[2] + stepIds.length;
      const rows = stepIds.length > 8 ? 1 : stepIds.length;
      const vocab = BASE_VOCAB + extraIds.length;
      const logits = new Uint16Array(rows * vocab);
      for (let r = 0; r < rows; r += 1) {
        const srcTok = stepIds[rows === 1 ? stepIds.length - 1 : r];
        const nextTok = predictNext(srcTok);
        const localIdx = nextTok < BASE_VOCAB ? nextTok : (BASE_VOCAB + extraIds.indexOf(nextTok));
        assert.ok(localIdx >= 0 && localIdx < vocab, `Token ${nextTok} missing from active vocab`);
        logits[r * vocab + EOS_BASE] = 0x7c00;
        logits[r * vocab + localIdx] = 0x4000;
      }
      return {
        logits: { location: 'cpu', dims: [1, rows, vocab], data: logits },
        'present.0.key': makeGpu(totalLen),
        'present.0.value': makeGpu(totalLen),
      };
    },
  };

  const cropKvFn = async (_kvMap, keepLen) => ({
    'past_key_values.0.key': makeGpu(keepLen),
    'past_key_values.0.value': makeGpu(keepLen),
  });

  const decoder = createFastWebGpuDecoder({
    model: { sessions: { model: session }, config: { num_key_value_heads: 2, head_dim: 4 } },
    tokenizer: mockTok,
    TensorCtor: Tensor,
    eosIds: [EOS_BASE],
    forcedPrefixIds: [8],
    baseVocabSize: BASE_VOCAB,
    speculative: true,
    specDrafter: {
      draft(_p, gen) {
        if (gen.at(-1) === BIG_CREATE) return [9, 15]; // 9 hits, 15 misses -> crop
        if (gen.at(-1) === BIG_HEADING) return [BIG_BUTTON, BIG_END]; // both hit -> no crop
        return [];
      },
    },
    cropKvFn,
  });

  await decoder.warmup();
  assert.equal(decoder.getCacheStats().hasExtraVocabIds, true);
  assert.equal(decoder.getCacheStats().baseVocabSize, BASE_VOCAB);

  const msgs = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'create' }];
  const regRes = await decoder.generate({ messages: msgs, useKvCache: false, speculative: false });
  const specRes = await decoder.generate({ messages: msgs, useKvCache: false, speculative: true });
  assert.equal(specRes.text, regRes.text);
  assert.deepEqual(specRes.generatedTokenIds, regRes.generatedTokenIds);
  assert.equal(specRes.specCropCount, 1);
  assert.ok(specRes.activeVocabSize > BASE_VOCAB);
  assert.equal(liveGpuTensors.size, 0);
  decoder.dispose();
});

test('loadShowcaseWebGpuModel prefers hybrid ONNX with shared externalData and falls back to standard', async () => {
  const calls = [];
  const fakeAutoModel = {
    async from_pretrained(modelId, opts) {
      calls.push({ modelId, opts });
      return { kind: opts.model_file_name ?? 'standard' };
    },
  };
  const cb = () => {};
  const hybridRes = await loadShowcaseWebGpuModel(fakeAutoModel, 'satsuki-qwen3-0.6b-webgpu', {
    progress_callback: cb,
  });
  assert.equal(hybridRes.modelVariant, 'hybrid');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].opts.model_file_name, 'model_hybrid');
  assert.equal(calls[0].opts.use_external_data_format, false);
  assert.deepEqual(calls[0].opts.session_options, {
    externalData: [{ path: 'model_q4f16.onnx_data', data: 'onnx/model_q4f16.onnx_data' }],
  });
  assert.equal(calls[0].opts.progress_callback, cb);

  // Fallback when hybrid ONNX is missing / fails
  const fallbackCalls = [];
  const origWarn = console.warn;
  console.warn = () => {};
  try {
    const failingAutoModel = {
      async from_pretrained(_modelId, opts) {
        fallbackCalls.push(opts);
        if (opts.model_file_name === 'model_hybrid') {
          throw new Error('404 Not Found: onnx/model_hybrid_q4f16.onnx');
        }
        return { kind: 'standard' };
      },
    };
    const fbRes = await loadShowcaseWebGpuModel(failingAutoModel, 'satsuki-qwen3-0.6b-webgpu');
    assert.equal(fbRes.modelVariant, 'standard');
    assert.equal(fbRes.model.kind, 'standard');
    assert.equal(fallbackCalls.length, 2);
    assert.equal(fallbackCalls[0].model_file_name, 'model_hybrid');
    assert.equal(fallbackCalls[1].model_file_name, undefined);
  } finally {
    console.warn = origWarn;
  }

  // Explicit preferHybrid: false skips hybrid attempt
  const stdCalls = [];
  const stdRes = await loadShowcaseWebGpuModel(
    {
      async from_pretrained(_id, opts) {
        stdCalls.push(opts);
        return { kind: 'standard' };
      },
    },
    'satsuki-qwen3-0.6b-webgpu',
    { preferHybrid: false },
  );
  assert.equal(stdRes.modelVariant, 'standard');
  assert.equal(stdCalls.length, 1);
  assert.equal(stdCalls[0].model_file_name, undefined);
});

test('buildActiveExtraVocabIds covers space-delimited symbol+quote boundary tokens like 0 * * * *', async () => {
  const localModelRoot = resolve('artifacts');
  const modelDir = resolve(localModelRoot, 'satsuki-qwen3-0.6b-webgpu');
  if (!existsSync(resolve(modelDir, 'tokenizer.json'))) return;

  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = `${localModelRoot}/`;
  const tok = await AutoTokenizer.from_pretrained('satsuki-qwen3-0.6b-webgpu');

  const promptMsgs = [
    { role: 'system', content: 'sys' },
    { role: 'user', content: 'Context: {"state":{"k8s":{"schedule":"0 * * * *"}}}\nRequest: placeholder "0 * * * *"' },
  ];
  const extraSet = new Set(buildActiveExtraVocabIds({ tokenizer: tok, messages: promptMsgs }));
  const targetIds = Array.from(
    tok.encode('placeholder="0 * * * *" bind=k8s.schedule', { add_special_tokens: false }),
    Number,
  );
  for (const tid of targetIds) {
    if (tid >= 16384) {
      assert.ok(extraSet.has(tid), `Expected token ${tid} (${JSON.stringify(tok.decode([tid]))}) in extraSet`);
    }
  }
});

test('warmup({ systemPrompt }) populates systemCache and avoids extra prefill on first generate()', async () => {
  const localModelRoot = resolve('artifacts');
  const modelDir = resolve(localModelRoot, 'satsuki-qwen3-0.6b-webgpu');
  if (!existsSync(resolve(modelDir, 'tokenizer.json'))) return;

  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = `${localModelRoot}/`;
  const tok = await AutoTokenizer.from_pretrained('satsuki-qwen3-0.6b-webgpu');

  const endIds = Array.from(tok.encode('\nend', { add_special_tokens: false }), Number);
  const runLog = [];
  const liveGpuTensors = new Set();
  const vocabSize = 151936;
  const session = {
    inputNames: ['input_ids', 'attention_mask', 'past_key_values.0.key', 'past_key_values.0.value'],
    outputNames: ['logits', 'present.0.key', 'present.0.value'],
    inputMetadata: [{ name: 'past_key_values.0.key', shape: ['batch_size', 2, 'past_seq', 4] }],
    async run(feeds) {
      const stepIds = Array.from(feeds.input_ids.data, Number);
      const pastLen = feeds['past_key_values.0.key'].dims[2];
      runLog.push({ pastLen, stepLen: stepIds.length });
      const rows = stepIds.length;
      const logits = new Uint16Array(rows * vocabSize);
      const nextTok = stepIds[stepIds.length - 1] === endIds[0] && endIds.length > 1 ? endIds[1] : endIds[0];
      for (let r = 0; r < rows; r += 1) {
        logits[r * vocabSize + nextTok] = 0x3c00;
      }
      const makeGpu = () => {
        const t = {
          type: 'float16',
          data: new Uint16Array(1 * 2 * (pastLen + stepIds.length) * 4),
          dims: [1, 2, pastLen + stepIds.length, 4],
          location: 'gpu-buffer',
          dispose() { liveGpuTensors.delete(t); },
        };
        liveGpuTensors.add(t);
        return t;
      };
      return {
        logits: { dims: [1, rows, vocabSize], data: logits, location: 'cpu', dispose() {} },
        'present.0.key': makeGpu(),
        'present.0.value': makeGpu(),
      };
    },
  };

  const sysPrompt = 'Translate the English request into exactly one canonical line Plan DSL Satsuki Compact Plan and no prose. Use only version satsuki-compact-plan/1. Outcomes: create,edit,ambiguous,unsupported.';
  const decoder = createFastWebGpuDecoder({
    model: { sessions: { model: session }, config: { num_hidden_layers: 1, num_key_value_heads: 2, head_dim: 4 } },
    tokenizer: tok,
    TensorCtor: Tensor,
    systemPrompt: sysPrompt,
    speculative: false,
  });

  await decoder.warmup();
  const stats = decoder.getCacheStats();
  assert.ok(stats.systemSeqLen >= 32, `expected systemSeqLen >= 32, got ${stats.systemSeqLen}`);

  const callsBeforeGen = runLog.length;
  const messages = [
    { role: 'system', content: sysPrompt },
    { role: 'user', content: 'Context: {"state":{}}\nRequest: create card' },
  ];
  const res = await decoder.generate({ messages, maxNewTokens: 8, speculative: false });
  assert.equal(res.kvCacheSlot, 'system');
  assert.equal(res.kvCacheHitLen, stats.systemSeqLen);
  // First call after warmup should immediately start from matched systemSeqLen (no redundant system prefill).
  assert.equal(runLog[callsBeforeGen].pastLen, stats.systemSeqLen);
  decoder.dispose();
  assert.equal(liveGpuTensors.size, 0);
});

test('prepareRequestSpecContext + createHybridSpeculativeDrafter drafts exact DSL slots and degrades safely', async () => {
  const safeDrafter = createHybridSpeculativeDrafter({ maxDraftTokens: 7 });
  assert.equal(prepareRequestSpecContext({ tokenizer: {}, messages: [] }), null);
  assert.ok(Array.isArray(safeDrafter.draft([1, 2], [82], 7, null)));

  const localModelRoot = resolve('artifacts');
  const modelDir = resolve(localModelRoot, 'satsuki-qwen3-0.6b-webgpu');
  if (!existsSync(resolve(modelDir, 'tokenizer.json'))) return;

  env.allowRemoteModels = false;
  env.allowLocalModels = true;
  env.localModelPath = `${localModelRoot}/`;
  const tok = await AutoTokenizer.from_pretrained('satsuki-qwen3-0.6b-webgpu');
  const enc = (s) => Array.from(tok.encode(s, { add_special_tokens: false }), Number);

  const messages = [
    { role: 'system', content: 'sys' },
    {
      role: 'user',
      content: 'Context: {"actions":["applyFilters"],"candidateIds":["main-card"],"scene":{"id":"hero-heading","type":"heading"},"state":{"filters":{"inStock":false,"minScore":50,"query":"","status":"All"}}}\nRequest: create a column with input "Search" slider "Min Score" from 0 to 100 and button "Apply Filters"',
    },
  ];
  const reqCtx = prepareRequestSpecContext({ tokenizer: tok, messages });
  assert.ok(reqCtx);

  // bind= on slider line should score number field filters.minScore, match partial prefix " bind=f", and chain range
  const genBindPrefix = enc('slider label="Min Score" bind=f');
  const draftBind = safeDrafter.draft([], genBindPrefix, 7, reqCtx);
  assert.equal(tok.decode(draftBind, { skip_special_tokens: false }), 'ilters.minScore min=0 max');

  // bind= on toggle line should prefer boolean field filters.inStock and chain newline
  const genToggle = enc('toggle label="Enabled" bind');
  const draftToggle = safeDrafter.draft([], genToggle, 7, reqCtx);
  assert.equal(tok.decode(draftToggle, { skip_special_tokens: false }), '=filters.inStock\n');

  // action= should draft action name and chain newline
  const genAction = enc('button label="Apply Filters" action');
  const draftAction = safeDrafter.draft([], genAction, 7, reqCtx);
  assert.equal(tok.decode(draftAction, { skip_special_tokens: false }), '=applyFilters\n');

  // label=" should draft quoted string and chain bind=
  const genQuote = enc('input label="');
  const draftQuote = safeDrafter.draft([], genQuote, 7, reqCtx);
  assert.ok(tok.decode(draftQuote, { skip_special_tokens: false }).startsWith('Search" bind='));

  // scene edit verb should draft scene ID
  const genScene = enc('satsuki-compact-plan/1 edit\nset');
  const draftScene = safeDrafter.draft([], genScene, 7, reqCtx);
  assert.equal(tok.decode(draftScene, { skip_special_tokens: false }), ' hero-heading');

  // nested scene.root.children and unquoted options lists should be extracted
  const nestedMessages = [
    { role: 'system', content: 'sys' },
    {
      role: 'user',
      content: 'Context: {"scene":{"root":{"children":[{"id":"cluster-heading","type":"heading","text":"Cluster View"}]}},"state":{"filters":{"status":"All"}}}\nRequest: Rename "Cluster View" to "Prod View" or select options All, Open, Closed',
    },
  ];
  const nestedCtx = prepareRequestSpecContext({ tokenizer: tok, messages: nestedMessages });
  assert.ok(nestedCtx);
  assert.equal(
    tok.decode(safeDrafter.draft([], enc('satsuki-compact-plan/1 edit\nset'), 7, nestedCtx), { skip_special_tokens: false }),
    ' cluster-heading',
  );
  assert.ok(
    tok.decode(safeDrafter.draft([], enc('select label="Status" bind=filters.status options'), 7, nestedCtx), { skip_special_tokens: false })
      .startsWith('=["All","Open"'),
  );
});

test('createFastWebGpuDecoder speculative parity holds with maxDraftTokens = 7 across full accept, partial, and 0-accept', async () => {
  const baseTok = createMockTokenizer([
    [82, 'satsuki-compact-plan/1'],
    [10, ' create column\n'],
    [11, 'text'],
    [12, ' text="'],
    [13, 'hi'],
    [14, ' there'],
    [15, '"'],
    [16, '\nend'],
    [17, 'extra'],
  ]);
  const mockTok = {
    ...baseTok,
    apply_chat_template(_messages, opts) {
      if (opts?.tokenize === false) return '<|im_start|>system\nsys<|im_end|>\n<|im_start|>user\nhi<|im_end|>\n';
      return { input_ids: new Tensor('int64', BigInt64Array.from([1, 2, 3, 4], BigInt), [1, 4]) };
    },
  };
  const seq = [10, 11, 12, 13, 14, 15, 16]; // emit all 7 tokens with full speculative verify
  const vocab = 64;
  const liveGpuTensors = new Set();
  const session = {
    inputNames: ['input_ids', 'attention_mask', 'past_key_values.0.key', 'past_key_values.0.value'],
    outputNames: ['logits', 'present.0.key', 'present.0.value'],
    inputMetadata: [{ name: 'past_key_values.0.key', shape: ['batch_size', 2, 'past_seq', 4] }],
    async run(feeds) {
      const stepIds = Array.from(feeds.input_ids.data, Number);
      const pastLen = feeds['past_key_values.0.key'].dims[2];
      const logits = new Uint16Array(stepIds.length * vocab);
      for (let r = 0; r < stepIds.length; r += 1) {
        const cur = stepIds[r];
        const next = cur === 82 ? 10 : (seq.includes(cur) && seq.indexOf(cur) + 1 < seq.length ? seq[seq.indexOf(cur) + 1] : 17);
        logits[r * vocab + next] = 0x3c00;
      }
      const makeGpu = () => {
        const t = {
          type: 'float16',
          data: new Uint16Array(1 * 2 * (pastLen + stepIds.length) * 4),
          dims: [1, 2, pastLen + stepIds.length, 4],
          location: 'gpu-buffer',
          dispose() { liveGpuTensors.delete(t); },
        };
        liveGpuTensors.add(t);
        return t;
      };
      return {
        logits: { dims: [1, stepIds.length, vocab], data: logits, location: 'cpu', dispose() {} },
        'present.0.key': makeGpu(),
        'present.0.value': makeGpu(),
      };
    },
  };

  let draftPhase = 0;
  const customDrafter = {
    draft() {
      draftPhase += 1;
      if (draftPhase === 1) return [20, 21, 22, 23, 24, 25, 26]; // 0-accept 7-tok mismatch -> crop
      return [12, 13, 14, 15, 16, 17, 17]; // partial accept 5/7 then stop at 16 ('\nend')
    },
  };
  const decoder = createFastWebGpuDecoder({
    model: { sessions: { model: session }, config: { num_hidden_layers: 1, num_key_value_heads: 2, head_dim: 4 } },
    tokenizer: mockTok,
    TensorCtor: Tensor,
    forcedPrefixIds: [82],
    maxDraftTokens: 7,
    specDrafter: customDrafter,
    cropKvFn: cropCpuKvMap,
  });

  const messages = [{ role: 'system', content: 'sys' }, { role: 'user', content: 'hi' }];
  const reg = await decoder.generate({ messages, maxNewTokens: 20, useKvCache: false, speculative: false });
  const spec = await decoder.generate({ messages, maxNewTokens: 20, useKvCache: false, speculative: true });
  assert.deepEqual(spec.generatedTokenIds, reg.generatedTokenIds);
  assert.equal(spec.specDraftedTokens, 14);
  assert.equal(spec.specCropCount, 1);
  decoder.dispose();
  assert.equal(liveGpuTensors.size, 0);
});
