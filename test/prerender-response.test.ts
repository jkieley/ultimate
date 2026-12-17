import { request } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, it, vi } from 'vitest'
import type { WebBuildRequest } from '../server/web-build.ts'
import { fixture } from './server-fixture.ts'

vi.mock('../lib/exec.ts', async (original) => {
  const { exec } = await original<typeof import('../lib/exec.ts')>()
  return {
    exec: async (...call: Parameters<typeof exec>) => {
      const [, args] = call
      if (!args?.[0]?.endsWith('web-build.ts')) return exec(...call)
      const build = JSON.parse(args[1]) as WebBuildRequest
      await mkdir(join(build.outDir, 'assets'), { recursive: true })
      await writeFile(
        join(build.outDir, 'index.html'),
        '<html data-ultimate-activation-gated><head></head><body>Ultimate</body></html>',
      )
      await writeFile(join(build.outDir, 'assets/app.js'), 'export {}')
      await writeFile(build.resultFile, JSON.stringify({ inputs: [] }))
      return { stdout: '', stderr: '' }
    },
  }
})

it('opts in only an admitted direct loopback landing document built with the activation gate', async () => {
  const remote = 'https://preview.example.ts.net:5799'
  const { server, options } = await fixture(false, {
    access: `import { defineExtension } from '@earendil-works/pi-durable'
export default host => {
  host.access.allow({ origin: '${remote}', verify: () => ({ login: 'owner' }) })
  return defineExtension({ name: 'access' })
}`,
  })
  const navigation = {
    'sec-fetch-mode': 'navigate',
    'sec-fetch-dest': 'document',
    'sec-fetch-site': 'same-site',
    'sec-purpose': 'prefetch;prerender',
  }
  const wire = (path: string, headers: Record<string, string | undefined> = {}, method = 'GET') =>
    new Promise<{ status: number; headers: import('node:http').IncomingHttpHeaders; body: string }>(
      (resolve, reject) => {
        const req = request(
          server.url + path,
          { method, headers: { ...navigation, ...headers } },
          (response) => {
            let body = ''
            response.setEncoding('utf8')
            response.on('data', (chunk) => (body += chunk))
            response.on('end', () =>
              resolve({ status: response.statusCode!, headers: response.headers, body }),
            )
            response.on('error', reject)
          },
        )
        req.on('error', reject)
        req.end()
      },
    )
  const header = 'supports-loading-mode'
  for (const site of ['same-site', 'none']) {
    const response = await wire('/?conversation=', { 'sec-fetch-site': site })
    expect(response.status).toBe(200)
    expect(response.headers[header]).toBe('credentialed-prerender')
    expect(response.headers['cache-control']).toBe('no-cache')
    expect(response.body).toContain('data-ultimate-activation-gated')
  }
  expect(
    (await wire('/?conversation=', { host: `localhost:${server.port}` })).headers[header],
  ).toBe('credentialed-prerender')

  for (const path of [
    '/',
    '/?conversation=1',
    '/?conversation=&other=1',
    '/index.html',
    '/other',
    '/assets/app.js',
    '/api/models',
  ])
    expect((await wire(path)).headers[header]).toBeUndefined()
  for (const headers of [
    { 'sec-fetch-dest': 'iframe' },
    { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' },
    { 'sec-fetch-mode': '', 'sec-fetch-dest': '' },
  ])
    expect((await wire('/?conversation=', headers)).headers[header]).toBeUndefined()
  const head = await wire('/?conversation=', {}, 'HEAD')
  expect(head.status).toBe(200)
  expect(head.headers[header]).toBeUndefined()
  expect(head.headers['cache-control']).toBe('no-cache')
  expect(head.body).toBe('')
  expect((await wire('/?conversation=', {}, 'POST')).headers[header]).toBeUndefined()

  const proxy = await wire('/?conversation=', { 'x-forwarded-for': '127.0.0.1' })
  expect(proxy.status).toBe(403)
  expect(proxy.headers[header]).toBeUndefined()
  for (const proxyHeaders of [{}, { 'x-forwarded-for': '100.64.0.2' }]) {
    const verifiedRemote = await wire('/?conversation=', {
      host: new URL(remote).host,
      ...proxyHeaders,
    })
    expect(verifiedRemote.status).toBe(200)
    expect(verifiedRemote.headers[header]).toBeUndefined()
  }
  const api = await wire('/api/models', { 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'empty' })
  expect(api.status).toBe(403)
  expect(api.headers[header]).toBeUndefined()

  await writeFile(
    join(options.home, 'web', server.web.info().id, 'index.html'),
    '<html><head></head><body>Old cached build</body></html>',
  )
  const old = await wire('/?conversation=')
  expect(old.status).toBe(200)
  expect(old.body).toContain('Old cached build')
  expect(old.headers[header]).toBeUndefined()
})
