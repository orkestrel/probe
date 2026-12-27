// Browser test commands for `@orkestrel/probe/browser`. Serves TypeScript 6.0.3 and its `.d.ts`
// standard library map over loopback with CORS and `Cross-Origin-Resource-Policy: cross-origin`
// headers so a `crossOriginIsolated` Chromium page and its classic `blob:` worker read them cleanly.
import type { BrowserCommandContext, BrowserConfigOptions } from 'vitest/node'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'

/** Holds the cross-origin response headers required under `COEP: require-corp`. */
export const HARNESS_HEADERS: Readonly<Record<string, string>> = Object.freeze({
	'access-control-allow-origin': '*',
	'access-control-allow-methods': 'GET, HEAD, OPTIONS',
	'access-control-expose-headers': 'cross-origin-resource-policy, content-length',
	'cross-origin-resource-policy': 'cross-origin',
})

/** Carries the loopback URLs served for one Vitest browser test run. */
export interface ServedCompilerFixture {
	readonly origin: string
	readonly compilerUrl: string
	readonly libraryUrl: string
	readonly absentUrl: string
}

const SERVER_STATE: { fixture?: ServedCompilerFixture; start?: Promise<ServedCompilerFixture> } = {}

function loadCompilerPayload(root: string): { readonly script: Buffer; readonly libs: Buffer } {
	const libDir = join(root, 'node_modules', '@typescript', 'old', 'lib')
	const scriptPath = join(libDir, 'typescript.js')
	if (!existsSync(scriptPath)) {
		throw new Error(`Missing TypeScript 6 bundle at ${scriptPath}`)
	}
	const script = readFileSync(scriptPath)
	const libMap: Record<string, string> = {}
	for (const entry of readdirSync(libDir)) {
		if (!entry.startsWith('lib.') || !entry.endsWith('.d.ts')) continue
		libMap[entry] = readFileSync(join(libDir, entry), 'utf8')
	}
	return { script, libs: Buffer.from(JSON.stringify(libMap), 'utf8') }
}

/**
 * Starts (or reuses) a loopback HTTP server serving `typescript.js` and the `.d.ts` JSON map.
 *
 * @param context - Vitest browser command context
 * @returns The loopback URLs for the compiler script, library JSON map, and a guaranteed 404 path
 */
export async function serveCompiler(
	context: BrowserCommandContext,
): Promise<ServedCompilerFixture> {
	if (SERVER_STATE.fixture !== undefined) return SERVER_STATE.fixture
	if (SERVER_STATE.start !== undefined) return SERVER_STATE.start
	const root = context.project.config.root
	const task = new Promise<ServedCompilerFixture>((resolve, reject) => {
		const payload = loadCompilerPayload(root)
		const server = createServer((req, res) => {
			if (req.method === 'OPTIONS') {
				res.writeHead(204, HARNESS_HEADERS)
				res.end()
				return
			}
			const path = req.url ?? '/'
			if (path === '/typescript.js') {
				res.writeHead(200, {
					...HARNESS_HEADERS,
					'content-type': 'text/javascript; charset=utf-8',
					'content-length': String(payload.script.byteLength),
				})
				res.end(req.method === 'HEAD' ? undefined : payload.script)
				return
			}
			if (path === '/ts-libs.json') {
				res.writeHead(200, {
					...HARNESS_HEADERS,
					'content-type': 'application/json; charset=utf-8',
					'content-length': String(payload.libs.byteLength),
				})
				res.end(req.method === 'HEAD' ? undefined : payload.libs)
				return
			}
			const body = Buffer.from('not found', 'utf8')
			res.writeHead(404, {
				...HARNESS_HEADERS,
				'content-type': 'text/plain; charset=utf-8',
				'content-length': String(body.byteLength),
			})
			res.end(body)
		})
		server.on('error', reject)
		server.unref()
		server.listen(0, '127.0.0.1', () => {
			const address = server.address()
			if (address === null || typeof address === 'string') {
				reject(new Error('Expected TCP loopback address for compiler fixture server'))
				return
			}
			const origin = `http://127.0.0.1:${address.port}`
			const fixture: ServedCompilerFixture = {
				origin,
				compilerUrl: `${origin}/typescript.js`,
				libraryUrl: `${origin}/ts-libs.json`,
				absentUrl: `${origin}/absent`,
			}
			SERVER_STATE.fixture = fixture
			resolve(fixture)
		})
	})
	SERVER_STATE.start = task
	return task
}

export const commands: Readonly<NonNullable<BrowserConfigOptions['commands']>> = Object.freeze({
	serveCompiler,
})
