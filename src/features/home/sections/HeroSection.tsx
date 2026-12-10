import '@fontsource-variable/inter'
import '@fontsource-variable/noto-serif'
import { motion, useReducedMotion } from 'motion/react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { HERO_POINTS, HERO_TAGS } from '@/data/homeContent'
import { useQuote } from '@/features/quote/useQuote'
import { BUSINESS } from '@/lib/business'
import { waMessages, whatsappUrl } from '@/lib/whatsapp'
import { BoltIcon, CheckCircleIcon, GradCapIcon, MedalIcon, WhatsAppIcon } from './HeroIcons'
import { HeroVisual } from './HeroVisual'
import './HeroSection.css'

/** The company name as the hero shows it (the header logo carries the trading name, BUSINESS.name). */
const HERO_BRAND = 'Anuditya ID Enterprises'

/** Home page hero. Layout and styling: HeroSection.css. */
export function HeroSection() {
  const { openQuote } = useQuote()
  const reduce = useReducedMotion()
  const item = (delay: number) =>
    reduce
      ? {}
      : { initial: { opacity: 0, y: 18 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.55, delay, ease: 'easeOut' as const } }

  return (
    <section aria-labelledby="hero-title" className="hero">
      <div className="hero__stage">
        <div className="hero__copy">
          <motion.ul {...item(0)} aria-label="Why choose us" className="hero__chips">
            <li className="hero__chip">
              <MedalIcon className="hero__chip-icon hero__chip-icon--medal" />
              <span className="hero__chip-text">Premium Quality</span>
            </li>
            <li className="hero__chip">
              <BoltIcon className="hero__chip-icon hero__chip-icon--bolt" />
              <span className="hero__chip-text">Fast Service</span>
            </li>
            <li className="hero__chip">
              <GradCapIcon className="hero__chip-icon hero__chip-icon--cap" />
              <span className="hero__chip-text">Trusted by Schools &amp; Colleges</span>
            </li>
          </motion.ul>

          <motion.p {...item(0.05)} className="hero__brand">
            {HERO_BRAND}
          </motion.p>
          <motion.h1 {...item(0.1)} id="hero-title" className="hero__title">
            <span className="hero__title-line">Premium ID Card &amp;</span> <span className="hero__title-line">Printing Solutions</span>
          </motion.h1>
          <motion.p {...item(0.15)} className="hero__tagline">
            {BUSINESS.tagline}
            <span aria-hidden className="hero__rule" />
          </motion.p>

          <motion.ul {...item(0.2)} aria-label="What we do" className="hero__tags">
            {HERO_TAGS.map((t) => (
              <li key={t} className="hero__tag">
                {t}
              </li>
            ))}
          </motion.ul>

          <motion.div {...item(0.25)} className="hero__actions">
            <Button asChild variant="gold" className="hero__btn hero__btn--gold">
              <Link to="/student-form">Submit Student Form</Link>
            </Button>
            <Button variant="outline-light" className="hero__btn hero__btn--outline" onClick={() => openQuote()}>
              Get Quote
            </Button>
            <Button asChild variant="whatsapp" className="hero__btn hero__btn--whatsapp">
              <a href={whatsappUrl(waMessages.general())} target="_blank" rel="noopener noreferrer">
                <WhatsAppIcon className="hero__btn-icon" />
                WhatsApp Us
              </a>
            </Button>
          </motion.div>

          <motion.ul {...item(0.3)} className="hero__points">
            {HERO_POINTS.map((p) => (
              <li key={p} className="hero__point">
                <CheckCircleIcon className="hero__point-icon" />
                <span className="hero__point-text">{p}</span>
              </li>
            ))}
          </motion.ul>
        </div>

        <HeroVisual />
      </div>
    </section>
  )
}
