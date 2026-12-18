import { expect, it } from 'vitest'
import type { RunningProject } from '../refs.ts'
import { projectFrameMessage, projectFramePath, residentOrigin } from '../resident.web.ts'

const current: RunningProject = { name: 'app', url: 'http://127.0.0.1:4747', current: true }
const peer: RunningProject = { name: 'peer', url: 'http://127.0.0.1:4750', current: false }
const loopback = { protocol: 'http:', hostname: 'app.localhost' }

it('keeps both project origins on the canonical hostname of the page, including the current one', () => {
  for (const hostname of ['app.localhost', 'localhost', '127.0.0.1']) {
    const page = { ...loopback, hostname }
    expect(residentOrigin(current, page)).toBe(`http://${hostname}:4747`)
    expect(residentOrigin(peer, page)).toBe(`http://${hostname}:4750`)
  }
  expect(residentOrigin({ ...peer, url: 'http://127.0.0.1:80' }, loopback)).toBe(
    'http://app.localhost',
  )
})

it('does not embed remote or offline rows, or use a page outside canonical HTTP loopback', () => {
  expect(residentOrigin({ ...peer, machine: 'another-machine' }, loopback)).toBeUndefined()
  expect(residentOrigin({ ...peer, offline: true }, loopback)).toBeUndefined()
  expect(residentOrigin(peer, { ...loopback, protocol: 'https:' })).toBeUndefined()
  for (const hostname of [
    'app.localhost.example',
    'node.tail.example',
    '[::1]',
    'APP.localhost',
    'user@app.localhost',
    'foreign.example/path.localhost',
  ]) {
    expect(
      residentOrigin({ ...peer, tailnetPort: 8443 }, { ...loopback, hostname }),
    ).toBeUndefined()
  }
})

it('uses only raw canonical registry URLs with a valid explicit port', () => {
  for (const url of [
    'https://127.0.0.1:4750',
    'http://localhost:4750',
    'http://other.localhost:4750',
    'http://127.1:4750',
    'http://127.0.0.1@foreign.example:4750',
    'http://user:secret@127.0.0.1:4750',
    'http://127.0.0.1:4750/',
    'http://127.0.0.1:4750?conversation=1',
    'http://127.0.0.1:4750\n',
    'http://127.0.0.1',
    'http://127.0.0.1:04750',
    'http://127.0.0.1:0',
    'http://127.0.0.1:65536',
  ]) {
    expect(residentOrigin({ ...peer, url }, loopback)).toBeUndefined()
  }
})

it('parses project packets without accepting unrelated or forged payloads', () => {
  for (const packet of [
    { projectView: 'ready' },
    { projectView: 'active', active: false },
    { projectView: 'switch', url: peer.url },
    { projectView: 'switch', url: 'https://node.tail.example:443' },
    { projectView: 'title', title: 'A'.repeat(512) },
  ]) {
    expect(projectFrameMessage(packet)).toEqual(packet)
  }

  for (const packet of [
    null,
    '{"projectView":"ready"}',
    Object.assign([], { projectView: 'ready' }),
    Object.create({ projectView: 'ready' }),
    { type: 'ready' },
    { projectView: 'other' },
    { projectView: 'ready', url: peer.url },
    { projectView: 'active', active: 'false' },
    { projectView: 'switch', url: 4750 },
    { projectView: 'switch', url: 'javascript:alert(1)' },
    { projectView: 'switch', url: '//node.tail.example:443' },
    { projectView: 'switch', url: 'https://user@node.tail.example:443' },
    { projectView: 'switch', url: 'https://node.tail.example:443\n' },
    { projectView: 'switch', url: 'https://node.tail.example:65536' },
    { projectView: 'switch', url: 'https://node.tail.example/a/..' },
    { projectView: 'switch', url: `${peer.url}/?conversation=1` },
    { projectView: 'title', title: '' },
    { projectView: 'title', title: 'A'.repeat(513) },
  ]) {
    expect(projectFrameMessage(packet)).toBeUndefined()
  }
})

it('restores only same-origin root links with an optional query and fragment', () => {
  for (const path of ['/', '/?conversation=', '/?conversation=42#message-7', '/#message-7']) {
    expect(projectFramePath(path)).toBe(path)
  }
  for (const path of [
    '',
    '?conversation=42',
    '/api/status',
    '//foreign.example/?conversation=42',
    'http://user:secret@127.0.0.1:4750/?conversation=42',
    '/user:secret@foreign.example/?conversation=42',
    '/./?conversation=42',
    '/%2e%2e/?conversation=42',
    '/%2f%2fforeign.example',
    '/\\foreign.example',
    '/\t/foreign.example',
    '/?conversation=42\n',
    '/?conversation=42#\u007f',
  ]) {
    expect(projectFramePath(path)).toBeUndefined()
  }
})
