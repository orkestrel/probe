import type { MCPLimitOptions } from '@orkestrel/mcp'
import type { MatrixCase, TLACase } from '@orkestrel/test'
import type { Interface } from 'node:readline'
import { fileURLToPath } from 'node:url'
import { createTool, createToolManager } from '@orkestrel/tool'
import { ProbeObservation, WORKSPACE_ROOT } from './setup.js'
import {
	LintStage,
	inferTypeProject,
	isRefusedName,
	loadWorkspaceVitest,
	readWorkspaceManifest,
	resolveWorkspaceBinary,
	resolveWorkspaceFile,
	resolveWorkspaceModule,
} from '@src/server'
import type { JSONValue } from '@orkestrel/contract'
import type { StageResult, Claim, Draft, Party, ProbeErrorCode, ProbeInterface } from '@src/core'
import type { ScratchInterface } from '@orkestrel/test/server'
import type { ChildProcess, ChildProcessByStdio } from 'node:child_process'
import type { Readable, Writable } from 'node:stream'
import { spawn, spawnSync } from 'node:child_process'
import {
	closeSync,
	constants,
	existsSync,
	lstatSync,
	openSync,
	readFileSync,
	readdirSync,
	statSync,
	writeFileSync,
	writeSync,
} from 'node:fs'
import { resolve } from 'node:path'
import { attempt } from '@orkestrel/contract'
import { locateComment, unwrapComment } from '@orkestrel/guide'
import { createMCPLegacy, createMCPServer, isJSONObject } from '@orkestrel/mcp'
import {
	buildMatrixSubjects,
	filterMatrixDistinct,
	waitForCondition,
	waitForDelay,
	waitForEvent,
} from '@orkestrel/test'
import {
	LINT_TEARDOWN,
	PROBE_DEADLINE,
	PROBE_RESTARTS,
	PROBE_WARM,
	createDestroyedError,
	isProbeError,
} from '@src/core'
import { createScratch, supportsDirectoryLinks } from '@orkestrel/test/server'

/** Selects the lifecycle phase whose compiler teardown interrupts. */
export const PROBE_TYPE_TERMINATIONS = Object.freeze(['warm', 'inspection'] as const)

/** Creates a compiler protocol fixture that parks while its workspace holds a stop marker. */
export function createTypeTerminationWorkspace(): ScratchInterface {
	const scratch = createScratch({ prefix: 'probe-type-termination-' })
	scratch.write('package.json', '{}\n')
	scratch.write('tsconfig.json', '{"include":["src/**/*.ts"]}\n')
	scratch.write('src/value.ts', 'export const VALUE = 1\n')
	scratch.write(
		'node_modules/typescript/package.json',
		'{"name":"typescript","version":"7.0.2","bin":{"tsc":"bin/tsc.cjs"}}\n',
	)
	scratch.write(
		'node_modules/typescript/bin/tsc.cjs',
		[
			"const fs = require('node:fs')",
			"const { spawn } = require('node:child_process')",
			`const root = ${JSON.stringify(scratch.path)}`,
			"if (process.argv.includes('--showConfig')) {",
			"\tprocess.stdout.write(JSON.stringify({ compilerOptions: {}, files: ['src/value.ts'] }))",
			"} else if (fs.existsSync(root + '/hold')) {",
			'\tsetInterval(() => {}, 1000)',
			"\tprocess.on('SIGTERM', () => { fs.writeFileSync(root + '/signal', 'SIGTERM'); process.exit(0) })",
			"\tif (process.platform === 'win32') {",
			"\t\tspawn(process.execPath, ['-e', \"const fs = require('node:fs'); setInterval(() => {}, 1000); fs.writeFileSync(process.argv[1], String(process.pid))\", root + '/descendant'], { stdio: 'inherit', windowsHide: true })",
			'\t}',
			"\tfs.writeFileSync(root + '/compiler', String(process.pid))",
			'}',
			'',
		].join('\n'),
	)
	return scratch
}

/** Bounds concurrent stage disposal by the lint floor and the coordinator deadline. */
export const PROBE_FIXTURE_DISPOSAL = Math.max(PROBE_DEADLINE, LINT_TEARDOWN)

/** Bounds project resolution and the sequential case/control inspections, whose stages run concurrently. */
export const PROBE_FIXTURE_PROOF = 3 * PROBE_DEADLINE

/**
 * Sizes a fixture boot from concurrent warms, one replacement per stage, and four sequential controls.
 *
 * @param warm - Type warm bound
 * @param deadline - Inspection and other stage warm bound
 * @returns The warm/disposal attempts plus four inspection deadlines in milliseconds.
 */
export function computeProbeBootBudget(warm = PROBE_WARM, deadline = PROBE_DEADLINE): number {
	return (
		(PROBE_RESTARTS + 1) * Math.max(warm + deadline, deadline + Math.max(deadline, LINT_TEARDOWN)) +
		4 * deadline
	)
}

/**
 * Waits for a fixture's full boot, surfacing a product refusal before the event guard expires.
 *
 * @param probe - The real fixture probe
 * @param description - The boot named on a missing event
 * @param budget - The warm and boot-control budget in milliseconds
 * @returns A promise settled by the arm or rejected with its original fault.
 */
export async function waitForProbeBoot(
	probe: ProbeInterface,
	description: string,
	budget: number,
): Promise<void> {
	const [outcome] = await waitForEvent<[unknown]>(
		(listener) => {
			probe.emitter.on('arm', listener)
			probe.emitter.on('error', listener)
			return () => {
				probe.emitter.off('arm', listener)
				probe.emitter.off('error', listener)
			}
		},
		description,
		{ budget },
	)
	if (outcome !== probe.toolchain) throw outcome
}

/** Holds the exit code and ending signal a host reported for a child. */
export interface Ending {
	readonly code: number | null
	readonly signal: string | null
}

/** Selects how a temporary ProbeServer host reaches public teardown. */
export type ProbeServerScenario = 'direct' | 'routed' | 'controlled'

/** Holds a child whose standard streams are the pipes its host requires. */
export type ProbeServerChild = ChildProcessByStdio<Writable, Readable, Readable>

/** Holds a temporary ProbeServer host and the observations collected from its real streams. */
export interface ProbeServerHost {
	readonly scenario: ProbeServerScenario
	readonly scratch: ScratchInterface
	readonly child: ProbeServerChild
	readonly ending: Promise<Ending>
	readonly output: readonly Buffer[]
	readonly errors: readonly Buffer[]
	readonly input: readonly Error[]
	readonly events: ReadonlyArray<Readonly<Record<string, JSONValue>>>
}

/** Selects the default and relative workspace forms the server must snapshot at construction. */
export const PROBE_SERVER_WORKSPACES: ReadonlyArray<string | undefined> = Object.freeze([
	undefined,
	'.',
])

/** Selects the initial callback paths a deferred probe construction can re-enter through. */
export const PROBE_SERVER_CALLBACKS = Object.freeze(['direct', 'routed'] as const)

/** Selects the real work states a host controls through the public server lifecycle. */
export const PROBE_SERVER_PHASES = Object.freeze(['arming', 'active'] as const)

/**
 * Builds a temporary child entry that serves a real built ProbeServer and reports its teardown.
 *
 * @returns The child entry source.
 */
export function createProbeServerHost(): string {
	return [
		"import { readdirSync, writeFileSync } from 'node:fs'",
		"import { join } from 'node:path'",
		"import { pathToFileURL } from 'node:url'",
		'const workspace = process.argv[2]',
		'const serverPath = process.argv[3]',
		'const scenario = process.argv[4]',
		"if (workspace === undefined || serverPath === undefined) throw new Error('The ProbeServer host requires a workspace and server entry')",
		"if (scenario !== 'direct' && scenario !== 'routed' && scenario !== 'controlled') throw new Error('The ProbeServer host requires a supported scenario')",
		'const { ProbeServer } = await import(pathToFileURL(serverPath).href)',
		'let server',
		'let closing',
		'const baseline = readListeners()',
		'const starting = readSignalListeners()',
		'let owned = { SIGINT: [], SIGTERM: [] }',
		'function readMirror() {',
		"\ttry { return readdirSync(join(workspace, 'tmp', 'type')) }",
		'\tcatch (error) {',
		"\t\tif (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []",
		'\t\tthrow error',
		'\t}',
		'}',
		'function readListeners() {',
		'\treturn {',
		"\t\tdata: process.stdin.listenerCount('data'),",
		"\t\tclose: process.stdin.listenerCount('close'),",
		"\t\terror: process.stdin.listenerCount('error'),",
		"\t\tSIGINT: process.listenerCount('SIGINT'),",
		"\t\tSIGTERM: process.listenerCount('SIGTERM'),",
		'\t}',
		'}',
		'function readSignalListeners() {',
		"\treturn { SIGINT: process.listeners('SIGINT'), SIGTERM: process.listeners('SIGTERM') }",
		'}',
		'function captureSignalListeners() {',
		'\tconst current = readSignalListeners()',
		'\treturn {',
		'\t\tSIGINT: current.SIGINT.filter((listener) => !starting.SIGINT.includes(listener)),',
		'\t\tSIGTERM: current.SIGTERM.filter((listener) => !starting.SIGTERM.includes(listener)),',
		'\t}',
		'}',
		'function readOwnedListeners() {',
		'\tconst current = readSignalListeners()',
		'\treturn {',
		'\t\tSIGINT: owned.SIGINT.some((listener) => current.SIGINT.includes(listener)),',
		'\t\tSIGTERM: owned.SIGTERM.some((listener) => current.SIGTERM.includes(listener)),',
		'\t}',
		'}',
		'function record(name, detail = {}) {',
		"\tif (process.connected && typeof process.send === 'function') process.send({ channel: 'probe-server-host', event: { name, ...detail } })",
		'}',
		'function releaseControl() {',
		"\tprocess.removeListener('message', control)",
		"\tif (typeof process.disconnect === 'function') process.disconnect()",
		'}',
		'function settle() {',
		"\trecord('destroy-settled', { mirror: readMirror(), listeners: { baseline, current: readListeners() }, owned: readOwnedListeners() })",
		'\treleaseControl()',
		'}',
		'function reject(error) {',
		"\trecord('destroy-rejected', { message: error instanceof Error ? error.message : String(error), mirror: readMirror(), listeners: { baseline, current: readListeners() }, owned: readOwnedListeners() })",
		'\treleaseControl()',
		'}',
		'function destroy() {',
		"\trecord('destroy-called')",
		'\tif (closing === undefined) {',
		'\t\tclosing = server.destroy()',
		'\t\tclosing.then(settle, reject)',
		'\t}',
		'\treturn closing',
		'}',
		'function direct(error) {',
		"\trecord('initial-error', { message: error instanceof Error ? error.message : String(error) })",
		'\tvoid destroy()',
		'}',
		'function routed(error) {',
		"\trecord('initial-error', { message: error instanceof Error ? error.message : String(error) })",
		"\tthrow new Error('The initial ProbeServer listener failed')",
		'}',
		'function report(error, event) {',
		"\trecord('configured-error', { event, message: error instanceof Error ? error.message : String(error) })",
		'\tvoid destroy()',
		'}',
		'function control(message) {',
		"\tif (message !== null && typeof message === 'object' && message.command === 'destroy') void destroy()",
		'}',
		"const options = scenario === 'direct'",
		'\t? { workspace, deadline: 120_000, on: { error: direct } }',
		"\t: scenario === 'routed'",
		'\t\t? { workspace, deadline: 120_000, on: { error: routed }, error: report }',
		"\t\t: { workspace, deadline: 120_000, on: { arm: () => { writeFileSync(join(workspace, '.armed'), ''); record('arm') } } }",
		'server = new ProbeServer(options)',
		"if (scenario === 'controlled') process.on('message', control)",
		"record('server-created', { listeners: { baseline, current: readListeners() } })",
		'server.start()',
		'owned = captureSignalListeners()',
		"record('server-started', { owned: { SIGINT: owned.SIGINT.length, SIGTERM: owned.SIGTERM.length } })",
	].join('\n')
}

