/**
 * dsh-auto-shutdown —— 宿主半：在“对话任务结束”时按用户勾选执行关机。
 *
 * 数据通路（与 dsh-todos / dsh-session-handoff 同一套做法）：
 *   浏览器 --同源 fetch--> ctx.connection.fetch 注册的 /api/dsh-auto-shutdown/* 精确路由。
 * 路由里的 `fetch(request)` 只被该 profile 的 owner Peer 调用，无需再加鉴权分支。
 *
 * 触发点：会话日志里的 `turn/end`（`ctx.on('session/event')`）。这是“任务结束”的唯一
 * 一手事实，`agent/status` 不能拿来轮询。
 *
 * @module dsh-auto-shutdown
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { join } from 'node:path'

export const name = 'dsh-auto-shutdown'

/** 依赖宿主已有的连接服务（HTTP 路由）与 Agent 注册表（判断会话是否空闲）。 */
export const inject = ['connection', 'agents']

/** 可触发关机的回合结局（turn/end 的 reason.kind）。 */
export const REASONS = ['completed', 'aborted', 'error', 'blocked', 'max-tokens']

/** 缓冲秒数允许范围（`shutdown /s` 要求不小于 0；0 会直接弹出系统关机框）。 */
const DELAY_MIN = 5
const DELAY_MAX = 3600

/** `requireIdle` 等待会话静下来的上限；超时就不关机，开关保持打开。 */
const IDLE_WAIT_MS = 5 * 60 * 1000

const DEFAULTS = {
  enabled: true,
  command: 'shutdown /s /t {seconds} /c "DSH 对话任务已完成，即将关机"',
  cancelCommand: 'shutdown /a',
  delaySeconds: 60,
  on: ['completed'],
  requireIdle: true,
  remember: true,
}

/**
 * 规范化配置：未知键直接报错（与 dsh-session-handoff 的做法一致，早失败早发现）。
 * @param {unknown} raw - 行 config。
 * @returns {{enabled: boolean, command: string, cancelCommand: string, delaySeconds: number, on: string[], requireIdle: boolean, remember: boolean}}
 */
export function resolveConfig(raw) {
  const source = raw === null || raw === undefined ? {} : raw
  if (typeof source !== 'object' || Array.isArray(source)) throw new Error('auto-shutdown: config 必须是对象')
  const allowed = Object.keys(DEFAULTS)
  for (const key of Object.keys(source)) {
    if (!allowed.includes(key)) {
      throw new Error('auto-shutdown: 未知配置键 ' + key + '（允许：' + allowed.join(', ') + '）')
    }
  }
  const cfg = {}
  for (const key of allowed) cfg[key] = source[key] === undefined ? DEFAULTS[key] : source[key]

  if (typeof cfg.enabled !== 'boolean') throw new Error('auto-shutdown: enabled 必须是布尔值')
  if (typeof cfg.requireIdle !== 'boolean') throw new Error('auto-shutdown: requireIdle 必须是布尔值')
  if (typeof cfg.remember !== 'boolean') throw new Error('auto-shutdown: remember 必须是布尔值')
  if (typeof cfg.command !== 'string' || cfg.command.trim() === '') throw new Error('auto-shutdown: command 必须是非空字符串')
  if (typeof cfg.cancelCommand !== 'string' || cfg.cancelCommand.trim() === '') throw new Error('auto-shutdown: cancelCommand 必须是非空字符串')
  if (!Number.isInteger(cfg.delaySeconds) || cfg.delaySeconds < DELAY_MIN || cfg.delaySeconds > DELAY_MAX) {
    throw new Error('auto-shutdown: delaySeconds 必须是 ' + DELAY_MIN + '–' + DELAY_MAX + ' 之间的整数')
  }
  if (!Array.isArray(cfg.on) || cfg.on.some(kind => !REASONS.includes(kind))) {
    throw new Error('auto-shutdown: on 必须是 ' + REASONS.join(' / ') + ' 的子集')
  }
  cfg.on = [...new Set(cfg.on)]
  return cfg
}

