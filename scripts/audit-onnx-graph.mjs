import { readFile, writeFile, mkdir, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ELEM_TYPES = {
  1: 'float32',
  2: 'uint8',
  3: 'int8',
  4: 'uint16',
  5: 'int16',
  6: 'int32',
  7: 'int64',
  9: 'bool',
  10: 'float16',
  11: 'float64',
  16: 'bfloat16',
};

function readVarint(buf, offset) {
  let shift = 0n;
  let value = 0n;
  let pos = offset;
  while (pos < buf.length) {
    const b = BigInt(buf[pos++]);
    value |= (b & 0x7fn) << shift;
    if ((b & 0x80n) === 0n) return [Number(value), pos, value];
    shift += 7n;
  }
  throw new Error('Unexpected EOF reading protobuf varint');
}

function parseFields(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const [tag, nextPos] = readVarint(buf, pos);
    pos = nextPos;
    const fieldNumber = tag >> 3;
    const wireType = tag & 7;
    if (wireType === 0) {
      const [num, afterPos, big] = readVarint(buf, pos);
      pos = afterPos;
      fields.push({ fieldNumber, wireType, value: num, bigValue: big });
    } else if (wireType === 1) {
      fields.push({ fieldNumber, wireType, value: buf.subarray(pos, pos + 8) });
      pos += 8;
    } else if (wireType === 2) {
      const [len, afterPos] = readVarint(buf, pos);
      pos = afterPos;
      fields.push({ fieldNumber, wireType, value: buf.subarray(pos, pos + len) });
      pos += len;
    } else if (wireType === 5) {
      fields.push({ fieldNumber, wireType, value: buf.subarray(pos, pos + 4) });
      pos += 4;
    } else {
      throw new Error(`Unsupported protobuf wireType=${wireType} at field=${fieldNumber}`);
    }
  }
  return fields;
}

const decodeStr = (buf) => Buffer.from(buf).toString('utf8');

function parseValueInfo(buf) {
  let name = '';
  let elemType = null;
  const shape = [];
  for (const f of parseFields(buf)) {
    if (f.fieldNumber === 1) name = decodeStr(f.value);
    else if (f.fieldNumber === 2) {
      for (const tf of parseFields(f.value)) {
        if (tf.fieldNumber === 1) {
          for (const ttf of parseFields(tf.value)) {
            if (ttf.fieldNumber === 1) elemType = ELEM_TYPES[ttf.value] ?? `elem_${ttf.value}`;
            else if (ttf.fieldNumber === 2) {
              for (const sf of parseFields(ttf.value)) {
                if (sf.fieldNumber === 1) {
                  let dim = '?';
                  for (const df of parseFields(sf.value)) {
                    if (df.fieldNumber === 1) dim = df.value;
                    else if (df.fieldNumber === 2) dim = decodeStr(df.value);
                  }
                  shape.push(dim);
                }
              }
            }
          }
        }
      }
    }
  }
  return { name, elemType, shape };
}

function parseNode(buf) {
  const inputs = [];
  const outputs = [];
  let name = '';
  let op = '';
  const attrs = {};
  for (const f of parseFields(buf)) {
    if (f.fieldNumber === 1) inputs.push(decodeStr(f.value));
    else if (f.fieldNumber === 2) outputs.push(decodeStr(f.value));
    else if (f.fieldNumber === 3) name = decodeStr(f.value);
    else if (f.fieldNumber === 4) op = decodeStr(f.value);
    else if (f.fieldNumber === 5) {
      let attrName = '';
      let attrVal = null;
      for (const af of parseFields(f.value)) {
        if (af.fieldNumber === 1) attrName = decodeStr(af.value);
        else if (af.fieldNumber === 2) attrVal = Buffer.from(af.value).readFloatLE(0);
        else if (af.fieldNumber === 3) {
          const v = af.bigValue;
          const signed = v >= (1n << 63n) ? v - (1n << 64n) : v;
          attrVal = Number(signed);
        } else if (af.fieldNumber === 4) attrVal = decodeStr(af.value);
      }
      if (attrName) attrs[attrName] = attrVal;
    }
  }
  return { op, name, inputs, outputs, attrs };
}

