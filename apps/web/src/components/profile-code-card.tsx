import { Button } from "@cozi/ui/components/button";
import qrcode from "qrcode-generator";
import { useMemo } from "react";
import { CopyIcon, ShareNetworkIcon } from "@phosphor-icons/react";

import { copyText, shareText } from "@/components/cozi";

import { LOGO_ARC, LOGO_DOT } from "../../../shared/cozi-logo";
import { profileCodeHint } from "../../../shared/transfer-guidance";

// Same code as apps/native/components/profile-code-card.tsx so the app scans either one.
const QUIET_ZONE = 4;

// Fixed version 6 (41 modules) fits every 3-20 character handle at level H and keeps the logo the same size.
const QR_VERSION = 6;

// Diameter, in modules, of the round area cleared for the logo (~13% of the code).
const LOGO_DIAMETER = 17;

const GLYPH_CENTER = 150;
const GLYPH_DIAMETER = 155;

export function encodeProfileQr(url: string) {
  // High error correction recovers the modules covered by the logo.
  const code = qrcode(QR_VERSION, "H");
  code.addData(url);
  code.make();

  const modules = code.getModuleCount();
  const size = modules + 2 * QUIET_ZONE;
  const center = modules / 2;
  const path: Array<string> = [];

  for (let row = 0; row < modules; row += 1) {
    for (let column = 0; column < modules; column += 1) {
      const behindLogo = Math.hypot(row + 0.5 - center, column + 0.5 - center) <= LOGO_DIAMETER / 2;

      if (!behindLogo && code.isDark(row, column)) {
        path.push(`M${column + QUIET_ZONE} ${row + QUIET_ZONE}h1v1h-1z`);
      }
    }
  }

  const logoCenter = QUIET_ZONE + center;
  const logoScale = (LOGO_DIAMETER - 2) / GLYPH_DIAMETER;

  return {
    path: path.join(""),
    viewBox: `0 0 ${size} ${size}`,
    logoTransform: `translate(${logoCenter} ${logoCenter}) scale(${logoScale}) translate(${-GLYPH_CENTER} ${-GLYPH_CENTER})`,
  };
}

export function ProfileCodeCard({
  handle,
  canReceive,
  pending,
}: {
  handle: string;
  canReceive: boolean;
  pending?: boolean;
}) {
  const url = `cozi://send?handle=${encodeURIComponent(handle)}`;
  const qr = useMemo(() => encodeProfileQr(url), [url]);

  return (
    <section
      aria-label="Tu código de pago"
      className="panel grid grid-cols-1 justify-items-center gap-4"
    >
      {/* Always dark on cream, like native, so cameras read it in either mode. */}
      <svg
        role="img"
        aria-label={`Código QR de pago para @${handle}`}
        viewBox={qr.viewBox}
        className="aspect-square w-56 max-w-full rounded-md bg-[#fbf8f2]"
      >
        <path d={qr.path} fill="#0b0f0d" />
        <g transform={qr.logoTransform}>
          <path
            d={LOGO_ARC}
            fill="none"
            stroke="#0b0f0d"
            strokeWidth={26.88}
            strokeLinecap="round"
          />
          <path d={LOGO_DOT} fill="#0b0f0d" />
        </g>
      </svg>
      <p className="text-center text-xs text-muted-foreground">
        {profileCodeHint(canReceive, pending)}
      </p>
      <div className="grid w-full grid-cols-2 gap-2 sm:gap-3">
        <Button
          className="h-auto min-h-11 gap-1 px-2 py-2 text-sm sm:gap-2 sm:px-5"
          variant="secondary"
          onClick={() => void shareText("Págame en Cozi", url)}
        >
          <ShareNetworkIcon /> Compartir
        </Button>
        <Button
          className="h-auto min-h-11 gap-1 px-2 py-2 text-sm sm:gap-2 sm:px-5"
          variant="secondary"
          onClick={() => void copyText(url, "Enlace copiado")}
        >
          <CopyIcon /> Copiar enlace
        </Button>
      </div>
    </section>
  );
}
