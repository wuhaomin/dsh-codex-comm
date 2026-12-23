window.__ModuleLoader__.load({
  id: "dsh-codex-comm",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
const React = require('react')

const inject = ['slots', 'remote', 'timer']
const LIST_ANCHOR = '[data-sidebar-scrollport] [data-sidebar-workspace-header]'
const EMPTY_MAP = new Map()
const EMPTY_STORE = { subscribe: () => () => {}, getSnapshot: () => EMPTY_MAP }
const NO_PERMISSION = { subscribe: () => () => {}, getSnapshot: () => false }

function apply(ctx) {
  const mounted = ctx.remote.$mount(COMM_REMOTE)
  ctx.effect(() => () => { void mounted.then((release) => release()).catch(() => {}) }, 'dsh-codex-comm: remote')

  async function call(method, ...args) {
    await mounted
    const remote = ctx.get('remote.codexComm') ?? ctx.remote.namespaces?.get('codexComm')?.service
    if (!remote) throw new Error('Session sync service is unavailable')
    const result = await remote[method](...args)
    if (result?.ok === false && result?.error) throw new Error(result.error.message || 'Sync failed')
    return result?.value ?? result
  }

  ctx.effect(() => {
    const sheet = document.createElement('style')
    sheet.setAttribute('data-dsh-codex-comm', '')
    sheet.textContent = style
    document.head.append(sheet)
    return () => sheet.remove()
  }, 'dsh-codex-comm: styles')

  ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register(
    { name: 'sidebar.footer.action', id: 'dsh-codex-comm' },
    () => h(React.Fragment, null, h(RecentList, { ctx }), h(SyncButton, { call, ctx })),
  ))
}

exports.apply = apply
exports.inject = inject

const style = `
  :has(> [data-dsh-codex-comm-footer]) {
    position: relative; box-sizing: border-box; padding-inline-end: 40px;
  }
  [data-dsh-codex-comm-footer] {
    position: absolute; inset-inline-end: 8px; inset-block-start: 50%;
    transform: translateY(-50%); display: flex; z-index: 1;
  }
  /* Leave the adjacent action available to dsh-codex-sidebar. */
  :has(> [data-dsh-codex-footer]):has(> [data-dsh-codex-comm-footer]) {
    padding-inline-end: 72px;
  }
  [data-dsh-codex-footer] ~ [data-dsh-codex-comm-footer] { inset-inline-end: 40px; }
  .dsh-comm-sync:focus-visible {
    outline: 2px solid var(--dsw-alias-brand-primary, Highlight); outline-offset: -2px;
  }
  .dsh-comm-sync {
    display: inline-flex; align-items: center; justify-content: center;
    width: 28px; height: 28px; flex: none; padding: 0;
    border: 0; border-radius: var(--dsw-radius-sm, 6px);
    background: transparent; color: var(--dsw-alias-label-secondary);
    cursor: pointer;
  }
  @media (hover:hover) { .dsh-comm-sync:hover { background: var(--dsw-alias-interactive-bg-hover); } }
  .dsh-comm-sync[aria-disabled="true"] { cursor: default; opacity: .6; }
  .dsh-comm-sync-icon { flex: none; }
  .dsh-comm-sync[aria-busy="true"] .dsh-comm-sync-icon { animation: dsh-comm-spin 1s linear infinite; }
  @keyframes dsh-comm-spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .dsh-comm-sync[aria-busy="true"] .dsh-comm-sync-icon { animation: none; }
  }
  .dsh-comm-toast {
    position: fixed; z-index: 2147483000;
    inset-block-end: 24px; inset-inline-end: 24px;
    max-width: 340px; padding: 10px 14px;
    border-radius: 10px;
    background: Canvas;
    color: CanvasText;
    overflow-wrap: anywhere;
    border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
    box-shadow: 0 8px 28px rgba(0,0,0,.28);
    font-size: 13px; line-height: 1.5;
  }
  .dsh-comm-toast[data-tone="warning"] { outline: 1px solid #d9822b; }
  .dsh-comm-toast[data-tone="success"] { outline: 1px solid #2f9e6e; }
  .dsh-comm-toast > div { color: inherit; }
  .dsh-comm-toast-detail { margin-block-start: 5px; font-size: 12px; }
  .dsh-comm-toast button { display: block; margin-block-start: 8px; cursor: pointer;
    background: transparent; color: inherit; font: inherit; font-weight: 600;
    border: none; text-decoration: underline; padding: 2px 0; }
  .dsh-comm-recent { margin: 2px 0 8px; min-width: 0; }
  .dsh-comm-recent-group { margin: 0 12px 6px; }
  .dsh-comm-recent-heading, .dsh-comm-recent-more {
    border: 0; background: transparent; color: var(--dsw-alias-label-secondary);
    font: inherit; font-size: 12px; cursor: pointer;
    padding: 5px 8px; text-align: start; border-radius: 6px;
  }
  .dsh-comm-recent-heading { width: 100%; display: flex; align-items: center; gap: 6px; }
  .dsh-comm-recent-chevron {
    margin-inline-start: auto; flex: none; color: var(--dsw-alias-label-caption);
    transition: transform .15s var(--ds-ease-in-out);
  }
  .dsh-comm-recent-heading[aria-expanded="true"] .dsh-comm-recent-chevron { transform: rotate(90deg); }
  .dsh-comm-recent-list { list-style: none; margin: 1px 0 0; padding: 0; }
  .dsh-comm-recent-row { display: flex; align-items: center; gap: 2px; border-radius: 8px; min-width: 0; }
  .dsh-comm-recent-row:is(:hover,:focus-within), .dsh-comm-recent-row[data-current="true"],
  .dsh-comm-recent-heading:hover, .dsh-comm-recent-more:hover {
    background: var(--dsw-alias-interactive-bg-hover, color-mix(in srgb,currentColor 7%,transparent));
  }
  .dsh-comm-recent-open { flex: 1; min-width: 0; display: flex; align-items: center; gap: 5px; text-align: start; }
  .dsh-comm-recent-state { flex: none; display: inline-flex; }
  .dsh-comm-recent-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .dsh-comm-recent-open, .dsh-comm-recent-pin {
    border: 0; background: transparent; font: inherit; color: var(--dsw-alias-label-primary);
    font-size: 13px; padding: 6px 8px; cursor: pointer; border-radius: 6px;
  }
  .dsh-comm-recent-pin { opacity: 0; flex: none; display: grid; place-items: center; }
  .dsh-comm-recent-row:is(:hover,:focus-within) .dsh-comm-recent-pin,
  .dsh-comm-recent-pin[aria-pressed="true"] { opacity: 1; }
  @media (hover: none) { .dsh-comm-recent-pin { opacity: 1; } }
  .dsh-comm-recent button:focus-visible {
    outline: 2px solid var(--dsw-alias-brand-primary, Highlight); outline-offset: -2px;
  }
  .dsh-comm-recent-empty, .dsh-comm-recent-status {
    margin: 1px 8px 4px; color: var(--dsw-alias-label-secondary); font-size: 12px;
  }
`

function useAnchor() {
  const [target, setTarget] = React.useState(null)
  React.useLayoutEffect(() => {
    const host = document.createElement('div')
    host.setAttribute('data-dsh-codex-comm-footer', '')
    function locate() {
      const account = document.querySelector('[data-slot="sidebar.settings"]')
      if (account?.parentElement) {
        // Other plugins may also insert after settings. Never fight for sibling order.
        if (host.parentElement !== account.parentElement) {
          account.parentElement.append(host)
          setTarget(host)
        }
      } else if (host.parentElement) {
        host.remove()
        setTarget(null)
      }
    }
    locate()
    const observer = new MutationObserver(locate)
    observer.observe(document.body, { childList: true, subtree: true })
    return () => { observer.disconnect(); host.remove() }
  }, [])
  return target
}

// The list lives above the workspace header, the same place dsh-codex-sidebar
// used. It only moves the host when DSH has detached it, so it cannot loop.
function useListAnchor() {
  const [target, setTarget] = React.useState(null)
  React.useLayoutEffect(() => {
    const host = document.createElement('div')
    host.setAttribute('data-dsh-codex-comm-recent', '')
    function locate() {
      const header = document.querySelector(LIST_ANCHOR)
      if (header?.parentElement) {
        if (header.previousElementSibling !== host) header.before(host)
        setTarget(host)
      } else if (host.parentElement) {
        host.remove()
        setTarget(null)
      }
    }
    locate()
    const observer = new MutationObserver(locate)
    observer.observe(document.body, { childList: true, subtree: true })
    return () => { observer.disconnect(); host.remove() }
  }, [])
  return target
}

function useSnapshot(source) {
  return React.useSyncExternalStore(
    React.useCallback((listener) => source.subscribe(listener), [source]),
    React.useCallback(() => source.getSnapshot(), [source]),
  )
}

function useExpanded(id) {
  const key = 'dsh-codex-comm:' + id
  const [expanded, setExpanded] = React.useState(() => localStorage.getItem(key) !== 'closed')
  return [expanded, () => {
    const next = !expanded
    setExpanded(next)
    localStorage.setItem(key, next ? 'open' : 'closed')
  }]
}

function dateValue(value) {
  return typeof value === 'number' ? value : Date.parse(value || '') || 0
}

function Section({ id, label, children }) {
  const {
    IconTriangleRightFillRegular,
  } = require('@deepseek-ai/dsh-client-ui-primitives')
  const [expanded, toggle] = useExpanded(id)
  const panelId = React.useId()
  return h('section', { className: 'dsh-comm-recent-group', 'aria-label': label },
    h('button', {
      className: 'dsh-comm-recent-heading', type: 'button', onClick: toggle,
      'aria-expanded': expanded, 'aria-controls': panelId,
    }, h('span', null, label),
    h(IconTriangleRightFillRegular, { className: 'dsh-comm-recent-chevron', 'aria-hidden': true })),
    h('div', { id: panelId, hidden: !expanded }, expanded ? children : null))
}

function Row({ id, title, isPinned, active, state, access, contextMenus, zh, disabled, onOpen, onPin }) {
  const {
    IconPinFillRegular, IconPinOutlineRegular, StateDot,
  } = require('@deepseek-ai/dsh-client-ui-primitives')
  const pinAction = isPinned ? 'workspace/unpinSession' : 'workspace/pinSession'
  const permission = React.useMemo(() => {
    try {
      return access?.source?.('session', id, pinAction) ?? NO_PERMISSION
    } catch {
      return NO_PERMISSION
    }
  }, [access, id, pinAction])
  const canPin = useSnapshot(permission)
  const pinLabel = zh ? (isPinned ? '取消置顶' : '置顶会话') : (isPinned ? 'Unpin session' : 'Pin session')
  const stateLabel = state === 'ongoing' ? (zh ? '进行中' : 'Running')
    : state === 'done' ? (zh ? '未读' : 'Unread') : (zh ? '已完成' : 'Completed')
  function showMenu(event) {
    if (event.defaultPrevented || !contextMenus?.open) return
    const button = event.currentTarget.querySelector('.dsh-comm-recent-open')
    const rect = event.clientX || event.clientY ? null : button.getBoundingClientRect()
    event.preventDefault()
    event.stopPropagation()
    button.focus({ preventScroll: true })
    try {
      contextMenus.open({ kind: 'session', value: { sessionId: id, displayTitle: title } },
        { x: rect?.left ?? event.clientX, y: rect?.bottom ?? event.clientY })
    } catch {
      /* A build without the session context menu keeps the row usable. */
    }
  }

  return h('li', { className: 'dsh-comm-recent-row', 'data-current': active, onContextMenu: showMenu },
    h('button', { className: 'dsh-comm-recent-open', type: 'button', title,
      'aria-haspopup': 'menu',
      onKeyDown: (event) => {
        if (!event.repeat && !event.nativeEvent.isComposing && !event.ctrlKey && !event.altKey && !event.metaKey &&
            (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey))) showMenu(event)
      },
      'aria-current': active ? 'page' : undefined, 'aria-busy': state === 'ongoing' || undefined,
      'aria-description': state ? stateLabel : undefined, onClick: () => onOpen(id) },
    state && h('span', { className: 'dsh-comm-recent-state', title: stateLabel, 'aria-hidden': true },
      h(StateDot, { state })),
    h('span', { className: 'dsh-comm-recent-title' }, title)),
    canPin && h('button', { type: 'button', className: 'dsh-comm-recent-pin', title: pinLabel,
      'aria-label': pinLabel + ' · ' + title, 'aria-pressed': isPinned, disabled,
      onClick: () => void onPin(id, isPinned) },
    h(isPinned ? IconPinFillRegular : IconPinOutlineRegular, { size: 14, 'aria-hidden': true })))
}

