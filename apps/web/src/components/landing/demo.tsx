import {
  ArrowDownIcon,
  ArrowLeftIcon,
  ArrowUpIcon,
  AtIcon,
  BackspaceIcon,
  BankIcon,
  BellSimpleIcon,
  ChatCircleTextIcon,
  CheckCircleIcon,
  LightningIcon,
  MagnifyingGlassIcon,
  PauseIcon,
  PlayIcon,
  ReceiptIcon,
  ScanIcon,
  WalletIcon,
  XIcon,
} from "@phosphor-icons/react";
import { m, useInView, useReducedMotion } from "motion/react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { money } from "@/lib/cozi";

import { QrArt } from "./qr-art";
import { EASE } from "./reveal";

type DemoSceneState = {
  selectedAna: boolean;
  monto: number;
  bankHint: boolean;
  listoOk: boolean;
  listoAmount: number;
  listoToast: boolean;
  cobrarQr: boolean;
  cobrarRcv: boolean;
  cobrarAmount: number;
  cobrarCaption: string;
  splitPaid: number;
  splitAmount: number;
};

type Step =
  | { at: number; kind: "finger"; selector: string }
  | { at: number; kind: "tap"; selector: string }
  | { at: number; kind: "state"; patch: Partial<DemoSceneState> };

type Chapter = { lab: string; title: string; dur: number; steps: Array<Step> };

const CHAPTERS: Array<Chapter> = [
  {
    lab: "Inicio",
    title: "Abres Cozi y tocas Enviar.",
    dur: 2800,
    steps: [
      { at: 1100, kind: "finger", selector: '[data-t="send"] .ga-c' },
      { at: 1900, kind: "tap", selector: '[data-t="send"] .ga-c' },
    ],
  },
  {
    lab: "Enviar",
    title: "Eliges a @ana.lu de tus contactos.",
    dur: 2900,
    steps: [
      { at: 700, kind: "finger", selector: '[data-t="ana"] .av' },
      { at: 1400, kind: "tap", selector: '[data-t="ana"] .av' },
      { at: 1400, kind: "state", patch: { selectedAna: true } },
    ],
  },
  {
    lab: "Monto",
    title: `Escribes ${money(25_000)}. Sin comisión.`,
    dur: 3600,
    steps: [
      { at: 400, kind: "finger", selector: '[data-t="k2"]' },
      { at: 700, kind: "tap", selector: '[data-t="k2"]' },
      { at: 700, kind: "state", patch: { monto: 200 } },
      { at: 1000, kind: "finger", selector: '[data-t="k5"]' },
      { at: 1300, kind: "tap", selector: '[data-t="k5"]' },
      { at: 1300, kind: "state", patch: { monto: 2500 } },
      { at: 1600, kind: "finger", selector: '[data-t="k0"]' },
      { at: 1900, kind: "tap", selector: '[data-t="k0"]' },
      { at: 1900, kind: "state", patch: { monto: 25_000 } },
      { at: 2500, kind: "finger", selector: '[data-t="go"]' },
      { at: 3100, kind: "tap", selector: '[data-t="go"]' },
    ],
  },
  {
    lab: "Banco",
    title: "Confirmas el pago en la app de tu banco.",
    dur: 3000,
    steps: [{ at: 2100, kind: "state", patch: { bankHint: true } }],
  },
  {
    lab: "Listo",
    title: "Le llega al momento a @ana.lu.",
    dur: 3400,
    steps: [
      { at: 100, kind: "state", patch: { listoOk: true } },
      { at: 300, kind: "state", patch: { listoAmount: 25_000 } },
      { at: 800, kind: "state", patch: { listoToast: true } },
    ],
  },
  {
    lab: "Cobrar",
    title: `Cobras con QR y @dani_mx te paga ${money(18_000)}.`,
    dur: 4200,
    steps: [
      { at: 150, kind: "state", patch: { cobrarQr: true } },
      { at: 1900, kind: "state", patch: { cobrarRcv: true } },
      { at: 1900, kind: "state", patch: { cobrarAmount: 18_000 } },
      { at: 2200, kind: "state", patch: { cobrarCaption: "Pagado por @dani_mx" } },
    ],
  },
  {
    lab: "Dividir",
    title: `Divides ${money(148_000)} entre 4 y ves quién ya pagó.`,
    dur: 4400,
    steps: [
      { at: 800, kind: "state", patch: { splitPaid: 2, splitAmount: 74_000 } },
      { at: 1700, kind: "state", patch: { splitPaid: 3, splitAmount: 111_000 } },
      { at: 2600, kind: "state", patch: { splitPaid: 4, splitAmount: 148_000 } },
    ],
  },
];

