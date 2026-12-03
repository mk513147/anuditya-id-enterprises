/**
 * Product photos shown on the right of the home page hero (src/features/home/sections/HeroVisual.tsx).
 *
 * To replace a photo, add the new file to src/assets/hero-section-images/, change its import below, and update `width`,
 * `height` (the file's real pixel size: the tile takes its aspect ratio, so nothing is cropped or stretched) and `alt`.
 * `dark` marks photos shot on a black background: their tile is black too, so the edges blend with the navy hero.
 */
import staffIdCard from '@/assets/hero-section-images/WhatsApp Image 2026-11-24 at 9.24.44 AM (1).jpeg'
import prospectusMagazine from '@/assets/hero-section-images/WhatsApp Image 2026-11-24 at 9.24.44 AM (2).jpeg'
import studentIdCard from '@/assets/hero-section-images/WhatsApp Image 2026-11-24 at 9.24.44 AM.jpeg'
import schoolDiary from '@/assets/hero-section-images/WhatsApp Image 2026-11-24 at 9.24.45 AM.jpeg'

export interface HeroProduct {
  key: 'student-id' | 'staff-id' | 'prospectus' | 'diary'
  src: string
  width: number
  height: number
  alt: string
  caption: string
  dark: boolean
}

export const HERO_PRODUCTS: HeroProduct[] = [
  {
    key: 'student-id',
    src: studentIdCard,
    width: 1024,
    height: 1536,
    alt: 'Student ID card with photo, class and roll number, on a branded blue lanyard',
    caption: 'Student ID Cards',
    dark: true,
  },
  {
    key: 'staff-id',
    src: staffIdCard,
    width: 1024,
    height: 1536,
    alt: 'Staff ID card for a teacher with designation and employee number, on a branded lanyard',
    caption: 'Staff ID & Lanyards',
    dark: true,
  },
  {
    key: 'prospectus',
    src: prospectusMagazine,
    width: 1536,
    height: 1024,
    alt: 'Printed school prospectus and magazine pages with the school vision, campus, class photo and principal’s message',
    caption: 'Prospectus & Magazine',
    dark: false,
  },
  {
    key: 'diary',
    src: schoolDiary,
    width: 1448,
    height: 1086,
    alt: 'Hardcover school diary for the 2026-27 session with a student photo on the cover',
    caption: 'School Diary',
    dark: false,
  },
]
