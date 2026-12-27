# Language Server Protocol client

> A typed Language Server Protocol client over an injected byte transport: a host-independent core
> carrying the base-protocol framing codec, the protocol guards, and an `LSPClient`
> that completes the initialize handshake, owns opened document URIs, and selects pull or push
> diagnostics from the server's own capabilities, beside a server environment whose
> `LSPStdioTransport` carries those bytes over a language server run as a child process.

Source: [`src/core`](../src/core) and [`src/server`](../src/server). Published through
`@orkestrel/lsp` and `@orkestrel/lsp/server`.

## Client lifecycle

Create an `LSPClient` with an `LSPTransportInterface`, call `start()` before document operations,
and call `destroy()` when the session ends. Concurrent `start()` calls share the handshake. A
failed handshake or peer exit closes that transport generation, and a later `start()` call begins
a fresh generation.

The client advertises `utf-16` as its only position encoding. `LSP_CAPABILITIES` is that
advertisement and the acceptance set behind it: the client sends the record as the initialize
request's `capabilities`, and a server that selects an encoding the record does not list fails the
handshake with an `LSPError` whose `code` property is `protocol`. A server that omits
`positionEncoding` leaves the protocol's own default in force, and `encoding` reports `utf-16`.

A server can withhold a member the advertisement leaves out, so `LSP_CAPABILITIES` names every
diagnostic member the client carries: related information, code descriptions, and both tags.

The client accepts `open()` and `close()` only during a ready generation. A dead generation refuses
wire writes with an `LSPError` whose `code` property is `closed`. During teardown, the client sends
`shutdown`, then permits only `exit` on an initialized generation that has not exited.

The lifecycle bound, the client abort, and the per-open abort have separate scopes. The `timeout`
option bounds the initialize and shutdown requests, the destroy-time exit write, and transport-close
settlement, and `30000` milliseconds applies when it is absent. The `signal` option
on `LSPClientOptions` aborts the client, rejects its pending operations with an `LSPError` coded
`aborted`, and begins destruction. `LSPOpenOptions` requires its own `signal` member on every
`open()` call, and that signal bounds that call's diagnostics wait alone. The client refuses a call
whose signal is already aborted, before writing `textDocument/didOpen`. An abort after that
notification rejects the call with an `LSPError` coded `aborted`, leaves the client ready, and
leaves the document owned until `close()` succeeds. The `timeout` option does not bound a
diagnostics wait. Arm the signal you pass to `open()` to bound one.

A resolved `close()` ends everything the client still awaits for that URI. A diagnostics wait or a
token request pending at that moment rejects with an `LSPError` coded `closed`, and the client
cancels the request behind it.

A server still answers a request the client gave up on. The client accepts that one late reply without
an event, and it emits `error` with an `LSPError` coded `protocol` for a repeated reply and for a reply
to an id it never sent.

The `workspace` option is an opaque URI. The client forwards it as `rootUri` and never parses it, so
the caller owns its spelling. Derive it from a filesystem path rather than writing the URI by hand:
on a Node host `pathToFileURL` produces the `file:` URI that host's paths actually yield, including
the drive-letter form a Windows path takes. Derive each document URI the same way.

### Create a client and inspect a document

Use the published client factory with any transport that implements the byte seam, then open one
document, read its diagnostics, and close the session:

```ts
import type { LSPTransportInterface } from '@orkestrel/lsp'
import { createLSPClient } from '@orkestrel/lsp'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

declare const transport: LSPTransportInterface
declare const directory: string

const client = createLSPClient({ transport, workspace: pathToFileURL(directory).href })
await client.start()

const signal = AbortSignal.timeout(30_000)
const uri = pathToFileURL(join(directory, 'main.ts')).href

const diagnostics = await client.open(
	{
		uri,
		languageId: 'typescript',
		version: 1,
		text: 'const value = 1',
	},
	{ signal },
)
for (const diagnostic of diagnostics) console.log(diagnostic.message)
await client.close(uri)
await client.destroy()
```

## Semantic tokens

A language server classifies the names in a document as semantic tokens. `tokens()` requests them for
a whole document this client opened, and resolves with each token's absolute range, its type, and its
modifiers. The `signal` member of `LSPTokensOptions` is required and bounds that call alone, because
the `timeout` option does not.

A server encodes types and modifiers as indexes and bits into the legend it reports in
`capabilities.semanticTokensProvider`, and it can name types of its own. A decoded token therefore
carries strings. `LSP_TOKEN_TYPES` and `LSP_TOKEN_MODIFIERS` list the names the protocol declares, and
`isLSPTokenType` and `isLSPTokenModifier` narrow a string to one of them.

Each refusal of `tokens()` carries an `LSPError` code. The client reads the conditions in this order:

| Condition                                                                              | Code       |
| -------------------------------------------------------------------------------------- | ---------- |
| The signal is already aborted.                                                         | `aborted`  |
| The client is not ready.                                                               | `closed`   |
| The client did not open the URI.                                                       | `protocol` |
| The server reports no `semanticTokensProvider`, or one whose `full` member is not set. | `protocol` |
| The signal aborts while the request is pending. The client cancels the request.        | `aborted`  |
| The document closes while the request is pending. The client cancels the request.      | `closed`   |
| The client is destroyed, the peer exits, or the transport refuses the write.           | `closed`   |
| The server answers with an error response.                                             | `server`   |
| The result is not encoded token data, or its data does not decode against the legend.  | `protocol` |

A `null` result resolves with an empty list. The client advertises whole-document requests alone, so
it requests no range and no delta. It advertises `overlappingTokenSupport`, so two tokens can cover
the same characters. It advertises no `multilineTokenSupport`, so every range ends on the line it starts on.

Open a document and keep the tokens the protocol vocabulary names:

```ts
import type { LSPClientInterface } from '@orkestrel/lsp'
import { isLSPTokenModifier, isLSPTokenType } from '@orkestrel/lsp'

declare const client: LSPClientInterface
declare const uri: string

const tokens = await client.tokens(uri, { signal: AbortSignal.timeout(10_000) })
for (const { range, type, modifiers } of tokens) {
	if (isLSPTokenType(type)) console.log(range.start, type, modifiers.filter(isLSPTokenModifier))
}
```

### Decode semantic token data

`readLSPTokens()` is the decoder `tokens()` uses. Call it with data and a legend you already hold.
Each token takes five integers: the line step, the character step, the length, the type index, and
the modifier bits. A character step counts from the preceding token on the same line, and from the
start of the line after a line step.

