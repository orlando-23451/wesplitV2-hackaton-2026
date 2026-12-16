import { api, connected } from './backend'
import { useEffect, useRef, useState } from 'react'
import { toDataURL } from 'qrcode'
import { readChargeBatch, saveChargeBatch, useChargeBatch } from './chargeBatch'
import { createDemoChargeUrl, readDemoCharge, type DemoCharge } from './demoCharge'
import { amountPattern, money, paymentModes, pesos, toCents, type PaymentMode } from './payment'
import { PaymentQrPreview } from './PaymentQrPreview'
import { SplitPersonRow } from './SplitPersonRow'
import './CustomerView.css'

const tipOptions = [0, 10, 15, 20, 'Otro'] as const

type Person = { id: number; phone: string; amountInput?: string }

type PaymentQr = { href: string; image: string; amountCents: number; label: string }

function CustomerHeader() {
  return (
    <header className="topbar">
      <div className="shell topbar-content customer-topbar">
        <div className="brand">
          <span className="brand-icon" aria-hidden="true"><span>$</span></span>
          <div>
            <strong>WeSplit Restaurante</strong>
            <small>Vista cliente</small>
          </div>
        </div>

        <span className="integration">CoDi · Pey</span>
      </div>
    </header>
  )
}

export function CustomerView() {
  const charge = readDemoCharge(window.location.search)

  if (charge?.individual) {
    return (
      <>
        <CustomerHeader />
        <main className="shell workspace">
          <section className="card stack customer-individual" aria-label="Pago individual de prueba">
            <h1>Pago individual</h1>
            <p>Mesa {charge.tableNumber}</p>
            {charge.attendedBy && <p>Atendió {charge.attendedBy}</p>}
            <div className="row total">
              <h2>Monto a pagar</h2>
              <strong>{money(charge.consumptionCents / 100)}</strong>
            </div>
            <p className="subtitle">Cobro de prueba</p>
          </section>
        </main>
      </>
    )
  }

  return <CustomerAccount charge={charge} />
}

