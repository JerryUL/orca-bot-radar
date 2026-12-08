// Bot 雷达's worker. It reads bots, chats, items, workers and agents through the local `orca`
// CLI and answers the panel. It writes in one place only: an answer the owner gives in the
// panel, sent as mail to the chat that owns the item. Opening a chat only shows it.
import type { OrcaWorkerApi } from 'orca/worker'
import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import type { Answer, Board, BotRow, ChatRow, ChatState, Question, Result } from './protocol'

type Json = any

// ---------------------------------------------------------------------------------------------
// The Orca CLI

const APP_CLI = '/Applications/Orca.app/Contents/Resources/bin/orca'
const CLI = existsSync(APP_CLI) ? APP_CLI : 'orca'

// A clean environment, so no chat or session identity leaks into the calls.
const ENV = {
  HOME: process.env.HOME ?? '',
  PATH: '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin',
  LANG: 'en_US.UTF-8'
}

/** Runs `orca <args> --json` (arguments as an array, never a shell line) and returns `result`. */
function run(args: string[]): Promise<Json> {
  const name = args.slice(0, 2).join(' ')
  return new Promise((resolve, reject) => {
    execFile(
      CLI,
      [...args, '--json'],
      { env: ENV, timeout: 15000, maxBuffer: 32 * 1024 * 1024, cwd: ENV.HOME || '/' },
      (error, stdout) => {
        let parsed: Json
        try {
          parsed = JSON.parse(String(stdout))
        } catch {
          reject(new Error(`${name}: ${error?.message ?? 'bad output'}`))
          return
        }
        if (parsed?.ok === false) {
          reject(new Error(`${name}: ${parsed.error?.message ?? 'failed'}`))
          return
        }
        resolve(parsed.result ?? parsed)
      }
    )
  })
}

/** Every page of a listing, up to `maxPages`. */
async function allPages(
  args: string[],
  key: string,
  next: (r: Json) => string | undefined,
  maxPages: number
): Promise<Json[]> {
  const out: Json[] = []
  let cursor: string | undefined
  for (let page = 0; page < maxPages; page++) {
    const r = await run(cursor ? [...args, '--cursor', cursor] : args)
    out.push(...(r[key] ?? []))
    cursor = next(r)
    if (!cursor) break
  }
  return out
}

const listItems = (bot: string) =>
  allPages(['bot', 'item', 'list', '--bot', bot, '--limit', '100'], 'items', (r) => r.nextCursor ?? r.page?.nextCursor, 10)

const listWorkers = () =>
  allPages(
    ['orchestration', 'worker-list', '--limit', '100', '--full'],
    'workers',
    (r) => (r.page?.hasMore ? r.page.nextCursor : undefined),
    5
  )

// ---------------------------------------------------------------------------------------------
// Building the board

