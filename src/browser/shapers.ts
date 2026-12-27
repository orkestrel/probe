import { arrayShape, literalShape, objectShape, stringShape } from '@orkestrel/contract'
import { DRAFT_SHAPE } from '@src/core'
import { BROWSER_PROBE_STAGES } from './constants.js'

/**
 * Describes the candidate drafts a browser claim asserts about.
 *
 * @example
 * ```ts
 * compileGuard(BROWSER_CASE_SHAPE)({ files: [{ path: 'src/index.ts', text: '' }] }) // true
 * ```
 */
export const BROWSER_CASE_SHAPE = objectShape(
	{
		files: arrayShape(DRAFT_SHAPE, { description: 'The candidate drafts checked together.' }),
	},
	{ description: 'The candidate drafts a browser claim asserts about.' },
)

/**
 * Describes a browser negative control: candidate drafts plus where and why they must break.
 *
 * @example
 * ```ts
 * compileGuard(BROWSER_CONTROL_SHAPE)({ files: [], stage: 'type', reason: 'must fail' }) // true
 * ```
 */
export const BROWSER_CONTROL_SHAPE = objectShape(
	{
		...BROWSER_CASE_SHAPE.properties,
		stage: literalShape(BROWSER_PROBE_STAGES, {
			description: 'The browser stage this control must fail at.',
		}),
		reason: stringShape({ min: 1, description: 'Why the control fails at that stage.' }),
	},
	{ description: 'A browser case that must fail, naming the stage and why.' },
)

/**
 * Describes one browser claim: the candidate case and the negative control that must break.
 *
 * @example
 * ```ts
 * compileGuard(BROWSER_CLAIM_SHAPE)({ case: { files: [] }, control: { files: [], stage: 'type', reason: 'fails' } }) // true
 * ```
 */
export const BROWSER_CLAIM_SHAPE = objectShape(
	{
		case: BROWSER_CASE_SHAPE,
		control: BROWSER_CONTROL_SHAPE,
	},
	{ description: 'One browser claim: the case and the negative control that must break.' },
)
