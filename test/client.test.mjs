import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'

const clientSource = fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8')

/** Current selection text; the component reads it through window.getSelection(). */
let currentSelection = ''

/** Evaluate the module-loader bundle and return its loader entry. */
function loadClient() {
  let entry
  const listeners = new Map()
  const windowObj = {
    __ModuleLoader__: { load: (value) => { entry = value } },
    innerWidth: 1440,
    innerHeight: 900,
    getSelection: () => ({ toString: () => currentSelection }),
    addEventListener(type, fn) {
      const set = listeners.get(type) ?? new Set()
      set.add(fn)
      listeners.set(type, set)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
  }
  const documentObj = {
    baseURI: 'http://127.0.0.1:64003/',
    addEventListener(type, fn) {
      const set = listeners.get(type) ?? new Set()
      set.add(fn)
      listeners.set(type, set)
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn)
    },
  }
  new Function('window', 'document', clientSource)(windowObj, documentObj)
  assert.ok(entry, 'client bundle must register a module-loader entry')
  return {
    entry,
    fire(type, event) {
      return [...(listeners.get(type) ?? [])].map((fn) => fn(event))
    },
  }
}

/** Minimal React + slot-props harness: hooks are kept per mount and re-render like React. */
function mount(options = {}) {
  const { entry, fire } = loadClient()
  const hooks = []
  let cursor = 0
  let rerender = () => {}

  const React = {
    Fragment: Symbol('fragment'),
    createElement(type, props, ...children) {
      const node = {
        type,
        props: { ...(props || {}), children: children.flat(Infinity) },
        getBoundingClientRect: () => ({ x: 100, y: 500, left: 100, top: 500, right: 128, bottom: 528, width: 28, height: 28 }),
        contains: () => false,
      }
      if (props && props.ref && typeof props.ref === 'object') props.ref.current = node
      return node
    },
    useState(initial) {
      const index = cursor++
      if (hooks[index] === undefined) hooks[index] = { value: typeof initial === 'function' ? initial() : initial }
      const set = (next) => {
        hooks[index].value = typeof next === 'function' ? next(hooks[index].value) : next
        rerender()
      }
      return [hooks[index].value, set]
    },
    useRef(initial) {
      const index = cursor++
      if (hooks[index] === undefined) hooks[index] = { current: initial }
      return hooks[index]
    },
    useEffect(callback, deps) {
      const index = cursor++
      const previous = hooks[index]
      const changed = previous === undefined
        || previous.deps === undefined
        || deps === undefined
        || previous.deps.length !== deps.length
        || deps.some((value, i) => !Object.is(value, previous.deps[i]))
      if (!changed) return
      if (previous && typeof previous.cleanup === 'function') previous.cleanup()
      const cleanup = callback()
      hooks[index] = { deps, cleanup }
    },
  }

  const module = entry.factory((request) => {
    if (request === 'react') return React
    throw new Error('unexpected require: ' + request)
  })

  const store = { draft: options.draft ?? '', phase: options.phase ?? 'plain' }
  const setDraftCalls = []
  const insertTextCalls = []
  const captureInsertion = options.captureInsertion ?? (() => ({ start: 0, end: 0, draftRev: 1 }))
  const props = {
    sessionId: options.sessionId ?? 'session-1',
    t: options.t ?? ((key) => key),
    useInput: (selector) => selector(store),
    inputActions: {
      setDraft(text) {
        setDraftCalls.push(text)
        store.draft = text
        rerender()
      },
      captureInsertion: () => captureInsertion(),
      insertText(text, span) {
        insertTextCalls.push({ text, span })
        if (options.rejectInsert === true) return false
        store.draft = store.draft.slice(0, span.start) + text + store.draft.slice(span.end)
        rerender()
        return true
      },
    },
  }

  let element = null
  const render = () => {
    cursor = 0
    element = module.OptimizerButton(props)
  }
  rerender = render
  currentSelection = options.selection ?? ''
  render()

  return {
    module,
    store,
    props,
    setDraftCalls,
    insertTextCalls,
    render,
    setSelection(value) {
      currentSelection = value
    },
    fire,
    get element() {
      return element
    },
  }
}

function find(node, predicate) {
  if (!node || typeof node !== 'object') return null
  if (predicate(node)) return node
  for (const child of node.props?.children ?? []) {
    const found = find(child, predicate)
    if (found) return found
  }
  return null
}

const findButton = (node) => find(node, (n) => n.type === 'button' && /dpo-btn/.test(String(n.props.className)))
const findMenu = (node) => find(node, (n) => n.props?.className === 'dpo-menu')
const menuItems = (menu) => menu.props.children.filter((n) => n && n.type === 'button')

