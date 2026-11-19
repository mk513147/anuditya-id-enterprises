import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'

/**
 * On navigation: scroll to the top (or to #hash), and move keyboard / screen-reader focus to the page's main region so
 * the new page is announced and Tab starts from its content. Not on the first load (focus starts at the top of the
 * document then, with the skip link first).
 */
export function ScrollToTop({ mainId = 'main' }: { mainId?: string }) {
  const { pathname, hash } = useLocation()
  const first = useRef(true)
  useEffect(() => {
    if (hash) {
      document.getElementById(hash.slice(1))?.scrollIntoView()
    } else {
      window.scrollTo(0, 0)
    }
    if (first.current) {
      first.current = false
      return
    }
    if (!hash) document.getElementById(mainId)?.focus({ preventScroll: true })
  }, [pathname, hash, mainId])
  return null
}