```ts
import { readLSPTokens } from '@orkestrel/lsp'

const legend = { tokenTypes: ['keyword', 'variable'], tokenModifiers: ['declaration', 'readonly'] }
const tokens = readLSPTokens([0, 0, 5, 0, 0, 0, 6, 5, 1, 3, 1, 2, 6, 0, 0], legend)
const starts = tokens.map((token) => token.range.start)
const modifiers = tokens[1]?.modifiers
```

`starts` reads `{ line: 0, character: 0 }`, `{ line: 0, character: 6 }`, and
`{ line: 1, character: 2 }`, and `modifiers` reads `declaration` and `readonly`.

The decoder reads all the data or throws an `LSPError` coded `protocol`. It refuses data that does not
divide into five-integer tokens, a negative or fractional integer, a position outside the safe integer
range, and a type index or a modifier bit outside the legend.

## Transport seam

An `LSPTransportInterface` implementation emits byte chunks, exits, and transport errors through
its emitter. The `send()` and `close()` methods reject instead of throwing. After `close()` resolves,
`send()` resolves `false`. The client can call `start()` again only after `close()` resolves or the
transport emits `exit`. A transport that cannot reconnect rejects that later `start()` call.

Each accepted `start()` call opens a generation, and an implementation emits `chunk`, `exit`, and
`error` only for the current one, emitting `exit` at most once for it. The client trusts every
`exit` it receives, so an implementation whose peer can outlive its own `close()` owns that
obligation.

Drive that seam directly to carry one frame without a client:

```ts
import type { JSONRPCNotification } from '@orkestrel/jsonrpc'
import type { LSPTransportInterface } from '@orkestrel/lsp'
import { encodeLSPMessage } from '@orkestrel/lsp'

declare const transport: LSPTransportInterface

const notification: JSONRPCNotification = { jsonrpc: '2.0', method: 'exit' }

await transport.start()
const accepted = await transport.send(encodeLSPMessage(notification))
await transport.close()
```

`accepted` holds what `send()` reported for those bytes.

The client also defends against a foreign transport that throws synchronously. It converts a send
fault into a coded `LSPError`, bounds exit and close settlement by the `timeout` option, and removes
transport listeners during teardown. A close failure that settles before that deadline is emitted
before the client destroys its emitter. At the deadline, the client emits an `LSPError` coded
`timeout` and absorbs the later close outcome.

## Stdio client transport

The server environment publishes `LSPStdioTransport`, the byte transport over a language server run as
a child process. It carries bytes and never frames: every standard-output chunk reaches the `chunk`
event exactly as the host delivered it, so a frame split across reads and two frames coalesced into
one read both arrive unaltered and the client's parser owns the framing. Standard error is read
continuously and retained as a bounded tail by the process package, so a chatty server can't fill
its pipe and stall.

`server.command` is the child's argument vector: its first element names the executable and the rest
are its arguments, so a launcher and its target stay one value and no shell splits them.
`server.directory` is the child's working directory, and `server.environment` is its complete
environment; the current directory and this process's environment apply when either is absent.

`on` and `error` configure the transport's emitter at construction. `on` installs its listeners
before the first `start()` call can spawn a child, so the first chunk that child produces already
has somewhere to go, and `error` receives a listener throw that the emitter would otherwise swallow.

Spawn a language server as a child process and drive it through the stdio transport:

```ts
import { createLSPClient } from '@orkestrel/lsp'
import { createLSPStdioTransport } from '@orkestrel/lsp/server'
import { pathToFileURL } from 'node:url'

declare const directory: string

const transport = createLSPStdioTransport({
	server: { command: ['my-language-server', '--stdio'], directory },
	grace: 5_000,
})
const client = createLSPClient({ transport, workspace: pathToFileURL(directory).href })
await client.start()
await client.destroy()
```

`grace` bounds the cooperative termination window in milliseconds, and `5000` applies when it is
absent. `close()` closes the child's input channel, waits `grace` for that closure's flush and the
child's own ending together on one shared deadline rather than a window for each, and hands a child
that outlives that window to the process package duplex's `stop`, which signals the
child's process group and escalates to an unconditional kill after `grace` again. The child leads
its own process group on a POSIX host, so that signal reaches its whole tree; Windows carries no
such group, so the host's `taskkill` utility ends the tree there instead. `close()` then waits up to
`grace` more for the child's streams to close, and emits `exit` carrying the code and signal the
host reported, so a grandchild holding the child's standard output open past its exit delays neither
the call nor the event. A second `close()` called while the first is in flight settles on that same
termination rather than resolving early. When the package cannot confirm the child stopped,
`close()` rejects with an `LSPError` whose `code` property is `timeout`, and the transport keeps the
still-live child.

Each accepted `start()` call opens a generation that owns its child, and only the current generation
reaches the emitter. `start()` spawns the configured child and resolves after the host reports it
spawned. The transport reconnects: after `close()` resolves, or after the child exits on its own and
the transport emits `exit`, a further `start()` call spawns a fresh child, and the retired generation
delivers neither a later `exit` nor a later chunk. A `start()` call made while the previous child
still owns the current generation is refused with an `LSPError` whose `code` property is `duplicate`,
which covers a live child, a child that ended on its own while a grandchild holding its standard
output defers the host's `close`, and a `close()` still in flight. Leave that window through
`close()`, whose wait for the child's stdio is bounded by `grace`, or by waiting for the `exit`
event. An empty command, a host that refuses the spawn, and a child that reports a spawn fault
each reject `start()` with one coded `spawn`. `send()` writes bytes to the child's standard input and
reports whether it accepted them, resolving `false` before the first `start()`, after `close()`
resolves, and after the child exits.

`pid` is the host's identifier for the child that owns the current generation, and it reads
`undefined` before the first `start()`, after a spawn the host refused, and after a generation
retires. Read it to supervise or log the running server, and read it before `close()` when you need
the identifier afterwards. A host reuses an identifier after it reaps the process that held it, so a
number kept past its generation names no particular child.

## Framing state

Use `parseLSPMessages()` with the preceding `LSPDecodeState` value to decode split or coalesced
frames. Retained byte segments are owned copies, so caller mutation after parsing cannot alter a
later continuation. The parser accepts unknown header fields and refuses malformed parameters in a
known `Content-Type` field. Use `encodeLSPMessage()` to produce a byte-accurate frame.

The core package publishes the operations over a retained state beside the codec.
`LSPChain` walks retained segments newest first. Its `join()` method flattens the chain into one
owned buffer, and `tail()` takes its last bytes into an owned scan window. Each instance owns one
traversal; construct a fresh instance for each operation.
`scanLSPBoundary()` reports the first `\r\n\r\n` index in a flat buffer, and that index addresses
the buffer you passed, so a caller scanning a window adds the window's own offset to it.
`scanLSPBoundary()` returns the boundary's index, so `bytes.subarray(0, boundary)` is the block
`readLSPHeader()` reads and the body starts at `boundary + 4`.

