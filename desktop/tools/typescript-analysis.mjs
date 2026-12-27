import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { z } from 'zod';

const at = z.number().int().positive();
const config = z.string().optional().describe('Relative tsconfig.json path. Defaults to the nearest config.');
export const typescriptTools = {
  check_types: [
    'Report TypeScript, TSX, JS and JSX errors with file, line, column and diagnostic code. Pass path for one file or config for a project.',
    {
      path: z.string().optional(),
      config,
      limit: at.max(150).optional(),
    },
  ],
  inspect_symbol: [
    'Outline a source file, search symbols, or use a 1-based line and column to inspect a definition, type, implementation or references.',
    {
      action: z.enum(['outline', 'search', 'definition', 'references', 'implementations', 'hover']),
      path: z.string().optional(),
      query: z.string().optional(),
      line: at.optional(),
      column: at.optional(),
      config,
    },
  ],
};

const normalize = file => file.split(path.sep).join('/');
const embedded = typeof BOTSAILER_TYPES !== 'undefined' ? BOTSAILER_TYPES : null;

// Supply compiler defaults from the executable. Only load project sources and types inside the workspace.
function createProjectLanguageService(project, target, configName) {
  const root = project.root;
  const libDir = embedded
    ? path.join(root, '.botsailer-types')
    : path.resolve(path.dirname(ts.getDefaultLibFilePath({})));
  const lib = file =>
    path.dirname(path.resolve(file)) === libDir && /^lib(?:\.[a-z0-9.]+)?\.d\.ts$/i.test(path.basename(file));
  const inside = file => {
    const rel = path.relative(root, file);
    return rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
  };
  const allowed = file => {
    try {
      return inside(file) && inside(fs.realpathSync.native(file));
    } catch {
      return false;
    }
  };
  const readFile = file => {
    if (lib(file)) return embedded ? embedded[path.basename(file)] : ts.sys.readFile(file);
    if (!allowed(file)) return undefined;
    const stat = fs.statSync(file);
    if (!stat.isFile() || stat.size > 8 * 1024 * 1024) return undefined;
    return ts.sys.readFile(file);
  };
  const fileExists = file =>
    lib(file)
      ? embedded
        ? Object.hasOwn(embedded, path.basename(file))
        : ts.sys.fileExists(file)
      : allowed(file) && ts.sys.fileExists(file);
  const entries = dir => {
    const files = [],
      directories = [];
    if (allowed(dir))
      for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        if (e.isDirectory() && e.name !== '.git') directories.push(e.name);
        if (e.isFile()) files.push(e.name);
      }
    return { files, directories };
  };
  const host = {
    fileExists,
    readFile,
    useCaseSensitiveFileNames: ts.sys.useCaseSensitiveFileNames,
    directoryExists: dir => path.resolve(dir) === libDir || (allowed(dir) && ts.sys.directoryExists(dir)),
    getDirectories: dir => entries(dir).directories,
    readDirectory: (base, extensions, excludes, includes, depth) =>
      ts.matchFiles(
        base,
        extensions,
        excludes,
        includes,
        ts.sys.useCaseSensitiveFileNames,
        root,
        depth,
        entries,
        p => p,
      ),
    getCurrentDirectory: () => root,
  };
  const configPath = configName
    ? project.resolveProjectPath(configName)
    : ts.findConfigFile(target ? path.dirname(target) : root, fileExists);
  let parsed;
  if (configPath) {
    const result = ts.readConfigFile(configPath, readFile);
    if (result.error) throw Error(ts.flattenDiagnosticMessageText(result.error.messageText, '\n'));
    parsed = ts.parseJsonConfigFileContent(result.config, host, path.dirname(configPath), {}, configPath);
  } else {
    const options = {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.Preserve,
      allowJs: true,
      checkJs: true,
      strict: true,
      skipLibCheck: true,
    };
    parsed = {
      options,
      errors: [],
      fileNames: host.readDirectory(
        root,
        ['.js', '.jsx', '.ts', '.tsx', '.mts', '.cts'],
        ['**/node_modules/**', '**/dist/**', '**/build/**', '**/coverage/**'],
        ['**/*'],
        20,
      ),
    };
  }
  const names = new Set(parsed.fileNames.filter(allowed).map(normalize));
  if (target) names.add(normalize(target));
  if (names.size > 3500) throw Error('Select a smaller tsconfig project (maximum 3500 source files).');
  const service = ts.createLanguageService({
    ...host,
    useCaseSensitiveFileNames: () => ts.sys.useCaseSensitiveFileNames,
    getScriptFileNames: () => [...names],
    getScriptVersion: () => '1',
    getCompilationSettings: () => ({ ...parsed.options, noEmit: true }),
    getDefaultLibFileName: opts => normalize(path.join(libDir, ts.getDefaultLibFileName(opts))),
    getScriptSnapshot: file => {
      const text = readFile(file);
      return text == null ? undefined : ts.ScriptSnapshot.fromString(text);
    },
  });
  return { service, errors: parsed.errors, configPath, lib };
}

