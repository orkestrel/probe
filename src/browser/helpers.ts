import type { BrowserStage, BrowserVerdict } from './types.js'
import { isArray, isRecord } from '@orkestrel/contract'
import { formatStageResult, RECEIPT_SEPARATOR } from '@src/core'
import { BROWSER_PROBE_LIBS, BROWSER_PROBE_STAGES, BROWSER_RECEIPT_PREFIX } from './constants.js'

/**
 * Normalizes a workspace-relative draft path to forward slashes without redundant `.` or `..` segments.
 *
 * @param path - The relative path to normalize
 * @returns The canonical slash-separated relative path
 *
 * @example
 * ```ts
 * normalizeBrowserPath('.\\src\\core\\..\\index.ts') // 'src/index.ts'
 * ```
 */
export function normalizeBrowserPath(path: string): string {
	const stack: string[] = []
	for (const segment of path.replaceAll('\\', '/').split('/')) {
		if (segment === '' || segment === '.') continue
		if (segment === '..') {
			if (stack.length > 0) stack.pop()
			continue
		}
		stack.push(segment)
	}
	return stack.join('/')
}

/**
 * Returns a canonical value whose plain-object keys are sorted lexicographically for stable hashing.
 *
 * @param value - The value to canonicalize
 * @returns The canonical copy with sorted object keys
 *
 * @example
 * ```ts
 * normalizeBrowserValue({ b: 1, a: 2 }) // { a: 2, b: 1 }
 * ```
 */
export function normalizeBrowserValue(value: unknown): unknown {
	if (isArray(value)) return value.map((item) => normalizeBrowserValue(item))
	if (!isRecord(value)) return value
	const entries = Object.keys(value)
		.sort()
		.map((key) => [key, normalizeBrowserValue(value[key])] as const)
	return Object.fromEntries(entries)
}

/**
 * Computes the 32-character lowercase SHA-256 hex digest of a canonicalized JSON value using Web Crypto.
 *
 * @param value - The value to hash
 * @returns The first 32 lowercase hexadecimal characters of the SHA-256 digest
 *
 * @example
 * ```ts
 * (await computeBrowserDigest({ a: 1, b: 2 })).length // 32
 * ```
 */
export async function computeBrowserDigest(value: unknown): Promise<string> {
	const payload = new TextEncoder().encode(JSON.stringify(normalizeBrowserValue(value)))
	const hashBuffer = await crypto.subtle.digest('SHA-256', payload)
	const bytes = new Uint8Array(hashBuffer)
	return Array.from(bytes.slice(0, 16), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

/**
 * Collects the transitive `/// <reference lib="..." />` closure reachable from `roots`.
 *
 * @param files - Map of `.d.ts` library file names to their source text
 * @param roots - Optional root `.d.ts` names; defaults to `BROWSER_PROBE_LIBS`
 * @returns A frozen record holding only the reachable library files
 *
 * @example
 * ```ts
 * const libs = collectLibraryClosure({ 'lib.es2022.d.ts': '', 'lib.dom.d.ts': '' })
 * Object.keys(libs) // ['lib.es2022.d.ts']
 * ```
 */
export function collectLibraryClosure(
	files: Readonly<Record<string, string>>,
	roots: readonly string[] = BROWSER_PROBE_LIBS,
): Readonly<Record<string, string>> {
	const pattern = /\/\/\/\s*<reference\s+lib="([^"]+)"\s*\/>/gi
	const visited = new Set<string>()
	const queue = [...roots]
	const closure: Record<string, string> = {}
	for (; queue.length > 0;) {
		const current = queue.pop()
		if (current === undefined || visited.has(current)) continue
		visited.add(current)
		const text = files[current]
		if (text === undefined) continue
		closure[current] = text
		pattern.lastIndex = 0
		for (const match of text.matchAll(pattern)) {
			const name = match[1]
			if (name === undefined) continue
			const target = `lib.${name.toLowerCase()}.d.ts`
			if (!visited.has(target)) queue.push(target)
		}
	}
	return Object.freeze(closure)
}