const originalFetch = globalThis.fetch
function stubFetch(impl) {
  globalThis.fetch = impl
  return () => {
    globalThis.fetch = originalFetch
  }
}

test('client entry shape: module-loader id, inject list, no Config', () => {
  const { entry } = loadClient()
  assert.equal(entry.id, 'dsh-prompt-spark')
  const module = entry.factory((request) => {
    if (request === 'react') {
      return { createElement: () => null, Fragment: Symbol('f'), useState: () => [null, () => {}], useRef: () => ({ current: null }), useEffect: () => {} }
    }
    throw new Error('unexpected require')
  })
  assert.deepEqual(module.inject, ['slots', 'locale'])
  assert.equal(typeof module.apply, 'function')
  assert.equal(module.Config, undefined)
})

test('empty and whitespace-only drafts render nothing', () => {
  for (const draft of ['', '   ', '\n\t ']) {
    const harness = mount({ draft })
    assert.equal(harness.element, null, `draft ${JSON.stringify(draft)} must render null`)
  }
})

test('busy draft phases hide the button', () => {
  for (const phase of ['adjudicating', 'submitting']) {
    const harness = mount({ draft: 'hello', phase })
    assert.equal(harness.element, null, `phase ${phase} must render null`)
  }
  const idle = mount({ draft: 'hello', phase: 'plain' })
  assert.ok(findButton(idle.element), 'idle phase shows the button')
})

test('the button mounts with an accessible label and does not steal focus', () => {
  const harness = mount({ draft: 'hello' })
  const button = findButton(harness.element)
  assert.ok(button)
  assert.equal(button.props.type, 'button')
  assert.equal(button.props['aria-label'], 'rewrite')
  assert.equal(button.props['aria-haspopup'], 'menu')
  assert.equal(button.props.disabled, false)
  let prevented = false
  button.props.onMouseDown({ preventDefault: () => { prevented = true } })
  assert.equal(prevented, true)
})

test('a click posts the draft with the default style and replaces it', async () => {
  const requests = []
  const restore = stubFetch(async (url, init) => {
    requests.push({ url: String(url), init })
    return { status: 200, json: async () => ({ ok: true, text: 'Hello, could you help me with this?' }) }
  })
  try {
    const harness = mount({ draft: 'hello help me' })
    await findButton(harness.element).props.onClick()

    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, 'http://127.0.0.1:64003/dsh-prompt-spark/rewrite')
    assert.equal(requests[0].init.method, 'POST')
    assert.deepEqual(JSON.parse(requests[0].init.body), { draft: 'hello help me', style: 'clear', sessionId: 'session-1' })

    assert.deepEqual(harness.setDraftCalls, ['Hello, could you help me with this?'])
    assert.equal(findButton(harness.element).props['aria-label'], 'undo')
  } finally {
    restore()
  }
})

test('undo restores the exact original draft and returns to the sparkle', async () => {
  const restore = stubFetch(async () => ({ status: 200, json: async () => ({ ok: true, text: 'clearer text' }) }))
  try {
    const harness = mount({ draft: 'original text' })
    await findButton(harness.element).props.onClick()
    assert.equal(harness.store.draft, 'clearer text')

    await findButton(harness.element).props.onClick()
    assert.equal(harness.store.draft, 'original text')
    assert.deepEqual(harness.setDraftCalls, ['clearer text', 'original text'])
    assert.equal(findButton(harness.element).props['aria-label'], 'rewrite')
  } finally {
    restore()
  }
})

test('editing after a rewrite drops the undo affordance', async () => {
  const requests = []
  const restore = stubFetch(async () => {
    requests.push(1)
    return { status: 200, json: async () => ({ ok: true, text: 'clearer text' }) }
  })
  try {
    const harness = mount({ draft: 'original text' })
    await findButton(harness.element).props.onClick()
    assert.equal(findButton(harness.element).props['aria-label'], 'undo')

    harness.store.draft = 'original text, edited by hand'
    harness.render()
    assert.equal(findButton(harness.element).props['aria-label'], 'rewrite', 'manual edits retire undo')

    await findButton(harness.element).props.onClick()
    assert.equal(requests.length, 2, 'the sparkle starts a fresh rewrite')
  } finally {
    restore()
  }
})

