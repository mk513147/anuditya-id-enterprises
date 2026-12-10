import { motion, useReducedMotion } from 'motion/react'
import showcaseAvif from '@/assets/hero-section-images/hero-showcase.avif'
import showcaseWebp from '@/assets/hero-section-images/hero-showcase.webp'
import { SITE_ASSETS } from '@/data/siteAssets'
import { cn } from '@/lib/utils'

/**
 * Hero product showcase: the gold-framed glass display case with the ID cards, lanyards, prospectus, magazine and diary.
 *
 * The case is one transparent image layer (hero-showcase.avif, WebP fallback) made to sit on the hero's background image
 * (hero-background.webp): where the case's glow and reflections are see-through, the background shows through, so the two
 * layers together form the complete design. Its placement and size are in HeroSection.css (.hero__visual).
 *
 * If `SITE_ASSETS.heroImage` is set, that single photo is shown in the same place instead (see data/siteAssets.ts).
 */
export function HeroVisual({ className }: { className?: string }) {
  const reduce = useReducedMotion()
  const photo = SITE_ASSETS.heroImage

  return (
    <motion.div
      className={cn('hero__visual', photo && 'hero__visual--photo', className)}
      initial={reduce ? false : { opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.7, delay: 0.15, ease: 'easeOut' }}
    >
      {photo ? (
        <img src={photo} alt={SITE_ASSETS.heroImageAlt} decoding="async" />
      ) : (
        <picture>
          <source type="image/avif" srcSet={showcaseAvif} />
          <img
            src={showcaseWebp}
            alt={SITE_ASSETS.heroImageAlt}
            width={1346}
            height={769}
            decoding="async"
            // The showcase is the largest element of the home page: fetch it first.
            fetchPriority="high"
          />
        </picture>
      )}
    </motion.div>
  )
}
