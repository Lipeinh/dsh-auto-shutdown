/**
 * dsh-auto-shutdown —— 浏览器半（手写模块，无构建步骤）。
 *
 * 在输入框下方（conversation.composer.dock）放一个可视化开关：发送对话前勾上
 * 「本轮结束后关机」，这一轮任务结束（turn/end）时宿主就按缓冲秒数关机。
 *
 * 约束（官方 UI 规则）：
 *  - 只从平台冻结模块表 require（react）；
 *  - 只用 --dsw-alias-* 主题 token，不写字面色值；
 *  - 通过 slot 扩展，不写组件之外的 DOM；
 *  - 工厂体内无副作用，资源都在 apply 里用 ctx.effect 注册并返回清理函数。
 *
 * 数据通道：宿主 HTTP 路由，用**文档相对路径**（GUI 用 `<base href="./">`，
 * 根绝对路径会在子路径部署下丢前缀）。
 */

window.__ModuleLoader__.load({
  id: 'dsh-auto-shutdown',

  factory(require) {
    const React = require('react')
    const ReactDOM = require('react-dom')
    const h = React.createElement

    const NS = 'auto-shutdown'
    const API = 'api/dsh-auto-shutdown'

    /** 与宿主同步状态的节奏：既要看见“本轮后关机”自动落闸，也不能打扰。 */
    const POLL_MS = 3000

    // ---------------------------------------------------------------- 文案

    const zh = {
      'chip.label': '关机',
      'chip.armed': '本轮后关机',
      'chip.pending': '关机倒计时',
      'panel.title': '对话任务结束后关机',
      'panel.hint': '勾选后，本轮任务结束（turn/end）时开始倒计时关机；排队中的消息会先跑完。一次只生效一轮。',
      'panel.switch': '本轮结束后关机',
      'panel.delay': '缓冲时长',
      'panel.cancel': '取消关机',
      'panel.close': '收起',
      'panel.loading': '读取状态…',
      'panel.failed': '读取状态失败：{error}',
      'panel.disabled': '插件已在配置里关闭（config.enabled = false），开关只会倒计时。',
      'panel.pending': '正在倒计时：{seconds} 秒后关机。',
      'panel.last': '上次：{at} {status}',
      'panel.status.pending': '倒计时中',
      'panel.status.executed': '已执行',
      'panel.status.failed': '命令失败',
      'panel.status.canceled': '已取消',
      'panel.status.off': '未执行',
      'panel.saving': '保存中…',
      'delay.30': '30 秒',
      'delay.60': '1 分钟',
      'delay.180': '3 分钟',
      'delay.300': '5 分钟',
      'title.on': '本轮任务结束后自动关机（点击修改）',
      'title.off': '本轮任务结束后不关机（点击开启）',
    }

    const en = {
      'chip.label': 'Shutdown',
      'chip.armed': 'Off after this turn',
      'chip.pending': 'Off in {seconds}s',
      'panel.title': 'Shut down when the task ends',
      'panel.hint': 'With this on, the countdown starts when this turn ends. Queued messages finish first. It applies to one turn only.',
      'panel.switch': 'Shut down after this turn',
      'panel.delay': 'Delay',
      'panel.cancel': 'Cancel shutdown',
      'panel.close': 'Hide',
      'panel.loading': 'Loading…',
      'panel.failed': 'Could not read the state: {error}',
      'panel.disabled': 'The plugin is disabled in its config (config.enabled = false); the switch only counts down.',
      'panel.pending': 'Counting down: shutting down in {seconds}s.',
      'panel.last': 'Last: {at} {status}',
      'panel.status.pending': 'counting down',
      'panel.status.executed': 'executed',
      'panel.status.failed': 'command failed',
      'panel.status.canceled': 'cancelled',
      'panel.status.off': 'not executed',
      'panel.saving': 'Saving…',
      'delay.30': '30 s',
      'delay.60': '1 min',
      'delay.180': '3 min',
      'delay.300': '5 min',
      'title.on': 'The machine will shut down after this turn (click to change)',
      'title.off': 'The machine will stay on after this turn (click to turn on)',
    }

    // ---------------------------------------------------------------- 样式

    const STYLE_TAG_ID = 'dsh-auto-shutdown'

    const CSS = `
.dsas-root{position:relative;display:flex;flex-direction:column;align-items:flex-start;font-size:12px;line-height:18px;color:var(--dsw-alias-label-secondary)}
.dsas-row{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.dsas-chip{display:inline-flex;align-items:center;gap:6px;height:22px;box-sizing:border-box;padding:0 9px;border-radius:999px;border:1px solid var(--dsw-alias-border-l1);background:transparent;color:var(--dsw-alias-label-tertiary);font:inherit;font-size:12px;cursor:pointer;transition:background .12s ease,color .12s ease,border-color .12s ease}
.dsas-chip:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsas-chip:focus-visible{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:1px}
.dsas-chip[aria-pressed="true"]{border-color:var(--dsw-alias-brand-primary);color:var(--dsw-alias-label-primary);background:var(--dsw-alias-interactive-bg-active)}
.dsas-chip[data-pending="true"]{border-color:var(--dsw-alias-state-warn-primary);color:var(--dsw-alias-label-primary)}
.dsas-dot{width:6px;height:6px;border-radius:50%;background:var(--dsw-alias-label-tertiary);flex:0 0 auto}
.dsas-chip[aria-pressed="true"] .dsas-dot{background:var(--dsw-alias-brand-primary)}
.dsas-chip[data-pending="true"] .dsas-dot{background:var(--dsw-alias-state-warn-primary)}
.dsas-count{font-variant-numeric:tabular-nums;color:var(--dsw-alias-state-warn-primary)}
.dsas-panel{position:absolute;left:0;bottom:calc(100% + 8px);z-index:30;width:min(420px,calc(100vw - 48px));box-sizing:border-box;padding:12px 14px;border:1px solid var(--dsw-alias-border-l1);border-radius:10px;background:var(--dsw-alias-bg-layer-1);box-shadow:var(--dsw-shadow-lv3);display:flex;flex-direction:column;gap:10px}
.dsas-title{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;color:var(--dsw-alias-label-primary)}
.dsas-hint{color:var(--dsw-alias-label-tertiary);font-size:12px;line-height:18px;margin:0}
.dsas-switch{display:flex;align-items:center;gap:10px;cursor:pointer;user-select:none;color:var(--dsw-alias-label-primary)}
.dsas-switch input{position:absolute;opacity:0;width:1px;height:1px;margin:-1px;overflow:hidden;clip:rect(0 0 0 0)}
.dsas-track{position:relative;flex:0 0 auto;width:34px;height:20px;border-radius:999px;background:var(--dsw-alias-bg-layer-2);border:1px solid var(--dsw-alias-border-l1);transition:background .12s ease,border-color .12s ease}
.dsas-track::after{content:"";position:absolute;top:2px;left:2px;width:14px;height:14px;border-radius:50%;background:var(--dsw-alias-label-tertiary);transition:transform .12s ease,background .12s ease}
.dsas-switch input:checked + .dsas-track{background:var(--dsw-alias-brand-primary);border-color:var(--dsw-alias-brand-primary)}
.dsas-switch input:checked + .dsas-track::after{transform:translateX(14px);background:var(--dsw-alias-label-primary-foreground)}
.dsas-switch input:focus-visible + .dsas-track{outline:2px solid var(--dsw-alias-brand-primary);outline-offset:2px}
.dsas-field{display:flex;align-items:center;gap:8px;color:var(--dsw-alias-label-secondary)}
.dsas-select{color:var(--dsw-alias-label-primary);background:var(--dsw-alias-bg-base);border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:3px 6px;font:inherit;font-size:12px}
.dsas-ghost{color:var(--dsw-alias-label-secondary);background:transparent;border:1px solid var(--dsw-alias-border-l1);border-radius:6px;padding:2px 9px;font:inherit;font-size:12px;cursor:pointer}
.dsas-ghost:hover{background:var(--dsw-alias-interactive-bg-hover);color:var(--dsw-alias-label-primary)}
.dsas-warn{margin:0;color:var(--dsw-alias-state-warn-primary)}
.dsas-error{margin:0;color:var(--dsw-alias-state-error-primary)}
`

    function installStyles() {
      if (typeof document === 'undefined') return () => {}
      const selector = `style[data-plugin-css=${JSON.stringify(STYLE_TAG_ID)}]`
      if (document.querySelector(selector) !== null) return () => {}
      const tag = document.createElement('style')
      tag.dataset.pluginCss = STYLE_TAG_ID
      tag.textContent = CSS
      document.head.appendChild(tag)
      return () => {
        if (tag.parentNode !== null) tag.parentNode.removeChild(tag)
      }
    }

    // ---------------------------------------------------------------- 数据通道

    async function call(path, options) {
      const response = await fetch(`${API}${path}`, {
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        ...options,
      })
      const payload = await response.json().catch(() => null)
      if (!response.ok || payload === null || payload.ok === false) {
        throw new Error((payload && payload.error) || `HTTP ${response.status}`)
      }
      return payload
    }

    // ---------------------------------------------------------------- 组件

    function ShutdownChip({ t, sessionId }) {
      const [snapshot, setSnapshot] = React.useState(null)
      const [error, setError] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [open, setOpen] = React.useState(false)
      const [now, setNow] = React.useState(() => Date.now())
      const [anchor, setAnchor] = React.useState(null)
      const chipRef = React.useRef(null)

      const refresh = React.useCallback(async () => {
        if (sessionId === undefined || sessionId === null || sessionId === '') return
        try {
          const value = await call(`/state?sessionId=${encodeURIComponent(String(sessionId))}`)
          setSnapshot(value)
          setError('')
        } catch (failure) {
          setError(String((failure && failure.message) || failure))
        }
      }, [sessionId])

      React.useEffect(() => {
        void refresh()
      }, [refresh])

      // 宿主那边才是执行者：回合结束会自己落闸、倒计时会走完。这里轻量轮询，
      // 让界面跟上宿主（关闭面板时也轮询，否则“本轮后关机”会一直显示到刷新为止）。
      React.useEffect(() => {
        if (sessionId === undefined || sessionId === null || sessionId === '') return undefined
        const timer = window.setInterval(() => { void refresh() }, POLL_MS)
        return () => window.clearInterval(timer)
      }, [refresh, sessionId])

      // 倒计时在界面上走字；宿主才是真正的执行者。
      const pending = snapshot && snapshot.pending && snapshot.pending.status === 'pending' ? snapshot.pending : null
      React.useEffect(() => {
        if (pending === null) return undefined
        const timer = window.setInterval(() => setNow(Date.now()), 1000)
        return () => window.clearInterval(timer)
      }, [pending === null ? '' : String(pending.autoAt)])

      // 浮层的锚点：面板挂到 body（合成器里有偏移的祖先会吃掉 fixed 定位），
      // 所以自己记录胶囊的位置，打开和滚动/缩放时重算。
      React.useEffect(() => {
        if (!open || typeof document === 'undefined') {
          setAnchor(null)
          return undefined
        }
        const measure = () => {
          const node = chipRef.current
          if (!node) return
          const rect = node.getBoundingClientRect()
          setAnchor({ left: rect.left, top: rect.top, width: rect.width })
        }
        measure()
        window.addEventListener('resize', measure)
        window.addEventListener('scroll', measure, true)
        return () => {
          window.removeEventListener('resize', measure)
          window.removeEventListener('scroll', measure, true)
        }
      }, [open])

      // 浮层挂在 body 上，所以 Escape 与点外面要自己处理（宿主的面板也是这个行为）。
      const panelRef = React.useRef(null)
      React.useEffect(() => {
        if (!open) return undefined
        const onKeyDown = (event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            setOpen(false)
          }
        }
        const onPointerDown = (event) => {
          const panel = panelRef.current
          const chip = chipRef.current
          if (panel && panel.contains(event.target)) return
          if (chip && chip.contains(event.target)) return
          setOpen(false)
        }
        document.addEventListener('keydown', onKeyDown, true)
        document.addEventListener('pointerdown', onPointerDown, true)
        return () => {
          document.removeEventListener('keydown', onKeyDown, true)
          document.removeEventListener('pointerdown', onPointerDown, true)
        }
      }, [open])

      const remaining = pending === null ? 0 : Math.max(0, Math.ceil((Number(pending.autoAt || 0) - now) / 1000))

      const arm = async (next) => {
        if (sessionId === undefined || sessionId === null || sessionId === '') return
        setBusy(true)
        try {
          const value = await call('/arm', {
            method: 'POST',
            body: JSON.stringify({ sessionId: String(sessionId), armed: next }),
          })
          setSnapshot(current => ({ ...(current || {}), ...value }))
          setError('')
        } catch (failure) {
          setError(String((failure && failure.message) || failure))
        } finally {
          setBusy(false)
        }
      }

      const setDelay = async (seconds) => {
        setBusy(true)
        try {
          await call('/delay', { method: 'POST', body: JSON.stringify({ seconds }) })
          await refresh()
        } catch (failure) {
          setError(String((failure && failure.message) || failure))
        } finally {
          setBusy(false)
        }
      }

      const cancel = async () => {
        setBusy(true)
        try {
          await call('/cancel', { method: 'POST', body: '{}' })
          await refresh()
        } catch (failure) {
          setError(String((failure && failure.message) || failure))
        } finally {
          setBusy(false)
        }
      }

      const armed = snapshot ? snapshot.armed === true : false
      const disabled = snapshot ? snapshot.config?.enabled === false : false
      const delaySeconds = snapshot?.delaySeconds ?? 60
      const savingLabel = busy && open ? t('panel.saving') : ''

      const label = pending !== null ? t('chip.pending') : armed ? t('chip.armed') : t('chip.label')

      const panel = open
        ? h('div', {
          ref: panelRef,
          className: 'dsas-panel',
          role: 'group',
          'aria-label': t('panel.title'),
          style: anchor === null
            ? { position: 'fixed', left: 16, bottom: 96 }
            : {
              position: 'fixed',
              left: Math.max(12, Math.min(anchor.left, window.innerWidth - 432)),
              bottom: Math.max(12, window.innerHeight - anchor.top + 8),
            },
        },
        h('div', { className: 'dsas-title' },
          h('strong', null, t('panel.title')),
          h('button', {
            type: 'button',
            className: 'dsas-ghost',
            onClick: () => setOpen(false),
          }, t('panel.close')),
        ),
        h('p', { className: 'dsas-hint' }, t('panel.hint')),
        h('label', { className: 'dsas-switch' },
          h('input', {
            type: 'checkbox',
            role: 'switch',
            'aria-checked': armed ? 'true' : 'false',
            checked: armed,
            disabled: busy,
            onChange: event => { void arm(event.target.checked) },
          }),
          h('span', { className: 'dsas-track', 'aria-hidden': true }),
          h('span', null, t('panel.switch')),
        ),
        h('label', { className: 'dsas-field' },
          h('span', null, t('panel.delay')),
          h('select', {
            className: 'dsas-select',
            value: String(delaySeconds),
            disabled: busy,
            onChange: event => { void setDelay(Number(event.target.value)) },
          },
          h('option', { value: '30' }, t('delay.30')),
          h('option', { value: '60' }, t('delay.60')),
          h('option', { value: '180' }, t('delay.180')),
          h('option', { value: '300' }, t('delay.300')),
          ),
        ),
        pending !== null
          ? h('p', { className: 'dsas-warn' }, t('panel.pending', { seconds: String(remaining) }))
          : null,
        disabled ? h('p', { className: 'dsas-warn' }, t('panel.disabled')) : null,
        snapshot && snapshot.last
          ? h('p', { className: 'dsas-hint' },
            t('panel.last', {
              at: new Date(Number(snapshot.last.scheduledAt || snapshot.last.canceledAt || 0)).toLocaleTimeString(),
              status: t('panel.status.' + String(snapshot.last.status || 'off')),
            }))
          : null,
        savingLabel !== '' ? h('p', { className: 'dsas-hint' }, savingLabel) : null,
        error !== '' ? h('p', { className: 'dsas-error' }, t('panel.failed', { error })) : null,
        )
        : null

      return h('div', { className: 'dsas-root' },
        h('div', { className: 'dsas-row' },
          h('button', {
            ref: chipRef,
            type: 'button',
            className: 'dsas-chip',
            'aria-pressed': armed ? 'true' : 'false',
            'aria-expanded': open ? 'true' : 'false',
            'data-pending': pending !== null ? 'true' : 'false',
            title: armed ? t('title.on') : t('title.off'),
            onClick: () => setOpen(value => !value),
          },
          h('span', { className: 'dsas-dot', 'aria-hidden': true }),
          h('span', null, label),
          pending !== null ? h('span', { className: 'dsas-count' }, String(remaining) + 's') : null,
          ),
          pending !== null
            ? h('button', { type: 'button', className: 'dsas-ghost', onClick: cancel, disabled: busy }, t('panel.cancel'))
            : null,
        ),
        typeof document !== 'undefined' && panel !== null
          ? ReactDOM.createPortal(panel, document.body)
          : panel,
      )
    }

    return {
      inject: ['slots', 'locale'],

      apply(ctx) {
        ctx.effect(installStyles, 'dsh-auto-shutdown: styles')
        ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'dsh-auto-shutdown: dictionaries')

        ctx.slots.inject('conversation.composer.dock', () =>
          ctx.slots.register(
            { name: 'conversation.composer.dock', id: 'auto-shutdown', order: 40, locale: NS },
            ShutdownChip,
          ),
        )
      },
    }
  },
})
