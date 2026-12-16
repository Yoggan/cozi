import { CaretDownIcon } from "@phosphor-icons/react";
import { useHydrated } from "@tanstack/react-router";
import { m, useReducedMotion } from "motion/react";
import { useState } from "react";
import type { MouseEvent as ReactMouseEvent } from "react";

import { Fireflies } from "./fireflies";
import { EASE, Reveal } from "./reveal";

const QUESTIONS = [
  {
    question: "¿Cobra comisión?",
    answer:
      "No. Mandar y cobrar con CoDi en Cozi no tiene comisión. Lo que mandas es lo que llega.",
  },
  {
    question: "¿Qué es CoDi?",
    answer:
      "Es el sistema de cobros digitales de Banxico. El dinero va de cuenta de banco a cuenta de banco, con un QR o un aviso en tu celular.",
  },
  {
    question: "¿Mi dinero está seguro?",
    answer:
      "Tu dinero se queda en tu banco. Cada pago lo confirmas tú desde la app de tu banco, y los cobros llegan directo a tu CLABE.",
  },
  {
    question: "¿Puedo usarlo para mi negocio?",
    answer:
      "Sí. Con Cozi negocios armas tu catálogo, recibes pedidos, cobras con CoDi y ves el cierre del día.",
  },
  {
    question: "¿Necesito tarjeta?",
    answer: "No. Solo necesitas una cuenta de banco con CLABE. La agregas una sola vez.",
  },
];

function FaqItem({ question, answer, delay }: { question: string; answer: string; delay: number }) {
  const reduced = useReducedMotion() ?? false;
  const hydrated = useHydrated();
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const managed = hydrated && !reduced;

  function handleToggle(event: ReactMouseEvent<HTMLElement>) {
    if (!managed) {
      return;
    }

    event.preventDefault();

    if (!open) {
      setExpanded(true);
      setOpen(true);
    } else {
      setOpen(false);
    }
  }

  return (
    <Reveal delay={delay}>
      <details open={managed ? expanded : undefined}>
        <summary onClick={handleToggle}>
          {question}
          <CaretDownIcon aria-hidden="true" size={20} />
        </summary>
        <m.div
          className="faq-body"
          initial={false}
          animate={managed ? { height: open ? "auto" : 0, opacity: open ? 1 : 0 } : undefined}
          transition={{ duration: 0.38, ease: EASE }}
          onAnimationComplete={() => {
            if (managed && !open) {
              setExpanded(false);
            }
          }}
        >
          <p>{answer}</p>
        </m.div>
      </details>
    </Reveal>
  );
}

export function Faq({ waitlistOpen }: { waitlistOpen: boolean }) {
  return (
    <>
      <section id="preguntas" aria-labelledby="preguntas-title" className="block">
        <div className="wrap">
          <Reveal>
            <p className="eyebrow">Preguntas</p>
          </Reveal>
          <Reveal delay={0.09}>
            <h2 id="preguntas-title">Preguntas frecuentes.</h2>
          </Reveal>
          <div className="faq">
            {QUESTIONS.map((item, index) => (
              <FaqItem
                key={item.question}
                question={item.question}
                answer={item.answer}
                delay={index * 0.06}
              />
            ))}
          </div>
        </div>
      </section>

      {waitlistOpen && (
        <section aria-labelledby="cierre-title" className="block">
          <div className="wrap">
            <Reveal>
              <div aria-labelledby="cierre-title" role="region" className="closing">
                <Fireflies className="ff" />
                <h2 id="cierre-title">Únete a la lista de espera.</h2>
                <p>Recibe una invitación para usar Cozi en iOS y Android.</p>
                <a href="#lista" className="btn btn-primary">
                  Unirme a la lista
                </a>
              </div>
            </Reveal>
          </div>
        </section>
      )}
    </>
  );
}
