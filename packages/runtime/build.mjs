import ts from 'typescript';
import vm from 'node:vm';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { validateSources, executeCase } from '../repair/language.mjs';

const builds = new Map();
const slash = (p) => p.replaceAll('\\', '/');

/** A virtual compiler host exposes only selected app sources and TS standard libs. */
export function compile(sources) {
  const entries = Object.entries(sources).sort(([a], [b]) => a.localeCompare(b));
  const key = createHash('sha256').update(JSON.stringify(entries)).digest('hex');
  if (builds.has(key)) return builds.get(key);
  validateSources(sources);
  const root = slash(path.resolve('edr-virtual-application'));
  const options = {
    strict: true, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.Node10, lib: ['lib.es5.d.ts'], types: [],
    skipLibCheck: true, noEmitOnError: true, rootDir: root, outDir: root + '/out',
  };
  const files = new Map(entries.map(([name, source]) => [root + '/' + name, source]));
  const host = ts.createCompilerHost(options);
  const libRoot = slash(path.dirname(ts.getDefaultLibFilePath(options))) + '/';
  const readFile = host.readFile, fileExists = host.fileExists;
  const normalized = (file) => slash(path.resolve(file));
  const standard = (file) => file.startsWith(libRoot) && /^lib[.\w-]*\.d\.ts$/.test(file.slice(libRoot.length));
  host.readFile = (file) => {
    file = normalized(file);
    return files.get(file) ?? (standard(file) ? readFile(file) : undefined);
  };
  host.fileExists = (file) => {
    file = normalized(file);
    return files.has(file) || (standard(file) && fileExists(file));
  };
  host.directoryExists = (dir) => {
    const prefix = normalized(dir) + '/';
    return prefix === libRoot || Array.from(files.keys()).some((f) => f.startsWith(prefix));
  };
  host.realpath = normalized;
  host.getSourceFile = (name, target) => {
    const contents = host.readFile(name);
    return contents === undefined ? undefined : ts.createSourceFile(name, contents, target);
  };
  const modules = {};
  const program = ts.createProgram([...files.keys()], options, host);
  const diagnostics = ts.getPreEmitDiagnostics(program);
  if (diagnostics.length) throw new Error(diagnostics.slice(0, 4).map((d) => ts.flattenDiagnosticMessageText(d.messageText, ' ')).join('\n'));
  const emit = program.emit(undefined, (name, source) => {
    modules[normalized(name).slice((root + '/out/').length)] = source;
  });
  if (emit.emitSkipped || Object.keys(modules).length !== entries.length) throw new Error('The TypeScript build did not emit every source module.');
  const build = Object.freeze({ key, modules: Object.freeze(modules), files: entries.length });
  if (builds.size >= 128) builds.delete(builds.keys().next().value);
  builds.set(key, build);
  return build;
}

/** Only the audited expression grammar may reach this loader. No Node loader is exposed. */
export function loadBuild(build, sources) {
  const context = vm.createContext(Object.create(null), { codeGeneration: { strings: false, wasm: false } });
  const cache = new Map();
  const operations = new Map();
  function load(name) {
    if (cache.has(name)) return cache.get(name);
    if (!Object.hasOwn(build.modules, name)) throw new Error('Module outside the deployment.');
    const exports = Object.create(null);
    cache.set(name, exports);
    const requireLocal = (specifier) => {
      if (!specifier.startsWith('.')) throw new Error('Only relative business modules are permitted.');
      const next = path.posix.normalize(path.posix.join(path.posix.dirname(name), specifier)).replace(/\.(?:js|ts)$/, '') + '.js';
      return load(next);
    };
    new vm.Script('(function(exports,require){' + build.modules[name] + '\n})', { filename: name })
      .runInContext(context, { timeout: 200 })(exports, requireLocal);
    return exports;
  }
  for (const name of Object.keys(build.modules)) {
    for (const [key, fn] of Object.entries(load(name))) {
      if (operations.has(key)) throw new Error('Duplicate business operation: ' + key);
      operations.set(key, fn);
    }
  }
  const invoke = new vm.Script('__invoke(__input)', { filename: 'business-contract' });
  return (test) => {
    if (!operations.has(test.operation)) throw new Error('Unknown business operation.');
    context.__invoke = operations.get(test.operation);
    context.__input = structuredClone(test.input);
    try {
      const value = structuredClone(invoke.runInContext(context, { timeout: 250 }));
      if (!isDeepStrictEqual(value, test.expected)) throw new Error('The operation violated its business contract.');
      return value;
    } catch (error) {
      // Supply source-relative frames only if the interpreter independently reproduces the failure.
      try { executeCase(sources, test); } catch (sourceError) { throw sourceError; }
      throw new Error(String(error.message).slice(0, 200));
    } finally {
      delete context.__invoke;
      delete context.__input;
    }
  };
}
