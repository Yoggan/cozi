import { Link } from "@tanstack/react-router";

export function PublicFooter() {
  return (
    <footer className="border-t border-border bg-background text-muted-foreground">
      <div className="mx-auto flex w-full max-w-[1200px] flex-wrap items-center gap-x-6 gap-y-4 px-4 py-8 pb-12 text-[0.9375rem] md:px-8">
        <Link
          to="/"
          aria-label="Cozi, inicio"
          className="inline-flex items-center gap-2 rounded-lg text-2xl leading-none font-extrabold tracking-[-0.04em] text-foreground"
        >
          <svg width="24" height="24" viewBox="0 0 32 32" aria-hidden="true">
            <path
              d="M24.5 9.2A11 11 0 1 0 24.5 22.8"
              fill="none"
              stroke="currentColor"
              strokeWidth="4.2"
              strokeLinecap="round"
            />
            <circle cx="16.5" cy="16" r="4.2" fill="currentColor" />
          </svg>
          cozi
        </Link>
        <span>© 2026 Cozi</span>
        <nav aria-label="Legal" className="ml-auto flex flex-wrap gap-6">
          <Link to="/terminos" className="rounded-lg transition-colors hover:text-foreground">
            Términos
          </Link>
          <Link to="/privacidad" className="rounded-lg transition-colors hover:text-foreground">
            Privacidad
          </Link>
          <Link to="/dashboard" className="rounded-lg transition-colors hover:text-foreground">
            Inicia sesión
          </Link>
        </nav>
      </div>
    </footer>
  );
}
