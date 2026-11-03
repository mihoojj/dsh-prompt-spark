/**
 * dsh-prompt-spark — host half.
 *
 * One exact HTTP route that rewrites a chat draft through the composition's
 * LLM service. The route lives behind the Connection trust fence: every
 * request is refused before any model work unless the carrier admits it.
 * No configuration is declared on purpose — the tunables below are fixed.
 */
export const name = 'prompt-spark'

/** The route carrier and the browser-request trust fence. */
export const inject = ['webServer', 'connection']

/** Exact route path; the browser half resolves the same relative path. */
const ROUTE = '/dsh-prompt-spark/rewrite'
/** Drafts are short composer text; anything larger than this body is hostile. */
const MAX_BODY_BYTES = 16 * 1024
/** Hard ceiling on the draft text handed to the model. */
const MAX_DRAFT_CHARS = 8000
/** Hard ceiling on the surrounding draft sent with a selection rewrite. */
const MAX_CONTEXT_CHARS = 6000
/** Fixed output budget for one rewrite. */
const MAX_OUTPUT_TOKENS = 4096
/** One rewrite must settle within this budget. */
const TIMEOUT_MS = 90_000

/** Fixed style presets — the product has no settings page, so these are the set. */
const STYLES = {
  clear: 'Make it clearer and easier to act on: remove ambiguity and redundancy, keep every concrete fact.',
  concise: 'Make it shorter and tighter: keep every concrete fact, cut filler, repetition and hedging.',
  formal: 'Rewrite it in a more formal, professional register suitable for work communication.',
  casual: 'Rewrite it in a more casual, conversational register, like writing to a friendly teammate.',
}
const STYLE_IDS = Object.keys(STYLES)

const BASE_PROMPT = [
  'You are a writing assistant inside a chat composer.',
  "Rewrite the user's draft message; keep the original intent, language, and every concrete fact.",
  'Return only the rewritten message text: no preamble, no quotes, no explanation, no markdown fence.',
].join(' ')

/** JSON response helper; every outcome is live facts, never cached. */
function sendJson(res, status, payload) {
  if (res.writableEnded || res.destroyed) return
  res.statusCode = status
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.end(JSON.stringify(payload))
}

/** Collect a bounded request body as UTF-8 text; null past the ceiling. */
async function readBoundedBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.byteLength
    if (size > MAX_BODY_BYTES) {
      req.resume()
      return null
    }
    chunks.push(chunk)
  }
  return Buffer.concat(chunks, size).toString('utf8')
}

/** The composition's agent registry, read defensively (it is optional). */
function resolveSelection(ctx, sessionId) {
  try {
    const agents = ctx.get('agents')
    if (agents !== undefined && typeof sessionId === 'string' && typeof agents.get === 'function') {
      const options = agents.get(sessionId)?.options
      if (options !== undefined && typeof options.provider === 'string' && typeof options.model === 'string') {
        return { provider: options.provider, model: options.model, reasoningEffort: options.reasoningEffort }
      }
    }
  } catch {
    // A broken agent lookup falls through to the configured default.
  }
  try {
    const fallback = ctx.get('agentDefaultModel')?.currentSelection?.()
    if (fallback !== undefined && typeof fallback.provider === 'string' && typeof fallback.model === 'string') {
      return { provider: fallback.provider, model: fallback.model, reasoningEffort: fallback.reasoningEffort }
    }
  } catch {
    // No default selection available.
  }
  return undefined
}

/** Build the fixed system prompt and the model-visible input for one rewrite. */
function buildRequest(styleId, mode, draft, context) {
  const style = STYLES[styleId]
  if (mode === 'selection') {
    return {
      system: `${BASE_PROMPT} ${style} When a selected fragment is given, rewrite only that fragment and keep it consistent with the surrounding draft; return only the rewritten fragment.`,
      text: [
        'Surrounding draft (context only — never rewrite it):',
        '<context>',
        context ?? '',
        '</context>',
        '',
        'Selected fragment to rewrite:',
        '<fragment>',
        draft,
        '</fragment>',
      ].join('\n'),
    }
  }
  return { system: `${BASE_PROMPT} ${style}`, text: draft }
}