const TOTAL = CHAPTERS.reduce((sum, chapter) => sum + chapter.dur, 0);

const INITIAL_STATE: DemoSceneState = {
  selectedAna: true,
  monto: 25_000,
  bankHint: true,
  listoOk: true,
  listoAmount: 25_000,
  listoToast: true,
  cobrarQr: true,
  cobrarRcv: true,
  cobrarAmount: 18_000,
  cobrarCaption: "Pagado por @dani_mx",
  splitPaid: 4,
  splitAmount: 148_000,
};

const SCENE_START: Array<Partial<DemoSceneState>> = [
  {},
  { selectedAna: false },
  { monto: 0 },
  { bankHint: false },
  { listoOk: false, listoAmount: 0, listoToast: false },
  {
    cobrarQr: false,
    cobrarRcv: false,
    cobrarAmount: 0,
    cobrarCaption: "Escanea con la app de tu banco",
  },
  { splitPaid: 1, splitAmount: 37_000 },
];

const SCENE_END: Array<Partial<DemoSceneState>> = [
  {},
  { selectedAna: true },
  { monto: 25_000 },
  { bankHint: true },
  { listoOk: true, listoAmount: 25_000, listoToast: true },
  {
    cobrarQr: true,
    cobrarRcv: true,
    cobrarAmount: 18_000,
    cobrarCaption: "Pagado por @dani_mx",
  },
  { splitPaid: 4, splitAmount: 148_000 },
];

