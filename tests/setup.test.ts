import { ProbeError } from '@src/core'
import { describe, expect, it } from 'vitest'
import {
	PROBE_EXAMPLE_ISSUE,
	ProbeObservation,
	WORKSPACE_ROOT,
	buildControl,
	buildReceiptVerdict,
	describeFailure,
	findBareErrors,
	observeReceiptCases,
	stripComments,
	varyDraft,
} from './setup.js'

describe('test setup', () => {
	it('resolves the workspace root above the tests directory', () => {
		expect(WORKSPACE_ROOT.href).toBe(new URL('../', import.meta.url).href)
	})

	it('stores and updates the latest observed value in ProbeObservation', () => {
		const observation = new ProbeObservation('initial')
		expect(observation.value).toBe('initial')
		observation.value = 'updated'
		expect(observation.value).toBe('updated')
	})

	it('builds every stage result with issues assigned to the selected stage', () => {
		const results = buildControl('lint', [PROBE_EXAMPLE_ISSUE])
		expect(results).toStrictEqual([
			{ stage: 'type', elapsed: 1, issues: [] },
			{ stage: 'lint', elapsed: 1, issues: [PROBE_EXAMPLE_ISSUE] },
			{ stage: 'runtime', elapsed: 1, issues: [] },
		])
	})

	it('strips block and line comments without removing code lines', () => {
		const source = [
			'/* block comment',
			' * throw new Error("ignored")',
			' */',
			'// throw new Error("ignored")',
			'export const VALUE = 1',
		].join('\n')
		expect(stripComments(source)).toBe('\nexport const VALUE = 1')
	})

	it('flags bare Error constructions and exempts sanctioned handshake MCPError factories', () => {
		expect(findBareErrors("throw new Error('bad')", 'src/server/other.ts')).toStrictEqual([
			'src/server/other.ts Error',
		])
		expect(findBareErrors("throw new ProbeError('ok', opts)", 'src/server/other.ts')).toStrictEqual(
			[],
		)
		const sanctioned = [
			'export function createHandshakeError(error: ProbeError): MCPError {',
			'\treturn new MCPError(-32000, error.message)',
			'}',
		].join('\n')
		expect(findBareErrors(sanctioned, '../../../src/server/errors.ts')).toStrictEqual([])
		expect(
			findBareErrors("new MCPError(-32000, 'unsanctioned')", 'src/server/other.ts'),
		).toStrictEqual(['src/server/other.ts MCPError'])
	})

	it('describes ProbeError ownership and unclassified values', () => {
		const error = new ProbeError('refused', { origin: 'claimant', code: 'refused' })
		expect(describeFailure(error)).toBe('claimant/refused')
		expect(describeFailure(new Error('plain'))).toBe('unclassified Error: plain')
	})

	it('varies a draft by appending a deterministic comment line', () => {
		const varied = varyDraft({ path: 'src/core/a.ts', text: 'export const A = 1\n' })
		expect(varied).toStrictEqual({
			path: 'src/core/a.ts',
			text: 'export const A = 1\n// the control, one comment apart\n',
		})
	})

	it('builds real verdicts reflecting all five boolean receipt conditions', () => {
		const clean = buildReceiptVerdict(
			{ ran: true, clean: true, faulted: false, broke: true, stayed: true },
			'type',
		)
		expect(clean.case).toHaveLength(3)
		expect(clean.control.find((row) => row.stage === 'type')?.issues[0]?.origin).toBe('claimant')

		const incomplete = buildReceiptVerdict(
			{ ran: false, clean: false, faulted: true, broke: false, stayed: false },
			'type',
		)
		expect(incomplete.case).toHaveLength(2)
		expect(incomplete.case[0]?.issues[0]?.origin).toBe('workspace')
		expect(incomplete.control.find((row) => row.stage === 'type')?.issues[0]?.origin).toBe(
			'instrument',
		)
		expect(incomplete.control.find((row) => row.stage === 'lint')?.issues[0]?.origin).toBe(
			'claimant',
		)
	})

	it('observes computeReceipt across all 32 distinct boolean combinations', () => {
		const cases = observeReceiptCases()
		expect(cases).toHaveLength(32)
		expect(cases.filter((entry) => entry.observed['minted'] === 'yes')).toHaveLength(1)
		expect(cases.filter((entry) => entry.observed['minted'] === 'no')).toHaveLength(31)
	})
})