/**
 * Checks whether a spawned child carries every pipe the ProbeServer host requires.
 *
 * @param child - The spawned IPC child to inspect.
 * @returns True when standard input, output, and error are pipes; false otherwise.
 */
export function isProbeServerChild(child: ChildProcess): child is ProbeServerChild {
	return child.stdin !== null && child.stdout !== null && child.stderr !== null
}

/**
 * Builds the environment of a child that must resolve the toolchain from its workspace alone.
 *
 * @remarks
 * Node resolves a package from every directory in `NODE_PATH` after the workspace chain, so a host
 * that exports a global module directory makes an absent workspace package resolvable. The name
 * folds case because Windows folds environment names.
 *
 * @returns The inherited environment without `NODE_PATH`.
 */
export function createProbeChildEnvironment(): NodeJS.ProcessEnv {
	return Object.fromEntries(
		Object.entries(process.env).filter(([name]) => name.toUpperCase() !== 'NODE_PATH'),
	)
}

/**
 * Starts a temporary host around the real built ProbeServer entry.
 *
 * @param scratch - The temporary target workspace.
 * @param server - The built ProbeServer entry.
 * @param scenario - The callback or controlled teardown path the host uses.
 * @returns The child and every observation collected from its real streams.
 */
export function spawnProbeServerHost(
	scratch: ScratchInterface,
	server: string,
	scenario: ProbeServerScenario,
): ProbeServerHost {
	requireProbeBuild(fileURLToPath(WORKSPACE_ROOT), [server])
	const entry = scratch.write('probe-server-host.mjs', createProbeServerHost())
	const child = spawn(process.execPath, [entry, scratch.path, server, scenario], {
		cwd: scratch.path,
		env: createProbeChildEnvironment(),
		detached: process.platform !== 'win32',
		stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
	})
	if (!isProbeServerChild(child)) {
		child.kill()
		throw new Error('The ProbeServer host requires piped standard streams')
	}
	const ending = readChildEnding(child)
	const output: Buffer[] = []
	const errors: Buffer[] = []
	const input: Error[] = []
	const events: Array<Readonly<Record<string, JSONValue>>> = []
	child.stdout.on('data', (chunk: Buffer) => output.push(chunk))
	child.stderr.on('data', (chunk: Buffer) => errors.push(chunk))
	child.stdin.on('error', (error: Error) => input.push(error))
	child.on('message', (message: unknown) => {
		if (!isJSONObject(message) || message['channel'] !== 'probe-server-host') return
		const event = message['event']
		if (isJSONObject(event)) events.push(event)
	})
	return { scenario, scratch, child, ending, output, errors, input, events }
}

/**
 * Builds the protocol handshake sent to a temporary ProbeServer host.
 *
 * @returns The newline-protocol initialization record.
 */
export function createProbeServerInitialize(): Readonly<Record<string, unknown>> {
	return {
		jsonrpc: '2.0',
		id: 0,
		method: 'initialize',
		params: {
			protocolVersion: '2025-06-18',
			capabilities: {},
			clientInfo: { name: 'probe-lifecycle-test', version: '1.0.0' },
		},
	}
}

/**
 * Builds a valid claim request whose runtime case can remain active until teardown interrupts it.
 *
 * @param active - Whether the runtime case waits for teardown. Default: `true`.
 * @returns The newline-protocol request record.
 */
export function createProbeServerRequest(active = true): Readonly<Record<string, unknown>> {
	const test = {
		path: 'tmp/probes/public-destroy-active.test.ts',
		text: active
			? "import { test } from 'vitest'\ntest('waits for teardown', async () => await new Promise((resolve) => setTimeout(resolve, 60_000)))\n"
			: "import { expect, test } from 'vitest'\ntest('accepts the subject', () => expect(true).toBe(true))\n",
	}
	return {
		jsonrpc: '2.0',
		id: 1,
		method: 'tools/call',
		params: {
			name: 'prove',
			arguments: {
				project: 'tsconfig.json',
				case: {
					files: [
						{ path: 'src/server-lifecycle/constants.ts', text: "export const VALUE = 'ok'\n" },
					],
					test,
				},
				control: {
					files: [
						{
							path: 'src/server-lifecycle/constants.ts',
							text: "export const VALUE: number = 'bad'\n",
						},
					],
					test,
					stage: 'type',
					reason: 'the source assigns a string to a number',
				},
			},
		},
	}
}

/**
 * Writes the workspace configuration and real toolchain junction used by a ProbeServer child.
 *
 * @param scratch - The temporary target workspace.
 * @param root - The Probe checkout carrying the installed toolchain.
 * @returns Nothing.
 */
export function writeProbeServerTarget(scratch: ScratchInterface, root: string): void {
	scratch.write('package.json', '{}\n')
	scratch.link('node_modules', resolve(root, 'node_modules'))
	scratch.write(
		'tsconfig.json',
		'{"compilerOptions":{"module":"ESNext","moduleResolution":"Bundler","target":"ESNext","strict":true,"types":[]}}\n',
	)
	scratch.write(
		'vite.config.ts',
		"import { defineConfig } from 'vitest/config'\nexport default defineConfig({ test: { projects: [{ test: { name: { label: 'probe' }, include: ['tmp/probes/**/*.test.ts'], environment: 'node' } }] } })\n",
	)
}

/**
 * Writes a target whose installed manifests admit construction through the unavailable Vitest entry.
 *
 * @param scratch - The temporary target workspace.
 * @param root - The Probe checkout carrying the real TypeScript and Oxlint packages.
 * @returns Nothing.
 */
export function writeProbeServerRefusal(scratch: ScratchInterface, root: string): void {
	scratch.write('package.json', '{}\n')
	scratch.ensure('node_modules')
	scratch.link('node_modules/typescript', resolve(root, 'node_modules/typescript'))
	scratch.link('node_modules/oxlint', resolve(root, 'node_modules/oxlint'))
	scratch.write(
		'node_modules/vitest/package.json',
		`${JSON.stringify({
			name: 'vitest',
			version: '4.1.11',
			type: 'module',
			exports: {
				'./package.json': './package.json',
				'./node': './unavailable.cjs',
			},
		})}\n`,
	)
	scratch.write(
		'tsconfig.json',
		'{"compilerOptions":{"module":"ESNext","moduleResolution":"Bundler","target":"ESNext","strict":true,"types":[]}}\n',
	)
	scratch.write('vite.config.ts', 'export default {}\n')
}

/**
 * Writes a target whose real lint and runtime inputs initially lack a readable compiler.
 *
 * @param scratch - The temporary target workspace.
 * @param root - The Probe checkout carrying the installed toolchain.
 * @returns Nothing.
 */
export function writeProbeServerConstruction(scratch: ScratchInterface, root: string): void {
	scratch.write('package.json', '{}\n')
	scratch.ensure('node_modules')
	scratch.link('node_modules/oxlint', resolve(root, 'node_modules/oxlint'))
	scratch.link('node_modules/vitest', resolve(root, 'node_modules/vitest'))
	scratch.write(
		'tsconfig.json',
		'{"compilerOptions":{"module":"ESNext","moduleResolution":"Bundler","target":"ESNext","strict":true,"types":[]}}\n',
	)
	scratch.write(
		'vite.config.ts',
		"import { defineConfig } from 'vitest/config'\nexport default defineConfig({ test: { projects: [{ test: { name: { label: 'probe' }, include: ['tmp/probes/**/*.test.ts'], environment: 'node' } }] } })\n",
	)
}

/**
 * Reads the entries a directory carries, or an empty collection while it is absent.
 *
 * @param directory - The directory to read.
 * @returns Its entry names, or an empty collection while it is absent.
 */
export function readDirectoryNames(directory: string): readonly string[] {
	try {
		return readdirSync(directory)
	} catch (error: unknown) {
		if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return []
		throw error
	}
}

/**
 * Waits until a probe boot has written its arming files.
 *
 * @param directory - The probe workbench directory.
 * @returns Nothing.
 */
export async function waitForProbeArming(directory: string): Promise<void> {
	await waitForCondition(
		`the arming files in ${directory}`,
		() => readDirectoryNames(directory).filter((name) => name.startsWith('arm-')).length === 2,
		{ budget: 30_000, interval: 10 },
	)
}

/**
 * Waits until a probe boot has removed its arming files.
 *
 * @param directory - The probe workbench directory.
 * @returns Nothing.
 */
