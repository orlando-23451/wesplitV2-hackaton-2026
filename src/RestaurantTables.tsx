import { useState } from 'react'
import { PaymentCard } from './PaymentCard'
import { readChargeBatch, saveChargeBatch, useChargeBatch, useChargeBatches, type SharedPayment } from './chargeBatch'
import { money } from './payment'
import { isTablePaid, type TableRecord } from './restaurantTableStore'

const dateFormat = new Intl.DateTimeFormat('es-MX', { dateStyle: 'short', timeStyle: 'short' })

function RecordDate({ record }: { record: TableRecord }) {
  return <time dateTime={record.createdAt}>{dateFormat.format(new Date(record.createdAt))}</time>
}

export function RestaurantTables({ records, onNewTable, onOpen }: {
  records: TableRecord[]
  onNewTable: () => void
  onOpen: (record: TableRecord) => void
}) {
  const [showClosed, setShowClosed] = useState(false)
  const batches = useChargeBatches(records.map((record) => record.path))
  const accounts = records.map((record, index) => {
    const batch = batches[index]
    return { record, batch, paid: isTablePaid(record, batch) }
  })
  const activeCount = accounts.filter(({ paid }) => !paid).length
  const visibleRecords = accounts.filter(({ paid }) => paid === showClosed)

  return (
    <>
      <div className="row tables-heading">
        <div>
          <h1>Mesas del turno</h1>
          <p className="subtitle">Consulta las cuentas de tus mesas o abre una nueva.</p>
        </div>
        <button className="table-action table-action-primary" type="button" onClick={onNewTable}>
          <span aria-hidden="true">＋ </span>Nueva mesa
        </button>
      </div>

      <div className="navigation table-filters" role="group" aria-label="Estado de las mesas">
        <button type="button" aria-pressed={!showClosed} onClick={() => setShowClosed(false)}>
          Activas ({activeCount})
        </button>
        <button type="button" aria-pressed={showClosed} onClick={() => setShowClosed(true)}>
          Cerradas ({records.length - activeCount})
        </button>
      </div>

      {visibleRecords.length ? (
        <div className="table-grid">
          {visibleRecords.map(({ record, batch, paid }) => (
            <article className="card table-card" key={record.path}>
              <div className="row table-card-heading">
                <div>
                  <h2>Mesa {record.tableNumber}</h2>
                  <RecordDate record={record} />
                  {record.attendedBy && <p>Atendió {record.attendedBy}</p>}
                </div>
                <span className="table-status" data-paid={paid}>
                  {paid ? 'Pagado' : batch?.payments.some((payment) => payment.paid) ? 'Parcial' : 'Pendiente'}
                </span>
              </div>
              <strong className="table-total">{money((record.consumptionCents + (batch?.tipCents ?? 0)) / 100)}</strong>
              <button className="table-action" type="button" onClick={() => onOpen(record)}>
                Ver cobros <span aria-hidden="true">→</span>
              </button>
            </article>
          ))}
        </div>
      ) : (
        <p className="card table-empty">
          {showClosed ? 'Aún no tienes mesas cerradas.' : 'Aún no tienes mesas activas.'}
        </p>
      )}
    </>
  )
}

