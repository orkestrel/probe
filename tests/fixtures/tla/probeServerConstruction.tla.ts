// Traces: src/server/ProbeServer.ts:128-195
// Traces: src/server/ProbeServer.ts:267-283

interface ProbeServerConstructionState {
	phase: 'idle' | 'constructing' | 'constructed' | 'started' | 'closed'
	closing: 'no' | 'yes'
	closingFlag: 'no' | 'yes'
	startedAfterDestroy: 'no' | 'yes'
	released: 'no' | 'yes'
}

const state: ProbeServerConstructionState = {
	phase: 'idle',
	closing: 'no',
	closingFlag: 'no',
	startedAfterDestroy: 'no',
	released: 'no',
}

export function beginConstruct(): void {
	if (state.phase !== 'idle' || state.closing === 'yes') return
	state.phase = 'constructing'
}

export function destroyDuringConstruct(): void {
	if (state.phase !== 'constructing' || state.closing === 'yes') return
	state.closing = 'yes'
	state.closingFlag = 'yes'
}

export function finishConstruct(): void {
	if (state.phase !== 'constructing') return
	state.phase = 'constructed'
}

export function startProbe(): void {
	if (state.phase !== 'constructed') return
	if (state.closing === 'yes') return
	state.phase = 'started'
	state.startedAfterDestroy = state.closingFlag
}

export function releaseOnDestroy(): void {
	if (state.phase !== 'constructed' || state.closing !== 'yes') return
	state.released = 'yes'
	state.phase = 'closed'
}

export function noStartAfterDestroy(): boolean {
	return state.startedAfterDestroy !== 'yes'
}

export function destroyReleasesConstructedProbe(): boolean {
	return state.phase !== 'closed' || state.released === 'yes'
}
