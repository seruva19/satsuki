import { validateSpec } from '@satsuki/renderer/core/schema.js';
import { parseModelOutput } from '@satsuki/compiler/compiler/prompt.js';
import { buildUIConstraints } from '@satsuki/inference/inference/ui-constraints.js';
import { validateWorkerStageReceipt } from '@satsuki/inference/inference/worker-stage-receipt.js';
import { applyEditOperations, parseEditOperations } from '@satsuki/compiler/experimental/edit-operations.js';
import { SatsukiCompiler } from '@satsuki/compiler/compiler/index.js';
import { checkPreflight } from '@satsuki/inference/inference/guardrails.js';
import { canonicalJson } from '@satsuki/ir/contracts/capabilities.js';
import { defaultCatalog } from '@satsuki/components/ui/catalog.js';
import { defaultPlanRecipes } from '@satsuki/components/ui/plan-recipes.js';
import { buildCapabilitySnapshot } from '../library/capabilities.js';
import { parseResponseEnvelope } from '@satsuki/ir/contracts/response.js';
import { lowerModelIr } from '@satsuki/compiler/compiler/model-ir.js';

function correctionMessage(errors, responseFormat) {
  if (responseFormat === 'satsuki-model/0') return [
    'Your previous S0 response was invalid.',
    'Return one complete canonical S0 document only, with no JSON, prose, markdown, or code fence.',
    'Fix these exact validation errors:',
    ...errors.map((error) => `- ${error}`),
  ].join('\n');
  return [
    'Your previous response was invalid.',
    'Return one complete JSON object that satisfies the requested schema. Return JSON only, with no prose or markdown.',
    'Fix these exact validation errors:',
    ...errors.map((error) => `- ${error}`),
  ].join('\n');
}

function redactDiagnosticError(error) {
  const text = typeof error === 'string' ? error : 'Validation failed';
  // Paths, quoted values and parser excerpts may contain untrusted prompt/output
  // data. Redacted diagnostics expose the failure class without echoing it.
  if (/JSON|parse|object/i.test(text)) return 'Model output was not valid JSON for the selected protocol';
  if (/unknown action|event payload/i.test(text)) return 'Generated scene referenced an unavailable action';
  if (/binding|path/i.test(text)) return 'Generated scene contained an invalid binding';
  if (/resource policy|resource URL/i.test(text)) return 'Generated scene contained a rejected resource URL';
  if (/unsupported type|unknown property|expected|required|maximum|minimum|invalid/i.test(text)) return 'Generated scene failed schema validation';
  return 'Generated output failed validation';
}

function redactDiagnosticMetrics(metrics) {
  if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) return {};
  const safe = {};
  for (const [key, value] of Object.entries(metrics)) {
    if ((typeof value === 'number' && Number.isFinite(value)) || typeof value === 'boolean' || value === null) safe[key] = value;
  }
  if (metrics.workerStages != null) {
    try { safe.workerStages = validateWorkerStageReceipt(metrics.workerStages); } catch { /* Invalid receipts are not exposed. */ }
  }
  if (metrics.decoderMetrics && typeof metrics.decoderMetrics === 'object' && !Array.isArray(metrics.decoderMetrics)) {
    const counters = {};
    for (const key of ['processingMs', 'candidateChecks', 'rejectedTokens', 'fallbackChecks', 'fallbackRejectedTokens', 'fallbackRecoveries']) {
      const value = metrics.decoderMetrics[key];
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) counters[key] = value;
    }
    if (Object.keys(counters).length) safe.decoderMetrics = Object.freeze(counters);
  }
  return safe;
}

function generationOutcome(attemptCount, success) {
  return Object.freeze({
    attemptCount,
    firstAttemptSuccess: Boolean(success && attemptCount === 1),
    assistedSuccess: Boolean(success && attemptCount > 1),
  });
}

const PUBLIC_VALIDATION_CODES = new Set([
  'unknown_property',
  'invalid_anchor',
  'target_not_found',
  'resource_limit',
]);

function assertGeneratedScene(node, capabilities) {
  if (!node || typeof node !== 'object') return;
  const descriptor = capabilities.types[node.type];
  if (!descriptor?.generation) throw new TypeError(`Component "${node.type}" is not generation-qualified`);
  for (const child of node.children ?? []) assertGeneratedScene(child, capabilities);
  for (const [key, schema] of Object.entries(descriptor.properties ?? {})) {
    if (schema.$ref === 'node' && node[key]) assertGeneratedScene(node[key], capabilities);
  }
}

