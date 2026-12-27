import type { Draft, Issue, Project, StageResult } from '@src/core'
import type { EmitterErrorHandler, EmitterHooks, EmitterInterface } from '@orkestrel/emitter'
import type { PoolInterface, PoolToken } from '@orkestrel/pool'
import type {
	BrowserCase,
	BrowserClaim,
	BrowserCompilerOptions,
	BrowserInspectionOptions,
	BrowserLibraryOptions,
	BrowserProbeEventMap,
	BrowserProbeInterface,
	BrowserProbeOptions,
	BrowserProjectOptions,
	BrowserToolchain,
	BrowserVerdict,
} from './types.js'
import {
	isArray,
	isFunction,
	isNonEmptyString,
	isNumber,
	isRecord,
	isString,
	optionalOption,
	optionFaultToError,
	requiredOption,
	resolveOptions,
} from '@orkestrel/contract'
import { Emitter } from '@orkestrel/emitter'
import { createPool, isPoolError } from '@orkestrel/pool'
import { createTimeout } from '@orkestrel/timeout'
import { PROBE_RESTARTS, ProbeError, createDestroyedError, isDraft, isProbeError } from '@src/core'
import {
	BROWSER_PROBE_DEADLINE,
	BROWSER_PROBE_LIBS,
	BROWSER_PROBE_WARM,
	BROWSER_PROGRAM_GENERATIONS,
	BROWSER_PROJECT_PATH,
	BROWSER_WORKER_SOURCE,
} from './constants.js'
import {
	collectLibraryClosure,
	computeBrowserDigest,
	computeBrowserReceipt,
	normalizeBrowserPath,
} from './helpers.js'
import { isBrowserClaim } from './validators.js'

/**
 * Answers single-pass type inspections and falsifiable type claims in a dedicated classic Web Worker.
 *
 * @remarks
 * A single `@orkestrel/pool`-backed worker runs TypeScript `6.x` over an isolated `es2022` virtual
 * workspace so `inspect` and `prove` share one warm compiler instance, FIFO queue, deadline
 * termination, and replacement loop. Proof tokens carry the `probe-browser:` prefix so single-stage
 * browser verdicts never impersonate 3-stage server `probe:` receipts.
 *
 * @example
 * ```ts
 * const probe = new BrowserProbe({
 * 	compiler: { url: '/vendor/typescript.js' },
 * 	library: { url: '/vendor/ts-libs-es2022.json' },
 * })
 * await probe.destroy()
 * ```
 */
