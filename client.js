// dsh-prompt-spark — browser half.
//
// A composer button mounted at conversation.input.left. Click rewrites the
// current draft through the host route and offers an undo that restores exactly
// the text the rewrite replaced. Long-press or right-click opens fixed style
// presets; a non-empty selection rewrites only that fragment. Purely
// presentational state lives in this component; the model call, trust fence and
// bounds live in index.js.
window.__ModuleLoader__.load({
  id: 'dsh-prompt-spark',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    /** Locale namespace for both the slot's `t` and the registered dictionaries. */
    const NS = 'prompt-spark'
    /** Host route, resolved relative to the document so a mount prefix works. */
    const ROUTE = 'dsh-prompt-spark/rewrite'
    /** Draft phases that consume the composer and must hide the control. */
    const BUSY_PHASES = ['adjudicating', 'submitting']
    /** Long-press threshold that opens the style menu instead of rewriting. */
    const LONG_PRESS_MS = 420
    /** Width used to keep the style menu inside the viewport. */
    const MENU_WIDTH = 188

    const STYLE_OPTIONS = [
      { id: 'clear', labelKey: 'styleClear' },
      { id: 'concise', labelKey: 'styleConcise' },
      { id: 'formal', labelKey: 'styleFormal' },
      { id: 'casual', labelKey: 'styleCasual' },
    ]

    /** The mounted button's rewrite action, reached by the registered command. */
    let shortcutBridge = null
    /** Whether the composition's shortcuts service took over the key binding. */
    let shortcutsInstalled = false

    const zh = {
      rewrite: '改写草稿',
      undo: '撤销改写',
      rewriting: '正在改写…',
      rewriteHint: '让模型把当前草稿改写得更清晰（长按或右键切换风格）',
      undoHint: '恢复改写之前的原文',
      failed: '改写失败',
      networkError: '网络请求失败',
      emptyError: '模型没有返回内容',
      selectionStale: '选区已变化，请重试',
      styles: '改写风格',
      styleClear: '更清晰',
      styleConcise: '更简短',
      styleFormal: '更正式',
      styleCasual: '更口语',
      styleHint: '长按或右键切换风格',
    }
    const en = {
      rewrite: 'Rewrite draft',
      undo: 'Undo rewrite',
      rewriting: 'Rewriting…',
      rewriteHint: 'Ask the model to rewrite the current draft more clearly (long-press or right-click for styles)',
      undoHint: 'Restore the text from before the rewrite',
      failed: 'Rewrite failed',
      networkError: 'Network request failed',
      emptyError: 'The model returned no text',
      selectionStale: 'The selection changed; try again',
      styles: 'Rewrite style',
      styleClear: 'Clearer',
      styleConcise: 'Shorter',
      styleFormal: 'More formal',
      styleCasual: 'More casual',
      styleHint: 'Long-press or right-click to switch style',
    }

    const STYLES = [
      '.dpo-wrap{display:inline-flex;flex:none;position:relative}',
      '.dpo-btn{display:inline-flex;align-items:center;justify-content:center;width:28px;height:28px;',
      'padding:0;border:0;border-radius:var(--dsw-radius-md);background:transparent;',
      'color:var(--dsw-alias-label-tertiary);cursor:pointer;flex:none;',
      'transition:background .12s ease,color .12s ease,transform .1s ease-out}',
      '.dpo-btn:hover:not([disabled]){background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}',
      '.dpo-btn:active:not([disabled]){transform:scale(.94)}',
      '.dpo-btn:focus-visible{outline:var(--dsw-focus-ring-width) solid var(--dsw-focus-ring-color);outline-offset:1px}',
      '.dpo-btn[disabled]{cursor:default;opacity:.6}',
      '.dpo-btn.dpo-busy{opacity:1;cursor:progress}',
      '.dpo-btn.dpo-error{color:var(--dsw-alias-state-error-primary)}',
      '.dpo-menu{position:fixed;z-index:80;min-width:188px;display:flex;flex-direction:column;gap:1px;',
      'padding:6px;border-radius:var(--dsw-radius-lg);border:.5px solid var(--dsw-alias-border-l2);',
      'background:var(--dsw-alias-bg-module-platform);',
      'box-shadow:var(--dsw-elevation-panel)}',
      '.dpo-item{display:flex;align-items:center;justify-content:space-between;gap:12px;width:100%;',
      'height:30px;padding:0 8px;border:0;border-radius:var(--dsw-radius-sm);background:transparent;',
      'color:var(--dsw-alias-label-primary);font:inherit;font-size:13px;line-height:30px;cursor:pointer;text-align:left}',
      '.dpo-item:hover,.dpo-item:focus-visible{background:var(--dsw-alias-interactive-bg-hover);outline:none}',
      '.dpo-item[aria-checked="true"]{color:var(--dsw-alias-label-primary-bluish)}',
      '.dpo-check{width:14px;height:14px;flex:none}',
      '.dpo-menuHint{margin-top:4px;padding:5px 8px 3px;border-top:.5px solid var(--dsw-alias-border-l1);',
      'font-size:11px;line-height:15px;color:var(--dsw-alias-label-caption)}',
      '.dpo-spin{width:14px;height:14px;transform-origin:center;animation:dpo-spin .8s linear infinite}',
      '@keyframes dpo-spin{to{transform:rotate(1turn)}}',
      '@media (prefers-reduced-motion:reduce){.dpo-spin{animation-duration:1.6s}}',
    ].join('')

    /**
     * A four-point sparkle pair: one large star for the action, one small
     * companion for the "polish" semantic. Authored on a 16-unit grid so the
     * strokes stay crisp at toolbar size.
     */
    function IconSparkles() {
      return h(
        'svg',
        { width: 16, height: 16, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
        h('path', {
          d: 'M10.1 3c.45 2.9 2.15 4.6 5 5.05-2.85.45-4.55 2.15-5 5.05-.45-2.9-2.15-4.6-5-5.05 2.85-.45 4.55-2.15 5-5.05Z',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M3.7 2.4c.2 1.2.9 1.9 2.1 2.1-1.2.2-1.9.9-2.1 2.1-.2-1.2-.9-1.9-2.1-2.1 1.2-.2 1.9-.9 2.1-2.1Z',
          stroke: 'currentColor',
          strokeWidth: 1.4,
          strokeLinejoin: 'round',
        }),
      )
    }

    function IconUndo() {
      return h(
        'svg',
        { width: 16, height: 16, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
        h('path', {
          d: 'M9 14 4 9l5-5',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
        h('path', {
          d: 'M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
          stroke: 'currentColor',
          strokeWidth: 1.8,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    function IconCheck() {
      return h(
        'svg',
        { className: 'dpo-check', width: 14, height: 14, viewBox: '0 0 16 16', fill: 'none', 'aria-hidden': 'true' },
        h('path', {
          d: 'M2.8 8.2l3.1 3.1 7.3-7.3',
          stroke: 'currentColor',
          strokeWidth: 1.6,
          strokeLinecap: 'round',
          strokeLinejoin: 'round',
        }),
      )
    }

    /**
     * Busy indicator: a 270° arc with rounded caps on the same 1.5 stroke
     * weight as the icons, so the loading state reads as part of the set
     * instead of a browser-default ring.
     */
    function IconSpinner() {
      return h(
        'svg',
        { className: 'dpo-spin', width: 14, height: 14, viewBox: '0 0 14 14', fill: 'none', 'aria-hidden': 'true' },
        h('circle', {
          cx: 7,
          cy: 7,
          r: 5.1,
          stroke: 'currentColor',
          strokeWidth: 1.5,
          opacity: 0.18,
        }),
        h('circle', {
          cx: 7,
          cy: 7,
          r: 5.1,
          stroke: 'currentColor',
          strokeWidth: 1.5,
          strokeLinecap: 'round',
          pathLength: 100,
          strokeDasharray: '72 28',
        }),
      )
    }

    /** The empty-selection check: a span is a real selection only when it covers text. */
    function isTextSelection(span) {
      return span !== undefined
        && span !== null
        && typeof span.start === 'number'
        && typeof span.end === 'number'
        && Number.isFinite(span.start)
        && Number.isFinite(span.end)
        && span.end > span.start
    }

    /**
     * Standard slot props: `useInput`, `inputActions`, `sessionId`, and the
     * namespaced `t` supplied by the slot's `locale` option.
     */
    function OptimizerButton(props) {
      const { useInput, inputActions, sessionId } = props
      const t = typeof props.t === 'function' ? props.t : (key) => key
      const draft = useInput((s) => s.draft)
      const phase = useInput((s) => s.phase)
      const [state, setState] = React.useState({ busy: false, error: null, undo: null, style: 'clear', menu: null })
      const draftRef = React.useRef(draft)
      const sessionRef = React.useRef(sessionId)
      const buttonRef = React.useRef(null)
      const menuRef = React.useRef(null)
      const pressTimerRef = React.useRef(null)
      const suppressClickRef = React.useRef(false)
      const actionRef = React.useRef(null)
      const styleRef = React.useRef('clear')
      const busyRef = React.useRef(false)
      draftRef.current = draft
      sessionRef.current = sessionId
      styleRef.current = state.style
      busyRef.current = state.busy

      const closeMenu = () => {
        setState((prev) => (prev.menu === null ? prev : { ...prev, menu: null }))
      }

      React.useEffect(() => {
        if (state.menu === null) return undefined
        const onPointerDown = (event) => {
          const menu = menuRef.current
          const button = buttonRef.current
          if (menu !== null && menu.contains(event.target)) return
          if (button !== null && button.contains(event.target)) return
          closeMenu()
        }
        const onEscape = (event) => {
          if (event.key === 'Escape') closeMenu()
        }
        const onViewportChange = () => closeMenu()
        document.addEventListener('pointerdown', onPointerDown, true)
        document.addEventListener('keydown', onEscape, true)
        window.addEventListener('scroll', onViewportChange, true)
        window.addEventListener('resize', onViewportChange)
        return () => {
          document.removeEventListener('pointerdown', onPointerDown, true)
          document.removeEventListener('keydown', onEscape, true)
          window.removeEventListener('scroll', onViewportChange, true)
          window.removeEventListener('resize', onViewportChange)
        }
      }, [state.menu !== null])

      React.useEffect(() => {
        const runner = {
          run: () => {
            const action = actionRef.current
            return action === null ? undefined : action(styleRef.current)
          },
        }
        shortcutBridge = runner
        return () => {
          if (shortcutBridge === runner) shortcutBridge = null
        }
      }, [])

      React.useEffect(() => {
        if (shortcutsInstalled && isDesktopShell) return undefined
        const onShortcut = (event) => {
          if (shortcutsInstalled && isDesktopShell) return undefined
          if (!(event.ctrlKey || event.metaKey) || !event.shiftKey || event.altKey) return undefined
          if (event.key !== 'o' && event.key !== 'O') return undefined
          if (busyRef.current) return undefined
          const currentDraft = typeof draftRef.current === 'string' ? draftRef.current : ''
          if (currentDraft.trim() === '') return undefined
          const target = event.target
          const inComposer = target !== null && target !== undefined && (
            target.isContentEditable === true
            || (typeof target.closest === 'function' && target.closest('[contenteditable="true"]') !== null)
          )
          const onButton = buttonRef.current !== null && target === buttonRef.current
          if (!inComposer && !onButton) return undefined
          if (typeof event.preventDefault === 'function') event.preventDefault()
          const action = actionRef.current
          return action === null ? undefined : action(styleRef.current)
        }
        document.addEventListener('keydown', onShortcut, true)
        return () => document.removeEventListener('keydown', onShortcut, true)
      }, [])

      const text = typeof draft === 'string' ? draft : ''
      if (text.trim() === '') return null
      if (BUSY_PHASES.includes(phase)) return null

      const undo = state.undo
      const canUndo = undo !== null && undo.sessionId === sessionId && text === undo.result
      const label = canUndo ? t('undo') : t('rewrite')
      const title = state.error !== null
        ? t('failed') + ': ' + state.error
        : canUndo
          ? t('undoHint')
          : t('rewriteHint')

      const clearPressTimer = () => {
        if (pressTimerRef.current !== null) {
          clearTimeout(pressTimerRef.current)
          pressTimerRef.current = null
        }
      }

      const openMenu = () => {
        const button = buttonRef.current
        if (button === null || state.busy) return
        const rect = button.getBoundingClientRect()
        const left = Math.max(8, Math.min(rect.left, window.innerWidth - MENU_WIDTH - 8))
        const bottom = Math.max(8, window.innerHeight - rect.top + 6)
        setState((prev) => ({ ...prev, menu: { left, bottom } }))
      }

      const runRewrite = async (styleId) => {
        if (state.busy) return
        const original = text
        const closedSession = sessionId
        let span
        try {
          span = typeof inputActions.captureInsertion === 'function' ? inputActions.captureInsertion() : undefined
        } catch {
          span = undefined
        }
        const selection = isTextSelection(span) ? window.getSelection()?.toString() ?? '' : ''
        const useSelection = selection.trim() !== ''
        setState((prev) => ({ ...prev, busy: true, error: null, menu: null }))
        let payload
        let status = 0
        try {
          const response = await fetch(new URL(ROUTE, document.baseURI), {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(useSelection
              ? { draft: selection, mode: 'selection', context: original, style: styleId, sessionId: closedSession }
              : { draft: original, style: styleId, sessionId: closedSession }),
          })
          status = response.status
          payload = await response.json().catch(() => null)
        } catch {
          if (sessionRef.current === closedSession) {
            setState((prev) => ({ ...prev, busy: false, error: t('networkError') }))
          }
          return
        }
        if (sessionRef.current !== closedSession) { console.error('DBG session', JSON.stringify(sessionRef.current), JSON.stringify(closedSession)); return }
        const result = payload !== null && typeof payload === 'object' ? payload : null
        if (result === null || result.ok !== true) {
          const code = result !== null && typeof result.code === 'string'
            ? result.code
            : 'HTTP_' + status
          const failureCode = result !== null && typeof result.failureCode === 'string' ? result.failureCode : null
          setState((prev) => ({ ...prev, busy: false, error: failureCode === null ? code : code + '/' + failureCode }))
          return
        }
        const rewritten = typeof result.text === 'string' ? result.text.trim() : ''
        if (rewritten === '') {
          setState((prev) => ({ ...prev, busy: false, error: t('emptyError') }))
          return
        }
        if (useSelection) {
          const applied = inputActions.insertText(rewritten, span) !== false
          if (!applied) {
            setState((prev) => ({ ...prev, busy: false, error: t('selectionStale') }))
            return
          }
          const expected = original.slice(0, span.start) + rewritten + original.slice(span.end)
          setState({ busy: false, error: null, style: styleId, menu: null, undo: { sessionId: closedSession, original, result: expected } })
          return
        }
        if (draftRef.current !== original) { console.error('DBG draft', JSON.stringify(draftRef.current), JSON.stringify(original), 'busy', state.busy); setState((prev) => ({ ...prev, busy: false })); return }
        inputActions.setDraft(rewritten)
        setState({ busy: false, error: null, style: styleId, menu: null, undo: { sessionId: closedSession, original, result: rewritten } })
      }

      actionRef.current = runRewrite

      const undoRewrite = () => {
        if (!canUndo) return
        inputActions.setDraft(state.undo.original)
        setState({ busy: false, error: null, style: state.style, menu: null, undo: null })
      }

      const chooseStyle = (styleId) => {
        clearPressTimer()
        setState((prev) => ({ ...prev, style: styleId, menu: null }))
        return runRewrite(styleId)
      }

      const onKeyDown = (event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          openMenu()
        } else if (event.key === 'Escape' && state.menu !== null) {
          event.preventDefault()
          closeMenu()
        }
      }

      const button = h(
        'button',
        {
          ref: buttonRef,
          type: 'button',
          className: 'dpo-btn'
            + (state.busy ? ' dpo-busy' : '')
            + (state.error !== null ? ' dpo-error' : ''),
          'aria-label': state.busy ? t('rewriting') : label,
          'aria-haspopup': 'menu',
          'aria-expanded': state.menu !== null,
          title,
          disabled: state.busy,
          onMouseDown: (event) => {
            event.preventDefault()
            clearPressTimer()
            if (state.busy) return
            pressTimerRef.current = setTimeout(() => {
              pressTimerRef.current = null
              suppressClickRef.current = true
              openMenu()
            }, LONG_PRESS_MS)
          },
          onMouseUp: clearPressTimer,
          onMouseLeave: clearPressTimer,
          onContextMenu: (event) => {
            event.preventDefault()
            clearPressTimer()
            openMenu()
          },
          onKeyDown,
          onClick: () => {
            if (suppressClickRef.current) {
              suppressClickRef.current = false
              return undefined
            }
            if (canUndo) {
              undoRewrite()
              return undefined
            }
            return runRewrite(state.style)
          },
        },
        state.busy ? h(IconSpinner) : canUndo ? h(IconUndo) : h(IconSparkles),
      )

      const menu = state.menu === null ? null : h(
        'div',
        {
          ref: menuRef,
          className: 'dpo-menu',
          role: 'menu',
          'aria-label': t('styles'),
          style: { left: state.menu.left + 'px', bottom: state.menu.bottom + 'px' },
          onMouseDown: (event) => event.preventDefault(),
        },
        STYLE_OPTIONS.map((option) => h(
          'button',
          {
            key: option.id,
            type: 'button',
            role: 'menuitemradio',
            'aria-checked': state.style === option.id,
            className: 'dpo-item',
            onClick: () => chooseStyle(option.id),
          },
          h('span', null, t(option.labelKey)),
          state.style === option.id ? h(IconCheck) : null,
        )),
        h('div', { className: 'dpo-menuHint' }, t('styleHint')),
      )

      return h(
        React.Fragment,
        null,
        h('style', { key: 'dpo-style' }, STYLES),
        h('span', { key: 'dpo-wrap', className: 'dpo-wrap' }, button, menu),
      )
    }

    const inject = ['slots', 'locale']

    /**
     * The composition's shortcuts service owns the key binding when present:
     * it is user-remappable, respects modals and editor regions, and the
     * Desktop native bridge dispatches it. The component keeps a local
     * fallback only for compositions without that service.
     *
     * Defaults must not overlap another command's defaults for the same
     * runtime/platform pair — the registry rejects overlapping defaults — so
     * the Web binding differs from open-in-app's Ctrl/Cmd+Shift+O, and the
     * caller retries with progressively narrower defaults.
     */
    function shortcutCommand(t, bindings) {
      const desktop = { code: 'KeyO', modifiers: bindings.desktop }
      const web = bindings.web === null ? undefined : { code: 'KeyO', modifiers: bindings.web }
      return {
        id: 'spark.rewrite',
        label: () => t('rewrite'),
        aliases: ['prompt spark', 'rewrite draft'],
        defaults: {
          'desktop:macos': desktop,
          'desktop:windows': desktop,
          'desktop:linux': desktop,
          ...(web === undefined ? {} : { 'web:macos': web, 'web:windows': web }),
        },
        regions: ['editable'],
        modals: [],
        resolve: () => (
          shortcutBridge === null
            ? { status: 'blocked' }
            : { status: 'handled', run: () => shortcutBridge.run() }
        ),
      }
    }

    /** Binding attempts: Desktop default first, then a wider fallback. */
    const SHORTCUT_ATTEMPTS = [
      { desktop: ['primary', 'shift'], web: null },
      { desktop: ['primary', 'alt', 'shift'], web: null },
    ]

    /** The Desktop shell dispatches shortcuts itself; a page needs the fallback. */
    const isDesktopShell = typeof navigator !== 'undefined' && /electron/i.test(navigator.userAgent)

    function apply(ctx) {
      ctx.effect(() => ctx.locale.register(NS, 'zh', zh), 'prompt-spark: locale zh')
      ctx.effect(() => ctx.locale.register(NS, 'en', en), 'prompt-spark: locale en')
      const t = typeof ctx.locale.bind === 'function' ? ctx.locale.bind(NS) : (key) => key
      const installShortcut = (scope) => {
        for (const bindings of SHORTCUT_ATTEMPTS) {
          try {
            scope.effect(
              () => scope.shortcuts.register(shortcutCommand(t, bindings)),
              'prompt-spark: rewrite shortcut',
            )
            shortcutsInstalled = true
            return
          } catch {
            // Another command owns those defaults for this runtime/platform;
            // try the next candidate, then fall back to the local listener.
          }
        }
      }
      if (typeof ctx.inject === 'function') {
        ctx.inject(['shortcuts'], installShortcut)
      }
      const register = () =>
        ctx.slots.register(
          { name: 'conversation.input.left', id: 'prompt-spark', order: 20, locale: NS },
          OptimizerButton,
        )
      ctx.effect(
        () =>
          typeof ctx.slots.inject === 'function'
            ? ctx.slots.inject('conversation.input.left', register)
            : register(),
        'prompt-spark: input-left button',
      )
    }

    const module = { exports: {} }
    module.exports.inject = inject
    module.exports.apply = apply
    module.exports.OptimizerButton = OptimizerButton
    return module.exports
  },
})