test('undo is scoped to the session that produced the rewrite', async () => {
  const restore = stubFetch(async () => ({ status: 200, json: async () => ({ ok: true, text: 'clearer text' }) }))
  try {
    const harness = mount({ draft: 'original text', sessionId: 'session-1' })
    await findButton(harness.element).props.onClick()
    assert.equal(findButton(harness.element).props['aria-label'], 'undo')

    harness.props.sessionId = 'session-2'
    harness.store.draft = 'other session draft'
    harness.render()
    assert.equal(findButton(harness.element).props['aria-label'], 'rewrite')
  } finally {
    restore()
  }
})

test('a failure keeps the draft and reports the reason code in the tooltip', async () => {
  const restore = stubFetch(async () => ({ status: 200, json: async () => ({ ok: false, code: 'error', failureCode: 'AUTH' }) }))
  try {
    const harness = mount({ draft: 'hello' })
    await findButton(harness.element).props.onClick()
    assert.equal(harness.store.draft, 'hello')
    const button = findButton(harness.element)
    assert.equal(button.props['aria-label'], 'rewrite')
    assert.match(button.props.title, /error\/AUTH/)
  } finally {
    restore()
  }
})

test('network and empty-response failures are reported, not thrown', async () => {
  let restore = stubFetch(async () => {
    throw new Error('offline')
  })
  try {
    const harness = mount({ draft: 'hello' })
    await findButton(harness.element).props.onClick()
    assert.equal(harness.store.draft, 'hello')
    assert.match(findButton(harness.element).props.title, /networkError/)
  } finally {
    restore()
  }

  restore = stubFetch(async () => ({ status: 200, json: async () => ({ ok: true, text: '   ' }) }))
  try {
    const harness = mount({ draft: 'hello' })
    await findButton(harness.element).props.onClick()
    assert.equal(harness.store.draft, 'hello')
    assert.match(findButton(harness.element).props.title, /emptyError/)
  } finally {
    restore()
  }
})

test('the button is disabled while a rewrite is in flight and shows the arc spinner', async () => {
  let release
  const restore = stubFetch(() => new Promise((resolve) => { release = resolve }))
  try {
    const harness = mount({ draft: 'hello' })
    const pending = findButton(harness.element).props.onClick()
    const busy = findButton(harness.element)
    assert.equal(busy.props.disabled, true)
    assert.equal(busy.props['aria-label'], 'rewriting')
    const busyChild = busy.props.children[0]
    const spinner = typeof busyChild.type === 'function' ? busyChild.type(busyChild.props) : busyChild
    assert.equal(spinner.type, 'svg')
    assert.match(spinner.props.className, /dpo-spin/)
    const [track, arc] = spinner.props.children
    assert.equal(track.props.opacity, 0.18)
    assert.equal(arc.props.strokeLinecap, 'round')
    assert.equal(arc.props.strokeDasharray, '72 28')

    release({ status: 200, json: async () => ({ ok: true, text: 'clearer' }) })
    await pending
    assert.equal(findButton(harness.element).props.disabled, false)
    assert.equal(harness.store.draft, 'clearer')
  } finally {
    restore()
  }
})

test('right-click opens the style menu with the four fixed presets', () => {
  const harness = mount({ draft: 'hello' })
  assert.equal(findMenu(harness.element), null, 'the menu is closed until asked for')

  let prevented = false
  findButton(harness.element).props.onContextMenu({ preventDefault: () => { prevented = true } })
  assert.equal(prevented, true, 'the browser context menu is suppressed')

  const menu = findMenu(harness.element)
  assert.ok(menu, 'the menu opens on right-click')
  assert.equal(menu.props.role, 'menu')
  const items = menuItems(menu)
  assert.equal(items.length, 4)
  assert.deepEqual(items.map((item) => item.props['aria-checked']), [true, false, false, false])
  assert.deepEqual(items.map((item) => item.props.children[0].props.children[0]), [
    'styleClear', 'styleConcise', 'styleFormal', 'styleCasual',
  ])
})

test('choosing a style rewrites with that style and closes the menu', async () => {
  const requests = []
  const restore = stubFetch(async (url, init) => {
    requests.push({ url: String(url), init })
    return { status: 200, json: async () => ({ ok: true, text: 'shorter text' }) }
  })
  try {
    const harness = mount({ draft: 'hello there' })
    findButton(harness.element).props.onContextMenu({ preventDefault: () => {} })
    const concise = menuItems(findMenu(harness.element))[1]
    await concise.props.onClick()

    assert.equal(requests.length, 1)
    assert.equal(JSON.parse(requests[0].init.body).style, 'concise')
    assert.equal(findMenu(harness.element), null, 'choosing closes the menu')
    assert.equal(harness.store.draft, 'shorter text')

    findButton(harness.element).props.onContextMenu({ preventDefault: () => {} })
    assert.deepEqual(menuItems(findMenu(harness.element)).map((item) => item.props['aria-checked']), [false, true, false, false])

    await findButton(harness.element).props.onClick()
    assert.equal(harness.store.draft, 'hello there', 'the next click is the undo, not swallowed')
  } finally {
    restore()
  }
})

