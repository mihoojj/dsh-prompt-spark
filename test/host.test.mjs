import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import * as host from '../index.js'

const ROUTE = '/dsh-prompt-spark/rewrite'

function makeReq({ method = 'POST', body = '', headers = {} } = {}) {
  let resumed = false
  return {
    method,
    headers,
    get resumed() {
      return resumed
    },
    resume() {
      resumed = true
    },
    async *[Symbol.asyncIterator]() {
      yield Buffer.from(body, 'utf8')
    },
  }
}

function makeRes() {
  const listeners = new Map()
  const res = {
    statusCode: 0,
    headers: {},
    body: '',
    writableEnded: false,
    destroyed: false,
    setHeader(key, value) {
      res.headers[key.toLowerCase()] = value
    },
    end(chunk) {
      res.body += chunk === undefined ? '' : String(chunk)
      res.writableEnded = true
    },
    once(event, fn) {
      listeners.set(event, fn)
    },
    off(event) {
      listeners.delete(event)
    },
    on() {},
  }
  return res
}

function makeCtx({ rejection, llm, agents, defaultModel } = {}) {
  const routes = []
  const effects = []
  const ctx = {
    connection: {
      requestRejection: () => rejection,
    },
    webServer: {
      register(route) {
        routes.push(route)
        return () => {}
      },
    },
    effect(fn, label) {
      effects.push(label)
      return fn()
    },
    get(key) {
      if (key === 'llm') return llm
      if (key === 'agents') return agents
      if (key === 'agentDefaultModel') return defaultModel
      return undefined
    },
    routes,
    effects,
  }
  return ctx
}

function fakeLlm(chunks, calls = []) {
  return {
    calls,
    stream(options) {
      calls.push(options)
      return (async function* () {
        for (const chunk of chunks) yield chunk
      })()
    },
  }
}

function textChunks(text, reason = { kind: 'stop' }) {
  return [
    { type: 'block-start', index: 0, blockType: 'text' },
    ...String(text).split(' ').filter(Boolean).map((part) => ({ type: 'text-delta', index: 0, text: part + ' ' })),
    { type: 'finish', reason },
  ]
}

async function invoke(ctx, req, res = makeRes()) {
  const route = ctx.routes[0]
  assert.ok(route, 'route must be registered')
  await route.handler(req, res)
  return res
}

test('exports the host inject list and no Config (no settings page)', () => {
  assert.deepEqual(host.inject, ['webServer', 'connection'])
  assert.equal(host.Config, undefined)
  assert.equal(host.name, 'prompt-spark')
})

test('registers one exact POST route at the package path', () => {
  const ctx = makeCtx()
  host.apply(ctx)
  assert.equal(ctx.routes.length, 1)
  assert.equal(ctx.routes[0].kind, 'exact')
  assert.equal(ctx.routes[0].path, ROUTE)
  assert.equal(typeof ctx.routes[0].handler, 'function')
  assert.equal(ctx.effects.length, 1)
})