export class BrowserProbe implements BrowserProbeInterface {
	readonly #compiler: { readonly url?: string; readonly source?: string | Uint8Array }
	readonly #library: {
		readonly url?: string
		readonly files?: Readonly<Record<string, string>>
		readonly roots: readonly string[]
	}
	readonly #baseFiles: readonly Draft[]
	readonly #projectPath: string
	readonly #compilerOptions: Readonly<Record<string, boolean>>
	readonly #workerSpec: string | undefined
	readonly #deadline: number
	readonly #warmth: number
	readonly #emitter: Emitter<BrowserProbeEventMap>
	readonly #pool: PoolInterface<{
		readonly worker: Worker
		readonly waiters: Map<
			number,
			{
				readonly resolve: (value: Record<string, unknown>) => void
				readonly reject: (error: unknown) => void
			}
		>
	}>
	readonly #versions = new WeakMap<Worker, string>()
	readonly #faults = new WeakMap<Worker, unknown>()
	readonly #abort = new AbortController()
	#sequence = 0
	#ownedWorkerUrl: string | undefined
	#ownedCompilerUrl: string | undefined
	#assets:
		| {
				readonly compilerUrl: string
				readonly libs: Readonly<Record<string, string>>
				readonly project: Project
		  }
		| undefined
	#toolchain: BrowserToolchain | undefined
	#project: Project | undefined
	#startTask: Promise<void> | undefined
	#armTask: Promise<void> | undefined
	#closeTask: Promise<void> | undefined

	/**
	 * Validates browser probe options and constructs the managed single-worker pool without spawning.
	 *
	 * @param options - Compiler, library, optional baseline drafts, worker script URL, and bounds
	 */
	constructor(options: BrowserProbeOptions) {
		const resolved = resolveOptions(
			options,
			{
				on: optionalOption((value): value is EmitterHooks<BrowserProbeEventMap> => isRecord(value)),
				error: optionalOption((value): value is EmitterErrorHandler => isFunction(value)),
				compiler: requiredOption((value): value is BrowserCompilerOptions => isRecord(value)),
				library: requiredOption((value): value is BrowserLibraryOptions => isRecord(value)),
				files: optionalOption((value): value is readonly Draft[] => isArray(value)),
				project: optionalOption((value): value is BrowserProjectOptions => isRecord(value)),
				worker: optionalOption(
					(value): value is string | URL => isNonEmptyString(value) || value instanceof URL,
				),
				deadline: optionalOption(isNumber),
				warm: optionalOption(isNumber),
			},
			{
				door: 'BrowserProbe',
				refuse: (fault) => {
					const cause = optionFaultToError(fault, 'BrowserProbe')
					return new ProbeError(cause.message, {
						origin: 'claimant',
						code: 'refused',
						cause,
					})
				},
				compute: (candidate) => ({
					compiler: this.#readCompiler(candidate.compiler),
					library: this.#readLibrary(candidate.library),
					baseFiles:
						candidate.files === undefined
							? Object.freeze([])
							: this.#validateDrafts(candidate.files),
					projectPath: this.#readProjectPath(candidate.project?.path),
					compilerOptions: this.#buildCompilerOptions(candidate.project),
					workerSpec:
						candidate.worker === undefined ? undefined : this.#resolveURL(candidate.worker),
					deadline: createTimeout({ ms: candidate.deadline ?? BROWSER_PROBE_DEADLINE }).ms,
					warmth: createTimeout({ ms: candidate.warm ?? BROWSER_PROBE_WARM }).ms,
					on: candidate.on,
					error: candidate.error,
				}),
			},
		)
		this.#compiler = resolved.compiler
		this.#library = resolved.library
		this.#baseFiles = resolved.baseFiles
		this.#projectPath = resolved.projectPath
		this.#compilerOptions = resolved.compilerOptions
		this.#workerSpec = resolved.workerSpec
		this.#deadline = resolved.deadline
		this.#warmth = resolved.warmth
		this.#emitter = new Emitter({
			...(resolved.on === undefined ? {} : { on: resolved.on }),
			...(resolved.error === undefined ? {} : { error: resolved.error }),
		})
		this.#pool = createPool({
			create: () => this.#spawnSlot(),
			destroy: (slot) => this.#disposeSlot(slot),
			error: (error) => this.#surface(error),
			min: 1,
			restarts: PROBE_RESTARTS,
		})
	}

	/** Publishes arm, inspection, proof, deadline expiry, and error events. */
	get emitter(): EmitterInterface<BrowserProbeEventMap> {
		return this.#emitter
	}

	/** Holds the resolved compiler version once armed, or `undefined` before `start()` completes. */
	get toolchain(): BrowserToolchain | undefined {
		return this.#toolchain
	}

	/** Holds the resolved logical project and its digest once armed, or `undefined` before `start()` completes. */
	get project(): Project | undefined {
		return this.#project
	}

	/**
	 * Loads the compiler and reachable `.d.ts` closure in the worker and runs boot controls.
	 *
	 * @returns A promise that resolves when the resident worker is warm and armed
	 */
	start(): Promise<void> {
		if (this.#closeTask !== undefined) return Promise.reject(createDestroyedError('browser probe'))
		if (this.#armTask !== undefined) return this.#armTask
		if (this.#startTask !== undefined) return this.#startTask
		const task = this.#arm()
		this.#startTask = task
		void task.then(
			() => {
				this.#startTask = undefined
			},
			() => {
				this.#startTask = undefined
				if (this.#armTask === task) this.#armTask = undefined
			},
		)
		return task
	}

	/**
	 * Runs one single-pass type inspection over `files` overlaid on any configured baseline drafts.
	 *
	 * @param files - Workspace-relative candidate drafts to typecheck
	 * @param options - Optional abort signal that bounds queue wait or active worker execution
	 * @returns The `'type'` stage outcome carrying elapsed milliseconds and claimant issues
	 */
	async inspect(files: readonly Draft[], options?: BrowserInspectionOptions): Promise<StageResult> {
		try {
			if (this.#closeTask !== undefined) throw createDestroyedError('browser probe')
			const signal = options?.signal
			this.#checkAbort(signal)
			const normalized = this.#validateDrafts(files)
			await this.start()
			if (this.#closeTask !== undefined) throw createDestroyedError('browser probe')
			this.#checkAbort(signal)
			const result = await this.#runCheck(normalized, false, signal)
			if (this.#closeTask !== undefined) throw createDestroyedError('browser probe')
			this.#emitter.emit('inspect', result)
			return result
		} catch (error) {
			this.#surface(error)
			throw error
		}
	}

	/**
	 * Proves one claim by checking `case` and `control` sequentially and mints a `probe-browser:` receipt.
	 *
	 * @param claim - The candidate case and its byte-distinct negative control
	 * @param options - Optional abort signal that bounds queue wait or active worker execution
	 * @returns The browser verdict, carrying `receipt` only when `case` is clean and `control` breaks
	 */
	async prove(claim: BrowserClaim, options?: BrowserInspectionOptions): Promise<BrowserVerdict> {
		try {
			if (this.#closeTask !== undefined) throw createDestroyedError('browser probe')
			const signal = options?.signal
			this.#checkAbort(signal)
			if (!isBrowserClaim(claim)) {
				throw new ProbeError('Browser claim failed shape validation', {
					origin: 'claimant',
					code: 'refused',
					context: { value: claim },
				})
			}
			const subjectFiles = this.#validateDrafts(claim.case.files)
			const controlFiles = this.#validateDrafts(claim.control.files)
			if (this.#sameCase({ files: subjectFiles }, { files: controlFiles })) {
				throw new ProbeError(
					'The browser control must differ from the case; it carries the same candidate drafts',
					{ origin: 'claimant', code: 'refused' },
				)
			}
			await this.start()
			if (this.#closeTask !== undefined) throw createDestroyedError('browser probe')
			this.#checkAbort(signal)
			const toolchain = this.#toolchain
			const project = this.#project
			if (toolchain === undefined || project === undefined) {
				throw new ProbeError('The browser probe is not armed', {
					origin: 'instrument',
					code: 'malformed',
				})
			}
			const started = performance.now()
			const id = crypto.randomUUID()
			const digest = await computeBrowserDigest({
				case: { files: subjectFiles },
				control: {
					files: controlFiles,
					stage: claim.control.stage,
					reason: claim.control.reason,
				},
			})
			const subjectResult = await this.#runCheck(subjectFiles, false, signal)
			const controlResult = await this.#runCheck(controlFiles, false, signal)
			const basis: BrowserVerdict = {
				id,
				digest,
				toolchain,
				project,
				reason: claim.control.reason,
				case: Object.freeze([subjectResult]),
				control: Object.freeze([controlResult]),
				elapsed: Math.round(performance.now() - started),
			}
			const receipt = computeBrowserReceipt(basis, claim.control.stage)
			const verdict: BrowserVerdict = receipt === undefined ? basis : { ...basis, receipt }
			if (this.#closeTask !== undefined) throw createDestroyedError('browser probe')
			this.#emitter.emit('prove', verdict)
			return verdict
		} catch (error) {
			this.#surface(error)
			throw error
		}
	}

	/**
	 * Terminates the resident worker, revokes owned `blob:` URLs, and releases all listeners.
	 *
	 * @returns A promise that settles once teardown completes
	 */
	destroy(): Promise<void> {
		if (this.#closeTask !== undefined) return this.#closeTask
		this.#closeTask = Promise.resolve().then(() => this.#destroy())
		return this.#closeTask
	}

	#describeFault(error: unknown): string {
		return error instanceof Error ? error.message : String(error)
	}

	#resolveURL(target: string | URL): string {
		const raw = target instanceof URL ? target.href : target
		const base =
			typeof globalThis.location === 'object' && globalThis.location !== null
				? globalThis.location.href
				: undefined
		return base === undefined ? new URL(raw).href : new URL(raw, base).href
	}

	#readProjectPath(raw: string | undefined): string {
		const value = raw ?? BROWSER_PROJECT_PATH
		if (!isNonEmptyString(value)) {
			throw new ProbeError('project.path must be a non-empty string', {
				origin: 'claimant',
				code: 'refused',
			})
		}
		return normalizeBrowserPath(value)
	}

	#readCompiler(compiler: BrowserCompilerOptions): {
		readonly url?: string
		readonly source?: string | Uint8Array
	} {
		const hasUrl = compiler.url !== undefined
		const hasSource = compiler.source !== undefined
		if (hasUrl === hasSource) {
			throw new ProbeError('Supply either compiler.url or compiler.source, never both', {
				origin: 'claimant',
				code: 'refused',
			})
		}
		if (hasUrl) {
			if (!(compiler.url instanceof URL) && !isNonEmptyString(compiler.url)) {
				throw new ProbeError('compiler.url must be a non-empty string or URL', {
					origin: 'claimant',
					code: 'refused',
				})
			}
			return { url: this.#resolveURL(compiler.url) }
		}
		if (!isString(compiler.source) && !(compiler.source instanceof Uint8Array)) {
			throw new ProbeError('compiler.source must be a string or Uint8Array', {
				origin: 'claimant',
				code: 'refused',
			})
		}
		return { source: compiler.source }
	}

	#readLibrary(library: BrowserLibraryOptions): {
		readonly url?: string
		readonly files?: Readonly<Record<string, string>>
		readonly roots: readonly string[]
	} {
		const hasUrl = library.url !== undefined
		const hasFiles = library.files !== undefined
		if (hasUrl === hasFiles) {
			throw new ProbeError('Supply either library.url or library.files, never both', {
				origin: 'claimant',
				code: 'refused',
			})
		}
		if (library.roots !== undefined && !isArray(library.roots)) {
			throw new ProbeError('library.roots must be an array of .d.ts names', {
				origin: 'claimant',
				code: 'refused',
			})
		}
		const roots = library.roots === undefined ? BROWSER_PROBE_LIBS : [...library.roots]
		if (roots.length === 0 || roots.some((name) => !isNonEmptyString(name))) {
			throw new ProbeError('library.roots must list at least one non-empty .d.ts name', {
				origin: 'claimant',
				code: 'refused',
			})
		}
		if (hasUrl) {
			if (!(library.url instanceof URL) && !isNonEmptyString(library.url)) {
				throw new ProbeError('library.url must be a non-empty string or URL', {
					origin: 'claimant',
					code: 'refused',
				})
			}
			return { url: this.#resolveURL(library.url), roots }
		}
		if (!isRecord(library.files)) {
			throw new ProbeError('library.files must be a record of .d.ts file texts', {
				origin: 'claimant',
				code: 'refused',
			})
		}
		const files: Record<string, string> = {}
		for (const [name, text] of Object.entries(library.files)) {
			if (!isString(text)) {
				throw new ProbeError(`library.files["${name}"] must be a string`, {
					origin: 'claimant',
					code: 'malformed',
				})
			}
			files[name] = text
		}
		return { files: Object.freeze(files), roots }
	}

	#buildCompilerOptions(
		project: BrowserProjectOptions | undefined,
	): Readonly<Record<string, boolean>> {
		const unused = project?.unused ?? false
		return Object.freeze({
			strict: project?.strict ?? true,
			exactOptionalPropertyTypes: project?.exact ?? true,
			noUncheckedIndexedAccess: project?.indexed ?? true,
			verbatimModuleSyntax: project?.verbatim ?? true,
			noUnusedLocals: unused,
			noUnusedParameters: unused,
		})
	}

	#validateDrafts(files: readonly Draft[]): readonly Draft[] {
		if (!Array.isArray(files)) {
			throw new ProbeError('Draft files must be an array', {
				origin: 'claimant',
				code: 'refused',
			})
		}
		const seen = new Set<string>()
		const out: Draft[] = []
		for (const draft of files) {
			if (!isDraft(draft)) {
				throw new ProbeError('Draft must carry a contained relative path and string text', {
					origin: 'claimant',
					code: 'refused',
					context: { value: draft },
				})
			}
			const normalized = normalizeBrowserPath(draft.path)
			if (seen.has(normalized)) {
				throw new ProbeError(`Duplicate draft path: ${normalized}`, {
					origin: 'claimant',
					code: 'refused',
					context: { path: normalized },
				})
			}
			seen.add(normalized)
			out.push({ path: normalized, text: draft.text })
		}
		return Object.freeze(out)
	}

	#sameCase(first: BrowserCase, second: BrowserCase): boolean {
		if (first.files.length !== second.files.length) return false
		return first.files.every((draft, index) => {
			const other = second.files[index]
			return other !== undefined && draft.path === other.path && draft.text === other.text
		})
	}

	#createBlobURL(source: string | Uint8Array): string {
		const part: BlobPart = typeof source === 'string' ? source : new Uint8Array(source)
		return URL.createObjectURL(new Blob([part], { type: 'text/javascript' }))
	}

	#stripWorkspace(text: string): string {
		return text.replaceAll('/workspace/', '')
	}

	#readPosition(value: unknown): { readonly line: number; readonly character: number } | undefined {
		if (!isRecord(value)) return undefined
		if (!isNumber(value.line) || !isNumber(value.character)) return undefined
		return { line: value.line, character: value.character }
	}

	#parseDiagnostics(raw: unknown): readonly Issue[] {
		if (!Array.isArray(raw)) {
			throw new ProbeError('Worker returned a malformed diagnostics list', {
				origin: 'instrument',
				code: 'malformed',
			})
		}
		const issues: Issue[] = []
		for (const entry of raw) {
			if (!isRecord(entry) || !isString(entry.message)) {
				throw new ProbeError('Worker returned a malformed diagnostic entry', {
					origin: 'instrument',
					code: 'malformed',
				})
			}
			const file = entry.file
			if (file === undefined) {
				throw new ProbeError(`Compiler configuration fault: ${entry.message}`, {
					origin: 'workspace',
					code: 'malformed',
				})
			}
			if (!isString(file)) {
				throw new ProbeError('Worker diagnostic file must be a string', {
					origin: 'instrument',
					code: 'malformed',
				})
			}
			if (file.startsWith('/lib/')) {
				throw new ProbeError(`Compiler library fault in ${file}: ${entry.message}`, {
					origin: 'workspace',
					code: 'malformed',
					context: { path: file },
				})
			}
			const start = this.#readPosition(entry.start)
			const end = this.#readPosition(entry.end)
			issues.push({
				origin: 'claimant',
				path: this.#stripWorkspace(file),
				message: this.#stripWorkspace(entry.message),
				...(start !== undefined && end !== undefined ? { range: { start, end } } : {}),
			})
		}
		return Object.freeze(issues)
	}

	#createAbortError(signal: AbortSignal): ProbeError {
		return new ProbeError('The browser inspection was aborted', {
			origin: 'claimant',
			code: 'refused',
			cause: signal.reason,
		})
	}

	#checkAbort(signal: AbortSignal | undefined): void {
		if (signal?.aborted === true) throw this.#createAbortError(signal)
	}

	#rejectAllWaiters(
		slot: {
			readonly worker: Worker
			readonly waiters: Map<
				number,
				{
					readonly resolve: (value: Record<string, unknown>) => void
					readonly reject: (error: unknown) => void
				}
			>
		},
		error: unknown,
	): void {
		this.#faults.set(slot.worker, error)
		for (const waiter of slot.waiters.values()) {
			waiter.reject(error)
		}
		slot.waiters.clear()
	}

	async #arm(): Promise<void> {
		try {
			const assets = await this.#loadAssets()
			if (this.#closeTask !== undefined) throw createDestroyedError('browser probe')
			this.#assets = assets
			await this.#pool.start()
			if (this.#closeTask !== undefined) throw createDestroyedError('browser probe')
			const bootClean: readonly Draft[] = Object.freeze([
				{ path: '__boot__.ts', text: 'export const BOOT: string = "ok"\n' },
			])
			const bootControl: readonly Draft[] = Object.freeze([
				{ path: '__boot__.ts', text: 'export const BOOT: number = "bad"\n' },
			])
			const clean = await this.#runCheck(bootClean, false, undefined, this.#warmth)
			if (clean.issues.length > 0) {
				throw new ProbeError('The browser probe boot control did not begin clean', {
					origin: 'instrument',
					code: 'malformed',
					context: { stage: 'type' },
				})
			}
			const broken = await this.#runCheck(bootControl, true, undefined, this.#warmth)
			if (!broken.issues.some((issue) => issue.origin === 'claimant')) {
				throw new ProbeError('The browser probe boot control did not detect a type error', {
					origin: 'instrument',
					code: 'malformed',
					context: { stage: 'type' },
				})
			}
			const token = await this.#lease(undefined)
			const version = this.#versions.get(token.value.worker) ?? ''
			token.release()
			this.#toolchain = Object.freeze({ typescript: version })
			this.#project = Object.freeze(assets.project)
			this.#armTask = Promise.resolve()
			this.#emitter.emit('arm', this.#toolchain)
		} catch (error) {
			this.#surface(error)
			throw error
		}
	}

	async #loadAssets(): Promise<{
		readonly compilerUrl: string
		readonly libs: Readonly<Record<string, string>>
		readonly project: Project
	}> {
		if (this.#assets !== undefined) return this.#assets
		const compilerUrl = this.#resolveCompilerUrl()
		const libs = await this.#loadLibraries()
		const digest = await computeBrowserDigest({
			options: this.#compilerOptions,
			roots: this.#library.roots,
			libs,
			files: this.#baseFiles,
		})
		return {
			compilerUrl,
			libs,
			project: Object.freeze({ path: this.#projectPath, digest }),
		}
	}

	#resolveCompilerUrl(): string {
		if (this.#compiler.url !== undefined) return this.#compiler.url
		if (this.#ownedCompilerUrl !== undefined) return this.#ownedCompilerUrl
		if (this.#compiler.source === undefined) {
			throw new ProbeError('Absent browser compiler source', {
				origin: 'claimant',
				code: 'missing',
			})
		}
		this.#ownedCompilerUrl = this.#createBlobURL(this.#compiler.source)
		return this.#ownedCompilerUrl
	}

	async #loadLibraries(): Promise<Readonly<Record<string, string>>> {
		if (this.#library.files !== undefined) {
			const closure = collectLibraryClosure(this.#library.files, this.#library.roots)
			if (Object.keys(closure).length === 0) {
				throw new ProbeError('No reachable .d.ts libraries matched library.roots', {
					origin: 'workspace',
					code: 'missing',
				})
			}
			return closure
		}
		const url = this.#library.url
		if (url === undefined) {
			throw new ProbeError('Absent browser library URL', {
				origin: 'claimant',
				code: 'missing',
			})
		}
		const response = await fetch(url).catch((cause: unknown) => {
			throw new ProbeError(
				`Failed to fetch browser libraries from ${url}: ${this.#describeFault(cause)}`,
				{
					origin: 'workspace',
					code: 'missing',
					context: { path: url },
					cause,
				},
			)
		})
		if (!response.ok) {
			throw new ProbeError(`Browser library fetch failed (${response.status}) for ${url}`, {
				origin: 'workspace',
				code: response.status === 404 ? 'missing' : 'malformed',
				context: { path: url },
			})
		}
		const parsed: unknown = await response.json().catch((cause: unknown) => {
			throw new ProbeError(`Browser library JSON was malformed at ${url}`, {
				origin: 'workspace',
				code: 'malformed',
				context: { path: url },
				cause,
			})
		})
		if (!isRecord(parsed)) {
			throw new ProbeError(`Browser library payload at ${url} must be a JSON object`, {
				origin: 'workspace',
				code: 'malformed',
				context: { path: url },
			})
		}
		const raw: Record<string, string> = {}
		for (const [name, text] of Object.entries(parsed)) {
			if (isString(text)) raw[name] = text
		}
		const closure = collectLibraryClosure(raw, this.#library.roots)
		if (Object.keys(closure).length === 0) {
			throw new ProbeError(`No reachable .d.ts libraries matched library.roots at ${url}`, {
				origin: 'workspace',
				code: 'missing',
				context: { path: url },
			})
		}
		return closure
	}

	#resolveWorkerUrl(): string {
		if (this.#workerSpec !== undefined) return this.#workerSpec
		if (this.#ownedWorkerUrl === undefined) {
			this.#ownedWorkerUrl = this.#createBlobURL(BROWSER_WORKER_SOURCE)
		}
		return this.#ownedWorkerUrl
	}

	async #spawnSlot(): Promise<{
		readonly worker: Worker
		readonly waiters: Map<
			number,
			{
				readonly resolve: (value: Record<string, unknown>) => void
				readonly reject: (error: unknown) => void
			}
		>
	}> {
		if (this.#closeTask !== undefined) throw createDestroyedError('browser probe')
		const assets = this.#assets
		if (assets === undefined) {
			throw new ProbeError('Browser probe assets were not loaded before worker spawn', {
				origin: 'instrument',
				code: 'malformed',
			})
		}
		const worker = new Worker(this.#resolveWorkerUrl())
		const slot = {
			worker,
			waiters: new Map<
				number,
				{
					readonly resolve: (value: Record<string, unknown>) => void
					readonly reject: (error: unknown) => void
				}
			>(),
		}
		worker.addEventListener('message', (event) => {
			const data: unknown = event.data
			if (!isRecord(data) || !isNumber(data.id)) return
			const waiter = slot.waiters.get(data.id)
			if (waiter === undefined) return
			slot.waiters.delete(data.id)
			if (data.ok === true) {
				waiter.resolve(data)
				return
			}
			const message = isString(data.error) ? data.error : 'Browser worker request failed'
			waiter.reject(
				new ProbeError(message, {
					origin: 'workspace',
					code: message.includes('importScripts') ? 'missing' : 'malformed',
				}),
			)
		})
		worker.addEventListener('error', (event) => {
			const message = event.message || 'Browser worker failed'
			this.#rejectAllWaiters(
				slot,
				new ProbeError(message, {
					origin: 'workspace',
					code: message.includes('importScripts') ? 'missing' : 'malformed',
				}),
			)
		})
		try {
			const reply = await this.#send(
				slot,
				{
					action: 'load',
					compilerUrl: assets.compilerUrl,
					libs: assets.libs,
					baseFiles: this.#baseFiles,
					roots: this.#library.roots,
					compilerOptions: this.#compilerOptions,
				},
				this.#warmth,
				this.#abort.signal,
			)
			const version = reply.version
			if (!isNonEmptyString(version)) {
				throw new ProbeError('Browser worker reported no TypeScript version', {
					origin: 'workspace',
					code: 'malformed',
				})
			}
			this.#versions.set(worker, version)
			return slot
		} catch (error) {
			this.#disposeSlot(slot)
			throw error
		}
	}

	#disposeSlot(slot: {
		readonly worker: Worker
		readonly waiters: Map<
			number,
			{
				readonly resolve: (value: Record<string, unknown>) => void
				readonly reject: (error: unknown) => void
			}
		>
	}): void {
		this.#rejectAllWaiters(slot, createDestroyedError('browser probe'))
		slot.worker.terminate()
	}

	async #lease(signal: AbortSignal | undefined): Promise<
		PoolToken<{
			readonly worker: Worker
			readonly waiters: Map<
				number,
				{
					readonly resolve: (value: Record<string, unknown>) => void
					readonly reject: (error: unknown) => void
				}
			>
		}>
	> {
		try {
			return await this.#pool.acquire(signal)
		} catch (error) {
			if (signal?.aborted === true) throw this.#createAbortError(signal)
			if (isPoolError(error)) {
				if (error.code === 'destroyed') throw createDestroyedError('browser probe')
				if (error.code === 'create' || error.code === 'cleanup') throw error.cause
			}
			throw error
		}
	}

	async #runCheck(
		files: readonly Draft[],
		reset: boolean,
		signal: AbortSignal | undefined,
		budget: number = this.#deadline,
	): Promise<StageResult> {
		const token = await this.#lease(signal)
		const started = performance.now()
		const timeout = createTimeout({ ms: budget })
		timeout.start()
		try {
			const reply = await this.#send(
				token.value,
				{
					action: 'check',
					files,
					reuse: true,
					reset,
					maxGenerations: BROWSER_PROGRAM_GENERATIONS,
				},
				budget,
				signal,
				timeout.signal,
			)
			const issues = this.#parseDiagnostics(reply.diagnostics)
			return Object.freeze({
				stage: 'type',
				elapsed: Math.round(performance.now() - started),
				issues,
			})
		} catch (error) {
			const expired = timeout.expired
			const aborted = signal?.aborted === true
			if (expired || aborted) {
				await token.destroy().catch(() => {})
				if (expired && this.#closeTask === undefined) this.#emitter.emit('expire', files)
				if (aborted && signal !== undefined) throw this.#createAbortError(signal)
				throw new ProbeError(`The browser type inspection exceeded ${budget} ms`, {
					origin: 'claimant',
					code: 'deadline',
					context: { stage: 'type', deadline: budget },
				})
			}
			if (isProbeError(error) && error.origin === 'instrument') {
				await token.destroy().catch(() => {})
			}
			throw error
		} finally {
			timeout.clear()
			token.release()
		}
	}

	#send(
		slot: {
			readonly worker: Worker
			readonly waiters: Map<
				number,
				{
					readonly resolve: (value: Record<string, unknown>) => void
					readonly reject: (error: unknown) => void
				}
			>
		},
		payload: Readonly<Record<string, unknown>>,
		budget: number,
		signal: AbortSignal | undefined,
		deadlineSignal?: AbortSignal,
	): Promise<Record<string, unknown>> {
		if (this.#faults.has(slot.worker)) return Promise.reject(this.#faults.get(slot.worker))
		if (signal?.aborted === true) return Promise.reject(this.#createAbortError(signal))
		this.#sequence += 1
		const id = this.#sequence
		const ownTimeout = deadlineSignal === undefined ? createTimeout({ ms: budget }) : undefined
		const timerSignal = deadlineSignal ?? ownTimeout?.signal
		ownTimeout?.start()
		return new Promise<Record<string, unknown>>((resolve, reject) => {
			const scope = new AbortController()
			slot.waiters.set(id, {
				resolve: (value) => {
					ownTimeout?.clear()
					scope.abort()
					resolve(value)
				},
				reject: (error) => {
					ownTimeout?.clear()
					scope.abort()
					reject(error)
				},
			})
			if (timerSignal !== undefined) {
				timerSignal.addEventListener(
					'abort',
					() => {
						if (!slot.waiters.delete(id)) return
						ownTimeout?.clear()
						scope.abort()
						reject(
							new ProbeError(`The browser worker exceeded ${budget} ms`, {
								origin: 'claimant',
								code: 'deadline',
								context: { stage: 'type', deadline: budget },
							}),
						)
					},
					{ once: true, signal: scope.signal },
				)
			}
			if (signal !== undefined) {
				signal.addEventListener(
					'abort',
					() => {
						if (!slot.waiters.delete(id)) return
						ownTimeout?.clear()
						scope.abort()
						reject(this.#createAbortError(signal))
					},
					{ once: true, signal: scope.signal },
				)
			}
			slot.worker.postMessage({ ...payload, id })
		})
	}

	#surface(error: unknown): void {
		if (this.#closeTask !== undefined) return
		this.#emitter.emit('error', error)
	}

	async #destroy(): Promise<void> {
		this.#abort.abort()
		const poolTask = this.#pool.destroy()
		try {
			await this.#startTask?.catch(() => {})
			await this.#armTask?.catch(() => {})
			await poolTask
			if (this.#ownedWorkerUrl !== undefined) {
				URL.revokeObjectURL(this.#ownedWorkerUrl)
				this.#ownedWorkerUrl = undefined
			}
			if (this.#ownedCompilerUrl !== undefined) {
				URL.revokeObjectURL(this.#ownedCompilerUrl)
				this.#ownedCompilerUrl = undefined
			}
		} finally {
			this.#emitter.destroy()
		}
	}
}
