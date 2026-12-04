import { useEffect, useState } from "react";
import type { FormEvent, ReactNode } from "react";

import type { RefundPrototypeRole } from "./types";
import { VariantA } from "./variant-a";
import { VariantB } from "./variant-b";
import { VariantC } from "./variant-c";

const variants = [
  { key: "A", label: "Pedido primero", Scene: VariantA },
  { key: "B", label: "Paso a paso", Scene: VariantB },
  { key: "C", label: "Mesa de casos", Scene: VariantC },
] as const;

const roles = { buyer: "Comprador", seller: "Vendedor", support: "Soporte" } as const;

const cases = {
  none: "Sin solicitud",
  requested: "Esperando al vendedor",
  alternative: "Esperando al comprador",
  review: "En revisión de Soporte",
  approved: "Reembolso aprobado",
  quiet: "Cerrada sin confirmación",
  closed: "Solución aceptada",
  denied: "Reembolso denegado",
  resolved: "Reembolso confirmado",
};

const refunds = {
  none: "Sin reembolso",
  routing: "Soporte está coordinando",
  ready: "Esperando al vendedor",
  overdue: "Vencido · seguimiento de Soporte",
  processing: "El proveedor está procesando",
  sent: "Reembolso enviado",
  disputed: "Soporte verifica la recepción",
  confirmed: "Reembolsado",
};

type PrototypeState = {
  request: keyof typeof cases;
  refund: keyof typeof refunds;
  linked: boolean;
  reason: string;
  notes: string;
  evidence: string;
  events: Array<string>;
};

const initial: PrototypeState = {
  request: "none",
  refund: "none",
  linked: false,
  reason: "",
  notes: "",
  evidence: "",
  events: ["Pago del pedido confirmado"],
};

const scenarios = {
  order: initial,
  request: {
    ...initial,
    request: "requested",
    reason: "Pedido incompleto",
    notes: "Solo llegó uno de los dos desayunos.",
    evidence: "foto-del-pedido.jpg",
    events: [...initial.events, "El comprador solicitó un reembolso completo"],
  },
  sent: {
    ...initial,
    refund: "sent",
    events: [...initial.events, "El proveedor privado envió el reembolso completo"],
  },
} satisfies Record<string, typeof initial>;

export type RefundPrototypeVariant = (typeof variants)[number]["key"];

export function readRefundPrototypeVariant(value: unknown): RefundPrototypeVariant | undefined {
  return variants.find(({ key }) => key === value)?.key;
}

