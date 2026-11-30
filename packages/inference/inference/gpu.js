export async function inspectWebGPU(gpu = globalThis.navigator?.gpu, { requiredFeatures = [] } = {}) {
  if (!gpu) throw new Error('WebGPU is unavailable. Use a browser and device with WebGPU support.');
  if (!Array.isArray(requiredFeatures) || requiredFeatures.some((feature) => typeof feature !== 'string' || !feature)) {
    throw new TypeError('requiredFeatures must be an array of non-empty strings');
  }
  let adapter = null;
  try {
    adapter = await gpu.requestAdapter();
  } catch {}
  if (!adapter) {
    try {
      adapter = await gpu.requestAdapter({ powerPreference: 'high-performance' });
    } catch {}
  }
  if (!adapter) {
    try {
      adapter = await gpu.requestAdapter({ powerPreference: 'low-power' });
    } catch {}
  }
  if (!adapter) {
    try {
      adapter = await gpu.requestAdapter({ forceFallbackAdapter: true });
    } catch {}
  }
  if (!adapter) throw new Error('WebGPU is exposed, but no GPU adapter is available. Check browser GPU settings and drivers.');
  const missingFeatures = requiredFeatures.filter((feature) => !adapter.features?.has?.(feature));
  if (missingFeatures.length > 0) throw new Error(`This GPU adapter does not support required features: ${missingFeatures.join(', ')}`);
  let device;
  try {
    device = await adapter.requestDevice({ requiredFeatures });
    return {
      vendor: adapter.info?.vendor ?? '',
      architecture: adapter.info?.architecture ?? '',
      device: adapter.info?.device ?? '',
      description: adapter.info?.description ?? '',
      shaderF16: Boolean(adapter.features?.has?.('shader-f16')),
    };
  } catch (error) {
    throw new Error(`WebGPU device initialization failed: ${error.message ?? String(error)}`, { cause: error });
  } finally {
    device?.destroy?.();
  }
}
