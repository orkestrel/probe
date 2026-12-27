/**
 * Lists the stages a browser claim passes through: `['type']`.
 *
 * @example
 * ```ts
 * BROWSER_PROBE_STAGES // ['type']
 * ```
 */
export const BROWSER_PROBE_STAGES: readonly ['type'] = Object.freeze(['type'])

/**
 * Names the leading token every browser receipt carries, `'probe-browser'`.
 *
 * @remarks
 * A browser proof token stays distinct from the 3-stage server `probe:` prefix so a single-stage
 * browser type check never impersonates a full server proof.
 *
 * @example
 * ```ts
 * BROWSER_RECEIPT_PREFIX // 'probe-browser'
 * ```
 */
export const BROWSER_RECEIPT_PREFIX = 'probe-browser'

/**
 * Lists the default root `.d.ts` libraries loaded into the browser worker: `['lib.es2022.d.ts']`.
 *
 * @example
 * ```ts
 * BROWSER_PROBE_LIBS // ['lib.es2022.d.ts']
 * ```
 */
export const BROWSER_PROBE_LIBS: readonly ['lib.es2022.d.ts'] = Object.freeze(['lib.es2022.d.ts'])

/**
 * Names the default logical project label recorded in browser verdicts and receipts.
 *
 * @example
 * ```ts
 * BROWSER_PROJECT_PATH // 'es2022'
 * ```
 */
export const BROWSER_PROJECT_PATH = 'es2022'

/**
 * Holds the default millisecond budget for one active browser worker inspection.
 *
 * @example
 * ```ts
 * BROWSER_PROBE_DEADLINE // 10_000
 * ```
 */
export const BROWSER_PROBE_DEADLINE = 10_000

/**
 * Holds the default millisecond budget for worker startup, library cache setup, and boot controls.
 *
 * @example
 * ```ts
 * BROWSER_PROBE_WARM // 30_000
 * ```
 */
export const BROWSER_PROBE_WARM = 30_000

/**
 * Holds the maximum consecutive checks that reuse `oldProgram` before the worker clears it.
 *
 * @example
 * ```ts
 * BROWSER_PROGRAM_GENERATIONS // 64
 * ```
 */
export const BROWSER_PROGRAM_GENERATIONS = 64

/**
 * Holds the self-contained classic Web Worker script that hosts the TypeScript `6.x` compiler.
 *
 * @remarks
 * Serve this exact text from a static URL when strict CSP forbids `blob:` workers, and pass that
 * URL in `BrowserProbeOptions.worker`.
 *
 * @example
 * ```ts
 * BROWSER_WORKER_SOURCE.includes('addEventListener') // true
 * ```
 */
