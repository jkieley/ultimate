import { spawn } from 'node:child_process'
import { mkdir, symlink } from 'node:fs/promises'
import { once } from 'node:events'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { readSettings, userSettingsPath } from '../../lib/settings.ts'
import { temp } from '../helpers.ts'

it('keeps edits from two processes writing through different settings paths', async () => {
  const home = await temp()
  const settings = userSettingsPath(home)
  const alias = join(home, 'settings-alias.json')
  await mkdir(join(home, '.ultimate'))
  await symlink(settings, alias)
  const writer = (path: string, key: string) => {
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { updateSettings } from ${JSON.stringify(new URL('../../lib/settings.ts', import.meta.url).href)};
        await Promise.all(Array.from({ length: 8 }, (_, i) =>
          updateSettings(process.argv[1], settings => { settings[process.argv[2] + i] = true })))`,
        path,
        key,
      ],
      { stdio: 'inherit' },
    )
    return once(child, 'exit')
  }
  const results = await Promise.all([writer(settings, 'first'), writer(alias, 'second')])
  expect(results.map(([code]) => code)).toEqual([0, 0])
  const saved = await readSettings(settings)
  expect(saved).toEqual(
    Object.fromEntries(
      ['first', 'second'].flatMap((key) => Array.from({ length: 8 }, (_, i) => [key + i, true])),
    ),
  )
})
