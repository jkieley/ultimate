import type { ModelRuntime } from '@earendil-works/pi-coding-agent'
import { readSettings, userSettingsPath } from '../../lib/settings.ts'

export const FIREWORKS = 'fireworks'
const ORIGIN = 'https://api.fireworks.ai'

type Result = { at: number; spentUsd: number } | { error: string; discard?: true }
type Runtime = Pick<ModelRuntime, 'getProvider' | 'getAuth'>

export async function fireworksBudget(userHome: string) {
  const { limits } = await readSettings(userSettingsPath(userHome))
  const budget =
    limits && typeof limits === 'object' && !Array.isArray(limits)
      ? limits.fireworksBudgetUsd
      : undefined
  return typeof budget === 'number' && Number.isFinite(budget) && budget > 0 ? budget : undefined
}

export async function fetchFireworks(
  runtime: Runtime,
  request: typeof fetch = fetch,
): Promise<Result> {
  const signal = AbortSignal.timeout(15_000)
  const base = runtime.getProvider(FIREWORKS)?.baseUrl
  if (!base || URL.parse(base)?.origin !== ORIGIN)
    return { error: 'Use the official Fireworks API to read spend', discard: true }
  let auth
  try {
    auth = (await runtime.getAuth(FIREWORKS, { signal }))?.auth
  } catch {
    return { error: 'Fireworks login unavailable', discard: true }
  }
  if (!auth?.apiKey) return { error: 'Sign in to Fireworks to read spend', discard: true }
  if (auth.baseUrl && URL.parse(auth.baseUrl)?.origin !== ORIGIN)
    return { error: 'Use the official Fireworks API to read spend', discard: true }

  const read = (path: string) =>
    request(`${ORIGIN}${path}`, {
      method: 'GET',
      headers: { authorization: `Bearer ${auth.apiKey}` },
      redirect: 'error',
      signal,
    })
  try {
    const list = await read('/v1/accounts?pageSize=10')
    if (list.status === 401 || list.status === 403)
      return {
        error: `The Fireworks key cannot list accounts (HTTP ${list.status})`,
        discard: true,
      }
    if (!list.ok) return { error: `Could not list Fireworks accounts (HTTP ${list.status})` }
    const data = (await list.json()) as { accounts?: unknown; nextPageToken?: unknown } | null
    const accounts = data?.accounts
    const name: unknown =
      Array.isArray(accounts) && accounts.length === 1 ? accounts[0]?.name : undefined
    if (
      (data?.nextPageToken !== undefined && data.nextPageToken !== '') ||
      typeof name !== 'string' ||
      !/^accounts\/[a-zA-Z0-9_-]+$/.test(name)
    )
      return { error: 'The Fireworks login must identify exactly one account', discard: true }
    const quota = await read(`/v1/${name}/quotas/monthly-spend-usd`)
    if (quota.status === 401 || quota.status === 403)
      return {
        error: `The Fireworks key cannot read monthly spend (HTTP ${quota.status})`,
        discard: true,
      }
    if (!quota.ok) return { error: `Could not read monthly spend (HTTP ${quota.status})` }
    const body = (await quota.json()) as { usage?: unknown; updateTime?: unknown } | null
    const spentUsd = body?.usage
    const at = typeof body?.updateTime === 'string' ? Date.parse(body.updateTime) : NaN
    if (
      typeof spentUsd !== 'number' ||
      !Number.isFinite(spentUsd) ||
      spentUsd < 0 ||
      !Number.isFinite(at)
    )
      return { error: 'Fireworks did not report monthly spend and its update time' }
    return { at, spentUsd }
  } catch {
    return { error: 'Fireworks usage request failed' }
  }
}
