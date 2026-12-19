import type { TLACase } from '@orkestrel/test'
import * as tla from 'tla'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
	appendMatrixConflict,
	buildMatrixSubjects,
	collectMatrixOwed,
	dropMatrixRow,
	parseMatrix,
	renderMatrixFindings,
	renderTLAFindings,
	replaceMatrixOutcome,
	replaceMatrixWhy,
	scanMatrix,
	scanMatrixCases,
	scanMatrixIdle,
	scanMatrixSilent,
	scanMatrixSpoken,
	scanMatrixTransitions,
	scanMatrixUnlisted,
} from '@orkestrel/test'
import {
	listMatrices,
	listTLASpecs,
	readMatrices,
	readMatrix,
	readTLASpec,
	scanTLA,
	scanTLACitations,
} from '@orkestrel/test/server'
import { describe, expect, it } from 'vitest'
import { PROBE_RECEIPT_BOOLEANS, WORKSPACE_ROOT, observeReceiptCases } from './setup.js'
import {
	PROBE_REFUSAL_CODES,
	PROBE_REFUSAL_PARENTS,
	PROBE_STAGE_EVENTS,
	PROBE_STAGE_STATES,
	PROBE_TLA_CASES,
	PROBE_TLA_DIRECTORY,
	observeLifecycleCases,
	observeRefusalCases,
} from './setupServer.js'

const ROOT = fileURLToPath(WORKSPACE_ROOT)
const MATRICES = resolve(ROOT, 'tests/fixtures/matrices')

