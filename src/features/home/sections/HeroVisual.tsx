import { motion, useReducedMotion } from 'motion/react'
import { HERO_PRODUCTS, type HeroProduct } from '@/data/heroShowcase'
import { SITE_ASSETS } from '@/data/siteAssets'
import { cn } from '@/lib/utils'
import './HeroShowcase.css'

/**
 * Hero product showcase: the real product photos (src/data/heroShowcase.ts) arranged in one premium display case
 * (gold-framed navy case, warm lamp, marble base and pedestal), drawn with CSS in HeroShowcase.css.
 *
 * Each product stays an individual image. Cropped products show exactly their crop at its own aspect ratio; the ID card
 * photos blend into the dark case (their black background disappears). The composition scales with its own width and
 * switches to a compact arrangement on phones (container query). If `SITE_ASSETS.heroImage` is set, that single photo is
 * shown instead (see data/siteAssets.ts).
 */

function Product({ p, first }: { p: HeroProduct; first: boolean }) {
  const img = (style?: React.CSSProperties) => (
    <img
      src={p.src}
      alt={p.alt}
      width={p.width}
      height={p.height}
      style={style}
      decoding="async"
      loading="eager"
      // The ID cards are the largest elements of the hero: fetch them first.
      fetchPriority={first ? 'high' : 'auto'}
    />
  )
  if (!p.crop) {
    return (
      <div className="hs-item" data-key={p.key} data-blend={p.blend ? 'true' : undefined}>
        {img()}
      </div>
    )
  }
  const { x, y, w, h } = p.crop
  return (
    <div className="hs-item" data-key={p.key}>
      <div className="hs-crop" style={{ aspectRatio: `${w} / ${h}` }}>
        {img({ width: `${(p.width / w) * 100}%`, left: `${(-x / w) * 100}%`, top: `${(-y / h) * 100}%` })}
      </div>
    </div>
  )
}

export function HeroVisual({ className }: { className?: string }) {
  const reduce = useReducedMotion()

  if (SITE_ASSETS.heroImage) {
    return (
      <motion.img
        src={SITE_ASSETS.heroImage}
        alt={SITE_ASSETS.heroImageAlt}
        className={cn('mx-auto w-full max-w-xl object-contain', className)}
        initial={reduce ? false : { opacity: 0, scale: 0.96 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.7, delay: 0.15 }}
      />
    )
  }

  return (
    <motion.section
      aria-label="Our products"
      className={cn('hs mx-auto w-full max-w-[44rem] lg:max-w-none', className)}
      initial={reduce ? false : { opacity: 0, y: 14 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.7, delay: 0.15, ease: 'easeOut' }}
    >
      <div className="hs-stage">
        <div aria-hidden className="hs-frame" />
        <div aria-hidden className="hs-lamp" />
        <div aria-hidden className="hs-base" />
        <div aria-hidden className="hs-pedestal" />
        {HERO_PRODUCTS.map((p) => (
          <Product key={p.key} p={p} first={p.key === 'student-id'} />
        ))}
      </div>
    </motion.section>
  )
}