export async function generateValidated(client, messages, {
  maxNewTokens = 1024,
  context = {},
  maxRetries = 1,
  onRetry,
  requestPolicy,
  diagnostics = 'redacted',
} = {}) {
  if (requestPolicy !== undefined && typeof requestPolicy !== 'function') {
    throw new TypeError('requestPolicy must be a function');
  }
  if (!Number.isInteger(maxRetries) || maxRetries < 0 || maxRetries > 3) {
    throw new RangeError('maxRetries must be an integer from 0 to 3');
  }
  if (!['redacted', 'local-full'].includes(diagnostics)) throw new TypeError('diagnostics must be "redacted" or "local-full"');
  const diagnosticAttempt = (generated, errors, attemptMessages, uiConstraints) => diagnostics === 'local-full'
    ? { text: generated.text, metrics: generated.metrics, errors, messages: attemptMessages, uiConstraints }
    : { outputBytes: new TextEncoder().encode(generated.text).byteLength, metrics: redactDiagnosticMetrics(generated.metrics),
      errors: errors.map(redactDiagnosticError) };
  const suppliedCatalog = context.catalog != null;
  const catalog = context.catalog ?? defaultCatalog;
  const recipes = context.recipes ?? (suppliedCatalog ? null : defaultPlanRecipes);
  const formats = recipes
    ? ['satsuki-ast/1', 'satsuki-ir/1', 'satsuki-edit/1', 'satsuki-response/1']
    : ['satsuki-ast/1'];
  context = { ...context, catalog, recipes,
    capabilities: context.capabilities ?? buildCapabilitySnapshot({ ...context, catalog, formats }),
    format: context.format ?? 'legacy' };

  let currentMessages = messages.slice();
  const attempts = [];
  const uiConstraints = buildUIConstraints({ ...context,
    format: context.responseFormat ?? (context.format === 'legacy' ? 'satsuki-ir/1' : (context.currentSpec ? 'satsuki-edit/1' : 'satsuki-ast/1')),
    legacy: context.format === 'legacy' && context.responseFormat !== 'satsuki-response/1' });
  const canonicalResponse = context.responseFormat === 'satsuki-response/1';
  const modelIrResponse = context.responseFormat === 'satsuki-model/0';

  // Fast preflight guardrail check
  const lastUserMsg = messages.slice().reverse().find((m) => m.role === 'user');
  if (lastUserMsg && typeof lastUserMsg.content === 'string') {
    let requestText = lastUserMsg.content;
    try {
      const parsed = JSON.parse(requestText);
      if (parsed && typeof parsed.request === 'string') {
        requestText = parsed.request;
      }
    } catch (_) {}

    const shapePreflight = checkPreflight(requestText);
    if (!shapePreflight.allowed) {
      return {
        status: 'unsupported',
        reason: shapePreflight.refusalMessage ?? shapePreflight.reason,
        attempts: [],
        generationOutcome: generationOutcome(0, false),
      };
    }
    const policyResult = requestPolicy?.(requestText, context);
    if (policyResult && !policyResult.allowed) {
      return {
        status: 'unsupported',
        reason: policyResult.refusalMessage ?? policyResult.reason,
        attempts: [],
        generationOutcome: generationOutcome(0, false),
      };
    }

  }

  const compiler = new SatsukiCompiler();

  for (let attemptIndex = 0; attemptIndex <= maxRetries; attemptIndex += 1) {
    const attemptMessages = currentMessages.map((message) => ({ ...message }));
    let generated;
    try {
      generated = await client.generate(attemptMessages, { maxNewTokens, uiConstraints, diagnostics,
        ...(modelIrResponse ? { outputProtocol: 'satsuki-model/0' } : {}) });
    } catch (error) {
      if (error && (typeof error === 'object' || typeof error === 'function')) {
        Object.defineProperty(error, 'generationOutcome', {
          value: generationOutcome(attemptIndex + 1, false), enumerable: true, configurable: true,
        });
      }
      throw error;
    }
    if (!generated || typeof generated.text !== 'string') {
      throw new Error('Client returned invalid or missing text');
    }
    let spec;
    let operations = null;
    let localDefaults = {};
    let localRemovals = [];
    let execution;
    const stagedState = structuredClone(context.state ?? {});
    const stagedContext = { ...context, state: stagedState, data: structuredClone(context.data ?? {}), actions: { ...(context.actions ?? {}) } };
    let validationError;
    let errors;
    let status = 'ready';
    let generatedAst = false;

    try {
      if (generated.metrics?.truncated === true) {
        throw new TypeError('Generated output was truncated');
      }
      const parsed = modelIrResponse
        ? parseResponseEnvelope(lowerModelIr(generated.text, {
          capabilities: context.capabilities, recipes: context.recipes, currentSpec: context.currentSpec,
        }), { capabilities: context.capabilities, currentSpec: context.currentSpec })
        : (canonicalResponse
          ? parseResponseEnvelope(generated.text, { capabilities: context.capabilities, currentSpec: context.currentSpec })
          : parseModelOutput(generated.text));

      if ((canonicalResponse || modelIrResponse) && parsed.kind === 'unsupported') {
        attempts.push(diagnosticAttempt(generated, [], attemptMessages, uiConstraints));
        return { ...generated, status: 'unsupported', reason: parsed.reason, attempts,
          generationOutcome: generationOutcome(attempts.length, true) };
      }
      if ((canonicalResponse || modelIrResponse) && parsed.kind === 'ambiguous') {
        attempts.push(diagnosticAttempt(generated, [], attemptMessages, uiConstraints));
        return { ...generated, status: 'ambiguous', question: parsed.question, candidates: parsed.candidates.slice(), attempts,
          generationOutcome: generationOutcome(attempts.length, true) };
      }
      const plan = (canonicalResponse || modelIrResponse) ? parsed.plan : parsed;

      if (plan.op === 'create' || plan.op === 'edit') {
        const transaction = compiler.compileTransaction(plan, {
          ...stagedContext,
          format: (canonicalResponse || modelIrResponse) ? 'satsuki-response/1' : stagedContext.format,
        });
        spec = transaction.spec;
        operations = plan.op === 'edit' ? transaction.operations : ((canonicalResponse || modelIrResponse) ? [] : null);
        execution = transaction.execution;
        localDefaults = transaction.localDefaults;
        localRemovals = transaction.localRemovals;
        if (Object.keys(localDefaults).length) {
          stagedState.uiLocal ??= {};
          for (const [path, value] of Object.entries(localDefaults)) {
            const key = path.slice('uiLocal.'.length);
            if (!Object.hasOwn(stagedState.uiLocal, key)) stagedState.uiLocal[key] = structuredClone(value);
          }
        }
        for (const path of localRemovals) if (path.startsWith('uiLocal.')) delete stagedState.uiLocal?.[path.slice('uiLocal.'.length)];
        stagedContext.capabilities = buildCapabilitySnapshot({ catalog, state: stagedState, data: stagedContext.data,
          actions: stagedContext.actions, actionDescriptors: stagedContext.actionDescriptors });
      } else if (context?.currentSpec && (plan.version === 'satsuki-edit/1' || generated.text.includes('"satsuki-edit/1"'))) {
        const envelope = plan.version === 'satsuki-edit/1' ? plan : parseEditOperations(generated.text);
        operations = envelope.ops;
        spec = applyEditOperations(context.currentSpec, envelope, { ...stagedContext, enforceGenerationPermissions: true });
      } else {
        spec = plan;
        generatedAst = true;
      }
      if (plan.op === 'edit' && context.currentSpec && canonicalJson(spec) === canonicalJson(context.currentSpec)
        && !Object.keys(localDefaults).length && !localRemovals.length) {
        if (canonicalResponse || modelIrResponse) status = 'no_change';
        else throw new Error('Edit produced a canonical no-op');
      }
      const validation = validateSpec(spec, stagedContext);
      if (!validation.valid) {
        errors = validation.errors.slice();
        validationError = new TypeError(`Invalid Satsuki spec: ${errors.join('; ')}`);
      }
      else if (generatedAst) assertGeneratedScene(spec.root, context.capabilities);
    } catch (error) {
      validationError = error;
      errors = [error.message];
    }

    const attempt = diagnosticAttempt(generated, errors ?? [], attemptMessages, uiConstraints);
    attempts.push(attempt);
    if (!validationError) {
      const outcome = generationOutcome(attempts.length, true);
      if (status === 'no_change') return { ...generated, status, attempts, generationOutcome: outcome };
      return { ...generated, status, spec, operations, ...(execution ? { execution } : {}), localDefaults, localRemovals, attempts,
        generationOutcome: outcome };
    }

    if (attemptIndex === maxRetries) {
      const result = diagnostics === 'local-full'
        ? { ...generated, spec: null, attempts, generationOutcome: generationOutcome(attempts.length, false) }
        : { metrics: redactDiagnosticMetrics(generated.metrics), spec: null, attempts,
          generationOutcome: generationOutcome(attempts.length, false) };
      const exposedError = diagnostics === 'local-full' ? validationError : new TypeError('Generated output failed validation');
      if (diagnostics !== 'local-full' && PUBLIC_VALIDATION_CODES.has(validationError?.code)) {
        exposedError.code = validationError.code;
      }
      exposedError.result = result;
      exposedError.attempts = attempts;
      exposedError.generationOutcome = result.generationOutcome;
      throw exposedError;
    }

    currentMessages = [
      ...currentMessages,
      { role: 'assistant', content: generated.text },
      { role: 'user', content: correctionMessage(errors, context.responseFormat) },
    ];
    onRetry?.(diagnostics === 'local-full'
      ? { attempt: attemptIndex + 1, errors: errors.slice(), messages: currentMessages.slice() }
      : { attempt: attemptIndex + 1, errors: errors.map(redactDiagnosticError) });
  }
}
