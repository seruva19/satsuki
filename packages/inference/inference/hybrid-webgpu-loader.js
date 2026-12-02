function warn(logger, message) {
  if (!logger) return;
  if (typeof logger === 'function') {
    logger(message);
  } else if (typeof logger.warn === 'function') {
    logger.warn(message);
  }
}

/**
 * Loads a hybrid WebGPU ONNX graph when the host can prove the corresponding
 * artifact is available, or when no asset inventory hook is supplied. Any
 * hybrid-load failure falls back to the standard Transformers.js model load.
 */
export async function loadHybridWebGpuModel({
  AutoModelCtor,
  modelSource,
  dtype,
  device,
  hybridModelFileName = 'model_hybrid',
  preferHybrid = true,
  localFilesOnly = false,
  revision,
  progressCallback,
  hasAsset = null,
  loadExternalDataBytes = null,
  logger = null,
} = {}) {
  if (!AutoModelCtor || typeof AutoModelCtor.from_pretrained !== 'function') {
    throw new TypeError('AutoModelCtor.from_pretrained must be a function');
  }
  if (typeof modelSource !== 'string' || !modelSource) {
    throw new TypeError('modelSource must be a non-empty string');
  }
  if (typeof dtype !== 'string' || !dtype) throw new TypeError('dtype must be a non-empty string');
  if (device == null) throw new TypeError('device must be provided');

  const baseOptions = {
    dtype,
    device,
    ...(localFilesOnly ? { local_files_only: true } : {}),
    ...(revision == null ? {} : { revision }),
    ...(progressCallback ? { progress_callback: progressCallback } : {}),
  };

  const hybridAssetPath = `onnx/${hybridModelFileName}_${dtype}.onnx`;
  const primaryWeightsPath = `onnx/model_${dtype}.onnx_data`;
  const altWeightsPath = `onnx/model_${dtype}.onnx.data`;
  const hasInventory = typeof hasAsset === 'function';
  const hybridDeclared = hasInventory ? hasAsset(hybridAssetPath) === true : true;
  const weightsAssetPath = hasInventory
    ? (hasAsset(primaryWeightsPath) === true
      ? primaryWeightsPath
      : (hasAsset(altWeightsPath) === true ? altWeightsPath : null))
    : primaryWeightsPath;
  const weightsFileName = weightsAssetPath ? weightsAssetPath.slice('onnx/'.length) : null;
  let fallbackReason = null;

  if (preferHybrid && device === 'webgpu' && hybridDeclared && weightsAssetPath) {
    try {
      let externalDataPayload = weightsAssetPath;
      if (typeof loadExternalDataBytes === 'function') {
        externalDataPayload = await loadExternalDataBytes(weightsAssetPath);
      } else if (localFilesOnly) {
        throw new Error('Local verified hybrid model load requires loadExternalDataBytes');
      }
      const model = await AutoModelCtor.from_pretrained(modelSource, {
        ...baseOptions,
        model_file_name: hybridModelFileName,
        use_external_data_format: false,
        session_options: {
          externalData: [
            { path: weightsFileName, data: externalDataPayload },
          ],
        },
      });
      return { model, modelVariant: 'hybrid', fallbackReason: null };
    } catch (error) {
      fallbackReason = error?.message ?? String(error);
      warn(
        logger,
        `[satsuki] Hybrid ${hybridModelFileName}_${dtype}.onnx load failed (${fallbackReason}); falling back to standard model_${dtype}.onnx.`,
      );
    }
  } else if (preferHybrid && device === 'webgpu' && hasInventory && (!hybridDeclared || !weightsAssetPath)) {
    fallbackReason = !hybridDeclared
      ? `Verified asset inventory does not contain ${hybridAssetPath}`
      : `Verified asset inventory does not contain external weights for ${hybridAssetPath}`;
  }

  const model = await AutoModelCtor.from_pretrained(modelSource, baseOptions);
  return { model, modelVariant: 'standard', fallbackReason };
}
