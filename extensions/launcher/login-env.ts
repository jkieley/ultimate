import { userInfo } from 'node:os'
import { exec } from '../../lib/exec.ts'
import { meansNone } from '../../lib/errors.shared.ts'

const marker = '\0ultimate-env\0'
const basics = [
  'HOME',
  'USER',
  'LOGNAME',
  'SHELL',
  'TMPDIR',
  'LANG',
  'TERM',
  'SSH_AUTH_SOCK',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
]

export async function loginEnv(shell = userInfo().shell || '/bin/sh') {
  const own = Object.entries(process.env)
  const result = await exec(
    shell,
    ['-lic', `printf '\\0ultimate-env\\0'; /usr/bin/env -0; printf '\\0ultimate-env\\0'`],
    {
      cwd: process.env.HOME,
      env: Object.fromEntries(own.filter(([key]) => basics.includes(key))),
      timeout: 10_000,
      maxBuffer: 8 * 1024 * 1024,
    },
  ).catch(meansNone)
  const listed = result?.stdout.split(marker)[1]
  if (!listed)
    throw new Error(
      `Could not read a fresh environment from ${shell}, so nothing was stopped; check that a new terminal opens without errors, then restart again`,
    )
  const fresh = Object.fromEntries(
    listed
      .split('\0')
      .filter(Boolean)
      .map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]),
  )
  const paths = `${fresh.PATH ?? ''}:${process.env.PATH ?? ''}`.split(':').filter(Boolean)
  return {
    ...Object.fromEntries(own.filter(([key]) => key.startsWith('ULTIMATE_'))),
    ...fresh,
    PATH: [...new Set(paths)].join(':'),
  } as Record<string, string>
}