/** @param {unknown} value */
function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** @param {any} session */
function sessionIdOf(session) {
  if (!session) return ''
  return String(session.id ?? session.sessionId ?? session.header?.id ?? '')
}

/**
 * 执行一次命令（不经过 shell 管道，参数按空格切分后直接交给可执行文件）。
 * @param {string} template - 命令模板，`{seconds}` 会替换成缓冲秒数。
 * @param {number|null} seconds - 缓冲秒数。
 * @returns {Promise<{code: number, stdout: string, stderr: string}>}
 */
function runCommand(template, seconds) {
  return new Promise((resolve) => {
    const filled = seconds === null ? template : template.split('{seconds}').join(String(seconds))
    const parts = filled.match(/"[^"]*"|\S+/g)?.map(part => (part.startsWith('"') ? part.slice(1, -1) : part)) ?? []
    const file = parts.shift()
    if (!file) {
      resolve({ code: -1, stdout: '', stderr: 'command 为空' })
      return
    }
    let out = ''
    let err = ''
    try {
      const child = spawn(file, parts, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
      child.stdout.on('data', (chunk) => { out += String(chunk) })
      child.stderr.on('data', (chunk) => { err += String(chunk) })
      child.on('error', (error) => { resolve({ code: -1, stdout: out, stderr: String(error?.message ?? error) }) })
      child.on('close', (code) => { resolve({ code: code ?? -1, stdout: out.slice(-2000), stderr: err.slice(-2000) }) })
    } catch (error) {
      resolve({ code: -1, stdout: '', stderr: String(error?.message ?? error) })
    }
  })
}

/**
 * @param {number} status - HTTP 状态码。
 * @param {unknown} payload - JSON 负载。
 * @returns {Response}
 */
function json(status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  })
}

/**
 * 读取请求体里的 JSON；解析失败按空对象处理。
 * @param {Request} request - 精确路由收到的请求。
 * @returns {Promise<Record<string, unknown>>}
 */
async function bodyOf(request) {
  try {
    const value = await request.json()
    return isRecord(value) ? value : {}
  } catch {
    return {}
  }
}

/**
 * @param {string} id - 会话 id（开关状态的键）。
 * @returns {string} 文件名安全的键。
 */
function keyOf(id) {
  return String(id).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 120) || 'unknown'
}

/**
 * @param {any} ctx - 插件上下文。
 * @param {ReturnType<typeof resolveConfig>} cfg - 已规范化的配置。
 */