describe('decision and transition matrices', () => {
	it('discovers all declared matrix scopes without structural or owed findings', () => {
		expect(listMatrices(MATRICES)).toStrictEqual(['lifecycle', 'receipt', 'refusal'])
		const matrices = readMatrices(MATRICES)
		expect(matrices).toHaveLength(3)
		for (const matrix of matrices) {
			expect(renderMatrixFindings(scanMatrix(matrix))).toBe('')
		}
		expect(collectMatrixOwed(matrices)).toStrictEqual([])
	})

	it('proves the receipt matrix against computeReceipt and planted negative controls', () => {
		const matrix = readMatrix(MATRICES, 'receipt')
		const cases = observeReceiptCases()
		const subjects = cases.map((entry) => entry.subject)

		expect(renderMatrixFindings(scanMatrix(matrix))).toBe('')
		expect(renderMatrixFindings(scanMatrixCases(matrix, cases, 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(matrix, subjects, 'minted', 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixIdle(matrix, subjects, 'today'))).toBe('')
		for (const column of ['ran', 'clean', 'faulted', 'broke', 'stayed'] as const) {
			expect(renderMatrixFindings(scanMatrixUnlisted(matrix, column, PROBE_RECEIPT_BOOLEANS))).toBe(
				'',
			)
		}
		expect(
			renderMatrixFindings(
				scanMatrixSpoken(matrix, [
					[/\bran\b/iu, ['ran']],
					[/\bclean\b/iu, ['clean']],
					[/\bfaulted\b/iu, ['faulted']],
					[/\bbroke\b/iu, ['broke']],
					[/\bstayed\b/iu, ['stayed']],
				]),
			),
		).toBe('')

		// Planted negative controls
		expect(
			scanMatrixSilent(dropMatrixRow(matrix, 'receipt-1'), subjects, 'minted', 'today').length,
		).toBeGreaterThan(0)
		expect(
			scanMatrix(appendMatrixConflict(matrix, 'receipt-1', 'minted', 'no')).length,
		).toBeGreaterThan(0)
		expect(
			scanMatrixCases(replaceMatrixOutcome(matrix, 'receipt-1', 'minted', 'no'), cases, 'today')
				.length,
		).toBeGreaterThan(0)
		expect(
			scanMatrixSpoken(replaceMatrixWhy(matrix, 'receipt-2', 'Refuses when clean fails.'), [
				[/\bclean\b/iu, ['clean']],
			]).length,
		).toBeGreaterThan(0)
	})

	it('proves the refusal matrix against isRefusedName and planted negative controls', () => {
		const matrix = readMatrix(MATRICES, 'refusal')
		const cases = observeRefusalCases()
		const subjects = cases.map((entry) => entry.subject)

		expect(renderMatrixFindings(scanMatrix(matrix))).toBe('')
		expect(renderMatrixFindings(scanMatrixCases(matrix, cases, 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(matrix, subjects, 'refused', 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixIdle(matrix, subjects, 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixUnlisted(matrix, 'code', PROBE_REFUSAL_CODES))).toBe('')
		expect(renderMatrixFindings(scanMatrixUnlisted(matrix, 'nul', [true, false]))).toBe('')
		expect(renderMatrixFindings(scanMatrixUnlisted(matrix, 'parent', PROBE_REFUSAL_PARENTS))).toBe(
			'',
		)
		expect(
			renderMatrixFindings(
				scanMatrixSpoken(matrix, [
					[/\bcode\b/iu, ['code']],
					[/\bnul\b/iu, ['nul']],
					[/\bparent\b/iu, ['parent']],
				]),
			),
		).toBe('')

		// Planted negative controls
		expect(
			scanMatrixSilent(dropMatrixRow(matrix, 'refusal-1'), subjects, 'refused', 'today').length,
		).toBeGreaterThan(0)
		expect(
			scanMatrix(appendMatrixConflict(matrix, 'refusal-1', 'refused', 'no')).length,
		).toBeGreaterThan(0)
		expect(
			scanMatrixCases(replaceMatrixOutcome(matrix, 'refusal-1', 'refused', 'no'), cases, 'today')
				.length,
		).toBeGreaterThan(0)
		expect(
			scanMatrixSpoken(replaceMatrixWhy(matrix, 'refusal-6', 'Rejects when parent is absent.'), [
				[/\bparent\b/iu, ['parent']],
			]).length,
		).toBeGreaterThan(0)
	})

	it('proves the lifecycle transition matrix against live LintStage instances and planted faults', async () => {
		const matrix = readMatrix(MATRICES, 'lifecycle')
		const allCells = buildMatrixSubjects({
			from: PROBE_STAGE_STATES,
			event: PROBE_STAGE_EVENTS,
		})
		const transitionOptions = {
			states: PROBE_STAGE_STATES,
			events: PROBE_STAGE_EVENTS,
			initial: ['idle'],
			terminal: ['destroyed'],
		} as const

		expect(renderMatrixFindings(scanMatrix(matrix))).toBe('')
		expect(renderMatrixFindings(scanMatrixTransitions(matrix, transitionOptions))).toBe('')
		expect(renderMatrixFindings(scanMatrixUnlisted(matrix, 'from', PROBE_STAGE_STATES))).toBe('')
		expect(renderMatrixFindings(scanMatrixUnlisted(matrix, 'event', PROBE_STAGE_EVENTS))).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(matrix, allCells, 'to', 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixSilent(matrix, allCells, 'result', 'today'))).toBe('')
		expect(renderMatrixFindings(scanMatrixIdle(matrix, allCells, 'today'))).toBe('')
		expect(
			renderMatrixFindings(
				scanMatrixSpoken(matrix, [
					[/\bidle\b|\bwarming\b|\bready\b|\bfailed\b|\bdestroyed\b/iu, ['from']],
					[/\bstart\b|\bsettle\b|\bfail\b|\binspect\b|\bdestroy\b/iu, ['event']],
				]),
			),
		).toBe('')

		const driven = await observeLifecycleCases()
		expect(driven.length).toBeGreaterThanOrEqual(15)
		expect(renderMatrixFindings(scanMatrixCases(matrix, driven, 'today'))).toBe('')

		// Planted negative controls
		expect(
			scanMatrixTransitions(dropMatrixRow(matrix, 'lifecycle-8'), transitionOptions).length,
		).toBeGreaterThan(0)
		expect(
			scanMatrixTransitions(
				replaceMatrixOutcome(matrix, 'lifecycle-21', 'to', 'idle'),
				transitionOptions,
			).length,
		).toBeGreaterThan(0)
		expect(
			scanMatrix(appendMatrixConflict(matrix, 'lifecycle-1', 'to', 'ready')).length,
		).toBeGreaterThan(0)
		expect(
			scanMatrixUnlisted(matrix, 'from', [...PROBE_STAGE_STATES, 'unknown']).length,
		).toBeGreaterThan(0)
		expect(parseMatrix('lifecycle', '# Empty\n').findings.length).toBeGreaterThan(0)
	}, 30_000)
})

describe('TLA-ts concurrency models', () => {
	it('lists every tracked TLA-ts specification 1:1 with PROBE_TLA_CASES', () => {
		const names = PROBE_TLA_CASES.map((entry: TLACase) => entry.name)
		expect(listTLASpecs(PROBE_TLA_DIRECTORY)).toStrictEqual(
			names.toSorted((left, right) => left.localeCompare(right, 'en')),
		)
	})

	it.for(PROBE_TLA_CASES)(
		'verifies $name TLA-ts model and negative controls',
		{ timeout: 60_000 },
		async (entry) => {
			const source = readTLASpec(PROBE_TLA_DIRECTORY, entry.name)
			expect(renderTLAFindings(scanTLACitations(ROOT, entry, source))).toBe('')
			const result = await scanTLA(tla, entry, source)
			expect(renderTLAFindings(result.findings)).toBe('')
			expect(result.distinct).toBeGreaterThan(0)
			expect(result.tier).toBe('native')
		},
	)
})
