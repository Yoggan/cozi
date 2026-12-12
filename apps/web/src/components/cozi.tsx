import { Button } from "@cozi/ui/components/button";
import { Input } from "@cozi/ui/components/input";
import { useId, useRef, useState } from "react";
import type { ComponentProps, FormEvent, ReactNode } from "react";
import { toast } from "sonner";

import { errorMessage, money } from "@/lib/cozi";

export function Page({
  title,
  subtitle,
  children,
  wide = false,
}: {
  title: string;
  subtitle?: string;
  children: ReactNode;
  wide?: boolean;
}) {
  return (
    <main id="contenido" className={wide ? "page" : "page-narrow"}>
      <div>
        <h1 className="page-title">{title}</h1>
        {subtitle && <p className="mt-2 text-muted-foreground">{subtitle}</p>}
      </div>
      {children}
    </main>
  );
}

export function Field({
  label,
  hint,
  announceHint = false,
  ...props
}: ComponentProps<typeof Input> & {
  label: string;
  hint?: string;
  announceHint?: boolean;
}) {
  const generatedId = useId();

  if (!announceHint) {
    return (
      <label className="field">
        <span>{label}</span>
        <Input {...props} aria-describedby={hint ? generatedId : props["aria-describedby"]} />
        {hint && (
          <span id={generatedId} className="font-normal text-muted-foreground">
            {hint}
          </span>
        )}
      </label>
    );
  }

  const id = props.id ?? generatedId;
  const hintId = `${generatedId}-hint`;
  const description = [props["aria-describedby"], hint && hintId].filter(Boolean).join(" ");

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <Input {...props} id={id} aria-describedby={description || undefined} />
      <span
        id={hintId}
        aria-live="polite"
        className={`font-normal empty:hidden ${props["aria-invalid"] ? "text-destructive" : "text-muted-foreground"}`}
      >
        {hint}
      </span>
    </div>
  );
}

export function Amount({ cents, className = "" }: { cents: number; className?: string }) {
  return <span className={`amount ${className}`}>{money(cents)}</span>;
}

const avatarSizes = { sm: "size-8 text-xs", md: "size-11 text-sm", lg: "size-16 text-xl" };

export function Avatar({
  name,
  src,
  size = "md",
}: {
  name: string;
  src?: string | null;
  size?: keyof typeof avatarSizes;
}) {
  return src ? (
    <img src={src} alt="" className={`${avatarSizes[size]} shrink-0 rounded-full object-cover`} />
  ) : (
    <span
      aria-hidden="true"
      className={`${avatarSizes[size]} grid shrink-0 place-items-center rounded-full bg-highlight font-bold text-highlight-foreground`}
    >
      {name.trim().slice(0, 2).toLocaleUpperCase("es-MX")}
    </span>
  );
}

export function Loading() {
  return (
    <p role="status" className="py-6 text-muted-foreground">
      Cargando…
    </p>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="panel text-muted-foreground">{children}</p>;
}

export function Form<Result>({
  children,
  id,
  submit,
  submitDisabled = false,
  onSubmit,
  className = "stack panel",
  fallback = "No pudimos guardar los cambios. Intenta de nuevo.",
  variant,
}: {
  children?: ReactNode;
  id?: string;
  submit: string;
  submitDisabled?: boolean;
  onSubmit: (data: FormData) => Promise<Result>;
  className?: string;
  fallback?: string;
  variant?: ComponentProps<typeof Button>["variant"];
}) {
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();

    if (submitting.current || submitDisabled) {
      return;
    }

    const data = new FormData(event.currentTarget);
    submitting.current = true;
    setBusy(true);
    setError("");

    try {
      await onSubmit(data);
    } catch (error_) {
      setError(errorMessage(error_, fallback));
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <form id={id} onSubmit={handleSubmit} className={className} aria-busy={busy}>
      <fieldset disabled={busy} className="stack min-w-0">
        {children}
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <Button type="submit" disabled={submitDisabled} variant={variant}>
          {busy ? "Espera un momento…" : submit}
        </Button>
      </fieldset>
    </form>
  );
}

export function field(data: FormData, name: string) {
  const value = data.get(name);

  return typeof value === "string" ? value.trim() : "";
}

export async function copyText(value: string, success: string) {
  try {
    await navigator.clipboard.writeText(value);
    toast.success(success);
  } catch {
    toast.error("No pudimos copiar. Intenta de nuevo.");
  }
}

export async function shareText(text: string, url?: string) {
  if (navigator.share) {
    try {
      await navigator.share({ text, url });

      return;
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        return;
      }
    }
  }

  await copyText(url ?? text, url ? "Enlace copiado" : "@handle copiado");
}
