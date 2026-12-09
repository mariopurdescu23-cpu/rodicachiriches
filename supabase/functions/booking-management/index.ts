import { createClient } from 'https://esm.sh/@supabase/supabase-js@2'

const supabaseUrl = Deno.env.get('SUPABASE_URL')!
const anonKey = Deno.env.get('SUPABASE_ANON_KEY')!
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
const adminEmail = Deno.env.get('ADMIN_NOTIFICATION_EMAIL') || 'mariachiriches@outlook.com'
const timeZone = 'Europe/Bucharest'
const slots = Array.from({ length: 14 }, (_, i) => `${String(i + 8).padStart(2, '0')}:00`)
const admin = createClient(supabaseUrl, serviceRoleKey)

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json; charset=utf-8' },
  })
}

function escapeHtml(value: string) {
  return value.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)
}

function romaniaNow() {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date())
  return Object.fromEntries(parts.map(({ type, value }) => [type, value])) as Record<string, string>
}

function validateSlot(date: string, time: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !slots.includes(time)) return false
  const parsedDate = new Date(`${date}T00:00:00.000Z`)
  if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== date) return false
  const now = romaniaNow()
  const today = `${now.year}-${now.month}-${now.day}`
  if (date < today) return false
  const latest = new Date(`${today}T12:00:00.000Z`)
  latest.setUTCFullYear(latest.getUTCFullYear() + 1)
  if (date > latest.toISOString().slice(0, 10)) return false
  if (date === today) {
    const [hour, minute] = time.split(':').map(Number)
    if (hour * 60 + minute <= Number(now.hour) * 60 + Number(now.minute)) return false
  }
  return true
}

function dateLabel(date: string, time: string) {
  const [year, month, day] = date.split('-').map(Number)
  const formatted = new Intl.DateTimeFormat('ro-RO', {
    timeZone, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  }).format(new Date(Date.UTC(year, month - 1, day, 12)))
  return `${formatted}, ${time} (ora României)`
}

async function sendEmail(to: string, subject: string, html: string) {
  const apiKey = Deno.env.get('RESEND_API_KEY')
  const from = Deno.env.get('BOOKING_FROM_EMAIL')
  if (!apiKey || !from) return false
  try {
    const response = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ from, to: [to], subject, html }),
    })
    if (!response.ok) console.error('Resend email error', response.status, await response.text())
    return response.ok
  } catch (error) {
    console.error('Resend request failed', error)
    return false
  }
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function tokenHash(token: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
}

async function getBookingByToken(token: string) {
  if (!/^[a-f0-9]{64}$/i.test(token)) return null
  const { data } = await admin.from('bookings')
    .select('id,name,email,date,time,status,manage_token_hash')
    .eq('manage_token_hash', await tokenHash(token))
    .maybeSingle()
  return data
}

async function getAuthenticatedUser(request: Request) {
  const auth = request.headers.get('Authorization')
  if (!auth) return null
  const userClient = createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: auth } } })
  const { data: { user }, error } = await userClient.auth.getUser()
  return error ? null : user
}

