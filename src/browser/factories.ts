import type { BrowserProbeInterface, BrowserProbeOptions } from './types.js'
import { BrowserProbe } from './BrowserProbe.js'

/**
 * Creates a browser probe backed by one dedicated classic Web Worker running TypeScript `6.x`.
 *
 * @param options - Compiler, library, optional baseline drafts, worker script URL, and bounds
 * @returns The browser probe interface
 *
 * @example
 * ```ts
 * const probe = createBrowserProbe({
 * 	compiler: { url: '/vendor/typescript.js' },
 * 	library: { url: '/vendor/ts-libs-es2022.json' },
 * })
 * await probe.destroy()
 * ```
 */
export function createBrowserProbe(options: BrowserProbeOptions): BrowserProbeInterface {
	return new BrowserProbe(options)
}
