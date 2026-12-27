import type { Draft, Project, StageResult } from '@src/core'
import type { EmitterErrorHandler, EmitterHooks, EmitterInterface } from '@orkestrel/emitter'
import type { BROWSER_PROBE_STAGES } from './constants.js'

/**
 * Names an inspection a browser claim passes through, derived from {@link BROWSER_PROBE_STAGES}.
 *
 * @example
 * ```ts
 * const stage: BrowserStage = 'type'
 * ```
 */
export type BrowserStage = (typeof BROWSER_PROBE_STAGES)[number]

/**
 * Names the resolved compiler version a browser verdict was produced with.
 *
 * @example
 * ```ts
 * const toolchain: BrowserToolchain = { typescript: '6.0.3' }
 * ```
 */
export interface BrowserToolchain {
	/** Names the resolved `typescript` version the worker compiler reported. */
	readonly typescript: string
}

/**
 * Carries the candidate drafts a browser claim asserts about.
 *
 * @example
 * ```ts
 * const subject: BrowserCase = {
 * 	files: [{ path: 'src/core/factories.ts', text: "export const GREETING: string = 'hi'\n" }],
 * }
 * ```
 */
export interface BrowserCase {
	/** Holds the candidate drafts checked together in the virtual workspace, in supplied order. */
	readonly files: readonly Draft[]
}

/**
 * Extends a browser case with the stage it must fail at and the reason it must fail there.
 *
 * @example
 * ```ts
 * const control: BrowserControl = {
 * 	files: [{ path: 'src/core/factories.ts', text: "export const GREETING: number = 'hi'\n" }],
 * 	stage: 'type',
 * 	reason: 'a string assigned to a number binding must not compile',
 * }
 * ```
 */
export interface BrowserControl extends BrowserCase {
	/** Names the stage this control must report claimant issues at. */
	readonly stage: BrowserStage
	/** Explains why the control fails there, in the claimant's own words. */
	readonly reason: string
}

/**
 * Carries the case and negative control a browser probe judges to produce one verdict.
 *
 * @example
 * ```ts
 * const claim: BrowserClaim = {
 * 	case: {
 * 		files: [{ path: 'src/core/factories.ts', text: "export const GREETING: string = 'hi'\n" }],
 * 	},
 * 	control: {
 * 		files: [{ path: 'src/core/factories.ts', text: "export const GREETING: number = 'hi'\n" }],
 * 		stage: 'type',
 * 		reason: 'a string assigned to a number binding must not compile',
 * 	},
 * }
 * ```
 */
export interface BrowserClaim {
	/** Holds the candidate drafts the claim asserts compile cleanly. */
	readonly case: BrowserCase
	/** Holds the negative control that must report a claimant type diagnostic. */
	readonly control: BrowserControl
}

/**
 * Carries the complete outcome of one browser claim across its case and negative control.
 *
 * @example
 * ```ts
 * const broke: Issue = {
 * 	origin: 'claimant',
 * 	path: 'src/core/factories.ts',
 * 	message: "Type 'string' is not assignable to type 'number'.",
 * 	range: { start: { line: 0, character: 13 }, end: { line: 0, character: 21 } },
 * }
 * const verdict: BrowserVerdict = {
 * 	id: '88a5addc-7d33-40dc-9a5a-104b71f8787d',
 * 	digest: '6ca20c3bff623031d3955b9d1a76d71d',
 * 	toolchain: { typescript: '6.0.3' },
 * 	project: { path: 'es2022', digest: 'd61f11b52460b1c6707cfac2c6078d59' },
 * 	reason: 'a string assigned to a number binding must not compile',
 * 	case: [{ stage: 'type', elapsed: 34, issues: [] }],
 * 	control: [{ stage: 'type', elapsed: 31, issues: [broke] }],
 * 	elapsed: 66,
 * 	receipt:
 * 		'probe-browser:6ca20c3bff623031d3955b9d1a76d71d:type:typescript@6.0.3:es2022@d61f11b52460b1c6707cfac2c6078d59',
 * }
 * ```
 */
