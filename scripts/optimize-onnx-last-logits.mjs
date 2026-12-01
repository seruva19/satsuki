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
  if (v < 0n) {
    v = BigInt.asUintN(64, v);
  }
  const bytes = [];
  while (v >= 0x80n) {
    bytes.push(Number((v & 0x7fn) | 0x80n));
    v >>= 7n;
  }
  bytes.push(Number(v));
  return Buffer.from(bytes);
}

function encodeFieldVarint(fieldNumber, val) {
  const tag = encodeVarint((fieldNumber << 3) | 0);
  return Buffer.concat([tag, encodeVarint(val)]);
}

function encodeFieldBytes(fieldNumber, payload) {
  const buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload, 'utf8');
  const tag = encodeVarint((fieldNumber << 3) | 2);
  return Buffer.concat([tag, encodeVarint(buf.length), buf]);
}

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

const decodeStr = (buf) => Buffer.from(buf).toString('utf8');

function rebuildNodeRewiringInput(nodeBuf, oldInput, newInput) {
  const fields = parseRawFields(nodeBuf);
  const parts = [];
  let replaced = false;
  for (const f of fields) {
    if (f.fieldNumber === 1 && decodeStr(f.value) === oldInput) {
      parts.push(encodeFieldBytes(1, newInput));
      replaced = true;
    } else {
      parts.push(f.raw);
    }
  }
  if (!replaced) {
    throw new Error(`Expected input ${oldInput} in target lm_head node`);
  }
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
    encodeFieldBytes(8, name),           // name
    encodeFieldBytes(9, rawData),        // raw_data
  ]);
}

function buildIntAttribute(name, intVal) {
  return Buffer.concat([
    encodeFieldBytes(1, name),   // name
    encodeFieldVarint(3, intVal), // i
    encodeFieldVarint(20, 2),    // type = INT (2)
  ]);
}

function buildGatherNode({ name, dataInput, indicesInput, output, axis = 1 }) {
  return Buffer.concat([
    encodeFieldBytes(1, dataInput),
    encodeFieldBytes(1, indicesInput),
    encodeFieldBytes(2, output),
    encodeFieldBytes(3, name),
    encodeFieldBytes(4, 'Gather'),
    encodeFieldBytes(5, buildIntAttribute('axis', axis)),
  ]);
}