export async function waitForProbeArmed(directory: string): Promise<void> {
	await waitForProbeArming(directory)
	await waitForCondition(
		`the arming files to leave ${directory}`,
		() => readDirectoryNames(directory).every((name) => !name.startsWith('arm-')),
		{ budget: 30_000, interval: 10 },
	)
}

/**
 * Kills only the recorded child's process tree when a lifecycle proof cannot release it.
 *
 * @param child - The child whose tree the test owns.
 * @returns Nothing.
 */
export async function killChildTree(child: ChildProcess): Promise<void> {
	const id = child.pid
	if (id === undefined || child.exitCode !== null || child.signalCode !== null) return
	if (process.platform === 'win32') {
		spawnSync('taskkill', ['/pid', String(id), '/t', '/f'], { stdio: 'ignore' })
	} else {
		process.kill(-id, 'SIGKILL')
	}
	await waitForCondition(
		`the child process tree rooted at ${String(id)} to stop`,
		() => child.exitCode !== null || child.signalCode !== null,
		{ budget: 10_000, interval: 25 },
	)
}

/** Selects what one built Oxlint language server fixture publishes and how long it answers. */
export interface LintFixtureOptions {
	/**
	 * Holds the milliseconds the server lives before it exits itself, which bounds an abandoned
	 * child rather than any exchange. Size it above the timeout of every row that drives it.
	 * Default: `60_000`.
	 */
	readonly budget?: number
	/**
	 * Holds the milliseconds between one document's admission and its publication. A row reading
	 * what the server does with a document still open raises it. Default: `0`.
	 */
	readonly delay?: number
	/**
	 * Names the JavaScript entry the manifest publishes as the `oxlint` binary. Default: the fixture
	 * program written beside the manifest, which the built file set carries.
	 */
	readonly binary?: string
}

/** Holds one Oxlint language server fixture: its manifest, its program, and the file set both need. */
export interface LintFixture {
	/** Holds the manifest text a target workspace publishes at `node_modules/oxlint/package.json`. */
	readonly manifest: string
	/** Holds the language server program text the manifest's `bin` entry names. */
	readonly program: string
	/** Holds every file a scratch workspace needs to serve this fixture. */
	readonly files: Readonly<Record<string, string>>
}

/**
 * Builds one protocol-faithful Oxlint language server and the workspace files that publish it.
 *
 * @param options - The server's own budget and publication delay, and the binary its manifest names.
 * @returns The manifest text, the server program, and the file set a scratch workspace needs.
 * @remarks The server announces its own process id in `server.pid`, so a test kills the real child a
 * stage owns privately and reads whether that child is still alive. Its `initialize` result declares
 * `textDocumentSync` with `openClose`, which is what a client checks before it opens a document at
 * all — real Oxlint declares the same capability, so a fixture omitting it would refuse every
 * document the real server admits. It appends one line per `didOpen` to `probe-lint.log` carrying
 * the number of documents open at that moment, and one line per `didClose`, so a coordinator that
 * admits two inspections at once or admits them out of order is read off that record. Every admitted
 * document appends its version to `versions`.
 * A silent-initialize spawn records its pid and the number of earlier recorded children still
 * alive in one `spawns` line, before protocol setup, so a kill cannot separate the observations.
 *
 * Marker files in the workspace select how it ends: `frail` exits with a code on the first document,
 * `unanswered-shutdown` exits without replying to `shutdown`, `unanswered-initialize` records
 * `initialized` and exits 250 ms later without replying, `silent-initialize` stays alive and never
 * replies to `initialize`, and `ignored-exit` answers `shutdown` and then stays alive through
 * `exit`, which is the one ending the protocol leaves to the client to force. The `stall-lint`
 * marker silences every document. Markers in a document's own text select how it answers that
 * document: `PROBE_SILENT` writes the document URI to `admitted` and publishes nothing, `PROBE_SLOW`
 * publishes after 3 s, which is past the bound a stage's client holds over its lifecycle exchanges,
 * and `PROBE_CLOSES_INPUT` closes the server's own standard input when that document is closed and
 * then writes the URI into the `closed` record it opened first, so the record's contents land after
 * the close and a test that waits for those contents writes again only after the close has landed.
 *
 * The `stall` marker selects a different conversation entirely, and its content is the one document
 * URI this server answers. It frames `initialize` with blocking reads on the descriptor itself, so
 * it owns no stream buffer of its own, replies, and then reads nothing ever again. Its timer
 * publishes empty diagnostics for the marked URI and records the publication in `published`, so a
 * document it never read is answered while every byte the client writes after the handshake stays in
 * a pipe nobody drains.
 */
export function createLintFixture(options?: LintFixtureOptions): LintFixture {
	const program = [
		"import { appendFileSync, closeSync, existsSync, openSync, readFileSync, readSync, writeFileSync, writeSync } from 'node:fs'",
		"if (existsSync('silent-initialize')) {",
		"\tconst pids = existsSync('spawns') ? readFileSync('spawns', 'utf8').split(/\\r\\n|\\n/).filter(Boolean).map((line) => Number(line.split(' ')[0])) : []",
		'\tconst live = pids.filter((pid) => {',
		'\t\ttry {',
		'\t\t\tprocess.kill(pid, 0)',
		'\t\t\treturn true',
		'\t\t} catch (error) {',
		"\t\t\tif (error.code !== 'ESRCH') throw error",
		'\t\t\treturn false',
		'\t\t}',
		'\t})',
		"\tappendFileSync('spawns', process.pid + ' ' + live.length + '\\n')",
		'} else {',
		"\tappendFileSync('spawns', String(process.pid) + '\\n')",
		'}',
		'let buffer = Buffer.alloc(0)',
		'let deferred',
		'let open = 0',
		"writeFileSync('server.pid', String(process.pid))",
		`setTimeout(() => process.exit(0), ${options?.budget ?? 60_000})`,
		'function send(message) {',
		'\tconst content = JSON.stringify(message)',
		"\tprocess.stdout.write('Content-Length: ' + Buffer.byteLength(content) + '\\r\\n\\r\\n' + content)",
		'}',
		'function publish(uri) {',
		"\tsend({ jsonrpc: '2.0', method: 'textDocument/publishDiagnostics', params: { uri, diagnostics: [] } })",
		'}',
		'function frame() {',
		"\tconst boundary = buffer.indexOf('\\r\\n\\r\\n')",
		'\tif (boundary < 0) return undefined',
		"\tconst header = buffer.subarray(0, boundary).toString('ascii')",
		'\tconst match = /Content-Length: (\\d+)/i.exec(header)',
		'\tif (match === null) return undefined',
		'\tconst length = Number(match[1])',
		'\tconst start = boundary + 4',
		'\tif (buffer.length < start + length) return undefined',
		"\tconst message = JSON.parse(buffer.subarray(start, start + length).toString('utf8'))",
		'\tbuffer = buffer.subarray(start + length)',
		'\treturn message',
		'}',
		"if (existsSync('stall')) {",
		"\tconst held = readFileSync('stall', 'utf8')",
		'\tconst chunk = Buffer.alloc(65_536)',
		'\tlet request',
		'\twhile (request === undefined) {',
		'\t\tconst read = readSync(0, chunk, 0, chunk.length, null)',
		'\t\tbuffer = Buffer.concat([buffer, chunk.subarray(0, read)])',
		'\t\trequest = frame()',
		'\t}',
		"\tsend({ jsonrpc: '2.0', id: request.id, result: { capabilities: { textDocumentSync: { openClose: true, change: 1 } } } })",
		'\tsetTimeout(() => {',
		'\t\tpublish(held)',
		"\t\twriteFileSync('published', held)",
		'\t}, 800)',
		'}',
		"if (!existsSync('stall')) process.stdin.on('data', (chunk) => {",
		'\tbuffer = Buffer.concat([buffer, chunk])',
		'\twhile (true) {',
		'\t\tconst message = frame()',
		'\t\tif (message === undefined) return',
		"\t\tif (message.method === 'initialize') {",
		"\t\t\tif (existsSync('unanswered-initialize')) {",
		"\t\t\t\twriteFileSync('initialized', String(process.pid))",
		'\t\t\t\tsetTimeout(() => process.exit(0), 250)',
		'\t\t\t\treturn',
		'\t\t\t}',
		"\t\t\tif (existsSync('silent-initialize')) return",
		"\t\t\tsend({ jsonrpc: '2.0', id: message.id, result: { capabilities: { textDocumentSync: { openClose: true, change: 1 } } } })",
		'\t\t}',
		"\t\tif (message.method === 'textDocument/didOpen') {",
		"\t\t\tif (existsSync('frail')) process.exit(7)",
		'\t\t\tconst uri = message.params.textDocument.uri',
		'\t\t\tconst text = message.params.textDocument.text',
		'\t\t\topen += 1',
		"\t\t\tappendFileSync('probe-lint.log', 'open ' + open + ' ' + uri + '\\n')",
		"\t\t\twriteFileSync('versions', message.params.textDocument.version + '\\n', { flag: 'a' })",
		"\t\t\tif (text.includes('PROBE_SILENT')) writeFileSync('admitted', uri)",
		"\t\t\tif (text.includes('PROBE_CLOSES_INPUT')) deferred = uri",
		"\t\t\tif (text.includes('PROBE_SLOW')) setTimeout(() => publish(uri), 3_000)",
		"\t\t\tconst held = existsSync('stall-lint') || text.includes('PROBE_SILENT') || text.includes('PROBE_SLOW')",
		`\t\t\tif (!held) setTimeout(() => publish(uri), ${options?.delay ?? 0})`,
		'\t\t}',
		"\t\tif (message.method === 'textDocument/didClose') {",
		'\t\t\topen -= 1',
		"\t\t\tappendFileSync('probe-lint.log', 'close ' + message.params.textDocument.uri + '\\n')",
		'\t\t\tif (message.params.textDocument.uri === deferred) {',
		// The record's descriptor is taken before the close, so the freed descriptor 0 is not the one
		// this write lands on and the pipe's reading end stays closed for the write that follows.
		"\t\t\t\tconst record = openSync('closed', 'w')",
		'\t\t\t\tcloseSync(0)',
		'\t\t\t\twriteSync(record, message.params.textDocument.uri)',
		'\t\t\t\tcloseSync(record)',
		'\t\t\t}',
		'\t\t}',
		"\t\tif (message.method === 'shutdown') {",
		"\t\t\tif (existsSync('unanswered-shutdown')) process.exit(0)",
		"\t\t\tsend({ jsonrpc: '2.0', id: message.id, result: null })",
		'\t\t}',
		"\t\tif (message.method === 'exit' && !existsSync('ignored-exit')) process.exit(0)",
		'\t}',
		'})',
	].join('\n')
	const manifest = `${JSON.stringify({
		name: 'oxlint',
		version: '1.79.0',
		type: 'module',
		bin: { oxlint: options?.binary ?? 'fixture.js' },
	})}\n`
	return {
		manifest,
		program,
		files: {
			'package.json': '{"type":"module"}\n',
			'node_modules/oxlint/package.json': manifest,
			...(options?.binary === undefined ? { 'node_modules/oxlint/fixture.js': program } : {}),
		},
	}
}

