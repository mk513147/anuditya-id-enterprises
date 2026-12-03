import { motion, useReducedMotion } from 'motion/react'
import { HERO_PRODUCTS, type HeroProduct } from '@/data/heroShowcase'
import { SITE_ASSETS } from '@/data/siteAssets'
import { cn } from '@/lib/utils'

/**
 * Hero product showcase: real product photos (src/data/heroShowcase.ts) in a balanced grid.
 *
 * - Mobile: a 2 × 2 grid (both ID cards side by side, then the printed products), so no photo becomes too small.
 * - From `sm`: the two ID cards stand side by side (the second slightly lower) with the printed products stacked beside
 *   them; the column widths are chosen so both sides end at about the same height.
 * - Every tile has the photo's own aspect ratio (width / height attributes), so `object-contain` neither crops nor
 *   stretches, and the layout does not shift while images load.
 * - If `SITE_ASSETS.heroImage` is set, that single photo is shown instead (see data/siteAssets.ts).
 */

function Tile({ product, index, className }: { product: HeroProduct; index: number; className?: string }) {
  const reduce = useReducedMotion()
  return (
    <motion.figure
      className={cn('min-w-0', className)}
      initial={reduce ? false : { opacity: 0, y: 16 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.6, delay: 0.15 + index * 0.08, ease: 'easeOut' }}
    >
      <motion.div
        className={cn(
          'overflow-hidden rounded-xl shadow-[0_14px_30px_-14px_rgb(0_0_0/0.7)] ring-1 sm:rounded-2xl',
          product.dark ? 'bg-black ring-white/10' : 'bg-navy-800 ring-white/15',
        )}
        animate={reduce ? undefined : { y: [0, -5, 0] }}
        transition={{ duration: 6 + index * 0.7, repeat: Infinity, ease: 'easeInOut', delay: index * 0.4 }}
      >
        <img
          src={product.src}
          alt={product.alt}
          width={product.width}
          height={product.height}
          className="block h-auto w-full object-contain"
          decoding="async"
          // The first photo is the hero's largest visible element: fetch it first.
          fetchPriority={index === 0 ? 'high' : 'auto'}
          loading="eager"
        />
      </motion.div>
      <figcaption className="mt-2 flex items-center justify-center gap-1.5 text-center text-[0.7rem] font-semibold text-white/85 sm:text-xs">
        <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-gold-400" />
        {product.caption}
      </figcaption>
    </motion.figure>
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

  const [student, staff, prospectus, diary] = HERO_PRODUCTS
  return (
    <section aria-label="Our products" className={cn('relative mx-auto w-full max-w-[36rem] lg:max-w-none', className)}>
      {/* soft brand glow behind the photos */}
      <div aria-hidden className="pointer-events-none absolute inset-[10%] rounded-full bg-royal-500/30 blur-3xl" />
      <div className="relative grid grid-cols-2 items-start gap-3 sm:grid-cols-[1fr_1fr_1.25fr] sm:gap-4">
        <Tile product={student} index={0} className="sm:row-span-2" />
        <Tile product={staff} index={1} className="sm:row-span-2 sm:mt-[18%]" />
        <Tile product={prospectus} index={2} className="sm:col-start-3 sm:row-start-1" />
        <Tile product={diary} index={3} className="sm:col-start-3 sm:row-start-2" />
      </div>
    </section>
  )
}