function updateLogitsValueInfoSeqDimToOne(valueInfoBuf) {
  const viFields = parseRawFields(valueInfoBuf);
  const outName = decodeStr(viFields.find((f) => f.fieldNumber === 1)?.value ?? Buffer.alloc(0));
  if (outName !== 'logits') return valueInfoBuf;

  return Buffer.concat(
    viFields.map((vf) => {
      if (vf.fieldNumber !== 2) return vf.raw; // TypeProto
      const typeFields = parseRawFields(vf.value);
      const newTypeBuf = Buffer.concat(
        typeFields.map((tf) => {
          if (tf.fieldNumber !== 1) return tf.raw; // TypeProto.Tensor
          const tensorFields = parseRawFields(tf.value);
          const newTensorBuf = Buffer.concat(
            tensorFields.map((ttf) => {
              if (ttf.fieldNumber !== 2) return ttf.raw; // TensorShapeProto
              const shapeFields = parseRawFields(ttf.value);
              let dimIdx = 0;
              const newShapeBuf = Buffer.concat(
                shapeFields.map((sf) => {
                  if (sf.fieldNumber !== 1) return sf.raw;
                  const curIdx = dimIdx;
                  dimIdx += 1;
                  if (curIdx !== 1) return sf.raw;
                  // Replace dim[1] ("sequence_length") with static dim_value = 1
                  return encodeFieldBytes(1, encodeFieldVarint(1, 1));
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

export async function patchOnnxLastLogits(inputPath, outputPath) {
  const absIn = resolve(inputPath);
  const absOut = resolve(outputPath);
  const raw = await readFile(absIn);
  const modelFields = parseRawFields(raw);
  const graphField = modelFields.find((f) => f.fieldNumber === 7);
  if (!graphField) throw new Error(`No GraphProto found in ${absIn}`);

  const graphFields = parseRawFields(graphField.value);
  const nodeEntries = graphFields.filter((f) => f.fieldNumber === 1);
  if (!nodeEntries.length) throw new Error('Graph contains no nodes');

  // Verify target tail node is /lm_head/MatMul_Q8 producing 'logits'
  let targetNodeIndex = -1;
  let hiddenInputName = null;
  for (let i = 0; i < graphFields.length; i += 1) {
    const gf = graphFields[i];
    if (gf.fieldNumber !== 1) continue;
    const nf = parseRawFields(gf.value);
    const op = decodeStr(nf.find((x) => x.fieldNumber === 4)?.value ?? Buffer.alloc(0));
    const outs = nf.filter((x) => x.fieldNumber === 2).map((x) => decodeStr(x.value));
    const inputs = nf.filter((x) => x.fieldNumber === 1).map((x) => decodeStr(x.value));
    if (outs.includes('logits')) {
      if (op !== 'MatMulNBits') {
        throw new Error(`Expected logits producer op MatMulNBits, got ${op}`);
      }
      targetNodeIndex = i;
      hiddenInputName = inputs[0];
    }
    if (decodeStr(nf.find((x) => x.fieldNumber === 3)?.value ?? Buffer.alloc(0)) === '/lm_head/GatherLastHidden') {
      throw new Error('Model already appears patched (/lm_head/GatherLastHidden present)');
    }
  }
  if (targetNodeIndex < 0 || !hiddenInputName) {
    throw new Error('Could not locate MatMulNBits node producing logits');
  }

  const idxInitName = 'satsuki_last_token_idx';
  const lastHiddenName = '/lm_head/last_hidden_state';
  const gatherNodeBuf = buildGatherNode({
    name: '/lm_head/GatherLastHidden',
    dataInput: hiddenInputName,
    indicesInput: idxInitName,
    output: lastHiddenName,
    axis: 1,
  });
  const initTensorBuf = buildInt64TensorProto(idxInitName, [-1n]);

  const newGraphParts = [];
  let insertedInitializer = false;
  for (let i = 0; i < graphFields.length; i += 1) {
    const gf = graphFields[i];
    if (i === targetNodeIndex) {
      newGraphParts.push(encodeFieldBytes(1, gatherNodeBuf));
      const rewired = rebuildNodeRewiringInput(gf.value, hiddenInputName, lastHiddenName);
      newGraphParts.push(encodeFieldBytes(1, rewired));
    } else if (gf.fieldNumber === 12) {
      const updatedOut = updateLogitsValueInfoSeqDimToOne(gf.value);
      newGraphParts.push(encodeFieldBytes(12, updatedOut));
    } else {
      newGraphParts.push(gf.raw);
      if (gf.fieldNumber === 5 && !insertedInitializer) {
        newGraphParts.push(encodeFieldBytes(5, initTensorBuf));
        insertedInitializer = true;
      }
    }
  }
  if (!insertedInitializer) {
    newGraphParts.push(encodeFieldBytes(5, initTensorBuf));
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
    lastHiddenName,
    idxInitName,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const getArg = (flag, fallback) => {
    const idx = args.indexOf(flag);
    return idx >= 0 ? args[idx + 1] : fallback;
  };
  const inPath = getArg('--in', 'artifacts/satsuki-qwen3-0.6b-webgpu/onnx/model_q4f16.onnx');
  const outPath = getArg('--out', 'artifacts/satsuki-qwen3-0.6b-webgpu/onnx/model_q4f16_last_logits.onnx');
  const info = await patchOnnxLastLogits(inPath, outPath);
  process.stdout.write(`${JSON.stringify(info, null, 2)}\n`);
}