test('the client half fetches the same path the host serves', () => {
  const client = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')
  assert.match(client, /dsh-prompt-spark\/rewrite/)
  assert.doesNotMatch(client, /fetch\("/)
  assert.equal(ROUTE, '/dsh-prompt-spark/rewrite')
})

test('an unadmitted request is fenced with 403 before any model work', async () => {
  const llm = fakeLlm(textChunks('x'))
  const ctx = makeCtx({ rejection: 403, llm })
  host.apply(ctx)
  const res = await invoke(ctx, makeReq({ body: JSON.stringify({ draft: 'hi' }) }))
  assert.equal(res.statusCode, 403)
  assert.equal(res.body, '')
  assert.equal(llm.calls.length, 0)
})

test('any non-undefined rejection is reported as 403', async () => {
  const llm = fakeLlm(textChunks('x'))
  const ctx = makeCtx({ rejection: 401, llm })
  host.apply(ctx)
  const res = await invoke(ctx, makeReq({ body: '{}' }))
  assert.equal(res.statusCode, 403)
  assert.equal(llm.calls.length, 0)
})

test('only POST is accepted', async () => {
  const llm = fakeLlm(textChunks('x'))
  const ctx = makeCtx({ llm })
  host.apply(ctx)
  const res = await invoke(ctx, makeReq({ method: 'GET', body: '' }))
  assert.equal(res.statusCode, 405)
  assert.equal(res.headers.allow, 'POST')
  assert.deepEqual(JSON.parse(res.body), { ok: false, code: 'METHOD_NOT_ALLOWED' })
})

test('rejects malformed, empty, and oversized bodies', async () => {
  const ctx = makeCtx({ llm: fakeLlm(textChunks('x')) })
  host.apply(ctx)

  let res = await invoke(ctx, makeReq({ body: 'not json' }))
  assert.equal(res.statusCode, 400)
  assert.equal(JSON.parse(res.body).code, 'BAD_JSON')

  res = await invoke(ctx, makeReq({ body: JSON.stringify({ draft: '   ' }) }))
  assert.equal(res.statusCode, 400)
  assert.equal(JSON.parse(res.body).code, 'EMPTY_DRAFT')

  const oversized = JSON.stringify({ draft: 'x'.repeat(17 * 1024) })
  const req = makeReq({ body: oversized })
  res = await invoke(ctx, req)
  assert.equal(res.statusCode, 413)
  assert.equal(JSON.parse(res.body).code, 'BODY_TOO_LARGE')
  assert.equal(req.resumed, true)
})

test('reports a missing LLM service and a missing model selection', async () => {
  let ctx = makeCtx({})
  host.apply(ctx)
  let res = await invoke(ctx, makeReq({ body: JSON.stringify({ draft: 'hello' }) }))
  assert.equal(res.statusCode, 503)
  assert.equal(JSON.parse(res.body).code, 'NO_LLM')

  const ctxNoModel = makeCtx({ llm: fakeLlm(textChunks('x')) })
  host.apply(ctxNoModel)
  res = await invoke(ctxNoModel, makeReq({ body: JSON.stringify({ draft: 'hello' }) }))
  assert.equal(res.statusCode, 503)
  assert.equal(JSON.parse(res.body).code, 'NO_MODEL')
})

test('rewrites the draft through llm.stream using the session route', async () => {
  const calls = []
  const llm = fakeLlm(textChunks('Clearer hello'), calls)
  const agents = { get: (id) => (id === 'session-1' ? { options: { provider: 'agent-provider', model: 'agent-model', reasoningEffort: 'high' } } : undefined) }
  const ctx = makeCtx({ llm, agents })
  host.apply(ctx)

  const res = await invoke(ctx, makeReq({ body: JSON.stringify({ draft: 'hello', sessionId: 'session-1' }) }))
  assert.equal(res.statusCode, 200)
  assert.deepEqual(JSON.parse(res.body), { ok: true, text: 'Clearer hello' })

  assert.equal(calls.length, 1)
  const options = calls[0]
  assert.equal(options.provider, 'agent-provider')
  assert.equal(options.model, 'agent-model')
  assert.equal(options.maxTokens, 4096)
  assert.equal(options.reasoningEffort, 'high')
  assert.equal(typeof options.system, 'string')
  assert.ok(options.system.length > 0)
  assert.deepEqual(options.messages, [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }])
  assert.ok(options.signal instanceof AbortSignal)
})

test('falls back to the configured default selection', async () => {
  const calls = []
  const llm = fakeLlm(textChunks('ok'), calls)
  const agents = { get: () => undefined }
  const defaultModel = { currentSelection: () => ({ provider: 'default-provider', model: 'default-model' }) }
  const ctx = makeCtx({ llm, agents, defaultModel })
  host.apply(ctx)

  const res = await invoke(ctx, makeReq({ body: JSON.stringify({ draft: 'hello', sessionId: 'gone' }) }))
  assert.equal(res.statusCode, 200)
  assert.equal(calls[0].provider, 'default-provider')
  assert.equal(calls[0].model, 'default-model')
  assert.equal(calls[0].reasoningEffort, undefined)
})

test('a failed finish reports kind and failure code without throwing', async () => {
  const llm = fakeLlm([
    { type: 'finish', reason: { kind: 'error', failure: { code: 'AUTH', message: 'bad key' } } },
  ])
  const ctx = makeCtx({ llm, defaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) } })
  host.apply(ctx)
  const res = await invoke(ctx, makeReq({ body: JSON.stringify({ draft: 'hello' }) }))
  assert.equal(res.statusCode, 200)
  assert.deepEqual(JSON.parse(res.body), { ok: false, code: 'error', failureCode: 'AUTH', message: 'bad key' })
})

test('accepts a finish chunk that carries kind and failure directly', async () => {
  const llm = fakeLlm([{ type: 'finish', kind: 'aborted', failure: { code: 'ABORTED' } }])
  const ctx = makeCtx({ llm, defaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) } })
  host.apply(ctx)
  const res = await invoke(ctx, makeReq({ body: JSON.stringify({ draft: 'hello' }) }))
  assert.deepEqual(JSON.parse(res.body), { ok: false, code: 'aborted', failureCode: 'ABORTED' })
})

