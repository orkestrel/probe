// Traces: src/server/stages/LintStage.ts:114-143
// Traces: src/server/stages/LintStage.ts:195-239

interface LintStageDraftLoopState {
	phase: 'idle' | 'draft1' | 'between' | 'draft2' | 'returned' | 'stopped'
	closing: 'no' | 'yes'
	closingFlag: 'no' | 'yes'
	aborted: 'no' | 'yes'
	abortedFlag: 'no' | 'yes'
	resultAfterDestroy: 'no' | 'yes'
	revisionAfterAbort: 'no' | 'yes'
}

const state: LintStageDraftLoopState = {
	phase: 'idle',
	closing: 'no',
	closingFlag: 'no',
	aborted: 'no',
	abortedFlag: 'no',
	resultAfterDestroy: 'no',
	revisionAfterAbort: 'no',
}

export function beginDraft1(): void {
	if (state.phase !== 'idle' || state.closing === 'yes') return
	state.phase = 'draft1'
}

export function destroyMidDraft(): void {
	if (state.phase !== 'draft1' && state.phase !== 'between') return
	if (state.closing === 'yes') return
	state.closing = 'yes'
	state.closingFlag = 'yes'
}

export function abortMidDraft(): void {
	if (state.phase !== 'draft1' && state.phase !== 'between') return
	if (state.aborted === 'yes') return
	state.aborted = 'yes'
	state.abortedFlag = 'yes'
}

export function finishDraft1(): void {
	if (state.phase !== 'draft1') return
	state.phase = 'between'
}

export function enterDraft2(): void {
	if (state.phase !== 'between') return
	if (state.closing === 'yes') return
	if (state.aborted === 'yes') return
	state.phase = 'draft2'
	state.revisionAfterAbort = state.abortedFlag
}

export function returnResult(): void {
	if (state.phase !== 'between' && state.phase !== 'draft2') return
	if (state.closing === 'yes') return
	state.phase = 'returned'
	state.resultAfterDestroy = state.closingFlag
}

export function stopLoop(): void {
	if (state.phase !== 'between') return
	if (state.closing !== 'yes' && state.aborted !== 'yes') return
	state.phase = 'stopped'
}

export function noResultAfterDestroy(): boolean {
	return state.resultAfterDestroy !== 'yes'
}

export function noRevisionBumpOnAbortedDraft(): boolean {
	return state.revisionAfterAbort !== 'yes'
}
