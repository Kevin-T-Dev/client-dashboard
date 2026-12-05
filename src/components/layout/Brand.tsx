import { useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation } from 'react-router'
import { cn } from '@/lib/cn'
import { useUserName } from '@/auth/AuthProvider'

export type BrandVariant = 'sidebar' | 'compact' | 'header' | 'auth'

/**
 * App mark and title. Signed in, the title carries the user's name from their profile.
 * - sidebar: big avatar stacked over the title (expanded desktop sidebar)
 * - compact: avatar only (collapsed sidebar)
 * - header: avatar beside the title (phone top bar)
 * - auth: largest, breathing login-icon over the title (sign-in screens)
 * Inside the app (every variant but auth) it links to the home page, which replaces a 首页 menu item.
 */
export function Brand({ variant = 'header' }: { variant?: BrandVariant }) {
  const { t } = useTranslation()
  const { pathname } = useLocation()
  const name = useUserName()
  const title = name ? t('brand.named', { name }) : t('brand.title')

  useEffect(() => {
    document.title = title
  }, [title])

  const icon = variant === 'auth' ? 'login' : 'dashboard'
  const home = pathname === '/'
  // On the home page the ring turns pink, like the active item in the menu.
  const ring = variant !== 'auth' && home ? 'ring-brand-400' : 'ring-white'
  const image = (className: string) => (
    <img
      src={`/avatar/${icon}-icon.webp`}
      alt=""
      draggable={false}
      className={cn('shrink-0 rounded-full object-cover transition-[box-shadow,transform] select-none', ring, className)}
    />
  )
  const linkClass =
    'group rounded-2xl focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-brand-500'
  const label = `${title} · ${t('nav.dashboard')}`

  if (variant === 'compact') {
    return (
      <Link to="/" aria-label={label} title={label} aria-current={home ? 'page' : undefined} className={linkClass}>
        {image('size-11 shadow-md ring-2 shadow-brand-300/60 group-hover:scale-105')}
      </Link>
    )
  }

  if (variant === 'header') {
    return (
      <Link
        to="/"
        aria-label={label}
        aria-current={home ? 'page' : undefined}
        className={cn('flex min-w-0 items-center gap-3', linkClass)}
      >
        {image('size-12 shadow-md ring-2 shadow-brand-300/60')}
        <span className="truncate text-base font-bold text-stone-900">{title}</span>
      </Link>
    )
  }

  const stacked = (
    <>
      <div className="relative">
        {/* Soft pink glow so the picture stands out on the white panel. */}
        <span aria-hidden className="absolute -inset-2 rounded-full bg-brand-200/60 blur-md" />
        {image(
          cn(
            'relative shadow-xl ring-4 shadow-brand-300/60',
            variant === 'auth' ? 'animate-avatar-breathe size-32' : 'size-24 group-hover:scale-105',
          ),
        )}
      </div>
      {/* The sign-in screen shows only the picture; the card below it carries the heading. */}
      {variant !== 'auth' && (
        <span className="max-w-full truncate text-base font-bold text-stone-900 group-hover:text-brand-700">{title}</span>
      )}
    </>
  )
  const stackedClass = 'flex min-w-0 flex-col items-center gap-3 text-center'

  // Sign-in screens: picture and title only, nowhere to link to yet.
  if (variant === 'auth') return <div className={stackedClass}>{stacked}</div>

  return (
    <Link
      to="/"
      aria-label={label}
      title={t('nav.dashboard')}
      aria-current={home ? 'page' : undefined}
      className={cn(stackedClass, linkClass, 'px-2 py-1')}
    >
      {stacked}
    </Link>
  )
}
