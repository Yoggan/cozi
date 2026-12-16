import { money } from "@/lib/cozi";

const PAYMENTS = [
  { handle: "@ana.lu", cents: 35_000, received: true },
  { handle: "@dani_mx", cents: 18_000, received: true },
  { handle: "@jorgezazueta", cents: 8550, received: false },
  { handle: "@mar.rz", cents: 21_250, received: true },
  { handle: "@cafe.musgo", cents: 6400, received: false },
  { handle: "@sofi.rmz", cents: 125_000, received: true },
  { handle: "@dani.p", cents: 37_000, received: false },
  { handle: "@luisa.cm", cents: 9500, received: true },
];

function PaymentList({ hidden = false }: { hidden?: boolean }) {
  return (
    <ul className="mq-list" aria-hidden={hidden ? "true" : undefined}>
      {PAYMENTS.map((payment) => (
        <li key={payment.handle}>
          <span className="h">{payment.handle}</span>
          <span className={payment.received ? "amt in" : "amt"}>
            {payment.received ? `+${money(payment.cents)}` : money(payment.cents)}
          </span>
        </li>
      ))}
    </ul>
  );
}

export function Marquee() {
  return (
    <div
      className="marquee"
      tabIndex={0}
      role="region"
      aria-label="Pagos de ejemplo en Cozi. Se pausa al pasar el cursor o al enfocar."
    >
      <div className="mq-track">
        <PaymentList />
        <PaymentList hidden />
      </div>
    </div>
  );
}
