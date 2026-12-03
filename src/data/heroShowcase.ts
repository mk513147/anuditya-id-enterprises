/**
 * Product photos in the home page hero showcase (src/features/home/sections/HeroVisual.tsx).
 *
 * Each product is one of the real photos in src/assets/hero-section-images/. `crop` (in the photo's own pixels) selects
 * the part to show — used to take the prospectus pages and the magazine spread from the one photo that contains both,
 * and to trim the studio background around the diary. The visible area always has the crop's own aspect ratio, so
 * nothing is stretched. Positions live in HeroShowcase.css (by `key`).
 *
 * `blend: true` marks photos shot on pure black (the ID cards): inside the dark showcase they are drawn with
 * mix-blend-mode: lighten, so the black background disappears into the display and only the card and lanyard show.
 *
 * To replace a photo: put the new file in src/assets/hero-section-images/, change its import, `width` / `height` (its
 * real pixel size), `crop` and `alt`, then check the positions in HeroShowcase.css.
 */
import staffIdCard from '@/assets/hero-section-images/WhatsApp Image 2026-11-24 at 9.24.44 AM (1).jpeg'
import prospectusAndMagazine from '@/assets/hero-section-images/WhatsApp Image 2026-11-24 at 9.24.44 AM (2).jpeg'
import studentIdCard from '@/assets/hero-section-images/WhatsApp Image 2026-11-24 at 9.24.44 AM.jpeg'
import schoolDiary from '@/assets/hero-section-images/WhatsApp Image 2026-11-24 at 9.24.45 AM.jpeg'

export interface HeroCrop {
  x: number
  y: number
  w: number
  h: number
}

export interface HeroProduct {
  key: 'student-id' | 'staff-id' | 'prospectus' | 'magazine' | 'diary'
  src: string
  /** The photo's real pixel size. */
  width: number
  height: number
  crop?: HeroCrop
  alt: string
  blend?: boolean
}

export const HERO_PRODUCTS: HeroProduct[] = [
  {
    key: 'prospectus',
    src: prospectusAndMagazine,
    width: 1536,
    height: 1024,
    crop: { x: 52, y: 8, w: 1458, h: 552 },
    alt: 'Open school prospectus with the cover page, the school vision and a photo of the campus',
  },
  {
    key: 'diary',
    src: schoolDiary,
    width: 1448,
    height: 1086,
    crop: { x: 180, y: 12, w: 1040, h: 1040 },
    alt: 'Hardcover school diary for the 2026-27 session with a student photo on the cover',
  },
  {
    key: 'student-id',
    src: studentIdCard,
    width: 1024,
    height: 1536,
    alt: 'Student ID card with photo, class and roll number, on a branded blue lanyard',
    blend: true,
  },
  {
    key: 'staff-id',
    src: staffIdCard,
    width: 1024,
    height: 1536,
    alt: 'Staff ID card for a teacher with designation and employee number, on a branded lanyard',
    blend: true,
  },
  {
    key: 'magazine',
    src: prospectusAndMagazine,
    width: 1536,
    height: 1024,
    crop: { x: 40, y: 520, w: 1476, h: 476 },
    alt: 'School magazine spread with a class group photo and the principal’s message',
  },
]