export function RefundPrototype({
  variant,
  onVariantChange,
  orderId = "CZ-1048",
  amount = "$480.00",
  orderSummary,
  initialRole = "buyer",
}: {
  variant: RefundPrototypeVariant;
  onVariantChange: (value: RefundPrototypeVariant) => void;
  orderId?: string;
  amount?: string;
  orderSummary?: ReactNode;
  initialRole?: RefundPrototypeRole;
}) {
  const [role, setRole] = useState<RefundPrototypeRole>(initialRole);
  const [state, setState] = useState(initial);
  const [form, setForm] = useState(false);
  const [sellerReply, setSellerReply] = useState({ note: "", evidence: "" });
  const currentIndex = variants.findIndex(({ key }) => key === variant);
  const { Scene, label } = variants[currentIndex];

  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const activeElement = document.activeElement;

      if (
        (event.key !== "ArrowLeft" && event.key !== "ArrowRight") ||
        activeElement?.closest("input, textarea, select, button, [contenteditable]")
      ) {
        return;
      }

      event.preventDefault();
      const offset = event.key === "ArrowLeft" ? -1 : 1;
      onVariantChange(variants[(currentIndex + offset + variants.length) % variants.length].key);
    }

    window.addEventListener("keydown", onKey);

    return () => window.removeEventListener("keydown", onKey);
  }, [currentIndex, onVariantChange]);

  function step(message: string, patch: Partial<typeof state>) {
    setState((previous) => ({ ...previous, ...patch, events: [...previous.events, message] }));
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const file = data.get("evidence");
    step("El comprador solicitó un reembolso completo", {
      request: "requested",
      reason: String(data.get("reason")),
      notes: String(data.get("notes")),
      evidence: file && typeof file !== "string" ? file.name : "Evidencia de ejemplo",
    });
    setForm(false);
  }

  function confirmReceipt(message: string) {
    step(message, { refund: "confirmed", request: state.linked ? "resolved" : state.request });
  }

  const control = "w-full rounded-lg border border-input bg-background px-3 py-2 text-sm";
  const primary = "rounded-lg bg-primary px-4 py-2.5 text-sm font-semibold text-primary-foreground";
  const secondary = "rounded-lg border border-border bg-background px-3 py-2 text-sm font-medium";
  const startRefund = state.refund === "none" && state.request !== "denied";
  const sellerCanReply = state.request === "requested";

  const actions = (
    <div className="grid gap-3">
      {role === "buyer" &&
        state.request === "none" &&
        state.refund !== "confirmed" &&
        (form ? (
          <form onSubmit={submit} className="grid gap-3">
            <label className="grid gap-1 text-sm font-medium">
              Motivo
              <select name="reason" required defaultValue="" className={control}>
                <option value="" disabled>
                  Elige un motivo
                </option>
                <option>Pedido incompleto</option>
                <option>Pedido no recibido</option>
                <option>Cobro incorrecto</option>
                <option>Otro</option>
              </select>
            </label>
            <label className="grid gap-1 text-sm font-medium">
              Notas
              <textarea name="notes" required className={control} rows={3} />
            </label>
            <label className="grid gap-1 text-sm font-medium">
              Evidencia del pedido
              <input name="evidence" type="file" accept="image/*" required className={control} />
            </label>
            <p className="text-xs text-muted-foreground">
              La otra parte verá la evidencia del pedido. Usa un archivo de muestra.
            </p>
            <button type="submit" className={primary}>
              Enviar solicitud por {amount}
            </button>
            <button type="button" className={secondary} onClick={() => setForm(false)}>
              Cancelar
            </button>
          </form>
        ) : (
          <button type="button" className={primary} onClick={() => setForm(true)}>
            Solicitar reembolso
          </button>
        ))}
      {role === "buyer" && state.request === "alternative" && (
        <>
          <button
            type="button"
            className={primary}
            onClick={() => step("El comprador aceptó la solución", { request: "closed" })}
          >
            Aceptar solución
          </button>
          <button
            type="button"
            className={secondary}
            onClick={() =>
              step("El comprador rechazó la solución. Soporte recibió la solicitud", {
                request: "review",
              })
            }
          >
            Rechazar solución
          </button>
        </>
      )}
      {role === "buyer" && state.request === "quiet" && (
        <button
          type="button"
          className={primary}
          onClick={() =>
            step("La solicitud se reabrió directamente con Soporte", { request: "review" })
          }
        >
          Reabrir solicitud
        </button>
      )}
      {role === "buyer" && state.refund === "sent" && (
        <>
          <button
            type="button"
            className={primary}
            onClick={() => confirmReceipt("El comprador confirmó que recibió el dinero")}
          >
            Confirmar recepción
          </button>
          <button
            type="button"
            className={secondary}
            onClick={() =>
              step("El comprador indicó que el dinero no llegó", {
                refund: "disputed",
                request: state.linked ? "review" : state.request,
              })
            }
          >
            No lo recibí
          </button>
        </>
      )}
      {role === "seller" && sellerCanReply && (
        <>
          <button
            type="button"
            className={primary}
            onClick={() =>
              step("El vendedor aprobó la solicitud", {
                request: "approved",
                refund: state.refund === "none" ? "routing" : state.refund,
                linked: true,
              })
            }
          >
            Aprobar reembolso
          </button>
          <button
            type="button"
            className={secondary}
            onClick={() =>
              step("El vendedor ofreció entregar el artículo faltante", { request: "alternative" })
            }
          >
            Proponer otra solución
          </button>
          <button
            type="button"
            className={secondary}
            onClick={() =>
              step(
                "El vendedor declinó la solicitud porque considera el pedido entregado. Soporte recibió el caso",
                { request: "review" },
              )
            }
          >
            Declinar con motivo
          </button>
        </>
      )}
      {role === "seller" && startRefund && (
        <button
          type="button"
          className={secondary}
          onClick={() =>
            step("El vendedor inició un reembolso separado. Soporte recibió el reembolso", {
              refund: "routing",
            })
          }
        >
          Iniciar reembolso completo
        </button>
      )}
      {role === "seller" && sellerCanReply && state.refund !== "none" && !state.linked && (
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            step("El vendedor vinculó su reembolso con evidencia. Soporte recibió la solicitud", {
              request: "review",
              linked: true,
            });
          }}
        >
          <label className="grid gap-1 text-sm font-medium">
            Nota para la solicitud
            <textarea
              required
              className={control}
              value={sellerReply.note}
              onChange={(event) => setSellerReply({ ...sellerReply, note: event.target.value })}
            />
          </label>
          <label className="grid gap-1 text-sm font-medium">
            Evidencia del vendedor
            <input
              required
              type="file"
              accept="image/*"
              className={control}
              onChange={(event) =>
                setSellerReply({ ...sellerReply, evidence: event.target.files?.[0]?.name ?? "" })
              }
            />
          </label>
          <button type="submit" className={primary}>
            Responder y vincular reembolso
          </button>
        </form>
      )}
      {role === "seller" && (state.refund === "ready" || state.refund === "overdue") && (
        <button
          type="button"
          className={primary}
          onClick={() =>
            step("El vendedor completó su paso con el proveedor", { refund: "processing" })
          }
        >
          Completar paso con el proveedor
        </button>
      )}
      {role === "support" && state.request === "review" && (
        <>
          <button
            type="button"
            className={primary}
            onClick={() =>
              step("Soporte decidió que corresponde un reembolso completo", {
                request: "approved",
                refund: state.refund === "none" ? "routing" : state.refund,
                linked: true,
              })
            }
          >
            Determinar que corresponde un reembolso
          </button>
          <button
            type="button"
            className={secondary}
            onClick={() =>
              step("Soporte cerró la solicitud por falta de evidencia suficiente", {
                request: "denied",
              })
            }
          >
            Denegar solicitud
          </button>
        </>
      )}
      {role === "support" && state.refund === "routing" && (
        <button
          type="button"
          className={primary}
          onClick={() =>
            step("Soporte envió instrucciones privadas. Inició el plazo de 48 horas del vendedor", {
              refund: "ready",
            })
          }
        >
          Enviar instrucciones privadas
        </button>
      )}
      {role === "support" && state.refund === "processing" && (
        <button
          type="button"
          className={primary}
          onClick={() =>
            step("El proveedor privado envió el reembolso completo", { refund: "sent" })
          }
        >
          Simular envío del proveedor
        </button>
      )}
      {role === "support" && (state.refund === "sent" || state.refund === "disputed") && (
        <button
          type="button"
          className={primary}
          onClick={() => confirmReceipt("Soporte verificó la recepción del dinero")}
        >
          Verificar recepción
        </button>
      )}
      {(state.request === "requested" ||
        state.request === "alternative" ||
        state.refund === "ready" ||
        state.refund === "sent") && (
        <details className="rounded-lg border border-dashed p-3 text-sm">
          <summary className="cursor-pointer text-muted-foreground">
            Simular el paso del tiempo
          </summary>
          <div className="mt-2 grid gap-2">
            {state.request === "requested" && (
              <button
                type="button"
                className={secondary}
                onClick={() =>
                  step("48 h sin respuesta. La solicitud pasó a Soporte", { request: "review" })
                }
              >
                48 h sin respuesta
              </button>
            )}
            {state.request === "alternative" && (
              <button
                type="button"
                className={secondary}
                onClick={() =>
                  step("Tras un recordatorio y 7 días, la solicitud cerró sin confirmación", {
                    request: "quiet",
                  })
                }
              >
                7 días sin aceptar la solución
              </button>
            )}
            {state.refund === "ready" && (
              <button
                type="button"
                className={secondary}
                onClick={() =>
                  step("48 h sin acción del vendedor. Soporte mantiene el seguimiento", {
                    refund: "overdue",
                  })
                }
              >
                48 h sin acción del vendedor
              </button>
            )}
            {state.refund === "sent" && (
              <button
                type="button"
                className={secondary}
                onClick={() =>
                  step(
                    "Tras un recordatorio y 7 días sin confirmar, Soporte verifica la recepción",
                    { refund: "disputed", request: state.linked ? "review" : state.request },
                  )
                }
              >
                7 días sin confirmar la recepción
              </button>
            )}
          </div>
        </details>
      )}
    </div>
  );

  return (
    <main id="contenido" className="mx-auto grid w-full max-w-6xl gap-5 px-4 pt-5 pb-28 sm:px-8">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-dashed bg-card px-4 py-3">
        <span className="text-xs font-semibold tracking-wide text-muted-foreground">
          COZI · PROTOTIPO CON DATOS SIMULADOS
        </span>
        <div className="flex flex-wrap gap-2">
          <label className="flex items-center gap-2 text-xs">
            Escenario
            <select
              className={secondary}
              defaultValue="order"
              onChange={(event) => {
                const next = event.target.value;
                setState(next === "request" || next === "sent" ? scenarios[next] : scenarios.order);
                setForm(false);
                setSellerReply({ note: "", evidence: "" });
              }}
            >
              <option value="order">Pedido pagado</option>
              <option value="request">Solicitud pendiente</option>
              <option value="sent">Reembolso enviado</option>
            </select>
          </label>
          <label className="flex items-center gap-2 text-xs">
            Vista
            <select
              className={secondary}
              value={role}
              onChange={(event) => {
                const next = event.target.value;
                setRole(next === "seller" || next === "support" ? next : "buyer");
              }}
            >
              {Object.entries(roles).map(([value, name]) => (
                <option key={value} value={value}>
                  {name}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>
      <Scene
        role={role}
        orderId={orderId}
        amount={amount}
        status={
          state.refund !== "none"
            ? refunds[state.refund]
            : state.request === "none"
              ? "Pagado"
              : cases[state.request]
        }
        summary={
          orderSummary ?? (
            <div className="flex justify-between gap-3 text-sm">
              <span>2 × Desayuno de la casa</span>
              <span className="tabular-nums">{amount}</span>
            </div>
          )
        }
        actions={actions}
        history={
          <div className="grid gap-3 text-sm">
            <dl className="grid gap-2 rounded-lg border p-3">
              <div className="flex justify-between gap-3">
                <dt>Solicitud</dt>
                <dd className="text-right font-semibold">{cases[state.request]}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt>Reembolso</dt>
                <dd className="text-right font-semibold">{refunds[state.refund]}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt>Entrega</dt>
                <dd className="text-right font-semibold">Entregado</dd>
              </div>
            </dl>
            {state.reason && (
              <p>
                <strong>{state.reason}</strong> · {state.notes}
                <br />
                <span className="text-muted-foreground">{state.evidence}</span>
              </p>
            )}
            {state.linked && sellerReply.evidence && (
              <p>
                <strong>Respuesta del vendedor</strong> · {sellerReply.note}
                <br />
                <span className="text-muted-foreground">{sellerReply.evidence}</span>
              </p>
            )}
            <ol
              aria-label="Actividad del pedido"
              className="grid gap-2 border-l pl-4 text-muted-foreground"
            >
              {[...state.events].reverse().map((item, index) => (
                <li key={`${index}-${item}`}>{item}</li>
              ))}
            </ol>
          </div>
        }
      />
      <nav
        aria-label="Variantes del prototipo"
        className="fixed bottom-4 left-1/2 z-50 flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2 rounded-full bg-slate-950 px-2 py-2 text-white shadow-xl ring-1 ring-white/20"
      >
        <button
          type="button"
          className="size-9 rounded-full bg-white/10 hover:bg-white/20"
          aria-label="Variante anterior"
          onClick={() => onVariantChange(variants[(currentIndex + 2) % 3].key)}
        >
          ←
        </button>
        <span className="min-w-36 px-2 text-center text-sm font-semibold">
          {variant} · {label}
        </span>
        <button
          type="button"
          className="size-9 rounded-full bg-white/10 hover:bg-white/20"
          aria-label="Variante siguiente"
          onClick={() => onVariantChange(variants[(currentIndex + 1) % 3].key)}
        >
          →
        </button>
      </nav>
    </main>
  );
}