function RecentSessions({ sessions, workspaces, navigation, sessionUi, statuses, access, contextMenus }) {
  const { createPortal } = require('react-dom')
  const target = useListAnchor()
  const list = useSnapshot(sessions.list)
  const workspace = useSnapshot(workspaces.list)
  const sessionStatuses = useSnapshot(statuses)
  const ui = useSnapshot(sessionUi.current)
  const [showMore, setShowMore] = React.useState(false)
  const [pending, setPending] = React.useState(null)
  const [status, setStatus] = React.useState('')
  const zh = (document.documentElement.lang || navigator.language || '').startsWith('zh')
  if (!target) return null

  const active = ui?.sessionId ?? ui?.binding?.sessionId ??
    list.ids.find((id) => (list.byId[id]?.retainedBy?.mainView ?? 0) > 0)
  const archived = new Set(workspace.archivedSessionIds || [])
  const pins = (workspace.pinnedSessionIds || []).filter((id) => list.byId[id] && !archived.has(id))
  const pinned = new Set(pins)
  const recent = Object.entries(list.byId).filter(([id, value]) =>
    !pinned.has(id) && !archived.has(id) && !value.blank && !value.parentSessionId && value.origin !== 'subagent' &&
    value.displayTitle && dateValue(value.updatedAt) > 0)
    .sort(([leftId, left], [rightId, right]) =>
      dateValue(right.updatedAt) - dateValue(left.updatedAt) || leftId.localeCompare(rightId))

  async function changePin(id, isPinned) {
    setPending(id)
    setStatus('')
    try {
      if (isPinned) await navigation.unpinSession(id)
      else await navigation.pinSession(id)
    } catch {
      setStatus(zh ? '置顶状态未更新，请重试' : 'The pin was not updated. Try again.')
    } finally { setPending(null) }
  }

  function row(id, isPinned) {
    const session = list.byId[id]
    const activity = sessionStatuses.get(id)
    const running = activity?.running ?? session.running
    const state = running ? 'ongoing' : activity?.completionUnread ? 'done' : null
    const raw = session.displayTitle || (zh ? '未命名会话' : 'Untitled session')
    const title = /^session-cx\d*-/.test(id) ? (zh ? '旧版 · ' : 'Legacy · ') + raw
      : id.startsWith('session-comm-') && !/^codex - /i.test(raw) ? 'codex - ' + raw : raw
    return h(Row, {
      id, key: id, title, isPinned, active: active === id, state,
      access, contextMenus, zh, disabled: pending !== null,
      onOpen: (sessionId) => navigation.openSession(sessionId),
      onPin: changePin,
    })
  }

  return createPortal(h('div', { className: 'dsh-comm-recent' },
    pins.length > 0 && h(Section, { id: 'pinned', label: zh ? '置顶会话' : 'Pinned sessions' },
      h('ul', { className: 'dsh-comm-recent-list' }, pins.map((id) => row(id, true)))),
    h(Section, { id: 'recent', label: zh ? '最近会话' : 'Recent sessions' },
      recent.length ? h('ul', { className: 'dsh-comm-recent-list' }, recent.slice(0, showMore ? 20 : 5).map(([id]) => row(id, false))) :
        h('p', { className: 'dsh-comm-recent-empty' }, zh ? '暂无会话' : 'No recent sessions'),
      recent.length > 5 && h('button', { type: 'button', className: 'dsh-comm-recent-more',
        'aria-expanded': showMore, onClick: () => setShowMore(!showMore) },
      zh ? (showMore ? '收起' : '显示更多') : (showMore ? 'Show fewer' : 'Show more'))),
    status && h('p', { role: 'status', className: 'dsh-comm-recent-status' }, status)), target)
}