export function TableDetail({ record, records, onOpen, onTogglePaid, onBack }: {
  record: TableRecord
  records: TableRecord[]
  onOpen: (record: TableRecord) => void
  onTogglePaid: () => void
  onBack: () => void
}) {
  const number = (value: string) => value.replace(/^0+(?=\d)/, '')
  const history = records.filter((item) => number(item.tableNumber) === number(record.tableNumber))
  const historyBatches = useChargeBatches(history.map((item) => item.path))

  const batch = useChargeBatch(record.path)
  const tipCents = batch?.tipCents ?? 0
  const totalCents = record.consumptionCents + tipCents
  const amount = money(totalCents / 100)
  const mode = batch?.mode === 'split' ? 'Pago dividido' : 'Pago único'
  const payments = batch?.payments ?? [{
    href: record.path,
    label: 'Pago único',
    amountCents: record.consumptionCents,
    paid: Boolean(record.paidAt),
  }]
  const paidCount = payments.filter((payment) => payment.paid).length
  const paidCents = payments.reduce((sum, payment) => sum + (payment.paid ? payment.amountCents : 0), 0)
  const progress = Math.round(paidCents / totalCents * 100)
  const isClosed = isTablePaid(record, batch)
  const [shareLink, setShareLink] = useState('')
  const [message, setMessage] = useState('')
  const href = new URL(record.path, window.location.origin).href

  function togglePaid(payment: SharedPayment) {
    if (!batch) {
      onTogglePaid()
      return
    }
    try {
      const latest = readChargeBatch(record.path)
      if (!latest?.payments.some((item) => item.href === payment.href)) return
      saveChargeBatch(record.path, {
        ...latest,
        payments: latest.payments.map((item) =>
          item.href === payment.href ? { ...item, paid: !item.paid } : item,
        ),
      })
      setMessage('')
    } catch {
      setMessage('No se pudo guardar el estado del cobro.')
    }
  }

  async function shareAccount() {
    setShareLink(href)
    setMessage('')
    try {
      await navigator.clipboard.writeText(href)
      setMessage('Enlace copiado.')
    } catch {
      setMessage('Copia el enlace de la cuenta para compartirlo.')
    }
  }

  return (
    <div className="stack table-detail">
      <header className="charge-header">
        <div className="charge-header-start">
          <button className="table-action charge-outline charge-back" type="button" onClick={onBack} aria-label="Volver a Mesas">
            <span aria-hidden="true">←</span>
          </button>
          <div>
            <div className="charge-title">
              <h1>Mesa {record.tableNumber}</h1>
              <span className="table-status" data-closed={isClosed}>
                {isClosed ? 'Mesa cerrada' : 'Cobro activo'}
              </span>
            </div>
            <p className="subtitle">{paidCount} de {payments.length} cobros pagados · {mode}</p>
          </div>
        </div>
        <div className="table-detail-actions">
          <button className="table-action charge-outline" type="button" disabled>Editar</button>
          <button className="table-action charge-outline" type="button" onClick={shareAccount}>Compartir cuenta</button>
        </div>
      </header>
      <div className="charge-columns">
        <section className="card charge-summary" aria-label="Resumen de la cuenta">
          <h2>Total de la cuenta</h2>
          <strong className="charge-total">{amount}</strong>
          <div className="row charge-collected">
            <span>Cobrado: {money(paidCents / 100)}</span><span>{progress}%</span>
          </div>
          <progress value={progress} max={100} aria-label="Porcentaje de cobros marcados como pagados">{progress}%</progress>
          <div className="row charge-line"><span>Por cobrar</span><strong>{money((totalCents - paidCents) / 100)}</strong></div>
          <div className="charge-breakdown">
            <div className="row charge-line"><span>Consumo</span><span>{money(record.consumptionCents / 100)}</span></div>
            <div className="row charge-line"><span>Propina</span><span>{money(tipCents / 100)}</span></div>
          </div>
        </section>
        <section className="charge-payments" aria-labelledby="charge-payments-title">
          <div className="row charge-payment-heading">
            <h2 id="charge-payments-title">{mode}</h2>
            <small>Toca QR para ver la cuenta</small>
          </div>
          <div className="charge-payment-grid">
            {payments.map((payment) => (
              <PaymentCard
                key={payment.href}
                payment={payment}
                reference={`Mesa ${record.tableNumber}`}
                onTogglePaid={() => togglePaid(payment)}
              />
            ))}
          </div>
          {payments.length === 0 && <p className="subtitle">El cliente aún no ha generado los QR de esta cuenta.</p>}
          {shareLink && (
            <label className="field charge-share">
              Enlace de la cuenta
              <input value={shareLink} readOnly onFocus={(event) => event.currentTarget.select()} />
            </label>
          )}
          <p className="charge-notice" role="status">{message}</p>
        </section>
      </div>
      <section className="card stack" aria-label="Historial de la mesa">
        <h2>Historial de la mesa</h2>
        <ul className="table-history">
          {history.map((item, index) => (
            <li key={item.path}>
              <button
                type="button"
                aria-current={item.path === record.path ? 'true' : undefined}
                onClick={() => onOpen(item)}
              >
                <span><strong>{index === 0 ? 'Registro más reciente' : 'Registro anterior'}</strong><RecordDate record={item} /></span>
                <span><strong>{money((item.consumptionCents + (historyBatches[index]?.tipCents ?? 0)) / 100)}</strong><small>{isTablePaid(item, historyBatches[index]) ? 'Cerrada' : 'Activa'}</small></span>
              </button>
            </li>
          ))}
        </ul>
      </section>
    </div>
  )
}