test('long-press opens the menu and swallows the following click', async () => {
  const restore = stubFetch(async () => ({ status: 200, json: async () => ({ ok: true, text: 'x' }) }))
  try {
    const harness = mount({ draft: 'hello' })
    const button = findButton(harness.element)
    button.props.onMouseDown({ preventDefault: () => {} })
    await new Promise((resolve) => setTimeout(resolve, 500))
    assert.ok(findMenu(harness.element), 'holding the button opens the menu')
    button.props.onMouseUp()
    await button.props.onClick()
    assert.equal(harness.setDraftCalls.length, 0, 'the release click does not start a rewrite')
  } finally {
    restore()
  }
})

test('a text selection rewrites only the selected fragment', async () => {
  const requests = []
  const restore = stubFetch(async (url, init) => {
    requests.push({ url: String(url), init })
    return { status: 200, json: async () => ({ ok: true, text: 'improved fragment' }) }
  })
  try {
    const harness = mount({
      draft: 'intro selected words outro',
      captureInsertion: () => ({ start: 6, end: 20, draftRev: 3 }),
      selection: 'selected words',
    })
    await findButton(harness.element).props.onClick()

    const body = JSON.parse(requests[0].init.body)
    assert.equal(body.mode, 'selection')
    assert.equal(body.draft, 'selected words')
    assert.equal(body.context, 'intro selected words outro')
    assert.equal(harness.insertTextCalls.length, 1)
    assert.deepEqual(harness.insertTextCalls[0].span, { start: 6, end: 20, draftRev: 3 })
    assert.equal(harness.store.draft, 'intro improved fragment outro')
    assert.equal(findButton(harness.element).props['aria-label'], 'undo')

    await findButton(harness.element).props.onClick()
    assert.equal(harness.store.draft, 'intro selected words outro')
  } finally {
    restore()
  }
})

test('a stale selection is reported instead of clobbering the draft', async () => {
  const restore = stubFetch(async () => ({ status: 200, json: async () => ({ ok: true, text: 'improved' }) }))
  try {
    const harness = mount({
      draft: 'intro selected words outro',
      captureInsertion: () => ({ start: 6, end: 20, draftRev: 3 }),
      selection: 'selected words',
      rejectInsert: true,
    })
    await findButton(harness.element).props.onClick()
    assert.equal(harness.store.draft, 'intro selected words outro')
    assert.match(findButton(harness.element).props.title, /selectionStale/)
  } finally {
    restore()
  }
})

test('apply registers one input-left button and both dictionaries — and no config row', () => {
  const { entry } = loadClient()
  const module = entry.factory((request) => {
    if (request === 'react') {
      return { createElement: () => null, Fragment: Symbol('f'), useState: () => [null, () => {}], useRef: () => ({ current: null }), useEffect: () => {} }
    }
    throw new Error('unexpected require')
  })
  const registrations = []
  const locales = []
  const ctx = {
    effect: (fn) => fn(),
    locale: {
      register(namespace, locale, dictionary) {
        locales.push({ namespace, locale, dictionary })
        return () => {}
      },
    },
    slots: {
      inject(name, callback) {
        assert.equal(name, 'conversation.input.left')
        return callback()
      },
      register(options, component) {
        registrations.push({ options, component })
        return () => {}
      },
    },
  }
  module.apply(ctx)

  assert.equal(locales.length, 2)
  assert.deepEqual(locales.map((item) => item.locale), ['zh', 'en'])
  for (const item of locales) {
    assert.equal(item.namespace, 'prompt-spark')
    assert.ok(item.dictionary.styleConcise)
  }

  assert.equal(registrations.length, 1)
  const { options, component } = registrations[0]
  assert.equal(options.name, 'conversation.input.left')
  assert.equal(options.id, 'prompt-spark')
  assert.equal(options.locale, 'prompt-spark')
  assert.equal(typeof component, 'function')
  assert.ok(!registrations.some((item) => /config/i.test(item.options.name)), 'no config slot is registered')
})