const SETTLED = new Set(['succeeded', 'failed', 'stopped', 'cancelled', 'canceled', 'abandoned'])
const RANK: Record<ChatState, number> = { idle: 0, 'needs-you': 1, running: 2 }
const SESSION_RE =
  /structured(?:-agent-session-|:)([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/gi

interface BotData {
  bot: Json
  chats: Json[]
  items: Json[]
  home: string | undefined
  open: Set<string>
}

/** The open chat an item belongs to; an item of a closed chat counts under Home. */
function ownerChat(item: Json, b: BotData): string | undefined {
  const id = item.chat?.id
  return id && b.open.has(id) ? id : b.home
}

function questionsOf(item: Json): Question[] {
  const q = item.question
  if (!q || !Array.isArray(q.decisions) || !q.decisions.length) return []
  return [
    {
      itemNumber: item.number,
      eventId: String(q.eventId ?? ''),
      itemTitle: String(item.title ?? ''),
      decisions: q.decisions.map((d: Json) => ({
        question: String(d.question ?? ''),
        options: (d.replies ?? []).map((r: Json) => ({ label: String(r.label ?? ''), recommended: !!r.recommended }))
      }))
    }
  ]
}

/** What the worker records say: which dispatches run now, each one's run, and its chat session. */
function readWorkers(workers: Json[]) {
  const live = new Set<string>()
  const runOf = new Map<string, string>()
  const bySession = new Map<string, string>() // chat session id -> dispatch id
  for (const w of workers) {
    const id = w.dispatchId
    if (!id) continue
    const runId = w.runId ?? w.projection?.runId
    if (runId) runOf.set(id, runId)
    const verdict = w.projection?.liveness?.verdict
    const state = w.workerState ?? w.projection?.stage?.worker
    const terminal = w.terminalState ?? w.projection?.resource?.state
    if (verdict === 'live' && terminal === 'active' && !SETTLED.has(state)) live.add(id)
    // A worker started from a bot's home runs as a chat of that bot. Its session id sits in the
    // dispatch's own records, which is more reliable than reading the chat's first message.
    const text = JSON.stringify({ r: w.resource, h: w.agentTerminalHandle, p: w.processIncarnation })
    for (const m of text.matchAll(SESSION_RE)) bySession.set(m[1].toLowerCase(), id)
  }
  return { live, runOf, bySession }
}

async function buildBoard(): Promise<Board> {
  const errors: string[] = []
  const soft = <T>(p: Promise<T>, fallback: T): Promise<T> =>
    p.catch((e: Error) => {
      errors.push(e.message)
      return fallback
    })

  const [botList, agentList, workerList] = await Promise.all([
    run(['bot', 'list']),
    soft(run(['agent', 'list']), { agents: [] }),
    soft(listWorkers(), [] as Json[])
  ])

  const agentState = new Map<string, string>()
  for (const a of agentList.agents ?? []) if (a.orcaSessionId) agentState.set(a.orcaSessionId, a.state)

  const { live, runOf, bySession } = readWorkers(workerList)

  const data: BotData[] = await Promise.all(
    (botList.bots ?? []).map(async (bot: Json) => {
      const [chats, items] = await Promise.all([
        soft(run(['bot', 'chats', '--bot', bot.name]), { chats: [] }),
        soft(listItems(bot.name), [] as Json[])
      ])
      const list: Json[] = chats.chats ?? []
      return { bot, chats: list, items, home: list.find((c) => c.home)?.id, open: new Set(list.map((c) => c.id)) }
    })
  )

  // Where each dispatch belongs: the chat of the item that links it, else the chat that owns
  // another dispatch of its run. Worker chats are not shown; they count under their parent.
  const dispatchChat = new Map<string, string>()
  const runChat = new Map<string, string>()
  const chatBot = new Map<string, string>()
  const homeOf = new Map<string, string>()
  const workerChat = new Map<string, string>() // worker chat id -> its dispatch id
  for (const b of data) {
    if (b.home) homeOf.set(b.bot.id, b.home)
    for (const c of b.chats) {
      chatBot.set(c.id, b.bot.id)
      const d = bySession.get(String(c.id).toLowerCase())
      if (d && !c.home) workerChat.set(c.id, d)
    }
    for (const it of b.items) {
      const chat = ownerChat(it, b)
      if (!chat) continue
      for (const l of it.links ?? []) {
        if (l.kind !== 'dispatch' || !l.ref) continue
        dispatchChat.set(l.ref, chat)
        const r = runOf.get(l.ref)
        if (r && !runChat.has(r)) runChat.set(r, chat)
      }
    }
  }
  const directChat = (id: string) => dispatchChat.get(id) ?? runChat.get(runOf.get(id) ?? '')
  const homeOfChat = (chat: string) => homeOf.get(chatBot.get(chat) ?? '')

  /** The shown chat a dispatch counts under, following worker chats up to their parent. */
  function placeDispatch(id: string, bot?: string): string | undefined {
    let chat = directChat(id)
    const seen = new Set<string>()
    while (chat && workerChat.has(chat)) {
      if (seen.has(chat)) return homeOfChat(chat)
      seen.add(chat)
      chat = directChat(workerChat.get(chat)!) ?? homeOfChat(chat)
    }
    return chat ?? (bot ? homeOf.get(bot) : undefined)
  }

  const workersByChat = new Map<string, number>()
  const counted = new Set<string>()
  const count = (chat: string | undefined, id: string) => {
    if (!chat || counted.has(id)) return
    counted.add(id)
    workersByChat.set(chat, (workersByChat.get(chat) ?? 0) + 1)
  }
  for (const [chat, id] of workerChat) {
    if (live.has(id) || agentState.get(chat) === 'working') count(placeDispatch(id, chatBot.get(chat)), id)
  }
  for (const id of live) count(placeDispatch(id), id)

  const bots: BotRow[] = data.map((b) => {
    const needs = new Map<string, Json[]>()
    for (const it of b.items) {
      if (it.status !== 'needs_you') continue
      let chat = ownerChat(it, b)
      if (chat && workerChat.has(chat)) chat = placeDispatch(workerChat.get(chat)!, b.bot.id)
      if (chat) needs.set(chat, [...(needs.get(chat) ?? []), it])
    }

    const chats: ChatRow[] = b.chats
      .filter((c) => !workerChat.has(c.id))
      .map((c) => {
        const s = agentState.get(c.id)
        const replying = s === 'working'
        const workers = workersByChat.get(c.id) ?? 0
        const waiting = needs.get(c.id) ?? []
        const needsYou = waiting.length + (s === 'blocked' || s === 'waiting' ? 1 : 0)
        const state: ChatState = replying || workers > 0 ? 'running' : needsYou > 0 ? 'needs-you' : 'idle'
        return {
          id: c.id,
          title: c.home ? 'Home' : String(c.title ?? '').trim(),
          home: !!c.home,
          lastActivityAt: typeof c.lastActivityAt === 'number' ? c.lastActivityAt : null,
          state,
          replying,
          workers,
          needsYou,
          questions: waiting.flatMap(questionsOf)
        }
      })
      .sort(
        (x, y) =>
          Number(y.home) - Number(x.home) ||
          RANK[y.state] - RANK[x.state] ||
          (y.lastActivityAt ?? 0) - (x.lastActivityAt ?? 0)
      )

    const times = chats.map((c) => c.lastActivityAt ?? 0).filter(Boolean)
    return {
      id: b.bot.id,
      name: b.bot.name,
      paused: !!b.bot.paused,
      state: chats.reduce<ChatState>((best, c) => (RANK[c.state] > RANK[best] ? c.state : best), 'idle'),
      workers: chats.reduce((n, c) => n + c.workers, 0),
      needsYou: chats.reduce((n, c) => n + c.needsYou, 0),
      lastActivityAt: times.length ? Math.max(...times) : null,
      chats
    }
  })

  return { at: Date.now(), bots, errors }
}

// ---------------------------------------------------------------------------------------------
// Answering an item's question

const clean = (t: unknown) =>
  String(t ?? '')
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '')
    .trim()

function answerMail(number: number, title: string, answers: Answer[], zh: boolean) {
  const lines = zh
    ? [
        `主人在 Bot 雷达里回答了事项 ${number}「${title}」：`,
        '',
        ...answers.flatMap((a) => [`- ${a.question}`, `  回答：${a.reply}`]),
        '',
        '请按回答继续，并把回答记到这个事项上。'
      ]
    : [
        `Your owner answered item ${number} "${title}" in Bot Radar:`,
        '',
        ...answers.flatMap((a) => [`- ${a.question}`, `  Answer: ${a.reply}`]),
        '',
        'Carry on accordingly and record the answer on this item.'
      ]
  return {
    subject: zh ? `主人对事项 ${number} 的回答` : `Your owner's answer to item ${number}`,
    body: lines.join('\n')
  }
}

/**
 * No command answers a question as the owner, so the answer goes as Orca's own mail to the chat
 * that owns the item (as the Bot Inbox plugin does); that bot reads it and records it. The item
 * is read again first, so an answer never lands on a question already settled or replaced.
 */
async function answerItem(input: Json): Promise<Result> {
  const number = Number(input?.itemNumber)
  const eventId = String(input?.eventId ?? '')
  const answers: Answer[] = (Array.isArray(input?.answers) ? input.answers : [])
    .map((a: Json) => ({ question: clean(a?.question), reply: clean(a?.reply).slice(0, 1000) }))
    .filter((a: Answer) => a.reply)
  if (!Number.isInteger(number) || number <= 0) return { ok: false, code: 'badItem', error: 'bad item number' }
  if (!answers.length) return { ok: false, code: 'empty', error: 'no answer' }

  try {
    const { item } = await run(['bot', 'item', 'show', String(number)])
    const bot = item?.owner?.name
    if (item?.status !== 'needs_you' || typeof bot !== 'string') {
      return { ok: false, code: 'stale', error: 'no longer needs an answer' }
    }
    if (eventId && item.question?.eventId && item.question.eventId !== eventId) {
      return { ok: false, code: 'replaced', error: 'the question changed' }
    }
    const mail = answerMail(number, String(item.title ?? ''), answers, input?.lang !== 'en')
    await run([
      'orchestration', 'send',
      '--from', 'plugin:bot-board',
      '--to', `bot:${bot}`,
      '--type', 'status',
      '--item', String(number),
      '--subject', mail.subject,
      '--body', mail.body
    ])
    return { ok: true }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

// ---------------------------------------------------------------------------------------------

async function openChat(input: Json): Promise<Result> {
  const bot = String(input?.bot ?? '')
  const chatId = String(input?.chatId ?? '')
  if (!bot || !/^[0-9a-f-]{8,}$/i.test(chatId)) return { ok: false, error: 'bad input' }
  try {
    await run(['bot', 'chats', 'open', chatId, '--bot', bot, '--focus'])
    return { ok: true }
  } catch (e) {
    return { ok: false, error: (e as Error).message }
  }
}

/** Keys earlier versions kept in storage and no longer use. */
const OLD_KEYS = ['seeded', 'keepWas', 'pinPanel']

export default function activate(orca: OrcaWorkerApi): void {
  for (const key of OLD_KEYS) void orca.storage.delete(key).catch(() => {})

  // Several open panels share one read in flight.
  let inflight: Promise<Board> | null = null
  orca.panels.handle('board.get', () => {
    inflight ??= buildBoard().finally(() => {
      inflight = null
    })
    return inflight
  })
  orca.panels.handle('item.answer', answerItem)
  orca.panels.handle('chat.open', openChat)
}