export function runTypeScriptTool(project, name, args) {
  const file = args.path ? normalize(project.resolveProjectPath(args.path)) : undefined;
  if (file && !/\.[cm]?[jt]sx?$/i.test(file)) throw Error('Choose a TS, TSX, JS or JSX source file.');
  const { service, errors, configPath, lib } = createProjectLanguageService(project, file, args.config);
  const relative = file => (lib(file) ? path.basename(file) : normalize(path.relative(project.root, file)));
  try {
    const program = service.getProgram();
    const source = file && program.getSourceFile(file);
    if (file && !source) throw Error('Source is unavailable. Check tsconfig and allowJs.');
    const location = (src, pos) => {
      if (!src) return '';
      const { line, character } = src.getLineAndCharacterOfPosition(pos ?? 0);
      return relative(src.fileName) + ':' + (line + 1) + ':' + (character + 1);
    };
    if (name === 'check_types') {
      const selected = source
        ? [source]
        : program.getSourceFiles().filter(f => !f.isDeclarationFile && !program.isSourceFileFromExternalLibrary(f));
      const diagnostics = [...errors, ...program.getOptionsDiagnostics(), ...program.getGlobalDiagnostics()];
      const limit = args.limit ?? 50;
      let checked = 0;
      for (const src of selected) {
        if (diagnostics.length >= limit) break;
        diagnostics.push(...program.getSyntacticDiagnostics(src), ...program.getSemanticDiagnostics(src));
        checked++;
      }
      const summary =
        'TypeScript ' +
        ts.version +
        ' | ' +
        (configPath ? relative(configPath) : 'inferred settings') +
        ' | ' +
        checked +
        '/' +
        selected.length +
        ' files checked';
      const lines = diagnostics
        .slice(0, limit)
        .map(
          d => location(d.file, d.start) + ' TS' + d.code + ' ' + ts.flattenDiagnosticMessageText(d.messageText, ' '),
        );
      if (!selected.length && !lines.length)
        throw Error('No source files. Choose a leaf tsconfig.json or a source file.');
      return [
        summary,
        ...(lines.length ? lines : ['No diagnostics.']),
        ...(checked < selected.length || diagnostics.length > limit ? ['[Partial report]'] : []),
      ].join('\n');
    }
    const format = hits =>
      hits
        ?.slice(0, 100)
        .map(
          h =>
            location(program.getSourceFile(h.fileName), h.textSpan.start) + ' ' + (h.kind ?? '') + ' ' + (h.name ?? ''),
        )
        .join('\n') || 'No matches.';
    if (args.action === 'search') {
      if (!args.query) throw Error('Provide query.');
      return format(service.getNavigateToItems(args.query, 100, undefined, true, true));
    }
    if (!source) throw Error('Provide path.');
    if (args.action === 'outline') {
      const lines = [];
      function visit(node, depth) {
        if (lines.length >= 200) return;
        if (depth) lines.push(location(source, node.spans[0].start) + ' ' + node.kind + ' ' + node.text);
        node.childItems?.forEach(n => visit(n, depth + 1));
      }
      visit(service.getNavigationTree(file), 0);
      return lines.join('\n') || 'No symbols.';
    }
    if (!args.line || !args.column) throw Error('Provide 1-based line and column.');
    const lineStart = source.getLineStarts()[args.line - 1];
    if (lineStart === undefined || args.column - 1 > source.getLineEndOfPosition(lineStart) - lineStart)
      throw Error('Invalid position.');
    const pos = lineStart + args.column - 1;
    if (args.action === 'hover')
      return ts.displayPartsToString(service.getQuickInfoAtPosition(file, pos)?.displayParts) || 'No type information.';
    if (args.action === 'definition') return format(service.getDefinitionAtPosition(file, pos));
    if (args.action === 'implementations') return format(service.getImplementationAtPosition(file, pos));
    return format(service.getReferencesAtPosition(file, pos));
  } finally {
    service.dispose();
  }
}