test('styles use only --dsw-* tokens and never touch document.body', () => {
  const tokens = [...clientSource.matchAll(/var\((--[a-z0-9-]+)/g)].map((match) => match[1])
  assert.ok(tokens.length > 0, 'the component ships its own styles')
  for (const token of tokens) assert.ok(token.startsWith('--dsw-'), `unexpected token ${token}`)
  assert.doesNotMatch(clientSource, /document\.body/)
  assert.doesNotMatch(clientSource, /appendChild/)
})

test('Ctrl+Shift+O triggers the rewrite only from a focused composer', async () => {
  const requests = []
  const restore = stubFetch(async (url, init) => {
    requests.push({ url: String(url), init })
    return { status: 200, json: async () => ({ ok: true, text: 'shortcut text' }) }
  })
  try {
    const harness = mount({ draft: 'hello' })

    let prevented = false
    const ignored = harness.fire('keydown', {
      key: 'o',
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
      target: { isContentEditable: false, closest: () => null },
      preventDefault: () => { prevented = true },
    })
    await Promise.all(ignored)
    assert.equal(requests.length, 0, 'a shortcut outside the composer does nothing')
    assert.equal(prevented, false)

    const results = harness.fire('keydown', {
      key: 'o',
      ctrlKey: true,
      shiftKey: true,
      altKey: false,
      target: { isContentEditable: true, closest: () => null },
      preventDefault: () => { prevented = true },
    })
    assert.equal(results.length, 1)
    await Promise.all(results)
    assert.equal(prevented, true)
    assert.equal(requests.length, 1)
    assert.equal(harness.store.draft, 'shortcut text')
  } finally {
    restore()
  }
})

test('apply registers the remappable rewrite command on the shortcuts service', () => {
  const { entry } = loadClient()
  const module = entry.factory((request) => {
    if (request === 'react') {
      return { createElement: () => null, Fragment: Symbol('f'), useState: () => [null, () => {}], useRef: () => ({ current: null }), useEffect: () => {} }
    }
    throw new Error('unexpected require')
  })
  const commands = []
  const injected = []
  const ctx = {
    effect: (fn) => fn(),
    inject(services, callback) {
      injected.push(services)
      callback({
        effect: (fn) => fn(),
        shortcuts: {
          register(command) {
            commands.push(command)
            return () => {}
          },
        },
      })
    },
    locale: {
      register() {
        return () => {}
      },
      bind: () => (key) => 'bound:' + key,
    },
    slots: {
      inject(_name, callback) {
        return callback()
      },
      register() {
        return () => {}
      },
    },
  }
  module.apply(ctx)

  assert.deepEqual(injected, [['shortcuts']])
  assert.equal(commands.length, 1)
  const command = commands[0]
  assert.equal(command.id, 'spark.rewrite')
  assert.deepEqual(command.regions, ['editable'])
  assert.deepEqual(command.modals, [])
  assert.equal(command.label(), 'bound:rewrite')
  assert.deepEqual(command.defaults['desktop:windows'], { code: 'KeyO', modifiers: ['primary', 'shift'] })
  assert.deepEqual(command.defaults['web:windows'], { code: 'KeyO', modifiers: ['primary', 'alt', 'shift'] }, 'Web avoids the Ctrl+Shift+O that official commands own')
  assert.equal(command.defaults['web:linux'], undefined, 'web:linux rejects this binding at registration')
  assert.deepEqual(command.resolve(), { status: 'blocked' }, 'no mounted button means no action')
})

test('a conflicting default retries with a wider Desktop binding, then falls back', () => {
  const { entry } = loadClient()
  const module = entry.factory((request) => {
    if (request === 'react') {
      return { createElement: () => null, Fragment: Symbol('f'), useState: () => [null, () => {}], useRef: () => ({ current: null }), useEffect: () => {} }
    }
    throw new Error('unexpected require')
  })
  const seen = []
  let attempts = 1
  const ctx = {
    effect: (fn) => fn(),
    inject(_services, callback) {
      callback({
        effect: (fn) => fn(),
        shortcuts: {
          register(command) {
            seen.push(command.defaults)
            if (attempts > 0) {
              attempts -= 1
              throw new Error('Conflicting shortcut defaults')
            }
            return () => {}
          },
        },
      })
    },
    locale: { register: () => () => {}, bind: () => (key) => key },
    slots: { inject: (_name, callback) => callback(), register: () => () => {} },
  }
  module.apply(ctx)
  assert.equal(seen.length, 2, 'one rejection then an accepted binding')
  assert.equal(seen[0]['desktop:windows'].modifiers.join('+'), 'primary+shift')
  assert.ok(seen[0]['web:windows'])
  assert.equal(seen[1]['desktop:windows'].modifiers.join('+'), 'primary+alt+shift')
})

