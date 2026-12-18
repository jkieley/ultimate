import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { ROOT_CONVERSATION_ID as root } from '@earendil-works/pi-durable'
import { expect, it, vi } from 'vitest'
import { postAction } from '../../../lib/remote.ts'
import { context } from '../../../server/harness.ts'
import { fauxServer, temp, until } from '../../../test/helpers.ts'
import { InstalledOpen } from '../installed.ts'

it('hands a valid local Inbox link to one matching claimant, not a stale or abandoned one', async () => {
  const home = await temp()
  const projectRoot = join(home, 'project')
  await mkdir(projectRoot)
  const server = await fauxServer({
    ultimateRoot: resolve('.'),
    home: join(home, 'state'),
    projectRoot,
    userHome: home,
  })
  try {
    const target = { url: server.url, label: 'Inbox' }
    const origin = server.url.replace('127.0.0.1', 'ultimate.localhost')
    const args = { projectRoot, origin, key: 'message:15' }
    const open = (input = args, signal?: AbortSignal) =>
      postAction(target, 'inbox', 'open-installed', input, signal)
    const claim = (nonce: string, claimingOrigin = origin) =>
      postAction(target, 'inbox', 'claim-installed', { nonce, origin: claimingOrigin })
    const current = async () =>
      (await server.harness.snapshot(InstalledOpen, root, context))?.request
    const next = async () => {
      let request: Awaited<ReturnType<typeof current>>
      await until(async () => Boolean((request = await current())))
      return request!
    }

    for (const invalid of [
      { ...args, projectRoot: join(home, 'other') },
      { ...args, origin: 'http://example.test:' + new URL(origin).port },
      { ...args, origin: 'http://localhost' },
      { ...args, origin: `${origin}/other` },
      { ...args, key: 'https://example.test' },
    ])
      expect(await open(invalid)).toEqual({ opened: false })
    expect(await current()).toBeUndefined()

    const waiting = open()
    const request = await next()
    expect(request).toMatchObject({ key: args.key, origin })
    expect(await claim(request.nonce, server.url)).toBe(false)
    expect(await claim('not-the-request')).toBe(false)
    const claims = await Promise.all([claim(request.nonce), claim(request.nonce)])
    expect(claims.filter(Boolean)).toHaveLength(1)
    expect(await waiting).toEqual({ opened: true })
    expect(await current()).toBeUndefined()

    const stopped = new AbortController()
    const abandoned = open(args, stopped.signal)
    const expiring = await next()
    const clock = vi.spyOn(Date, 'now').mockReturnValue(expiring.expiresAt)
    try {
      expect(await claim(expiring.nonce)).toBe(false)
    } finally {
      clock.mockRestore()
    }
    stopped.abort()
    await expect(abandoned).rejects.toThrow('AbortError')
    await until(async () => (await current()) === undefined)
    expect(await claim(expiring.nonce)).toBe(false)
  } finally {
    await server.close()
  }
})