/**
 * Reads the process id announced by a fixture server.
 *
 * @param scratch - The fixture workspace carrying `server.pid`.
 * @returns The announced process id.
 * @throws An `Error` when the fixture server has not announced itself.
 */
export function readFixtureServer(scratch: ScratchInterface): number {
	const announced = scratch.read('server.pid')
	if (announced === undefined) throw new Error('The fixture server never announced its process id')
	return Number.parseInt(announced, 10)
}

/**
 * Writes a probe workspace with a protocol fixture and real compiler and runtime installations.
 *
 * @param scratch - The owned workspace
 * @param root - The checkout carrying the real toolchain
 * @returns Nothing
 */
export function writeProbeFixture(scratch: ScratchInterface, root: string): void {
	for (const [path, text] of Object.entries(createLintFixture({ budget: 60_000 }).files)) {
		scratch.write(path, text)
	}
	scratch.link('node_modules/typescript', resolve(root, 'node_modules/typescript'))
	scratch.link('node_modules/vitest', resolve(root, 'node_modules/vitest'))
	scratch.write(
		'tsconfig.json',
		'{"compilerOptions":{"module":"ESNext","moduleResolution":"Bundler","target":"ESNext","types":[]}}\n',
	)
	scratch.write(
		'vite.config.ts',
		"import { defineConfig } from 'vitest/config'\nexport default defineConfig({ test: { projects: [{ test: { name: 'probe', include: ['tmp/probes/**/*.test.ts'] } }] } })\n",
	)
}

/**
 * Waits for a fixture server to announce its process id.
 *
 * @param scratch - The fixture workspace that receives `server.pid`.
 * @returns The announced process id.
 * @throws An `Error` when the fixture server does not announce itself within 10 seconds.
 */
export async function waitForFixtureServer(scratch: ScratchInterface): Promise<number> {
	await waitForCondition(
		'the fixture server to announce its process id',
		() => scratch.read('server.pid') !== undefined,
		{ budget: 10_000, interval: 50 },
	)
	return readFixtureServer(scratch)
}

/**
 * Kills the process announced by a fixture server.
 *
 * @param scratch - The fixture workspace carrying `server.pid`.
 * @returns Nothing.
 */
export function killFixtureServer(scratch: ScratchInterface): void {
	process.kill(readFixtureServer(scratch), 'SIGKILL')
}

/**
 * Reads the ending one spawned child reports.
 *
 * @param child - The child to read.
 * @returns The child's exit code and ending signal.
 * @remarks Call it as the child is spawned rather than after the work that ends the child: the
 * listener has to be attached before the exit it waits for, and a promise built afterwards never
 * settles.
 */
export function readChildEnding(child: ChildProcess): Promise<Ending> {
	return new Promise<Ending>((settle) => {
		child.once('exit', (code, signal) => settle({ code, signal }))
	})
}

/**
 * Names one child ending for a message.
 *
 * @param ending - The ending to name.
 * @returns `code <n>` when the host reported no signal; `signal <s>` otherwise.
 * @remarks The host announces an ending with exactly one non-null member, which is what lets one
 * phrase carry either answer. The lint stage phrases a language server's ending the same way, so a
 * proof comparing the two reads one construction rather than two.
 */
export function describeEnding(ending: Ending): string {
	return ending.signal === null ? `code ${ending.code}` : `signal ${ending.signal}`
}

/**
 * Reads how this host reports a signal delivered to a real child.
 *
 * @param signal - The signal to deliver after the child announces readiness.
 * @param program - The child program that announces readiness on standard output.
 * @returns The child's exit code and ending signal.
 */
export async function readSignalEnding(signal: NodeJS.Signals, program: string): Promise<Ending> {
	const child = spawn(process.execPath, ['-e', program], { stdio: ['ignore', 'pipe', 'ignore'] })
	const ended = readChildEnding(child)
	await new Promise<void>((armed) => {
		child.stdout.once('data', () => armed())
	})
	child.kill(signal)
	return await ended
}

/**
 * Reads how this host reports a child it killed through the host's own signal door.
 *
 * @param signal - The signal to deliver through `process.kill` after the child spawns. Omit it for
 * the control, where the child ends on its own.
 * @returns The child's exit code and ending signal.
 * @throws An `Error` when the host reports no process id for the spawned child.
 * @remarks The door decides the ending as much as the signal does, so this delivers the signal
 * through `process.kill`, which is the door `killFixtureServer` uses. Readiness is the `spawn` event
 * rather than an announcement on standard output, so the child announces nothing and needs no
 * stream. A call with no signal reports the ending a child takes on its own, which is the control an
 * instrument reporting a kill's ending must be read against.
 */
export async function readHostEnding(signal?: NodeJS.Signals): Promise<Ending> {
	const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 250)'], { stdio: 'ignore' })
	const ended = readChildEnding(child)
	if (signal !== undefined) {
		await new Promise<void>((ready) => {
			child.once('spawn', () => ready())
		})
		const id = child.pid
		if (id === undefined) throw new Error('The probe child never reported a process id')
		process.kill(id, signal)
	}
	return await ended
}

/**
 * Reads, on the host the suite is running on, whether a create fails because the host refuses a
 * name whose final component is longer than the filesystem accepts.
 *
 * @returns True if this host refuses such a name; false otherwise.
 * @remarks The code the failure carries is what decides that: `ENAMETOOLONG` and
 * `ERR_INVALID_ARG_VALUE` name the refusal outright, and `ENOENT` names it while the parent still
 * stats as a directory, because an ordinary absent file beneath an existing directory would have
 * been created instead. Every other code — a denied permission, a full disk, a locked path — is a
 * failure of the host rather than a refusal of the name, and reading the failure alone would run a
 * proof about a refusal on a host that reported none and red it there. A host that creates the file
 * instead refuses no such name, and a proof about a refusal is inapplicable there rather than
 * failing.
 *
 * This reads the codes itself rather than calling `isRefusedName`, so a classifier that stops
 * classifying cannot silence the proof that would catch it. The write goes into an owned scratch
 * directory, so nothing survives the reading.
 */
export function probeRefusedTargets(): boolean {
	const scratch = createScratch({ prefix: 'probe-refused-target-' })
	try {
		const outcome = attempt(() =>
			writeFileSync(resolve(scratch.path, `${'x'.repeat(300)}.test.ts`), '', 'utf8'),
		)
		if (outcome.success) return false
		const error = outcome.error
		if (typeof error !== 'object' || error === null || !('code' in error)) return false
		if (error.code === 'ENAMETOOLONG' || error.code === 'ERR_INVALID_ARG_VALUE') return true
		return error.code === 'ENOENT' && statSync(scratch.path).isDirectory()
	} finally {
		scratch.destroy()
	}
}

/**
 * Reports whether this host refuses to create a file under a caller-supplied name it will not
 * accept.
 */
export const REFUSED_RUNTIME_TARGETS: boolean = probeRefusedTargets()

/**
 * Reports whether this host creates a directory link the workspace walker reads as a symbolic link.
 *
 * @remarks `supportsDirectoryLinks` creates one junction, which is the call that lands on a host
 * withholding the privilege a plain symbolic link needs, and answers true only when the link reports
 * as a symbolic link, resolves to a directory, and reaches the destination's contents. The walker's
 * own reading is `lstatSync().isSymbolicLink()`, and every proof gated here also traverses the link,
 * so the stricter answer is the one they need. A host answering false cannot build the linked path
 * those proofs are about, so each is inapplicable there rather than failing.
 */
export const DIRECTORY_LINKS: boolean = supportsDirectoryLinks()

/**
 * Extracts the flagship claim literal from a documented or registered source block.
 *
 * @param text - The text carrying the claim literal.
 * @param opening - The literal's opening line without indentation.
 * @returns The literal with its containing indentation removed, or `undefined` when absent.
 */
export function extractClaimLiteral(text: string, opening: string): string | undefined {
	const lines = text.split(/\r\n|\n/)
	const start = lines.findIndex((line) => line.trimStart() === opening)
	if (start === -1) return undefined
	const first = lines[start]
	if (first === undefined) return undefined
	const indent = first.slice(0, first.length - first.trimStart().length)
	const end = lines.findIndex((line, index) => index > start && line === `${indent}}`)
	if (end === -1) return undefined
	return lines
		.slice(start, end + 1)
		.map((line) => (line.startsWith(indent) ? line.slice(indent.length) : line))
		.join('\n')
}

/**
 * Extracts the unwrapped documentation comment attached to an exported declaration.
 *
 * @param source - The source text carrying the declaration.
 * @param key - The declaration key accepted by Guide's comment locator.
 * @returns The unwrapped comment text, or `undefined` when the key has no attached comment.
 */
export function extractExportComment(source: string, key: string): string | undefined {
	const span = locateComment(source, key)
	if (span === undefined) return undefined
	return unwrapComment(source.slice(span.start, span.end)).join('\n')
}

/**
 * Extracts the readonly data properties declared in an interface body.
 *
 * @param lines - The interface body lines returned by Guide's declaration reader.
 * @returns The declared property names in source order.
 */
export function extractInterfaceProperties(lines: readonly string[]): readonly string[] {
	return lines
		.map((line) => /^\treadonly ([A-Za-z_][A-Za-z0-9_]*)[?]?:/.exec(line)?.[1])
		.filter((name): name is string => name !== undefined)
}