Flatten a retained state, scan that buffer for the header boundary, and take the state's last bytes:

```ts
import type { LSPDecodeState } from '@orkestrel/lsp'
import { LSPChain, scanLSPBoundary } from '@orkestrel/lsp'

declare const state: LSPDecodeState

const bytes = new LSPChain(state).join()
const boundary = scanLSPBoundary(bytes)
const overlap = new LSPChain(state).tail(3)
```

Build a retained segment without decoding it when assembling a continuation:

```ts
import { buildLSPSegment } from '@orkestrel/lsp'

const state = buildLSPSegment(undefined, new TextEncoder().encode('Content-'))
const continued = buildLSPSegment(state, new TextEncoder().encode('Length: 40'))
```

An empty chunk preserves the preceding state by identity. Non-empty chunks are copied and retain
any resolved header boundary and content length.

When you frame the bytes yourself, reach the header and body grammars directly. `readLSPHeader()`
reads one header block and returns the `Content-Length` it declares. `readLSPBody()` reads the
content bytes that length measures and returns the validated JSON-RPC message. Each refuses with an
`LSPError`, and when you pass a `messages` argument it travels on that error's `context.messages`
property, so a caller that has already decoded frames keeps them through a refusal.

Encode one message, then read its declared length and its body back at the boundary offsets:

```ts
import { encodeLSPMessage, readLSPBody, readLSPHeader, scanLSPBoundary } from '@orkestrel/lsp'

const frame = encodeLSPMessage({ jsonrpc: '2.0', method: 'initialized' })
const boundary = scanLSPBoundary(frame)

if (boundary !== undefined) {
	const length = readLSPHeader(frame.subarray(0, boundary))
	const message = readLSPBody(frame.subarray(boundary + 4, boundary + 4 + length))
}
```

`length` reads `40`, the encoded body's byte length, and `message.method` reads `initialized`.

### Frame one decode call

`LSPFraming` advances one decode call through its complete frames. Build it over the retained
remainder of the previous call, iterate it to exhaustion, then read `state` for the remainder to
retain for the next call. It records the messages it yields, and a framing failure carries them as
`LSPErrorContext.messages`, so a caller keeps the messages that arrived before the failing frame.

```ts
import type { LSPDecodeState } from '@orkestrel/lsp'
import { buildLSPSegment, LSPFraming } from '@orkestrel/lsp'

declare const previous: LSPDecodeState | undefined
declare const chunk: Uint8Array

const framing = new LSPFraming(buildLSPSegment(previous, chunk))
const messages = [...framing]
const retained = framing.state
```

## Session state

`LSPSession` owns one client generation's decoder, capabilities, documents, and diagnostic results,
and holds no transport. A new generation builds a fresh session, so a retired generation's bytes,
capabilities, and documents never reach the one that replaced it. `accept()` stores a frozen shallow
copy of the server capabilities, `record()` stores a result identifier with its diagnostics, and
`forget()` removes the entry for a document.

### Own one client generation

```ts
import { LSPSession } from '@orkestrel/lsp'

const session = new LSPSession()
const uri = 'file:///document.ts'

session.accept({ textDocumentSync: 1 })
session.open(uri)
session.record(uri, { resultId: 'first', diagnostics: [] })
const entry = session.diagnostics.get(uri)
session.forget(uri)
session.release(uri)
```

## Validation

Every payload this package reads off the wire arrives as `unknown`, so each guard narrows one
shape and returns `false` for anything else. The JSON-RPC 2.0 envelope types, guards, and error
codes the codec and the client read come from `@orkestrel/jsonrpc`, so narrow a decoded frame by
its JSON-RPC role through that package:

```ts
import {
	isJSONRPCError,
	isJSONRPCNotification,
	isJSONRPCRequest,
	isJSONRPCResponse,
} from '@orkestrel/jsonrpc'

declare const message: unknown
declare const payload: unknown

const method =
	isJSONRPCRequest(message) || isJSONRPCNotification(message) ? message.method : undefined
const id = isJSONRPCResponse(message) ? message.id : undefined
const code = isJSONRPCError(payload) ? payload.code : undefined
```

Narrow a document payload by the shape it claims:

```ts
import {
	isLSPCodeDescription,
	isLSPDiagnostic,
	isLSPDiagnosticRelated,
	isLSPDocumentDiagnosticReport,
	isLSPLocation,
	isLSPPosition,
	isLSPPublishDiagnosticsParams,
	isLSPRange,
} from '@orkestrel/lsp'

declare const value: unknown

const line = isLSPPosition(value) ? value.line : undefined
const start = isLSPRange(value) ? value.start : undefined
const uri = isLSPLocation(value) ? value.uri : undefined
const href = isLSPCodeDescription(value) ? value.href : undefined
const related = isLSPDiagnosticRelated(value) ? value.location : undefined
const text = isLSPDiagnostic(value) ? value.message : undefined
const published = isLSPPublishDiagnosticsParams(value) ? value.diagnostics : undefined
const report = isLSPDocumentDiagnosticReport(value) ? value.kind : undefined
```

Narrow a handshake payload the same way. A server capability record is open, so read each
negotiated feature through the guard that owns it:

```ts
import {
	isLSPDiagnosticOptions,
	isLSPIdentity,
	isLSPInitializeResult,
	isLSPServerCapabilities,
	isLSPTextDocumentSyncOptions,
} from '@orkestrel/lsp'

declare const result: unknown
declare const capability: unknown

const capabilities = isLSPInitializeResult(result) ? result.capabilities : undefined
const peer = isLSPIdentity(capability) ? capability.name : undefined
const encoding = isLSPServerCapabilities(capability) ? capability.positionEncoding : undefined
const change = isLSPTextDocumentSyncOptions(capability) ? capability.change : undefined
const workspace = isLSPDiagnosticOptions(capability) ? capability.workspaceDiagnostics : undefined
```

Narrow a semantic token payload by its legend, its provider options, or its encoded result:

```ts
import {
	isLSPSemanticTokens,
	isLSPSemanticTokensLegend,
	isLSPSemanticTokensOptions,
} from '@orkestrel/lsp'

declare const value: unknown

const types = isLSPSemanticTokensLegend(value) ? value.tokenTypes : undefined
const full = isLSPSemanticTokensOptions(value) ? value.full : undefined
const data = isLSPSemanticTokens(value) ? value.data : undefined
```

