import { AtIcon, QrCodeIcon, UsersIcon } from "@phosphor-icons/react";
import { m, useMotionValue, useReducedMotion } from "motion/react";
import type { PointerEvent as ReactPointerEvent, ReactNode } from "react";

import { money } from "@/lib/cozi";

import { QrArt } from "./qr-art";
import { Reveal, RevealItem } from "./reveal";

function FeatureCard({ children, delay = 0 }: { children: ReactNode; delay?: number }) {
  const reduced = useReducedMotion() ?? false;
  const rotateX = useMotionValue(0);
  const rotateY = useMotionValue(0);

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (
      reduced ||
      typeof window.matchMedia !== "function" ||
      !window.matchMedia("(hover: hover) and (pointer: fine)").matches
    ) {
      return;
    }

    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width - 0.5;
    const y = (event.clientY - rect.top) / rect.height - 0.5;
    rotateX.set(-y * 5);
    rotateY.set(x * 5);
  }

  function handlePointerLeave() {
    rotateX.set(0);
    rotateY.set(0);
  }

  return (
    <RevealItem delay={delay}>
      <m.div
        className="card"
        style={{ rotateX, rotateY, transformPerspective: 900 }}
        onPointerMove={handlePointerMove}
        onPointerLeave={handlePointerLeave}
      >
        {children}
      </m.div>
    </RevealItem>
  );
}

export function Features() {
  return (
    <section id="funciones" aria-labelledby="funciones-title" className="block">
      <div className="wrap">
        <Reveal>
          <p className="eyebrow">Lo que puedes hacer</p>
        </Reveal>
        <Reveal delay={0.09}>
          <h2 id="funciones-title">Todo lo que pasa con tu dinero, claro.</h2>
        </Reveal>
        <ul className="features">
          <FeatureCard>
            <span className="ic" aria-hidden="true">
              <QrCodeIcon size={24} />
            </span>
            <h3>Cobra con CoDi</h3>
            <p>Crea un cobro con QR y te pagan con CoDi al momento.</p>
            <div className="qr" aria-hidden="true">
              <div className="qr-box">
                <QrArt />
              </div>
              <div className="cap">Cobro para @cafe.musgo</div>
              <div className="val amt">{money(6400)}</div>
            </div>
          </FeatureCard>
          <FeatureCard delay={0.09}>
            <span className="ic" aria-hidden="true">
              <UsersIcon size={24} />
            </span>
            <h3>Divide la cuenta</h3>
            <p>Reparte un pedido en partes iguales o exactas y ve quién ya pagó.</p>
            <div className="split" aria-hidden="true">
              <div>
                <span className="av av-s">AL</span>
                <span>@ana.lu</span>
                <span className="amt">{money(21_250)}</span>
                <span className="tag">Pagó</span>
              </div>
              <div>
                <span className="av av-s">JZ</span>
                <span>@jorgezazueta</span>
                <span className="amt">{money(21_250)}</span>
                <span className="tag w">Pendiente</span>
              </div>
            </div>
          </FeatureCard>
          <FeatureCard delay={0.18}>
            <span className="ic" aria-hidden="true">
              <AtIcon size={24} />
            </span>
            <h3>Tu gente a un toque</h3>
            <p>Guarda a tus contactos por su @handle y encuéntralos sin buscar.</p>
            <div className="people" aria-hidden="true">
              <figure>
                <span className="av av-m">AL</span>@ana.lu
              </figure>
              <figure>
                <span className="av av-m">JZ</span>@jorge
              </figure>
              <figure>
                <span className="av av-m">MR</span>@mar.rz
              </figure>
              <figure>
                <span className="av av-m">DP</span>@dani.p
              </figure>
            </div>
          </FeatureCard>
        </ul>
      </div>
    </section>
  );
}