/**
 * Extracts a guide heading's body through the next peer or parent heading.
 *
 * @param text - The guide text to read.
 * @param heading - The complete Markdown heading line that opens the section.
 * @returns The section body, or `undefined` when the heading is absent.
 */
export function extractProbeSection(text: string, heading: string): string | undefined {
	const normalized = text.replaceAll('\r\n', '\n')
	const level = heading.split(' ')[0]?.length ?? 2
	const start = normalized.indexOf(`${heading}\n`)
	if (start === -1) return undefined
	const rest = normalized.slice(start + heading.length)
	const next = new RegExp(`\\n#{1,${level}} `).exec(rest)
	return next === null ? rest : rest.slice(0, next.index)
}

/** Names a failure path and the classification its call must raise. */
export type ProbeFailureDrive = readonly [
	subject: string,
	origin: Party,
	code: ProbeErrorCode,
	raise: () => unknown,
]

/** Builds failure paths over an owned workspace and the installed toolchain. */
export function buildProbeFailureDrives(
	workspace: string,
	root: string,
): readonly ProbeFailureDrive[] {
	return [
		[
			'a torn-down subject',
			'claimant',
			'destroyed',
			() => {
				throw createDestroyedError('probe')
			},
		],
		[
			'a path escaping the workspace',
			'claimant',
			'refused',
			() => resolveWorkspaceFile(workspace, '../secrets.env'),
		],
		[
			'a mutation crossing a symbolic link',
			'workspace',
			'refused',
			() => resolveWorkspaceFile(workspace, 'link/secret.ts', true),
		],
		[
			'an unreadable mutation path',
			'claimant',
			'refused',
			() => resolveWorkspaceFile(workspace, 'invalid\0path.ts', true),
		],
		[
			'a candidate outside every scoped project',
			'claimant',
			'refused',
			() => inferTypeProject('tests/src/core/greeting.test.ts'),
		],
		[
			'a module the workspace does not install',
			'workspace',
			'missing',
			() => resolveWorkspaceModule(workspace, 'definitely-absent-package'),
		],
		[
			'a tool the workspace does not install',
			'workspace',
			'missing',
			() => loadWorkspaceVitest(workspace),
		],
		[
			'a manifest the workspace does not publish',
			'workspace',
			'missing',
			() => readWorkspaceManifest(workspace, 'definitely-absent-package'),
		],
		[
			'a manifest that is not JSON',
			'workspace',
			'malformed',
			() => readWorkspaceManifest(workspace, 'unparsable'),
		],
		[
			'a manifest that is not a record',
			'workspace',
			'malformed',
			() => readWorkspaceManifest(workspace, 'listed'),
		],
		[
			'a package publishing no bin field',
			'workspace',
			'missing',
			() => resolveWorkspaceBinary(workspace, 'binless'),
		],
		[
			'a package publishing no binary of its own name',
			'workspace',
			'missing',
			() => resolveWorkspaceBinary(root, 'typescript'),
		],
		[
			'a package publishing a bin entry that is not a path',
			'workspace',
			'malformed',
			() => resolveWorkspaceBinary(workspace, 'oddbin'),
		],
	]
}

/** Holds the child entry that closes its input after one message. */
export const PROBE_INPUT_CLOSER = [
	"import { closeSync } from 'node:fs'",
	"process.stdin.on('data', () => {",
	'\tcloseSync(0)',
	"\tprocess.stdout.write('closed')",
	'})',
	'setTimeout(() => {}, 10_000)',
].join('\n')

/** Finds the pipe threshold within the bounded binary search. */
export async function findProbePipeLimit(low: number, high: number): Promise<number> {
	if (high - low <= 1_024) return high
	const middle = low + Math.floor((high - low) / 2)
	const [, following] = await readPipeWrites(middle, 200)
	return following ? findProbePipeLimit(middle, high) : findProbePipeLimit(low, middle)
}

/** Builds an inert verdict carrying the requested number of issues. */
export function buildRecord(issues: number): Readonly<Record<string, JSONValue>> {
	return {
		id: '88a5addc-7d33-40dc-9a5a-104b71f8787d',
		digest: '6ca20c3bff623031d3955b9d1a76d71d',
		toolchain: { typescript: '6.0.3', oxlint: '1.79.0', vitest: '4.1.11' },
		project: { path: 'configs/src/tsconfig.core.json', digest: 'd61f11b52460b1c6707cfac2c6078d59' },
		case: [{ stage: 'type', elapsed: 61, issues: [] }],
		control: [
			{
				stage: 'type',
				elapsed: 58,
				issues: Array.from({ length: issues }, (_, index) => ({
					origin: 'claimant',
					path: `src/core/wide-${String(index)}.ts`,
					message: 'not assignable',
					range: {
						start: { line: index, character: 6 },
						end: { line: index, character: 13 },
					},
				})),
			},
		],
		elapsed: 549,
		receipt: 'probe:6ca20c3bff623031d3955b9d1a76d71d:type',
	}
}

/** Reads the response from a real MCP dispatcher with the requested content limit. */
export async function readProveAnswer(
	record: Readonly<Record<string, JSONValue>>,
	limit: MCPLimitOptions,
): Promise<unknown> {
	const tools = createToolManager()
	tools.add(
		createTool({
			name: 'prove',
			description: 'Answers whether a TypeScript edit compiles, lints, and passes its test',
			parameters: { type: 'object', properties: {} },
			execute: () => record,
		}),
	)
	const server = createMCPServer({
		identity: { name: 'probe', version: '0.0.0' },
		tools,
		limit,
		execution: () =>
			Promise.resolve({
				resultType: 'complete',
				content: [{ type: 'text', text: 'probe rendered\nreceipt probe:6ca20c' }],
				structuredContent: record,
			}),
	})
	const answer = await createMCPLegacy(server).handle(
		JSON.stringify({
			jsonrpc: '2.0',
			id: 1,
			method: 'tools/call',
			params: { name: 'prove', arguments: {} },
		}),
	)
	if (typeof answer !== 'string') return undefined
	const message: unknown = JSON.parse(answer)
	return message
}

/** Captures the standard input state and listener identities. */
export function readInput() {
	return {
		data: process.stdin.listenerCount('data'),
		close: process.stdin.listenerCount('close'),
		error: process.stdin.listenerCount('error'),
	}
}

/** Captures the process signal listener identities. */
export function readSignals() {
	return {
		SIGINT: process.listenerCount('SIGINT'),
		SIGTERM: process.listenerCount('SIGTERM'),
	}
}

/** Builds repeated conditional-type work for elapsed-time assertions. */
export function createHeavyDraft(index: number): Draft {
	const rows = [
		'type Digit = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9',
		'type Pair = `${Digit}${Digit}`',
		'type Quad = `${Pair}${Pair}`',
		'type Step0 = Quad',
	]
	rows.push(
		...Array.from({ length: 100 }, (_, position) => {
			const step = position + 1
			return `type Step${step} = Exclude<Step${step - 1}, '${String(step).padStart(4, '0')}'>`
		}),
	)
	rows.push(`export const HEAVY_${index}: Step100 = '9999'`)
	return { path: `src/core/probe-heavy-${index}.ts`, text: `${rows.join('\n')}\n` }
}

/** Reads the elapsed values from the Verdict contract example. */
export function readDocumentedTimings(): readonly number[] {
	const contract = readFileSync(resolve(fileURLToPath(WORKSPACE_ROOT), 'src/core/types.ts'), 'utf8')
	const start = contract.indexOf('const verdict: Verdict = {')
	const end = contract.indexOf('export interface Verdict', start)
	return [...contract.slice(start, end).matchAll(/elapsed: (\d+)/g)].map((match) =>
		Number(match[1]),
	)
}

/** Returns the longest elapsed time among the stage results. */
export function computeSlowestStageResult(results: readonly StageResult[]): number {
	return Math.max(...results.map((result) => result.elapsed))
}

/** Checks whether mkfifo creates an owned FIFO on this host. */
export function readFIFOGate(name: string): boolean {
	const scratch = createScratch({ prefix: 'probe-runtime-gate-' })
	try {
		const path = resolve(scratch.path, name)
		if (spawnSync('mkfifo', [path]).status !== 0) return false
		return existsSync(path) && lstatSync(path).isFIFO()
	} finally {
		scratch.destroy()
	}
}

/** Reads the host's refusal when writing to closed child input. */
export async function readInputRefusal(signal?: NodeJS.Signals): Promise<string | undefined> {
	const child = spawn(process.execPath, ['-e', PROBE_INPUT_CLOSER], {
		stdio: ['pipe', 'pipe', 'ignore'],
	})
	// A host that does break the pipe reports it on the stream as well as on the write, and an
	// unheard `error` event there would end the run instead of the write.
	child.stdin.on('error', () => {})
	const closed = new Promise<void>((settle) => {
		child.stdout.on('data', () => settle())
	})
	const ended = new Promise<void>((settle) => {
		child.on('exit', () => settle())
	})
	child.stdin.write('open\n')
	await closed
	if (signal !== undefined) {
		child.kill(signal)
		await ended
	}
	const refusal = await new Promise<string | undefined>((settle) => {
		child.stdin.write('next\n', (error) => {
			if (error === null || error === undefined) {
				settle(undefined)
				return
			}
			settle('code' in error && typeof error.code === 'string' ? error.code : error.message)
		})
	})
	// The control already ended this child, so only the measured run leaves one to end.
	if (signal === undefined) child.kill('SIGKILL')
	await ended
	return refusal
}

/** Reads whether successive writes settle against an unread child pipe. */
export async function readPipeWrites(
	first: number,
	second: number,
): Promise<readonly [boolean, boolean]> {
	const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 10_000)'], {
		stdio: ['pipe', 'ignore', 'ignore'],
	})
	child.stdin.on('error', () => {})
	const settled = new ProbeObservation(false)
	const following = new ProbeObservation(false)
	child.stdin.write(Buffer.alloc(first, 0x61), () => {
		settled.value = true
	})
	await waitForDelay(200)
	child.stdin.write(Buffer.alloc(second, 0x62), () => {
		following.value = true
	})
	await waitForDelay(200)
	child.kill('SIGKILL')
	return [settled.value, following.value]
}

