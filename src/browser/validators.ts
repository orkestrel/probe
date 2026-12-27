import type { Guard } from '@orkestrel/contract'
import type {
	BrowserCase,
	BrowserClaim,
	BrowserControl,
	BrowserStage,
	BrowserToolchain,
	BrowserVerdict,
} from './types.js'
import {
	arrayOf,
	isNonEmptyString,
	isNumber,
	isString,
	literalOf,
	recordOf,
} from '@orkestrel/contract'
import { isDraft, isProject, isStageResult } from '@src/core'
import { BROWSER_PROBE_STAGES } from './constants.js'

/**
 * Checks whether a value names a browser stage.
 *
 * @param value - The value to check
 * @returns True if the value is a browser stage name; false otherwise
 *
 * @example
 * ```ts
 * isBrowserStage('type') // true
 * isBrowserStage('lint') // false
 * ```
 */
export const isBrowserStage: Guard<BrowserStage> = literalOf(BROWSER_PROBE_STAGES)

/**
 * Checks whether a value names the browser compiler toolchain.
 *
 * @param value - The value to check
 * @returns True if the value is a browser toolchain record; false otherwise
 *
 * @example
 * ```ts
 * isBrowserToolchain({ typescript: '6.0.3' }) // true
 * isBrowserToolchain({}) // false
 * ```
 */
export const isBrowserToolchain: Guard<BrowserToolchain> = recordOf({
	typescript: isString,
})

/**
 * Checks whether a value carries a browser case's candidate drafts.
 *
 * @param value - The value to check
 * @returns True if the value is a browser case; false otherwise
 *
 * @example
 * ```ts
 * isBrowserCase({ files: [{ path: 'src/index.ts', text: 'export const X = 1\n' }] }) // true
 * ```
 */
export const isBrowserCase: Guard<BrowserCase> = recordOf({
	files: arrayOf(isDraft),
})

/**
 * Checks whether a value carries a browser control's drafts, stage, and reason.
 *
 * @param value - The value to check
 * @returns True if the value is a browser control; false otherwise
 *
 * @example
 * ```ts
 * isBrowserControl({ files: [], stage: 'type', reason: 'must fail' }) // true
 * ```
 */
export const isBrowserControl: Guard<BrowserControl> = recordOf({
	files: arrayOf(isDraft),
	stage: isBrowserStage,
	reason: isNonEmptyString,
})

/**
 * Checks whether a value carries a browser claim's case and control.
 *
 * @param value - The value to check
 * @returns True if the value is a browser claim; false otherwise
 *
 * @example
 * ```ts
 * isBrowserClaim({ case: { files: [] }, control: { files: [], stage: 'type', reason: 'fails' } }) // true
 * ```
 */
export const isBrowserClaim: Guard<BrowserClaim> = recordOf({
	case: isBrowserCase,
	control: isBrowserControl,
})

/**
 * Checks whether a value carries a complete browser verdict.
 *
 * @param value - The value to check
 * @returns True if the value is a browser verdict; false otherwise
 *
 * @example
 * ```ts
 * const basis = { id: '1', digest: 'abc', toolchain: { typescript: '6.0.3' }, project: { path: 'es2022', digest: 'def' }, elapsed: 10 }
 * isBrowserVerdict({ ...basis, case: [], control: [] }) // true
 * ```
 */
export const isBrowserVerdict: Guard<BrowserVerdict> = recordOf(
	{
		id: isString,
		digest: isString,
		toolchain: isBrowserToolchain,
		project: isProject,
		reason: isNonEmptyString,
		case: arrayOf(isStageResult),
		control: arrayOf(isStageResult),
		elapsed: isNumber,
		receipt: isString,
	},
	['reason', 'receipt'],
)
