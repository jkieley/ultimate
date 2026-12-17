import { render } from '@solidjs/web'
import { App } from './app/App.solid.tsx'
import { PageBoundary } from './app/page-failure.solid.tsx'
import { loadExtensions } from './extensions.ts'
import { bundle, store, uiAgent } from './sdk/client.ts'

const navigation = performance.getEntriesByType('navigation')[0] as
  | (PerformanceNavigationTiming & { activationStart?: number })
  | undefined

function startExtensions() {
  if (!navigation?.activationStart) {
    void loadExtensions()
    return
  }
  const stop = store.subscribe(() => {
    const current = store.getState().system?.web.id
    if (!current) return
    stop()
    if (current === bundle) void loadExtensions()
  })
}

startExtensions()

store.start()
addEventListener('pagehide', (event) => {
  if (event.persisted) store.stop()
})
addEventListener('pageshow', (event) => {
  if (event.persisted) store.start()
})
addEventListener('online', store.checkStream)
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') store.checkStream()
})
uiAgent.bridge()
function preventDroppedFileNavigation(event: DragEvent) {
  if (event.dataTransfer?.types.includes('Files')) event.preventDefault()
}
for (const name of ['dragover', 'drop'] as const)
  document.addEventListener(name, preventDroppedFileNavigation)
render(
  () => (
    <PageBoundary>
      <App />
    </PageBoundary>
  ),
  document.getElementById('app')!,
)
