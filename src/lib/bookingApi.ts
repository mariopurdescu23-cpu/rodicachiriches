import { supabase } from './supabaseClient'
import { isRomaniaSlotInPast } from './booking'

export interface BookingPayload {
  date: string
  time: string
  name: string
  phone: string
  language: string
  message: string
}

export interface AdminBooking {
  id: string
  created_at: string
  date: string
  time: string
  name: string
  phone: string
  language: string
  message: string | null
  status: 'new' | 'confirmed' | 'cancelled' | 'completed'
  notes: string | null
}

/** Returns the time slots already taken (across ALL visitors) for a given date. */
export async function fetchBookedTimes(date: string): Promise<string[]> {
  const { data, error } = await supabase.from('bookings').select('time').eq('date', date)
  if (error) {
    // eslint-disable-next-line no-console
    console.error('fetchBookedTimes error', error)
    return []
  }
  return (data ?? []).map((row) => row.time as string)
}

export interface AvailabilityBlock {
  id: string
  date: string
  time: string | null
  note: string | null
}

/**
 * Returns the times blocked by the practitioner for a given date.
 * If the whole day is blocked (a row with time = null exists), returns { wholeDay: true }.
 */
export async function fetchBlockedTimes(date: string): Promise<{ times: string[]; wholeDay: boolean }> {
  const { data, error } = await supabase.from('availability_blocks').select('time').eq('date', date)
  if (error) {
    // eslint-disable-next-line no-console
    console.error('fetchBlockedTimes error', error)
    return { times: [], wholeDay: false }
  }
  const rows = data ?? []
  const wholeDay = rows.some((r) => r.time === null)
  const times = rows.map((r) => r.time).filter((t): t is string => t !== null)
  return { times, wholeDay }
}

/** Admin: lists all blocks for a given date (with ids, so they can be removed individually). */
export async function fetchBlocksForDate(date: string): Promise<AvailabilityBlock[]> {
  const { data, error } = await supabase
    .from('availability_blocks')
    .select('*')
    .eq('date', date)
    .order('time', { ascending: true, nullsFirst: true })
  if (error) {
    // eslint-disable-next-line no-console
    console.error('fetchBlocksForDate error', error)
    return []
  }
  return (data ?? []) as AvailabilityBlock[]
}

/** Admin: blocks a specific time slot (or the whole day, if time is null). */
export async function createBlock(date: string, time: string | null, note?: string) {
  return supabase.from('availability_blocks').insert({ date, time, note: note || null })
}

/** Admin: removes a block, freeing that slot (or the whole day) again. */
export async function deleteBlock(id: string) {
  return supabase.from('availability_blocks').delete().eq('id', id)
}

/** Admin: removes every block for a date (used by "unblock whole day"). */
export async function deleteAllBlocksForDate(date: string) {
  return supabase.from('availability_blocks').delete().eq('date', date)
}

