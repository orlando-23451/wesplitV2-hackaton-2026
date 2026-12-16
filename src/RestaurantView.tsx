import { saveChargeBatch } from './chargeBatch'
import { absolute, api, connected, type Cuenta } from './backend'
import { useEffect, useState } from 'react'
import { toDataURL } from 'qrcode'
import { useChargeBatches } from './chargeBatch'
import { createDemoChargeUrl } from './demoCharge'
import { amountPattern, pesos, toCents } from './payment'
import { RestaurantTables, TableDetail } from './RestaurantTables'
import { isTablePaid, readTableRecords, saveTableRecords, type TableRecord } from './restaurantTableStore'
import './RestaurantView.css'

export function RestaurantView({ waiterPhone, onLogout }: { waiterPhone: string; onLogout: () => void }) {
  const [section, setSection] = useState<'new' | 'tables' | 'detail'>('new')
  const [selectedPath, setSelectedPath] = useState('')
  const [records, setRecords] = useState(() => {
    try {
      return connected ? [] : readTableRecords(waiterPhone)
    } catch {
      return []
    }
  })
  const [storageError, setStorageError] = useState('')
  const [tableNumber, setTableNumber] = useState('')
  const [attendedBy, setAttendedBy] = useState('')
  const [consumptionInput, setConsumptionInput] = useState('')
  const [editingConsumption, setEditingConsumption] = useState(false)
  const [qr, setQr] = useState<{ image: string; href: string } | null>(null)
  const [generatingQr, setGeneratingQr] = useState(false)
  const [qrError, setQrError] = useState('')
  const consumptionCents = toCents(consumptionInput)
  const consumption = consumptionCents / 100
  const canGenerateQr = Boolean(tableNumber) && consumptionCents > 0
  const selectedRecord = records.find((record) => record.path === selectedPath)
  const batches = useChargeBatches(records.map((record) => record.path))
  const activeCount = records.filter((record, index) => !isTablePaid(record, batches[index])).length

  useEffect(() => {
    if (!connected) return
    let active = true
    async function load() {
      try {
        const result = await api<{ cuentas: Cuenta[] }>('mesas?tipo_flujo=restaurante&limit=100')
        if (!active) return
        const rows = result.cuentas.filter(row => row.estatus !== 'cancelada')
        const tables = rows.filter(row => row.tableRecord)
        for (const row of tables) saveChargeBatch(row.tableRecord.path, row.batch)
        setRecords(tables.map(row => row.tableRecord))
        setStorageError('')
      } catch {
        if (active) setStorageError('No se pudo actualizar el historial del servidor.')
      }
    }
    void load()
    const timer = window.setInterval(load, 6000)
    return () => { active = false; clearInterval(timer) }
  }, [])

  function openTables() {
    setSection('tables')
    if (connected) return
    try {
      setRecords(readTableRecords(waiterPhone))
      setStorageError('')
    } catch {
      setStorageError('No se pudo leer el historial de mesas en este navegador.')
    }
  }

  function openRecord(record: TableRecord) {
    setSelectedPath(record.path)
    setSection('detail')
  }

  function toggleRecordPaid(record: TableRecord) {
    try {
      const next = readTableRecords(waiterPhone).map((item) =>
        item.path === record.path ? { ...item, paidAt: item.paidAt ? undefined : new Date().toISOString() } : item,
      )
      saveTableRecords(waiterPhone, next)
      setRecords(next)
      setStorageError('')
    } catch {
      setStorageError('No se pudo actualizar el estado de la mesa en este navegador.')
    }
  }

  function startNewTable() {
    setTableNumber('')
    setAttendedBy('')
    setConsumptionInput('')
    setQr(null)
    setQrError('')
    setSection('new')
  }

  async function generateQr() {
    setGeneratingQr(true)
    setQr(null)
    setQrError('')
    try {
      if (connected) {
        const { cuenta } = await api<{ cuenta: Cuenta }>('mesas', {
          telefono: waiterPhone, tipoFlujo: 'restaurante', tableNumber, attendedBy, consumptionCents, borrador: true,
        })
        const href = absolute(cuenta.tableRecord.path)
        setQr({ href, image: await toDataURL(href, { width: 256, margin: 4 }) })
        setRecords(current => [cuenta.tableRecord, ...current.filter(r => r.path !== cuenta.tableRecord.path)])
        return
      }
      const href = createDemoChargeUrl({ tableNumber, attendedBy, consumptionCents }, window.location.origin)
      const image = await toDataURL(href, { width: 256, margin: 4 })
      const url = new URL(href)
      const record = {
        path: url.pathname + url.search,
        tableNumber,
        attendedBy,
        consumptionCents,
        createdAt: new Date().toISOString(),
      }
      const next = [record, ...readTableRecords(waiterPhone)]
      saveTableRecords(waiterPhone, next)
      setRecords(next)
      setQr({ image, href })
    } catch {
      setQrError('No se pudo generar el QR o guardar la mesa. Intenta de nuevo.')
    } finally {
      setGeneratingQr(false)
    }
  }

  return (
    <>
      <header className="topbar">
        <div className="shell topbar-content restaurant-topbar">
          <div className="brand">
            <span className="brand-icon" aria-hidden="true"><span>$</span></span>
            <div>
              <strong>WeSplit Restaurante</strong>
              <small>Vista de mesero</small>
            </div>
          </div>

          <nav className="navigation restaurant-navigation" aria-label="Mesas">
            <button type="button" aria-current={section === 'new' ? 'page' : undefined} onClick={() => setSection('new')}>
              Nueva mesa
            </button>
            <button type="button" aria-current={section === 'tables' ? 'page' : undefined} onClick={openTables} disabled={generatingQr}>
              Mesas ({activeCount})
            </button>
            {section === 'detail' && selectedRecord && <span aria-current="page">Mesa {selectedRecord.tableNumber}</span>}
          </nav>

          <div className="topbar-actions">
            <span className="integration">CoDi · Pey</span>
            <button type="button" className="logout-button" onClick={onLogout}>Cerrar sesión</button>
          </div>
        </div>
      </header>

      {section !== 'new' && (
        <main className="shell workspace">
          {storageError && <p className="amount-warning" role="alert">{storageError}</p>}
          {section === 'detail' && selectedRecord ? (
            <TableDetail
              key={selectedRecord.path}
              record={selectedRecord}
              records={records}
              onOpen={openRecord}
              onTogglePaid={() => toggleRecordPaid(selectedRecord)}
              onBack={openTables}
            />
          ) : (
            <RestaurantTables records={records} onNewTable={startNewTable} onOpen={openRecord} />
          )}
        </main>
      )}
      {section === 'new' && (
        <main className="shell workspace restaurant-workspace">
          <h1>Nueva mesa</h1>
          <section className="card details restaurant-form" aria-label="Datos de la cuenta">
            <label className="field">
              Número de mesa
              <input
                type="text"
                inputMode="numeric"
                placeholder="00"
                value={tableNumber}
                onChange={(event) => {
                  const value = event.target.value
                  if (/^[0-9]*$/.test(value)) setTableNumber(value)
                }}
              />
            </label>

            <label className="field">
              Atendió
              <input
                type="text"
                name="attendedBy"
                value={attendedBy}
                onChange={(event) => setAttendedBy(event.target.value)}
              />
            </label>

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
                    if (amountPattern.test(value)) setConsumptionInput(value)
                  }}
                  onDoubleClick={(event) => event.currentTarget.select()}
                />
                <small>MXN</small>
              </span>
            </label>

            <button
              type="button"
              className="generate selected restaurant-generate"
              onClick={generateQr}
              disabled={!canGenerateQr || generatingQr}
            >
              {generatingQr ? 'Generando…' : 'Generar Qr'}
            </button>
            {qrError && <p className="amount-warning" role="alert">{qrError}</p>}
            {qr && (
              <figure className="restaurant-qr">
                <a className="restaurant-qr-image-link" href={qr.href} target="_blank" rel="noopener" aria-label="Abrir vista Cliente">
                  <img src={qr.image} width="256" height="256" alt="Código QR de la mesa" />
                </a>
                <figcaption>Enlace de la mesa</figcaption>
                <a className="restaurant-qr-link" href={qr.href} target="_blank" rel="noopener">
                  Ver Qr
                </a>
              </figure>
            )}
          </section>
        </main>
      )}
    </>
  )
}