/** Consume the model stream, accumulating text and the terminal outcome. */
async function streamRewrite(llm, selection, request, signal) {
  const text = []
  let finishKind = 'stop'
  let failureCode
  let failureMessage
  try {
    const chunks = llm.stream({
      provider: selection.provider,
      model: selection.model,
      messages: [{ role: 'user', content: [{ type: 'text', text: request.text }] }],
      system: request.system,
      maxTokens: MAX_OUTPUT_TOKENS,
      signal,
      ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
    })
    for await (const chunk of chunks) {
      if (chunk === null || typeof chunk !== 'object') continue
      if (chunk.type === 'text-delta') {
        if (typeof chunk.text === 'string') text.push(chunk.text)
      } else if (chunk.type === 'finish') {
        const reason = chunk.reason ?? chunk
        if (typeof reason.kind === 'string') finishKind = reason.kind
        const failure = reason.failure
        if (failure !== undefined) {
          if (typeof failure.code === 'string') failureCode = failure.code
          if (typeof failure.message === 'string') failureMessage = failure.message
        }
      }
    }
  } catch (error) {
    finishKind = signal.aborted ? 'aborted' : 'error'
    failureCode = typeof error?.code === 'string' ? error.code : 'INTERNAL'
    failureMessage = error instanceof Error ? error.message : undefined
  }
  return { text: text.join(''), finishKind, failureCode, failureMessage }
}

export function apply(ctx) {
  /** Answer an untrusted/unauthenticated request; true when it was rejected. */
  const rejected = (req, res) => {
    const rejection = ctx.connection.requestRejection(req)
    if (rejection === undefined) return false
    res.statusCode = 403
    res.setHeader('cache-control', 'no-store')
    res.end()
    return true
  }

  const handler = async (req, res) => {
    if (rejected(req, res)) return
    if (req.method !== 'POST') {
      res.setHeader('allow', 'POST')
      sendJson(res, 405, { ok: false, code: 'METHOD_NOT_ALLOWED' })
      return
    }
    const raw = await readBoundedBody(req)
    if (raw === null) {
      sendJson(res, 413, { ok: false, code: 'BODY_TOO_LARGE' })
      return
    }
    let body
    try {
      body = JSON.parse(raw)
    } catch {
      sendJson(res, 400, { ok: false, code: 'BAD_JSON' })
      return
    }
    const draft = typeof body?.draft === 'string' ? body.draft : ''
    if (draft.trim() === '') {
      sendJson(res, 400, { ok: false, code: 'EMPTY_DRAFT' })
      return
    }
    if (draft.length > MAX_DRAFT_CHARS) {
      sendJson(res, 413, { ok: false, code: 'DRAFT_TOO_LONG' })
      return
    }
    const styleId = typeof body?.style === 'string' ? body.style : 'clear'
    if (!STYLE_IDS.includes(styleId)) {
      sendJson(res, 400, { ok: false, code: 'BAD_STYLE' })
      return
    }
    const rawMode = body?.mode
    if (rawMode !== undefined && rawMode !== 'draft' && rawMode !== 'selection') {
      sendJson(res, 400, { ok: false, code: 'BAD_MODE' })
      return
    }
    const mode = rawMode === 'selection' ? 'selection' : 'draft'
    let context
    if (mode === 'selection' && typeof body?.context === 'string') {
      context = body.context
      if (context.length > MAX_CONTEXT_CHARS) {
        sendJson(res, 413, { ok: false, code: 'CONTEXT_TOO_LONG' })
        return
      }
    }
    const request = buildRequest(styleId, mode, draft, context)
    const llm = ctx.get('llm')
    if (llm === undefined) {
      sendJson(res, 503, { ok: false, code: 'NO_LLM' })
      return
    }
    const selection = resolveSelection(ctx, typeof body?.sessionId === 'string' ? body.sessionId : undefined)
    if (selection === undefined) {
      sendJson(res, 503, { ok: false, code: 'NO_MODEL' })
      return
    }

    const controller = new AbortController()
    const onClose = () => controller.abort()
    res.once('close', onClose)
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
    let outcome
    try {
      outcome = await streamRewrite(llm, selection, request, controller.signal)
    } finally {
      clearTimeout(timer)
      res.off('close', onClose)
    }
    if (res.writableEnded || res.destroyed) return

    const rewritten = outcome.text.trim()
    if (outcome.finishKind !== 'stop' && outcome.finishKind !== 'max-tokens') {
      sendJson(res, 200, {
        ok: false,
        code: outcome.finishKind,
        ...(outcome.failureCode === undefined ? {} : { failureCode: outcome.failureCode }),
        ...(outcome.failureMessage === undefined ? {} : { message: outcome.failureMessage }),
      })
      return
    }
    if (rewritten === '') {
      sendJson(res, 200, { ok: false, code: 'EMPTY_RESPONSE' })
      return
    }
    sendJson(res, 200, { ok: true, text: rewritten })
  }

  ctx.effect(
    () => ctx.webServer.register({ kind: 'exact', path: ROUTE, handler }),
    'prompt-spark: rewrite route',
  )
}
