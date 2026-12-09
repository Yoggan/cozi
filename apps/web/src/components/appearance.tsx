import { useTheme } from "next-themes";
import { useEffect, useState } from "react";
import { CheckIcon } from "@phosphor-icons/react";

import { accentOptions } from "@/lib/cozi";

const ACCENT_KEY = "cozi-accent";

function readAccent() {
  const saved = typeof window === "undefined" ? null : localStorage.getItem(ACCENT_KEY);

  return saved && Object.hasOwn(accentOptions, saved) ? saved : "emerald";
}

export function RestoreAccent() {
  useEffect(() => {
    document.documentElement.dataset.accent = readAccent();
  }, []);

  return null;
}

const modes = { dark: "Oscuro", light: "Claro" };

export default function Appearance() {
  const { theme, setTheme } = useTheme();
  const [accent, setAccent] = useState(readAccent);
  const mode = theme === "light" ? "light" : "dark";

  return (
    <section aria-labelledby="apariencia-title" className="panel space-y-5">
      <h2 id="apariencia-title" className="section-title">
        Apariencia
      </h2>
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">Modo</legend>
        <div className="grid grid-cols-2 gap-1 rounded-full bg-muted p-1">
          {Object.entries(modes).map(([value, label]) => (
            <label
              key={value}
              className={`flex min-h-10 cursor-pointer items-center justify-center rounded-full text-sm font-semibold has-focus-visible:outline-2 has-focus-visible:outline-ring ${mode === value ? "bg-card shadow-sm" : "text-muted-foreground"}`}
            >
              <input
                type="radio"
                name="mode"
                value={value}
                checked={mode === value}
                onChange={() => setTheme(value)}
                className="sr-only"
              />
              {label}
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="text-sm font-semibold">Color de acento</legend>
        <div className="flex flex-wrap gap-3">
          {Object.entries(accentOptions).map(([value, { label, color, onColor }]) => (
            <label
              key={value}
              title={label}
              className="cursor-pointer rounded-full has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-ring"
            >
              <input
                type="radio"
                name="accent"
                value={value}
                checked={accent === value}
                onChange={() => {
                  localStorage.setItem(ACCENT_KEY, value);
                  document.documentElement.dataset.accent = value;
                  setAccent(value);
                }}
                className="sr-only"
              />
              <span className="sr-only">{label}</span>
              <span
                aria-hidden="true"
                style={{ backgroundColor: color, color: onColor }}
                className={`grid size-11 place-items-center rounded-full ${accent === value ? "ring-2 ring-foreground ring-offset-2 ring-offset-card" : ""}`}
              >
                {accent === value && <CheckIcon weight="bold" className="size-5" />}
              </span>
            </label>
          ))}
        </div>
      </fieldset>
    </section>
  );
}