async function sendManagementEmail(booking: { id: string; name: string; email: string; date: string; time: string }, origin: string) {
  const token = randomToken()
  const hash = await tokenHash(token)
  const { data: previous } = await admin.from('bookings').select('manage_token_hash').eq('id', booking.id).single()
  const { error } = await admin.from('bookings').update({ manage_token_hash: hash }).eq('id', booking.id)
  if (error) throw error
  const url = new URL('/gestione-programare', origin)
  url.searchParams.set('token', token)
  const safeName = escapeHtml(booking.name)
  const link = escapeHtml(url.toString())
  const date = escapeHtml(dateLabel(booking.date, booking.time))
  const html = `<p>Bună, ${safeName}!</p><p>Programarea ta a fost confirmată pentru <strong>${date}</strong>.</p><p>Din linkul securizat poți reprograma sau anula ședința:</p><p><a href="${link}">Gestionează programarea</a></p><p>Dacă nu ai solicitat această programare, ignoră acest mesaj.</p>`
  const sent = await sendEmail(booking.email, 'Programarea ta a fost confirmată', html)
  if (!sent) await admin.from('bookings').update({ manage_token_hash: previous?.manage_token_hash ?? null }).eq('id', booking.id).eq('manage_token_hash', hash)
  return sent
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response('ok', { headers: corsHeaders })
  if (request.method !== 'POST') return json({ code: 'method_not_allowed' }, 405)

  try {
    const body = await request.json()
    const action = body?.action
    const origin = Deno.env.get('SITE_URL') || request.headers.get('origin') || 'https://rodicachiriches.vercel.app'

    if (action === 'create') {
      const { date, time, name, phone, email, language, message } = body
      if (typeof name !== 'string' || name.trim().length < 2 || typeof phone !== 'string' ||
          typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
          typeof language !== 'string' || !validateSlot(date, time)) {
        return json({ code: 'invalid' }, 400)
      }
      const { data: booking, error } = await admin.from('bookings').insert({
        date, time, name: name.trim(), phone: phone.trim(), email: email.trim(), language,
        message: typeof message === 'string' && message.trim() ? message.trim() : null,
      }).select('id,name,phone,email,date,time,language,message,status').single()
      if (error?.code === '23505') return json({ code: 'slot_taken' }, 409)
      if (error || !booking) {
        console.error('Could not create booking', error)
        return json({ code: 'database_error' }, 500)
      }
      const receivedHtml = `<p>A fost primită o solicitare nouă de programare.</p><p><strong>${escapeHtml(booking.name)}</strong><br>${escapeHtml(dateLabel(booking.date, booking.time))}<br>Telefon: ${escapeHtml(booking.phone)}<br>E-mail: ${escapeHtml(booking.email)}<br>Limbă: ${escapeHtml(booking.language)}</p><p>Status: nouă</p>`
      const notificationSent = await sendEmail(adminEmail, 'Solicitare nouă de programare', receivedHtml)
      await sendEmail(booking.email, 'Am primit cererea ta de programare', `<p>Bună, ${escapeHtml(booking.name)}!</p><p>Am primit cererea ta pentru ${escapeHtml(dateLabel(booking.date, booking.time))}. Îți vom trimite un e-mail după ce programarea este confirmată.</p>`)
      return json({ ok: true, notificationSent })
    }

    if (action === 'details') {
      const booking = await getBookingByToken(body.token)
      if (!booking) return json({ code: 'not_found' }, 404)
      return json({ booking: { name: booking.name, date: booking.date, time: booking.time, status: booking.status } })
    }

    if (action === 'cancel' || action === 'reschedule') {
      const booking = await getBookingByToken(body.token)
      if (!booking || booking.status !== 'confirmed') return json({ code: 'not_manageable' }, 404)
      if (action === 'cancel') {
        const { error } = await admin.from('bookings').update({ status: 'cancelled' }).eq('id', booking.id)
        if (error) throw error
        const sent = await sendEmail(adminEmail, 'Programare anulată de client', `<p>Clientul ${escapeHtml(booking.name)} a anulat programarea din ${escapeHtml(dateLabel(booking.date, booking.time))}.</p>`)
        return json({ booking: { name: booking.name, date: booking.date, time: booking.time, status: 'cancelled' }, notificationSent: sent })
      }

      const { date, time } = body
      if (!validateSlot(date, time)) return json({ code: 'invalid' }, 400)
      const [{ data: blocks, error: blockError }, { data: conflicts, error: conflictError }] = await Promise.all([
        admin.from('availability_blocks').select('time').eq('date', date),
        admin.from('bookings').select('id').eq('date', date).eq('time', time).neq('status', 'cancelled').neq('id', booking.id),
      ])
      if (blockError || conflictError) throw blockError || conflictError
      if ((blocks ?? []).some((block) => block.time === null || block.time === time) || (conflicts ?? []).length) {
        return json({ code: 'unavailable' }, 409)
      }
      const { error } = await admin.from('bookings').update({ date, time }).eq('id', booking.id)
      if (error?.code === '23505') return json({ code: 'unavailable' }, 409)
      if (error) throw error
      await sendEmail(adminEmail, 'Programare reprogramată de client', `<p>Clientul ${escapeHtml(booking.name)} a mutat programarea la ${escapeHtml(dateLabel(date, time))}.</p>`)
      const manageUrl = new URL('/gestione-programare', origin)
      manageUrl.searchParams.set('token', body.token)
      const clientNotified = await sendEmail(booking.email, 'Programarea ta a fost reprogramată', `<p>Bună, ${escapeHtml(booking.name)}!</p><p>Programarea ta a fost mutată pentru ${escapeHtml(dateLabel(date, time))}.</p><p><a href="${escapeHtml(manageUrl.toString())}">Gestionează programarea</a></p>`)
      return json({ booking: { name: booking.name, date, time, status: 'confirmed' }, notificationSent: clientNotified })
    }

    if (action === 'confirm') {
      if (!await getAuthenticatedUser(request)) return json({ code: 'unauthorized' }, 401)
      const { data: booking, error } = await admin.from('bookings').select('id,name,email,date,time,status').eq('id', body.bookingId).single()
      if (error || !booking || booking.status !== 'confirmed' || !booking.email) return json({ code: 'not_manageable' }, 400)
      const sent = await sendManagementEmail(booking, origin)
      return sent ? json({ ok: true }) : json({ code: 'email_not_configured' }, 503)
    }

    return json({ code: 'unknown_action' }, 400)
  } catch (error) {
    console.error('booking-management error', error)
    return json({ code: 'internal_error' }, 500)
  }
})