export const BROWSER_WORKER_SOURCE: string = [
	"'use strict'",
	'const cachedLibs = new Map()',
	'const cachedBase = new Map()',
	'let rootLibNames = []',
	'let baseOptions = Object.create(null)',
	'let priorProgram = undefined',
	'let checkCount = 0',
	'function normalizeVirtual(path) {',
	"\tconst slash = String(path).replaceAll('\\\\', '/')",
	"\tconst parts = slash.split('/')",
	'\tconst stack = []',
	'\tfor (let i = 0; i < parts.length; i += 1) {',
	'\t\tconst seg = parts[i]',
	"\t\tif (seg === '' || seg === '.') continue",
	"\t\tif (seg === '..') { if (stack.length > 0) stack.pop(); continue }",
	'\t\tstack.push(seg)',
	'\t}',
	"\treturn stack.join('/')",
	'}',
	'function resolveLibKey(fileName) {',
	"\tconst norm = String(fileName).replaceAll('\\\\', '/')",
	'\tif (cachedLibs.has(norm)) return norm',
	"\tconst key = norm.startsWith('/lib/') ? norm.slice(5) : norm",
	"\treturn cachedLibs.has('/lib/' + key) ? '/lib/' + key : undefined",
	'}',
	'function resolveWorkspaceKey(fileName) {',
	"\tconst norm = String(fileName).replaceAll('\\\\', '/')",
	"\tif (norm.startsWith('/workspace/')) return '/workspace/' + normalizeVirtual(norm.slice(11))",
	"\treturn '/workspace/' + normalizeVirtual(norm)",
	'}',
	"self.addEventListener('message', (event) => {",
	'\tconst data = event.data',
	"\tif (data === null || typeof data !== 'object') {",
	"\t\tself.postMessage({ id: -1, ok: false, error: 'Malformed worker request' })",
	'\t\treturn',
	'\t}',
	'\tconst id = data.id',
	'\tconst action = data.action',
	'\ttry {',
	"\t\tif (action === 'load') {",
	'\t\t\timportScripts(data.compilerUrl)',
	'\t\t\tconst tsApi = globalThis.ts',
	"\t\t\tif (tsApi === undefined) { self.postMessage({ id, ok: false, error: 'globalThis.ts absent after importScripts' }); return }",
	'\t\t\tcachedLibs.clear()',
	'\t\t\tcachedBase.clear()',
	'\t\t\trootLibNames = Array.isArray(data.roots) ? data.roots.slice() : []',
	"\t\t\tbaseOptions = data.compilerOptions !== null && typeof data.compilerOptions === 'object' ? data.compilerOptions : Object.create(null)",
	'\t\t\tpriorProgram = undefined',
	'\t\t\tcheckCount = 0',
	'\t\t\tconst libs = data.libs',
	"\t\t\tif (libs !== null && typeof libs === 'object') {",
	'\t\t\t\tfor (const name of Object.keys(libs)) {',
	'\t\t\t\t\tconst text = libs[name]',
	"\t\t\t\t\tif (typeof text !== 'string') continue",
	"\t\t\t\t\tconst virtual = '/lib/' + name",
	'\t\t\t\t\tcachedLibs.set(virtual, tsApi.createSourceFile(virtual, text, tsApi.ScriptTarget.ES2022, true))',
	'\t\t\t\t}',
	'\t\t\t}',
	'\t\t\tconst baseFiles = data.baseFiles',
	'\t\t\tif (Array.isArray(baseFiles)) {',
	'\t\t\t\tfor (let i = 0; i < baseFiles.length; i += 1) {',
	'\t\t\t\t\tconst entry = baseFiles[i]',
	"\t\t\t\t\tconst virtual = '/workspace/' + normalizeVirtual(entry.path)",
	'\t\t\t\t\tcachedBase.set(virtual, tsApi.createSourceFile(virtual, entry.text, tsApi.ScriptTarget.ES2022, true))',
	'\t\t\t\t}',
	'\t\t\t}',
	"\t\t\tself.postMessage({ id, ok: true, version: String(tsApi.version ?? '') })",
	'\t\t\treturn',
	'\t\t}',
	"\t\tif (action === 'check') {",
	'\t\t\tconst tsApi = globalThis.ts',
	"\t\t\tif (tsApi === undefined) { self.postMessage({ id, ok: false, error: 'TypeScript compiler not loaded' }); return }",
	'\t\t\tconst files = Array.isArray(data.files) ? data.files : []',
	'\t\t\tconst drafts = new Map()',
	'\t\t\tconst rootNames = []',
	'\t\t\tfor (let i = 0; i < files.length; i += 1) {',
	'\t\t\t\tconst entry = files[i]',
	"\t\t\t\tconst virtual = '/workspace/' + normalizeVirtual(entry.path)",
	'\t\t\t\tdrafts.set(virtual, entry.text)',
	'\t\t\t\trootNames.push(virtual)',
	'\t\t\t}',
	'\t\t\tfor (const basePath of cachedBase.keys()) {',
	'\t\t\t\tif (!drafts.has(basePath)) rootNames.push(basePath)',
	'\t\t\t}',
	'\t\t\tconst options = Object.assign({}, baseOptions, {',
	'\t\t\t\ttarget: tsApi.ScriptTarget.ES2022,',
	'\t\t\t\tmodule: tsApi.ModuleKind.ESNext,',
	'\t\t\t\tmoduleResolution: tsApi.ModuleResolutionKind.Bundler,',
	'\t\t\t\tnoEmit: true,',
	'\t\t\t\tskipLibCheck: false,',
	'\t\t\t\tlib: rootLibNames,',
	'\t\t\t\ttypes: [],',
	'\t\t\t})',
	'\t\t\tconst host = {',
	'\t\t\t\tgetSourceFile: (fileName, languageVersion) => {',
	'\t\t\t\t\tconst libKey = resolveLibKey(fileName)',
	'\t\t\t\t\tif (libKey !== undefined) return cachedLibs.get(libKey)',
	'\t\t\t\t\tconst key = resolveWorkspaceKey(fileName)',
	'\t\t\t\t\tconst draftText = drafts.get(key)',
	'\t\t\t\t\tif (draftText !== undefined) return tsApi.createSourceFile(key, draftText, languageVersion, true)',
	'\t\t\t\t\treturn cachedBase.get(key)',
	'\t\t\t\t},',
	'\t\t\t\twriteFile: () => {},',
	"\t\t\t\tgetCurrentDirectory: () => '/workspace',",
	'\t\t\t\tgetDirectories: () => [],',
	'\t\t\t\tfileExists: (fileName) => {',
	'\t\t\t\t\tif (resolveLibKey(fileName) !== undefined) return true',
	'\t\t\t\t\tconst key = resolveWorkspaceKey(fileName)',
	'\t\t\t\t\treturn drafts.has(key) || cachedBase.has(key)',
	'\t\t\t\t},',
	'\t\t\t\treadFile: (fileName) => {',
	'\t\t\t\t\tconst libKey = resolveLibKey(fileName)',
	'\t\t\t\t\tif (libKey !== undefined) { const file = cachedLibs.get(libKey); return file === undefined ? undefined : file.text }',
	'\t\t\t\t\tconst key = resolveWorkspaceKey(fileName)',
	'\t\t\t\t\tconst draftText = drafts.get(key)',
	'\t\t\t\t\tif (draftText !== undefined) return draftText',
	'\t\t\t\t\tconst baseFile = cachedBase.get(key)',
	'\t\t\t\t\treturn baseFile === undefined ? undefined : baseFile.text',
	'\t\t\t\t},',
	'\t\t\t\tgetCanonicalFileName: (fileName) => resolveWorkspaceKey(fileName),',
	'\t\t\t\tuseCaseSensitiveFileNames: () => true,',
	"\t\t\t\tgetNewLine: () => '\\n',",
	"\t\t\t\tgetDefaultLibFileName: () => '/lib/' + (rootLibNames[0] || 'lib.es2022.d.ts'),",
	"\t\t\t\tgetDefaultLibLocation: () => '/lib',",
	'\t\t\t}',
	"\t\t\tconst limit = typeof data.maxGenerations === 'number' ? data.maxGenerations : 64",
	'\t\t\tconst reuse = data.reuse === true && checkCount < limit',
	'\t\t\tconst program = tsApi.createProgram({',
	'\t\t\t\trootNames,',
	'\t\t\t\toptions,',
	'\t\t\t\thost,',
	'\t\t\t\toldProgram: reuse ? priorProgram : undefined,',
	'\t\t\t})',
	'\t\t\tif (data.reset === true || !reuse) {',
	'\t\t\t\tpriorProgram = undefined',
	'\t\t\t\tcheckCount = 0',
	'\t\t\t} else {',
	'\t\t\t\tpriorProgram = program',
	'\t\t\t\tcheckCount += 1',
	'\t\t\t}',
	'\t\t\tconst rawDiagnostics = tsApi.getPreEmitDiagnostics(program)',
	'\t\t\tconst diagnostics = rawDiagnostics.map((diag) => {',
	"\t\t\t\tconst message = tsApi.flattenDiagnosticMessageText(diag.messageText, '\\n')",
	'\t\t\t\tconst file = diag.file === undefined ? undefined : diag.file.fileName',
	'\t\t\t\tconst start = diag.file !== undefined && diag.start !== undefined ? diag.file.getLineAndCharacterOfPosition(diag.start) : undefined',
	'\t\t\t\tconst end = diag.file !== undefined && diag.start !== undefined ? diag.file.getLineAndCharacterOfPosition(diag.start + (diag.length ?? 0)) : undefined',
	'\t\t\t\treturn {',
	'\t\t\t\t\tcode: diag.code,',
	'\t\t\t\t\tfile,',
	'\t\t\t\t\tmessage,',
	'\t\t\t\t\tstart: start === undefined ? undefined : { line: start.line, character: start.character },',
	'\t\t\t\t\tend: end === undefined ? undefined : { line: end.line, character: end.character },',
	'\t\t\t\t}',
	'\t\t\t})',
	'\t\t\tself.postMessage({ id, ok: true, diagnostics })',
	'\t\t\treturn',
	'\t\t}',
	"\t\tself.postMessage({ id, ok: false, error: 'Unknown action: ' + String(action) })",
	'\t} catch (error) {',
	'\t\tself.postMessage({',
	'\t\t\tid,',
	'\t\t\tok: false,',
	'\t\t\terror: error instanceof Error ? error.message : String(error),',
	'\t\t})',
	'\t}',
	'})',
].join('\n')
