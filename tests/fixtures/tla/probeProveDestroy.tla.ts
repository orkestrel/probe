// Traces: src/server/Probe.ts:179-234
// Traces: src/server/Probe.ts:682-704

interface ProbeProveDestroyState {
	phase: 'idle' | 'inspecting' | 'emitted' | 'returned' | 'destroyed'
	closing: 'no' | 'yes'
	closingFlag: 'no' | 'yes'
	emittedAfterDestroy: 'no' | 'yes'
	returnedAfterDestroy: 'no' | 'yes'
}

const state: ProbeProveDestroyState = {
	phase: 'idle',
	closing: 'no',
	closingFlag: 'no',
	emittedAfterDestroy: 'no',
	returnedAfterDestroy: 'no',
}

export function startProve(): void {
	if (state.phase !== 'idle' || state.closing === 'yes') return
	state.phase = 'inspecting'
}

export function destroyProbe(): void {
	if ((state.phase !== 'inspecting' && state.phase !== 'emitted') || state.closing === 'yes') return
	state.closing = 'yes'
	state.closingFlag = 'yes'
}

export function emitProve(): void {
	if (state.phase !== 'inspecting') return
	if (state.closing === 'yes') return
	state.phase = 'emitted'
	state.emittedAfterDestroy = state.closingFlag
}

export function returnVerdict(): void {
	if (state.phase !== 'emitted') return
	if (state.closing === 'yes') return
	state.phase = 'returned'
	state.returnedAfterDestroy = state.closingFlag
}

export function rejectDestroyed(): void {
	if (state.phase !== 'inspecting' || state.closing !== 'yes') return
	state.phase = 'destroyed'
}

export function noProveEmitAfterDestroy(): boolean {
	return state.emittedAfterDestroy !== 'yes'
}

export function noVerdictAfterDestroy(): boolean {
	return state.returnedAfterDestroy !== 'yes'
}
