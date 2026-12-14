import { api } from "@cozi/backend/convex/_generated/api";
import { readMerchantQr } from "@cozi/backend/convex/lib/merchantQr";
import { Button } from "@cozi/ui/components/button";
import { createFileRoute, Navigate, Link } from "@tanstack/react-router";
import { useAction, useQuery } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { Amount, Form, Loading } from "@/components/cozi";
import { money } from "@/lib/cozi";
import { SecurityCodeDialog } from "@/components/security-code-dialog";

export const Route = createFileRoute("/_auth/scan")({ component: Scan });

function Camera({ onRead }: { onRead: (value: string) => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const element = video.current;

    if (!element) {
      return;
    }

    let closed = false;
    let stream: MediaStream | undefined;
    let timer: number | undefined;

    function stop() {
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
      element?.pause();

      if (element) {
        element.srcObject = null;
      }
    }

    async function start(player: HTMLVideoElement) {
      const { default: decode } = await import("jsqr");

      if (closed) {
        return;
      }

      stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" } },
        audio: false,
      });

      if (closed) {
        stop();

        return;
      }

      player.srcObject = stream;
      await player.play();
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d", { willReadFrequently: true });

      if (!context) {
        throw new Error("Canvas unavailable");
      }

      function frame() {
        if (closed || !context) {
          return;
        }

        const { videoWidth: w, videoHeight: h } = player;

        if (w && h && player.readyState >= 2) {
          const size = Math.min(w, h);
          canvas.width = canvas.height = Math.min(640, size);
          context.drawImage(
            player,
            (w - size) / 2,
            (h - size) / 2,
            size,
            size,
            0,
            0,
            canvas.width,
            canvas.height,
          );
          const pixels = context.getImageData(0, 0, canvas.width, canvas.height);
          const result = decode(pixels.data, pixels.width, pixels.height);

          if (result) {
            stop();
            onRead(result.data);

            return;
          }
        }

        timer = window.setTimeout(frame, 180);
      }

      frame();
    }

    void start(element).catch(() => {
      stop();

      if (!closed) {
        setFailed(true);
      }
    });

    return () => {
      closed = true;
      stop();
    };
  }, [onRead]);

  if (failed) {
    return (
      <p role="alert">
        No pudimos abrir la cámara. Revisa los permisos de tu navegador o usa otro dispositivo con
        cámara.
      </p>
    );
  }

  return (
    <>
      <video
        aria-label="Cámara para escanear el QR Cozi"
        className="aspect-square w-full rounded-3xl bg-secondary object-cover"
        ref={video}
        muted
        playsInline
      />
      <p>
        Centra el QR Cozi del negocio en el recuadro. Los códigos CoDi se escanean desde tu banco.
      </p>
    </>
  );
}

function Scan() {
  const [value, setValue] = useState("");
  const [attempt, setAttempt] = useState(0);
  const [verify, setVerify] = useState(false);
  const token = readMerchantQr(value);
  const preview = useQuery(api.pey.queries.previewMerchantQr, token ? { token } : "skip");
  const pay = useAction(api.pey.actions.payMerchantQr);

  if (preview?.kind === "claimed") {
    return <Navigate to="/order/$publicId" params={{ publicId: preview.publicId }} replace />;
  }

  return (
    <main id="contenido" className="page">
      <section className="panel stack mx-auto max-w-md">
        <h1 className="section-title">{value ? "Revisa tu pago" : "Escanear QR Cozi"}</h1>
        {!value ? (
          <Camera key={attempt} onRead={setValue} />
        ) : !token || preview === null ? (
          <p role="alert">
            Este QR no está disponible para ti. Pide al negocio el QR Cozi de tu pedido.
          </p>
        ) : !preview ? (
          <Loading />
        ) : (
          <>
            <Amount cents={preview.totalCents} className="text-4xl font-bold tabular-nums" />
            <p>{preview.merchant} · MXN · CoDi</p>
            {preview.lastFour ? (
              <>
                <p>
                  Autoriza el pago en tu banco. Tu celular terminado en {preview.lastFour} debe
                  estar registrado en CoDi.
                </p>
                <Form
                  className="stack"
                  submit={"Pagar " + money(preview.totalCents)}
                  fallback="Revisa el estado del pedido antes de intentar de nuevo."
                  onSubmit={() =>
                    pay({
                      token,
                      totalCents: preview.totalCents,
                      merchant: preview.merchant,
                      lastFour: preview.lastFour ?? "",
                    })
                  }
                />
              </>
            ) : (
              <Button onClick={() => setVerify(true)}>Verifica tu celular</Button>
            )}
          </>
        )}
        <Button
          variant="secondary"
          onClick={() => {
            setValue("");
            setAttempt((x) => x + 1);
          }}
        >
          {value ? "Escanear otro código" : "Reiniciar cámara"}
        </Button>
        <Link to="/dashboard" className="text-center">
          Volver al inicio
        </Link>
        <SecurityCodeDialog
          open={verify}
          mode="change"
          onClose={() => setVerify(false)}
          onVerified={() => setVerify(false)}
        />
      </section>
    </main>
  );
}