export interface BrowserVerdict {
	/** Names the call identity minted fresh per `prove` invocation. */
	readonly id: string
	/** Holds the 32-character SHA-256 hex digest of the canonicalized case and control. */
	readonly digest: string
	/** Names the compiler version that judged the drafts. */
	readonly toolchain: BrowserToolchain
	/** Names the logical project label and the digest of its compiler options, libraries, and baseline files. */
	readonly project: Project
	/** Holds the claimant's explanation for the negative control, when built from a claim. */
	readonly reason?: string
	/** Holds one outcome per browser stage for the claim's case. */
	readonly case: readonly StageResult[]
	/** Holds one outcome per browser stage for the claim's control. */
	readonly control: readonly StageResult[]
	/** Holds the milliseconds the whole `prove` call took. */
	readonly elapsed: number
	/** Holds the `probe-browser:` proof token when proven; absent otherwise. */
	readonly receipt?: string
}

/**
 * Configures how the classic Web Worker loads the JavaScript TypeScript compiler bundle.
 *
 * @remarks
 * Supply either `url` or `source`, never both. `url` is resolved against `location.href` on the
 * main thread so `importScripts` succeeds inside a `blob:` worker under `COEP: require-corp`
 * without holding the script text in main-thread memory. `source` creates one owned `blob:` URL
 * reused across worker replacements and revoked at `destroy()`.
 *
 * @example
 * ```ts
 * const compiler: BrowserCompilerOptions = { url: '/vendor/typescript.js' }
 * ```
 */
export interface BrowserCompilerOptions {
	/** Names the URL of the classic `typescript.js` script (`6.x`). */
	readonly url?: string | URL
	/** Holds preloaded `typescript.js` source text or UTF-8 bytes when no URL is served. */
	readonly source?: string | Uint8Array
}

/**
 * Configures the virtual TypeScript standard library `.d.ts` bundle loaded into the worker.
 *
 * @remarks
 * Supply either `url` (JSON `Record<string, string>`) or `files`, never both. Only the
 * `/// <reference lib="..." />` closure reachable from `roots` (default `['lib.es2022.d.ts']`) is
 * parsed and cached into `SourceFile`s, keeping unreferenced `lib.dom.d.ts` definitions out of
 * worker memory.
 *
 * @example
 * ```ts
 * const library: BrowserLibraryOptions = {
 * 	url: '/vendor/ts-libs-es2022.json',
 * 	roots: ['lib.es2022.d.ts'],
 * }
 * ```
 */
export interface BrowserLibraryOptions {
	/** Names the URL serving a JSON map of `.d.ts` file names to their contents. */
	readonly url?: string | URL
	/** Holds a preloaded map of `.d.ts` file names to their contents. */
	readonly files?: Readonly<Record<string, string>>
	/** Lists the root `.d.ts` file names to load. Default: `BROWSER_PROBE_LIBS` (`['lib.es2022.d.ts']`). */
	readonly roots?: readonly string[]
}

/**
 * Configures the logical project identity and compiler strictness flags for the virtual workspace.
 *
 * @example
 * ```ts
 * const project: BrowserProjectOptions = { path: 'es2022', strict: true, exact: true }
 * ```
 */
export interface BrowserProjectOptions {
	/** Names the workspace-relative logical project path recorded in verdicts and receipts. Default: `'es2022'`. */
	readonly path?: string
	/** Enables `strict` type checking. Default: `true`. */
	readonly strict?: boolean
	/** Enables `exactOptionalPropertyTypes`. Default: `true`. */
	readonly exact?: boolean
	/** Enables `noUncheckedIndexedAccess`. Default: `true`. */
	readonly indexed?: boolean
	/** Enables `verbatimModuleSyntax`. Default: `true`. */
	readonly verbatim?: boolean
	/** Enables `noUnusedLocals` and `noUnusedParameters`. Default: `false`. */
	readonly unused?: boolean
}

/**
 * Carries per-call abort control for one browser inspection or proof.
 *
 * @example
 * ```ts
 * const options: BrowserInspectionOptions = { signal: AbortSignal.timeout(5_000) }
 * ```
 */
export interface BrowserInspectionOptions {
	/** Aborts a queued pool wait cleanly, or terminates and replaces an active worker immediately. */
	readonly signal?: AbortSignal
}

/**
 * Reports lifecycle, inspection, proof, deadline expiry, and fault events from a browser probe.
 *
 * @example
 * ```ts
 * const hooks: EmitterHooks<BrowserProbeEventMap> = { prove: (verdict) => console.info(verdict.id) }
 * ```
 */