/** Finds a payload that settles while the following close-sized write remains pending. */
export async function readStallPayload(): Promise<number | undefined> {
	const high = await findProbePipeLimit(4_096, 4_194_304)
	const payload = high + 8_192
	const [settled, following] = await readPipeWrites(payload, 200)
	return settled && !following ? payload : undefined
}

/** Creates a workspace with the installed Oxlint binary and selection overrides. */
export function createLintWorkspace(): ScratchInterface {
	return createScratch({
		files: {
			...createLintFixture({
				binary: resolveWorkspaceBinary(fileURLToPath(WORKSPACE_ROOT), 'oxlint'),
			}).files,
			'.oxlintrc.json': `${JSON.stringify({
				rules: { 'no-debugger': 'error' },
				overrides: [
					{ files: ['configs/**'], rules: { 'no-debugger': 'off' } },
					{ files: ['guides/candidate*.ts'], rules: { 'no-debugger': 'off' } },
					{ files: ['lib/exempt.ts'], rules: { 'no-debugger': 'off' } },
				],
			})}\n`,
		},
	})
}

/** Reads the result record from a JSON-RPC response line. */
export function readAnswer(line: string): Readonly<Record<string, JSONValue>> | undefined {
	const message: unknown = JSON.parse(line)
	if (!isJSONObject(message)) return undefined
	const answer = message['result']
	return isJSONObject(answer) ? answer : undefined
}

/** Indexes answered frames by request id, retaining the latest response to each id. */
export function indexFrames(frames: readonly string[]): ReadonlyMap<number, string> {
	return new Map(
		Iterator.from(frames).flatMap((frame) => {
			const message: unknown = JSON.parse(frame)
			return isJSONObject(message) && typeof message['id'] === 'number'
				? [[message['id'], frame] as const]
				: []
		}),
	)
}

/** Reads the text from a result containing exactly one text block. */
export function readProbeContent(answer: Readonly<Record<string, JSONValue>>): string | undefined {
	const content = answer['content']
	if (!Array.isArray(content) || content.length !== 1) return undefined
	const block = content[0]
	if (!isJSONObject(block) || block['type'] !== 'text') return undefined
	const text = block['text']
	return typeof text === 'string' ? text : undefined
}

/** Collects response lines until the requested frame count arrives. */
export async function readFrames(output: Interface, expected: number): Promise<readonly string[]> {
	const frames: string[] = []
	for await (const line of output) {
		if (line.trim() !== '') frames.push(line)
		if (frames.length === expected) break
	}
	return frames
}

/** Builds a bin-entry claim with the supplied control module. */
export function buildClaim(name: string, control: string): Readonly<Record<string, unknown>> {
	const specification = {
		path: `tmp/probes/bin/${name}-runtime.test.ts`,
		text: PROBE_ENTRY_PASSING,
	}
	return {
		project: 'configs/src/tsconfig.core.json',
		case: {
			files: [{ path: `src/core/${name}/constants.ts`, text: PROBE_ENTRY_CLEAN }],
			test: specification,
		},
		control: {
			files: [{ path: `src/core/${name}/constants.ts`, text: control }],
			test: specification,
			stage: 'type',
			reason: 'the source assigns a string to a number',
		},
	}
}

/** Releases a FIFO gate if its nonblocking writer can open. */
export function releaseProbeGate(gate: string): void {
	const descriptor = attempt(() => openSync(gate, constants.O_WRONLY | constants.O_NONBLOCK))
	if (!descriptor.success) return
	try {
		writeSync(descriptor.value, 'release')
	} catch {
	} finally {
		closeSync(descriptor.value)
	}
}

/** Builds a claim whose candidate and control share a module path and test. */
export function buildProbeClaim(id: string, test: Draft, broken: Draft, text: string): Claim {
	return {
		project: 'configs/src/tsconfig.core.json',
		case: { files: [{ path: `src/core/probe-claims-${id}/helpers.ts`, text }], test },
		control: {
			files: [broken],
			test,
			stage: 'type',
			reason: 'the source assigns a string to a number',
		},
	}
}

/** Reads the first nonempty JSON frame after removing terminal cursor controls. */
export async function readProbeTerminalFrame(output: Interface): Promise<unknown> {
	for await (const line of output) {
		const frame = line.replaceAll('\u001b[?25l', '').replaceAll('\u001b[?25h', '')
		if (frame.trim() !== '') return JSON.parse(frame)
	}
	return undefined
}

/** Reads the requested number of nonempty terminal frames after removing cursor controls. */
export async function readProbeTerminalFrames(
	output: Interface,
	expected: number,
): Promise<readonly string[]> {
	const frames: string[] = []
	for await (const line of output) {
		const frame = line.replaceAll('\u001b[?25l', '').replaceAll('\u001b[?25h', '')
		if (frame.trim() !== '') frames.push(frame)
		if (frames.length === expected) break
	}
	return frames
}

/** Starts a type-termination fixture stage only when testing the active inspection phase. */
export async function prepareTypeTermination(
	stage: { start(): Promise<void> },
	phase: (typeof PROBE_TYPE_TERMINATIONS)[number],
): Promise<void> {
	if (phase === 'inspection') await stage.start()
}

/** Sets standard input flowing or paused and returns its prior paused state. */
export function setStandardInputFlow(flowing: boolean): boolean {
	const initial = process.stdin.isPaused()
	if (flowing) process.stdin.resume()
	else process.stdin.pause()
	return initial
}

/** Restores standard input to the recorded prior paused state. */
export function restoreStandardInputFlow(paused: boolean): void {
	if (paused) process.stdin.pause()
	else process.stdin.resume()
}

/** Waits until a ProbeServer or bin entry reaches the requested boot or active case phase. */
export async function waitForProbePhase(
	directory: string,
	phase: 'arming' | 'active' | 'boot' | 'service',
	prefix: string,
	budget = 30_000,
): Promise<void> {
	if (phase === 'arming' || phase === 'boot') {
		await waitForProbeArming(directory)
		return
	}
	await waitForProbeArmed(directory)
	await waitForCondition(
		`the active case ${prefix} to enter ${directory}`,
		() => readDirectoryNames(directory).some((name) => name.startsWith(prefix)),
		{ budget, interval: 10 },
	)
}

/** Terminates a still-running child process with the supplied signal and awaits its exit. */
export async function stopProbeChild(
	child: ChildProcess,
	ended: Promise<Ending>,
	signal: NodeJS.Signals = 'SIGTERM',
): Promise<void> {
	if (child.exitCode !== null || child.signalCode !== null) return
	child.kill(signal)
	await ended
}

/** Refuses missing or stale built entries before a proof starts their processes. */
export function requireProbeBuild(root: string, entries: readonly string[]): void {
	const newest = readdirSync(resolve(root, 'src'), { recursive: true, withFileTypes: true })
		.filter((entry) => entry.isFile())
		.map((entry) => statSync(resolve(entry.parentPath, entry.name)).mtimeMs)
		.reduce<number | undefined>(
			(previous, modified) => (previous === undefined ? modified : Math.max(previous, modified)),
			undefined,
		)
	for (const entry of entries) {
		const built = attempt(() => statSync(entry))
		if (
			!built.success ||
			!built.value.isFile() ||
			(newest !== undefined && built.value.mtimeMs < newest)
		) {
			throw new Error(
				`The built entry ${entry} is missing or older than src/. Run npm run build before this proof.`,
			)
		}
	}
}

/** Builds the packed-copy error recognition proof for a standalone Node process. */
export function createProbeErrorDriver(): string {
	return [
		"import assert from 'node:assert/strict'",
		"import { createRequire } from 'node:module'",
		"import { join } from 'node:path'",
		"import { pathToFileURL } from 'node:url'",
		'const require = createRequire(import.meta.url)',
		'const roots = process.argv.slice(2)',
		"const copies = await Promise.all(roots.flatMap((root) => [import(pathToFileURL(join(root, 'dist/src/core/index.js')).href), require(join(root, 'dist/src/core/index.cjs'))]))",
		'assert.equal(new Set(copies.map((copy) => copy.ProbeError)).size, copies.length)',
		"const brand = Symbol.for('@orkestrel/probe.ProbeError')",
		'for (const source of copies) {',
		"  const error = new source.ProbeError('fixture', { origin: 'claimant', code: 'refused', context: { path: 'fixture.ts' } })",
		"  class Derived extends source.ProbeError { constructor() { super('derived', { origin: 'workspace', code: 'missing' }); Object.defineProperty(this, 'name', { value: 'Derived' }) } }",
		'  const derived = new Derived()',
		"  const lookalike = Object.assign(new Error('fixture'), { origin: 'claimant', code: 'refused' })",
		'  const plain = {}; Object.defineProperty(plain, brand, { value: plain })',
		'  assert.deepEqual(Object.getOwnPropertyDescriptor(error, brand), { value: error, enumerable: false, writable: false, configurable: false })',
		'  for (const target of copies) {',
		'    assert.equal(target.isProbeError(error), true)',
		'    assert.equal(target.isProbeError(derived), true)',
		'    assert.equal(target.isProbeError(lookalike), false)',
		'    assert.equal(target.isProbeError(new Proxy(error, {})), false)',
		'    assert.equal(target.isProbeError(plain), false)',
		"    for (const context of [new class { path = 'fixture.ts' }(), Object.assign(() => {}, { deadline: NaN }), { deadline: Infinity }, { stage: 'runtime' }]) {",
		"      assert.equal(target.isProbeError(new source.ProbeError('context', { origin: 'claimant', code: 'refused', context })), true)",
		'    }',
		"    for (const context of [null, 1, { stage: 'other' }, { path: 1 }, { project: 1 }, { name: 1 }, { deadline: 'slow' }]) {",
		"      assert.equal(target.isProbeError(new source.ProbeError('context', { origin: 'claimant', code: 'refused', context })), false)",
		'    }',
		'  }',
		'}',
	].join('\n')
}

export const PROBE_ENTRY_DELIVERIES = [
	{ signal: 'SIGTERM', phase: 'boot' },
	{ signal: 'SIGINT', phase: 'boot' },
	{ signal: 'SIGTERM', phase: 'service' },
	{ signal: 'SIGINT', phase: 'service' },
] as const

