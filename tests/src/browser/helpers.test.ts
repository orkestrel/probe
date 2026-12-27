import type { BrowserVerdict } from '@src/browser'
import { compileGuard, compileSchema } from '@orkestrel/contract'
import {
	BROWSER_CASE_SHAPE,
	BROWSER_CLAIM_SHAPE,
	BROWSER_CONTROL_SHAPE,
	BROWSER_PROBE_DEADLINE,
	BROWSER_PROBE_LIBS,
	BROWSER_PROBE_STAGES,
	BROWSER_PROBE_WARM,
	BROWSER_PROGRAM_GENERATIONS,
	BROWSER_PROJECT_PATH,
	BROWSER_RECEIPT_PREFIX,
	BROWSER_WORKER_SOURCE,
	collectLibraryClosure,
	computeBrowserDigest,
	computeBrowserReceipt,
	formatBrowserProof,
	formatBrowserReceipt,
	formatBrowserVerdict,
	isBrowserCase,
	isBrowserClaim,
	isBrowserControl,
	isBrowserStage,
	isBrowserToolchain,
	isBrowserVerdict,
	normalizeBrowserPath,
	normalizeBrowserValue,
} from '@src/browser'
import { describe, expect, it } from 'vitest'

describe('browser helpers, guards, and shapes', () => {
	it('exposes the ratified browser constants', () => {
		expect(BROWSER_PROBE_STAGES).toStrictEqual(['type'])
		expect(BROWSER_RECEIPT_PREFIX).toBe('probe-browser')
		expect(BROWSER_PROBE_LIBS).toStrictEqual(['lib.es2022.d.ts'])
		expect(BROWSER_PROJECT_PATH).toBe('es2022')
		expect(BROWSER_PROBE_DEADLINE).toBe(10_000)
		expect(BROWSER_PROBE_WARM).toBe(30_000)
		expect(BROWSER_PROGRAM_GENERATIONS).toBe(64)
		expect(BROWSER_WORKER_SOURCE).toContain("addEventListener('message'")
	})

	it('normalizes relative paths and canonical values deterministically', async () => {
		expect(normalizeBrowserPath('.\\src\\core\\..\\index.ts')).toBe('src/index.ts')
		expect(normalizeBrowserPath('a/./b/../c.ts')).toBe('a/c.ts')
		expect(normalizeBrowserValue({ b: 1, a: { d: 4, c: 3 } })).toStrictEqual({
			a: { c: 3, d: 4 },
			b: 1,
		})
		const first = await computeBrowserDigest({ b: 1, a: 2 })
		const second = await computeBrowserDigest({ a: 2, b: 1 })
		expect(first).toBe(second)
		expect(first).toMatch(/^[0-9a-f]{32}$/)
	})

	it('collects only the reachable reference lib closure', () => {
		const closure = collectLibraryClosure({
			'lib.es2022.d.ts': '/// <reference lib="es2022.array" />\n',
			'lib.es2022.array.d.ts': 'interface Array<T> {}\n',
			'lib.dom.d.ts': 'declare const document: unknown\n',
		})
		expect(Object.keys(closure).sort()).toStrictEqual(['lib.es2022.array.d.ts', 'lib.es2022.d.ts'])
	})

	it('mints and formats probe-browser receipts only when proven', () => {
		const issue = {
			origin: 'claimant' as const,
			path: 'src/greeting.ts',
			message: "Type 'string' is not assignable to type 'number'.",
			range: { start: { line: 0, character: 13 }, end: { line: 0, character: 21 } },
		}
		const base: BrowserVerdict = {
			id: 'call-1',
			digest: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
			toolchain: { typescript: '6.0.3' },
			project: { path: 'es2022', digest: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' },
			reason: 'string cannot assign to number',
			case: [{ stage: 'type', elapsed: 12, issues: [] }],
			control: [{ stage: 'type', elapsed: 10, issues: [issue] }],
			elapsed: 22,
		}
		const token = computeBrowserReceipt(base, 'type')
		expect(token).toBe(
			'probe-browser:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa:type:typescript@6.0.3:es2022@bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
		)
		const proven: BrowserVerdict = token === undefined ? base : { ...base, receipt: token }
		expect(formatBrowserProof(proven)).toBe(`receipt ${String(token)}`)
		expect(formatBrowserProof(base)).toBe('no receipt')
		expect(formatBrowserReceipt(proven)).toContain('probe-browser call-1 (22 ms)')
		expect(formatBrowserVerdict(proven)).toContain('toolchain typescript 6.0.3')
		expect(
			computeBrowserReceipt(
				{ ...base, case: [{ stage: 'type', elapsed: 10, issues: [issue] }] },
				'type',
			),
		).toBeUndefined()
		expect(
			computeBrowserReceipt(
				{ ...base, control: [{ stage: 'type', elapsed: 10, issues: [] }] },
				'type',
			),
		).toBeUndefined()
		expect(
			computeBrowserReceipt(
				{
					...base,
					control: [{ stage: 'type', elapsed: 10, issues: [{ ...issue, origin: 'instrument' }] }],
				},
				'type',
			),
		).toBeUndefined()
	})

	it('validates browser records and compiled wire shapes', () => {
		const validCase = { files: [{ path: 'src/index.ts', text: 'export const X = 1\n' }] }
		const validControl = { ...validCase, stage: 'type' as const, reason: 'must fail' }
		const validClaim = { case: validCase, control: validControl }
		const validVerdict: BrowserVerdict = {
			id: '1',
			digest: 'a',
			toolchain: { typescript: '6.0.3' },
			project: { path: 'es2022', digest: 'b' },
			case: [{ stage: 'type', elapsed: 1, issues: [] }],
			control: [{ stage: 'type', elapsed: 1, issues: [] }],
			elapsed: 2,
		}
		expect(isBrowserStage('type')).toBe(true)
		expect(isBrowserStage('lint')).toBe(false)
		expect(isBrowserToolchain({ typescript: '6.0.3' })).toBe(true)
		expect(isBrowserToolchain({})).toBe(false)
		expect(isBrowserCase(validCase)).toBe(true)
		expect(isBrowserControl(validControl)).toBe(true)
		expect(isBrowserClaim(validClaim)).toBe(true)
		expect(isBrowserVerdict(validVerdict)).toBe(true)
		expect(compileGuard(BROWSER_CASE_SHAPE)(validCase)).toBe(true)
		expect(compileGuard(BROWSER_CONTROL_SHAPE)(validControl)).toBe(true)
		expect(compileGuard(BROWSER_CLAIM_SHAPE)(validClaim)).toBe(true)
		expect(compileSchema(BROWSER_CLAIM_SHAPE).type).toBe('object')
	})
})
