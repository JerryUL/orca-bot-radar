// Checks the worker's handlers on paths that never reach the Orca CLI.
import assert from 'node:assert/strict'
import { mockHost, mountWorker, test } from 'orca/testing'
import * as worker from './worker'

test('refuses an answer with no reply or a bad item number', async () => {
  const w = await mountWorker(worker)
  assert.deepEqual(await w.request('item.answer', { itemNumber: 0, eventId: 'e1', answers: [{ question: 'q', reply: 'r' }] }), {
    ok: false,
    code: 'badItem',
    error: 'bad item number'
  })
  const empty = await w.request('item.answer', { itemNumber: 5, eventId: 'e1', answers: [{ question: 'q', reply: '  \u0007 ' }] })
  assert.equal(empty.code, 'empty')
})

test('refuses to open a chat with a malformed id', async () => {
  const w = await mountWorker(worker)
  assert.deepEqual(await w.request('chat.open', { bot: 'x', chatId: 'not an id; rm -rf' }), { ok: false, error: 'bad input' })
  assert.deepEqual(await w.request('chat.open', { bot: '', chatId: '0123abcd-0000' }), { ok: false, error: 'bad input' })
})

test('drops storage keys earlier versions left behind', async () => {
  const host = mockHost({ storage: { seeded: { folders: [] }, keepWas: true, pinPanel: false, chatLimit: 5 } })
  await mountWorker(worker, { host })
  await new Promise((done) => setTimeout(done, 20))
  assert.deepEqual(host.data().storage, { chatLimit: 5 })
})
