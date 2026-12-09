import React, { useEffect, useMemo, useState } from 'react'
import {
  TIME_SLOTS,
  dateToKey,
  formatDateKeyLabel,
  getDefaultBookingDate,
  getRomaniaToday,
  isRomaniaSlotInPast,
  removeBookingToken,
} from '../lib/booking'
import {
  CustomerBooking,
  fetchBlockedTimes,
  fetchBookedTimes,
  fetchManagedBooking,
  manageCustomerBooking,
} from '../lib/bookingApi'
import { CalendarPicker } from './CalendarPicker'

const ManageBooking: React.FC = () => {
  const token = new URLSearchParams(window.location.search).get('token') ?? ''
  const [booking, setBooking] = useState<CustomerBooking | null>(null)
  const [selectedDate, setSelectedDate] = useState(() => getDefaultBookingDate())
  const [selectedTime, setSelectedTime] = useState<string | null>(null)
  const [bookedTimes, setBookedTimes] = useState<string[]>([])
  const [blockedTimes, setBlockedTimes] = useState<string[]>([])
  const [wholeDayBlocked, setWholeDayBlocked] = useState(false)
  const [loading, setLoading] = useState(true)
  const [submitting, setSubmitting] = useState(false)
  const [message, setMessage] = useState('')
  const [now, setNow] = useState(() => new Date())
  const dateKey = dateToKey(selectedDate)
  const { minDate, maxDate } = useMemo(() => {
    const min = getRomaniaToday()
    min.setHours(0, 0, 0, 0)
    const max = new Date(min)
    max.setFullYear(max.getFullYear() + 1)
    return { minDate: min, maxDate: max }
  }, [])

  useEffect(() => {
    if (!token) {
      setLoading(false)
      return
    }
    fetchManagedBooking(token).then(({ booking: current }) => {
      setBooking(current)
      setLoading(false)
    })
  }, [token])

  useEffect(() => {
    let active = true
    Promise.all([fetchBookedTimes(dateKey), fetchBlockedTimes(dateKey)]).then(([booked, blocked]) => {
      if (!active) return
      setBookedTimes(booked)
      setBlockedTimes(blocked.times)
      setWholeDayBlocked(blocked.wholeDay)
    })
    return () => { active = false }
  }, [dateKey])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 30_000)
    return () => window.clearInterval(timer)
  }, [])

  const unavailable = wholeDayBlocked ? TIME_SLOTS : [...bookedTimes, ...blockedTimes]

  const update = async (action: 'reschedule' | 'cancel') => {
    if (!token) return
    if (action === 'reschedule' && !selectedTime) {
      setMessage('Alege mai întâi o zi și o oră disponibile.')
      return
    }
    if (action === 'cancel' && !window.confirm('Vrei să anulezi această programare?')) return
    setSubmitting(true)
    setMessage('')
    const result = await manageCustomerBooking({
      token,
      action,
      ...(action === 'reschedule' ? { date: dateKey, time: selectedTime! } : {}),
    })
    setSubmitting(false)
    if (result.error) {
      const errorText: Record<string, string> = {
        unavailable: 'Intervalul nu mai este disponibil. Alege altul.',
        invalid: 'Data sau ora aleasă nu este validă.',
        not_manageable: 'Această programare nu mai poate fi modificată.',
        not_found: 'Linkul nu este valid sau a expirat.',
      }
      setMessage(errorText[result.error] ?? 'Nu am putut actualiza programarea. Încearcă din nou.')
      return
    }
    if (result.booking) setBooking(result.booking)
    setSelectedTime(null)
    if (action === 'cancel') removeBookingToken(token)
    setMessage(action === 'cancel'
      ? 'Programarea a fost anulată. Am eliberat intervalul ales.'
      : result.notificationSent === false
      ? 'Programarea a fost reprogramată, dar cabinetul nu a putut primi notificarea e-mail.'
      : 'Programarea a fost reprogramată. Cabinetul a fost notificat.')
  }

  return (
    <main className="min-h-screen bg-mist/60 px-5 py-12 md:py-20">
      <section className="mx-auto max-w-2xl rounded-[2rem] bg-white p-7 shadow-soft ring-1 ring-purple/10 md:p-10">
        <p className="eyebrow">Programarea ta</p>
        <h1 className="mt-3 font-display text-3xl text-ink">Reprogramează sau anulează</h1>
        {loading ? <p className="mt-6 text-sm text-ink/60">Se încarcă programarea…</p> : !booking ? (
          <p className="mt-6 rounded-xl bg-amber-50 p-4 text-sm text-amber-900">Linkul nu este valid sau programarea nu mai poate fi gestionată.</p>
        ) : (
          <>
            <div className="mt-6 rounded-2xl bg-mist p-5 text-sm text-ink/70">
              <p><strong>{booking.name}</strong></p>
              <p className="mt-1">{formatDateKeyLabel(booking.date)} · {booking.time} · ora României</p>
              <p className="mt-1">Status: {booking.status === 'confirmed' ? 'confirmată' : booking.status === 'new' ? 'în așteptarea confirmării' : booking.status}</p>
            </div>
            {booking.status !== 'confirmed' && booking.status !== 'new' ? (
              <p className="mt-6 text-sm text-ink/60">Această programare nu mai poate fi modificată.</p>
            ) : (
              <>
                <h2 className="mt-8 text-lg font-semibold text-ink">Alege un alt interval</h2>
                <p className="mt-1 text-xs text-ink/45">Toate orele sunt în fusul orar al României (Europe/Bucharest).</p>
                <div className="mt-4">
                  <CalendarPicker locale="ro-RO" selected={selectedDate} onSelect={(date) => { setSelectedDate(date); setSelectedTime(null) }} minDate={minDate} maxDate={maxDate} />
                </div>
                <div className="mt-4 grid grid-cols-4 gap-2">
                  {TIME_SLOTS.map((time) => {
                    const disabled = unavailable.includes(time) || isRomaniaSlotInPast(dateKey, time, now)
                    return <button key={time} type="button" disabled={disabled} onClick={() => setSelectedTime(time)} className={`rounded-xl border px-2 py-2.5 text-sm font-semibold ${disabled ? 'cursor-not-allowed border-ink/5 bg-ink/5 text-ink/25 line-through' : selectedTime === time ? 'border-purple bg-purple text-white' : 'border-ink/10 text-ink/70 hover:border-purple/40'}`}>{time}</button>
                  })}
                </div>
                <div className="mt-6 flex flex-col gap-3 sm:flex-row">
                  <button type="button" disabled={submitting || !selectedTime} onClick={() => update('reschedule')} className="btn-primary flex-1 disabled:opacity-50">Confirmă reprogramarea</button>
                  <button type="button" disabled={submitting} onClick={() => update('cancel')} className="rounded-full border border-ink/15 px-5 py-3 text-sm font-semibold text-ink/65 hover:border-red-300 hover:text-red-700">Anulează programarea</button>
                </div>
              </>
            )}
            {message && <p role="status" className="mt-5 rounded-xl bg-mist px-4 py-3 text-sm text-ink/75">{message}</p>}
          </>
        )}
      </section>
    </main>
  )
}

export default ManageBooking
