import { useContext, useEffect } from 'react'
import { UNSAFE_DataRouterContext, useBlocker } from 'react-router-dom'

const LEAVE_WARNING = 'An upload is still in progress. If you leave this page, the files not yet sent will not be uploaded. Leave anyway?'

/**
 * While `active`, warns before the page is closed, reloaded or left for another site (the browser shows its own
 * wording for these). Navigation inside the site is guarded by <LeaveGuard>, which needs the app's data router.
 */
function useBeforeUnloadWarning(active: boolean) {
  useEffect(() => {
    if (!active) return
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault()
      e.returnValue = '' // still required by some browsers to show the prompt
    }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [active])
}

function RouteBlocker() {
  const blocker = useBlocker(true)
  useEffect(() => {
    if (blocker.state !== 'blocked') return
    if (window.confirm(LEAVE_WARNING)) blocker.proceed()
    else blocker.reset()
  }, [blocker])
  return null
}

/** Render while an upload runs: warns on closing the tab and on following a link inside the site. */
export function LeaveGuard({ active }: { active: boolean }) {
  useBeforeUnloadWarning(active)
  // useBlocker only works under a data router (the app has one; isolated component tests may not).
  const dataRouter = useContext(UNSAFE_DataRouterContext)
  return active && dataRouter ? <RouteBlocker /> : null
}
