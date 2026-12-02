# Research: reading a bounded slice of an untrusted HTTP error body

Scope: a tiny Apache-2.0 TypeScript library (Node ≥ 22, one runtime dependency,
`neverthrow`) that wants at most N bytes of an error body, decoded as UTF-8,
without leaking a reader lock or buffering an unbounded response.

## 1. Candidate libraries and helpers

| Option | What it does | Licence / maintenance | Pros / cons | Runtime dep for this library? |
| --- | --- | --- | --- | --- |
| `raw-body` v4.0.0 `getRawBodyWeb` | Reads a WHATWG `ReadableStream` (e.g. `fetch` body) with `limit` (bytes), optional `length`, and `encoding`; `TextDecoder` with `{stream:true}` plus a final `decode()`; errors carry `type` (`entity.too.large`, `request.size.invalid`, …) | MIT, healthy; v4 published 12 Jul 2026, Node ≥ 22 ([npm](https://www.npmjs.com/package/raw-body), [v4 release notes](https://github.com/stream-utils/raw-body/releases/tag/v4.0.0)) | + battle-tested, byte-accurate, fails as soon as `length`/`limit` is exceeded; − **releases the reader lock on error but never cancels the stream** — caller must `stream.cancel()`; ESM-only; pulls in `bytes` + `http-errors` ([source](https://github.com/stream-utils/raw-body/blob/master/src/index.ts)) | Viable if deps are acceptable; otherwise heavier than the problem |
| `ky` v2.2.0 `maxResponseSize` | Wraps `Response.body` in a `TransformStream` that throws `ResponseSizeError` past N post-decompression bytes and cancels the body | MIT, active (npm updated Oct 2026) ([npm](https://www.npmjs.com/package/ky), [source](https://github.com/sindresorhus/ky/blob/main/source/utils/body.ts)) | + correct streaming counter, cancels on overflow, handles null-body statuses; − full HTTP client (retries, hooks, timeouts); explicitly "limits body bytes, not total memory usage" | No — it replaces the caller's HTTP client |
| `get-stream` v9.0.1 `getStreamAsBuffer(…, {maxBuffer})` | Buffers Node/web streams with a byte `maxBuffer`, rejects with `MaxBufferError` | MIT; widely used but last npm update Mar 2024 → low cadence ([npm](https://www.npmjs.com/package/get-stream)) | + simple, cross-runtime; − `maxBuffer` for text counts `string.length`, not bytes, so use the buffer method; generic library, no decoding/length logic ([source](https://github.com/sindresorhus/get-stream/blob/main/source/contents.js)) | Marginal; a short local helper is clearer |
| `readable-stream-sized-reader` | Web-stream reader with `read(n)` sized reads | MIT, `0.1.0-SNAPSHOT`, no recent release ([repo](https://github.com/nwtgck/readable-stream-sized-reader)) | + useful primitive; − does not enforce a total limit; dormant | No |
| Built-ins: `ReadableStream`, `TextDecoder`, `AbortSignal.timeout` | Everything needed for a ~30-line bounded reader | Spec/Node built-in | + zero dependencies, no supply-chain surface; − correctness is our responsibility | **Yes (recommended)** |

## 2. Web Streams reader semantics

`getReader()` locks the stream (`stream.locked === true`); while locked,
`stream.cancel()` rejects with `TypeError` without cancelling
([Streams §4.2.4](https://streams.spec.whatwg.org/#rs-prototype),
[Node](https://nodejs.org/api/webstreams.html#readablestreamgetreaderoptions)).
`read()` resolves `{value, done:false}`, resolves `{value:undefined, done:true}`
at close, and **rejects with the stream's stored error** when errored
([Streams §4.4.3](https://streams.spec.whatwg.org/#default-reader-prototype)).
`reader.cancel(reason)` invokes the underlying source's cancel; the stream
closes even if that shutdown fails, with the failure surfaced only to the
cancel caller ([Streams §2.1](https://streams.spec.whatwg.org/#rs-model)).
`releaseLock()` does **not** cancel: pending `read()` promises reject with
`TypeError` and unread chunks stay queued for the next reader
([Streams §4.4.3](https://streams.spec.whatwg.org/#default-reader-prototype)).
`reader.closed` rejects on stream error or early lock release
([Node](https://nodejs.org/api/webstreams.html#readablestreamdefaultreaderclosed)).
Async iteration cancels the stream on `break`/`return`/`throw` by default;
`values({preventCancel:true})` opts out
([Node](https://nodejs.org/api/webstreams.html#readablestreamvaluesoptions)).
Web streams may error with *any* value, so normalise non-Errors before rethrowing
([raw-body source](https://github.com/stream-utils/raw-body/blob/master/src/index.ts)).

## 3. `TextDecoder`, streaming, and UTF-8 boundaries

UTF-8 scalars take 1–4 bytes, so a byte limit can split a sequence. In the
default `replacement` error mode an incomplete/invalid tail becomes U+FFFD;
`fatal:true` instead throws `TypeError`
([Encoding §7.2](https://encoding.spec.whatwg.org/#interface-textdecoder),
[MDN](https://developer.mozilla.org/en-US/docs/Web/API/TextDecoder/TextDecoder),
[Node](https://nodejs.org/api/util.html#textdecoderdecodeinput-options)). This is
a security concern: U+FFFD substitution can change how delimiters are parsed
([Encoding §2](https://encoding.spec.whatwg.org/#security-background)). With
`{stream:true}` the spec sets "do not flush": decoder state and the I/O queue
are preserved, an incomplete tail is buffered and emitted on the next call, and
only a final `decode()` flushes
([Encoding §7.2](https://encoding.spec.whatwg.org/#interface-textdecoder),
[Node](https://nodejs.org/api/util.html#textdecoderdecodeinput-options)). So
decode each chunk with `stream:true`, call `decode()` once at EOF, and expect
U+FFFD if you truncated mid-character (or trim the partial tail / use `fatal`).

## 4. Strategies

- **Cancel on every abnormal exit:** hold one reader; in `catch` do
  `await reader.cancel(reason).catch(() => {})`, then `releaseLock()` in
  `finally` (and on success too). `releaseLock()` alone is insufficient. When a
  native body method owns the lock, abort the request signal instead
  ([ky source](https://github.com/sindresorhus/ky/blob/main/source/core/Ky.ts)).
- **No-progress chunks:** a byte counter ignores zero-length chunks; thus an
  endless stream of empty chunks never terminates. Combine the byte cap with a
  deadline (`AbortSignal.timeout`) and reject non-byte chunks; BYOB `read(view,
  {min:1})` can require progress where available
  ([Streams §4.5](https://streams.spec.whatwg.org/#byob-reader-read),
  [raw-body source](https://github.com/stream-utils/raw-body/blob/master/src/index.ts)).
- **Text-only wrappers:** Forge `invokeRemote` returns
  `Pick<Response,'json'|'text'|'arrayBuffer'|'ok'|'status'|'statusText'|'headers'>`
  — no `body`, no reader, no cancel
  ([Forge docs](https://developer.atlassian.com/platform/forge/runtime-reference/invoke-remote-api/));
  `requestRemote` states streaming is unsupported
  ([Forge docs](https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/requestRemote/)).
  Only post-hoc length checks on the already-materialised string are possible.
- **`content-length`:** parse as a safe integer and reject early if over N, but
  never rely on it: it may be absent, counts encoded bytes before
  decompression, and senders must not forward values known to be incorrect;
  recipients must anticipate huge numerals/overflow
  ([RFC 9110 §8.6](https://httpwg.org/specs/rfc9110.html#field.content-length),
  [ky source](https://github.com/sindresorhus/ky/blob/main/source/utils/body.ts)).
  Always count streamed bytes; `raw-body` also accepts `length` for a cross-check.

## 5. Recommendation

| Choice | Pros | Cons |
| --- | --- | --- |
| Local ~30-line helper (recommended) | zero deps; exact control of cancel/lock/UTF-8 boundary | must be tested carefully |
| `raw-body/getRawBodyWeb` | mature, typed errors, byte + length checks | caller must still cancel on error; 3 packages |
| `ky` | turnkey `maxResponseSize` | wrong-sized tool for a tiny lib |
| text-only wrapper | no stream needed | **no byte bound possible** |

**Honest guarantee for text-only wrappers:** *"After the wrapper has fully
materialised the body, we reject or truncate text whose re-encoded size exceeds
N bytes. We cannot bound memory, transfer, or time, and we cannot cancel a
stream that was never exposed."*

## Sources

1. https://streams.spec.whatwg.org/ · 2. https://nodejs.org/api/webstreams.html
3. https://encoding.spec.whatwg.org/ · 4. https://nodejs.org/api/util.html
5. https://developer.mozilla.org/en-US/docs/Web/API/TextDecoder/TextDecoder
6. https://httpwg.org/specs/rfc9110.html#field.content-length
7. https://www.npmjs.com/package/raw-body · https://github.com/stream-utils/raw-body
8. https://www.npmjs.com/package/ky · https://github.com/sindresorhus/ky
9. https://www.npmjs.com/package/get-stream · https://github.com/sindresorhus/get-stream
10. https://github.com/nwtgck/readable-stream-sized-reader
11. https://developer.atlassian.com/platform/forge/runtime-reference/invoke-remote-api/
12. https://developer.atlassian.com/platform/forge/apis-reference/ui-api-bridge/requestRemote/
