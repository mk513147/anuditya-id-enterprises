import type { SVGProps } from 'react'

/**
 * Solid icons of the home page hero (HeroSection.tsx). Each viewBox is cut tight around its drawing, so an icon's CSS
 * box is exactly the size of its ink and the hero's spacing can be measured edge to edge.
 */
type IconProps = SVGProps<SVGSVGElement>

const base = { fill: 'currentColor', 'aria-hidden': true, focusable: false } as const

/** Award rosette: outer ring, inner ring and two ribbon tails. */
export function MedalIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 14 20" {...base} {...props}>
      <path
        fillRule="evenodd"
        d="M7 0a6.6 6.6 0 1 1 0 13.2A6.6 6.6 0 0 1 7 0Zm0 1.9a4.7 4.7 0 1 0 0 9.4 4.7 4.7 0 0 0 0-9.4Zm0 1.5a3.2 3.2 0 1 1 0 6.4 3.2 3.2 0 0 1 0-6.4Zm0 1.5a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4Z"
      />
      <path d="M2.6 12.1 0.6 18.4l2.5-.7 1.3 2.3 2-5.4a7.9 7.9 0 0 1-3.8-2.5ZM11.4 12.1l2 6.3-2.5-.7-1.3 2.3-2-5.4a7.9 7.9 0 0 0 3.8-2.5Z" />
    </svg>
  )
}

/** Lightning bolt. */
export function BoltIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 13 20" {...base} {...props}>
      <path d="M8.6 0 0.4 11.2h5L4 20l8.6-11.6H7.4L8.6 0Z" />
    </svg>
  )
}

/** Graduation cap (mortarboard) with tassel. */
export function GradCapIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 20 14" {...base} {...props}>
      <path d="M10 0 0 4.6l10 4.6 10-4.6L10 0Z" />
      <path d="M4 7.6v3.6c0 1.6 2.7 2.8 6 2.8s6-1.2 6-2.8V7.6l-6 2.8-6-2.8Z" />
      <path d="M18.2 5.6h1.1v5.3h-1.1z" />
      <circle cx="18.75" cy="11.4" r="1" />
    </svg>
  )
}

/** Circle with a check mark (outline). */
export function CheckCircleIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" aria-hidden focusable={false} {...props}>
      <circle cx="10" cy="10" r="8.95" />
      <path d="m6 10.3 2.7 2.7 5.3-5.4" />
    </svg>
  )
}

/** WhatsApp mark (speech bubble with handset). */
export function WhatsAppIcon(props: IconProps) {
  return (
    <svg viewBox="0 0 24 24" {...base} {...props}>
      <path d="M17.472 14.382c-.297-.149-1.758-.867-2.03-.967-.273-.099-.471-.148-.67.15-.197.297-.767.966-.94 1.164-.173.199-.347.223-.644.075-.297-.15-1.255-.463-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.298-.347.446-.52.149-.174.198-.298.298-.497.099-.198.05-.371-.025-.52-.075-.149-.669-1.612-.916-2.207-.242-.579-.487-.5-.669-.51-.173-.008-.371-.01-.57-.01-.198 0-.52.074-.792.372-.272.297-1.04 1.016-1.04 2.479 0 1.462 1.065 2.875 1.213 3.074.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.625.712.227 1.36.195 1.871.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413-.074-.124-.272-.198-.57-.347m-5.421 7.403h-.004a9.87 9.87 0 0 1-5.031-1.378l-.361-.214-3.741.982.998-3.648-.235-.374a9.86 9.86 0 0 1-1.51-5.26c.001-5.45 4.436-9.884 9.888-9.884 2.64 0 5.122 1.03 6.988 2.898a9.825 9.825 0 0 1 2.893 6.994c-.003 5.45-4.437 9.884-9.885 9.884m8.413-18.297A11.815 11.815 0 0 0 12.05 0C5.495 0 .16 5.335.157 11.892c0 2.096.547 4.142 1.588 5.945L.057 24l6.305-1.654a11.882 11.882 0 0 0 5.683 1.448h.005c6.554 0 11.89-5.335 11.893-11.893a11.821 11.821 0 0 0-3.48-8.413Z" />
    </svg>
  )
}
