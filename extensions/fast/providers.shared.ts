export const FAST_PROVIDERS = ['openai-codex', 'openai'] as const

export const fastProvider = (model: string) =>
  FAST_PROVIDERS.some((provider) => model.startsWith(`${provider}/`))

export function requestTier(
  model: string,
  scoped: boolean,
  saved?: { global: boolean; ultraFast: boolean; listed: () => boolean },
): 'standard' | 'fast' | 'ultra-fast' {
  if (!fastProvider(model)) return 'standard'
  if (model.startsWith('openai-codex/') && saved?.ultraFast) return 'ultra-fast'
  return scoped || saved?.global || saved?.listed() ? 'fast' : 'standard'
}
