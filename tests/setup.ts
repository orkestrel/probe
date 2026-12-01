import type { MatrixCase, MatrixSubject } from '@orkestrel/test'
import type { StageResult, Draft, Issue, Project, Stage, Toolchain, Verdict } from '@src/core'
import { PROBE_STAGES, computeReceipt, isProbeError } from '@src/core'
import { buildMatrixSubjects, filterMatrixDistinct, resolveRoot } from '@orkestrel/test'

export const WORKSPACE_ROOT = resolveRoot(import.meta)

/** Holds the latest observation made by the callbacks of one test. */
export class ProbeObservation<T> {
	#value: T

	constructor(value: T) {
		this.#value = value
	}

	get value(): T {
		return this.#value
	}

	set value(value: T) {
		this.#value = value
	}
}

/** Builds every stage of a control with issues assigned to its selected stage. */
export function buildControl(stage: Stage, issues: readonly Issue[]): readonly StageResult[] {
	return PROBE_STAGES.map((name) => ({
		stage: name,
		elapsed: 1,
		issues: name === stage ? issues : [],
	}))
}

/** Removes comments before inspecting failure construction syntax. */
export function stripComments(source: string): string {
	return source
		.replaceAll(/\/\*[\s\S]*?\*\//g, '')
		.split(/\r\n|\n/)
		.filter((line) => !line.trimStart().startsWith('//'))
		.join('\n')
}

/** Names source failure constructions outside the package error contract. */
export function findBareErrors(source: string, path: string): readonly string[] {
	const text = stripComments(source)
	// The MCP handshake answers in the protocol's error type.
	const factory =
		path === '../../../src/server/errors.ts'
			? /^export function createHandshakeError\(error: ProbeError\): MCPError \{\s*return (new\s+MCPError\s*\()/m.exec(
					text,
				)
			: null
	const sanctioned =
		factory === null || factory[1] === undefined
			? undefined
			: factory.index + factory[0].length - factory[1].length
	return [...text.matchAll(/\b(throw\s+)?new\s+([A-Za-z_][\w]*)\s*\(/g)]
		.filter((match) =>
			match[2] === 'MCPError'
				? match.index !== sanctioned
				: match[1] !== undefined && match[2] !== 'ProbeError',
		)
		.map((match) => `${path} ${match[2] ?? ''}`)
}

/** Describes the ownership and condition of a caught probe failure. */
export function describeFailure(value: unknown): string {
	if (!isProbeError(value)) return `unclassified ${String(value)}`
	return `${value.origin}/${value.code}`
}

/** Varies a draft by a comment without changing its executable behavior. */
export function varyDraft(draft: Draft): Draft {
	return { path: draft.path, text: `${draft.text}// the control, one comment apart\n` }
}

export const PROBE_EXAMPLE_TOOLCHAIN: Toolchain = {
	typescript: '6.0.3',
	oxlint: '1.79.0',
	vitest: '4.1.11',
}
export const PROBE_EXAMPLE_PROJECT: Project = {
	path: 'configs/src/tsconfig.core.json',
	digest: 'd61f11b52460b1c6707cfac2c6078d59',
}
// The token the package documents, reproduced here as a literal rather than rebuilt from the
// constants the source joins: a token assembled the way `computeReceipt` assembles it would match
// whatever `computeReceipt` returned.
export const PROBE_EXAMPLE_TOKEN =
	'probe:6ca20c3bff623031d3955b9d1a76d71d:type:typescript@6.0.3:oxlint@1.79.0:vitest@4.1.11:configs/src/tsconfig.core.json@d61f11b52460b1c6707cfac2c6078d59'

export const PROBE_EXAMPLE_ISSUE: Issue = {
	origin: 'claimant',
	path: 'src/core/greeting.ts',
	message: 'not assignable',
}

/** Lists the boolean values shared by receipt decision condition axes. */
export const PROBE_RECEIPT_BOOLEANS = Object.freeze([true, false] as const)

/** Builds a real Verdict exercising the five independent boolean receipt conditions. */
export function buildReceiptVerdict(subject: MatrixSubject, stage: Stage): Verdict {
	const ran = subject['ran'] === true
	const clean = subject['clean'] === true
	const faulted = subject['faulted'] === true
	const broke = subject['broke'] === true
	const stayed = subject['stayed'] === true
	const other = PROBE_STAGES.find((name) => name !== stage) ?? 'lint'
	const caseResults: StageResult[] = PROBE_STAGES.filter((name) => ran || name !== other).map(
		(name, index) => ({
			stage: name,
			elapsed: 1,
			issues:
				!clean && index === 0
					? [{ origin: 'workspace', path: 'tsconfig.json', message: 'workspace fault' }]
					: [],
		}),
	)
	const controlResults: StageResult[] = PROBE_STAGES.map((name) => {
		const issues: Issue[] = []
		if (name === stage && broke) {
			issues.push({ origin: 'claimant', path: 'src/core/claim.ts', message: 'claimant broke' })
		}
		if (name === other && !stayed) {
			issues.push({ origin: 'claimant', path: 'src/core/other.ts', message: 'control drifted' })
		}
		if (name === stage && faulted) {
			issues.push({
				origin: 'instrument',
				path: 'src/core/instrument.ts',
				message: 'instrument fault',
			})
		}
		return { stage: name, elapsed: 1, issues }
	})
	return {
		id: '88a5addc-7d33-40dc-9a5a-104b71f8787d',
		digest: '6ca20c3bff623031d3955b9d1a76d71d',
		toolchain: PROBE_EXAMPLE_TOOLCHAIN,
		project: PROBE_EXAMPLE_PROJECT,
		case: caseResults,
		control: controlResults,
		elapsed: 10,
	}
}

/** Observes `computeReceipt` across every boolean condition combination and stage. */
export function observeReceiptCases(): readonly MatrixCase[] {
	const subjects = buildMatrixSubjects({
		ran: PROBE_RECEIPT_BOOLEANS,
		clean: PROBE_RECEIPT_BOOLEANS,
		faulted: PROBE_RECEIPT_BOOLEANS,
		broke: PROBE_RECEIPT_BOOLEANS,
		stayed: PROBE_RECEIPT_BOOLEANS,
	})
	return filterMatrixDistinct(
		PROBE_STAGES.flatMap((stage) =>
			subjects.map((subject) => ({
				label: `${stage}:${JSON.stringify(subject)}`,
				subject,
				observed: {
					minted:
						computeReceipt(buildReceiptVerdict(subject, stage), stage) === undefined ? 'no' : 'yes',
				},
			})),
		),
	)
}