function parseInitializerMeta(buf) {
  let name = '';
  let dataType = null;
  const dims = [];
  const external = {};
  for (const f of parseFields(buf)) {
    if (f.fieldNumber === 1) {
      if (f.wireType === 0) dims.push(f.value);
      else if (f.wireType === 2) {
        let pos = 0;
        while (pos < f.value.length) {
          const [d, nextPos] = readVarint(f.value, pos);
          dims.push(d);
          pos = nextPos;
        }
      }
    } else if (f.fieldNumber === 2) {
      dataType = ELEM_TYPES[f.value] ?? `elem_${f.value}`;
    } else if (f.fieldNumber === 8) {
      name = decodeStr(f.value);
    } else if (f.fieldNumber === 13) {
      let k = '';
      let v = '';
      for (const ef of parseFields(f.value)) {
        if (ef.fieldNumber === 1) k = decodeStr(ef.value);
        else if (ef.fieldNumber === 2) v = decodeStr(ef.value);
      }
      if (k) external[k] = v;
    }
  }
  return { name, dataType, dims, external };
}

export async function auditOnnxGraph(modelPath) {
  const absModel = resolve(modelPath);
  const raw = await readFile(absModel);
  let graphBuf = null;
  for (const f of parseFields(raw)) {
    if (f.fieldNumber === 7) {
      graphBuf = f.value;
      break;
    }
  }
  if (!graphBuf) throw new Error(`No GraphProto found in ${absModel}`);

  const nodes = [];
  const initializers = [];
  const inputs = [];
  const outputs = [];
  for (const f of parseFields(graphBuf)) {
    if (f.fieldNumber === 1) nodes.push(parseNode(f.value));
    else if (f.fieldNumber === 5) initializers.push(parseInitializerMeta(f.value));
    else if (f.fieldNumber === 11) inputs.push(parseValueInfo(f.value));
    else if (f.fieldNumber === 12) outputs.push(parseValueInfo(f.value));
  }

  const nonPkvInputs = inputs.filter((i) => !i.name.startsWith('past_key_values'));
  const pkvInputs = inputs.filter((i) => i.name.startsWith('past_key_values'));
  const nonPkvOutputs = outputs.filter((o) => !o.name.startsWith('present'));
  const pkvOutputs = outputs.filter((o) => o.name.startsWith('present'));

  const opCountsRaw = {};
  for (const n of nodes) opCountsRaw[n.op] = (opCountsRaw[n.op] ?? 0) + 1;
  const opCounts = Object.fromEntries(Object.entries(opCountsRaw).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])));

  const quantMap = new Map();
  for (const n of nodes) {
    if (n.op === 'MatMulNBits' || n.op === 'GatherBlockQuantized') {
      const key = `${n.op}|bits=${n.attrs.bits ?? '?'}|bs=${n.attrs.block_size ?? '?'}|K=${n.attrs.K ?? '?'}|N=${n.attrs.N ?? '?'}`;
      quantMap.set(key, (quantMap.get(key) ?? 0) + 1);
    }
  }
  const quantizedOps = Object.fromEntries([...quantMap.entries()].sort((a, b) => a[0].localeCompare(b[0])));

  const producerByOutput = new Map();
  for (const n of nodes) {
    for (const out of n.outputs) producerByOutput.set(out, n);
  }
  const logitsOutput = outputs.find((o) => o.name === 'logits');
  const logitsNode = producerByOutput.get('logits') ?? null;
  const logitsInputNode = logitsNode ? producerByOutput.get(logitsNode.inputs[0]) ?? null : null;
  const baseMatMulInputNode = logitsNode?.op === 'Concat' && logitsInputNode?.op === 'MatMulNBits'
    ? producerByOutput.get(logitsInputNode.inputs[0]) ?? null
    : null;
  const logitsMode = logitsNode?.op === 'Concat' && logitsInputNode?.op === 'MatMulNBits'
    ? (baseMatMulInputNode?.op === 'Slice' ? 'hybrid-sliced-lm-head' : 'hybrid-lm-head')
    : logitsInputNode?.op === 'Slice'
      ? 'adaptive-slice'
      : ['Gather', 'GatherElements'].includes(logitsInputNode?.op)
        ? 'last-gather'
        : 'full';
  const baseLmHeadVocab = logitsNode?.op === 'Concat' && logitsInputNode?.op === 'MatMulNBits'
    ? Number(logitsInputNode.attrs?.N ?? 0) || null
    : null;
  const hasExtraVocabIds = inputs.some((i) => i.name === 'extra_vocab_ids');
  const logitsRunsOnFullSeqLen = Boolean(
    logitsOutput &&
    logitsOutput.shape?.[1] === 'sequence_length' &&
    logitsNode?.op === 'MatMulNBits' &&
    logitsMode === 'full',
  );

  const embedNode = nodes.find((n) => n.op === 'GatherBlockQuantized');
  const lmHeadInputs = new Set(logitsNode?.inputs ?? []);
  const embedTracesToLmHead = (tensorName, depth = 0) => {
    if (!tensorName || depth > 4) return false;
    if (lmHeadInputs.has(tensorName)) return true;
    const prod = producerByOutput.get(tensorName);
    if (!prod) return false;
    return prod.inputs.some((inp) => embedTracesToLmHead(inp, depth + 1));
  };
  const embedTokensSharesLmHead = Boolean(
    embedNode && embedNode.inputs.some((inp) => embedTracesToLmHead(inp)),
  );

  const lmHeadInits = initializers.filter(
    (init) => init.name.toLowerCase().includes('lm_head') || init.name.toLowerCase().includes('embed'),
  );
  const lmHeadBytes = lmHeadInits.reduce((sum, init) => sum + Number(init.external?.length ?? 0), 0);

  let totalDataBytes = 0;
  try {
    const dataLoc = lmHeadInits.find((i) => i.external?.location)?.external.location ?? `${absModel.split(/[\\/]/).pop()}_data`;
    const dataStat = await stat(resolve(dirname(absModel), dataLoc));
    totalDataBytes = dataStat.size;
  } catch {
    totalDataBytes = initializers.reduce((sum, init) => sum + Number(init.external?.length ?? 0), 0);
  }

  return {
    modelPath: absModel.replaceAll('\\', '/'),
    onnxFileBytes: raw.length,
    totalDataBytes,
    nodeCount: nodes.length,
    initializerCount: initializers.length,
    inputs: nonPkvInputs,
    pkvInputCount: pkvInputs.length,
    pkvSampleShape: pkvInputs[0] ?? null,
    hasNumLogitsToKeep: inputs.some((i) => i.name === 'num_logits_to_keep'),
    hasExtraVocabIds,
    outputs: nonPkvOutputs,
    pkvOutputCount: pkvOutputs.length,
    logitsMode,
    baseLmHeadVocab,
    logitsRunsOnFullSeqLen,
    opCounts,
    quantizedOps,
    weightSharing: {
      embedTokensSharesLmHead,
      embedInputs: embedNode?.inputs ?? [],
      lmHeadInputs: logitsNode?.inputs ?? [],
      lmHeadInitializers: lmHeadInits.map((i) => ({
        name: i.name,
        dataType: i.dataType,
        dims: i.dims,
        bytes: Number(i.external?.length ?? 0),
      })),
      lmHeadBytes,
      totalDataBytes,
      lmHeadSharePct: totalDataBytes > 0 ? +((lmHeadBytes / totalDataBytes) * 100).toFixed(2) : 0,
    },
    tailNodes: nodes.slice(-5).map((n) => ({
      op: n.op,
      name: n.name,
      inputs: n.inputs,
      outputs: n.outputs,
    })),
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback = null) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : fallback;
  };
  const modelPath = getArg('--model', 'artifacts/satsuki-qwen3-0.6b-webgpu/onnx/model_q4f16.onnx');
  const outPath = getArg('--out', null);
  const report = await auditOnnxGraph(modelPath);
  const json = `${JSON.stringify(report, null, 2)}\n`;
  if (outPath) {
    const absOut = resolve(outPath);
    await mkdir(dirname(absOut), { recursive: true });
    await writeFile(absOut, json, 'utf8');
  }
  process.stdout.write(json);
}
