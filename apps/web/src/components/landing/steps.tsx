import { AtIcon, BankIcon, CheckCircleIcon } from "@phosphor-icons/react";
import { m, useMotionValueEvent, useReducedMotion, useScroll } from "motion/react";
import { useEffect, useRef, useState } from "react";

import { Reveal, RevealItem } from "./reveal";

const STEPS = [
  {
    title: "Elige tu @",
    body: "Tu @handle es tu cuenta. Compártelo y te pagan.",
    demo: (
      <span className="chip">
        <AtIcon aria-hidden="true" size={16} />
        sofi.rmz
      </span>
    ),
  },
  {
    title: "Agrega tu CLABE una sola vez.",
    body: "Vinculas tu banco y ya no la vuelves a escribir.",
    demo: (
      <span className="chip">
        <BankIcon aria-hidden="true" size={16} />
        <span className="amt">•••• 5713</span>
      </span>
    ),
  },
  {
    title: "Manda y cobra.",
    body: "Con un toque, a tu gente, sin comisión con CoDi.",
    demo: (
      <span className="chip">
        <CheckCircleIcon aria-hidden="true" size={16} />
        Le llegó a @ana.lu
      </span>
    ),
  },
];

export function Steps() {
  const reduced = useReducedMotion() ?? false;
  const boxRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const [lit, setLit] = useState(0);

  const { scrollYProgress } = useScroll({
    target: boxRef,
    offset: ["start 0.8", "end 0.2"],
  });

  useMotionValueEvent(scrollYProgress, "change", (value) => {
    if (reduced) {
      return;
    }

    const count =
      value > 0.01
        ? STEPS.filter((_, index) => value >= index / (STEPS.length - 1) - 0.02).length
        : 0;

    setLit((current) => (current === count ? current : count));
  });

  useEffect(() => {
    const box = boxRef.current;
    const last = listRef.current?.lastElementChild;

    if (!box || !last || typeof ResizeObserver === "undefined") {
      return;
    }

    const measure = () => {
      box.style.setProperty("--last", `${last.getBoundingClientRect().height}px`);
    };

    const observer = new ResizeObserver(measure);
    observer.observe(last);
    observer.observe(box);
    measure();

    return () => observer.disconnect();
  }, []);

  return (
    <section id="como-funciona" aria-labelledby="como-funciona-title" className="block">
      <div className="wrap">
        <Reveal>
          <p className="eyebrow">Cómo funciona</p>
        </Reveal>
        <Reveal delay={0.09}>
          <h2 id="como-funciona-title">Tres pasos y listo.</h2>
        </Reveal>
        <div className="steps-box" ref={boxRef}>
          <span className="steps-rail steps-rail-m" aria-hidden="true">
            <m.span style={{ scaleY: reduced ? 1 : scrollYProgress }} />
          </span>
          <span className="steps-rail steps-rail-d" aria-hidden="true">
            <m.span style={{ scaleX: reduced ? 1 : scrollYProgress }} />
          </span>
          <ol className="steps" ref={listRef}>
            {STEPS.map((step, index) => (
              <RevealItem
                key={step.title}
                className={`card${index < (reduced ? STEPS.length : lit) ? " lit" : ""}`}
                delay={index * 0.09}
              >
                <span className="num" aria-hidden="true">
                  {String(index + 1).padStart(2, "0")}
                </span>
                <h3>{step.title}</h3>
                <p>{step.body}</p>
                <div className="step-demo" aria-hidden="true">
                  {step.demo}
                </div>
              </RevealItem>
            ))}
          </ol>
        </div>
      </div>
    </section>
  );
}
