import { createContext, createMemo, useContext } from 'solid-js'
import {
  api,
  ROOT,
  useAction,
  cn,
  useAgent,
  useConversation,
  useConversationId,
  useDoc,
  useModels,
  useSystem,
  writingAs,
} from '@/sdk/solid'
import type { ConversationId } from '@earendil-works/pi-durable'
import { familyColor } from '../../lib/families.shared.ts'
import { familyOf, thinkingOf } from './family-state.web.ts'
import { FamiliesAction, FamilyDoc } from './refs.ts'
import type { FamilyView } from './refs.ts'
import { notePick, thinkingDialog } from './state.web.ts'
import type { ModelPick, ModelRef, PickerTarget, ThinkingLevel } from './state.web.ts'

export function useFamilyRead() {
  const system = useSystem()
  return useAction(FamiliesAction, null, {
    conversation: ROOT,
    on: () => [system()?.configuration?.settings, system()?.configuration?.agents],
  })
}

export const useFamilies = () => useFamilyRead().data

export function FamilyDot(props: { color: string | undefined; class?: string }) {
  return (
    <span
      aria-hidden="true"
      class={cn('inline-block size-2 shrink-0 rounded-full', props.class)}
      style={{ 'background-color': familyColor(props.color) }}
    />
  )
}

export async function selectModel(
  model: ModelRef,
  id: ConversationId | undefined,
  source: string,
  family: FamilyView | null = null,
) {
  const level = family && thinkingOf(family)
  await writingAs(source, () =>
    api.configure(
      {
        model,
        ...(level ? { thinkingLevel: level } : {}),
        ...(family ? { family: family.name } : {}),
      },
      id,
    ),
  )
  notePick()
}

export function useConversationFamily() {
  const current = conversationModel()
  const families = useFamilies()
  return createMemo(() => familyOf(families(), current.recorded()))
}

export const PickContext = createContext<ModelPick | null>(null)

export function useCurrentModel() {
  const pick = useContext(PickContext)
  return pick ? pickedModel(pick) : conversationModel()
}

function useCatalogModel(ref: () => ModelRef | undefined) {
  const models = useModels()
  return createMemo(() =>
    models()?.models.find(
      (candidate) => candidate.provider === ref()?.provider && candidate.id === ref()?.modelId,
    ),
  )
}

function conversationModel() {
  const id = useConversationId()
  const agent = useAgent()
  const conversation = useConversation()
  const recorded = useDoc(FamilyDoc)
  const ref = () => agent().model
  return {
    label: 'Model and thinking',
    dialog: () => (id() === undefined ? undefined : thinkingDialog(id())),
    target: (): PickerTarget => id(),
    ref,
    model: useCatalogModel(ref),
    thinking: () => agent().thinkingLevel,
    recorded: () => recorded()?.name,
    loading: () => conversation().loading || recorded() === undefined,
    select: (model: ModelRef, source: string, family: FamilyView | null = null) =>
      selectModel(model, id(), source, family),
    setThinking: (level: ThinkingLevel): Promise<unknown> =>
      api.configure({ thinkingLevel: level }, id()),
    byId: true,
    cycles: true,
  }
}

function pickedModel(pick: ModelPick) {
  return {
    label: `${pick.name} model`,
    dialog: () => thinkingDialog(pick.name),
    target: (): PickerTarget => pick,
    ref: pick.ref,
    model: useCatalogModel(pick.ref),
    thinking: pick.thinking,
    recorded: pick.family,
    loading: () => pick.ref() === undefined,
    select: (_model: ModelRef, source: string, family: FamilyView | null = null) =>
      family
        ? writingAs(source, () => pick.pickFamily(family.name))
        : Promise.reject(new Error(`${pick.name} runs on a family: pick one`)),
    setThinking: undefined,
    byId: false,
    cycles: false,
  }
}
