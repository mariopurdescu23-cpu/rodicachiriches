import React, { useEffect, useState } from 'react'
import { useLang } from '../i18n'
import { PhoneMenu } from './PhoneMenu'
import { getSavedBookingTokens } from '../lib/booking'

export const MobileActionBar: React.FC = () => {
  const { t } = useLang()
  const [token, setToken] = useState(() => {
    const tokens = getSavedBookingTokens()
    return tokens[tokens.length - 1] ?? null
  })

  useEffect(() => {
    const update = () => {
      const tokens = getSavedBookingTokens()
      setToken(tokens[tokens.length - 1] ?? null)
    }
    window.addEventListener('booking-tokens-updated', update)
    window.addEventListener('storage', update)
    return () => {
      window.removeEventListener('booking-tokens-updated', update)
      window.removeEventListener('storage', update)
    }
  }, [])

  return (
    <div className="fixed inset-x-0 bottom-0 z-40 flex lg:hidden items-center gap-3 border-t border-ink/8 bg-white/95 px-4 py-3 backdrop-blur-md">
      <PhoneMenu />
      <a href={token ? `/gestione-programare?token=${encodeURIComponent(token)}` : '#programare'} className="btn-primary flex-1 text-center">
        {token ? 'Gestionează programarea' : t.nav.cta}
      </a>
    </div>
  )
}
