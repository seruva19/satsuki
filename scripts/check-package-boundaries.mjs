import { readFile, readdir, writeFile, mkdir, lstat } from 'node:fs/promises';
import { resolve, relative, dirname, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import ts from 'typescript';

export const SOURCE_LAYERS = Object.freeze([
  { name: 'contracts', roots: ['src/contracts', 'src/ir'], dependencies: [] },
  { name: 'compiler', roots: ['src/compiler', 'src/experimental'], dependencies: ['contracts'] },
  { name: 'renderer', roots: ['src/core'], dependencies: ['contracts'] },
  { name: 'inference', roots: ['src/inference'], dependencies: ['contracts'] },
  { name: 'components', roots: ['src/ui', 'src/framework', 'src/styles'], dependencies: ['contracts', 'renderer'] },
  { name: 'facade', roots: ['src/adapter', 'src/library', 'src/index.js'], dependencies: ['contracts', 'compiler', 'renderer', 'inference', 'components'] },
  { name: 'playground', roots: ['src/main.js', 'src/examples.js', 'src/benchmark.js', 'src/style.css', 'src/config/models.js'], dependencies: ['facade'] },
]);

const DEPENDENCY_FIELDS = ['dependencies', 'optionalDependencies', 'peerDependencies', 'devDependencies'];
const SOURCE_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.css']);
const CONCRETE_MODEL_CONFIGURATION = /(?:onnx-community\/|satsuki-qwen|artifacts\/qwen|DEFAULT_MODEL_KEY|localBaseUrl\s*[:=]\s*['"]\/models\/)/;
const CHECKPOINT_SPECIFIC_CONFIGURATION = /(?:qwen3-0\.6b\/curriculum-v7|satsuki-curriculum-v7)/i;
const DEMO_BUSINESS_CONFIGURATION = /\b(?:applyFilters|resetFilters|savePreset|exportCsv)\b/;
const PLATFORM_BACKEND_IN_CONTRACTS = /(?:globalThis\.(?:indexedDB|caches|document|window)|\b(?:indexedDB|caches)\.(?:open|deleteDatabase|match)|\bdocument\.(?:createElement|querySelector)|\bwindow\.addEventListener)/;
const DEFAULT_COMPONENT_TYPE_WORDS = new Set([
  'column', 'row', 'grid', 'card', 'accordion', 'heading', 'text', 'metric', 'badge', 'list',
  'table', 'callout', 'progress', 'avatar', 'divider', 'code', 'timeline', 'chart', 'button',
  'input', 'toggle', 'slider', 'select', 'tabs',
]);
const PROTOCOL_ACTION_WORDS = new Set([
  'create', 'edit', 'unsupported', 'ambiguous', 'set', 'unset', 'insert', 'remove', 'add',
  'move', 'replace', 'update', 'delete', 'noop',
]);
const CONFIGURATION_SINK_NAMES = new Set([
  'modelid', 'modelkey', 'modelrepo', 'modelrevision', 'modelpath', 'modelurl', 'modelbaseurl',
  'modelasset', 'modelassets', 'modelassetpath', 'modelasseturl', 'assetbaseurl', 'assetroot',
  'modelroot', 'workerurl', 'workerpath', 'workerentry',
]);
const CONFIGURATION_PROPERTY_NAMES = new Set([
  'repo', 'modelid', 'modelkey', 'modelrepo', 'modelrevision', 'modelpath', 'modelurl',
  'modelassetpath', 'modelasseturl', 'assetbaseurl', 'localbaseurl', 'runtimebaseurl',
  'manifesturl', 'workerurl', 'workerpath', 'workerentry',
]);

export function inspectHtmlEntrypoints(htmlSources, sourcePaths, layers, assetPaths = sourcePaths) {
  const errors = [];
  const executable = new Set(sourcePaths.map((path) => path.replaceAll('\\', '/')));
  const available = new Set(assetPaths.map((path) => path.replaceAll('\\', '/')));
  for (const [rawPath, html] of Object.entries(htmlSources)) {
    const path = rawPath.replaceAll('\\', '/');
    const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)];
    const layer = ownerOf(path, layers);
    const owningRoot = layer?.roots.filter((root) => inside(path, root)).sort((a, b) => b.length - a.length)[0];
    if (scripts.length > 0 && (!layer || !owningRoot)) {
      errors.push({ path, code: 'unowned_executable_html', message: `Executable HTML must live in an owned playground or consumer: ${path}` });
      continue;
    }
    for (const [, attributes, body] of scripts) {
      const source = htmlAttribute(attributes, 'src');
      const type = htmlAttribute(attributes, 'type')?.toLowerCase();
      if (type === 'importmap') {
        if (source) {
          errors.push({ path, code: 'external_import_map', message: 'Import maps must be inline JSON so every mapping is boundary-verifiable' });
        } else {
          errors.push(...inspectImportMap(path, body, owningRoot, available));
        }
        continue;
      }
      if (!source) {
        if (body.trim()) errors.push({ path, code: 'inline_executable_html', message: 'Inline executable HTML is forbidden; use an owned source module' });
        continue;
      }
      if (isRemoteSpecifier(source)) {
        errors.push({ path, code: 'remote_html_script', message: `Remote HTML script is not boundary-verifiable: ${source}` });
        continue;
      }
      const clean = sourcePath(source);
      const target = clean.startsWith('/')
        ? `${owningRoot}/${clean.slice(1)}`
        : relative('/', resolve('/', dirname(path), clean)).replaceAll('\\', '/');
      if (!inside(target, owningRoot)) {
        errors.push({ path, target, code: 'html_script_escape', message: 'HTML entry script must remain inside its owned package or consumer' });
      } else if (!executable.has(target)) {
        errors.push({ path, target, code: 'missing_html_script', message: `Missing HTML entry script ${target}` });
      }
    }
    const localAssets = [
      ...[...html.matchAll(/<link\b([^>]*)>/gi)].map((match) => htmlAttribute(match[1], 'href')),
      ...[...html.matchAll(/<img\b([^>]*)>/gi)].map((match) => htmlAttribute(match[1], 'src')),
      ...[...html.matchAll(/<(?:source|audio|video|iframe)\b([^>]*)>/gi)].map((match) => htmlAttribute(match[1], 'src')),
      ...[...html.matchAll(/<video\b([^>]*)>/gi)].map((match) => htmlAttribute(match[1], 'poster')),
      ...[...html.matchAll(/<object\b([^>]*)>/gi)].map((match) => htmlAttribute(match[1], 'data')),
      ...[...html.matchAll(/<(?:img|source)\b([^>]*)>/gi)].flatMap((match) => srcsetValues(htmlAttribute(match[1], 'srcset'))),
    ].filter(Boolean);
    for (const asset of localAssets) {
      if (/^(?:data:|blob:|#)/i.test(asset) || isRemoteSpecifier(asset)) continue;
      if (!owningRoot) {
        errors.push({ path, code: 'unowned_html_asset', message: `Local HTML assets must live in an owned playground or consumer: ${asset}` });
        continue;
      }
      const clean = sourcePath(asset);
      const target = clean.startsWith('/')
        ? `${owningRoot}/${clean.slice(1)}`
        : relative('/', resolve('/', dirname(path), clean)).replaceAll('\\', '/');
      if (!inside(target, owningRoot)) {
        errors.push({ path, target, code: 'html_asset_escape', message: 'HTML assets must remain inside their owned package or consumer' });
      } else if (!available.has(target)) {
        errors.push({ path, target, code: 'missing_html_asset', message: `Missing HTML asset ${target}` });
      }
    }
  }
  return errors;
}

function inspectImportMap(path, body, owningRoot, available) {
  const errors = [];
  let value;
  try { value = JSON.parse(body); } catch {
    return [{ path, code: 'invalid_import_map', message: 'Import map must be valid static JSON' }];
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return [{ path, code: 'invalid_import_map', message: 'Import map must be a JSON object' }];
  }
  const mappings = [];
  if (value.imports !== undefined) mappings.push(['imports', value.imports]);
  if (value.scopes !== undefined) {
    if (!value.scopes || typeof value.scopes !== 'object' || Array.isArray(value.scopes)) {
      errors.push({ path, code: 'invalid_import_map', message: 'Import-map scopes must be an object' });
    } else {
      for (const [scope, entries] of Object.entries(value.scopes)) mappings.push([`scopes.${scope}`, entries]);
    }
  }
  for (const [label, entries] of mappings) {
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) {
      errors.push({ path, code: 'invalid_import_map', message: `${label} must be an object` });
      continue;
    }
    for (const [specifier, target] of Object.entries(entries)) {
      if (typeof target !== 'string') {
        errors.push({ path, code: 'nonliteral_import_map_target', message: `Import-map target ${specifier} must be a string` });
        continue;
      }
      if (isRemoteSpecifier(target)) {
        errors.push({ path, code: 'remote_import_map_target', message: `Remote import-map target is not boundary-verifiable: ${target}` });
        continue;
      }
      if (!target.startsWith('.') && !target.startsWith('/')) continue;
      if (!owningRoot) {
        errors.push({ path, code: 'unowned_import_map', message: 'Local import maps must live in an owned host' });
        continue;
      }
      const clean = sourcePath(target);
      const resolved = clean.startsWith('/')
        ? `${owningRoot}/${clean.slice(1)}`
        : relative('/', resolve('/', dirname(path), clean)).replaceAll('\\', '/');
      if (!inside(resolved, owningRoot)) {
        errors.push({ path, target: resolved, code: 'import_map_escape', message: 'Import-map targets must remain inside their owning host' });
      } else if (!available.has(resolved)) {
        errors.push({ path, target: resolved, code: 'missing_import_map_target', message: `Missing import-map target ${resolved}` });
      }
    }
  }
  return errors;
}

function inside(path, root) {
  return path === root || path.startsWith(`${root}/`);
}

function ownerOf(path, layers) {
  return layers.find((layer) => layer.roots.some((root) => inside(path, root)));
}

function sourcePath(specifier) {
  return specifier.split(/[?#]/, 1)[0];
}

function htmlAttribute(attributes, name) {
  const match = attributes.match(new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>]+))`, 'i'));
  return match?.[1] ?? match?.[2] ?? match?.[3] ?? null;
}

function srcsetValues(value) {
  if (!value || /^\s*data:/i.test(value)) return [];
  return value.split(',').map((candidate) => candidate.trim().split(/\s+/, 1)[0]).filter(Boolean);
}

function isRemoteSpecifier(specifier) {
  return specifier.startsWith('//') || (/^[a-z][a-z+.-]*:/i.test(specifier) && !specifier.startsWith('node:'));
}

function isImportMetaUrl(node) {
  return ts.isPropertyAccessExpression(node)
    && node.name.text === 'url'
    && ts.isMetaProperty(node.expression)
    && node.expression.keywordToken === ts.SyntaxKind.ImportKeyword
    && node.expression.name.text === 'meta';
}

function literalValue(node) {
  return node && (ts.isStringLiteralLike(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null;
}

function unwrapped(node) {
  while (node && (ts.isParenthesizedExpression(node) || ts.isAsExpression(node)
      || ts.isTypeAssertionExpression(node) || ts.isNonNullExpression(node))) node = node.expression;
  return node;
}

function propertyName(node) {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  if (ts.isElementAccessExpression(node)) return literalValue(node.argumentExpression);
  return null;
}

function constructorAliases(file) {
  const constructors = new Map();
  const globals = new Set(['globalThis', 'window', 'self']);
  const builtins = new Set(['URL', 'Worker', 'SharedWorker']);
  const globalExpression = (node) => {
    node = unwrapped(node);
    return ts.isIdentifier(node) && globals.has(node.text);
  };
  const constructorExpression = (node) => {
    node = unwrapped(node);
    if (!node) return null;
    if (ts.isIdentifier(node)) return constructors.get(node.text) ?? (builtins.has(node.text) ? node.text : null);
    if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
      const name = propertyName(node);
      if (builtins.has(name)) return name;
      return name === null && globalExpression(node.expression) ? 'UnknownGlobalConstructor' : null;
    }
    return null;
  };
  const recordConstructor = (name, kind) => {
    const previous = constructors.get(name);
    const next = previous && previous !== kind ? 'UnknownGlobalConstructor' : kind;
    if (previous === next) return false;
    constructors.set(name, next);
    return true;
  };
  let changed = true;
  while (changed) {
    changed = false;
    const visit = (node) => {
      if (ts.isVariableDeclaration(node) && node.initializer) {
        if (ts.isIdentifier(node.name)) {
          if (globalExpression(node.initializer) && !globals.has(node.name.text)) {
            globals.add(node.name.text);
            changed = true;
          }
          const kind = constructorExpression(node.initializer);
          if (kind && recordConstructor(node.name.text, kind)) changed = true;
        } else if (ts.isObjectBindingPattern(node.name) && globalExpression(node.initializer)) {
          for (const element of node.name.elements) {
            if (!ts.isIdentifier(element.name)) continue;
            const name = element.propertyName ? propertyName(element.propertyName) ?? element.propertyName.text : element.name.text;
            if (builtins.has(name) && recordConstructor(element.name.text, name)) changed = true;
          }
        }
      } else if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken
          && ts.isIdentifier(node.left)) {
        const kind = constructorExpression(node.right);
        if (kind && recordConstructor(node.left.text, kind)) changed = true;
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  return { constructorExpression };
}

function scriptKind(path) {
  if (path.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (path.endsWith('.ts')) return ts.ScriptKind.TS;
  if (path.endsWith('.jsx')) return ts.ScriptKind.JSX;
  return ts.ScriptKind.JS;
}

function inspectCssDependencies(source) {
  const refs = [];
  const errors = [];
  const withoutComments = source.replace(/\/\*[\s\S]*?\*\//g, ' ');
  const pattern = /@import\s+(?:url\(\s*)?(?:(['"])([^'"]+)\1|([^'"\s;)]+))\s*\)?[^;]*;?/gi;
  let cssWithoutImports = withoutComments;
  for (const match of withoutComments.matchAll(pattern)) {
    refs.push({ specifier: match[2] ?? match[3], kind: 'css-import' });
    cssWithoutImports = `${cssWithoutImports.slice(0, match.index)}${' '.repeat(match[0].length)}${cssWithoutImports.slice(match.index + match[0].length)}`;
  }
  for (const match of cssWithoutImports.matchAll(/url\(\s*(?:(['"])(.*?)\1|([^)'"\s]+))\s*\)/gi)) {
    const specifier = match[2] ?? match[3];
    if (!specifier || /^(?:data:|blob:|#|var\()/i.test(specifier)) continue;
    refs.push({ specifier, kind: 'css-url' });
  }
  if (/url\(\s*(?:var\(|[^)'"\s]*\$\{|[^)'"\s]*\+)/i.test(cssWithoutImports)) {
    errors.push({ code: 'nonliteral_css_url_dependency', message: 'Computed CSS URL cannot be verified' });
  }
  return { refs, errors, declarations: new Set() };
}

function inspectModuleDependencies(path, source) {
  const refs = [];
  const errors = [];
  const declarations = new Set();
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, scriptKind(path));
  const { constructorExpression } = constructorAliases(file);
  const addLiteral = (node, kind) => {
    const specifier = literalValue(node);
    if (specifier === null) return false;
    refs.push({ specifier, kind });
    return true;
  };
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name)) {
      declarations.add(node.name.text);
    }
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      if (node.moduleSpecifier) addLiteral(node.moduleSpecifier, ts.isImportDeclaration(node) ? 'import' : 'export');
    } else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) {
      if (!addLiteral(node.arguments[0], 'dynamic-import')) {
        errors.push({ code: 'nonliteral_dynamic_dependency', message: 'Nonliteral dynamic import cannot be verified' });
      }
    } else if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'require') {
      if (!addLiteral(node.arguments[0], 'require')) {
        errors.push({ code: 'nonliteral_commonjs_dependency', message: 'Nonliteral CommonJS require cannot be verified' });
      }
    } else if (ts.isImportTypeNode(node)) {
      const argument = ts.isLiteralTypeNode(node.argument) ? node.argument.literal : node.argument;
      addLiteral(argument, 'declaration-import');
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      addLiteral(node.moduleReference.expression, 'declaration-import');
    } else if (ts.isNewExpression(node)) {
      const name = constructorExpression(node.expression);
      if (name === 'URL') {
        const entry = node.arguments?.[0];
        const base = node.arguments?.[1];
        const literal = literalValue(entry);
        const moduleRelative = base && isImportMetaUrl(unwrapped(base));
        const localLooking = literal?.startsWith('.') || literal?.startsWith('/');
        const nestedInWorker = ts.isNewExpression(node.parent)
          && ['Worker', 'SharedWorker'].includes(constructorExpression(node.parent.expression));
        if (moduleRelative || localLooking || nestedInWorker) {
          if (!moduleRelative) errors.push({ code: 'unsupported_url_base', message: 'Module-relative URL must use import.meta.url as its base' });
          if (literal === null) errors.push({ code: 'nonliteral_url_dependency', message: 'Nonliteral module-relative URL cannot be verified' });
          else if (moduleRelative) refs.push({ specifier: literal, kind: 'module-url' });
        }
      } else if (name === 'Worker' || name === 'SharedWorker') {
        const entry = node.arguments?.[0];
        if (entry && ts.isNewExpression(entry) && constructorExpression(entry.expression) === 'URL') {
          // The nested URL is inspected independently.
        } else if (!addLiteral(entry, 'worker')) {
          errors.push({ code: 'nonliteral_worker_dependency', message: `Nonliteral ${name} entry cannot be verified` });
        }
      } else if (name === 'UnknownGlobalConstructor') {
        errors.push({ code: 'unsupported_dependency_constructor', message: 'Computed global constructor cannot be boundary-verified' });
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { refs, errors, declarations };
}

function inspectDependencies(path, source) {
  return path.endsWith('.css') ? inspectCssDependencies(source) : inspectModuleDependencies(path, source);
}

function normalizedIdentifier(value) {
  return String(value ?? '').replace(/[^A-Za-z0-9]/g, '').toLowerCase();
}

function nodeName(node) {
  if (!node) return null;
  if (ts.isIdentifier(node) || ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)) return node.text;
  return propertyName(node);
}

function topLevelVariable(node) {
  let current = node;
  while (current && !ts.isSourceFile(current.parent)) current = current.parent;
  return current && ts.isVariableStatement(current) ? current : null;
}

function componentWords(node, words = new Set()) {
  if (!node) return words;
  if (ts.isStringLiteralLike(node) && DEFAULT_COMPONENT_TYPE_WORDS.has(node.text)) words.add(node.text);
  ts.forEachChild(node, (child) => componentWords(child, words));
  return words;
}

function objectKeys(node) {
  if (!ts.isObjectLiteralExpression(node)) return [];
  return node.properties.flatMap((property) => {
    if (ts.isPropertyAssignment(property) || ts.isMethodDeclaration(property)
        || ts.isShorthandPropertyAssignment(property)) return [nodeName(property.name)];
    return [];
  }).filter(Boolean);
}

function looksLikeBusinessAction(value) {
  return typeof value === 'string' && !PROTOCOL_ACTION_WORDS.has(value)
    && (/[a-z][A-Z]/.test(value) || /^[a-z][a-z0-9]*(?:-[a-z0-9]+)+$/.test(value)
      || DEMO_BUSINESS_CONFIGURATION.test(value));
}

function isStaticConfiguration(node) {
  node = unwrapped(node);
  if (!node) return false;
  if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node)
      || [ts.SyntaxKind.TrueKeyword, ts.SyntaxKind.FalseKeyword, ts.SyntaxKind.NullKeyword].includes(node.kind)) return true;
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(isStaticConfiguration);
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every((property) => ts.isPropertyAssignment(property)
      && !ts.isComputedPropertyName(property.name) && isStaticConfiguration(property.initializer));
  }
  if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'URL') {
    return literalValue(node.arguments?.[0]) !== null && isImportMetaUrl(unwrapped(node.arguments?.[1]));
  }
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
      && ts.isIdentifier(node.expression.expression) && node.expression.expression.text === 'Object'
      && node.expression.name.text === 'freeze' && node.arguments.length === 1) {
    return isStaticConfiguration(node.arguments[0]);
  }
  if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)
      && node.expression.text === 'fileURLToPath' && node.arguments.length === 1) {
    return isStaticConfiguration(node.arguments[0]);
  }
  return false;
}

function inspectHardcodingOwnership(path, source, layer) {
  if (path.endsWith('.css') || isTestSource(path) || isFixtureSource(path)) return [];
  const errors = [];
  const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, scriptKind(path));
  const hostOwned = ['playground', 'consumer'].includes(layer.name);
  const vocabularyOwned = ['components', 'contracts'].includes(layer.name);
  const visit = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && topLevelVariable(node)) {
      const normalized = normalizedIdentifier(node.name.text);
      if (!hostOwned && CONFIGURATION_SINK_NAMES.has(normalized) && node.initializer) {
        errors.push({ path, code: isStaticConfiguration(node.initializer)
          ? 'concrete_model_configuration' : 'runtime_computed_model_configuration',
        message: 'Model IDs, model assets and worker entry configuration belong to an injected host configuration' });
      }
      if (!vocabularyOwned && /(?:component|node|builtin|allowed).*(?:types|vocabulary)$|^types$/.test(normalized)
          && componentWords(node.initializer).size > 0) {
        errors.push({ path, code: 'component_type_vocabulary_outside_owner',
          message: 'Component type vocabularies belong to components, fixtures or contracts' });
      }
      if (!hostOwned && /(?:business)?actions?$|actionhandlers?$/.test(normalized)
          && node.initializer && ts.isObjectLiteralExpression(unwrapped(node.initializer))) {
        const custom = objectKeys(unwrapped(node.initializer)).filter(looksLikeBusinessAction);
        if (custom.length > 0) errors.push({ path, code: 'demo_business_actions_outside_host',
          message: 'Concrete business action handlers belong to a playground or consumer host' });
      }
    }
    if (!hostOwned && ts.isPropertyAssignment(node) && topLevelVariable(node)
        && CONFIGURATION_PROPERTY_NAMES.has(normalizedIdentifier(nodeName(node.name)))) {
      errors.push({ path, code: isStaticConfiguration(node.initializer)
        ? 'concrete_model_configuration' : 'runtime_computed_model_configuration',
      message: 'Module-level model IDs, model assets and worker entries belong to an injected host configuration' });
    }
    if (!vocabularyOwned && ts.isPropertyAssignment(node) && nodeName(node.name) === 'types'
        && ts.isObjectLiteralExpression(unwrapped(node.initializer))) {
      const matches = objectKeys(unwrapped(node.initializer)).filter((name) => DEFAULT_COMPONENT_TYPE_WORDS.has(name));
      if (matches.length >= 2) errors.push({ path, code: 'component_type_vocabulary_outside_owner',
        message: 'Component type vocabularies belong to components, fixtures or contracts' });
    }
    if (!hostOwned && layer.name !== 'contracts' && ts.isPropertyAssignment(node)
        && nodeName(node.name) === 'action') {
      const action = literalValue(unwrapped(node.initializer));
      if (looksLikeBusinessAction(action)) errors.push({ path, code: 'demo_business_actions_outside_host',
        message: 'Concrete business action names belong to a playground or consumer host' });
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return errors;
}

function isFixtureSource(path) {
  return /(?:^|\/)fixtures?(?:\/|$)/.test(path);
}

function propertyInitializer(object, name) {
  if (!ts.isObjectLiteralExpression(object)) return null;
  const property = object.properties.find((candidate) => ts.isPropertyAssignment(candidate) && nodeName(candidate.name) === name);
  return property?.initializer ?? null;
}

function validateSensitiveBundlerField(path, root, chain, errors) {
  let value = root;
  for (const name of chain) {
    value = propertyInitializer(unwrapped(value), name);
    if (!value) return;
  }
  if (!isStaticConfiguration(value)) errors.push({ path, code: 'runtime_computed_bundler_configuration',
    message: `Bundler ${chain.join('.')} must be statically boundary-verifiable` });
}

export function inspectBundlerConfigurations(configSources, availablePaths = []) {
  const errors = [];
  const available = new Set(availablePaths.map((path) => path.replaceAll('\\', '/')));
  for (const [rawPath, source] of Object.entries(configSources)) {
    const path = rawPath.replaceAll('\\', '/');
    const file = ts.createSourceFile(path, source, ts.ScriptTarget.Latest, true, scriptKind(path));
    const inspected = inspectModuleDependencies(path, source);
    errors.push(...inspected.errors.map((error) => ({ path, ...error })));
    for (const ref of inspected.refs) {
      if (isRemoteSpecifier(ref.specifier)) {
        errors.push({ path, code: 'remote_bundler_dependency', message: `Remote bundler dependency is not boundary-verifiable: ${ref.specifier}` });
      } else if ((ref.specifier.startsWith('.') || ref.specifier.startsWith('/')) && available.size > 0) {
        const target = relative('/', resolve('/', dirname(path), sourcePath(ref.specifier))).replaceAll('\\', '/');
        if (!available.has(target) && ![...available].some((candidate) => inside(candidate, target))) {
          errors.push({ path, target, code: 'missing_bundler_dependency', message: `Missing bundler dependency ${target}` });
        }
      }
    }
    let config = null;
    const visit = (node) => {
      if (ts.isExportAssignment(node)) {
        const expression = unwrapped(node.expression);
        if (ts.isCallExpression(expression) && ts.isIdentifier(expression.expression)
            && expression.expression.text === 'defineConfig') config = unwrapped(expression.arguments[0]);
        else config = expression;
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
    if (!ts.isObjectLiteralExpression(config)) {
      errors.push({ path, code: 'nonliteral_bundler_configuration', message: 'Bundler configuration must export a static object passed directly to defineConfig' });
      continue;
    }
    for (const chain of [
      ['root'], ['worker'], ['build', 'outDir'], ['build', 'rollupOptions', 'input'],
      ['resolve', 'alias'], ['assetsInclude'],
    ]) validateSensitiveBundlerField(path, config, chain, errors);
  }
  return errors;
}

export function inspectSourceGraph(sources, layers = SOURCE_LAYERS, availablePaths = Object.keys(sources)) {
  const files = new Map(Object.entries(sources).map(([path, source]) => [path.replaceAll('\\', '/'), source]));
  const available = new Set(availablePaths.map((path) => path.replaceAll('\\', '/')));
  const errors = [];
  const edges = [];
  for (const [path, source] of files) {
    const layer = ownerOf(path, layers);
    if (!layer) {
      errors.push({ path, code: 'unowned_source', message: `No architecture layer owns ${path}` });
      continue;
    }
    const inspected = inspectDependencies(path, source);
    errors.push(...inspected.errors.map((error) => ({ path, ...error })));
    errors.push(...inspectHardcodingOwnership(path, source, layer));
    for (const { specifier, kind } of inspected.refs) {
      if (isRemoteSpecifier(specifier)) {
        errors.push({ path, code: 'remote_source_dependency', message: `Remote source dependency is not boundary-verifiable: ${specifier}` });
        continue;
      }
      if (!specifier.startsWith('.') && !specifier.startsWith('/')) continue;
      const target = relative('/', resolve('/', dirname(path), sourcePath(specifier))).replaceAll('\\', '/');
      const dependency = ownerOf(target, layers);
      edges.push({ from: path, to: target, kind, layer: layer.name, dependency: dependency?.name });
      if (!available.has(target)) {
        errors.push({ path, target, code: 'missing_relative_dependency', message: `Missing relative dependency ${target}` });
      }
      if (dependency && dependency.name !== layer.name && !layer.dependencies.includes(dependency.name)) {
        errors.push({ path, target, code: 'forbidden_dependency', message: `${layer.name} -> ${dependency.name} is forbidden` });
      }
    }
    if (['compiler', 'renderer', 'inference'].includes(layer.name) && !path.endsWith('.css')) {
      for (const vocabulary of ['BUILTIN_TYPES', 'BUILTIN_PROPERTIES', 'NODE_TYPES', 'BASE_OPTIONAL_FIELDS', 'legacyProps', 'ALLOWED_SINGLE_TYPES']) {
        if (inspected.declarations.has(vocabulary)) {
          errors.push({ path, code: 'duplicated_vocabulary', message: `${vocabulary} must come from supplied kit/IR descriptors` });
        }
      }
    }
    if (!['playground', 'consumer'].includes(layer.name) && !isTestSource(path) && CONCRETE_MODEL_CONFIGURATION.test(source)) {
      errors.push({ path, code: 'concrete_model_configuration', message: 'Concrete model registry belongs to host/playground configuration' });
    }
    if (['contracts', 'compiler', 'renderer', 'inference'].includes(layer.name)
        && !isTestSource(path) && CHECKPOINT_SPECIFIC_CONFIGURATION.test(source)) {
      errors.push({ path, code: 'checkpoint_specific_configuration', message: 'Checkpoint prompts and identities belong to the owning component kit or host' });
    }
    if (!['playground', 'consumer'].includes(layer.name) && !isTestSource(path) && DEMO_BUSINESS_CONFIGURATION.test(source)) {
      errors.push({ path, code: 'demo_business_configuration', message: 'Demo/business actions belong to a playground or host consumer' });
    }
    if (layer.name === 'contracts' && !isTestSource(path) && PLATFORM_BACKEND_IN_CONTRACTS.test(source)) {
      errors.push({ path, code: 'platform_backend_in_contracts', message: 'IR/contracts must not own browser or storage backend implementations' });
    }
  }
  return { passed: errors.length === 0, layers: layers.map((layer) => layer.name), edges, errors };
}

function packageName(specifier) {
  if (specifier.startsWith('@')) return specifier.split('/').slice(0, 2).join('/');
  return specifier.split('/')[0];
}

function dependencyNames(manifest) {
  return new Set(DEPENDENCY_FIELDS.flatMap((field) => Object.keys(manifest[field] ?? {})));
}

function runtimeDependencyNames(manifest) {
  return new Set(['dependencies', 'optionalDependencies', 'peerDependencies'].flatMap((field) => Object.keys(manifest[field] ?? {})));
}

function isTestSource(path) {
  return /(?:^|\/)tests?(?:\/|$)/.test(path) || /(?:^|\/)__tests__(?:\/|$)/.test(path);
}

function manifestIncludes(manifest, relativePath) {
  const files = manifest.files;
  if (!Array.isArray(files)) return true;
  return files.some((entry) => {
    const normalized = String(entry).replace(/^\.\//, '').replace(/\\/g, '/').replace(/\/$/, '');
    if (normalized === relativePath || relativePath.startsWith(`${normalized}/`)) return true;
    if (normalized === '*.js') return !relativePath.includes('/') && relativePath.endsWith('.js');
    if (normalized === '*.d.ts') return !relativePath.includes('/') && relativePath.endsWith('.d.ts');
    if (normalized.endsWith('/*')) return relativePath.startsWith(normalized.slice(0, -1));
    return false;
  });
}

function conditionalTarget(value, conditions) {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    for (const candidate of value) {
      const target = conditionalTarget(candidate, conditions);
      if (target !== null) return target;
    }
    return null;
  }
  if (value && typeof value === 'object') {
    for (const condition of conditions) {
      if (!Object.hasOwn(value, condition)) continue;
      const target = conditionalTarget(value[condition], conditions);
      if (target !== null) return target;
    }
  }
  return null;
}

const SUPPORTED_MANIFEST_CONDITIONS = new Set(['import', 'require', 'browser', 'node', 'default', 'types']);

function conditionalTargets(value, conditions = []) {
  if (typeof value === 'string') return [{ target: value, conditions }];
  if (value === null) return [];
  if (Array.isArray(value)) return value.flatMap((candidate) => conditionalTargets(candidate, conditions));
  if (!value || typeof value !== 'object') return [{ target: null, conditions }];
  return Object.entries(value)
    .filter(([condition]) => SUPPORTED_MANIFEST_CONDITIONS.has(condition))
    .flatMap(([condition, candidate]) => conditionalTargets(candidate, [...conditions, condition]));
}

function manifestMappings(map, rootKey) {
  if (typeof map === 'string' || Array.isArray(map)) return [{ key: rootKey, value: map }];
  if (!map || typeof map !== 'object') return [];
  const entries = Object.entries(map);
  const mapped = entries.filter(([key]) => rootKey === '.' ? key.startsWith('.') : key.startsWith('#'));
  return mapped.length > 0 ? mapped.map(([key, value]) => ({ key, value })) : [{ key: rootKey, value: map }];
}

function targetExists(packagePath, target, available) {
  const clean = sourcePath(target).slice(2);
  const resolved = `${packagePath}/${clean}`;
  if (!clean.includes('*')) return available.has(resolved);
  const pattern = new RegExp(`^${resolved.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[^/]+')}$`);
  return [...available].some((path) => pattern.test(path));
}

function mappedTarget(map, specifier, conditions) {
  if (!map || typeof map !== 'object') return null;
  let value = map[specifier];
  let replacement = null;
  if (value === undefined) {
    const patterns = Object.entries(map)
      .filter(([pattern]) => pattern.includes('*'))
      .sort(([left], [right]) => right.length - left.length);
    for (const [pattern, candidate] of patterns) {
      const marker = pattern.indexOf('*');
      const prefix = pattern.slice(0, marker);
      const suffix = pattern.slice(marker + 1);
      if (!specifier.startsWith(prefix) || !specifier.endsWith(suffix)) continue;
      replacement = specifier.slice(prefix.length, specifier.length - suffix.length);
      value = candidate;
      break;
    }
  }
  const target = conditionalTarget(value, conditions);
  return target === null || replacement === null ? target : target.replaceAll('*', replacement);
}

function conditionsFor(kind) {
  return kind === 'require'
    ? ['require', 'node', 'default', 'import', 'types']
    : ['import', 'browser', 'node', 'default', 'types', 'require'];
}

function exportedTarget(manifest, subpath, kind) {
  const exports = manifest.exports;
  if (typeof exports === 'string') return subpath === '.' ? exports : null;
  if (exports && typeof exports === 'object' && !Array.isArray(exports)
      && !Object.keys(exports).some((key) => key.startsWith('.'))) {
    return subpath === '.' ? conditionalTarget(exports, conditionsFor(kind)) : null;
  }
  return mappedTarget(exports, subpath, conditionsFor(kind));
}

export function inspectPackageGraph(sources, manifests, layers = SOURCE_LAYERS, availablePaths = Object.keys(sources)) {
  const normalizedSources = Object.fromEntries(Object.entries(sources).map(([path, source]) => [path.replaceAll('\\', '/'), source]));
  const available = new Set(availablePaths.map((path) => path.replaceAll('\\', '/')));
  const manifestMap = manifests instanceof Map ? manifests : new Map(Object.entries(manifests));
  const report = inspectSourceGraph(normalizedSources, layers, availablePaths);
  const packageRecords = [...manifestMap.values()].sort((a, b) => b.path.length - a.path.length);
  const packageFor = (path) => packageRecords.find((info) => inside(path, info.path));

  for (const info of packageRecords) {
    const from = ownerOf(`${info.path}/package.json`, layers);
    if (!from) {
      report.errors.push({ path: `${info.path}/package.json`, code: 'unowned_manifest', message: `No architecture layer owns ${info.manifest.name}` });
      continue;
    }
    for (const field of ['main', 'module', 'types']) {
      const target = info.manifest[field];
      if (target === undefined) continue;
      if (typeof target !== 'string' || !target.startsWith('./') || target.includes('..')) {
        report.errors.push({ path: `${info.path}/package.json`, code: 'invalid_manifest_entry', message: `${field} must be a package-confined relative target` });
        continue;
      }
      const resolved = `${info.path}/${sourcePath(target).slice(2)}`;
      if (!Object.hasOwn(normalizedSources, resolved)) {
        report.errors.push({ path: `${info.path}/package.json`, target: resolved, code: 'missing_manifest_entry', message: `Missing ${field} target ${resolved}` });
      }
    }
    for (const { key, value } of manifestMappings(info.manifest.exports, '.')) {
      for (const branch of conditionalTargets(value)) {
        const target = branch.target;
        if (typeof target !== 'string' || !target.startsWith('./')) {
          report.errors.push({ path: `${info.path}/package.json`, code: 'invalid_manifest_export_target', message: `Export ${key} has an invalid supported target` });
          continue;
        }
        const clean = sourcePath(target);
        const resolved = `${info.path}/${clean.slice(2)}`;
        if (!inside(resolved, info.path) || clean.split('/').includes('..')) {
          report.errors.push({ path: `${info.path}/package.json`, target: resolved, code: 'export_target_escape', message: `Export ${key} target escapes package` });
        } else if (!targetExists(info.path, target, available)) {
          report.errors.push({ path: `${info.path}/package.json`, target: resolved, code: 'missing_manifest_export_target', message: `Missing export ${key} target ${resolved}` });
        }
      }
    }
    for (const { key, value } of manifestMappings(info.manifest.imports, '#')) {
      for (const branch of conditionalTargets(value)) {
        const target = branch.target;
        if (typeof target !== 'string') {
          report.errors.push({ path: `${info.path}/package.json`, code: 'invalid_manifest_import_target', message: `Import ${key} has an invalid supported target` });
        } else if (isRemoteSpecifier(target)) {
          report.errors.push({ path: `${info.path}/package.json`, code: 'remote_manifest_import_target', message: `Import ${key} has remote target ${target}` });
        } else if (target.startsWith('./')) {
          const clean = sourcePath(target);
          const resolved = `${info.path}/${clean.slice(2)}`;
          if (!inside(resolved, info.path) || clean.split('/').includes('..')) {
            report.errors.push({ path: `${info.path}/package.json`, target: resolved, code: 'package_import_target_escape', message: `Import ${key} target escapes package` });
          } else if (!targetExists(info.path, target, available)) {
            report.errors.push({ path: `${info.path}/package.json`, target: resolved, code: 'missing_manifest_import_target', message: `Missing import ${key} target ${resolved}` });
          }
        } else if (target.startsWith('.') || target.startsWith('/')) {
          report.errors.push({ path: `${info.path}/package.json`, code: 'invalid_manifest_import_target', message: `Import ${key} has invalid target ${target}` });
        } else if (!target.startsWith('node:')) {
          const name = packageName(target);
          if (name !== info.manifest.name && !dependencyNames(info.manifest).has(name)) {
            report.errors.push({ path: `${info.path}/package.json`, code: 'undeclared_manifest_import_dependency', message: `Import ${key} targets undeclared dependency ${name}` });
          }
          const targetPackage = manifestMap.get(name);
          if (targetPackage) {
            const subpath = target === name ? '.' : `.${target.slice(name.length)}`;
            const kind = branch.conditions.includes('require') ? 'require' : 'import';
            const exported = exportedTarget(targetPackage.manifest, subpath, kind);
            if (!exported || !exported.startsWith('./')) {
              report.errors.push({ path: `${info.path}/package.json`, code: 'unexported_manifest_import_target', message: `Import ${key} targets unexported package path ${target}` });
            }
          }
        }
      }
    }
    for (const field of DEPENDENCY_FIELDS) {
      for (const name of Object.keys(info.manifest[field] ?? {})) {
        const targetPackage = manifestMap.get(name);
        if (!targetPackage) continue;
        const to = ownerOf(`${targetPackage.path}/package.json`, layers);
        report.edges.push({ from: `${info.path}/package.json`, to: `${targetPackage.path}/package.json`, kind: `manifest:${field}`, layer: from.name, dependency: to?.name });
        if (to && from.name !== to.name && !from.dependencies.includes(to.name)) {
          report.errors.push({ path: `${info.path}/package.json`, target: `${targetPackage.path}/package.json`, code: 'forbidden_manifest_dependency', message: `${from.name} manifest -> ${to.name} is forbidden` });
        }
      }
    }
  }

  for (const [path, source] of Object.entries(normalizedSources)) {
    const from = ownerOf(path, layers);
    if (!from) continue;
    const packageInfo = packageFor(path);
    if (packageInfo && !isTestSource(path)) {
      const packageRelative = path.slice(packageInfo.path.length + 1);
      if (!manifestIncludes(packageInfo.manifest, packageRelative)) {
        report.errors.push({ path, code: 'source_excluded_from_package', message: `Runtime source is excluded by ${packageInfo.manifest.name} files inventory` });
      }
    }
    const inspected = inspectDependencies(path, source);
    for (const { specifier, kind } of inspected.refs) {
      if (isRemoteSpecifier(specifier)) continue;
      if (specifier.startsWith('.') || specifier.startsWith('/')) {
        const target = relative('/', resolve('/', dirname(path), sourcePath(specifier))).replaceAll('\\', '/');
        if (packageInfo && !inside(target, packageInfo.path)) {
          report.errors.push({ path, target, code: 'private_cross_package_path', message: 'Package relative imports and module assets must remain inside their package' });
        }
        continue;
      }
      let dependencySpecifier = specifier;
      if (dependencySpecifier.startsWith('#')) {
        if (!packageInfo) continue;
        dependencySpecifier = mappedTarget(packageInfo.manifest.imports, dependencySpecifier, conditionsFor(kind));
        if (!dependencySpecifier) {
          report.errors.push({ path, code: 'unresolved_package_import', message: `Unresolved package import ${specifier}` });
          continue;
        }
        if (dependencySpecifier.startsWith('./')) {
          const target = `${packageInfo.path}/${sourcePath(dependencySpecifier).slice(2)}`;
          const to = ownerOf(target, layers);
          report.edges.push({ from: path, to: target, kind, layer: from.name, dependency: to?.name });
          if (!Object.hasOwn(normalizedSources, target)) {
            report.errors.push({ path, target, code: 'missing_import_target', message: `Missing target ${target}` });
          }
          if (to && from.name !== to.name && !from.dependencies.includes(to.name)) {
            report.errors.push({ path, target, code: 'forbidden_dependency', message: `${from.name} -> ${to.name} is forbidden` });
          }
          continue;
        }
        if (dependencySpecifier.startsWith('.') || dependencySpecifier.startsWith('/')) {
          report.errors.push({ path, code: 'invalid_package_import_target', message: `Invalid package import target ${dependencySpecifier}` });
          continue;
        }
      }
      if (dependencySpecifier.startsWith('node:') || /^[a-z][a-z+.-]*:/i.test(dependencySpecifier)) continue;
      const name = packageName(dependencySpecifier);
      const targetPackage = manifestMap.get(name);
      if (packageInfo && name !== packageInfo.manifest.name && !dependencyNames(packageInfo.manifest).has(name)) {
        report.errors.push({ path, code: 'undeclared_dependency', message: `Undeclared dependency ${name}` });
      } else if (packageInfo && !isTestSource(path) && name !== packageInfo.manifest.name
          && packageInfo.manifest.devDependencies?.[name] !== undefined
          && !runtimeDependencyNames(packageInfo.manifest).has(name)) {
        report.errors.push({ path, code: 'dev_only_runtime_dependency', message: `Runtime source cannot rely on devDependency ${name}` });
      }
      if (!targetPackage) continue;
      const subpath = dependencySpecifier === name ? '.' : `.${dependencySpecifier.slice(name.length)}`;
      const targetExport = exportedTarget(targetPackage.manifest, subpath, kind);
      if (!targetExport || !targetExport.startsWith('./')) {
        report.errors.push({ path, code: 'unexported_dependency', message: `Unexported package path ${dependencySpecifier}` });
        continue;
      }
      const target = `${targetPackage.path}/${targetExport.slice(2)}`;
      if (!inside(target, targetPackage.path) || targetExport.split('/').includes('..')) {
        report.errors.push({ path, target, code: 'export_target_escape', message: `Export target escapes package ${dependencySpecifier}` });
        continue;
      }
      const to = ownerOf(target, layers);
      report.edges.push({ from: path, to: target, kind, layer: from.name, dependency: to?.name });
      if (!Object.hasOwn(normalizedSources, target)) {
        report.errors.push({ path, target, code: 'missing_export_target', message: `Missing target ${target}` });
      }
      if (to && from.name !== to.name && !from.dependencies.includes(to.name)) {
        report.errors.push({ path, target, code: 'forbidden_dependency', message: `${from.name} -> ${to.name} is forbidden` });
      }
    }
  }
  report.passed = report.errors.length === 0;
  return report;
}

export async function auditPackageBoundaries(root = process.cwd()) {
  const sources = {};
  const htmlSources = {};
  const configSources = {};
  const authoredPaths = new Set();
  async function visit(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      // Audit authored sources. Build output and installed dependencies are
      // checked through their producers/consumer-pack tests, and must not make
      // this result depend on whether a build happened immediately beforehand.
      if (entry.isDirectory() && ['dist', 'node_modules'].includes(entry.name)) continue;
      if (entry.isDirectory()) await visit(path);
      else {
        const authoredPath = relative(root, path).replaceAll('\\', '/');
        authoredPaths.add(authoredPath);
        if (/^(?:vite|rollup|webpack|esbuild)\.config\.(?:js|mjs|cjs|ts)$/i.test(entry.name)) configSources[authoredPath] = await readFile(path, 'utf8');
        else if (SOURCE_EXTENSIONS.has(extname(path))) sources[authoredPath] = await readFile(path, 'utf8');
        else if (extname(path) === '.html') htmlSources[authoredPath] = await readFile(path, 'utf8');
      }
    }
  }
  async function existsDirectoryRoot(name) {
    try { await lstat(resolve(root, name)); return true; }
    catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  }
  const hasSourceRoot = await existsDirectoryRoot('src');
  const hasPackagesRoot = await existsDirectoryRoot('packages');
  if (!hasSourceRoot && !hasPackagesRoot) throw new Error('Project must contain src or packages');
  if (hasSourceRoot) await visit(resolve(root, 'src'));
  const manifests = new Map();
  const manifestSources = {};
  if (hasPackagesRoot) {
    for (const entry of await readdir(resolve(root, 'packages'), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = `packages/${entry.name}`;
      const manifestPath = `${path}/package.json`;
      manifestSources[manifestPath] = await readFile(resolve(root, manifestPath), 'utf8');
      const manifest = JSON.parse(manifestSources[manifestPath]);
      manifests.set(manifest.name, { path, manifest });
    }
    await visit(resolve(root, 'packages'));
  }
  try {
    for (const entry of await readdir(resolve(root, 'examples'), { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const path = `examples/${entry.name}`;
      const manifestPath = `${path}/package.json`;
      manifestSources[manifestPath] = await readFile(resolve(root, manifestPath), 'utf8');
      const manifest = JSON.parse(manifestSources[manifestPath]);
      manifests.set(manifest.name, { path, manifest });
    }
    await visit(resolve(root, 'examples'));
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.isFile() && extname(entry.name) === '.html') {
      authoredPaths.add(entry.name);
      htmlSources[entry.name] = await readFile(resolve(root, entry.name), 'utf8');
    } else if (entry.isFile() && /^(?:vite|rollup|webpack|esbuild)\.config\.(?:js|mjs|cjs|ts)$/i.test(entry.name)) {
      authoredPaths.add(entry.name);
      configSources[entry.name] = await readFile(resolve(root, entry.name), 'utf8');
    }
  }
  const units = { ir: 'contracts', compiler: 'compiler', renderer: 'renderer', inference: 'inference', components: 'components', facade: 'facade', playground: 'playground' };
  const layers = SOURCE_LAYERS.map((layer) => ({
    ...layer,
    roots: [...layer.roots, ...Object.entries(units).filter(([, name]) => name === layer.name).map(([directory]) => `packages/${directory}`)],
  }));
  const consumerRoots = [...manifests.values()].map((entry) => entry.path).filter((path) => path.startsWith('examples/'));
  layers.push({ name: 'consumer', roots: consumerRoots, dependencies: ['facade'] });
  const report = inspectPackageGraph(sources, manifests, layers, [...authoredPaths]);
  report.errors.push(...inspectHtmlEntrypoints(htmlSources, Object.keys(sources), layers, [...authoredPaths]));
  const bundlerAvailable = new Set(authoredPaths);
  async function inventory(directory) {
    for (const entry of await readdir(directory, { withFileTypes: true })) {
      const path = resolve(directory, entry.name);
      if (entry.isDirectory() && ['artifacts', 'dist', 'node_modules'].includes(entry.name)) continue;
      if (entry.isDirectory()) await inventory(path);
      else bundlerAvailable.add(relative(root, path).replaceAll('\\', '/'));
    }
  }
  try { await inventory(resolve(root, 'scripts')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  report.errors.push(...inspectBundlerConfigurations(configSources, [...bundlerAvailable]));
  report.passed = report.errors.length === 0;
  const contentPaths = new Set([...Object.keys(sources), ...Object.keys(htmlSources), ...Object.keys(configSources), ...Object.keys(manifestSources)]);
  const auditedEntries = [
    ...Object.entries(sources),
    ...Object.entries(htmlSources),
    ...Object.entries(configSources),
    ...Object.entries(manifestSources),
    ...[...authoredPaths].filter((path) => !contentPaths.has(path)).map((path) => [path, '']),
  ]
    .sort(([left], [right]) => left.localeCompare(right));
  report.audit = {
    sourceFiles: Object.keys(sources).length,
    htmlFiles: Object.keys(htmlSources).length,
    bundlerConfigFiles: Object.keys(configSources).length,
    authoredFiles: authoredPaths.size,
    packages: manifests.size,
    sha256: createHash('sha256').update(auditedEntries.map(([path, contents]) => `${path}\0${contents.length}\0${contents}`).join('\0')).digest('hex'),
  };
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  auditPackageBoundaries().then(async (report) => {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    const receiptIndex = process.argv.indexOf('--receipt');
    if (receiptIndex >= 0) {
      const receiptPath = process.argv[receiptIndex + 1];
      if (!receiptPath) throw new TypeError('--receipt requires a path');
      const receipt = {
        schemaVersion: 'satsuki-package-boundary-receipt/1',
        generatedAt: new Date().toISOString(),
        passed: report.passed,
        layers: report.layers,
        audited: report.audit,
        dependencyEdges: report.edges.length,
        errors: report.errors,
        checks: [
          'esm-cjs-declaration-css-dependencies', 'dynamic-import-worker-module-url-literals',
          'qualified-aliased-worker-url-and-supported-url-bases', 'relative-and-remote-source-dependencies',
          'all-supported-import-export-branches', 'all-manifest-export-targets',
          'manifest-layer-and-runtime-dependencies', 'package-files-inventory-and-entry-targets',
          'css-url-existence-and-confinement', 'html-script-and-local-asset-existence-confinement',
          'static-import-map-and-bundler-sensitive-configuration',
          'runtime-computed-model-asset-and-worker-configuration-ownership',
          'concrete-model-and-demo-business-ownership', 'component-vocabulary-ownership',
          'duplicated-lower-layer-vocabulary-declarations',
        ],
      };
      await mkdir(dirname(resolve(receiptPath)), { recursive: true });
      await writeFile(resolve(receiptPath), `${JSON.stringify(receipt, null, 2)}\n`);
    }
    if (!report.passed) process.exitCode = 1;
  }).catch((error) => { console.error(error.message); process.exitCode = 1; });
}