// A bare child that answers a termination signal the way the entry does: a handler that exits 0. It
// announces on its standard output that the handler is installed, so a parent signals it only after
// the handler is in place, and the timer holds it open until the signal arrives.
export const PROBE_ENTRY_HANDLED = [
	"for (const name of ['SIGTERM', 'SIGINT']) process.on(name, () => process.exit(0))",
	"process.stdout.write('armed')",
	'setTimeout(() => {}, 10_000)',
].join('\n')
// The same child with no handler. It cannot exit 0 on a signal, which is what makes it the control
// for the reading that follows.
export const PROBE_ENTRY_UNHANDLED = [
	"process.stdout.write('armed')",
	'setTimeout(() => {}, 10_000)',
].join('\n')
// The module text a claim's case carries, and the text its control carries in place of it. The
// control's annotation refuses the string literal beside it, so the type stage reports one issue.
export const PROBE_ENTRY_CLEAN = "export const VALUE = 'ok'\n"
export const PROBE_ENTRY_BROKEN = "export const VALUE: number = 'bad'\n"
// The same refusal repeated, so the type stage reports an issue per declaration. `@orkestrel/mcp`
// bounds a tool-call result by total enumerable keys as well as by bytes, and a verdict's key count
// grows with the issues its stages report, so this control is what drives the record past the key
// bound the package defaults to.
export const PROBE_ENTRY_WIDE = Array.from(
	{ length: 30 },
	(_, index) => `export const VALUE_${String(index)}: number = 'bad'`,
).join('\n')
// The same refusal repeated past the key bound the server publishes. A whole result costs 44 keys
// plus 11 for each issue, so `PROBE_KEYS` carries a record reporting up to 368 issues; this control
// reports past that, which makes the record the part of the answer that cannot travel.
export const PROBE_ENTRY_WIDER = Array.from(
	{ length: 400 },
	(_, index) => `export const VALUE_${String(index)}: number = 'bad'`,
).join('\n')
// The reserved metadata a current-revision request carries, and extension keys past the installed
// default key bound of 64. `PROBE_KEYS` reaches inbound metadata as well as produced content, so a
// request the default would refuse is admitted here.
export const PROBE_ENTRY_RESERVED = {
	'io.modelcontextprotocol/protocolVersion': '2026-07-28',
	'io.modelcontextprotocol/clientCapabilities': {},
} as const
export const PROBE_ENTRY_EXTENSIONS = Object.fromEntries(
	Array.from({ length: 200 }, (_, index) => [`probe.test/extension-${String(index)}`, index]),
)
// A control whose test throws a message longer than the 4 MiB content bound. The string is built
// inside the child rather than sent to it, so a claim of a few hundred bytes produces a rendering
// the reply cannot carry — which is the one input under which the rendered text is refused too.
export const PROBE_ENTRY_THROWING =
	"import { test } from 'vitest'\ntest('breaks', () => {\n\tthrow new Error('A'.repeat(5_000_000))\n})\n"
// The test text every case phase runs. It asserts against no draft, so a control breaking at the
// type stage and one breaking at the runtime stage differ only in the draft each replaces.
export const PROBE_ENTRY_PASSING =
	"import { expect, test } from 'vitest'\ntest('passes', () => expect(2 + 2).toBe(4))\n"

// A workspace the compiler accepts and this suite can write drafts into. Every scratch below
// declares its own project, so a case reads the configuration it names rather than this package's.
export const PROBE_TYPE_CONFIG =
	'{"compilerOptions":{"module":"ESNext","moduleResolution":"Bundler","target":"ESNext","types":[],"strict":true},"include":["src/**/*.ts"]}\n'

// The Oxlint language server every claim here is answered by. Its own exit budget sits above the
// longest row's timeout, so a row reads the ending it drove rather than the server leaving on its
// own. The `stall-lint` marker file silences every document, which is what holds the probe's boot
// control past its deadline; the text marker `PROBE_SILENT` silences one document, which holds a
// claim's candidate while the boot controls still answer.
export const PROBE_STALL_SERVER = createLintFixture({ budget: 300_000 })

// The same server, publishing one document's diagnostics a tenth of a second after admitting it and
// recording each session in `probe-lint.log`. A coordinator that admits two inspections at once
// leaves a count above one in that record; one that admits them out of order leaves the sessions
// transposed.
export const PROBE_ORDERED_SERVER = createLintFixture({ budget: 300_000, delay: 100 })

// The stage inspects only under a bound its caller supplies, and most rows here measure something
// other than that bound. Each of those supplies a signal that never aborts, so the row reads the
// stage's own answer rather than a deadline of its own making. A row whose subject is the bound
// arms its own signal instead.
export const PROBE_LINT_UNBOUNDED: AbortSignal = new AbortController().signal

// The close notification the client writes for one document, rounded up from its framing, its
// method, and a scratch-directory URI. The stall reading uses it as the follow-up write, so the
// size it searches for is the size that holds exactly this write.
export const PROBE_LINT_CLOSE_WRITE = 200

// The workspace every row here drives the stage against, carrying the shared protocol-faithful
// Oxlint language server. `createLintFixture` states which marker selects which conversation.
export const PROBE_LINT_FIXTURE = createLintFixture().files

export const PROBE_LINT_PASSING = "import { test } from 'vitest'\ntest('passes', () => {})\n"

// A resident host that drives the real stage outside Vitest, so an unhandled rejection ends a
// process whose exit code a test can read. Node stops at the `.js` specifiers the source compiles
// against, so the host registers the one resolution rule that maps them onto the TypeScript files
// beside them; it replaces no project behaviour.
export const PROBE_LINT_HOST = [
	"import { readFileSync } from 'node:fs'",
	"import { registerHooks } from 'node:module'",
	"import { pathToFileURL } from 'node:url'",
	'const [, , stage, workspace] = process.argv',
	// The stage is loaded as source in a bare host, so this hook stands in for what the workspace's
	// own resolver and the published build each do for it: the extension the source writes, and the
	// core entry the server bundle externalizes `@src/core` to.
	"const root = new URL('../../../', pathToFileURL(stage))",
	"const owned = new URL('src/', root).href",
	'registerHooks({',
	'\tresolve(specifier, context, next) {',
	'\t\tconst inside = context.parentURL !== undefined && context.parentURL.startsWith(owned)',
	"\t\tif (inside && specifier.startsWith('.') && specifier.endsWith('.js')) {",
	"\t\t\treturn next(specifier.slice(0, -3) + '.ts', context)",
	'\t\t}',
	"\t\tif (specifier === '@src/core') {",
	"\t\t\treturn next(new URL('src/core/index.ts', root).href, context)",
	'\t\t}',
	'\t\treturn next(specifier, context)',
	'\t},',
	'})',
	'const { LintStage } = await import(pathToFileURL(stage).href)',
	"const text = \"import { test } from 'vitest'\\ntest('passes', () => {})\\n\"",
	'const dead = new LintStage(workspace)',
	// The host arms nothing: every inspection here is measured by the ending its server takes, so the
	// bound each one carries must never be what ends it.
	'const open = { signal: new AbortController().signal }',
	"await dead.inspect({ files: [], test: { path: 'tests/src/server/host-warm.test.ts', text } }, open)",
	"const announced = readFileSync(workspace + '/server.pid', 'utf8')",
	"process.kill(Number.parseInt(announced, 10), 'SIGKILL')",
	'await new Promise((settle) => setTimeout(settle, 250))',
	'const refused = await dead',
	"\t.inspect({ files: [], test: { path: 'tests/src/server/host-dead.test.ts', text } }, open)",
	'\t.then(() => undefined, (error) => error.message)',
	"if (refused === undefined) throw new Error('the inspection resolved against a dead server')",
	'await dead.destroy()',
	'const live = new LintStage(workspace)',
	"const result = await live.inspect({ files: [], test: { path: 'tests/src/server/host-live.test.ts', text } }, open)",
	'await live.destroy()',
	'await new Promise((settle) => setTimeout(settle, 300))',
	"console.log('refused ' + refused)",
	"console.log('settled ' + result.stage + ' ' + result.issues.length)",
].join('\n')

/** Lists the fault-code categories evaluated by the name-refusal matrix. */
export const PROBE_REFUSAL_CODES = Object.freeze([
	'ENAMETOOLONG',
	'ERR_INVALID_ARG_VALUE',
	'ENOENT',
	'other',
] as const)

/** Lists the parent-directory states evaluated by the name-refusal matrix. */
export const PROBE_REFUSAL_PARENTS = Object.freeze(['directory', 'absent'] as const)

/** Observes `isRefusedName` across every fault code, NUL presence, and parent state combination. */
export function observeRefusalCases(): readonly MatrixCase[] {
	const scratch = createScratch({ prefix: 'probe-refusal-matrix-' })
	try {
		const existing = scratch.ensure('existing')
		const missing = resolve(scratch.path, 'missing')
		const subjects = buildMatrixSubjects({
			code: PROBE_REFUSAL_CODES,
			nul: [true, false],
			parent: PROBE_REFUSAL_PARENTS,
		})
		return filterMatrixDistinct(
			subjects.map((subject) => {
				const directory = subject['parent'] === 'directory' ? existing : missing
				const filename = subject['nul'] === true ? 'bad\0.test.ts' : 'clean.test.ts'
				const code = subject['code'] === 'other' ? 'EACCES' : String(subject['code'])
				const error = Object.assign(new Error('fixture fault'), { code })
				return {
					label: JSON.stringify(subject),
					subject,
					observed: {
						refused: isRefusedName(resolve(directory, filename), error) ? 'yes' : 'no',
					},
				}
			}),
		)
	} finally {
		scratch.destroy()
	}
}

/** Lists the lifecycle states of `LintStage`. */
export const PROBE_STAGE_STATES = Object.freeze([
	'idle',
	'warming',
	'ready',
	'failed',
	'destroyed',
] as const)

/** Lists the lifecycle events of `LintStage`. */
export const PROBE_STAGE_EVENTS = Object.freeze([
	'start',
	'settle',
	'fail',
	'inspect',
	'destroy',
] as const)

