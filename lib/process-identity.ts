import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isMissing } from './errors.shared.ts'

export function identify(pid: number): string | undefined {
  if (process.platform === 'darwin') {
    try {
      return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8' }).trim()
    } catch {
      return undefined
    }
  }
  let stat: string
  try {
    stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
  } catch (error) {
    if (isMissing(error)) return undefined
    throw error
  }
  const fieldsAfterProcessName = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
  const startTimeFieldAfterProcessName = 19
  const startTicksSinceBoot = fieldsAfterProcessName[startTimeFieldAfterProcessName]
  const bootId = readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim()
  return `${bootId}:${startTicksSinceBoot}`
}
