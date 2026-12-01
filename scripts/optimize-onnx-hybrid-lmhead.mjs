import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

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

function encodeVarint(val) {
  let v = BigInt(val);
  if (v < 0n) v = BigInt.asUintN(64, v);
  const bytes = [];
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

const encodeFieldVarint = (fn, val) => Buffer.concat([encodeVarint((fn << 3) | 0), encodeVarint(val)]);
const encodeFieldBytes = (fn, payload) => {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  return Buffer.concat([encodeVarint((fn << 3) | 2), encodeVarint(buf.length), buf]);
};
const decodeStr = (buf) => Buffer.from(buf).toString('utf8');

function parseRawFields(buf) {
  const fields = [];
  let pos = 0;
  while (pos < buf.length) {
    const start = pos;
    const [tag, nextPos] = readVarint(buf, pos);
    pos = nextPos;
    const fieldNumber = tag >> 3;
    const wireType = tag & 7;
    if (wireType === 0) {
      const [num, afterPos, bigValue] = readVarint(buf, pos);
      pos = afterPos;
      fields.push({ fieldNumber, wireType, value: num, bigValue, raw: buf.subarray(start, pos) });
    } else if (wireType === 1) {
      fields.push({ fieldNumber, wireType, value: buf.subarray(pos, pos + 8), raw: buf.subarray(start, pos + 8) });
      pos += 8;
    } else if (wireType === 2) {
      const [len, afterPos] = readVarint(buf, pos);
      pos = afterPos;
      fields.push({ fieldNumber, wireType, value: buf.subarray(pos, pos + len), raw: buf.subarray(start, pos + len) });
      pos += len;
    } else if (wireType === 5) {
      fields.push({ fieldNumber, wireType, value: buf.subarray(pos, pos + 4), raw: buf.subarray(start, pos + 4) });
      pos += 4;
    } else {
      throw new Error(`Unsupported protobuf wireType=${wireType} at field=${fieldNumber}`);
    }
  }
  return fields;
}

function buildInt64TensorProto(name, values) {
  const rawData = Buffer.alloc(values.length * 8);
  for (let i = 0; i < values.length; i += 1) {
    rawData.writeBigInt64LE(BigInt(values[i]), i * 8);
  }
  return Buffer.concat([
    encodeFieldVarint(1, values.length),
    encodeFieldVarint(2, 7), // INT64
    encodeFieldBytes(8, name),
    encodeFieldBytes(9, rawData),
  ]);
}

function parseExternalInitMeta(tensorBuf) {
  const fields = parseRawFields(tensorBuf);
  const name = decodeStr(fields.find((f) => f.fieldNumber === 8)?.value ?? Buffer.alloc(0));
  const dims = fields.filter((f) => f.fieldNumber === 1).map((f) => Number(f.bigValue));
  const dataType = fields.find((f) => f.fieldNumber === 2)?.value ?? 0;
  const ext = {};
  for (const f of fields) {
    if (f.fieldNumber !== 13) continue;
    const kv = parseRawFields(f.value);
    const k = decodeStr(kv.find((x) => x.fieldNumber === 1)?.value ?? Buffer.alloc(0));
    const v = decodeStr(kv.find((x) => x.fieldNumber === 2)?.value ?? Buffer.alloc(0));
    if (k) ext[k] = v;
  }
  return { name, dims, dataType, ext };
}

function buildExternalAliasTensorProto({ name, dataType, dims, location, offset, length }) {
  const parts = [];
  for (const d of dims) parts.push(encodeFieldVarint(1, d));
  parts.push(encodeFieldVarint(2, dataType));
  parts.push(encodeFieldBytes(8, name));
  for (const [k, v] of [['location', location], ['offset', String(offset)], ['length', String(length)]]) {
    parts.push(encodeFieldBytes(13, Buffer.concat([encodeFieldBytes(1, k), encodeFieldBytes(2, v)])));
  }
  parts.push(encodeFieldVarint(14, 1)); // DataLocation.EXTERNAL
  return Buffer.concat(parts);
}

function buildIntAttribute(name, intVal) {
  return Buffer.concat([
    encodeFieldBytes(1, name),
    encodeFieldVarint(3, intVal),
    encodeFieldVarint(20, 2), // INT
  ]);
}

function buildIntsAttribute(name, intVals) {
  return Buffer.concat([
    encodeFieldBytes(1, name),
    ...intVals.map((v) => encodeFieldVarint(8, v)),
    encodeFieldVarint(20, 7), // INTS
  ]);
}

function buildNode({ opType, name, inputs, outputs, attrs = [], domain = '' }) {
  const parts = [
    ...inputs.map((inp) => encodeFieldBytes(1, inp)),
    ...outputs.map((out) => encodeFieldBytes(2, out)),
    encodeFieldBytes(3, name),
    encodeFieldBytes(4, opType),
    ...attrs.map((attr) => encodeFieldBytes(5, attr)),
  ];
  if (domain) parts.push(encodeFieldBytes(7, domain));
  return Buffer.concat(parts);
}

function buildValueInfo(name, elemType, dims) {
  const dimMsgs = dims.map((d) =>
    typeof d === 'number'
      ? encodeFieldBytes(1, encodeFieldVarint(1, d))
      : encodeFieldBytes(1, encodeFieldBytes(2, String(d))),
  );
  const tensorType = Buffer.concat([
    encodeFieldVarint(1, elemType),
    encodeFieldBytes(2, Buffer.concat(dimMsgs)),
  ]);
  return Buffer.concat([
    encodeFieldBytes(1, name),
    encodeFieldBytes(2, encodeFieldBytes(1, tensorType)),
  ]);
}

function rebuildMatMulNBitsNode(origNodeBuf, { name, hiddenInput, weightInput, scalesInput, zpInput, output, baseVocab }) {
  const fields = parseRawFields(origNodeBuf);
  const newAttrs = [];
  let domain = '';
  for (const f of fields) {
    if (f.fieldNumber === 7) domain = decodeStr(f.value);
    if (f.fieldNumber !== 5) continue;
    const af = parseRawFields(f.value);
    const attrName = decodeStr(af.find((x) => x.fieldNumber === 1)?.value ?? Buffer.alloc(0));
    if (attrName === 'N') {
      newAttrs.push(buildIntAttribute('N', baseVocab));
    } else {
      newAttrs.push(f.value);
    }
  }
  return buildNode({
    opType: 'MatMulNBits',
    domain: domain || 'com.microsoft',
    name,
    inputs: [hiddenInput, weightInput, scalesInput, zpInput],
    outputs: [output],
    attrs: newAttrs,
  });
}

export async function patchOnnxHybridLmHead(
  inputPath,
  outputPath,
  { baseVocab = 16384, maxSpecSeq = 8 } = {},
) {
  const absIn = resolve(inputPath);
  const absOut = resolve(outputPath);
  const raw = await readFile(absIn);
  const modelFields = parseRawFields(raw);
  const graphField = modelFields.find((f) => f.fieldNumber === 7);
  if (!graphField) throw new Error(`No GraphProto found in ${absIn}`);

  const graphFields = parseRawFields(graphField.value);
  let targetNodeIndex = -1;
  let targetNodeBuf = null;
  let hiddenInputName = null;
  let embedReshapeOut = null;
  const lmInits = new Map();

  for (let i = 0; i < graphFields.length; i += 1) {
    const gf = graphFields[i];
    if (gf.fieldNumber === 5) {
      const meta = parseExternalInitMeta(gf.value);
      if (meta.name.startsWith('lm_head.MatMul.weight_')) {
        lmInits.set(meta.name, meta);
      }
      continue;
    }
    if (gf.fieldNumber !== 1) continue;
    const nf = parseRawFields(gf.value);
    const op = decodeStr(nf.find((x) => x.fieldNumber === 4)?.value ?? Buffer.alloc(0));
    const name = decodeStr(nf.find((x) => x.fieldNumber === 3)?.value ?? Buffer.alloc(0));
    const outs = nf.filter((x) => x.fieldNumber === 2).map((x) => decodeStr(x.value));
    const ins = nf.filter((x) => x.fieldNumber === 1).map((x) => decodeStr(x.value));
    if (['/lm_head/GatherLastHidden', 'satsuki_spec_slice', '/lm_head/ConcatLogits'].includes(name)) {
      throw new Error(`Model already appears patched (${name} present); pass unpatched orig onnx as --in`);
    }
    if (op === 'GatherBlockQuantized') {
      embedReshapeOut = ins[0];
    }
    if (outs.includes('logits')) {
      if (op !== 'MatMulNBits') throw new Error(`Expected logits producer op MatMulNBits, got ${op}`);
      targetNodeIndex = i;
      targetNodeBuf = gf.value;
      hiddenInputName = ins[0];
    }
  }
  if (targetNodeIndex < 0 || !hiddenInputName || !embedReshapeOut) {
    throw new Error('Could not locate MatMulNBits logits node or GatherBlockQuantized embedding node');
  }

  const wQ8 = lmInits.get('lm_head.MatMul.weight_Q8');
  const wScales = lmInits.get('lm_head.MatMul.weight_scales');
  const wZp = lmInits.get('lm_head.MatMul.weight_zero_points');
  if (!wQ8 || !wScales || !wZp) {
    throw new Error('Missing expected lm_head external initializers');
  }
  if (wQ8.dims[0] <= baseVocab) {
    throw new Error(`baseVocab (${baseVocab}) must be < full vocab (${wQ8.dims[0]})`);
  }

  const extraInitializers = [
    buildInt64TensorProto('satsuki_spec_axis_0_idx_1', [1n]),
    buildInt64TensorProto('satsuki_spec_max_seq', [BigInt(maxSpecSeq)]),
    buildInt64TensorProto('satsuki_spec_neg1', [-1n]),
    buildInt64TensorProto('satsuki_spec_zero', [0n]),
    buildInt64TensorProto('satsuki_spec_int64_max', [9223372036854775807n]),
    buildInt64TensorProto('satsuki_spec_axis_1', [1n]),
    buildExternalAliasTensorProto({
      name: 'satsuki_lm_head_base.weight_Q8',
      dataType: wQ8.dataType,
      dims: [baseVocab, wQ8.dims[1], wQ8.dims[2]],
      location: wQ8.ext.location,
      offset: wQ8.ext.offset,
      length: baseVocab * wQ8.dims[1] * wQ8.dims[2],
    }),
    buildExternalAliasTensorProto({
      name: 'satsuki_lm_head_base.weight_scales',
      dataType: wScales.dataType,
      dims: [baseVocab, wScales.dims[1]],
      location: wScales.ext.location,
      offset: wScales.ext.offset,
      length: baseVocab * wScales.dims[1] * 2,
    }),
    buildExternalAliasTensorProto({
      name: 'satsuki_lm_head_base.weight_zero_points',
      dataType: wZp.dataType,
      dims: [baseVocab, wZp.dims[1]],
      location: wZp.ext.location,
      offset: wZp.ext.offset,
      length: baseVocab * wZp.dims[1],
    }),
  ];

  const replacementNodes = [
    buildNode({
      opType: 'Shape',
      name: 'satsuki_spec_shape',
      inputs: [hiddenInputName],
      outputs: ['satsuki_spec_hidden_shape'],
    }),
    buildNode({
      opType: 'Gather',
      name: 'satsuki_spec_seq_len',
      inputs: ['satsuki_spec_hidden_shape', 'satsuki_spec_axis_0_idx_1'],
      outputs: ['satsuki_spec_seq_len'],
      attrs: [buildIntAttribute('axis', 0)],
    }),
    buildNode({
      opType: 'Greater',
      name: 'satsuki_spec_is_prefill',
      inputs: ['satsuki_spec_seq_len', 'satsuki_spec_max_seq'],
      outputs: ['satsuki_spec_is_prefill'],
    }),
    buildNode({
      opType: 'Where',
      name: 'satsuki_spec_starts',
      inputs: ['satsuki_spec_is_prefill', 'satsuki_spec_neg1', 'satsuki_spec_zero'],
      outputs: ['satsuki_spec_starts'],
    }),
    buildNode({
      opType: 'Slice',
      name: 'satsuki_spec_slice',
      inputs: [hiddenInputName, 'satsuki_spec_starts', 'satsuki_spec_int64_max', 'satsuki_spec_axis_1'],
      outputs: ['satsuki_spec_sliced_hidden'],
    }),
    rebuildMatMulNBitsNode(targetNodeBuf, {
      name: '/lm_head/MatMul_Q8_base',
      hiddenInput: 'satsuki_spec_sliced_hidden',
      weightInput: 'satsuki_lm_head_base.weight_Q8',
      scalesInput: 'satsuki_lm_head_base.weight_scales',
      zpInput: 'satsuki_lm_head_base.weight_zero_points',
      output: 'satsuki_base_logits',
      baseVocab,
    }),
    buildNode({
      opType: 'GatherBlockQuantized',
      domain: 'com.microsoft',
      name: '/lm_head/GatherExtraWeights',
      inputs: [
        embedReshapeOut,
        'extra_vocab_ids',
        'lm_head.MatMul.weight_scales',
        'lm_head.MatMul.weight_zero_points',
      ],
      outputs: ['satsuki_extra_weights'],
      attrs: [
        buildIntAttribute('bits', 8),
        buildIntAttribute('block_size', 32),
        buildIntAttribute('gather_axis', 0),
        buildIntAttribute('quantize_axis', 1),
      ],
    }),
    buildNode({
      opType: 'Transpose',
      name: '/lm_head/TransposeExtraWeights',
      inputs: ['satsuki_extra_weights'],
      outputs: ['satsuki_extra_weights_t'],
      attrs: [buildIntsAttribute('perm', [0, 2, 1])],
    }),
    buildNode({
      opType: 'MatMul',
      name: '/lm_head/MatMulExtra',
      inputs: ['satsuki_spec_sliced_hidden', 'satsuki_extra_weights_t'],
      outputs: ['satsuki_extra_logits'],
    }),
    buildNode({
      opType: 'Concat',
      name: '/lm_head/ConcatLogits',
      inputs: ['satsuki_base_logits', 'satsuki_extra_logits'],
      outputs: ['logits'],
      attrs: [buildIntAttribute('axis', 2)],
    }),
  ];

  const newGraphParts = [];
  let insertedInitializers = false;
  let insertedExtraInput = false;
  for (let i = 0; i < graphFields.length; i += 1) {
    const gf = graphFields[i];
    if (i === targetNodeIndex) {
      for (const n of replacementNodes) newGraphParts.push(encodeFieldBytes(1, n));
    } else if (gf.fieldNumber === 11) {
      newGraphParts.push(gf.raw);
      if (!insertedExtraInput) {
        newGraphParts.push(encodeFieldBytes(11, buildValueInfo('extra_vocab_ids', 7, [1, 'extra_vocab_len'])));
        insertedExtraInput = true;
      }
    } else if (gf.fieldNumber === 12) {
      const outName = decodeStr(parseRawFields(gf.value).find((f) => f.fieldNumber === 1)?.value ?? Buffer.alloc(0));
      if (outName === 'logits') {
        newGraphParts.push(encodeFieldBytes(12, buildValueInfo('logits', 10, ['batch_size', 'logits_seq_len', 'active_vocab_size'])));
      } else {
        newGraphParts.push(gf.raw);
      }
    } else {
      newGraphParts.push(gf.raw);
      if (gf.fieldNumber === 5 && !insertedInitializers) {
        for (const t of extraInitializers) newGraphParts.push(encodeFieldBytes(5, t));
        insertedInitializers = true;
      }
    }
  }
  if (!insertedInitializers) {
    for (const t of extraInitializers) newGraphParts.push(encodeFieldBytes(5, t));
  }
  if (!insertedExtraInput) {
    newGraphParts.push(encodeFieldBytes(11, buildValueInfo('extra_vocab_ids', 7, [1, 'extra_vocab_len'])));
  }

  const newGraphBuf = Buffer.concat(newGraphParts);
  const newModelBuf = Buffer.concat(
    modelFields.map((mf) => (mf.fieldNumber === 7 ? encodeFieldBytes(7, newGraphBuf) : mf.raw)),
  );

  await mkdir(dirname(absOut), { recursive: true });
  await writeFile(absOut, newModelBuf);
  return {
    inputPath: absIn,
    outputPath: absOut,
    origBytes: raw.length,
    patchedBytes: newModelBuf.length,
    baseVocab,
    maxSpecSeq,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : fallback;
  };
  const info = await patchOnnxHybridLmHead(
    getArg('--in', '.private/tmp/speed-baseline/model_q4f16.orig.onnx'),
    getArg('--out', 'artifacts/satsuki-qwen3-0.6b-webgpu/onnx/model_q4f16.onnx'),
    {
      baseVocab: Number(getArg('--base-vocab', '16384')),
      maxSpecSeq: Number(getArg('--max-spec-seq', '8')),
    },
  );
  process.stdout.write(`${JSON.stringify(info, null, 2)}\n`);
}