## Conformance

This package tracks Language Server Protocol 3.18. The mirror at `tests/mirrors/metaModel.json`
holds the protocol's metaModel instance as fetched bytes. To refresh it, download the
[protocol model](https://microsoft.github.io/language-server-protocol/specifications/lsp/3.18/metaModel/metaModel.json)
to that path without reformatting it. Compute the downloaded bytes' SHA-256 and read the model's
`metaData.version`. Update `META_MODEL_DIGEST` and `META_MODEL_VERSION` in
`tests/setupServer.ts` to those values in the same commit, so an unpinned mirror change
fails the conformance run. The conformance proof covers
the subset of the protocol this package speaks, and the diagnostic surface is the string-message
form matching the client's advertised capability.

The proof reads each protocol list whole, so a value the model adds or removes fails the run. It also
accounts for every member of each structure the package touches: a structure row speaks the member, or
`CONFORMANCE_OMISSIONS` in `tests/setupServer.ts` records why the package leaves it out.

## Methods

#### `LSPClientInterface`

The client interface exposes these behavioral methods:

| Method    | Signature                                                                                         | Summary                                                                                            |
| --------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- |
| `start`   | `start(): Promise<void>`                                                                          | Starts or restarts a transport generation and completes its initialize handshake.                  |
| `open`    | `open(document: LSPTextDocumentItem, options: LSPOpenOptions): Promise<readonly LSPDiagnostic[]>` | Opens a document and waits for diagnostics through the path selected from the server capabilities. |
| `close`   | `close(uri: LSPDocumentURI): Promise<void>`                                                       | Notifies the server that an owned document closed and releases the URI.                            |
| `tokens`  | `tokens(uri: LSPDocumentURI, options: LSPTokensOptions): Promise<readonly LSPToken[]>`            | Requests the semantic tokens of an open document and decodes them to absolute positions.           |
| `destroy` | `destroy(): Promise<void>`                                                                        | Tears down the client within the configured timeout.                                               |

#### `LSPTransportInterface`

The transport interface exposes these behavioral methods:

| Method  | Signature                                   | Summary                                                      |
| ------- | ------------------------------------------- | ------------------------------------------------------------ |
| `start` | `start(): Promise<void>`                    | Starts or restarts the byte transport.                       |
| `send`  | `send(bytes: Uint8Array): Promise<boolean>` | Sends bytes and reports whether the transport accepted them. |
| `close` | `close(): Promise<void>`                    | Closes the active transport generation.                      |

#### `LSPStdioTransportInterface`

The stdio transport interface carries the byte transport's behavioral methods:

| Method  | Signature                                   | Summary                                                      |
| ------- | ------------------------------------------- | ------------------------------------------------------------ |
| `start` | `start(): Promise<void>`                    | Starts or restarts the byte transport.                       |
| `send`  | `send(bytes: Uint8Array): Promise<boolean>` | Sends bytes and reports whether the transport accepted them. |
| `close` | `close(): Promise<void>`                    | Closes the active transport generation.                      |

#### `LSPChainInterface`

The chain interface exposes its iterator step and owned byte projections:

| Method | Signature                                           | Summary                                                                         |
| ------ | --------------------------------------------------- | ------------------------------------------------------------------------------- |
| `next` | `next(): IteratorResult<LSPDecodeState, undefined>` | Yields the next segment, newest first, or reports exhaustion.                   |
| `join` | `join(): Uint8Array`                                | Flattens the remaining segments into an owned buffer at their original offsets. |
| `tail` | `tail(count: number): Uint8Array`                   | Takes at most the requested final bytes of the retained bytes.                  |

Consume one traversal through its iterator protocol:

```ts
import type { LSPDecodeState } from '@orkestrel/lsp'
import { LSPChain } from '@orkestrel/lsp'

declare const state: LSPDecodeState
const chain = new LSPChain(state)
const first = chain.next()
```

#### `LSPFramingInterface`

The framing interface exposes its iterator step over one decode call:

| Method | Signature                                           | Summary                                                                                         |
| ------ | --------------------------------------------------- | ----------------------------------------------------------------------------------------------- |
| `next` | `next(): IteratorResult<JSONRPCMessage, undefined>` | Yields the next complete frame as a message, or reports that no further complete frame is held. |

Step one frame at a time and read the retained remainder:

```ts
import type { LSPDecodeState } from '@orkestrel/lsp'
import { LSPFraming } from '@orkestrel/lsp'

declare const state: LSPDecodeState | undefined

const framing = new LSPFraming(state)
const first = framing.next()
const retained = framing.state
```

#### `LSPSessionInterface`

The session interface exposes the behavioral methods one client generation owns:

| Method    | Signature                                                      | Summary                                                                                       |
| --------- | -------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `accept`  | `accept(capabilities: LSPServerCapabilities): void`            | Accepts the server capabilities from the initialize result, replacing any earlier acceptance. |
| `decode`  | `decode(chunk: Uint8Array): readonly JSONRPCMessage[]`         | Appends received bytes and returns every message they complete.                               |
| `open`    | `open(uri: LSPDocumentURI): void`                              | Marks a document URI as owned by this generation.                                             |
| `release` | `release(uri: LSPDocumentURI): void`                           | Releases a document URI, and does nothing when the URI is not open.                           |
| `record`  | `record(uri: LSPDocumentURI, entry: LSPDiagnosticEntry): void` | Records the diagnostics a server reported for a document, replacing any earlier entry for it. |
| `forget`  | `forget(uri: LSPDocumentURI): void`                            | Forgets the diagnostics recorded for a document, and does nothing when none were recorded.    |

Decode a chunk, then read what the session retained:

```ts
import type { LSPServerCapabilities } from '@orkestrel/lsp'
import { LSPSession } from '@orkestrel/lsp'

declare const capabilities: LSPServerCapabilities
declare const chunk: Uint8Array

const session = new LSPSession()
session.accept(capabilities)
const messages = session.decode(chunk)
const accepted = session.capabilities
```

## Surface

### Stdio client transport

The server surface provides these exports.

| Name                         | Kind      | Signature                                                               | Summary                                                                                 |
| ---------------------------- | --------- | ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `LSPStdioTransport`          | class     | `new (options: LSPStdioTransportOptions) => LSPStdioTransportInterface` | Streams Language Server Protocol bytes between a client and a child process over stdio. |
| `createLSPStdioTransport`    | function  | `(options: LSPStdioTransportOptions) => LSPStdioTransportInterface`     | Creates a byte transport over a Language Server Protocol child process.                 |
| `LSPStdioTransportInterface` | interface | `{ pid }`                                                               | Defines the stdio transport's own surface beyond the byte transport it carries.         |
| `LSPStdioTransportOptions`   | interface | `{ on?, error?, server, grace? }`                                       | Configures a Language Server Protocol child process reached over its standard streams.  |

### Client and transport contracts

The client surface provides these entities and configuration contracts.

| Name                            | Kind      | Signature                                                                                                                                                                                                                                                                                                                                                            | Summary                                                                                   |
| ------------------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `LSPClient`                     | class     | `new (options: LSPClientOptions) => LSPClientInterface`                                                                                                                                                                                                                                                                                                              | Drives a Language Server Protocol peer through an injected byte transport.                |
| `createLSPClient`               | function  | `(options: LSPClientOptions) => LSPClientInterface`                                                                                                                                                                                                                                                                                                                  | Creates a transport-agnostic Language Server Protocol client.                             |
| `LSPClientInterface`            | interface | `{ emitter, capabilities, encoding, start(), open(), close(), tokens(), destroy() }`                                                                                                                                                                                                                                                                                 | Defines the document-oriented behavior exposed by an LSP client.                          |
| `LSPClientOptions`              | interface | `{ on?, error?, transport, workspace, timeout?, signal? }`                                                                                                                                                                                                                                                                                                           | Configures an LSP client and its transport.                                               |
| `LSPOpenOptions`                | interface | `{ signal }`                                                                                                                                                                                                                                                                                                                                                         | Configures a document inspection with the signal that bounds its diagnostics wait.        |
| `LSPTokensOptions`              | interface | `{ signal }`                                                                                                                                                                                                                                                                                                                                                         | Configures a semantic token request with the signal that bounds it.                       |
| `LSPClientEventMap`             | type      | `{ readonly notification: readonly [message: JSONRPCNotification]; readonly exit: readonly [exit: LSPExit]; readonly error: readonly [error: unknown]; }`                                                                                                                                                                                                            | Maps client event names to their listener arguments.                                      |
| `LSPClientLifecycle`            | type      | `{ readonly phase: 'idle'; } \| { readonly phase: 'starting'; readonly promise: Promise<void>; readonly generation: number; } \| { readonly phase: 'ready'; readonly generation: number; } \| { readonly phase: 'closed'; } \| { readonly phase: 'destroying'; readonly promise: Promise<void>; readonly generation?: number; } \| { readonly phase: 'destroyed'; }` | Describes the lifecycle state that gates client operations and transport generations.     |
| `LSPClientCapabilities`         | interface | `{ general?, textDocument? }`                                                                                                                                                                                                                                                                                                                                        | Describes the Language Server Protocol features this client advertises.                   |
| `LSPDiagnosticsCapabilities`    | interface | `{ relatedInformation?, tagSupport?, codeDescriptionSupport? }`                                                                                                                                                                                                                                                                                                      | Describes the diagnostic features this client advertises for a pushed or a pulled report. |
| `LSPSemanticTokensCapabilities` | interface | `{ requests, tokenTypes, tokenModifiers, formats, overlappingTokenSupport?, multilineTokenSupport? }`                                                                                                                                                                                                                                                                | Describes the semantic token features this client advertises.                             |
| `LSPTransportInterface`         | interface | `{ emitter, start(), send(), close() }`                                                                                                                                                                                                                                                                                                                              | Defines the byte transport required by an LSP client.                                     |
| `LSPTransportEventMap`          | type      | `{ readonly chunk: readonly [chunk: Uint8Array]; readonly exit: readonly [exit: LSPExit]; readonly error: readonly [error: unknown]; }`                                                                                                                                                                                                                              | Maps transport event names to their listener arguments.                                   |
| `LSPPending`                    | interface | `{ resolve, reject, signal, abort }`                                                                                                                                                                                                                                                                                                                                 | Describes one settlement record a client holds for an operation awaiting its outcome.     |

### Framing, timing, and errors

The framing, timing, and error surface provides these exports.

`isLSPError` recognizes an own identity brand across package copies and accepts subclasses whose
`name` differs. It refuses transparent proxies, unbranded lookalikes, and plain branded objects.
It checks the declared code and context members; context objects and callable contexts are accepted
when their members conform, and message arrays are checked by index without running their iterator.

| Name                  | Kind      | Signature                                                                                                                                                                                                                                                                                          | Summary                                                                                                                   |
| --------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `encodeLSPMessage`    | function  | `(message: JSONRPCMessage) => Uint8Array`                                                                                                                                                                                                                                                          | Encodes a JSON-RPC message as one byte-accurate LSP base-protocol frame.                                                  |
| `parseLSPMessages`    | function  | `(chunk: Uint8Array, state?: LSPDecodeState) => readonly [messages: readonly JSONRPCMessage[], state: LSPDecodeState \| undefined]`                                                                                                                                                                | Parses a byte chunk into complete LSP base-protocol messages and retained decode state.                                   |
| `LSPDecodeState`      | type      | `{ readonly bytes: Uint8Array; readonly previous?: LSPDecodeState; readonly size: number; readonly boundary?: never; readonly length?: never; } \| { readonly bytes: Uint8Array; readonly previous?: LSPDecodeState; readonly size: number; readonly boundary: number; readonly length: number; }` | Retains incremental base-protocol bytes and resolved framing metadata between decode calls.                               |
| `buildLSPSegment`     | function  | `(state: LSPDecodeState \| undefined, chunk: Uint8Array) => LSPDecodeState \| undefined`                                                                                                                                                                                                           | Appends an owned byte segment while retaining the preceding framing metadata.                                             |
| `LSPChain`            | class     | `new (state: LSPDecodeState) => LSPChainInterface`                                                                                                                                                                                                                                                 | Walks retained decode segments newest first and copies their bytes in arrival order.                                      |
| `LSPChainInterface`   | interface | `{ next(), join(), tail() }`                                                                                                                                                                                                                                                                       | Defines the iterator that walks retained decode segments newest first and copies their bytes in arrival order.            |
| `LSPFraming`          | class     | `new (state: LSPDecodeState \| undefined) => LSPFramingInterface`                                                                                                                                                                                                                                  | Advances one decode call through its complete frames and retained remainder.                                              |
| `LSPFramingInterface` | interface | `{ state, next() }`                                                                                                                                                                                                                                                                                | Defines the iterator that yields each complete frame of one decode call as a message.                                     |
| `LSPDiagnosticEntry`  | interface | `{ resultId, diagnostics }`                                                                                                                                                                                                                                                                        | Describes the diagnostics a server reported for one document and the result identifier that names that report.            |
| `LSPSession`          | class     | `new () => LSPSessionInterface`                                                                                                                                                                                                                                                                    | Owns one client generation's decoder, capabilities, documents, and diagnostic results.                                    |
| `LSPSessionInterface` | interface | `{ capabilities, accept(), documents, diagnostics, decode(), open(), release(), record(), forget() }`                                                                                                                                                                                              | Defines the state one client generation owns: its decoder, capabilities, open documents, and recorded diagnostic results. |
| `scanLSPBoundary`     | function  | `(bytes: Uint8Array) => number \| undefined`                                                                                                                                                                                                                                                       | Finds the first base-protocol header boundary in a flat buffer.                                                           |
| `readLSPHeader`       | function  | `(header: Uint8Array, messages?: readonly JSONRPCMessage[]) => number`                                                                                                                                                                                                                             | Reads one base-protocol header block and returns the content length it declares.                                          |
| `readLSPBody`         | function  | `(body: Uint8Array, messages?: readonly JSONRPCMessage[]) => JSONRPCMessage`                                                                                                                                                                                                                       | Reads one base-protocol content body as a validated JSON-RPC message.                                                     |
| `waitForDeadline`     | function  | `(timeout: number) => Promise<void>`                                                                                                                                                                                                                                                               | Waits for a deadline to elapse without holding the host event loop open.                                                  |
| `LSPError`            | class     | `new (message: string, options: LSPErrorOptions) => LSPError`                                                                                                                                                                                                                                      | Reports a package failure with a stable machine-readable category.                                                        |
| `isLSPError`          | function  | `(value: unknown) => value is LSPError`                                                                                                                                                                                                                                                            | Checks whether an unknown value is a branded package error.                                                               |
| `LSPErrorCode`        | type      | `(typeof LSP_ERROR_CODES)[number]`                                                                                                                                                                                                                                                                 | Identifies a stable package failure category, derived from `LSP_ERROR_CODES`.                                             |
| `LSPErrorContext`     | interface | `{ code?, messages?, value? }`                                                                                                                                                                                                                                                                     | Describes structured details attached to an `LSPError`.                                                                   |
| `LSPErrorOptions`     | interface | `{ code, context?, cause? }`                                                                                                                                                                                                                                                                       | Configures an `LSPError` instance.                                                                                        |

### Initialization

The initialization surface provides these payload types. `@orkestrel/jsonrpc` provides the
JSON-RPC 2.0 envelope types.

| Name                    | Kind      | Signature                                                                                                                        | Summary                                                                       |
| ----------------------- | --------- | -------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `LSPIdentity`           | interface | `{ name, version? }`                                                                                                             | Describes the name and optional version of an LSP peer.                       |
| `LSPInitializeParams`   | interface | `{ processId, clientInfo?, rootUri, capabilities }`                                                                              | Describes the initialization members sent by this client.                     |
| `LSPInitializeResult`   | interface | `{ capabilities, serverInfo? }`                                                                                                  | Describes the successful result of an initialize request.                     |
| `LSPServerCapabilities` | interface | `{ positionEncoding?, textDocumentSync?, diagnosticProvider?, semanticTokensProvider?, readonly [capability: string]: unknown }` | Describes the known and extension capabilities returned by a language server. |
| `LSPExit`               | interface | `{ code, signal }`                                                                                                               | Describes how a transport process ended.                                      |

### Documents and diagnostics

The document and diagnostic surface provides these payload types.

| Name                          | Kind      | Signature                                                                                                                                                        | Summary                                                                                                |
| ----------------------------- | --------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `LSPDocumentURI`              | type      | `string`                                                                                                                                                         | Identifies a document by its Language Server Protocol URI.                                             |
| `LSPPosition`                 | interface | `{ line, character }`                                                                                                                                            | Describes a zero-based position inside a text document.                                                |
| `LSPRange`                    | interface | `{ start, end }`                                                                                                                                                 | Describes a half-open span inside a text document.                                                     |
| `LSPLocation`                 | interface | `{ uri, range }`                                                                                                                                                 | Describes a document URI and range pair.                                                               |
| `LSPTextDocumentIdentifier`   | interface | `{ uri }`                                                                                                                                                        | Identifies a text document in a Language Server Protocol message.                                      |
| `LSPTextDocumentItem`         | interface | `{ uri, languageId, version, text }`                                                                                                                             | Describes the complete text and identity of a document being opened.                                   |
| `LSPDiagnosticSeverity`       | type      | `(typeof LSP_DIAGNOSTIC_SEVERITIES)[number]`                                                                                                                     | Identifies the standard severity assigned to a diagnostic, derived from `LSP_DIAGNOSTIC_SEVERITIES`.   |
| `LSPDiagnosticTag`            | type      | `(typeof LSP_DIAGNOSTIC_TAGS)[number]`                                                                                                                           | Identifies a standard tag assigned to a diagnostic, derived from `LSP_DIAGNOSTIC_TAGS`.                |
| `LSPCodeDescription`          | interface | `{ href }`                                                                                                                                                       | Describes the external resource that explains a diagnostic code.                                       |
| `LSPDiagnosticRelated`        | interface | `{ location, message }`                                                                                                                                          | Describes related diagnostic text at another source location.                                          |
| `LSPDiagnostic`               | interface | `{ range, severity?, code?, codeDescription?, source?, message, tags?, relatedInformation?, data? }`                                                             | Describes one Language Server Protocol diagnostic.                                                     |
| `LSPPublishDiagnosticsParams` | interface | `{ uri, version?, diagnostics }`                                                                                                                                 | Describes diagnostics published for one document.                                                      |
| `LSPDocumentDiagnosticParams` | interface | `{ textDocument, identifier?, previousResultId? }`                                                                                                               | Describes a request for diagnostics from one document.                                                 |
| `LSPDocumentDiagnosticReport` | type      | `{ readonly kind: 'full'; readonly resultId?: string; readonly items: readonly LSPDiagnostic[]; } \| { readonly kind: 'unchanged'; readonly resultId: string; }` | Describes a complete or unchanged document diagnostic report.                                          |
| `LSPPositionEncoding`         | type      | `string`                                                                                                                                                         | Identifies a position encoding selected by a language server.                                          |
| `LSPTextDocumentSyncKind`     | type      | `(typeof LSP_SYNC_KINDS)[number]`                                                                                                                                | Identifies the text synchronization mode selected by a language server, derived from `LSP_SYNC_KINDS`. |
| `LSPTextDocumentSyncOptions`  | interface | `{ openClose?, change? }`                                                                                                                                        | Describes the text synchronization features selected by a language server.                             |
| `LSPTextDocumentSync`         | type      | `LSPTextDocumentSyncKind \| LSPTextDocumentSyncOptions`                                                                                                          | Describes either compact or expanded text synchronization capabilities.                                |
| `LSPDiagnosticOptions`        | interface | `{ identifier?, interFileDependencies, workspaceDiagnostics }`                                                                                                   | Describes the diagnostic provider features selected by a language server.                              |

### Semantic token surface

The semantic token surface provides these payload types and the decoder.

| Name                       | Kind      | Signature                                                                           | Summary                                                                                      |
| -------------------------- | --------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `LSPTokenType`             | type      | `(typeof LSP_TOKEN_TYPES)[number]`                                                  | Identifies a semantic token type the protocol names, derived from `LSP_TOKEN_TYPES`.         |
| `LSPTokenModifier`         | type      | `(typeof LSP_TOKEN_MODIFIERS)[number]`                                              | Identifies a semantic token modifier the protocol names, derived from `LSP_TOKEN_MODIFIERS`. |
| `LSPSemanticTokensLegend`  | interface | `{ tokenTypes, tokenModifiers }`                                                    | Describes the token types and modifiers a language server encodes as indexes and bits.       |
| `LSPSemanticTokensOptions` | interface | `{ legend, range?, full? }`                                                         | Describes the semantic token provider features selected by a language server.                |
| `LSPSemanticTokens`        | interface | `{ resultId?, data }`                                                               | Describes the encoded semantic tokens of one document.                                       |
| `LSPToken`                 | interface | `{ range, type, modifiers }`                                                        | Describes one decoded semantic token at its absolute position.                               |
| `readLSPTokens`            | function  | `(data: readonly number[], legend: LSPSemanticTokensLegend) => readonly LSPToken[]` | Reads relative semantic token data as tokens at absolute positions.                          |

### Guards

The validation surface provides these guards. `@orkestrel/jsonrpc` provides the JSON-RPC 2.0
envelope guards.

| Name                            | Kind     | Signature                                                  | Summary                                                                          |
| ------------------------------- | -------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------- |
| `isLSPPosition`                 | function | `(value: unknown) => value is LSPPosition`                 | Checks whether an unknown value is an LSP position.                              |
| `isLSPRange`                    | function | `(value: unknown) => value is LSPRange`                    | Checks whether an unknown value is an LSP range.                                 |
| `isLSPLocation`                 | function | `(value: unknown) => value is LSPLocation`                 | Checks whether an unknown value is an LSP location.                              |
| `isLSPCodeDescription`          | function | `(value: unknown) => value is LSPCodeDescription`          | Checks whether an unknown value is an LSP code description.                      |
| `isLSPDiagnosticRelated`        | function | `(value: unknown) => value is LSPDiagnosticRelated`        | Checks whether an unknown value is related diagnostic information.               |
| `isLSPDiagnostic`               | function | `(value: unknown) => value is LSPDiagnostic`               | Checks whether an unknown value is an LSP diagnostic.                            |
| `isLSPPublishDiagnosticsParams` | function | `(value: unknown) => value is LSPPublishDiagnosticsParams` | Checks whether an unknown value is published diagnostic parameters.              |
| `isLSPDocumentDiagnosticReport` | function | `(value: unknown) => value is LSPDocumentDiagnosticReport` | Checks whether an unknown value is a document diagnostic report.                 |
| `isLSPIdentity`                 | function | `(value: unknown) => value is LSPIdentity`                 | Checks whether an unknown value is an LSP identity.                              |
| `isLSPDiagnosticSeverity`       | const    | `Guard<LSPDiagnosticSeverity>`                             | Checks whether an unknown value is a diagnostic severity.                        |
| `isLSPDiagnosticTag`            | const    | `Guard<LSPDiagnosticTag>`                                  | Checks whether an unknown value is a diagnostic tag.                             |
| `isLSPTextDocumentSyncKind`     | const    | `Guard<LSPTextDocumentSyncKind>`                           | Checks whether an unknown value is a text synchronization mode.                  |
| `isLSPTextDocumentSyncOptions`  | function | `(value: unknown) => value is LSPTextDocumentSyncOptions`  | Checks whether an unknown value is expanded text synchronization options.        |
| `isLSPDiagnosticOptions`        | function | `(value: unknown) => value is LSPDiagnosticOptions`        | Checks whether an unknown value is diagnostic provider options.                  |
| `isLSPServerCapabilities`       | function | `(value: unknown) => value is LSPServerCapabilities`       | Checks whether an unknown value is server capabilities this client can consume.  |
| `isLSPInitializeResult`         | function | `(value: unknown) => value is LSPInitializeResult`         | Checks whether an unknown value is a successful initialize result.               |
| `isLSPTokenType`                | const    | `Guard<LSPTokenType>`                                      | Checks whether an unknown value is a semantic token type the protocol names.     |
| `isLSPTokenModifier`            | const    | `Guard<LSPTokenModifier>`                                  | Checks whether an unknown value is a semantic token modifier the protocol names. |
| `isLSPSemanticTokensLegend`     | function | `(value: unknown) => value is LSPSemanticTokensLegend`     | Checks whether an unknown value is a semantic token legend.                      |
| `isLSPSemanticTokensOptions`    | function | `(value: unknown) => value is LSPSemanticTokensOptions`    | Checks whether an unknown value is semantic token provider options.              |
| `isLSPSemanticTokens`           | function | `(value: unknown) => value is LSPSemanticTokens`           | Checks whether an unknown value is an encoded semantic token result.             |

### Constants

The constant surface provides these protocol names, advertisements, and limits.
`@orkestrel/jsonrpc` provides the JSON-RPC 2.0 error codes, and this table lists the LSP-specific ones.

| Name                        | Kind  | Signature                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  | Summary                                                                                          |
| --------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| `LSP_METHODS`               | const | `Readonly<{ readonly initialize: 'initialize'; readonly initialized: 'initialized'; readonly shutdown: 'shutdown'; readonly exit: 'exit'; readonly cancel: '$/cancelRequest'; readonly open: 'textDocument/didOpen'; readonly close: 'textDocument/didClose'; readonly diagnostic: 'textDocument/diagnostic'; readonly publish: 'textDocument/publishDiagnostics'; readonly tokens: 'textDocument/semanticTokens/full'; }>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                | Names the Language Server Protocol methods this client sends or consumes.                        |
| `LSP_ENCODINGS`             | const | `readonly ["utf-8", "utf-16", "utf-32"]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Lists the position encodings named by Language Server Protocol 3.18.                             |
| `LSP_ERROR_CODES`           | const | `readonly ["spawn", "framing", "protocol", "duplicate", "server", "timeout", "aborted", "closed"]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         | Lists the machine-readable failure categories an `LSPError` carries, in declaration order.       |
| `LSP_DIAGNOSTIC_SEVERITIES` | const | `readonly [1, 2, 3, 4]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Lists the diagnostic severities named by the Language Server Protocol, from error to hint.       |
| `LSP_DIAGNOSTIC_TAGS`       | const | `readonly [1, 2]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | Lists the diagnostic tags named by the Language Server Protocol.                                 |
| `LSP_SYNC_KINDS`            | const | `readonly [0, 1, 2]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Lists the text synchronization modes named by the Language Server Protocol.                      |
| `LSP_TOKEN_TYPES`           | const | `readonly ["namespace", "type", "class", "enum", "interface", "struct", "typeParameter", "parameter", "variable", "property", "enumMember", "event", "function", "method", "macro", "keyword", "modifier", "comment", "string", "number", "regexp", "operator", "decorator", "label"]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     | Lists the semantic token types named by Language Server Protocol 3.18, in declaration order.     |
| `LSP_TOKEN_MODIFIERS`       | const | `readonly ["declaration", "definition", "readonly", "static", "deprecated", "abstract", "async", "modification", "documentation", "defaultLibrary"]`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       | Lists the semantic token modifiers named by Language Server Protocol 3.18, in declaration order. |
| `LSP_CAPABILITIES`          | const | `Readonly<{ general: Readonly<{ positionEncodings: readonly string[]; }>; textDocument: Readonly<{ synchronization: Readonly<{}>; publishDiagnostics: Readonly<{ relatedInformation: true; tagSupport: Readonly<{ valueSet: readonly [1, 2]; }>; codeDescriptionSupport: true; }>; diagnostic: Readonly<{ relatedInformation: true; tagSupport: Readonly<{ valueSet: readonly [1, 2]; }>; codeDescriptionSupport: true; }>; semanticTokens: Readonly<{ requests: Readonly<{ full: true; }>; tokenTypes: readonly ["namespace", "type", "class", "enum", "interface", "struct", "typeParameter", "parameter", "variable", "property", "enumMember", "event", "function", "method", "macro", "keyword", "modifier", "comment", "string", "number", "regexp", "operator", "decorator", "label"]; tokenModifiers: readonly ["declaration", "definition", "readonly", "static", "deprecated", "abstract", "async", "modification", "documentation", "defaultLibrary"]; formats: readonly ["relative"]; overlappingTokenSupport: true; multilineTokenSupport: false; }>; }>; }>` | Describes the capabilities this client advertises in its initialize request.                     |
| `LSP_TIMEOUT`               | const | `30000`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Names the default request-settlement timeout, `30_000` milliseconds.                             |
| `LSP_REQUEST_CANCELLED`     | const | `-32800`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Identifies a Language Server Protocol request cancelled by the client, `-32800`.                 |
| `LSP_CONTENT_MODIFIED`      | const | `-32801`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Identifies a request invalidated by modified document content, `-32801`.                         |
| `LSP_SERVER_CANCELLED`      | const | `-32802`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Identifies a Language Server Protocol request cancelled by the server, `-32802`.                 |
| `LSP_REQUEST_FAILED`        | const | `-32803`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | Identifies a valid Language Server Protocol request that could not complete, `-32803`.           |
| `LSP_CONTENT_LIMIT`         | const | `67108864`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 | Bounds an accepted base-protocol content body to 64 MiB.                                         |
| `LSP_HEADER_LIMIT`          | const | `65536`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Bounds an accepted base-protocol header to 64 KiB.                                               |

## Tests

- [`tests/guides.test.ts`](../tests/guides.test.ts) — the `## Surface` ↔ `src/core` and `src/server` bijection, the `LSPClientInterface` ↔ `LSPClient` and `LSPTransportInterface` method bijections, and the equality gate: every `Summary` cell against its declaration's description paragraph, the titled `Create a client and inspect a document` fence against the `@example` block of that title (pinned so the titled pair cannot be retired silently), and the README pitch against this guide's tagline. It also runs the flagship fences and asserts the values their comments claim.
- [`tests/src/core/LSPClient.test.ts`](../tests/src/core/LSPClient.test.ts) — the handshake, the ready and dead generations, document ownership, the pull and push diagnostics paths, the semantic token request, the abort and timeout bounds, and bounded teardown.
- [`tests/src/core/factories.test.ts`](../tests/src/core/factories.test.ts) — `createLSPClient` returns a working `LSPClientInterface` over the options it is handed.
- [`tests/src/core/LSPFraming.test.ts`](../tests/src/core/LSPFraming.test.ts) — frame transitions, retained incomplete state, refusal contexts, and coalesced-frame depth.
- [`tests/src/core/LSPChain.test.ts`](../tests/src/core/LSPChain.test.ts) — segment order, owned joins and tails, iterator exhaustion, and a deep single-byte chain.
- [`tests/src/core/LSPSession.test.ts`](../tests/src/core/LSPSession.test.ts) — split-byte decoding, accepted capability snapshots, document ownership, and recorded and forgotten diagnostic entries.
- [`tests/src/core/helpers.test.ts`](../tests/src/core/helpers.test.ts) — `encodeLSPMessage`, the `scanLSPBoundary` index, the `readLSPHeader` and `readLSPBody` grammars with their coded refusals, the `readLSPTokens` decoder, and `waitForDeadline`.
- [`tests/src/core/parsers.test.ts`](../tests/src/core/parsers.test.ts) — `parseLSPMessages` over split, coalesced, and malformed frames, and the state it retains between calls.
- [`tests/src/core/validators.test.ts`](../tests/src/core/validators.test.ts) — every guard accepts its own shape, refuses a near miss, and stays total for a hostile value.
- [`tests/src/server/factories.test.ts`](../tests/src/server/factories.test.ts) — `createLSPStdioTransport` returns a working `LSPStdioTransportInterface` over the options it is handed.
- [`tests/src/server/transports/LSPStdioTransport.test.ts`](../tests/src/server/transports/LSPStdioTransport.test.ts) — spawning, byte carriage into the child and out of it, generation ownership and reconnection, `pid`, and the bounded termination window against a child whose grandchild holds its standard output.
- [`tests/integration.test.ts`](../tests/integration.test.ts) — the core client driving real Oxlint and TypeScript language server children through the stdio transport, and the lifecycle, token decoding, and token request matrices walked against the real client and decoder.
- [`tests/conformance.test.ts`](../tests/conformance.test.ts) — the subset of Language Server Protocol 3.18 this package speaks, read against the mirrored metaModel instance.
