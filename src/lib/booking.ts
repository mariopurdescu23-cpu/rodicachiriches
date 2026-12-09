export const TIME_SLOTS = [
  '08:00',
  '09:00',
  '10:00',
  '11:00',
  '12:00',
  '13:00',
  '14:00',
  '15:00',
  '16:00',
  '17:00',
  '18:00',
  '19:00',
  '20:00',
  '21:00',
]

export const BOOKING_TIME_ZONE = 'Europe/Bucharest'
const SAVED_BOOKING_TOKENS_KEY = 'rodica_booking_tokens_v1'

export function createBookingToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export function getSavedBookingTokens(): string[] {
  try {
    const values = JSON.parse(localStorage.getItem(SAVED_BOOKING_TOKENS_KEY) ?? '[]')
    return Array.isArray(values) ? values.filter((value): value is string => /^[a-f0-9]{64}$/i.test(value)) : []
  } catch {
    return []
  }
}

export function saveBookingToken(token: string): string[] {
  const tokens = [...new Set([...getSavedBookingTokens(), token])]
  localStorage.setItem(SAVED_BOOKING_TOKENS_KEY, JSON.stringify(tokens))
  window.dispatchEvent(new Event('booking-tokens-updated'))
  return tokens
}

export function removeBookingToken(token: string): string[] {
  const tokens = getSavedBookingTokens().filter((saved) => saved !== token)
  localStorage.setItem(SAVED_BOOKING_TOKENS_KEY, JSON.stringify(tokens))
  window.dispatchEvent(new Event('booking-tokens-updated'))
  return tokens
}

function romaniaParts(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BOOKING_TIME_ZONE,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date)
  return Object.fromEntries(parts.map(({ type, value }) => [type, value])) as Record<string, string>
}

export function getRomaniaToday(now = new Date()): Date {
  const p = romaniaParts(now)
  return new Date(Number(p.year), Number(p.month) - 1, Number(p.day), 12)
}

export function getDefaultBookingDate(now = new Date()): Date {
  const today = getRomaniaToday(now)
  const p = romaniaParts(now)
  const minutesNow = Number(p.hour) * 60 + Number(p.minute)
  const lastSlot = Number(TIME_SLOTS[TIME_SLOTS.length - 1].slice(0, 2)) * 60
  if (minutesNow < lastSlot) return today
  today.setDate(today.getDate() + 1)
  return today
}

export function isRomaniaSlotInPast(dateKey: string, time: string, now = new Date()): boolean {
  const p = romaniaParts(now)
  const todayKey = `${p.year}-${p.month}-${p.day}`
  if (dateKey < todayKey) return true
  if (dateKey > todayKey) return false
  const [hour, minute] = time.split(':').map(Number)
  return hour * 60 + minute <= Number(p.hour) * 60 + Number(p.minute)
}

/** Returns the next `count` days, starting tomorrow (weekends included — availability spans every day). */
export function nextBusinessDays(count: number): Date[] {
  const days: Date[] = []
  const cursor = new Date()
  cursor.setHours(0, 0, 0, 0)
  cursor.setDate(cursor.getDate() + 1)

  while (days.length < count) {
    days.push(new Date(cursor))
    cursor.setDate(cursor.getDate() + 1)
  }
  return days
}

export function dateToKey(d: Date): string {
  const y = d.getFullYear()
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${y}-${m}-${day}`
}

export function formatDayLabel(d: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: 'short', day: 'numeric', month: 'short', timeZone: BOOKING_TIME_ZONE }).format(dateOnlyAtNoonUtc(d))
}

export function formatFullDateLabel(d: Date, locale: string): string {
  return new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: BOOKING_TIME_ZONE }).format(dateOnlyAtNoonUtc(d))
}

export function formatDateKeyLabel(dateKey: string, locale = 'ro-RO'): string {
  const [year, month, day] = dateKey.split('-').map(Number)
  const date = new Date(Date.UTC(year, month - 1, day, 12))
  return new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: BOOKING_TIME_ZONE }).format(date)
}

function dateOnlyAtNoonUtc(d: Date): Date {
  return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), 12))
}
