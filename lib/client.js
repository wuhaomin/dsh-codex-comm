window.__ModuleLoader__.load({
  id: "dsh-codex-comm",
  factory: (require) => {
    var module = { exports: {} };
    var exports = module.exports;
const React = require('react')

const inject = ['slots', 'remote', 'timer']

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
    () => h(SyncButton, { call }),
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
    background: var(--dsw-alias-bg-elevated, #1c1f24);
    color: var(--dsw-alias-label-primary, #fff);
    box-shadow: 0 8px 28px rgba(0,0,0,.28);
    font-size: 13px; line-height: 1.5;
  }
  .dsh-comm-toast[data-tone="warning"] { outline: 1px solid #d9822b; }
  .dsh-comm-toast[data-tone="success"] { outline: 1px solid #2f9e6e; }
  .dsh-comm-toast-detail { margin-block-start: 4px; opacity: .75; font-size: 12px; }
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

function SyncButton({ call }) {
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
      const result = await call('sync', {})
      if (!result || result.failed > 0 || result.ok === false) throw new Error(result?.notes?.[0] || 'Sync incomplete')
      const moved = (result.imported || 0) + (result.exported || 0)
      const pendingCount = result.status?.pendingDshExports ?? 0
      setToast({
        tone: moved > 0 ? 'success' : 'plain',
        text: moved > 0
          ? (zh ? `同步完成：导入 ${result.imported}，导出 ${result.exported}` : `Sync complete: ${result.imported} in, ${result.exported} out`)
          : (zh ? '没有新的会话需要同步' : 'Nothing new to sync'),
        detail: pendingCount > 0 && (zh
          ? `还有 ${pendingCount} 条待接收，请在 Codex 运行 DSH 同步技能`
          : `Run the Codex sync skill to adopt ${pendingCount} pending sessions.`),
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
    const timer = setTimeout(() => setToast(null), 4200)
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
  }, h('div', null, toast.text), toast.detail && h('div', { className: 'dsh-comm-toast-detail' }, toast.detail))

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
