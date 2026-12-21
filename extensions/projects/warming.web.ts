import { debounce } from '../../lib/timers.shared.ts'
import { equivalentLocalHost, target } from './links.web.ts'
import type { Page } from './links.web.ts'
import type { RunningProject } from './refs.ts'

export function warmingTarget(project: RunningProject | undefined, page: Page) {
  if (!project || project.machine || project.offline || project.current) return undefined
  if (page.protocol !== 'http:' || !equivalentLocalHost(page.hostname)) return undefined
  const href = target(project, page)
  if (!href) return undefined
  const url = new URL(href)
  return url.protocol === 'http:' && url.hostname === page.hostname ? href : undefined
}

export function createProjectWarming(doc: Document) {
  let owner: object | undefined
  let candidate: string | undefined
  let script: HTMLScriptElement | undefined
  let navigating = false
  const install = debounce(150, () => {
    if (!candidate || doc.visibilityState !== 'visible') return
    script = doc.createElement('script')
    script.type = 'speculationrules'
    script.textContent = JSON.stringify({
      prerender: [{ source: 'list', urls: [candidate], eagerness: 'immediate' }],
    })
    doc.head.append(script)
  })
  const reset = () => {
    install.cancel()
    script?.remove()
    script = undefined
    candidate = undefined
    owner = undefined
    navigating = false
    doc.removeEventListener('visibilitychange', visibility)
  }
  const visibility = () => {
    if (doc.visibilityState !== 'visible') reset()
  }
  return {
    intent(nextOwner: object, url: string | undefined, keyboard = false) {
      if (navigating) return
      if (owner === nextOwner && candidate === url) return
      reset()
      if (
        !url ||
        doc.visibilityState !== 'visible' ||
        !('prerendering' in doc) ||
        !HTMLScriptElement.supports?.('speculationrules') ||
        (!keyboard && matchMedia('(pointer: coarse)').matches)
      )
        return
      owner = nextOwner
      candidate = url
      doc.addEventListener('visibilitychange', visibility)
      install()
      if (keyboard) install.flush()
    },
    leave(previousOwner: object) {
      if (owner === previousOwner && !navigating) reset()
    },
    navigate(url: string) {
      if (candidate === url && script) navigating = true
      else reset()
    },
  }
}

export const projectWarming = createProjectWarming(document)