/**
 * Computes the `probe-browser:` proof token a browser verdict carries, or `undefined` when unproven.
 *
 * @param verdict - The browser verdict to inspect
 * @param stage - The browser stage the control declared it must fail at
 * @returns The `probe-browser:` token when every proof condition holds; otherwise `undefined`
 *
 * @example
 * ```ts
 * computeBrowserReceipt(proven, 'type')?.startsWith('probe-browser:') // true
 * ```
 */
export function computeBrowserReceipt(
	verdict: BrowserVerdict,
	stage: BrowserStage,
): string | undefined {
	const ran = BROWSER_PROBE_STAGES.every(
		(name) =>
			verdict.case.filter((result) => result.stage === name).length === 1 &&
			verdict.control.filter((result) => result.stage === name).length === 1,
	)
	const clean = verdict.case.every((result) => result.issues.length === 0)
	const declared = verdict.control.find((result) => result.stage === stage)
	const broke = declared?.issues.some((issue) => issue.origin === 'claimant') ?? false
	const faulted =
		verdict.case.some((result) => result.issues.some((issue) => issue.origin === 'instrument')) ||
		verdict.control.some((result) => result.issues.some((issue) => issue.origin === 'instrument'))
	const stayed = verdict.control.every(
		(result) =>
			result.stage === stage || result.issues.every((issue) => issue.origin !== 'claimant'),
	)
	if (!ran || !clean || !broke || faulted || !stayed) return undefined
	return [
		BROWSER_RECEIPT_PREFIX,
		verdict.digest,
		stage,
		`typescript@${verdict.toolchain.typescript}`,
		`${verdict.project.path}@${verdict.project.digest}`,
	].join(RECEIPT_SEPARATOR)
}

/**
 * Renders the closing receipt line of a browser verdict.
 *
 * @param verdict - The browser verdict whose `receipt` decides the line
 * @returns `receipt <token>` when present, or `no receipt`
 *
 * @example
 * ```ts
 * formatBrowserProof(disproven) // 'no receipt'
 * ```
 */
export function formatBrowserProof(verdict: BrowserVerdict): string {
	return verdict.receipt === undefined ? 'no receipt' : `receipt ${verdict.receipt}`
}

/**
 * Renders the compact receipt summary for a browser verdict.
 *
 * @param verdict - The browser verdict to render
 * @returns The identity, claim, optional reason, and closing receipt lines
 *
 * @example
 * ```ts
 * formatBrowserReceipt(disproven).split('\n')[0]?.startsWith('probe-browser ') // true
 * ```
 */
export function formatBrowserReceipt(verdict: BrowserVerdict): string {
	const reason = verdict.reason === undefined ? [] : [`reason ${verdict.reason}`]
	return [
		`${BROWSER_RECEIPT_PREFIX} ${verdict.id} (${verdict.elapsed} ms)`,
		`claim ${verdict.digest}`,
		...reason,
		formatBrowserProof(verdict),
	].join('\n')
}

/**
 * Renders a complete browser verdict as readable multi-line text.
 *
 * @param verdict - The browser verdict to render
 * @returns The header, stage outcomes for case and control, and closing receipt line
 *
 * @example
 * ```ts
 * formatBrowserVerdict(verdict).includes('toolchain typescript') // true
 * ```
 */
export function formatBrowserVerdict(verdict: BrowserVerdict): string {
	const tools = `toolchain typescript ${verdict.toolchain.typescript}`
	const project = `project ${verdict.project.path} ${verdict.project.digest}`
	const reason = verdict.reason === undefined ? [] : [`reason ${verdict.reason}`]
	return [
		`${BROWSER_RECEIPT_PREFIX} ${verdict.id} (${verdict.elapsed} ms)`,
		`claim ${verdict.digest}`,
		tools,
		project,
		...reason,
		...verdict.case.map((result) => `case ${formatStageResult(result)}`),
		...verdict.control.map((result) => `control ${formatStageResult(result)}`),
		formatBrowserProof(verdict),
	].join('\n')
}
