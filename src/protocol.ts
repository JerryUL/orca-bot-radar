// The contract between the panel (panel/index.html) and the worker (src/worker.ts).
export {}

export type ChatState = 'running' | 'needs-you' | 'idle'

/** One question on an item, with the quick replies the bot offered. */
export interface Decision {
  question: string
  options: { label: string; recommended: boolean }[]
}

/** An item waiting on the owner. An answer is tied to `eventId`, the question asked now. */
export interface Question {
  itemNumber: number
  eventId: string
  itemTitle: string
  decisions: Decision[]
}

export interface ChatRow {
  id: string
  /** 'Home' for the Home Chat; empty when the chat has no title. */
  title: string
  home: boolean
  lastActivityAt: number | null
  state: ChatState
  /** The chat's own agent is replying right now. */
  replying: boolean
  /** Workers running for this chat, its own worker chats included. */
  workers: number
  needsYou: number
  questions: Question[]
}

export interface BotRow {
  id: string
  name: string
  paused: boolean
  /** The busiest state among its chats. */
  state: ChatState
  workers: number
  needsYou: number
  lastActivityAt: number | null
  /** Home first, then busiest first, then most recent first. */
  chats: ChatRow[]
}

export interface Board {
  at: number
  bots: BotRow[]
  /** Sources that could not be read; the board is shown without them. */
  errors: string[]
}

export interface Answer {
  question: string
  reply: string
}

export interface Result {
  ok: boolean
  /** For the panel's own wording: badItem, empty, stale or replaced. */
  code?: string
  error?: string
}

declare module 'orca' {
  interface PluginRequests {
    'board.get': { output: Board }
    'item.answer': {
      input: { itemNumber: number; eventId: string; answers: Answer[]; lang?: 'zh' | 'en' }
      output: Result
    }
    'chat.open': { input: { bot: string; chatId: string }; output: Result }
  }
}
