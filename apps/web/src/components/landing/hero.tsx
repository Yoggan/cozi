import {
  ArrowUpIcon,
  AtIcon,
  ChatCircleTextIcon,
  CheckCircleIcon,
  LightningIcon,
  QrCodeIcon,
  ReceiptIcon,
  ShieldCheckIcon,
  WalletIcon,
} from "@phosphor-icons/react";
import { AnimatePresence, m, useReducedMotion, useScroll, useTransform } from "motion/react";
import { Fragment, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { useHydrated } from "@tanstack/react-router";

import { WaitlistForm } from "@/components/waitlist-form";
import { money } from "@/lib/cozi";

import { Fireflies } from "./fireflies";
import { EASE } from "./reveal";

const HEADLINE = ["Paga", "y", "cobra", "con", "tu"];

const TOAST_MESSAGES: Array<{ icon: "check" | "at"; content: ReactNode }> = [
  { icon: "check", content: <>Listo, ya le llegó a @ana.lu.</> },
  {
    icon: "check",
    content: (
      <>
        @ana.lu te pagó <b className="in amt">{money(35_000)}</b>
      </>
    ),
  },
  {
    icon: "check",
    content: (
      <>
        @dani_mx te pagó <b className="in amt">{money(18_000)}</b>
      </>
    ),
  },
  {
    icon: "at",
    content: (
      <>
        @mar.rz te invitó a dividir <span className="amt">{money(148_000)}</span>
      </>
    ),
  },
  { icon: "check", content: <>Listo, ya le llegó a @jorgezazueta.</> },
];

function CountUp({
  cents,
  delay = 0,
  duration = 1600,
}: {
  cents: number;
  delay?: number;
  duration?: number;
}) {
  const reduced = useReducedMotion() ?? false;
  const [shown, setShown] = useState(cents);

  useEffect(() => {
    if (reduced) {
      return;
    }

    let raf = 0;
    let timer = 0;

    raf = requestAnimationFrame(() => {
      setShown(0);
      timer = window.setTimeout(() => {
        const start = performance.now();

        const tick = (now: number) => {
          const progress = Math.min(1, (now - start) / duration);
          const eased = 1 - Math.pow(1 - progress, 3);
          setShown(Math.round(cents * eased));

          if (progress < 1) {
            raf = requestAnimationFrame(tick);
          }
        };

        raf = requestAnimationFrame(tick);
      }, delay);
    });

    return () => {
      cancelAnimationFrame(raf);
      window.clearTimeout(timer);
    };
  }, [cents, delay, duration, reduced]);

  const value = reduced ? cents : shown;

  return <span className="amt">{money(value)}</span>;
}

function Toast({ message }: { message: number }) {
  const item = TOAST_MESSAGES[message % TOAST_MESSAGES.length];
  const Icon = item.icon === "check" ? CheckCircleIcon : AtIcon;

  return (
    <div className="toast">
      <Icon aria-hidden="true" size={24} />
      <span>{item.content}</span>
    </div>
  );
}

export function Hero({ signupAvailable }: { signupAvailable: boolean | undefined }) {
  const reduced = useReducedMotion() ?? false;
  const hydrated = useHydrated();
  const [toastIndexes, setToastIndexes] = useState<[number, number]>([0, 1]);
  const nextToast = useRef(2);
  const turn = useRef(0);
  const { scrollY } = useScroll();
  const parallaxY = useTransform(scrollY, (value) => Math.min(value, 1000) * 0.3);
  const stageY = useTransform(scrollY, (value) => Math.min(value, 1000) * -0.06);

  useEffect(() => {
    if (!hydrated || reduced) {
      return;
    }

    const interval = window.setInterval(() => {
      const slot = turn.current % 2;
      turn.current += 1;
      const next = nextToast.current % TOAST_MESSAGES.length;
      nextToast.current += 1;

      setToastIndexes((current) => (slot === 0 ? [next, current[1]] : [current[0], next]));
    }, 3600);

    return () => window.clearInterval(interval);
  }, [hydrated, reduced]);

  const canAnimate = hydrated && !reduced;

  const rise = (delay: number) =>
    canAnimate
      ? {
          animate: { opacity: [0, 1], y: ["0.55em", "0em"] },
          transition: { duration: 0.9, ease: EASE, delay },
        }
      : {};

  return (
    <section id="inicio" aria-labelledby="inicio-title" className="hero">
      <m.div className="hero-par" aria-hidden="true" style={reduced ? undefined : { y: parallaxY }}>
        <m.div
          className="hero-bg"
          initial={false}
          animate={
            canAnimate ? { scale: [1.06, 1.16], x: ["0%", "-1.6%"], y: ["0%", "-1.2%"] } : undefined
          }
          transition={{ duration: 38, ease: "easeInOut", repeat: Infinity, repeatType: "reverse" }}
        >
          <img
            src="/landing-forest.jpg"
            alt=""
            width={768}
            height={1376}
            loading="eager"
            fetchPriority="high"
            decoding="async"
          />
        </m.div>
      </m.div>
      <Fireflies />

      <div className="wrap hero-in">
        <div className="hero-copy">
          <m.p
            className="eyebrow"
            initial={false}
            {...(canAnimate
              ? {
                  animate: { opacity: [0, 1], y: ["0.55em", "0em"] },
                  transition: { duration: 0.9, ease: EASE, delay: 0 },
                }
              : {})}
          >
            CoDi · Sin comisiones
          </m.p>
          <h1 id="inicio-title">
            {HEADLINE.map((word, index) => (
              <Fragment key={word}>
                <m.span
                  className="w"
                  initial={false}
                  animate={canAnimate ? { opacity: [0, 1], y: ["0.45em", "0em"] } : undefined}
                  transition={{ duration: 1, ease: EASE, delay: index * 0.09 + 0.12 }}
                >
                  {word}
                </m.span>{" "}
              </Fragment>
            ))}
            <m.span
              className="w"
              initial={false}
              animate={canAnimate ? { opacity: [0, 1], y: ["0.45em", "0em"] } : undefined}
              transition={{ duration: 1, ease: EASE, delay: 5 * 0.09 + 0.12 }}
            >
              <em>@</em>handle.
            </m.span>
          </h1>
          <m.p className="lede" initial={false} {...rise(0.7)}>
            Manda y recibe dinero por CoDi directo a tu banco, sin comisiones y sin compartir tu
            CLABE.
          </m.p>
          <m.div
            id="lista"
            className="waitlist scroll-mt-24"
            tabIndex={-1}
            initial={false}
            {...rise(0.82)}
          >
            {signupAvailable === false ? (
              <p>La lista de espera abrirá pronto.</p>
            ) : (
              <WaitlistForm disabled={signupAvailable === undefined} />
            )}
          </m.div>
          <m.ul className="trust" initial={false} {...rise(0.94)}>
            <li>
              <ShieldCheckIcon aria-hidden="true" size={18} />
              Tu dinero se queda en tu banco
            </li>
            <li>
              <LightningIcon aria-hidden="true" size={18} />
              Llega al momento
            </li>
          </m.ul>
          <m.a className="how-link" href="#como-funciona" initial={false} {...rise(1.04)}>
            Cómo funciona
          </m.a>
        </div>

        <m.div className="phone-stage" id="hero-stage" style={reduced ? undefined : { y: stageY }}>
          <m.div
            className="phone-in"
            initial={false}
            animate={canAnimate ? { opacity: [0, 1], y: ["32px", "0px"] } : undefined}
            transition={{ duration: 1.3, ease: EASE, delay: 0.35 }}
          >
            <m.div
              className="tslot tslot-a"
              aria-hidden="true"
              initial={false}
              animate={canAnimate ? { y: [0, -12, 0] } : undefined}
              transition={{ duration: 7, ease: "easeInOut", repeat: Infinity }}
            >
              <AnimatePresence mode="wait" initial={false}>
                <m.div
                  key={toastIndexes[0]}
                  initial={hydrated ? { opacity: 0, y: 12, scale: 0.96 } : false}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 12, scale: 0.96 }}
                  transition={{ duration: 0.5, ease: EASE }}
                >
                  <Toast message={toastIndexes[0]} />
                </m.div>
              </AnimatePresence>
            </m.div>
            <m.div
              className="tslot tslot-b"
              aria-hidden="true"
              initial={false}
              animate={canAnimate ? { y: [0, -12, 0] } : undefined}
              transition={{ duration: 7, ease: "easeInOut", repeat: Infinity, delay: 2.5 }}
            >
              <AnimatePresence mode="wait" initial={false}>
                <m.div
                  key={toastIndexes[1]}
                  initial={hydrated ? { opacity: 0, y: 12, scale: 0.96 } : false}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 12, scale: 0.96 }}
                  transition={{ duration: 0.5, ease: EASE }}
                >
                  <Toast message={toastIndexes[1]} />
                </m.div>
              </AnimatePresence>
            </m.div>

            <m.div
              className="phone"
              role="img"
              aria-label={`Inicio de Cozi en el tema Bosque: recibiste ${money(125_000)} de @ana.lu, botones Enviar y Cobrar, y tus movimientos recientes.`}
              initial={false}
              animate={canAnimate ? { y: [0, -12, 0] } : undefined}
              transition={{ duration: 7, ease: "easeInOut", repeat: Infinity }}
            >
              <div className="screen" aria-hidden="true">
                <div className="scr">
                  <div className="scr-top">
                    <span className="chip">
                      <AtIcon aria-hidden="true" size={16} />
                      sofi.rmz
                    </span>
                    <span className="av av-s">SR</span>
                  </div>
                  <div className="amount-display">
                    <div className="cap">Recibiste de @ana.lu</div>
                    <div className="big">
                      <CountUp cents={125_000} delay={900} duration={1600} />
                    </div>
                    <div className="meta">MXN · CoDi · Sin comisión</div>
                  </div>
                  <div className="actions">
                    <span className="p">
                      <ArrowUpIcon aria-hidden="true" size={16} />
                      Enviar
                    </span>
                    <span className="s">
                      <QrCodeIcon aria-hidden="true" size={16} />
                      Cobrar
                    </span>
                  </div>
                  <div className="card-f">
                    <h3>Movimientos</h3>
                    <div className="act">
                      <span className="av av-m">AL</span>
                      <span className="who">
                        <b>@ana.lu</b>
                        <small>Hoy, 2:05 p.m.</small>
                      </span>
                      <span className="m amt in">{`+${money(125_000)}`}</span>
                    </div>
                    <div className="act">
                      <span className="av av-m">JZ</span>
                      <span className="who">
                        <b>@jorgezazueta</b>
                        <small>Hoy, 11:40 a.m.</small>
                      </span>
                      <span className="m amt">{money(8550)}</span>
                    </div>
                    <div className="act">
                      <span className="av av-m">CM</span>
                      <span className="who">
                        <b>@cafe.musgo</b>
                        <small>Ayer, 8:12 p.m.</small>
                      </span>
                      <span className="m amt">{money(6400)}</span>
                    </div>
                  </div>
                </div>
                <div className="tabbar">
                  <span className="on">
                    <WalletIcon aria-hidden="true" weight="fill" size={20} />
                    Inicio
                  </span>
                  <span>
                    <ReceiptIcon aria-hidden="true" size={20} />
                    Actividad
                  </span>
                  <span>
                    <ChatCircleTextIcon aria-hidden="true" size={20} />
                    Mensajes
                  </span>
                </div>
              </div>
            </m.div>
          </m.div>
        </m.div>
      </div>
    </section>
  );
}
