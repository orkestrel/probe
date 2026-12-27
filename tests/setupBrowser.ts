import type { Draft } from '@src/core'
import type { BrowserClaim } from '@src/browser'
import { isRecord, isString } from '@orkestrel/contract'
import { commands } from 'vitest/browser'

/** Holds the loopback URLs supplied by `configs/commands.ts` for browser probe tests. */
export interface CompilerFixture {
	readonly origin: string
	readonly compilerUrl: string
	readonly libraryUrl: string
	readonly absentUrl: string
}

/**
 * Starts (or reuses) the loopback TypeScript 6 compiler server from `configs/commands.ts`.
 *
 * @returns The served compiler, library JSON map, and guaranteed 404 URLs
 *
 * @example
 * ```ts
 * const fixture = await acquireCompilerFixture()
 * fixture.compilerUrl.endsWith('/typescript.js') // true
 * ```
 */
export async function acquireCompilerFixture(): Promise<CompilerFixture> {
	const serve: unknown = Reflect.get(commands, 'serveCompiler')
	if (typeof serve !== 'function') {
		throw new Error('Vitest browser command serveCompiler is not registered')
	}
	const raw: unknown = await Reflect.apply(serve, commands, [])
	if (
		!isRecord(raw) ||
		!isString(raw.origin) ||
		!isString(raw.compilerUrl) ||
		!isString(raw.libraryUrl) ||
		!isString(raw.absentUrl)
	) {
		throw new Error('Vitest browser command serveCompiler returned an invalid fixture record')
	}
	return {
		origin: raw.origin,
		compilerUrl: raw.compilerUrl,
		libraryUrl: raw.libraryUrl,
		absentUrl: raw.absentUrl,
	}
}

/**
 * Builds a clean TypeScript draft for browser probe tests.
 *
 * @returns A draft that compiles with zero diagnostics under `es2022`
 *
 * @example
 * ```ts
 * createCleanBrowserDraft().path // 'src/greeting.ts'
 * ```
 */
export function createCleanBrowserDraft(): Draft {
	return {
		path: 'src/greeting.ts',
		text: "export const GREETING: string = 'hello'\n",
	}
}

/**
 * Builds a type-broken TypeScript draft for browser probe negative controls.
 *
 * @returns A draft with a string assigned to a number binding
 *
 * @example
 * ```ts
 * createBrokenBrowserDraft().path // 'src/greeting.ts'
 * ```
 */
export function createBrokenBrowserDraft(): Draft {
	return {
		path: 'src/greeting.ts',
		text: "export const GREETING: number = 'hello'\n",
	}
}

/**
 * Builds a valid falsifiable browser claim with a clean case and a broken control.
 *
 * @returns A browser claim expected to earn a `probe-browser:` receipt
 *
 * @example
 * ```ts
 * createValidBrowserClaim().control.stage // 'type'
 * ```
 */
export function createValidBrowserClaim(): BrowserClaim {
	return {
		case: { files: [createCleanBrowserDraft()] },
		control: {
			files: [createBrokenBrowserDraft()],
			stage: 'type',
			reason: 'a string assigned to a number binding must fail typecheck',
		},
	}
}