export type BrowserProbeEventMap = {
	/** Fires after worker load and in-memory boot controls succeed. */
	readonly arm: readonly [toolchain: BrowserToolchain]
	/** Fires when a direct `inspect` call produces a stage result. */
	readonly inspect: readonly [result: StageResult]
	/** Fires when a `prove` call produces a verdict. */
	readonly prove: readonly [verdict: BrowserVerdict]
	/** Fires after an active worker exceeds `deadline`, is terminated, and yields to replacement. */
	readonly expire: readonly [files: readonly Draft[]]
	/** Fires once per surfaced operational or arm fault. */
	readonly error: readonly [error: unknown]
}

/**
 * Configures a browser probe instance.
 *
 * @example
 * ```ts
 * const options: BrowserProbeOptions = {
 * 	compiler: { url: '/vendor/typescript.js' },
 * 	library: { url: '/vendor/ts-libs-es2022.json' },
 * 	deadline: 10_000,
 * }
 * ```
 */
export interface BrowserProbeOptions {
	/** Declares initial event listeners wired at construction. */
	readonly on?: EmitterHooks<BrowserProbeEventMap>
	/** Holds the handler invoked when an event listener throws. */
	readonly error?: EmitterErrorHandler
	/** Configures how the worker loads the JavaScript TypeScript `6.x` compiler. */
	readonly compiler: BrowserCompilerOptions
	/** Configures the virtual `.d.ts` library bundle and its root names. */
	readonly library: BrowserLibraryOptions
	/** Holds optional baseline virtual workspace drafts pre-cached in the worker and overlaid per check. */
	readonly files?: readonly Draft[]
	/** Configures the logical project path and compiler flags. */
	readonly project?: BrowserProjectOptions
	/** Names an external classic worker script URL when CSP forbids `blob:` workers. */
	readonly worker?: string | URL
	/** Holds the milliseconds one active worker check may run before `worker.terminate()`. Default: `10_000`. */
	readonly deadline?: number
	/** Holds the milliseconds worker startup, library cache setup, and boot controls may take. Default: `30_000`. */
	readonly warm?: number
}

/**
 * Answers single-pass type inspections and falsifiable type claims inside a dedicated Web Worker.
 *
 * @example
 * ```ts
 * const probe = createBrowserProbe({
 * 	compiler: { url: '/vendor/typescript.js' },
 * 	library: { url: '/vendor/ts-libs-es2022.json' },
 * })
 * const check = await probe.inspect([{ path: 'src/index.ts', text: 'export const X = 1\n' }])
 * console.info(check.issues.length)
 * await probe.destroy()
 * ```
 */
export interface BrowserProbeInterface {
	/** Publishes arm, inspection, proof, deadline expiry, and error events. */
	readonly emitter: EmitterInterface<BrowserProbeEventMap>
	/** Holds the resolved compiler version once armed, or `undefined` before `start()` completes. */
	readonly toolchain: BrowserToolchain | undefined
	/** Holds the resolved logical project and its digest once armed, or `undefined` before `start()` completes. */
	readonly project: Project | undefined
	/**
	 * Loads the compiler and reachable `.d.ts` closure in the worker and runs boot controls.
	 *
	 * @returns A promise that resolves when the resident worker is warm and armed
	 * @throws A `ProbeError` when load or boot controls fail, or coded `destroyed` after teardown
	 */
	start(): Promise<void>
	/**
	 * Runs one single-pass type inspection over `files` overlaid on any configured baseline drafts.
	 *
	 * @param files - Workspace-relative candidate drafts to typecheck
	 * @param options - Optional abort signal that bounds queue wait or active worker execution
	 * @returns The `'type'` stage outcome carrying elapsed milliseconds and claimant issues
	 * @throws A `ProbeError` when drafts are invalid, deadline expires, signal aborts, or destroyed
	 */
	inspect(files: readonly Draft[], options?: BrowserInspectionOptions): Promise<StageResult>
	/**
	 * Proves one claim by checking `case` and `control` sequentially and mints a `probe-browser:` receipt.
	 *
	 * @param claim - The candidate case and its byte-distinct negative control
	 * @param options - Optional abort signal that bounds queue wait or active worker execution
	 * @returns The browser verdict, carrying `receipt` only when `case` is clean and `control` breaks
	 * @throws A `ProbeError` when `control` repeats `case` byte for byte, admission fails, or deadline expires
	 */
	prove(claim: BrowserClaim, options?: BrowserInspectionOptions): Promise<BrowserVerdict>
	/**
	 * Terminates the resident worker, revokes owned `blob:` URLs, and releases all listeners.
	 *
	 * @returns A promise that settles once teardown completes
	 */
	destroy(): Promise<void>
}
