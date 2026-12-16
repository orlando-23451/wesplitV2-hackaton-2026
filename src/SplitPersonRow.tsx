import trashIcon from './assets/basura.png'
import { amountPattern } from './payment'

export function SplitPersonRow({ label, phone, amount, onPhoneChange, onAmountChange, onRemove, canRemove }: {
  label: string
  phone: string
  amount: string
  onPhoneChange: (phone: string) => void
  onAmountChange: (amount: string) => void
  onRemove: () => void
  canRemove: boolean
}) {
  return (
    <fieldset className="person-fields">
      <legend>{label}</legend>
      <label className="field">
        Número telefónico
        <input type="tel" placeholder="+52 33 1234 5678" value={phone} onChange={(event) => onPhoneChange(event.target.value)} />
      </label>
      <label className="field">
        Monto
        <span className="currency-field person-amount">
          <input
            inputMode="decimal"
            value={amount}
            placeholder="0.00"
            onChange={(event) => {
              const value = event.target.value
              if (amountPattern.test(value)) onAmountChange(value)
            }}
            onDoubleClick={(event) => event.currentTarget.select()}
          />
          <small>MXN</small>
        </span>
      </label>
      <button
        type="button"
        className="remove-person"
        aria-label={`Eliminar ${label.toLowerCase()}`}
        title={`Eliminar ${label.toLowerCase()}`}
        disabled={!canRemove}
        onClick={onRemove}
      >
        <img src={trashIcon} width="20" height="20" alt="" />
      </button>
    </fieldset>
  )
}