test('an empty rewrite is a failure, not a silent draft wipe', async () => {
  const llm = fakeLlm([{ type: 'finish', reason: { kind: 'stop' } }])
  const ctx = makeCtx({ llm, defaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) } })
  host.apply(ctx)
  const res = await invoke(ctx, makeReq({ body: JSON.stringify({ draft: 'hello' }) }))
  assert.equal(res.statusCode, 200)
  assert.deepEqual(JSON.parse(res.body), { ok: false, code: 'EMPTY_RESPONSE' })
})

test('a throwing stream becomes a failure result', async () => {
  const llm = {
    stream() {
      return (async function* () {
        throw new Error('boom')
      })()
    },
  }
  const ctx = makeCtx({ llm, defaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) } })
  host.apply(ctx)
  const res = await invoke(ctx, makeReq({ body: JSON.stringify({ draft: 'hello' }) }))
  assert.equal(res.statusCode, 200)
  const payload = JSON.parse(res.body)
  assert.equal(payload.ok, false)
  assert.equal(payload.code, 'error')
  assert.equal(payload.failureCode, 'INTERNAL')
})

test('style presets are fixed and reach the system prompt', async () => {
  const seen = []
  const llm = {
    calls: seen,
    stream(options) {
      seen.push(options)
      return (async function* () {
        yield { type: 'text-delta', index: 0, text: 'tighter' }
        yield { type: 'finish', reason: { kind: 'stop' } }
      })()
    },
  }
  const ctx = makeCtx({ llm, defaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) } })
  host.apply(ctx)

  assert.equal(JSON.parse((await invoke(ctx, makeReq({ body: JSON.stringify({ draft: 'hi' }) }))).body).ok, true)
  assert.match(seen[0].system, /clearer/i)

  for (const [style, phrase] of [
    ['concise', /shorter/i],
    ['formal', /formal, professional/i],
    ['casual', /casual, conversational/i],
  ]) {
    const res = await invoke(ctx, makeReq({ body: JSON.stringify({ draft: 'hi', style }) }))
    assert.equal(JSON.parse(res.body).ok, true)
    assert.match(seen.at(-1).system, phrase)
  }

  const bad = await invoke(ctx, makeReq({ body: JSON.stringify({ draft: 'hi', style: 'poetic' }) }))
  assert.equal(bad.statusCode, 400)
  assert.equal(JSON.parse(bad.body).code, 'BAD_STYLE')
})

test('selection mode sends the fragment plus the surrounding draft as context', async () => {
  const calls = []
  const llm = fakeLlm([{ type: 'text-delta', index: 0, text: 'Selected fragment, rewritten.' }, { type: 'finish', reason: { kind: 'stop' } }], calls)
  const ctx = makeCtx({ llm, defaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) } })
  host.apply(ctx)

  const body = JSON.stringify({
    draft: 'this part',
    mode: 'selection',
    context: 'before this part and after',
    style: 'concise',
  })
  const res = await invoke(ctx, makeReq({ body }))
  assert.equal(res.statusCode, 200)
  assert.deepEqual(JSON.parse(res.body), { ok: true, text: 'Selected fragment, rewritten.' })
  const input = calls[0].messages[0].content[0].text
  assert.match(input, /Surrounding draft \(context only/)
  assert.match(input, /before this part and after/)
  assert.match(input, /Selected fragment to rewrite/)
  assert.match(input, /this part/)
  assert.match(calls[0].system, /rewrite only that fragment/i)
  assert.match(calls[0].system, /shorter/i)
})

test('rejects an unknown mode and an oversized selection context', async () => {
  const llm = fakeLlm([{ type: 'finish', reason: { kind: 'stop' } }])
  const ctx = makeCtx({ llm, defaultModel: { currentSelection: () => ({ provider: 'p', model: 'm' }) } })
  host.apply(ctx)

  const badMode = await invoke(ctx, makeReq({ body: JSON.stringify({ draft: 'hi', mode: 'whole-page' }) }))
  assert.equal(badMode.statusCode, 400)
  assert.equal(JSON.parse(badMode.body).code, 'BAD_MODE')

  const big = await invoke(ctx, makeReq({
    body: JSON.stringify({ draft: 'hi', mode: 'selection', context: 'x'.repeat(6001) }),
  }))
  assert.equal(big.statusCode, 413)
  assert.equal(JSON.parse(big.body).code, 'CONTEXT_TOO_LONG')
})

