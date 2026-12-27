import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
	buildDistributionCases,
	checkDistributionBrowser,
	createDistributionSuite,
	readDistributionOutput,
	runDistributionNode,
	writeDistributionFile,
} from './setupDistribution.js'
import { createProbeErrorDriver } from './setupServer.js'

const DISTRIBUTION_SUITE = createDistributionSuite()

describe('installed package consumer', () => {
	const cases = buildDistributionCases(DISTRIBUTION_SUITE).map((row) => [row.label, row] as const)

	beforeAll(() => DISTRIBUTION_SUITE.start())

	afterAll(() => DISTRIBUTION_SUITE.destroy())

	it.for(cases)('proves the package %s', async ([, row], context) => {
		const observation = await row.observe(context)
		expect(observation.actual).toStrictEqual(observation.expected)
	})

	it('publishes what it declares to a real browser [requires a browser]', async (context) => {
		expect(await checkDistributionBrowser(DISTRIBUTION_SUITE.read(context), context)).toStrictEqual(
			[],
		)
	})

	it('recognizes errors across distinct packed copies and module formats [requires the registry]', (context) => {
		const stage = DISTRIBUTION_SUITE.read(context)
		const duplicate = join(stage.consumer, 'copies', 'probe')
		cpSync(stage.installed, duplicate, { recursive: true })
		const driver = join(stage.consumer, 'probe-errors.mjs')
		writeDistributionFile(driver, createProbeErrorDriver())
		const result = runDistributionNode([driver, stage.installed, duplicate], stage.consumer)
		expect({ status: result.status, output: readDistributionOutput(result) }).toMatchObject({
			status: 0,
		})
	})
})
