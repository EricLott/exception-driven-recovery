import ts from 'typescript';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { validateSources, executeCase } from '../repair/language.mjs';
import { openCompiled } from './container-worker.mjs';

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
  const invoke = openCompiled(build.modules);
  return (test) => {
    try {
      return invoke(test);
    } catch (error) {
      // Supply source-relative frames only if the interpreter independently reproduces the failure.
      try { executeCase(sources, test); } catch (sourceError) { throw sourceError; }
      throw new Error(String(error.message).slice(0, 200));
    }
  };
}
