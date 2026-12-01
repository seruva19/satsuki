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

function rebuildNodeRewiringInput(nodeBuf, oldInput, newInput) {
  const fields = parseRawFields(nodeBuf);
  let replaced = false;
  const parts = fields.map((f) => {
    if (f.fieldNumber === 1 && decodeStr(f.value) === oldInput) {
      replaced = true;
      return encodeFieldBytes(1, newInput);
    }
    return f.raw;
  });
  if (!replaced) throw new Error(`Expected input ${oldInput} in target lm_head node`);
  return Buffer.concat(parts);
}

function buildInt64TensorProto(name, values) {
  const rawData = Buffer.alloc(values.length * 8);
  for (let i = 0; i < values.length; i += 1) {
    rawData.writeBigInt64LE(BigInt(values[i]), i * 8);
  }
  return Buffer.concat([
    encodeFieldVarint(1, values.length), // dims = [len]
    encodeFieldVarint(2, 7),             // data_type = INT64 (7)
    encodeFieldBytes(8, name),
    encodeFieldBytes(9, rawData),
  ]);
}

function buildIntAttribute(name, intVal) {
  return Buffer.concat([
    encodeFieldBytes(1, name),
    encodeFieldVarint(3, intVal),
    encodeFieldVarint(20, 2), // INT
  ]);
}

function buildNode({ opType, name, inputs, outputs, attrs = [] }) {
  return Buffer.concat([
    ...inputs.map((inp) => encodeFieldBytes(1, inp)),
    ...outputs.map((out) => encodeFieldBytes(2, out)),
    encodeFieldBytes(3, name),
    encodeFieldBytes(4, opType),
    ...attrs.map((attr) => encodeFieldBytes(5, attr)),
  ]);
}

function updateLogitsValueInfoSeqDimParam(valueInfoBuf, dimParam = 'logits_seq_len') {
  const viFields = parseRawFields(valueInfoBuf);
  const outName = decodeStr(viFields.find((f) => f.fieldNumber === 1)?.value ?? Buffer.alloc(0));
  if (outName !== 'logits') return valueInfoBuf;

  return Buffer.concat(
    viFields.map((vf) => {
      if (vf.fieldNumber !== 2) return vf.raw;
      const typeFields = parseRawFields(vf.value);
      const newTypeBuf = Buffer.concat(
        typeFields.map((tf) => {
          if (tf.fieldNumber !== 1) return tf.raw;
          const tensorFields = parseRawFields(tf.value);
          const newTensorBuf = Buffer.concat(
            tensorFields.map((ttf) => {
              if (ttf.fieldNumber !== 2) return ttf.raw;
              const shapeFields = parseRawFields(ttf.value);
              let dimIdx = 0;
              const newShapeBuf = Buffer.concat(
                shapeFields.map((sf) => {
                  if (sf.fieldNumber !== 1) return sf.raw;
                  const curIdx = dimIdx;
                  dimIdx += 1;
                  if (curIdx !== 1) return sf.raw;
                  // field 2 inside Dimension = dim_param
                  return encodeFieldBytes(1, encodeFieldBytes(2, dimParam));
                }),
              );
              return encodeFieldBytes(2, newShapeBuf);
            }),
          );
          return encodeFieldBytes(1, newTensorBuf);
        }),
      );
      return encodeFieldBytes(2, newTypeBuf);
    }),
  );
}

export async function patchOnnxSpecLogits(inputPath, outputPath, { maxSpecSeq = 8 } = {}) {
  const absIn = resolve(inputPath);
  const absOut = resolve(outputPath);
  const raw = await readFile(absIn);
  const modelFields = parseRawFields(raw);
  const graphField = modelFields.find((f) => f.fieldNumber === 7);
  if (!graphField) throw new Error(`No GraphProto found in ${absIn}`);

  const graphFields = parseRawFields(graphField.value);
  let targetNodeIndex = -1;
  let hiddenInputName = null;
  for (let i = 0; i < graphFields.length; i += 1) {
    const gf = graphFields[i];
    if (gf.fieldNumber !== 1) continue;
    const nf = parseRawFields(gf.value);
    const op = decodeStr(nf.find((x) => x.fieldNumber === 4)?.value ?? Buffer.alloc(0));
    const name = decodeStr(nf.find((x) => x.fieldNumber === 3)?.value ?? Buffer.alloc(0));
    const outs = nf.filter((x) => x.fieldNumber === 2).map((x) => decodeStr(x.value));
    const inputs = nf.filter((x) => x.fieldNumber === 1).map((x) => decodeStr(x.value));
    if (name === '/lm_head/GatherLastHidden' || name === 'satsuki_spec_slice') {
      throw new Error(`Model already appears patched (${name} present); pass unpatched orig onnx as --in`);
    }
    if (outs.includes('logits')) {
      if (op !== 'MatMulNBits') {
        throw new Error(`Expected logits producer op MatMulNBits, got ${op}`);
      }
      targetNodeIndex = i;
      hiddenInputName = inputs[0];
    }
  }
  if (targetNodeIndex < 0 || !hiddenInputName) {
    throw new Error('Could not locate MatMulNBits node producing logits');
  }

  const initTensors = [
    buildInt64TensorProto('satsuki_spec_axis_0_idx_1', [1n]),
    buildInt64TensorProto('satsuki_spec_max_seq', [BigInt(maxSpecSeq)]),
    buildInt64TensorProto('satsuki_spec_neg1', [-1n]),
    buildInt64TensorProto('satsuki_spec_zero', [0n]),
    buildInt64TensorProto('satsuki_spec_int64_max', [9223372036854775807n]),
    buildInt64TensorProto('satsuki_spec_axis_1', [1n]),
  ];

  const specNodes = [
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
  ];

  const newGraphParts = [];
  let insertedInitializers = false;
  for (let i = 0; i < graphFields.length; i += 1) {
    const gf = graphFields[i];
    if (i === targetNodeIndex) {
      for (const nodeBuf of specNodes) {
        newGraphParts.push(encodeFieldBytes(1, nodeBuf));
      }
      const rewired = rebuildNodeRewiringInput(gf.value, hiddenInputName, 'satsuki_spec_sliced_hidden');
      newGraphParts.push(encodeFieldBytes(1, rewired));
    } else if (gf.fieldNumber === 12) {
      newGraphParts.push(encodeFieldBytes(12, updateLogitsValueInfoSeqDimParam(gf.value, 'logits_seq_len')));
    } else {
      newGraphParts.push(gf.raw);
      if (gf.fieldNumber === 5 && !insertedInitializers) {
        for (const t of initTensors) newGraphParts.push(encodeFieldBytes(5, t));
        insertedInitializers = true;
      }
    }
  }
  if (!insertedInitializers) {
    for (const t of initTensors) newGraphParts.push(encodeFieldBytes(5, t));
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
    hiddenInputName,
    maxSpecSeq,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : fallback;
  };
  const inPath = getArg('--in', '.private/tmp/speed-baseline/model_q4f16.orig.onnx');
  const outPath = getArg('--out', 'artifacts/satsuki-qwen3-0.6b-webgpu/onnx/model_q4f16.onnx');
  const maxSpecSeq = Number(getArg('--max-spec-seq', '8'));
  const info = await patchOnnxSpecLogits(inPath, outPath, { maxSpecSeq });
  process.stdout.write(`${JSON.stringify(info, null, 2)}\n`);
}
