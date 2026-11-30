import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectBundlerConfigurations, inspectHtmlEntrypoints, inspectPackageGraph, inspectSourceGraph, auditPackageBoundaries } from '../scripts/check-package-boundaries.mjs';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('filesystem audit supports packages-only roots without skipping package imports or missing manifests', async t => {
  const root = await mkdtemp(join(tmpdir(), 'package-only-boundary-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await assert.rejects(auditPackageBoundaries(root), /must contain src or packages/);
  const compiler = join(root, 'packages', 'compiler');
  await mkdir(compiler, { recursive: true });
  await assert.rejects(auditPackageBoundaries(root), { code: 'ENOENT' });
  await writeFile(join(compiler, 'package.json'), JSON.stringify({ name: '@satsuki/compiler', type: 'module', exports: { '.': './index.js' } }));
  await writeFile(join(compiler, 'index.js'), 'export const compile = () => null;');
  const valid = await auditPackageBoundaries(root);
  assert.equal(valid.passed, true, JSON.stringify(valid.errors));
  assert.equal(valid.audit.packages, 1);
  assert.equal(valid.audit.sourceFiles, 1);
  await writeFile(join(compiler, 'index.js'), "import './missing.js';");
  const invalid = await auditPackageBoundaries(root);
  assert.equal(invalid.passed, false);
  assert.ok(invalid.errors.some(error => error.code === 'missing_relative_dependency'));
  await writeFile(join(root, 'src'), 'not a directory');
  await assert.rejects(auditPackageBoundaries(root), { code: 'ENOTDIR' });
});

test('HTML inventory rejects stray and inline executables and validates owned module entries', () => {
  const layers = [
    { name: 'playground', roots: ['packages/playground'], dependencies: [] },
    { name: 'consumer', roots: ['examples/demo'], dependencies: [] },
  ];
  const errors = inspectHtmlEntrypoints({
    'showcase.html': '<script src="./hidden.js"></script>',
    'packages/playground/inline.html': '<script>window.hidden = true</script>',
    'packages/playground/index.html': '<script type="module" src="/main.js"></script>',
    'packages/playground/escaped.html': '<link rel="stylesheet" href="../../facade/private.css"><script type="module" src="/main.js"></script>',
    'examples/demo/index.html': '<script type="module" src="/main.js"></script>',
  }, ['packages/playground/main.js', 'examples/demo/main.js'], layers);
  assert.ok(errors.some((error) => error.code === 'unowned_executable_html'));
  assert.ok(errors.some((error) => error.code === 'inline_executable_html'));
  assert.ok(errors.some((error) => error.code === 'html_asset_escape'));
  assert.equal(errors.some((error) => error.code === 'missing_html_script'), false);
});

test('boundary checker confines concrete models and demo business constants to playground/consumers', () => {
  const report = inspectSourceGraph({
    'src/inference/model.js': "export const config = { repo: 'onnx-community/Hidden', localBaseUrl: '/models/' };",
    'src/library/actions.js': 'export const savePreset = () => true;',
    'src/config/models.js': "export const DEFAULT_MODEL_KEY = 'demo';",
  });
  assert.ok(report.errors.some((error) => error.code === 'concrete_model_configuration' && error.path === 'src/inference/model.js'));
  assert.ok(report.errors.some((error) => error.code === 'demo_business_configuration' && error.path === 'src/library/actions.js'));
  assert.equal(report.errors.some((error) => error.path === 'src/config/models.js'), false);
});

test('boundary checker keeps checkpoint prompts and identities out of generic engine layers', () => {
  const report = inspectSourceGraph({
    'src/compiler/checkpoint.js': "export const id = 'qwen3-0.6b/curriculum-v7/ast-edit';",
    'src/ui/checkpoint.js': "export const id = 'qwen3-0.6b/curriculum-v7/ast-edit';",
  });
  assert.deepEqual(report.errors.filter((error) => error.code === 'checkpoint_specific_configuration').map((error) => error.path), [
    'src/compiler/checkpoint.js',
  ]);
});

test('boundary checker follows imported internals rather than trusting entry names', () => {
  const report = inspectSourceGraph({
    'src/inference/client.js': "export { run } from './internal.js';",
    'src/inference/internal.js': "import { compile } from '../compiler/index.js';",
    'src/compiler/index.js': "import { validate } from '../contracts/schema.js';",
    'src/contracts/schema.js': 'export const validate = () => true;',
  });
  assert.equal(report.passed, false);
  assert.deepEqual(report.errors.map((error) => error.message), ['inference -> compiler is forbidden']);
});

test('boundary checker accepts generic injected layers and rejects reverse kit dependencies', () => {
  const valid = inspectSourceGraph({
    'src/core/renderer.js': "import { validate } from '../contracts/schema.js'; export const render = (adapters) => adapters;",
    'src/core/catalog.js': 'export const catalog = true;',
    'src/contracts/schema.js': 'export const validate = () => true;',
    'src/ui/index.js': "import { register } from '../core/catalog.js';",
    'src/main.js': "import { create } from './index.js';",
    'src/index.js': 'export const create = () => true;',
  });
  assert.equal(valid.passed, true);
  const bad = inspectSourceGraph({
    'src/core/catalog.js': "import { kit } from '../ui/index.js';",
    'src/ui/index.js': 'export const kit = true;',
  });
  assert.equal(bad.errors[0].message, 'renderer -> components is forbidden');
});

test('boundary checker covers literal dynamic imports, worker entry URLs and hidden vocabularies', () => {
  const report = inspectSourceGraph({
    'src/inference/client.js': "const worker = new URL('../core/renderer.js', import.meta.url); const loader = import('../ui/index.js'); const lazy = import(moduleName); const NODE_TYPES = ['button'];",
  });
  assert.equal(report.passed, false);
  assert.equal(report.errors.filter((error) => error.code === 'forbidden_dependency').length, 2);
  assert.ok(report.errors.some((error) => error.code === 'nonliteral_dynamic_dependency'));
  assert.ok(report.errors.some((error) => error.code === 'duplicated_vocabulary'));
});

test('boundary checker follows CommonJS require calls in cjs modules', () => {
  const report = inspectSourceGraph({
    'src/inference/client.cjs': "const components = require('../ui/index.js');",
    'src/ui/index.js': 'export const components = true;',
  });
  assert.ok(report.edges.some((edge) => edge.kind === 'require' && edge.dependency === 'components'));
  assert.ok(report.errors.some((error) => error.code === 'forbidden_dependency' && error.path === 'src/inference/client.cjs'));
});

test('boundary checker derives duplicated vocabulary only from syntax declarations', () => {
  const report = inspectSourceGraph({
    'src/inference/client.js': "// const NODE_TYPES = ['button'];\nexport const note = 'const BUILTIN_TYPES = []';",
  });
  assert.equal(report.passed, true);
});

test('boundary checker reports source files with no architecture owner', () => {
  const report = inspectSourceGraph({ 'src/orphan.js': 'export const orphan = true;' });
  assert.deepEqual(report.errors.map(({ code }) => code), ['unowned_source']);
});

test('package graph follows CSS imports and enforces source plus manifest layers', () => {
  const layers = [
    { name: 'components', roots: ['packages/components'], dependencies: [] },
    { name: 'facade', roots: ['packages/facade'], dependencies: ['components'] },
    { name: 'playground', roots: ['packages/playground'], dependencies: ['facade'] },
  ];
  const manifests = {
    '@satsuki/components': { path: 'packages/components', manifest: { name: '@satsuki/components', exports: { './styles/minimal.css': './styles/minimal.css' } } },
    'satsuki-ui': { path: 'packages/facade', manifest: { name: 'satsuki-ui', exports: { './styles/*': './styles/*' }, dependencies: { '@satsuki/components': '0.1.0' } } },
    '@satsuki/playground': { path: 'packages/playground', manifest: { name: '@satsuki/playground', exports: { './style.css': './style.css' }, dependencies: { 'satsuki-ui': '0.1.0' } } },
  };
  const report = inspectPackageGraph({
    'packages/components/styles/minimal.css': ':root {}',
    'packages/facade/styles/minimal.css': "@import '@satsuki/components/styles/minimal.css';",
    'packages/playground/style.css': "@import url('@satsuki/components/styles/minimal.css');",
  }, manifests, layers);
  assert.ok(report.edges.some((edge) => edge.kind === 'css-import' && edge.layer === 'playground' && edge.dependency === 'components'));
  assert.ok(report.errors.some((error) => error.code === 'undeclared_dependency' && error.path === 'packages/playground/style.css'));
  assert.ok(report.errors.some((error) => error.code === 'forbidden_dependency' && error.path === 'packages/playground/style.css'));

  const manifestReport = inspectPackageGraph({}, {
    ...manifests,
    '@satsuki/playground': {
      ...manifests['@satsuki/playground'],
      manifest: { ...manifests['@satsuki/playground'].manifest, dependencies: { 'satsuki-ui': '0.1.0', '@satsuki/components': '0.1.0' } },
    },
  }, layers);
  assert.ok(manifestReport.errors.some((error) => error.code === 'forbidden_manifest_dependency' && error.path === 'packages/playground/package.json'));
});

test('package graph checks declaration imports, module URLs, workers and package confinement', () => {
  const layers = [
    { name: 'components', roots: ['packages/components'], dependencies: [] },
    { name: 'inference', roots: ['packages/inference'], dependencies: [] },
  ];
  const manifests = {
    '@satsuki/components': { path: 'packages/components', manifest: { name: '@satsuki/components', exports: { '.': './index.js' } } },
    '@satsuki/inference': { path: 'packages/inference', manifest: { name: '@satsuki/inference', exports: { '.': './client.js' } } },
  };
  const report = inspectPackageGraph({
    'packages/components/index.js': 'export const component = true;',
    'packages/inference/client.js': "const one = new Worker(new URL('../components/worker.js', import.meta.url)); const two = new URL(assetName, import.meta.url); const three = new Worker(workerEntry); const four = new Worker('../components/direct-worker.js');",
    'packages/inference/client.d.ts': "export type Component = import('@satsuki/components').Component;",
  }, manifests, layers);
  for (const code of ['private_cross_package_path', 'nonliteral_url_dependency', 'nonliteral_worker_dependency', 'undeclared_dependency', 'forbidden_dependency']) {
    assert.ok(report.errors.some((error) => error.code === code), `missing ${code}`);
  }
  assert.ok(report.edges.some((edge) => edge.kind === 'module-url'));
  assert.ok(report.edges.some((edge) => edge.kind === 'worker'));
});

test('package graph resolves exact and wildcard package imports before graph enforcement', () => {
  const layers = [
    { name: 'components', roots: ['packages/components'], dependencies: [] },
    { name: 'inference', roots: ['packages/inference'], dependencies: [] },
  ];
  const manifests = {
    '@satsuki/components': { path: 'packages/components', manifest: { name: '@satsuki/components', exports: { '.': './index.js', './*': './*.js' } } },
    '@satsuki/inference': {
      path: 'packages/inference',
      manifest: {
        name: '@satsuki/inference',
        exports: { '.': './client.js' },
        imports: { '#kit': '@satsuki/components', '#kit/*': '@satsuki/components/*' },
      },
    },
  };
  const report = inspectPackageGraph({
    'packages/components/index.js': 'export const component = true;',
    'packages/components/button.js': 'export const button = true;',
    'packages/inference/client.js': "import '#kit'; import '#kit/button';",
  }, manifests, layers);
  assert.equal(report.errors.filter((error) => error.code === 'undeclared_dependency').length, 2);
  assert.equal(report.errors.filter((error) => error.code === 'forbidden_dependency').length, 2);
  assert.ok(report.edges.some((edge) => edge.to === 'packages/components/index.js'));
  assert.ok(report.edges.some((edge) => edge.to === 'packages/components/button.js'));
});

test('IR contracts reject concrete browser and storage backend ownership', () => {
  const report = inspectSourceGraph({
    'packages/ir/contracts/storage.js': 'export const open = () => globalThis.indexedDB.open("scenes", 1);',
    'packages/facade/platform/storage.js': 'export const open = () => globalThis.indexedDB.open("scenes", 1);',
  }, [
    { name: 'contracts', roots: ['packages/ir'], dependencies: [] },
    { name: 'facade', roots: ['packages/facade'], dependencies: ['contracts'] },
  ]);
  assert.deepEqual(report.errors.filter(error => error.code === 'platform_backend_in_contracts').map(error => error.path), [
    'packages/ir/contracts/storage.js',
  ]);
});

test('package graph rejects hidden runtime sources, stale entries and dev-only runtime imports', () => {
  const layers = [{ name: 'inference', roots: ['packages/inference'], dependencies: [] }];
  const manifests = {
    '@satsuki/inference': {
      path: 'packages/inference',
      manifest: {
        name: '@satsuki/inference',
        files: ['inference'],
        exports: { '.': './inference/client.js' },
        types: './inference/missing.d.ts',
        devDependencies: { 'backend-only-in-dev': '1.0.0' },
      },
    },
  };
  const report = inspectPackageGraph({
    'packages/inference/inference/client.js': "import backend from 'backend-only-in-dev'; export default backend;",
    'packages/inference/config/hidden.js': 'export const hidden = true;',
  }, manifests, layers);
  for (const code of ['source_excluded_from_package', 'missing_manifest_entry', 'dev_only_runtime_dependency']) {
    assert.ok(report.errors.some((error) => error.code === code), `missing ${code}`);
  }
});

test('boundary checker resolves qualified and aliased Worker and URL constructors fail closed', () => {
  const report = inspectSourceGraph({
    'src/inference/client.js': `
      const root = globalThis;
      const WorkerAlias = root.Worker;
      const URLAlias = root['URL'];
      const { SharedWorker: SharedAlias, URL: DestructuredURL } = globalThis;
      new WorkerAlias(new URLAlias('./worker.js', import.meta.url));
      new SharedAlias('./shared.js');
      new workerThreads.Worker('./thread.js');
      new globalThis.URL('./wrong-base.js', location.href);
      new DestructuredURL(\`./\${workerName}.js\`, import.meta.url);
      new globalThis[constructorName]('./opaque.js');
    `,
  });
  assert.ok(report.edges.some((edge) => edge.kind === 'module-url' && edge.to === 'src/inference/worker.js'));
  assert.ok(report.edges.some((edge) => edge.kind === 'worker' && edge.to === 'src/inference/shared.js'));
  assert.ok(report.edges.some((edge) => edge.kind === 'worker' && edge.to === 'src/inference/thread.js'));
  for (const code of ['missing_relative_dependency', 'unsupported_url_base', 'nonliteral_url_dependency', 'unsupported_dependency_constructor']) {
    assert.ok(report.errors.some((error) => error.code === code), `missing ${code}`);
  }
});

test('boundary checker rejects remote source dependencies and missing relative dependencies', () => {
  const report = inspectSourceGraph({
    'src/inference/client.js': `
      import 'https://cdn.example/module.js';
      export * from './missing.js';
      import('//cdn.example/lazy.js');
      require('data:text/javascript,export default 1');
    `,
  });
  assert.equal(report.errors.filter((error) => error.code === 'remote_source_dependency').length, 3);
  assert.ok(report.errors.some((error) => error.code === 'missing_relative_dependency' && error.target === 'src/inference/missing.js'));
});

test('package graph validates every supported conditional manifest branch and unused export', () => {
  const layers = [{ name: 'inference', roots: ['packages/inference', 'packages/helper'], dependencies: [] }];
  const manifests = {
    '@satsuki/inference': {
      path: 'packages/inference',
      manifest: {
        name: '@satsuki/inference',
        exports: {
          '.': { import: './client.js', require: './missing.cjs', types: './missing.d.ts' },
          './unused.js': './ghost.js',
          './styles/*': './styles/*',
        },
        imports: {
          '#internal': {
            browser: './browser.js',
            node: './missing-node.js',
            default: ['./fallback.js', './missing-fallback.js'],
          },
          '#workspace': { import: '@satsuki/helper', require: '@satsuki/helper/private.js' },
        },
      },
    },
    '@satsuki/helper': {
      path: 'packages/helper',
      manifest: { name: '@satsuki/helper', exports: { '.': './index.js' } },
    },
  };
  const report = inspectPackageGraph({
    'packages/inference/client.js': 'export const client = true;',
    'packages/inference/browser.js': 'export const browser = true;',
    'packages/inference/fallback.js': 'export const fallback = true;',
    'packages/inference/styles/theme.css': ':root {}',
    'packages/helper/index.js': 'export const helper = true;',
  }, manifests, layers);
  assert.deepEqual(
    report.errors.filter((error) => error.code === 'missing_manifest_export_target').map((error) => error.target).sort(),
    ['packages/inference/ghost.js', 'packages/inference/missing.cjs', 'packages/inference/missing.d.ts'],
  );
  assert.deepEqual(
    report.errors.filter((error) => error.code === 'missing_manifest_import_target').map((error) => error.target).sort(),
    ['packages/inference/missing-fallback.js', 'packages/inference/missing-node.js'],
  );
  assert.equal(report.errors.filter((error) => error.code === 'undeclared_manifest_import_dependency').length, 2);
  assert.ok(report.errors.some((error) => error.code === 'unexported_manifest_import_target'));
});

test('package graph verifies CSS URLs for existence, remoteness and package confinement', () => {
  const layers = [
    { name: 'components', roots: ['packages/components'], dependencies: [] },
    { name: 'renderer', roots: ['packages/renderer'], dependencies: [] },
  ];
  const manifests = {
    '@satsuki/components': { path: 'packages/components', manifest: { name: '@satsuki/components', exports: { './theme.css': './styles/theme.css' } } },
    '@satsuki/renderer': { path: 'packages/renderer', manifest: { name: '@satsuki/renderer' } },
  };
  const sources = {
    'packages/components/styles/theme.css': `
      @font-face { src: url('./font.woff2'); }
      .missing { background: url('./missing.png'); }
      .escape { background: url('../../renderer/secret.png'); }
      .remote { background: url('https://cdn.example/image.png'); }
      .computed { background: url(var(--image)); }
    `,
  };
  const report = inspectPackageGraph(sources, manifests, layers, [
    ...Object.keys(sources),
    'packages/components/styles/font.woff2',
    'packages/renderer/secret.png',
  ]);
  assert.ok(report.edges.some((edge) => edge.kind === 'css-url' && edge.to === 'packages/components/styles/font.woff2'));
  for (const code of ['missing_relative_dependency', 'private_cross_package_path', 'remote_source_dependency', 'nonliteral_css_url_dependency']) {
    assert.ok(report.errors.some((error) => error.code === code), `missing ${code}`);
  }
});

test('HTML inventory checks local assets even when the document has no scripts', () => {
  const layers = [{ name: 'playground', roots: ['packages/playground'], dependencies: [] }];
  const errors = inspectHtmlEntrypoints({
    'packages/playground/docs.html': '<link rel=stylesheet href=./missing.css><img src="./logo.svg" srcset="./logo.svg 1x, ./missing@2x.svg 2x">',
  }, [], layers, ['packages/playground/logo.svg']);
  assert.ok(errors.some((error) => error.code === 'missing_html_asset' && error.target === 'packages/playground/missing.css'));
  assert.ok(errors.some((error) => error.code === 'missing_html_asset' && error.target === 'packages/playground/missing@2x.svg'));
  assert.equal(errors.some((error) => error.target === 'packages/playground/logo.svg'), false);
});

test('hardcoding audit rejects module-level computed model and asset configuration but permits generic URL utilities', () => {
  const report = inspectSourceGraph({
    'src/inference/hidden.js': `
      const MODEL_ID = environment.selectedModel;
      const modelAssetPath = root + '/weights.onnx';
      const workerEntry = chooseWorker(mode);
      const hiddenConfig = { repo: environment.modelRepo };
      export function resolveUrl(value, base) { return new URL(value, base).href; }
    `,
    'src/config/models.js': `
      const MODEL_ID = environment.selectedModel;
      const modelAssetPath = root + '/weights.onnx';
    `,
  });
  assert.equal(report.errors.filter((error) => error.code === 'runtime_computed_model_configuration'
    && error.path === 'src/inference/hidden.js').length, 4);
  assert.equal(report.errors.some((error) => error.code === 'runtime_computed_model_configuration'
    && error.path === 'src/config/models.js'), false);
  assert.equal(report.errors.some((error) => /resolveUrl/.test(error.message)), false);
});

test('component vocabularies stay with components, fixtures or contracts', () => {
  const report = inspectSourceGraph({
    'src/inference/types.js': "const COMPONENT_TYPES = ['button', 'card'];",
    'src/contracts/types.js': "const COMPONENT_TYPES = ['button', 'card'];",
    'src/inference/fixtures/types.js': "const COMPONENT_TYPES = ['button', 'card'];",
    'src/inference/single.js': "export const example = { type: 'button' };",
  });
  assert.deepEqual(report.errors.filter((error) => error.code === 'component_type_vocabulary_outside_owner')
    .map((error) => error.path), ['src/inference/types.js']);
});

test('business action literals stay in hosts while protocol opcodes remain generic', () => {
  const report = inspectSourceGraph({
    'src/library/actions.js': `
      const actions = { savePreset() {}, exportCsv() {} };
      export const scene = { action: 'apply-filters' };
    `,
    'src/inference/opcodes.js': `
      const MODEL_IR_ACTIONS = ['set', 'unset', 'remove', 'add', 'move', 'replace'];
      export const operation = { action: 'replace' };
    `,
    'src/main.js': "const actions = { savePreset() {} }; const scene = { action: 'apply-filters' };",
  });
  assert.ok(report.errors.some((error) => error.code === 'demo_business_actions_outside_host'
    && error.path === 'src/library/actions.js'));
  assert.equal(report.errors.some((error) => error.code === 'demo_business_actions_outside_host'
    && error.path === 'src/inference/opcodes.js'), false);
  assert.equal(report.errors.some((error) => error.code === 'demo_business_actions_outside_host'
    && error.path === 'src/main.js'), false);
});

test('bundler audit accepts static entries and rejects computed worker, input and alias configuration', () => {
  const errors = inspectBundlerConfigurations({
    'vite.config.js': `
      import { defineConfig } from 'vite';
      export default defineConfig({ root: 'packages/playground', worker: { format: 'es' },
        build: { outDir: 'dist', rollupOptions: { input: entryFor(mode) } },
        resolve: { alias: aliases },
        plugins: [new Worker(new URL('./workers/' + workerName, import.meta.url))] });
    `,
  }, ['vite.config.js', 'packages/playground/main.js']);
  assert.ok(errors.some((error) => error.code === 'runtime_computed_bundler_configuration'));
  assert.ok(errors.some((error) => error.code === 'nonliteral_url_dependency'));

  const valid = inspectBundlerConfigurations({
    'vite.config.js': `import { defineConfig } from 'vite'; import { fileURLToPath } from 'node:url'; export default defineConfig({
      root: 'packages/playground', worker: { format: 'es' },
      build: { outDir: 'dist', rollupOptions: { input: './packages/playground/main.js' } },
      resolve: { alias: { '@app': fileURLToPath(new URL('./packages/playground', import.meta.url)) } }
    });`,
  }, ['vite.config.js', 'packages/playground/main.js']);
  assert.deepEqual(valid, []);
});

test('HTML import maps require static local JSON mappings confined to the host', () => {
  const layers = [{ name: 'playground', roots: ['packages/playground'], dependencies: [] }];
  const valid = inspectHtmlEntrypoints({
    'packages/playground/index.html': '<script type="importmap">{"imports":{"#app":"./main.js"}}</script>',
  }, ['packages/playground/main.js'], layers);
  assert.deepEqual(valid, []);
  const errors = inspectHtmlEntrypoints({
    'packages/playground/remote.html': '<script type="importmap">{"imports":{"x":"https://cdn.example/x.js"}}</script>',
    'packages/playground/dynamic.html': '<script type="importmap">window.map</script>',
    'packages/playground/external.html': '<script type="importmap" src="./map.json"></script>',
  }, [], layers);
  for (const code of ['remote_import_map_target', 'invalid_import_map', 'external_import_map']) {
    assert.ok(errors.some((error) => error.code === code), `missing ${code}`);
  }
});
