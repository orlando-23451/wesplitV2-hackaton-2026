import { absolute, api, connected, type Cuenta } from './backend'
import { useEffect, useRef, useState } from 'react'
import { toDataURL } from 'qrcode'
import { createEventPaymentUrl } from './demoCharge'
import { readEvents, saveEvent, toggleEventPayment } from './eventStore'
import { PaymentQrPreview } from './PaymentQrPreview'
import { amountPattern, money, paymentModes, pesos, toCents, type PaymentMode } from './payment'
import { EventDetail, SavedEvents } from './SavedEvents'
import { SplitPersonRow } from './SplitPersonRow'
import './EventView.css'

type Person = { id: number; phone: string; amountInput?: string }
type PaymentQr = { href: string; image: string; amountCents: number; label: string }

export function EventView({ organizerPhone, onLogout }: { organizerPhone: string; onLogout: () => void }) {
  const [showEvents, setShowEvents] = useState(false)
  const [selectedEventId, setSelectedEventId] = useState('')
  const [events, setEvents] = useState(() => {
    try {
      return connected ? [] : readEvents(organizerPhone)
    } catch {
      return []
    }
  })
  const [historyError, setHistoryError] = useState('')
  const selectedEvent = events.find((event) => event.id === selectedEventId)
  const [eventName, setEventName] = useState('')
  const [consumptionInput, setConsumptionInput] = useState('')
  const [editingConsumption, setEditingConsumption] = useState(false)
  const [paymentMode, setPaymentMode] = useState<PaymentMode>('single')
  const [people, setPeople] = useState<Person[]>([{ id: 1, phone: '' }])
  const [codes, setCodes] = useState<PaymentQr[]>([])
  const [generatingQr, setGeneratingQr] = useState(false)
  const [qrError, setQrError] = useState('')
  const qrGeneration = useRef(0)
  const isSplit = paymentMode === 'split'
  const consumptionCents = toCents(consumptionInput)
  const consumption = consumptionCents / 100
  const shareCents = Math.floor(consumptionCents / people.length)
  const remainder = consumptionCents % people.length

  const hasManualAmounts = people.some(({ amountInput }) => amountInput !== undefined)
  const amounts = people.map(({ amountInput }, index) =>
    amountInput ?? ((shareCents + (index < remainder ? 1 : 0)) / 100).toFixed(2),
  )
  const splitCents = amounts.map(toCents)
  const assignedCents = splitCents.reduce((sum, amount) => sum + amount, 0)
  const missingCents = consumptionCents - assignedCents
  const paymentAmounts = isSplit ? splitCents : [consumptionCents]
  const hasZeroAmount = paymentAmounts.some((amount) => amount <= 0)
  const canGenerate = !hasZeroAmount && (!isSplit || missingCents === 0)

  function clearQrs() {
    qrGeneration.current += 1
    setCodes([])
    setQrError('')
    setGeneratingQr(false)
  }

  useEffect(() => {
    if (!connected) return
    let active = true
    async function load() {
      try {
        const result = await api<{ cuentas: Cuenta[] }>('mesas?tipo_flujo=evento&limit=100')
        if (!active) return
        const rows = result.cuentas.filter(row => row.estatus !== 'cancelada')
        setEvents(rows.map(row => ({
          id: row.id, name: row.nombre_evento, createdAt: row.created_at, mode: row.batch.mode,
          totalCents: row.total_centavos, payments: row.batch.payments.map(item => ({ ...item, path: item.href })),
        })))
        setHistoryError('')
      } catch {
        if (active) setHistoryError('No se pudo actualizar el historial del servidor.')
      }
    }
    void load()
    const timer = window.setInterval(load, 6000)
    return () => { active = false; clearInterval(timer) }
  }, [])

  function openEvents() {
    setShowEvents(true)
    setSelectedEventId('')
    try {
      if (!connected) setEvents(readEvents(organizerPhone))
      setHistoryError('')
    } catch {
      setHistoryError('No se pudieron leer los eventos guardados.')
    }
  }

  function toggleSavedPayment(eventId: string, paymentPath: string) {
    try {
      setEvents(toggleEventPayment(organizerPhone, eventId, paymentPath))
      setHistoryError('')
    } catch {
      setHistoryError('No se pudo guardar el estado del cobro.')
    }
  }

  function resetForm() {
    setEventName('')
    setConsumptionInput('')
    setEditingConsumption(false)
    setPaymentMode('single')
    setPeople([{ id: 1, phone: '' }])
  }

  function startNewEvent() {
    clearQrs()
    resetForm()
    setShowEvents(false)
  }

  async function generateQr() {
    if (!canGenerate) return
    const generation = ++qrGeneration.current
    setCodes([])
    setQrError('')
    setGeneratingQr(true)
    try {
      if (connected) {
        const { cuenta } = await api<{ cuenta: Cuenta }>('mesas', {
          telefono: organizerPhone, tipoFlujo: 'evento', eventName, consumptionCents, mode: paymentMode,
          payments: paymentAmounts.map((amountCents,i) => ({
            amountCents, phone: people[i]?.phone, amountInput: isSplit ? people[i]?.amountInput : null,
          })),
        })
        const items = await Promise.all(cuenta.batch.payments.map(async item => {
          const href = absolute(item.href)
          return { ...item, href, image: await toDataURL(href, { width: 256, margin: 4 }) }
        }))
        resetForm()
        setCodes(items)
        return
      }
      const payments = await Promise.all(paymentAmounts.map(async (amountCents, index) => {
        const href = createEventPaymentUrl(eventName, amountCents, window.location.origin)
        const image = await toDataURL(href, { width: 256, margin: 4 })
        return { href, image, amountCents, label: isSplit ? `Persona ${index + 1}` : 'Pago único' }
      }))
      if (generation !== qrGeneration.current) return
      const id = new URL(payments[0].href).pathname
      const saved = saveEvent(organizerPhone, {
        id,
        name: eventName.trim() || 'Evento',
        createdAt: new Date().toISOString(),
        mode: paymentMode,
        totalCents: consumptionCents,
        payments: payments.map(({ href, amountCents, label }) => {
          const url = new URL(href)
          return { path: url.pathname + url.search, amountCents, label }
        }),
      })
      setEvents(saved)
      resetForm()
      setCodes(payments)
    } catch {
      if (generation === qrGeneration.current) {
        setQrError('No se pudieron generar los QR o guardar el evento. Intenta de nuevo.')
      }
    } finally {
      if (generation === qrGeneration.current) setGeneratingQr(false)
    }
  }

  function updatePerson(id: number, change: Partial<Pick<Person, 'phone' | 'amountInput'>>) {
    clearQrs()
    setPeople((current) => current.map((person) =>
      person.id === id ? { ...person, ...change } : person,
    ))
  }

  function removePerson(id: number) {
    if (people.length <= 1) return
    clearQrs()
    setPeople((current) => current.length > 1 ? current.filter((person) => person.id !== id) : current)
  }

  return (
    <>
      <header className="topbar">
        <div className="shell topbar-content">
          <div className="brand">
            <span className="brand-icon" aria-hidden="true"><span>$</span></span>
            <div>
              <strong>WeSplit Evento</strong>
              <small>Vista Evento</small>
            </div>
          </div>

          <nav className="navigation event-navigation" aria-label="Eventos">
            <button type="button" aria-current={!showEvents ? 'page' : undefined} onClick={startNewEvent}>
              Nuevo Evento
            </button>
            <button type="button" aria-current={showEvents ? 'page' : undefined} onClick={openEvents}>
              Eventos ({events.length})
            </button>
          </nav>

          <div className="topbar-actions">
            <span className="integration">CoDi · Pey</span>
            <button type="button" className="logout-button" onClick={onLogout}>Cerrar sesión</button>
          </div>
        </div>
      </header>

      {showEvents && (
        <main className="shell workspace">
          {historyError && <p className="amount-warning" role="alert">{historyError}</p>}
          {selectedEvent ? (
            <EventDetail
              key={selectedEvent.id}
              event={selectedEvent}
              onBack={openEvents}
              onTogglePaid={(path) => toggleSavedPayment(selectedEvent.id, path)}
            />
          ) : (
            <SavedEvents events={events} onNew={startNewEvent} onOpen={(event) => setSelectedEventId(event.id)} />
          )}
        </main>
      )}
      <main className="shell workspace" hidden={showEvents}>
        <h1>Nuevo Evento</h1>
        <p className="subtitle">Configura el consumo y divide la cuenta antes de enviar los cobros.</p>

        <div className="columns">
          <div className="stack">
            <section className="card details" aria-label="Datos de la cuenta">
              <label className="field">
                Nombre del evento
                <input
                  type="text"
                  value={eventName}
                  onChange={(event) => {
                    clearQrs()
                    setEventName(event.target.value)
                  }}
                />
              </label>

              <div className="choices payment-modes" role="group" aria-label="Forma de pago">
                {paymentModes.map(({ value, label }) => (
                  <button
                    key={value}
                    type="button"
                    className={paymentMode === value ? 'selected' : undefined}
                    aria-pressed={paymentMode === value}
                    onClick={() => {
                      if (value === paymentMode) return
                      clearQrs()
                      setPaymentMode(value)
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>

              <label className="field">
                Consumo total
                <span className="currency-field">
                  <input
                    inputMode="decimal"
                    placeholder="$0.00"
                    value={editingConsumption || !consumptionInput ? consumptionInput : pesos.format(consumption)}
                    onFocus={() => setEditingConsumption(true)}
                    onBlur={() => setEditingConsumption(false)}
                    onChange={(event) => {
                      const value = event.target.value
                      if (!amountPattern.test(value)) return
                      clearQrs()
                      setConsumptionInput(value)
                    }}
                    onDoubleClick={(event) => event.currentTarget.select()}
                  />
                  <small>MXN</small>
                </span>
              </label>
            </section>

            {isSplit && (
              <section className="card" aria-labelledby="people-title">
                <div className="row people-header">
                  <div>
                    <h2 id="people-title">Personas</h2>
                    <p>{hasManualAmounts ? 'División personalizada' : 'División equitativa'}</p>
                  </div>
                  <div className="stepper">
                    <button
                      type="button"
                      aria-label="Quitar última persona"
                      disabled={people.length === 1}
                      onClick={() => removePerson(people[people.length - 1].id)}
                    >
                      −
                    </button>
                    <span aria-live="polite">{people.length}</span>
                    <button
                      type="button"
                      className="selected"
                      aria-label="Agregar persona"
                      onClick={() => {
                        clearQrs()
                        setPeople((current) => [...current, { id: (current.at(-1)?.id ?? 0) + 1, phone: '' }])
                      }}
                    >
                      +
                    </button>
                  </div>
                </div>

                <div className="people-fields">
                  {people.map(({ id, phone }, index) => (
                    <SplitPersonRow
                      key={id}
                      label={`Persona ${index + 1}`}
                      phone={phone}
                      amount={amounts[index]}
                      onPhoneChange={(value) => updatePerson(id, { phone: value })}
                      onAmountChange={(value) => updatePerson(id, { amountInput: value })}
                      onRemove={() => removePerson(id)}
                      canRemove={people.length > 1}
                    />
                  ))}
                </div>
              </section>
            )}
          </div>

          <aside className="stack" aria-label="Resumen del cobro">
            <section className="card summary" aria-label="Total de la cuenta">
              <div className="row total"><h2>Total de la cuenta</h2><strong>{money(consumptionCents / 100)}</strong></div>
              {isSplit && (
                <div className="row share">
                  <div>
                    {hasManualAmounts ? 'Monto asignado' : 'Monto por persona'}
                    <small>{people.length} {people.length === 1 ? 'persona' : 'personas'}</small>
                  </div>
                  {hasManualAmounts ? <strong>{money(assignedCents / 100)}</strong> : (
                    <strong>
                      {remainder ? `${pesos.format(shareCents / 100)} – ` : ''}
                      {money((shareCents + (remainder ? 1 : 0)) / 100)}
                    </strong>
                  )}
                </div>
              )}
              <div role="status">
                {isSplit && missingCents > 0 && (
                  <p className="amount-warning">Falta {money(missingCents / 100)} por cobrar</p>
                )}
                {isSplit && missingCents < 0 && (
                  <p className="amount-warning">Los montos superan el total por {money(-missingCents / 100)}.</p>
                )}
                {isSplit && consumptionCents > 0 && missingCents === 0 && hasZeroAmount && (
                  <p className="amount-warning">Asigna un monto mayor a cero a cada persona.</p>
                )}
              </div>
              <button
                type="button"
                className="generate selected event-generate"
                onClick={generateQr}
                disabled={!canGenerate || generatingQr}
              >
                {generatingQr ? 'Generando…' : 'Generar QR'}
              </button>
              {qrError && <p className="amount-warning" role="alert">{qrError}</p>}
              {codes.length > 0 && (
                <div className="payment-codes" aria-label="Enlaces de cobro">
                  <h2>QR del evento guardado</h2>
                  {codes.map(({ href, image, amountCents, label }) => (
                    <PaymentQrPreview key={href} href={href} amountCents={amountCents} label={label} initialImage={image} />
                  ))}
                </div>
              )}
            </section>
          </aside>
        </div>
      </main>
    </>
  )
}
