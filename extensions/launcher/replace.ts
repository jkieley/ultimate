import { detachedDriver } from './driver.ts'
import type { InstanceRestartOptions } from './api.ts'

try {
  const options = JSON.parse(process.argv[2]) as InstanceRestartOptions
  await detachedDriver.stop(options)
  await detachedDriver.start(options)
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
}