// Nested client services are reachable only through a proxy that refuses names
// the plugin did not inject, so every optional one is read defensively.
function statusStore(sessionUi) {
  try {
    const store = sessionUi?.sessionStatus
    return typeof store?.subscribe === 'function' && typeof store?.getSnapshot === 'function' ? store : EMPTY_STORE
  } catch {
    return EMPTY_STORE
  }
}

// Render the list only when the sidebar services this DSH version exposes are
// mounted; older or stripped builds keep the sync button alone.
function RecentList({ ctx }) {
  const services = React.useMemo(() => {
    const sessionUi = ctx.get('uiSession')
    return {
      sessions: ctx.get('sessions'),
      workspaces: ctx.get('workspaces'),
      navigation: ctx.get('uiWorkspace'),
      sessionUi,
      statuses: statusStore(sessionUi),
      access: ctx.get('remoteAccess'),
      contextMenus: ctx.get('contextMenus'),
    }
  }, [ctx])
  const ready = services.sessions?.list && services.workspaces?.list &&
    typeof services.navigation?.openSession === 'function' && services.sessionUi?.current
  if (!ready) return null
  return h(RecentSessions, services)
}

function SyncButton({ call, ctx }) {
  const { createPortal } = require('react-dom')
  const {
    IconLoadingOutlineRegular, IconRefreshOutlineRegular, IconSyncOutlineRegular, Tooltip,
  } = require('@deepseek-ai/dsh-client-ui-primitives')
  const target = useAnchor()
  const [busy, setBusy] = React.useState(false)
  const [toast, setToast] = React.useState(null)
  const [counts, setCounts] = React.useState(null)
  const zh = (document.documentElement.lang || navigator.language || '').startsWith('zh')

  React.useEffect(() => {
    let alive = true
    void call('getStatus').then((value) => {
      if (alive) setCounts(value)
    }).catch(() => {})
    return () => { alive = false }
  }, [])

  async function run() {
    if (busy) return
    setBusy(true)
    setToast(null)
    try {
      const currentId = () => {
        const ui = ctx.get('uiSession')?.current?.getSnapshot?.()
        const list = ctx.get('sessions')?.list?.getSnapshot?.()
        return ui?.sessionId ?? ui?.binding?.sessionId ??
          list?.ids?.find(id => list.byId[id]?.retainedBy?.mainView > 0)
      }
      const active = currentId()
      const result = await call('sync', { active })
      if (!result) throw new Error('No sync result')
      const moved = result.imported + result.exported
      const details = []
      let destination = result.destination
      if (destination && /^session-cx\d*-/.test(active) && currentId() === active && !result.failed) {
        try {
          await ctx.get('uiWorkspace').openSession(destination)
          destination = null
          details.push(zh ? '已从旧版副本切换到最新 Codex 记录。' : 'Opened the latest Codex mirror.')
        } catch { /* offer a manual link below */ }
      }
      if (result.conflicts) details.push(zh ? '已保留本地续聊，最新记录在 codex - 开头的会话。' : 'Local replies preserved in the original session.')
      if (result.running) details.push(zh ? '已同步当前文字进度，任务仍在运行。' : 'Synced available text. Work is still running.')
      if (result.returned) details.push(zh ? '已准备回传。在原 Codex 对话发送“接回 DSH 进度，继续”。' : 'Ask the original Codex thread to resume DSH progress.')
      const pending = result.status?.pendingDshExports
      if (pending) details.push(zh ? `还有 ${pending} 条待 Codex 接收。` : `${pending} pending for Codex.`)
      if (result.failed) details.push(String(result.notes?.[0] ?? 'Sync incomplete').slice(0, 180))
      const summary = zh ? `导入 ${result.imported} 个会话（${result.messages ?? 0} 条消息），导出 ${result.exported} 个`
        : `${result.imported} in (${result.messages ?? 0} messages), ${result.exported} out`
      setToast({
        tone: result.failed ? 'warning' : moved ? 'success' : 'plain',
        text: result.failed ? (zh ? `${summary}，失败 ${result.failed} 个` : `${summary}, ${result.failed} failed`)
          : moved ? summary : (zh ? '已是最新记录' : 'Up to date'),
        detail: details.join(' '), destination,
      })
      setCounts(result.status ?? counts)
    } catch (error) {
      setToast({
        tone: 'warning',
        text: zh ? '同步未完成，请重试' : 'Sync incomplete. Try again.',
        detail: String(error?.message ?? error).slice(0, 160),
      })
    } finally {
      setBusy(false)
    }
  }

  React.useEffect(() => {
    if (!toast) return
    const timer = setTimeout(() => setToast(null), toast.destination ? 12000 : 5200)
    return () => clearTimeout(timer)
  }, [toast])

  const label = busy
    ? (zh ? '正在同步 DSH ⇄ Codex 会话' : 'Syncing DSH ⇄ Codex sessions')
    : (zh ? '同步 DSH ⇄ Codex 会话' : 'Sync DSH ⇄ Codex sessions')

  const pending = counts
    ? (zh
      ? `已导入 ${counts.importedFromCodex ?? 0} · 已导出 ${counts.exportedToComm ?? 0}`
      : `${counts.importedFromCodex ?? 0} imported · ${counts.exportedToComm ?? 0} exported`)
    : ''

  const button = h(Tooltip, {
    label: pending === '' ? label : `${label}（${pending}）`,
    side: 'top',
    align: 'end',
    delayMs: 350,
    portal: true,
  }, h('button', {
    type: 'button',
    className: 'dsh-comm-sync',
    'aria-label': label,
    'aria-disabled': busy,
    'aria-busy': busy,
    onClick: () => void run(),
  }, h(busy ? IconLoadingOutlineRegular : (IconSyncOutlineRegular ?? IconRefreshOutlineRegular), {
    size: 14,
    className: 'dsh-comm-sync-icon',
    'aria-hidden': true,
  })))

  const toastNode = toast && h('div', {
    className: 'dsh-comm-toast',
    role: 'status',
    'data-tone': toast.tone,
  }, h('div', null, toast.text), toast.detail && h('div', { className: 'dsh-comm-toast-detail' }, toast.detail),
    toast.destination && h('button', {
      type: 'button',
      onClick: async () => {
        try {
          await ctx.get('uiWorkspace').openSession(toast.destination)
          setToast(null)
        } catch (error) {
          setToast({ tone: 'warning', text: zh ? '无法打开会话' : 'Cannot open session', detail: String(error.message) })
        }
      },
    }, zh ? '打开最新 Codex 记录' : 'Open latest Codex history'))

  if (!target) return toastNode ?? null
  return h(React.Fragment, null, createPortal(button, target), toastNode && createPortal(toastNode, document.body))
}

const h = React.createElement

const schema = {
  parse(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new TypeError('dsh-codex-comm requires an object')
    }
    return value
  },
  serialize(value) {
    return value
  },
}

const codec = {
  mode: 'strict',
  typeSymbol: 'dsh-codex-comm#CommObject',
  create: () => schema,
  schema,
}

const COMM_REMOTE = {
  package: 'dsh-codex-comm',
  descriptors: ['getStatus', 'sync'].map((method) => ({
    id: 'dsh-codex-comm#codexComm/' + method,
    service: 'codexComm',
    namespace: 'codexComm',
    method,
    invocation: { kind: 'direct' },
    parameters: method === 'sync' ? [{ name: 'args', wire: 'args', source: 'json', codec }] : [],
    result: codec,
  })),
}

    return module.exports;
  }
});