export function apply(ctx, cfg) {
  const config = resolveConfig(cfg ?? {})

  /** 数据目录（profile 无关的 DSH 数据目录）。 */
  const dataRoot = process.env.DSH_HOME
    || process.env.DSH_DATA_DIR
    || join(process.env.USERPROFILE || process.env.HOME || process.cwd(), '.dsh')

  const state = {
    /** @type {Map<string, {armed: boolean, at: number, createdAt?: number, origin?: 'client'|'api'} >} */
    prefs: new Map(),
    /** 最近一次关机的记录（给界面看）。 */
    last: null,
    /** 当前待执行的关机计划（null 表示没有）。 */
    pending: null,
    /** 取消倒计时的定时器与自增代次（防止旧的定时器覆盖新计划）。 */
    timer: null,
    timerId: 0,
    /** 正在等待“会话空下来 / 执行关机”的会话，避免同一轮的 turn/end 重复触发。 */
    awaiting: new Set(),
    events: 0,
  }

  const storeFile = join(dataRoot, 'dsh-auto-shutdown-state.json')

  function loadPrefs() {
    if (!config.remember) return
    try {
      const raw = JSON.parse(readFileSync(storeFile, 'utf8'))
      if (isRecord(raw) && isRecord(raw.prefs)) {
        for (const [id, value] of Object.entries(raw.prefs)) {
          if (isRecord(value) && typeof value.armed === 'boolean') {
            state.prefs.set(id, {
              armed: value.armed,
              at: Number(value.at) || Date.now(),
              createdAt: Number(value.createdAt) || Date.now(),
              origin: 'client',
            })
          }
        }
      }
      if (isRecord(raw) && isRecord(raw.last)) state.last = raw.last
    } catch {
      // 文件不存在或损坏都不影响使用：开关只是界面偏好。
    }
  }

  function savePrefs() {
    if (!config.remember) return
    try {
      mkdirSync(dataRoot, { recursive: true })
      const prefs = {}
      for (const [id, value] of state.prefs) prefs[id] = { armed: value.armed, at: value.at }
      writeFileSync(storeFile, JSON.stringify({ version: 1, prefs, last: state.last }, null, 2), 'utf8')
    } catch (error) {
      ctx.logger.warn('auto-shutdown: 保存开关状态失败：%s', String(error?.message ?? error))
    }
  }

  /**
   * 按 id 找活跃的 Agent。
   * @param {string} id
   * @returns {any}
   */
  function liveAgent(id) {
    try {
      for (const agent of ctx.agents.list()) {
        if (agent?.session && sessionIdOf(agent.session) === id) return agent
      }
    } catch {
      // 注册表暂时不可用时按“找不到”处理。
    }
    return null
  }

  /**
   * 会话是否还有没跑完的活：输入框里排队的消息、仍开着的回合，或者 Agent 还在 running。
   *
   * 排队消息在 Agent 的 `inbox` 上（`nextTurn` 是下一轮的消息，`nextStep` 是下一步的
   * 插话），不在 Session 上；回合开没开看 `turnBoundaryOf().openTurnStartSeq`。
   *
   * @param {string} id - 会话 id。
   * @returns {boolean}
   */
  function sessionBusy(id) {
    const agent = liveAgent(id)
    if (!agent) return false
    try {
      const inbox = agent.inbox
      if (inbox && ((inbox.nextTurn?.length ?? 0) > 0 || (inbox.nextStep?.length ?? 0) > 0)) return true
    } catch {}
    try {
      const boundary = ctx.agents?.turnBoundaryOf?.(agent.session)
      if (boundary && boundary.openTurnStartSeq !== null && boundary.openTurnStartSeq !== undefined) return true
    } catch {}
    return agent.status === 'running'
  }

  /**
   * 读或写一个会话的开关。
   * @param {string} id
   * @param {boolean|undefined} armed - 传布尔值表示写。
   * @returns {{armed: boolean, promised: boolean, busy: boolean, scheduled: boolean, delaySeconds: number}}
   */
  function preference(id, armed) {
    const entry = state.prefs.get(id)
    if (armed !== undefined) {
      state.prefs.set(id, { armed, at: Date.now(), createdAt: Date.now(), origin: 'client' })
      savePrefs()
    }
    const current = state.prefs.get(id)
    return {
      armed: current?.armed === true,
      promised: current?.armed === true,
      busy: sessionBusy(id),
      scheduled: state.pending?.sessionId === id && state.pending?.status === 'pending',
      delaySeconds: config.delaySeconds,
    }
  }

  /**
   * 撤销计划中的关机（执行撤销命令并清掉定时器）。
   * @param {string} reason - 记录用的原因。
   * @returns {Promise<{ok: boolean, output: string}>}
   */
  async function cancelPending(reason) {
    state.timerId += 1
    if (state.timer !== null) {
      clearTimeout(state.timer)
      state.timer = null
    }
    const pending = state.pending
    state.pending = null
    if (!pending) return { ok: true, output: '没有计划中的关机' }
    const run = await runCommand(config.cancelCommand, null)
    const ok = pending.dry ? true : run.code === 0
    state.last = {
      ...pending,
      status: 'canceled',
      canceledAt: Date.now(),
      reason,
      ok,
      output: ok ? '' : (run.stderr || run.stdout),
    }
    savePrefs()
    ctx.logger.info('auto-shutdown: 已撤销关机（%s）', reason)
    return { ok, output: ok ? '' : (run.stderr || run.stdout || '撤销命令退出码 ' + run.code) }
  }

  /**
   * 执行一次“任务结束 → 关机”。
   * @param {{sessionId: string, turn?: number, reasonKind?: string, auto: boolean}} trigger
   * @returns {Promise<{status: 'scheduled'|'dry'|'off'|'failed', output?: string}>}
   */
  async function shutdown(trigger) {
    const seconds = config.delaySeconds
    if (!config.enabled) return { status: 'off', output: '插件已关闭（config.enabled = false）' }
    if (state.pending?.status === 'pending') return { status: 'scheduled' }

    const dry = /^\s*(echo|write-output|`)/i.test(config.command)
    const run = await runCommand(config.command, seconds)
    const ok = dry ? true : run.code === 0
    const scheduledAt = Date.now()
    const entry = {
      sessionId: trigger.sessionId,
      turn: trigger.turn ?? null,
      reasonKind: trigger.reasonKind ?? null,
      auto: trigger.auto,
      seconds,
      scheduledAt,
      autoAt: scheduledAt + seconds * 1000,
      dry,
      status: ok ? 'pending' : 'failed',
      output: ok ? '' : (run.stderr || run.stdout || '命令退出码 ' + String(run.code)),
    }
    state.last = entry
    if (!ok) {
      savePrefs()
      ctx.logger.warn('auto-shutdown: 关机命令失败：%s', entry.output)
      return { status: 'failed', output: entry.output }
    }
    state.pending = entry
    ctx.logger.info('auto-shutdown: 对话任务结束，%s 秒后关机（会话 %s）', seconds, trigger.sessionId)
    const id = ++state.timerId
    state.timer = setTimeout(() => {
      if (id !== state.timerId) return
      state.timer = null
      if (state.pending === entry) {
        state.pending = null
        state.last = { ...entry, status: 'executed', executedAt: Date.now() }
        savePrefs()
      }
    }, seconds * 1000 + 1000)
    if (typeof state.timer.unref === 'function') state.timer.unref()
    savePrefs()
    return { status: dry ? 'dry' : 'scheduled' }
  }

  /**
   * 等到会话真正空下来。
   *
   * `turn/end` 是在驱动仍然收尾的时候提交的，此刻 `agent.status` 往往还是 `running`，
   * 直接看状态会把每一次关机都挡掉。`Agent.whenIdle()` 描述的正是“整条链子静下来”，
   * 排队中的后续轮次也一起等——这正是 `requireIdle` 想要的语义。
   *
   * @param {string} id - 会话 id。
   * @param {number} limitMs - 最长等待时间；超时就放弃这次判断（开关保持打开）。
   * @returns {Promise<boolean>} 是否真的空下来了。
   */
  async function waitIdle(id, limitMs) {
    const agent = liveAgent(id)
    if (!agent) return true
    if (typeof agent.whenIdle !== 'function') return !sessionBusy(id)
    let timer = null
    const timeout = new Promise((resolve) => {
      timer = setTimeout(() => resolve(false), limitMs)
      if (typeof timer.unref === 'function') timer.unref()
    })
    try {
      const settled = await Promise.race([
        agent.whenIdle().then(() => true),
        timeout,
      ])
      return settled === true && !sessionBusy(id)
    } catch {
      return false
    } finally {
      if (timer !== null) clearTimeout(timer)
    }
  }

  // ── 回合结束：唯一的触发点 ────────────────────────────────────────────────
  ctx.on('session/event', (session, event) => {
    if (event?.type !== 'turn/end') return
    const id = sessionIdOf(session)
    if (id === '') return
    const entry = state.prefs.get(id)
    if (entry?.armed !== true) return
    const reasonKind = String(event.data?.reason?.kind ?? '')
    if (!config.on.includes(reasonKind)) return
    if (state.awaiting.has(id)) return
    state.awaiting.add(id)
    void (async () => {
      try {
        if (config.requireIdle && !(await waitIdle(id, IDLE_WAIT_MS))) {
          ctx.logger.info('auto-shutdown: 会话 %s 还没空下来，等下一轮结束再判断', id)
          return
        }
        const result = await shutdown({ sessionId: id, turn: event.data?.turn, reasonKind, auto: true })
        if (result.status === 'scheduled' || result.status === 'dry') {
          // 一次承诺只管一轮：执行（或试跑）后就落闸，下一次发送要重新勾选。
          // dry 命令本身不会关机，保留开关只会让界面骗人，所以同样落闸。
          const current = state.prefs.get(id)
          if (current?.armed === true) {
            state.prefs.set(id, { ...current, armed: false, at: Date.now() })
            savePrefs()
          }
        }
        state.events += 1
      } catch (error) {
        ctx.logger.error('auto-shutdown: 处理 turn/end 失败：%s', String(error?.stack ?? error))
      } finally {
        state.awaiting.delete(id)
      }
    })()
  })

  // ── HTTP 路由（浏览器半用同源 fetch 调用）────────────────────────────────
  const register = (path, methods, handler) => {
    try {
      const dispose = ctx.connection.fetch.register({
        path,
        methods,
        requestBody: 'buffered',
        fetch: async (request) => {
          try {
            return await handler(request)
          } catch (error) {
            return json(500, { ok: false, error: String(error?.message ?? error) })
          }
        },
      })
      ctx.effect(() => () => { void dispose() }, 'dsh-auto-shutdown: route ' + path)
    } catch (error) {
      ctx.logger.warn('auto-shutdown: 注册路由 %s 失败：%s', path, String(error?.message ?? error))
    }
  }

  register('/api/dsh-auto-shutdown/state', ['GET'], async (request) => {
    const id = new URL(request.url).searchParams.get('sessionId') ?? ''
    return json(200, {
      ok: true,
      sessionId: id,
      ...preference(id, undefined),
      config: {
        enabled: config.enabled,
        delaySeconds: config.delaySeconds,
        on: config.on,
        requireIdle: config.requireIdle,
        command: config.command,
      },
      pending: state.pending,
      last: state.last,
    })
  })

  register('/api/dsh-auto-shutdown/arm', ['POST'], async (request) => {
    const body = await bodyOf(request)
    const id = typeof body.sessionId === 'string' ? body.sessionId : ''
    if (id === '') return json(400, { ok: false, error: '缺少 sessionId' })
    const armed = body.armed === true
    const value = preference(id, armed)
    ctx.logger.info('auto-shutdown: 会话 %s 的关机开关 -> %s', id, armed)
    return json(200, { ok: true, sessionId: id, ...value })
  })

  register('/api/dsh-auto-shutdown/delay', ['POST'], async (request) => {
    const body = await bodyOf(request)
    const seconds = Number(body.seconds)
    if (!Number.isInteger(seconds) || seconds < DELAY_MIN || seconds > DELAY_MAX) {
      return json(400, { ok: false, error: 'seconds 必须是 ' + DELAY_MIN + '–' + DELAY_MAX + ' 之间的整数' })
    }
    config.delaySeconds = seconds
    return json(200, { ok: true, delaySeconds: config.delaySeconds })
  })

  register('/api/dsh-auto-shutdown/cancel', ['POST'], async () => {
    const result = await cancelPending('用户取消')
    return json(200, { ok: true, ...result, pending: state.pending, last: state.last })
  })

  register('/api/dsh-auto-shutdown/test', ['POST'], async () => {
    const result = await shutdown({ sessionId: 'manual-test', auto: false })
    return json(200, { ok: result.status !== 'failed', ...result, pending: state.pending })
  })

  // ── 启动 ────────────────────────────────────────────────────────────────
  loadPrefs()
  ctx.logger.info(
    'auto-shutdown: 已就绪（%s，缓冲 %s 秒，触发结局：%s，仅最后一轮：%s）',
    config.enabled ? '允许真关机' : '仅试运行',
    config.delaySeconds,
    config.on.join('/'),
    config.requireIdle ? '是' : '否',
  )
}