export function CustomerAccount({ charge }: { charge: DemoCharge | null }) {
  const path = window.location.pathname
  const batch = useChargeBatch(connected ? '' : path)
  const hasPaidCharges = batch?.payments.some((payment) => payment.paid) ?? false
  const [tipOption, setTipOption] = useState<(typeof tipOptions)[number]>(batch?.tipOption ?? 10)
  const [customTip, setCustomTip] = useState(() =>
    batch?.tipOption === 'Otro' ? (batch.tipCents / 100).toFixed(2) : '',
  )
  const [editingTip, setEditingTip] = useState(false)
  const [paymentMode, setPaymentMode] = useState<PaymentMode>(batch?.mode ?? 'single')
  const [people, setPeople] = useState<Person[]>(() =>
    batch?.amountInputs?.length
      ? batch.amountInputs.map((amountInput, index) => ({ id: index + 1, phone: '', amountInput: amountInput ?? undefined }))
      : [{ id: 1, phone: '' }],
  )
  const [codes, setCodes] = useState<PaymentQr[]>([])
  const [generatingQr, setGeneratingQr] = useState(false)
  const [qrError, setQrError] = useState('')
  const qrGeneration = useRef(0)
  const updateDraft = useRef(false)
  const isSplit = paymentMode === 'split'
  const consumptionCents = charge?.consumptionCents ?? 0
  const consumption = consumptionCents / 100
  const customTipCents = toCents(customTip)
  const tipCents = tipOption === 'Otro' ? customTipCents : Math.round(consumptionCents * tipOption / 100)
  const totalCents = consumptionCents + tipCents
  const shareCents = Math.floor(totalCents / people.length)
  const remainder = totalCents % people.length

  const hasManualAmounts = people.some(({ amountInput }) => amountInput !== undefined)
  const amounts = people.map(({ amountInput }, index) =>
    amountInput ?? ((shareCents + (index < remainder ? 1 : 0)) / 100).toFixed(2),
  )
  const splitCents = amounts.map(toCents)
  const assignedCents = splitCents.reduce((sum, amount) => sum + amount, 0)
  const missingCents = totalCents - assignedCents
  const paymentAmounts = isSplit ? splitCents : [totalCents]
  const hasZeroAmount = paymentAmounts.some((amount) => amount <= 0)
  const canGenerate = !hasZeroAmount && (!isSplit || missingCents === 0)

  useEffect(() => {
    if (connected || !charge || !updateDraft.current) return
    updateDraft.current = false
    try {
      if (readChargeBatch(path)?.payments.some((payment) => payment.paid)) return
      saveChargeBatch(path, {
        mode: paymentMode, tipCents, tipOption,
        amountInputs: people.map(({ amountInput }) => amountInput ?? null),
        payments: [],
      })
    } catch {
      const generation = qrGeneration.current
      queueMicrotask(() => {
        if (generation === qrGeneration.current) {
          setQrError('No se pudo actualizar la cuenta del mesero en este navegador.')
        }
      })
    }
  }, [charge, path, paymentMode, tipCents, people, customTip, tipOption])

  function clearQrs() {
    updateDraft.current = true
    qrGeneration.current += 1
    setCodes([])
    setQrError('')
    setGeneratingQr(false)
  }

  async function generateQr() {
    if (!charge || !canGenerate || hasPaidCharges) return
    const generation = ++qrGeneration.current
    setGeneratingQr(true)
    setCodes([])
    setQrError('')
    try {
      if (connected) {
        const token = path.split('/').filter(Boolean).pop()
        await api('cuenta?token=' + token, {
          mode: paymentMode, tipCents, tipOption,
          payments: paymentAmounts.map((amountCents,i) => ({
            amountCents, phone: people[i]?.phone, amountInput: isSplit ? people[i]?.amountInput : null,
          })),
        })
        window.location.reload()
        return
      }
      const codes = await Promise.all(paymentAmounts.map(async (amountCents, index) => {
        const href = createDemoChargeUrl({
          ...charge,
          consumptionCents: amountCents,
          individual: true,
        }, window.location.origin)
        const image = await toDataURL(href, { width: 256, margin: 4 })
        const label = isSplit ? `Comensal ${index + 1}` : 'Pago único'
        return { href, image, amountCents, label }
      }))
      if (generation !== qrGeneration.current) return
      if (readChargeBatch(path)?.payments.some((payment) => payment.paid)) {
        setQrError('Ya hay cobros marcados como pagados en esta cuenta.')
        return
      }
      saveChargeBatch(path, {
        mode: paymentMode,
        tipCents,
        tipOption,
        amountInputs: people.map(({ amountInput }) => amountInput ?? null),
        payments: codes.map(({ href, label, amountCents }) => ({ href, label, amountCents, paid: false })),
      })
      setCodes(codes)
    } catch {
      if (generation === qrGeneration.current) {
        setQrError('No se pudieron generar los códigos QR. Intenta de nuevo.')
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
      <CustomerHeader />

      <main className="shell workspace">
        <h1>Cuenta</h1>
        <p className="subtitle">Configura el consumo y divide la cuenta antes de enviar los cobros.</p>

        {hasPaidCharges && <p className="amount-warning">La cuenta tiene cobros pagados y quedó bloqueada para edición.</p>}
        <fieldset className="columns customer-controls" disabled={hasPaidCharges} aria-label="Cuenta del cliente">
          <div className="stack">
            <section className="card details customer-account" aria-label="Datos de la cuenta">
              <label className="field">
                Número de mesa
                <input
                  type="text"
                  placeholder="00"
                  value={charge?.tableNumber ?? ''}
                  readOnly
                  tabIndex={-1}
                />
              </label>

              <label className="field">
                Atendió
                <input
                  type="text"
                  name="attendedBy"
                  value={charge?.attendedBy ?? ''}
                  readOnly
                  tabIndex={-1}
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
                    placeholder="$0.00"
                    value={charge ? pesos.format(consumption) : ''}
                    readOnly
                    tabIndex={-1}
                  />
                  <small>MXN</small>
                </span>
              </label>
              <div>
                <div className="row customer-tip-heading">
                  <span>Propina opcional</span>
                  <span>+{money(tipCents / 100)}</span>
                </div>
                <div className="choices customer-tip-options" role="group" aria-label="Propina opcional">
                  {tipOptions.map((option) => (
                    <button
                      key={option}
                      type="button"
                      className={tipOption === option ? 'selected' : undefined}
                      aria-pressed={tipOption === option}
                      onClick={() => {
                        if (option === tipOption) return
                        clearQrs()
                        setTipOption(option)
                      }}
                    >
                      {option === 'Otro' ? option : `${option}%`}
                    </button>
                  ))}
                </div>
                {tipOption === 'Otro' && (
                  <label className="field customer-custom-tip">
                    Monto deseado
                    <span className="currency-field">
                      <input
                        inputMode="decimal"
                        placeholder="$0.00"
                        value={editingTip || !customTip ? customTip : pesos.format(customTipCents / 100)}
                        onFocus={() => setEditingTip(true)}
                        onBlur={() => setEditingTip(false)}
                        onChange={(event) => {
                          const value = event.target.value
                          if (!amountPattern.test(value)) return
                          clearQrs()
                          setCustomTip(value)
                        }}
                        onDoubleClick={(event) => event.currentTarget.select()}
                      />
                      <small>MXN</small>
                    </span>
                  </label>
                )}
              </div>
            </section>

            {isSplit && (
              <section className="card" aria-labelledby="people-title">
                <div className="row people-header">
                  <div>
                    <h2 id="people-title">Comensales</h2>
                    <p>{hasManualAmounts ? 'División personalizada' : 'División equitativa'}</p>
                  </div>
                  <div className="stepper">
                    <button
                      type="button"
                      aria-label="Quitar último comensal"
                      disabled={people.length === 1}
                      onClick={() => removePerson(people[people.length - 1].id)}
                    >
                      −
                    </button>
                    <span aria-live="polite">{people.length}</span>
                    <button
                      type="button"
                      className="selected"
                      aria-label="Agregar comensal"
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
                      label={`Comensal ${index + 1}`}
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
              <div className="customer-breakdown">
                <div className="row"><span>Consumo</span><strong>{money(consumption)}</strong></div>
                <div className="row">
                  <span>{tipOption === 'Otro' ? 'Propina Libre' : `Propina (${tipOption}%)`}</span>
                  <strong>{money(tipCents / 100)}</strong>
                </div>
              </div>
              <div className="row total"><h2>Total de la cuenta</h2><strong>{money(totalCents / 100)}</strong></div>
              {isSplit && (
                <div className="row share">
                  <div>
                    {hasManualAmounts ? 'Monto asignado' : 'Monto por comensal'}
                    <small>{people.length} {people.length === 1 ? 'comensal' : 'comensales'}</small>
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
                {isSplit && charge && missingCents === 0 && hasZeroAmount && (
                  <p className="amount-warning">Asigna un monto mayor a cero a cada comensal.</p>
                )}
              </div>
              <button
                type="button"
                className="generate selected customer-generate"
                onClick={generateQr}
                disabled={!charge || !canGenerate || generatingQr}
              >
                {generatingQr ? 'Generando…' : 'Generar QR'}
              </button>
              {qrError && <p className="amount-warning" role="alert">{qrError}</p>}
              {(batch?.payments ?? codes).length > 0 && (
                <div className="payment-codes" aria-label="Códigos QR de prueba">
                  {(batch?.payments ?? codes).map(({ href, amountCents, label }) => (
                    <PaymentQrPreview
                      key={href}
                      href={href}
                      amountCents={amountCents}
                      label={label}
                      initialImage={codes.find((code) => code.href === href)?.image ?? ''}
                    />
                  ))}
                </div>
              )}
            </section>
          </aside>
        </fieldset>
      </main>
    </>
  )
}
