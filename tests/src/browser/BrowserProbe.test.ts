import { isRecord, isString } from '@orkestrel/contract'
import { isProbeError, RECEIPT_SEPARATOR } from '@src/core'
import { BROWSER_RECEIPT_PREFIX, BrowserProbe, createBrowserProbe } from '@src/browser'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
	acquireCompilerFixture,
	createBrokenBrowserDraft,
	createCleanBrowserDraft,
	createValidBrowserClaim,
} from '../../setupBrowser.js'

describe('BrowserProbe', () => {
	it('validates constructor options strictly', () => {
		expect(() =>
			createBrowserProbe({
				compiler: {},
				library: { files: { 'lib.es2022.d.ts': '' } },
			}),
		).toThrow('Supply either compiler.url or compiler.source')
		expect(() =>
			createBrowserProbe({
				compiler: { url: 'https://example.test/ts.js', source: 'export {}' },
				library: { files: { 'lib.es2022.d.ts': '' } },
			}),
		).toThrow('Supply either compiler.url or compiler.source')
		expect(() =>
			createBrowserProbe({
				compiler: { source: 'globalThis.ts = {}' },
				library: {},
			}),
		).toThrow('Supply either library.url or library.files')
		expect(() =>
			createBrowserProbe({
				compiler: { source: 'globalThis.ts = {}' },
				library: { files: { 'lib.es2022.d.ts': '' }, roots: [] },
			}),
		).toThrow('library.roots must list at least one non-empty .d.ts name')
		expect(() =>
			createBrowserProbe({
				compiler: { source: 'globalThis.ts = {}' },
				library: { files: { 'lib.es2022.d.ts': '' } },
				files: [{ path: '../escape.ts', text: 'export const X = 1\n' }],
			}),
		).toThrow('contained relative path')
		expect(() =>
			createBrowserProbe({
				compiler: { source: 'globalThis.ts = {}' },
				library: { files: { 'lib.es2022.d.ts': '' } },
				files: [
					{ path: 'src/a.ts', text: 'export const A = 1\n' },
					{ path: './src/a.ts', text: 'export const A = 2\n' },
				],
			}),
		).toThrow('Duplicate draft path')
	})

	it(
		'arms once, inspects clean and broken drafts, resolves relative imports, and excludes DOM',
		{ timeout: 60_000 },
		async () => {
			const fixture = await acquireCompilerFixture()
			const events: string[] = []
			const probe = new BrowserProbe({
				compiler: { url: fixture.compilerUrl },
				library: { url: fixture.libraryUrl },
				files: [{ path: 'src/helper.ts', text: 'export const FACTOR: number = 2\n' }],
				on: {
					arm: () => {
						events.push('arm')
					},
					inspect: () => {
						events.push('inspect')
					},
				},
			})
			onTestFinished(() => probe.destroy())
			expect(probe.toolchain).toBeUndefined()
			expect(probe.project).toBeUndefined()

			await probe.start()
			await probe.start()
			expect(events).toStrictEqual(['arm'])
			expect(probe.toolchain?.typescript.startsWith('6.')).toBe(true)
			expect(probe.project?.path).toBe('es2022')
			expect(probe.project?.digest).toMatch(/^[0-9a-f]{32}$/)

			const clean = await probe.inspect([
				{
					path: 'src/useHelper.ts',
					text: "import { FACTOR } from './helper.js'\nexport const DOUBLE: number = FACTOR * 2\n",
				},
			])
			expect(clean.stage).toBe('type')
			expect(clean.issues).toStrictEqual([])

			const broken = await probe.inspect([createBrokenBrowserDraft()])
			expect(broken.issues.length).toBeGreaterThan(0)
			const first = broken.issues[0]
			expect(first?.origin).toBe('claimant')
			expect(first?.path).toBe('src/greeting.ts')
			expect(first?.message.includes('/workspace/')).toBe(false)
			expect(first?.range?.start.line).toBe(0)

			const domCheck = await probe.inspect([
				{ path: 'src/dom.ts', text: 'export const DOC = document\n' },
			])
			expect(domCheck.issues.length).toBeGreaterThan(0)

			const shadowed = await probe.inspect([
				{ path: 'src/helper.ts', text: "export const FACTOR: string = 'two'\n" },
				{
					path: 'src/useHelper.ts',
					text: "import { FACTOR } from './helper.js'\nexport const DOUBLE: number = FACTOR * 2\n",
				},
			])
			expect(shadowed.issues.length).toBeGreaterThan(0)

			const afterShadow = await probe.inspect([
				{
					path: 'src/useHelper.ts',
					text: "import { FACTOR } from './helper.js'\nexport const DOUBLE: number = FACTOR * 2\n",
				},
			])
			expect(afterShadow.issues).toStrictEqual([])
			expect(events.filter((name) => name === 'inspect').length).toBe(5)
		},
	)

	it(
		'proves valid claims, refuses identical controls, and rejects disproven claims',
		{ timeout: 60_000 },
		async () => {
			const fixture = await acquireCompilerFixture()
			const proved: string[] = []
			const probe = createBrowserProbe({
				compiler: { url: fixture.compilerUrl },
				library: { url: fixture.libraryUrl },
				on: {
					prove: (verdict) => {
						proved.push(verdict.id)
					},
				},
			})
			onTestFinished(() => probe.destroy())

			const claim = createValidBrowserClaim()
			const verdict = await probe.prove(claim)
			expect(proved).toStrictEqual([verdict.id])
			expect(verdict.receipt).toBeDefined()
			const parts = (verdict.receipt ?? '').split(RECEIPT_SEPARATOR)
			expect(parts[0]).toBe(BROWSER_RECEIPT_PREFIX)
			expect(parts[1]).toBe(verdict.digest)
			expect(parts[2]).toBe('type')
			expect(parts[3]).toBe(`typescript@${String(probe.toolchain?.typescript)}`)
			expect(parts.slice(4).join(RECEIPT_SEPARATOR)).toBe(`es2022@${String(probe.project?.digest)}`)

			const reworded = await probe.prove({
				...claim,
				control: { ...claim.control, reason: 'different explanation' },
			})
			expect(reworded.digest).not.toBe(verdict.digest)

			const disproven = await probe.prove({
				case: { files: [createCleanBrowserDraft()] },
				control: {
					files: [{ path: 'src/greeting.ts', text: "export const GREETING: string = 'other'\n" }],
					stage: 'type',
					reason: 'control mistakenly stays clean',
				},
			})
			expect(disproven.receipt).toBeUndefined()

			const identicalError = await probe
				.prove({
					case: { files: [createCleanBrowserDraft()] },
					control: {
						files: [createCleanBrowserDraft()],
						stage: 'type',
						reason: 'identical draft cannot falsify',
					},
				})
				.catch((error: unknown) => error)
			expect(isProbeError(identicalError) && identicalError.code === 'refused').toBe(true)
		},
	)

	it('supports preloaded compiler source and library files', { timeout: 60_000 }, async () => {
		const fixture = await acquireCompilerFixture()
		const scriptText = await (await fetch(fixture.compilerUrl)).text()
		const rawLibs: unknown = await (await fetch(fixture.libraryUrl)).json()
		if (!isRecord(rawLibs)) throw new Error('Expected library JSON object')
		const libs: Readonly<Record<string, string>> = Object.fromEntries(
			Object.entries(rawLibs).filter((entry): entry is [string, string] => isString(entry[1])),
		)
		const probe = createBrowserProbe({
			compiler: { source: scriptText },
			library: { files: libs },
		})
		onTestFinished(() => probe.destroy())
		const clean = await probe.inspect([createCleanBrowserDraft()])
		const broken = await probe.inspect([createBrokenBrowserDraft()])
		expect(clean.issues).toStrictEqual([])
		expect(broken.issues.length).toBeGreaterThan(0)
	})

	it(
		'surfaces 404 libraries, abort signals, and post-destroy refusals',
		{ timeout: 60_000 },
		async () => {
			const fixture = await acquireCompilerFixture()
			const missingProbe = createBrowserProbe({
				compiler: { url: fixture.compilerUrl },
				library: { url: fixture.absentUrl },
			})
			onTestFinished(() => missingProbe.destroy())
			const missingError = await missingProbe.start().catch((error: unknown) => error)
			expect(
				isProbeError(missingError) &&
					missingError.origin === 'workspace' &&
					missingError.code === 'missing',
			).toBe(true)

			const probe = createBrowserProbe({
				compiler: { url: fixture.compilerUrl },
				library: { url: fixture.libraryUrl },
			})
			const preAborted = AbortSignal.abort(new Error('already stopped'))
			const abortError = await probe
				.inspect([createCleanBrowserDraft()], { signal: preAborted })
				.catch((error: unknown) => error)
			expect(isProbeError(abortError) && abortError.code === 'refused').toBe(true)

			await probe.start()
			const queuedController = new AbortController()
			const first = probe.inspect([createCleanBrowserDraft()])
			const second = probe.inspect([createCleanBrowserDraft()], {
				signal: queuedController.signal,
			})
			queuedController.abort(new Error('queue wait ended'))
			const [firstOutcome, secondOutcome] = await Promise.allSettled([first, second])
			expect(firstOutcome.status).toBe('fulfilled')
			expect(secondOutcome.status).toBe('rejected')
			const healthy = await probe.inspect([createCleanBrowserDraft()])
			expect(healthy.issues).toStrictEqual([])

			await probe.destroy()
			await probe.destroy()
			const destroyedError = await probe.start().catch((err: unknown) => err)
			expect(isProbeError(destroyedError) && destroyedError.code === 'destroyed').toBe(true)
			const inspectAfter = await probe
				.inspect([createCleanBrowserDraft()])
				.catch((err: unknown) => err)
			expect(isProbeError(inspectAfter) && inspectAfter.code === 'destroyed').toBe(true)
			const proveAfter = await probe.prove(createValidBrowserClaim()).catch((err: unknown) => err)
			expect(isProbeError(proveAfter) && proveAfter.code === 'destroyed').toBe(true)
		},
	)
})
