import { utimesSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { PassThrough } from 'node:stream'
import { fileURLToPath } from 'node:url'
import { createTeardown, waitForCondition } from '@orkestrel/test'
import { createScratch, destroyScratch } from '@orkestrel/test/server'
import { executeSync } from '@orkestrel/process/server'
import { LintStage, Probe } from '@src/server'
import { describe, expect, it } from 'vitest'
import { WORKSPACE_ROOT } from './setup.js'
import {
	PROBE_LINT_FIXTURE,
	PROBE_TLA_CASES,
	PROBE_TLA_DIRECTORY,
	REFUSED_RUNTIME_TARGETS,
	buildClaim,
	buildProbeClaim,
	buildProbeFailureDrives,
	buildRecord,
	computeProbeBootBudget,
	computeSlowestStageResult,
	createHeavyDraft,
	createLintFixture,
	createLintWorkspace,
	createProbeErrorDriver,
	createTypeTerminationWorkspace,
	createProbeServerHost,
	createProbeServerInitialize,
	createProbeServerRequest,
	describeEnding,
	extractClaimLiteral,
	extractExportComment,
	extractInterfaceProperties,
	extractProbeSection,
	findProbePipeLimit,
	indexFrames,
	isProbeServerChild,
	killChildTree,
	killFixtureServer,
	observeLifecycleCases,
	observeRefusalCases,
	prepareTypeTermination,
	probeRefusedTargets,
	readAnswer,
	readChildEnding,
	readDirectoryNames,
	readDocumentedTimings,
	readFIFOGate,
	readFixtureServer,
	readFrames,
	readHostEnding,
	readInput,
	readInputRefusal,
	readPipeWrites,
	readProbeContent,
	readProbeTerminalFrame,
	readProbeTerminalFrames,
	readProveAnswer,
	readSignalEnding,
	readSignals,
	readStallPayload,
	releaseProbeGate,
	requireProbeBuild,
	restoreStandardInputFlow,
	setStandardInputFlow,
	createProbeChildEnvironment,
	spawnProbeServerHost,
	stopProbeChild,
	waitForFixtureServer,
	waitForProbeArmed,
	waitForProbeArming,
	waitForProbeBoot,
	waitForProbePhase,
	writeProbeFixture,
	writeProbeServerConstruction,
	writeProbeServerRefusal,
	writeProbeServerTarget,
} from './setupServer.js'

const ROOT = fileURLToPath(WORKSPACE_ROOT)
const BUILT_SERVER = resolve(ROOT, 'dist/src/server/index.js')

describe('server test setup', () => {
	it('creates a compiler fixture that reports its project and exits before a hold', () => {
		const scratch = createTypeTerminationWorkspace()
		try {
			const compiler = resolve(scratch.path, 'node_modules/typescript/bin/tsc.cjs')
			const configuration = executeSync(
				{ file: process.execPath, arguments: [compiler, '--showConfig'] },
				{ workspace: scratch.path },
			)
			expect(JSON.parse(configuration.stdout)).toStrictEqual({
				compilerOptions: {},
				files: ['src/value.ts'],
			})
			const checked = executeSync(
				{ file: process.execPath, arguments: [compiler, '--noEmit'] },
				{ workspace: scratch.path },
			)
			expect(checked.code).toBe(0)
			expect(scratch.has('compiler')).toBe(false)
		} finally {
			scratch.destroy()
		}
	})

	it('refuses missing and stale builds before accepting entries at or after the newest source', () => {
		const scratch = createScratch({
			files: {
				'src/older.ts': '',
				'src/nested/newer.ts': '',
				'dist/entry.js': '',
				'dist/server.js': '',
			},
		})
		try {
			const older = new Date('2020-01-01T00:00:00Z')
			const newer = new Date('2020-01-02T00:00:00Z')
			const latest = new Date('2020-01-03T00:00:00Z')
			const entry = resolve(scratch.path, 'dist/entry.js')
			const server = resolve(scratch.path, 'dist/server.js')
			utimesSync(resolve(scratch.path, 'src/older.ts'), older, older)
			utimesSync(resolve(scratch.path, 'src/nested/newer.ts'), newer, newer)
			utimesSync(entry, older, older)
			utimesSync(server, latest, latest)
			expect(() =>
				requireProbeBuild(scratch.path, [resolve(scratch.path, 'dist/missing.js')]),
			).toThrow('npm run build')
			expect(() => requireProbeBuild(scratch.path, [resolve(scratch.path, 'dist')])).toThrow(
				'npm run build',
			)
			expect(() => requireProbeBuild(scratch.path, [server, entry])).toThrow('npm run build')
			utimesSync(entry, newer, newer)
			expect(() => requireProbeBuild(scratch.path, [entry, server])).not.toThrow()
			utimesSync(resolve(scratch.path, 'src/nested/newer.ts'), latest, latest)
			expect(() => requireProbeBuild(scratch.path, [entry, server])).toThrow('npm run build')
		} finally {
			scratch.destroy()
		}
	})

	it('builds the ProbeServer host guard and event vocabulary', () => {
		const program = createProbeServerHost()
		expect(program).toContain(
			"scenario !== 'direct' && scenario !== 'routed' && scenario !== 'controlled'",
		)
		expect(program).toContain("channel: 'probe-server-host'")
		for (const event of [
			'destroy-settled',
			'destroy-rejected',
			'destroy-called',
			'initial-error',
			'configured-error',
			'server-created',
			'server-started',
		]) {
			expect(program).toContain(`record('${event}'`)
		}
	})

	it('selects whether the ProbeServer request keeps runtime work active', () => {
		expect(JSON.stringify(createProbeServerRequest())).toContain('setTimeout')
		expect(JSON.stringify(createProbeServerRequest(false))).toContain('accepts the subject')
	})

	it('recognizes a child carrying every required pipe', async () => {
		const piped = spawn(process.execPath, ['-e', 'process.exit(0)'], {
			stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
		})
		const ignored = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
		const pipedEnding = readChildEnding(piped)
		const ignoredEnding = readChildEnding(ignored)
		expect(isProbeServerChild(piped)).toBe(true)
		expect(isProbeServerChild(ignored)).toBe(false)
		expect(await pipedEnding).toStrictEqual({ code: 0, signal: null })
		expect(await ignoredEnding).toStrictEqual({ code: 0, signal: null })
	})

	it('reads directory entries and accepts an absent directory', () => {
		const scratch = createScratch({ prefix: 'probe-server-directory-' })
		try {
			expect(readDirectoryNames(resolve(scratch.path, 'absent'))).toStrictEqual([])
			scratch.write('entries/subject.ts', '')
			expect(readDirectoryNames(resolve(scratch.path, 'entries'))).toStrictEqual(['subject.ts'])
		} finally {
			scratch.destroy()
		}
	})

	it('drops the global module directory from a child environment and keeps every other name', () => {
		const inherited = { ...process.env }
		process.env['NODE_PATH'] = resolve(ROOT, 'node_modules')
		try {
			const environment = createProbeChildEnvironment()
			expect(Object.keys(environment).map((name) => name.toUpperCase())).not.toContain('NODE_PATH')
			expect(Object.keys(environment).length).toBe(
				Object.keys(process.env).filter((name) => name.toUpperCase() !== 'NODE_PATH').length,
			)
		} finally {
			Reflect.deleteProperty(process.env, 'NODE_PATH')
			Object.assign(process.env, inherited)
		}
	})

	it('runs the generated ProbeServer host through public destroy', async () => {
		const scratch = createScratch({ prefix: 'probe-server-host-' })
		const teardown = createTeardown()
		teardown.add(() => destroyScratch(scratch))
		try {
			writeProbeServerTarget(scratch, ROOT)
			const host = spawnProbeServerHost(scratch, BUILT_SERVER, 'controlled')
			teardown.add(() => killChildTree(host.child))
			await waitForCondition(
				'the generated ProbeServer host to start',
				() => host.events.some((event) => event['name'] === 'server-started'),
				{ budget: 15_000, interval: 10 },
			)
			host.child.send({ command: 'destroy' })
			await waitForCondition(
				'the generated ProbeServer host teardown to settle',
				() => host.events.some((event) => event['name'] === 'destroy-settled'),
				{ budget: 15_000, interval: 10 },
			)
			await waitForCondition(
				'the generated ProbeServer host to exit without intervention',
				() => host.child.exitCode !== null || host.child.signalCode !== null,
				{ budget: 15_000, interval: 25 },
			)
			expect(host.events.map((event) => event['name'])).toEqual(
				expect.arrayContaining([
					'server-created',
					'server-started',
					'destroy-called',
					'destroy-settled',
				]),
			)
			expect(await host.ending).toStrictEqual({ code: 0, signal: null })
		} finally {
			await teardown.destroy()
		}
	})

	it('extracts a claim literal through its matching indentation', () => {
		const text = [
			'async function register(): Promise<void> {',
			'\tconst CLAIM: Claim = {',
			"\t\tproject: 'configs/src/tsconfig.core.json',",
			'\t\tcase: {},',
			'\t}',
			'}',
		].join('\n')

		expect(extractClaimLiteral(text, 'const CLAIM: Claim = {')).toBe(
			[
				'const CLAIM: Claim = {',
				"\tproject: 'configs/src/tsconfig.core.json',",
				'\tcase: {},',
				'}',
			].join('\n'),
		)
		expect(extractClaimLiteral(text, 'const claim: Claim = {')).toBeUndefined()
	})

	it('extracts an exported declaration comment through Guide', () => {
		const source = [
			'/**',
			' * Carries a claim.',
			' *',
			' * @example',
			' * ```ts',
			' * const claim: Claim = {}',
			' * ```',
			' */',
			'export interface Claim {}',
		].join('\n')

		expect(extractExportComment(source, 'interface Claim')).toContain('Carries a claim.')
		expect(extractExportComment(source, 'interface Claim')).toContain('const claim: Claim = {}')
		expect(extractExportComment(source, 'interface Missing')).toBeUndefined()
	})

	it('extracts readonly interface properties without call signatures', () => {
		expect(
			extractInterfaceProperties([
				'\treadonly required: string',
				'\treadonly optional?: number',
				'\texecute(): void',
			]),
		).toStrictEqual(['required', 'optional'])
	})

	it('extracts a guide section through the next peer heading', () => {
		const guide = [
			'## Surface',
			'',
			'### Constants',
			'',
			'constant rows',
			'',
			'### Classes',
			'',
			'class rows',
		].join('\n')

		expect(extractProbeSection(guide, '### Constants')).toContain('constant rows')
		expect(extractProbeSection(guide, '### Constants')).not.toContain('class rows')
		expect(extractProbeSection(guide, '### Missing')).toBeUndefined()
	})

	it('extracts equivalent claim and section text across LF and CRLF', () => {
		const claim = "const claim: Claim = {\n\tproject: 'core',\n}\n"
		const section = '### Constants\n\nBody.\n## Next\n'
		const lf = {
			claim: extractClaimLiteral(claim, 'const claim: Claim = {'),
			section: extractProbeSection(section, '### Constants'),
		}
		const crlf = {
			claim: extractClaimLiteral(claim.replaceAll('\n', '\r\n'), 'const claim: Claim = {'),
			section: extractProbeSection(section.replaceAll('\n', '\r\n'), '### Constants'),
		}

		expect(crlf).toStrictEqual(lf)
	})

	it('classifies whether this host refuses a name it will not accept', () => {
		const refused = probeRefusedTargets()
		expect(typeof refused).toBe('boolean')
		// The constant is what every gated proof reads, and it is one call taken at load. Comparing a
		// fresh call against it is what keeps the gate a live reading of this host rather than a value
		// nothing can re-derive.
		expect(REFUSED_RUNTIME_TARGETS).toBe(refused)
	})

	it('builds one framing writer and the selections a caller made', () => {
		const fixture = createLintFixture({ budget: 300_000, delay: 100 })
		expect(fixture.program).toContain('setTimeout(() => process.exit(0), 300000)')
		expect(fixture.program).toContain('setTimeout(() => publish(uri), 100)')
		// One writer and one parser, which is the whole point of building this text in one place: a
		// second copy is what lets one program answer a protocol its siblings no longer speak.
		expect(fixture.program.split("process.stdout.write('Content-Length: ").length - 1).toBe(1)
		expect(fixture.program.split('JSON.parse(buffer.subarray(').length - 1).toBe(1)
		const published: unknown = JSON.parse(fixture.manifest)
		expect(published).toMatchObject({ name: 'oxlint', bin: { oxlint: 'fixture.js' } })
		expect(Object.keys(fixture.files)).toContain('node_modules/oxlint/fixture.js')
		// A caller naming its own binary publishes that entry and needs no program beside it.
		const linked = createLintFixture({ binary: '/opt/oxlint/bin/oxlint' })
		const named: unknown = JSON.parse(linked.manifest)
		expect(named).toMatchObject({ bin: { oxlint: '/opt/oxlint/bin/oxlint' } })
		expect(Object.keys(linked.files)).not.toContain('node_modules/oxlint/fixture.js')
	})

	it('builds a fixture server that runs and announces itself', async () => {
		const scratch = createScratch({ files: createLintFixture().files })
		const child = spawn(
			process.execPath,
			[resolve(scratch.path, 'node_modules/oxlint/fixture.js')],
			{ cwd: scratch.path, stdio: 'ignore' },
		)
		const ended = readChildEnding(child)
		try {
			// The announcement is what every proof driving this fixture reads its child through, so
			// this drives the built text rather than inspecting it: a program that cannot parse or
			// cannot start announces nothing.
			expect(await waitForFixtureServer(scratch)).toBe(child.pid)
		} finally {
			child.kill('SIGKILL')
			await ended
			scratch.destroy()
		}
	})

	it('reads the code and the signal a child ended with', async () => {
		const child = spawn(process.execPath, ['-e', 'process.exit(3)'], { stdio: 'ignore' })
		expect(await readChildEnding(child)).toStrictEqual({ code: 3, signal: null })
	})

	it('names an ending by the member the host reported', () => {
		expect(describeEnding({ code: 0, signal: null })).toBe('code 0')
		expect(describeEnding({ code: null, signal: 'SIGKILL' })).toBe('signal SIGKILL')
	})

	it('reads how this host ends a child killed through its own signal door', async () => {
		// The control comes first: a child nobody killed ends on its own code, so a reading that
		// reported a kill's ending for it would be reading nothing about the kill.
		expect(describeEnding(await readHostEnding())).toBe('code 0')
		// How a kill lands is the host's decision — a signal on one host, an exit code on another —
		// so this reads the difference rather than a phrase one host writes.
		expect(describeEnding(await readHostEnding('SIGKILL'))).not.toBe('code 0')
	})

	it('reads the ending of a real child after signaling it', async () => {
		const ending = await readSignalEnding(
			'SIGTERM',
			[
				"process.once('SIGTERM', () => process.exit(7))",
				"process.stdout.write('armed')",
				'setTimeout(() => {}, 10_000)',
			].join('\n'),
		)
		expect(
			(ending.code === 7 && ending.signal === null) ||
				(ending.code === null && ending.signal === 'SIGTERM'),
		).toBe(true)
	})

	it('waits for, reads, and kills an announced fixture process', async () => {
		const scratch = createScratch({ prefix: 'probe-setup-server-' })
		const child = spawn(
			process.execPath,
			[
				'-e',
				"import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 10_000)",
				resolve(scratch.path, 'server.pid'),
			],
			{ stdio: 'ignore' },
		)
		const id = child.pid
		if (id === undefined) throw new Error('The fixture child never reported a process id')
		const ended = new Promise<void>((settle) => {
			child.once('exit', () => settle())
		})
		try {
			expect(await waitForFixtureServer(scratch)).toBe(id)
			expect(readFixtureServer(scratch)).toBe(id)
			killFixtureServer(scratch)
			// The child's own exit event is what proves the kill landed on the announced process: it
			// settles only for the process this test started, which a signal-zero reading of a
			// reusable id cannot promise.
			await ended
		} finally {
			try {
				child.kill('SIGKILL')
				await ended
			} finally {
				scratch.destroy()
			}
		}
	})

	it('computes probe boot budget from warm and deadline bounds', () => {
		expect(computeProbeBootBudget(100, 50)).toBe(2 * Math.max(150, 50 + 16_000) + 200)
		expect(computeProbeBootBudget()).toBeGreaterThan(0)
	})

	it('resolves waitForProbeBoot on arm and rejects with emitted error', async () => {
		const probe = new Probe({ workspace: ROOT })
		try {
			const armed = waitForProbeBoot(probe, 'arm boot', 1_000)
			probe.emitter.emit('arm', probe.toolchain)
			await expect(armed).resolves.toBeUndefined()

			const fault = new Error('boot refused')
			const errored = waitForProbeBoot(probe, 'error boot', 1_000)
			probe.emitter.emit('error', fault)
			await expect(errored).rejects.toBe(fault)
		} finally {
			await probe.destroy()
		}
	})

	it('creates a valid MCP initialize request payload', () => {
		expect(createProbeServerInitialize()).toMatchObject({
			jsonrpc: '2.0',
			method: 'initialize',
			params: { protocolVersion: '2025-06-18' },
		})
	})

	it('writes refusal, construction, and full probe workspace fixtures', () => {
		const refusalScratch = createScratch({ prefix: 'probe-setup-refusal-' })
		const constructionScratch = createScratch({ prefix: 'probe-setup-construction-' })
		const fixtureScratch = createScratch({ prefix: 'probe-setup-fixture-' })
		try {
			writeProbeServerRefusal(refusalScratch, ROOT)
			expect(refusalScratch.has('node_modules/vitest/package.json')).toBe(true)
			expect(refusalScratch.has('tsconfig.json')).toBe(true)

			writeProbeServerConstruction(constructionScratch, ROOT)
			expect(constructionScratch.has('node_modules/oxlint')).toBe(true)
			expect(constructionScratch.has('node_modules/vitest')).toBe(true)
			expect(constructionScratch.has('node_modules/typescript')).toBe(false)

			writeProbeFixture(fixtureScratch, ROOT)
			expect(fixtureScratch.has('node_modules/oxlint/package.json')).toBe(true)
			expect(fixtureScratch.has('node_modules/typescript')).toBe(true)
			expect(fixtureScratch.has('node_modules/vitest')).toBe(true)
			expect(fixtureScratch.has('vite.config.ts')).toBe(true)
		} finally {
			refusalScratch.destroy()
			constructionScratch.destroy()
			fixtureScratch.destroy()
		}
	})

	it('waits for arming files, armed cleanup, and ProbeServer or bin phases', async () => {
		const scratch = createScratch({ prefix: 'probe-setup-arming-' })
		try {
			const directory = scratch.ensure('tmp/probes')
			scratch.write('tmp/probes/arm-type.ts', '')
			scratch.write('tmp/probes/arm-runtime.ts', '')
			await expect(waitForProbeArming(directory)).resolves.toBeUndefined()
			await expect(
				waitForProbePhase(directory, 'arming', 'active.test.probe-'),
			).resolves.toBeUndefined()
			await expect(
				waitForProbePhase(directory, 'boot', 'active.test.probe-'),
			).resolves.toBeUndefined()
			const armed = waitForProbeArmed(directory)
			scratch.remove('tmp/probes/arm-type.ts')
			scratch.remove('tmp/probes/arm-runtime.ts')
			await expect(armed).resolves.toBeUndefined()

			scratch.write('tmp/probes/arm-type.ts', '')
			scratch.write('tmp/probes/arm-runtime.ts', '')
			const active = waitForProbePhase(directory, 'active', 'active.test.probe-')
			await waitForProbeArming(directory)
			scratch.remove('tmp/probes/arm-type.ts')
			scratch.remove('tmp/probes/arm-runtime.ts')
			scratch.write('tmp/probes/active.test.probe-1.ts', '')
			await expect(active).resolves.toBeUndefined()

			scratch.remove('tmp/probes/active.test.probe-1.ts')
			scratch.write('tmp/probes/arm-type.ts', '')
			scratch.write('tmp/probes/arm-runtime.ts', '')
			const service = waitForProbePhase(directory, 'service', 'service.test.probe-')
			await waitForProbeArming(directory)
			scratch.remove('tmp/probes/arm-type.ts')
			scratch.remove('tmp/probes/arm-runtime.ts')
			scratch.write('tmp/probes/service.test.probe-1.ts', '')
			await expect(service).resolves.toBeUndefined()
		} finally {
			scratch.destroy()
		}
	})

	it('builds failure drives classifying claimant and workspace refusals', () => {
		const scratch = createScratch({ prefix: 'probe-setup-drives-' })
		try {
			const drives = buildProbeFailureDrives(scratch.path, ROOT)
			expect(drives.length).toBeGreaterThan(10)
			const destroyed = drives.find((entry) => entry[2] === 'destroyed')
			expect(destroyed).toBeDefined()
			if (destroyed === undefined) throw new Error('Expected destroyed failure drive')
			expect(destroyed[3]).toThrow('has been destroyed')
		} finally {
			scratch.destroy()
		}
	})

	it('builds verdict records and reads MCP prove answers under limits', async () => {
		const record = buildRecord(3)
		expect(record['receipt']).toBe('probe:6ca20c3bff623031d3955b9d1a76d71d:type')
		const answer = await readProveAnswer(record, { keys: 4096 })
		expect(answer).toMatchObject({
			jsonrpc: '2.0',
			id: 1,
			result: { structuredContent: record },
		})
	})

	it('reads stdin and process signal listener counts', () => {
		expect(readInput()).toMatchObject({
			data: expect.any(Number),
			close: expect.any(Number),
			error: expect.any(Number),
		})
		expect(readSignals()).toMatchObject({
			SIGINT: expect.any(Number),
			SIGTERM: expect.any(Number),
		})
	})

	it('builds heavy drafts, reads documented timings, and computes slowest stage', () => {
		const draft = createHeavyDraft(7)
		expect(draft.path).toBe('src/core/probe-heavy-7.ts')
		expect(draft.text).toContain('HEAVY_7')
		expect(readDocumentedTimings().length).toBeGreaterThan(0)
		expect(
			computeSlowestStageResult([
				{ stage: 'type', elapsed: 12, issues: [] },
				{ stage: 'lint', elapsed: 45, issues: [] },
				{ stage: 'runtime', elapsed: 20, issues: [] },
			]),
		).toBe(45)
	})

	it('checks FIFO gate support and handles absent release gates safely', () => {
		expect(typeof readFIFOGate('gate')).toBe('boolean')
		const scratch = createScratch({ prefix: 'probe-setup-gate-' })
		try {
			expect(() => releaseProbeGate(resolve(scratch.path, 'absent'))).not.toThrow()
		} finally {
			scratch.destroy()
		}
	})

	it(
		'reads pipe write settlement, pipe limits, stall payloads, and closed input refusals',
		{
			timeout: 30_000,
		},
		async () => {
			expect(await readPipeWrites(4_096, 200)).toStrictEqual([true, true])
			expect(await findProbePipeLimit(4_096, 5_120)).toBe(5_120)
			expect(await findProbePipeLimit(4_096, 6_144)).toBe(6_144)
			const stall = await readStallPayload()
			expect(stall === undefined || typeof stall === 'number').toBe(true)
			const refusal = await readInputRefusal()
			expect(refusal === undefined || typeof refusal === 'string').toBe(true)
			const killedRefusal = await readInputRefusal('SIGKILL')
			expect(killedRefusal === undefined || typeof killedRefusal === 'string').toBe(true)
		},
	)

	it('creates a lint workspace with installed binary and rule overrides', () => {
		const scratch = createLintWorkspace()
		try {
			expect(scratch.has('.oxlintrc.json')).toBe(true)
			expect(scratch.has('node_modules/oxlint/package.json')).toBe(true)
		} finally {
			scratch.destroy()
		}
	})

	it('parses JSON-RPC answers, indexes frames, extracts content, and reads stream frames', async () => {
		const lines = [
			JSON.stringify({
				jsonrpc: '2.0',
				id: 1,
				result: { content: [{ type: 'text', text: 'one' }] },
			}),
			JSON.stringify({
				jsonrpc: '2.0',
				id: 2,
				result: { content: [{ type: 'text', text: 'two' }] },
			}),
		]
		const indexed = indexFrames(lines)
		expect(indexed.size).toBe(2)
		const answer = readAnswer(indexed.get(1) ?? '')
		expect(answer).toBeDefined()
		if (answer === undefined) throw new Error('Expected parsed answer')
		expect(readProbeContent(answer)).toBe('one')

		const stream = new PassThrough()
		const reader = createInterface({ input: stream })
		const framesPromise = readFrames(reader, 1)
		stream.write(`${lines[0]}\n`)
		expect(await framesPromise).toStrictEqual([lines[0]])
		reader.close()

		const terminalOne = new PassThrough()
		const readerOne = createInterface({ input: terminalOne })
		const onePromise = readProbeTerminalFrame(readerOne)
		terminalOne.write('\u001b[?25l{"ok":true}\u001b[?25h\n')
		expect(await onePromise).toStrictEqual({ ok: true })
		readerOne.close()

		const terminalTwo = new PassThrough()
		const readerTwo = createInterface({ input: terminalTwo })
		const twoPromise = readProbeTerminalFrames(readerTwo, 2)
		terminalTwo.write('\u001b[?25l{"ok":1}\u001b[?25h\n{"ok":2}\n')
		expect(await twoPromise).toStrictEqual(['{"ok":1}', '{"ok":2}'])
		readerTwo.close()
	})

	it('builds raw and typed probe claims and packed error driver scripts', () => {
		const raw = buildClaim('sample', "export const VALUE: number = 'bad'\n")
		expect(raw).toMatchObject({ project: 'configs/src/tsconfig.core.json' })
		const typed = buildProbeClaim(
			'sample',
			{ path: 'tmp/probes/sample.test.ts', text: 'test' },
			{ path: 'src/core/probe-claims-sample/helpers.ts', text: 'bad' },
			'good',
		)
		expect(typed.control.stage).toBe('type')
		const driver = createProbeErrorDriver()
		expect(driver).toContain("Symbol.for('@orkestrel/probe.ProbeError')")
	})

	it('prepares type termination conditionally and toggles stdin flow safely', async () => {
		const scratch = createScratch({ files: PROBE_LINT_FIXTURE })
		const stage = new LintStage(scratch.path)
		try {
			await prepareTypeTermination(stage, 'warm')
			expect(scratch.has('server.pid')).toBe(false)
			await prepareTypeTermination(stage, 'inspection')
			expect(scratch.has('server.pid')).toBe(true)
		} finally {
			await stage.destroy()
			scratch.destroy()
		}

		const initial = setStandardInputFlow(false)
		try {
			expect(process.stdin.isPaused()).toBe(true)
		} finally {
			restoreStandardInputFlow(initial)
		}
	})

	it('stops a running child process cleanly and skips an exited child', async () => {
		const exited = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: 'ignore' })
		const endedExited = readChildEnding(exited)
		await endedExited
		await expect(stopProbeChild(exited, endedExited)).resolves.toBeUndefined()

		const running = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10_000)'], {
			stdio: 'ignore',
		})
		const endedRunning = readChildEnding(running)
		await stopProbeChild(running, endedRunning, 'SIGKILL')
		expect(running.exitCode !== null || running.signalCode !== null).toBe(true)
	})

	it('observes name-refusal and LintStage lifecycle cases from real implementations', async () => {
		const refusals = observeRefusalCases()
		expect(refusals).toHaveLength(16)
		const lifecycle = await observeLifecycleCases()
		expect(lifecycle.length).toBeGreaterThanOrEqual(15)
	})

	it('declares the three tracked TLA-ts concurrency specifications under PROBE_TLA_DIRECTORY', () => {
		expect(PROBE_TLA_DIRECTORY).toContain('fixtures')
		expect(PROBE_TLA_CASES.map((entry) => entry.name)).toStrictEqual([
			'probeProveDestroy',
			'lintStageDraftLoop',
			'probeServerConstruction',
		])
	})
})