function mmss(ms: number) {
  return `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;
}

function AnimatedAmount({
  cents,
  instant,
  prefix = "",
  className = "",
}: {
  cents: number;
  instant: boolean;
  prefix?: string;
  className?: string;
}) {
  const [shown, setShown] = useState(cents);
  const shownRef = useRef(cents);

  useEffect(() => {
    if (instant || shownRef.current === cents) {
      shownRef.current = cents;
      setShown(cents);

      return;
    }

    const from = shownRef.current;
    const start = performance.now();
    let raf = 0;

    const tick = (now: number) => {
      const progress = Math.min(1, (now - start) / 700);
      const eased = 1 - Math.pow(1 - progress, 3);
      const value = Math.round(from + (cents - from) * eased);
      shownRef.current = value;
      setShown(value);

      if (progress < 1) {
        raf = requestAnimationFrame(tick);
      } else {
        shownRef.current = cents;
        setShown(cents);
      }
    };

    raf = requestAnimationFrame(tick);

    return () => cancelAnimationFrame(raf);
  }, [cents, instant]);

  return <span className={className}>{`${prefix}${money(shown)}`}</span>;
}

type FingerState = { x: number; y: number; show: boolean; press: boolean };

type Ripple = { id: number; x: number; y: number };

export function Demo() {
  const reduced = useReducedMotion() ?? false;
  const [cur, setCur] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [live, setLive] = useState(false);
  const [userPaused, setUserPaused] = useState(false);
  const [sceneState, setSceneState] = useState<DemoSceneState>(INITIAL_STATE);
  const [resetToken, setResetToken] = useState(0);
  const [finger, setFinger] = useState<FingerState>({ x: 150, y: 600, show: false, press: false });
  const [ripples, setRipples] = useState<Array<Ripple>>([]);

  const screenRef = useRef<HTMLDivElement>(null);
  const sceneRefs = useRef<Array<HTMLDivElement | null>>([]);
  const fillsRef = useRef<Array<HTMLSpanElement | null>>([]);
  const timeRef = useRef<HTMLSpanElement>(null);
  const curRef = useRef(0);
  const tRef = useRef(0);
  const firedRef = useRef(0);
  const playingRef = useRef(false);
  const reducedRef = useRef(reduced);
  const rippleId = useRef(0);

  const inView = useInView(screenRef, { amount: 0.35 });

  const actionsRef = useRef({
    goTo: (_index: number, _user: boolean) => {},
    runStep: (_chapter: number, _step: Step) => {},
    paint: () => {},
    play: () => {},
    pause: () => {},
  });

  useEffect(() => {
    reducedRef.current = reduced;
  }, [reduced]);

  const fingerTo = useCallback((sceneIndex: number, selector: string) => {
    if (reducedRef.current) {
      return;
    }

    const scene = sceneRefs.current[sceneIndex];
    const screen = screenRef.current;
    const element = scene?.querySelector<HTMLElement>(selector);

    if (!scene || !screen || !element) {
      return;
    }

    const rect = element.getBoundingClientRect();
    const bounds = screen.getBoundingClientRect();
    setFinger((current) => ({
      ...current,
      x: rect.left - bounds.left + rect.width / 2 - 18,
      y: rect.top - bounds.top + rect.height / 2 - 18,
      show: true,
    }));
  }, []);

  const tap = useCallback((sceneIndex: number, selector: string) => {
    if (reducedRef.current) {
      return;
    }

    const scene = sceneRefs.current[sceneIndex];
    const screen = screenRef.current;
    const element = scene?.querySelector<HTMLElement>(selector);

    if (!scene || !screen || !element) {
      return;
    }

    const rect = element.getBoundingClientRect();
    const bounds = screen.getBoundingClientRect();
    const x = rect.left - bounds.left + rect.width / 2;
    const y = rect.top - bounds.top + rect.height / 2;

    setFinger((current) => ({ ...current, x: x - 18, y: y - 18, show: true, press: true }));
    window.setTimeout(() => setFinger((current) => ({ ...current, press: false })), 160);

    const id = rippleId.current;
    rippleId.current += 1;
    setRipples((list) => [...list, { id, x, y }]);
    window.setTimeout(() => setRipples((list) => list.filter((ripple) => ripple.id !== id)), 700);
  }, []);

  const runStep = useCallback(
    (chapter: number, step: Step) => {
      if (step.kind === "state") {
        setSceneState((current) => ({ ...current, ...step.patch }));

        return;
      }

      if (reducedRef.current) {
        return;
      }

      if (step.kind === "finger") {
        fingerTo(chapter, step.selector);
      } else {
        tap(chapter, step.selector);
      }
    },
    [fingerTo, tap],
  );

  const paint = useCallback(() => {
    const current = curRef.current;
    const elapsed = tRef.current;

    fillsRef.current.forEach((fill, index) => {
      if (!fill) {
        return;
      }

      const progress =
        index < current ? 1 : index > current ? 0 : Math.min(1, elapsed / CHAPTERS[current].dur);

      fill.style.transform = `scaleX(${progress})`;
    });

    if (timeRef.current) {
      const before = CHAPTERS.slice(0, current).reduce((sum, chapter) => sum + chapter.dur, 0);
      timeRef.current.textContent = `${mmss(before + elapsed)} / ${mmss(TOTAL)}`;
    }
  }, []);

  const goTo = useCallback(
    (index: number, user: boolean) => {
      curRef.current = index;
      tRef.current = 0;
      firedRef.current = 0;
      setCur(index);
      setLive(user);

      const instant = reducedRef.current || !playingRef.current;

      const scenePatch = instant
        ? { ...SCENE_START[index], ...SCENE_END[index] }
        : SCENE_START[index];

      setSceneState((current) => ({
        ...current,
        ...scenePatch,
      }));
      setResetToken((value) => value + 1);
      setFinger((current) => ({ ...current, show: false, press: false }));
      paint();
    },
    [paint],
  );

  const play = useCallback(() => {
    if (playingRef.current) {
      return;
    }

    playingRef.current = true;
    setPlaying(true);

    if (tRef.current === 0) {
      goTo(curRef.current, false);
    }
  }, [goTo]);

  const pause = useCallback(() => {
    if (!playingRef.current) {
      return;
    }

    playingRef.current = false;
    setPlaying(false);
  }, []);

  useEffect(() => {
    actionsRef.current = { goTo, runStep, paint, play, pause };
  }, [goTo, runStep, paint, play, pause]);

  useEffect(() => {
    if (!playing) {
      return;
    }

    let raf = 0;
    let last = performance.now();

    const frame = (now: number) => {
      const actions = actionsRef.current;
      const chapter = CHAPTERS[curRef.current];
      tRef.current += Math.min(100, now - last);
      last = now;

      while (
        firedRef.current < chapter.steps.length &&
        chapter.steps[firedRef.current].at <= tRef.current
      ) {
        const step = chapter.steps[firedRef.current];
        firedRef.current += 1;
        actions.runStep(curRef.current, step);
      }

      if (tRef.current >= chapter.dur) {
        actions.goTo((curRef.current + 1) % CHAPTERS.length, false);
      }

      actions.paint();
      raf = requestAnimationFrame(frame);
    };

    raf = requestAnimationFrame(frame);

    return () => cancelAnimationFrame(raf);
  }, [playing]);

  useEffect(() => {
    if (!reduced) {
      return;
    }

    if (playingRef.current) {
      actionsRef.current.pause();
    }
  }, [reduced]);

  useEffect(() => {
    if (reduced) {
      return;
    }

    const actions = actionsRef.current;

    if (inView && !userPaused) {
      actions.play();
    } else if (!inView && playingRef.current) {
      actions.pause();
    }
  }, [inView, reduced, userPaused]);

  function togglePlay() {
    if (playingRef.current) {
      setUserPaused(true);
      pause();
    } else {
      setUserPaused(false);
      play();
    }
  }

  const instant = reduced || !playing;

  const sceneViews = useMemo(() => {
    const splitLabel =
      sceneState.splitPaid === 4 ? "Todos pagaron" : `${sceneState.splitPaid} de 4 pagaron`;

    return [
      // 0 · Inicio
      <>
        <div className="home-top">
          <span className="av av-m">SG</span>
          <span>
            <small>Hola</small>
            <b>@sergio</b>
          </span>
          <span className="ib">
            <BellSimpleIcon aria-hidden="true" size={18} />
          </span>
        </div>
        <div className="ga-row">
          <span className="ga" data-t="send">
            <span className="ga-c">
              <ArrowUpIcon aria-hidden="true" size={22} />
            </span>
            Enviar
          </span>
          <span className="ga">
            <span className="ga-c">
              <ScanIcon aria-hidden="true" size={22} />
            </span>
            Escanear
          </span>
          <span className="ga">
            <span className="ga-c">
              <ArrowDownIcon aria-hidden="true" size={22} />
            </span>
            Cobrar
          </span>
        </div>
        <div className="cstrip">
          <span className="ct">
            <span className="av">AL</span>@ana.lu
          </span>
          <span className="ct">
            <span className="av">DM</span>@dani_mx
          </span>
          <span className="ct">
            <span className="av">JZ</span>@jorge
          </span>
          <span className="ct">
            <span className="av">MR</span>@mar.rz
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
      </>,

      // 1 · Contacto
      <>
        <div className="sh">
          <span className="ib">
            <ArrowLeftIcon aria-hidden="true" size={18} />
          </span>
          <b>Enviar</b>
        </div>
        <div className="d-input">
          <MagnifyingGlassIcon aria-hidden="true" size={18} />
          Busca un @handle
        </div>
        <p className="d-lab">Frecuentes</p>
        <div className="cstrip">
          <span className={sceneState.selectedAna ? "ct st on" : "ct st"} data-t="ana">
            <span className="av">AL</span>@ana.lu
          </span>
          <span className="ct">
            <span className="av">DM</span>@dani_mx
          </span>
          <span className="ct">
            <span className="av">JZ</span>@jorge
          </span>
          <span className="ct">
            <span className="av">MR</span>@mar.rz
          </span>
        </div>
        <p className="d-lab">Recientes</p>
        <div className="card-s">
          <div className="act">
            <span className="av av-m">CM</span>
            <span className="who">
              <b>@cafe.musgo</b>
              <small>Ayer, 8:12 p.m.</small>
            </span>
            <span className="m amt">{money(6400)}</span>
          </div>
          <div className="act">
            <span className="av av-m">JZ</span>
            <span className="who">
              <b>@jorgezazueta</b>
              <small>Hoy, 11:40 a.m.</small>
            </span>
            <span className="m amt">{money(8550)}</span>
          </div>
        </div>
      </>,

      // 2 · Monto
      <>
        <div className="sh">
          <span className="ib">
            <ArrowLeftIcon aria-hidden="true" size={18} />
          </span>
          <span className="chip">
            <AtIcon aria-hidden="true" size={16} />
            ana.lu
          </span>
        </div>
        <div className="grow">
          <div className="amount-display">
            <div className="cap">Le mandas a @ana.lu</div>
            <div className="big neutral">
              <AnimatedAmount
                key={resetToken}
                cents={sceneState.monto}
                instant={instant}
                className="amt"
              />
            </div>
            <div className="meta">MXN · CoDi · Sin comisión</div>
          </div>
        </div>
        <div className="keypad">
          <span className="k">1</span>
          <span className="k" data-t="k2">
            2
          </span>
          <span className="k">3</span>
          <span className="k">4</span>
          <span className="k" data-t="k5">
            5
          </span>
          <span className="k">6</span>
          <span className="k">7</span>
          <span className="k">8</span>
          <span className="k">9</span>
          <span className="k">.</span>
          <span className="k" data-t="k0">
            0
          </span>
          <span className="k">
            <BackspaceIcon aria-hidden="true" size={22} />
          </span>
        </div>
        <span className="d-primary" data-t="go">
          Enviar
        </span>
      </>,

      // 3 · Banco
      <>
        <span className="bank">
          <span className="spin" />
          <BankIcon aria-hidden="true" size={36} />
        </span>
        <h4>Confirma en la app de tu banco</h4>
        <p>
          Autoriza <span className="amt">{money(25_000)}</span> para @ana.lu. Sale directo de tu
          cuenta.
        </p>
        <span className="dots">
          <span />
          <span />
          <span />
        </span>
        <span className={sceneState.bankHint ? "d-hint st on" : "d-hint st"}>
          <CheckCircleIcon aria-hidden="true" size={18} />
          Confirmado
        </span>
      </>,

      // 4 · Listo
      <>
        <span className={sceneState.listoToast ? "d-toast st on" : "d-toast st"}>
          <CheckCircleIcon aria-hidden="true" size={22} />
          Confirmado en tu banco
        </span>
        <span className={sceneState.listoOk ? "okc st on" : "okc st"}>
          <CheckCircleIcon aria-hidden="true" weight="fill" size={64} />
        </span>
        <h4>Listo, ya le llegó a @ana.lu.</h4>
        <div className="amount-display">
          <div className="cap">Enviaste</div>
          <div className="big neutral">
            <AnimatedAmount
              key={resetToken}
              cents={sceneState.listoAmount}
              instant={instant}
              className="amt"
            />
          </div>
          <div className="meta">Hoy, 2:05 p.m. · CoDi · Sin comisión</div>
        </div>
        <span className="d-secondary">Volver al inicio</span>
      </>,

      // 5 · Cobrar con QR
      <>
        <div className="sh">
          <span className="ib">
            <XIcon aria-hidden="true" size={18} />
          </span>
          <b>Cobrar</b>
        </div>
        <div className={sceneState.cobrarQr ? "qr-card st on" : "qr-card st"}>
          <div className="qr-box">
            <QrArt />
          </div>
          <div className="cap">{sceneState.cobrarCaption}</div>
          <div className="val amt">{money(18_000)}</div>
        </div>
        <div className={sceneState.cobrarRcv ? "card-s rcv st on" : "card-s rcv st"}>
          <div className="act">
            <span className="av av-m">DM</span>
            <span className="who">
              <b>@dani_mx</b>
              <small>Ahora · CoDi</small>
            </span>
            <span className="m in">
              <AnimatedAmount
                key={resetToken}
                cents={sceneState.cobrarAmount}
                instant={instant}
                prefix="+"
                className="amt"
              />
            </span>
          </div>
        </div>
      </>,

      // 6 · Divide la cuenta
      <>
        <div className="sh">
          <span className="ib">
            <ArrowLeftIcon aria-hidden="true" size={18} />
          </span>
          <b>Divide la cuenta</b>
        </div>
        <div className="amount-display flush">
          <div className="cap">Total de la cuenta</div>
          <div className="big neutral">
            <AnimatedAmount
              key={resetToken}
              cents={sceneState.splitAmount}
              instant={instant}
              className="amt"
            />
          </div>
          <div className="meta">
            4 personas · <span className="amt">{money(37_000)}</span> c/u
          </div>
        </div>
        <div>
          <div className="sp-bar">
            {[0, 1, 2, 3].map((index) => (
              <i
                key={index}
                className={index === 0 ? "on" : index < sceneState.splitPaid ? "st on" : "st"}
              />
            ))}
          </div>
          <div className="sp-meta">
            <span>{splitLabel}</span>
            <b className="amt">
              <AnimatedAmount key={resetToken} cents={sceneState.splitAmount} instant={instant} />
            </b>
          </div>
        </div>
        <div className="card-s">
          <div className="act">
            <span className="av av-m">SG</span>
            <span className="who">
              <b>@sergio</b>
              <small>Tú</small>
            </span>
            <span className="tag">Pagó</span>
          </div>
          {[
            { initials: "AL", handle: "@ana.lu", paidIndex: 1 },
            { initials: "DM", handle: "@dani_mx", paidIndex: 2 },
            { initials: "JZ", handle: "@jorgezazueta", paidIndex: 3 },
          ].map((person) => {
            const paid = sceneState.splitPaid > person.paidIndex;

            return (
              <div className="act" key={person.handle}>
                <span className="av av-m">{person.initials}</span>
                <span className="who">
                  <b>{person.handle}</b>
                  <small className="amt">{money(37_000)}</small>
                </span>
                <span className={paid ? "tag st on" : "tag st"}>{paid ? "Pagó" : "Pendiente"}</span>
              </div>
            );
          })}
        </div>
      </>,
    ];
  }, [instant, resetToken, sceneState]);

  return (
    <section id="demo" aria-labelledby="demo-title" className="block">
      <div className="wrap demo">
        <div className="demo-copy">
          <p className="eyebrow">Demo de la app</p>
          <h2 id="demo-title">Míralo en acción.</h2>
          <p className="sub">
            Manda, cobra y divide la cuenta en unos segundos. Así se ve Cozi en tu celular.
          </p>
          <ul className="trust">
            <li>
              <CheckCircleIcon aria-hidden="true" size={18} />
              Sin comisión con CoDi
            </li>
            <li>
              <BankIcon aria-hidden="true" size={18} />
              Confirmas en tu banco
            </li>
            <li>
              <LightningIcon aria-hidden="true" size={18} />
              Llega al momento
            </li>
          </ul>
        </div>

        <div className="demo-stage">
          <div
            className="phone phone-lg"
            role="img"
            aria-label={`Demo animada de Cozi: mandas ${money(25_000)} a @ana.lu, cobras ${money(18_000)} con QR y divides una cuenta de ${money(148_000)} entre 4.`}
          >
            <div className="screen dscreen" id="dscreen" ref={screenRef} aria-hidden="true">
              <span className="sbar">9:41</span>

              {CHAPTERS.map((_, index) => (
                <m.div
                  key={index}
                  ref={(element) => {
                    sceneRefs.current[index] = element;
                  }}
                  className={`sc${index === 0 ? " sc-home" : ""}${index === cur ? " cur" : index < cur ? " past" : ""}`}
                  initial={false}
                  animate={
                    index === cur
                      ? { x: 0, opacity: 1 }
                      : index < cur
                        ? { x: "-30%", opacity: 0 }
                        : { x: "100%", opacity: 0 }
                  }
                  transition={{ duration: 0.6, ease: EASE }}
                >
                  {sceneViews[index]}
                </m.div>
              ))}

              <m.span
                className="finger"
                initial={false}
                animate={{
                  x: finger.x,
                  y: finger.y,
                  opacity: finger.show ? 1 : 0,
                  scale: finger.press ? 0.8 : 1,
                }}
                transition={{ duration: 0.4, ease: EASE }}
              />
              {ripples.map((ripple) => (
                <span
                  key={ripple.id}
                  className="ripple"
                  style={{ left: ripple.x, top: ripple.y }}
                />
              ))}
            </div>
          </div>

          <div className="player">
            <div className="pl-row">
              <button
                className="pl-btn"
                type="button"
                aria-label={playing ? "Pausar demo" : "Reproducir demo"}
                onClick={togglePlay}
              >
                {playing ? (
                  <PauseIcon aria-hidden="true" weight="fill" size={18} />
                ) : (
                  <PlayIcon aria-hidden="true" weight="fill" size={18} />
                )}
              </button>
              <div className="segs" role="group" aria-label="Capítulos de la demo">
                {CHAPTERS.map((chapter, index) => (
                  <button
                    key={chapter.lab}
                    type="button"
                    className="seg"
                    aria-label={`Capítulo ${index + 1} de ${CHAPTERS.length}: ${chapter.lab}`}
                    aria-current={index === cur ? "step" : undefined}
                    onClick={() => goTo(index, true)}
                  >
                    <span className="seg-track">
                      <span
                        className="seg-fill"
                        ref={(element) => {
                          fillsRef.current[index] = element;
                        }}
                      />
                    </span>
                    <span className="seg-lab" aria-hidden="true">
                      {chapter.lab}
                    </span>
                  </button>
                ))}
              </div>
            </div>
            <p className="pl-now">
              <span className="pl-time amt" ref={timeRef} aria-hidden="true">
                {`0:00 / ${mmss(TOTAL)}`}
              </span>
              <span aria-live={live ? "polite" : "off"}>
                <b>{CHAPTERS[cur].lab}</b>
                {` · ${CHAPTERS[cur].title}`}
              </span>
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}
