import { isRecord, isString } from '@orkestrel/contract'
import { describe, expect, it } from 'vitest'
import { acquireCompilerFixture } from './setupBrowser.js'

describe('browser compiler fixture', () => {
	it('serves typescript.js, lib.es2022.d.ts, and a 404 absent path with CORP headers', async () => {
		const fixture = await acquireCompilerFixture()
		const scriptRes = await fetch(fixture.compilerUrl)
		expect(scriptRes.status).toBe(200)
		expect(scriptRes.headers.get('cross-origin-resource-policy')).toBe('cross-origin')
		const scriptText = await scriptRes.text()
		expect(scriptText.length).toBeGreaterThan(100_000)

		const libRes = await fetch(fixture.libraryUrl)
		expect(libRes.status).toBe(200)
		expect(libRes.headers.get('cross-origin-resource-policy')).toBe('cross-origin')
		const libPayload: unknown = await libRes.json()
		expect(isRecord(libPayload)).toBe(true)
		expect(isRecord(libPayload) && isString(libPayload['lib.es2022.d.ts'])).toBe(true)

		const absentRes = await fetch(fixture.absentUrl)
		expect(absentRes.status).toBe(404)
	})
})
