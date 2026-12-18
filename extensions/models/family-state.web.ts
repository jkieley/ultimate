import type { FamiliesView, FamilyView } from './refs.ts'

export const runsOn = (family: FamilyView) => family.model ?? family.follows
export const thinkingOf = (family: FamilyView) =>
  family.thinking ?? (family.model ? undefined : family.followsThinking)

export const familyOf = (families: FamiliesView | undefined, recorded: string | null | undefined) =>
  families?.families.find((item) => item.name === recorded)

export const modelIdOf = (ref: string) => ref.slice(ref.indexOf('/') + 1)