/** Drives real `LintStage` instances across reachable lifecycle transitions and observes outcomes. */
export async function observeLifecycleCases(): Promise<readonly MatrixCase[]> {
	const cases: MatrixCase[] = []
	const subject = {
		files: [],
		test: { path: 'tests/src/server/matrix-lifecycle.test.ts', text: PROBE_LINT_PASSING },
	}
	const open = { signal: PROBE_LINT_UNBOUNDED }

	// 1. idle -> warming (start), warming -> warming (start, inspect), warming -> destroyed (destroy)
	const silentWarmScratch = createScratch({ files: PROBE_LINT_FIXTURE })
	silentWarmScratch.write('silent-initialize', '')
	const silentWarm = new LintStage(silentWarmScratch.path)
	try {
		const started = silentWarm.start()
		void started.catch(() => {})
		const startState = await Promise.race([
			started.then(
				() => 'settled',
				() => 'rejected',
			),
			waitForDelay(20).then(() => 'pending'),
		])
		cases.push({
			label: 'idle + start',
			subject: { from: 'idle', event: 'start' },
			observed: { to: 'warming', result: startState },
		})
		const joinedStart = silentWarm.start()
		cases.push({
			label: 'warming + start',
			subject: { from: 'warming', event: 'start' },
			observed: { to: 'warming', result: joinedStart === started ? 'joined' : 'diverged' },
		})
		const joinedInspect = silentWarm.inspect(subject, open)
		void joinedInspect.catch(() => {})
		const inspectState = await Promise.race([
			joinedInspect.then(
				() => 'settled',
				() => 'rejected',
			),
			waitForDelay(20).then(() => 'joined'),
		])
		cases.push({
			label: 'warming + inspect',
			subject: { from: 'warming', event: 'inspect' },
			observed: { to: 'warming', result: inspectState },
		})
		await silentWarm.destroy()
		cases.push({
			label: 'warming + destroy',
			subject: { from: 'warming', event: 'destroy' },
			observed: { to: 'destroyed', result: 'settled' },
		})
		await joinedInspect.catch(() => {})
	} finally {
		await silentWarm.destroy()
		silentWarmScratch.destroy()
	}

	// 2. idle -> warming (inspect)
	const silentInspectScratch = createScratch({ files: PROBE_LINT_FIXTURE })
	silentInspectScratch.write('silent-initialize', '')
	const silentInspect = new LintStage(silentInspectScratch.path)
	try {
		const pendingInspect = silentInspect.inspect(subject, open)
		void pendingInspect.catch(() => {})
		const state = await Promise.race([
			pendingInspect.then(
				() => 'settled',
				() => 'rejected',
			),
			waitForDelay(20).then(() => 'pending'),
		])
		cases.push({
			label: 'idle + inspect',
			subject: { from: 'idle', event: 'inspect' },
			observed: { to: 'warming', result: state },
		})
		await silentInspect.destroy()
		await pendingInspect.catch(() => {})
	} finally {
		await silentInspect.destroy()
		silentInspectScratch.destroy()
	}

	// 3. idle -> destroyed (destroy), destroyed -> destroyed (start, inspect, destroy)
	const idleScratch = createScratch({ files: PROBE_LINT_FIXTURE })
	const idleStage = new LintStage(idleScratch.path)
	try {
		const closing = idleStage.destroy()
		await closing
		cases.push({
			label: 'idle + destroy',
			subject: { from: 'idle', event: 'destroy' },
			observed: { to: 'destroyed', result: 'settled' },
		})
		const destroyedStart = await idleStage.start().then(
			() => 'settled',
			(error: unknown) =>
				isProbeError(error) && error.code === 'destroyed' ? 'destroyed' : 'other',
		)
		cases.push({
			label: 'destroyed + start',
			subject: { from: 'destroyed', event: 'start' },
			observed: { to: 'destroyed', result: destroyedStart },
		})
		const destroyedInspect = await idleStage.inspect(subject, open).then(
			() => 'settled',
			(error: unknown) =>
				isProbeError(error) && error.code === 'destroyed' ? 'destroyed' : 'other',
		)
		cases.push({
			label: 'destroyed + inspect',
			subject: { from: 'destroyed', event: 'inspect' },
			observed: { to: 'destroyed', result: destroyedInspect },
		})
		const repeatDestroy = idleStage.destroy()
		await repeatDestroy
		cases.push({
			label: 'destroyed + destroy',
			subject: { from: 'destroyed', event: 'destroy' },
			observed: { to: 'destroyed', result: repeatDestroy === closing ? 'settled' : 'diverged' },
		})
	} finally {
		await idleStage.destroy()
		idleScratch.destroy()
	}

	// 4. warming -> ready (settle), ready -> ready (start, inspect), ready -> destroyed (destroy)
	const readyScratch = createScratch({ files: PROBE_LINT_FIXTURE })
	const readyStage = new LintStage(readyScratch.path)
	try {
		await readyStage.start()
		cases.push({
			label: 'warming + settle',
			subject: { from: 'warming', event: 'settle' },
			observed: { to: 'ready', result: 'ready' },
		})
		await readyStage.start()
		cases.push({
			label: 'ready + start',
			subject: { from: 'ready', event: 'start' },
			observed: { to: 'ready', result: 'settled' },
		})
		const result = await readyStage.inspect(subject, open)
		cases.push({
			label: 'ready + inspect',
			subject: { from: 'ready', event: 'inspect' },
			observed: {
				to: 'ready',
				result: result.stage === 'lint' && result.issues.length === 0 ? 'settled' : 'unexpected',
			},
		})
		await readyStage.destroy()
		cases.push({
			label: 'ready + destroy',
			subject: { from: 'ready', event: 'destroy' },
			observed: { to: 'destroyed', result: 'settled' },
		})
	} finally {
		await readyStage.destroy()
		readyScratch.destroy()
	}

	// 5. warming -> failed (fail), failed -> failed (start, inspect), failed -> destroyed (destroy)
	const failedScratch = createScratch({ files: { 'package.json': '{}\n' } })
	const failedStage = new LintStage(failedScratch.path)
	try {
		const initialFail = await failedStage.start().then(
			() => 'settled',
			() => 'rejected',
		)
		cases.push({
			label: 'warming + fail',
			subject: { from: 'warming', event: 'fail' },
			observed: { to: 'failed', result: initialFail },
		})
		const repeatStart = await failedStage.start().then(
			() => 'settled',
			() => 'rejected',
		)
		cases.push({
			label: 'failed + start',
			subject: { from: 'failed', event: 'start' },
			observed: { to: 'failed', result: repeatStart },
		})
		const failedInspect = await failedStage.inspect(subject, open).then(
			() => 'settled',
			() => 'rejected',
		)
		cases.push({
			label: 'failed + inspect',
			subject: { from: 'failed', event: 'inspect' },
			observed: { to: 'failed', result: failedInspect },
		})
		await failedStage.destroy()
		cases.push({
			label: 'failed + destroy',
			subject: { from: 'failed', event: 'destroy' },
			observed: { to: 'destroyed', result: 'settled' },
		})
	} finally {
		await failedStage.destroy()
		failedScratch.destroy()
	}

	return filterMatrixDistinct(cases)
}

/** Locates the directory holding tracked bounded TLA-ts concurrency specifications. */
export const PROBE_TLA_DIRECTORY = resolve(fileURLToPath(WORKSPACE_ROOT), 'tests/fixtures/tla')

/** Lists every tracked TLA-ts specification with its invariants, state budget, and negative controls. */
export const PROBE_TLA_CASES: readonly TLACase[] = Object.freeze([
	Object.freeze({
		name: 'probeProveDestroy',
		subjects: Object.freeze(['src/server/Probe.ts']),
		deadlock: false,
		invariants: Object.freeze(['noProveEmitAfterDestroy', 'noVerdictAfterDestroy']),
		states: 16,
		controls: Object.freeze([
			Object.freeze({
				target: 'noProveEmitAfterDestroy',
				from: "if (state.phase !== 'inspecting') return\n\tif (state.closing === 'yes') return\n\tstate.phase = 'emitted'",
				to: "if (state.phase !== 'inspecting') return\n\tstate.phase = 'emitted'",
			}),
			Object.freeze({
				target: 'noVerdictAfterDestroy',
				from: "if (state.phase !== 'emitted') return\n\tif (state.closing === 'yes') return\n\tstate.phase = 'returned'",
				to: "if (state.phase !== 'emitted') return\n\tstate.phase = 'returned'",
			}),
		]),
	}),
	Object.freeze({
		name: 'lintStageDraftLoop',
		subjects: Object.freeze(['src/server/stages/LintStage.ts']),
		deadlock: false,
		invariants: Object.freeze(['noResultAfterDestroy', 'noRevisionBumpOnAbortedDraft']),
		states: 32,
		controls: Object.freeze([
			Object.freeze({
				target: 'noResultAfterDestroy',
				from: "if (state.phase !== 'between' && state.phase !== 'draft2') return\n\tif (state.closing === 'yes') return\n\tstate.phase = 'returned'",
				to: "if (state.phase !== 'between' && state.phase !== 'draft2') return\n\tstate.phase = 'returned'",
			}),
			Object.freeze({
				target: 'noRevisionBumpOnAbortedDraft',
				from: "if (state.closing === 'yes') return\n\tif (state.aborted === 'yes') return\n\tstate.phase = 'draft2'",
				to: "if (state.closing === 'yes') return\n\tstate.phase = 'draft2'",
			}),
		]),
	}),
	Object.freeze({
		name: 'probeServerConstruction',
		subjects: Object.freeze(['src/server/ProbeServer.ts']),
		deadlock: false,
		invariants: Object.freeze(['noStartAfterDestroy', 'destroyReleasesConstructedProbe']),
		states: 16,
		controls: Object.freeze([
			Object.freeze({
				target: 'noStartAfterDestroy',
				from: "if (state.phase !== 'constructed') return\n\tif (state.closing === 'yes') return\n\tstate.phase = 'started'",
				to: "if (state.phase !== 'constructed') return\n\tstate.phase = 'started'",
			}),
			Object.freeze({
				target: 'destroyReleasesConstructedProbe',
				from: "state.released = 'yes'\n\tstate.phase = 'closed'",
				to: "state.phase = 'closed'",
			}),
		]),
	}),
])
