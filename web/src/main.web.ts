import './index.css'
import { startReadyWindowWitness } from './sdk/project-stream.ts'

function start() {
  void import('./start.solid.tsx').catch((error: unknown) => {
    console.error('Ultimate could not start:', error)
    const status = document.getElementById('startup-status')
    if (!status) throw error
    const reload = document.createElement('a')
    reload.href = location.href
    reload.textContent = 'Reload the page'
    status.replaceChildren('Ultimate could not start. ', reload)
  })
}

function boot() {
  if (startReadyWindowWitness()) return
  if ('prerendering' in document && document.prerendering) {
    const preloads = document.querySelector<HTMLTemplateElement>('#prerender-preloads')
    if (preloads) document.head.append(preloads.content)
    document.addEventListener('prerenderingchange', start, { once: true })
  } else start()
}

boot()