export function subscribeToBlockChanges(date: string, onChange: () => void) {
  const channel = supabase
    .channel(`blocks-${date}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'availability_blocks', filter: `date=eq.${date}` },
      onChange
    )
    .subscribe()

  return () => {
    supabase.removeChannel(channel)
  }
}

export function subscribeToAllBlockChanges(onChange: () => void) {
  const channel = supabase
    .channel('blocks-admin')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'availability_blocks' }, onChange)
    .subscribe()

  return () => {
    supabase.removeChannel(channel)
  }
}

/** Creates a new booking request. Fails with a Postgres unique-violation if the slot was just taken by someone else. */
async function hashToken(token: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

export async function createBooking(payload: BookingPayload, token: string): Promise<{ error: string | null; notificationSent?: boolean; managementEnabled?: boolean }> {
  if (isRomaniaSlotInPast(payload.date, payload.time)) return { error: 'invalid' }
  const manageTokenHash = await hashToken(token)
  const { data, error } = await supabase.functions.invoke('booking-management', {
    body: { action: 'create', ...payload, manageTokenHash },
  })
  if (error) {
    // Supabase preserves the Edge Function response on context for structured errors.
    try {
      const body = await (error.context as Response).json()
      if (body?.code === 'slot_taken') return { error: 'slot_taken' }
      if (body?.code === 'invalid') return { error: 'invalid' }
    } catch { /* use the generic message below */ }
    // Keep booking requests available when the Edge Function is missing or unavailable.
    // Once available, the function also sends notifications and stores the management token.
    console.warn('Booking notification function is unavailable; saving the request directly.', error)
    const booking = {
      date: payload.date,
      time: payload.time,
      name: payload.name,
      phone: payload.phone,
      language: payload.language,
      message: payload.message || null,
      manage_token_hash: manageTokenHash,
    }
    let result = await supabase.from('bookings').insert(booking)
    let managementEnabled = true
    // PostgREST reports an unknown column as PGRST204 (rather than the
    // underlying Postgres 42703), so retry without the optional management token.
    if (result.error?.code === '42703' || result.error?.code === '42501' || result.error?.code === 'PGRST204') {
      const { manage_token_hash: _tokenHash, ...legacyBooking } = booking
      result = await supabase.from('bookings').insert(legacyBooking)
      managementEnabled = false
    }
    if (result.error?.code === '23505') return { error: 'slot_taken' }
    if (result.error) {
      console.error('createBooking fallback error', result.error)
      return { error: 'unknown' }
    }
    return { error: null, notificationSent: false, managementEnabled }
  }
  return { error: null, notificationSent: data?.notificationSent !== false, managementEnabled: data?.managementEnabled !== false }
}

export interface CustomerBooking {
  name: string
  date: string
  time: string
  status: string
}

export async function fetchManagedBooking(token: string): Promise<{ booking: CustomerBooking | null; error: string | null }> {
  const { data, error } = await supabase.functions.invoke('booking-management', {
    body: { action: 'details', token },
  })
  if (!error && data?.booking) return { booking: data.booking as CustomerBooking, error: null }
  const { data: fallback, error: fallbackError } = await supabase.rpc('booking_by_manage_token', {
    p_manage_token_hash: await hashToken(token),
  })
  const booking = Array.isArray(fallback) ? fallback[0] : fallback
  if (fallbackError || !booking) return { booking: null, error: 'not_found' }
  return { booking: booking as CustomerBooking, error: null }
}

export async function manageCustomerBooking(input: {
  token: string
  action: 'reschedule' | 'cancel'
  date?: string
  time?: string
}): Promise<{ booking?: CustomerBooking; error: string | null; notificationSent?: boolean }> {
  const { data, error } = await supabase.functions.invoke('booking-management', { body: input })
  if (error) {
    try {
      const body = await (error.context as Response).json()
      if (body?.code && body.code !== 'unknown_action' && body.code !== 'internal_error') return { error: body.code }
    } catch { /* use the generic message below */ }
    const tokenHash = await hashToken(input.token)
    const fallback = input.action === 'cancel'
      ? await supabase.rpc('cancel_booking_by_manage_token', { p_manage_token_hash: tokenHash })
      : await supabase.rpc('reschedule_booking_by_manage_token', {
          p_manage_token_hash: tokenHash,
          p_new_date: input.date,
          p_new_time: input.time,
        })
    if (fallback.error) return { error: 'unknown' }
    return {
      booking: fallback.data?.booking as CustomerBooking | undefined,
      error: fallback.data?.error ?? null,
      notificationSent: fallback.data?.notificationSent !== false,
    }
  }
  return { booking: data?.booking as CustomerBooking, error: data?.error ?? null, notificationSent: data?.notificationSent !== false }
}


/** Subscribes to real-time changes for a given date so the availability grid updates live for every visitor. */
export function subscribeToDateChanges(date: string, onChange: () => void) {
  const channel = supabase
    .channel(`bookings-${date}`)
    .on(
      'postgres_changes',
      { event: '*', schema: 'public', table: 'bookings', filter: `date=eq.${date}` },
      onChange
    )
    .subscribe()

  return () => {
    supabase.removeChannel(channel)
  }
}

/** Admin: fetches all bookings, most recent first. Requires an authenticated session. */
export async function fetchAllBookings(): Promise<AdminBooking[]> {
  const { data, error } = await supabase
    .from('bookings')
    .select('*')
    .order('date', { ascending: true })
    .order('time', { ascending: true })

  if (error) {
    // eslint-disable-next-line no-console
    console.error('fetchAllBookings error', error)
    return []
  }
  return (data ?? []) as AdminBooking[]
}

export async function updateBookingStatus(id: string, status: AdminBooking['status']) {
  return supabase.from('bookings').update({ status }).eq('id', id)
}

export async function updateBookingNotes(id: string, notes: string) {
  return supabase.from('bookings').update({ notes }).eq('id', id)
}

export async function deleteBooking(id: string) {
  return supabase.from('bookings').delete().eq('id', id)
}

export function subscribeToAllChanges(onChange: () => void) {
  const channel = supabase
    .channel('bookings-admin')
    .on('postgres_changes', { event: '*', schema: 'public', table: 'bookings' }, onChange)
    .subscribe()

  return () => {
    supabase.removeChannel(channel)
  }
}
