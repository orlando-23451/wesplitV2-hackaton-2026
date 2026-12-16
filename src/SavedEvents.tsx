import { useState } from 'react'
import { PaymentCard } from './PaymentCard'
import type { SavedEvent } from './eventStore'
import { money } from './payment'

const dates = new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' })

export function SavedEvents({ events, onNew, onOpen }: {
  events: SavedEvent[]
  onNew: () => void
  onOpen: (event: SavedEvent) => void
}) {
  return (
    <>
      <div className="row event-list-heading">
        <div>
          <h1>Eventos</h1>
          <p className="subtitle">Consulta los cobros de tus eventos guardados.</p>
        </div>
        <button className="event-list-action" type="button" onClick={onNew}>＋ Nuevo Evento</button>
      </div>
      {events.length === 0 ? (
        <p className="card event-list-empty">Tus eventos aparecerán aquí cuando generes sus QR.</p>
      ) : (
        <div className="event-list">
          {events.map((event) => (
            <article className="card stack event-record" key={event.id}>
              <div>
                <h2>{event.name}</h2>
                <time className="subtitle" dateTime={event.createdAt}>{dates.format(new Date(event.createdAt))}</time>
              </div>
              <div>
                <strong>{money(event.totalCents / 100)}</strong>
                <p className="subtitle">
                  {event.mode === 'split' ? 'Pago dividido' : 'Pago único'} · {event.payments.filter((payment) => payment.paid).length} de {event.payments.length} pagados
                </p>
              </div>
              <button type="button" className="table-action" onClick={() => onOpen(event)}>
                Ver cobros <span aria-hidden="true">→</span>
              </button>
            </article>
          ))}
        </div>
      )}
    </>
  )
}

const filters = [
  { value: 'all', label: 'Todos' },
  { value: 'paid', label: 'Pagados' },
  { value: 'pending', label: 'Pendientes' },
] as const

export function EventDetail({ event, onBack, onTogglePaid }: {
  event: SavedEvent
  onBack: () => void
  onTogglePaid: (paymentPath: string) => void
}) {
  const [filter, setFilter] = useState<typeof filters[number]['value']>('all')
  const paidPayments = event.payments.filter((payment) => payment.paid)
  const paidCents = paidPayments.reduce((sum, payment) => sum + payment.amountCents, 0)
  const progress = event.totalCents > 0 ? Math.round(paidCents / event.totalCents * 100) : 0
  const mode = event.mode === 'split' ? 'Pago dividido' : 'Pago único'
  const counts = { all: event.payments.length, paid: paidPayments.length, pending: event.payments.length - paidPayments.length }
  const payments = event.payments.filter((payment) => filter === 'all' || Boolean(payment.paid) === (filter === 'paid'))

  return (
    <div className="stack table-detail">
      <header className="charge-header">
        <div className="charge-header-start">
          <button className="table-action charge-outline charge-back" type="button" onClick={onBack} aria-label="Volver a Eventos">
            <span aria-hidden="true">←</span>
          </button>
          <div>
            <h1>{event.name}</h1>
            <p className="subtitle">{counts.paid} de {counts.all} cobros pagados · {mode}</p>
          </div>
        </div>
      </header>

      <div className="charge-columns">
        <section className="card charge-summary" aria-label="Resumen del evento">
          <h2>Total del evento</h2>
          <strong className="charge-total">{money(event.totalCents / 100)}</strong>
          <div className="row charge-collected"><span>Cobrado: {money(paidCents / 100)}</span><span>{progress}%</span></div>
          <progress value={progress} max={100} aria-label="Porcentaje del importe marcado como pagado">{progress}%</progress>
          <div className="row charge-line"><span>Por cobrar</span><strong>{money((event.totalCents - paidCents) / 100)}</strong></div>
        </section>

        <section aria-labelledby="event-payments-title">
          <h2 id="event-payments-title">Historial de cobros</h2>
          <div className="navigation event-navigation event-payment-filters" role="group" aria-label="Filtrar por estado">
            {filters.map(({ value, label }) => (
              <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
                {label} ({counts[value]})
              </button>
            ))}
          </div>
          <div className="charge-payment-grid">
            {payments.map((payment) => (
              <PaymentCard
                key={payment.path}
                payment={{ ...payment, href: payment.path, paid: Boolean(payment.paid) }}
                reference={event.name}
                onTogglePaid={() => onTogglePaid(payment.path)}
              />
            ))}
          </div>
          {payments.length === 0 && <p className="subtitle">Aún no hay cobros con este estado.</p>}
        </section>
      </div>
    </div>
  )
}
