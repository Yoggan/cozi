import { api } from "@cozi/backend/convex/_generated/api";
import { buttonVariants } from "@cozi/ui/components/button";
import { Link, useLocation, useMatches, useRouteContext } from "@tanstack/react-router";
import { useConvexAuth, useQuery } from "convex/react";
import { useMotionValueEvent, useScroll } from "motion/react";
import { ChatCircleTextIcon, ReceiptIcon, StorefrontIcon, WalletIcon } from "@phosphor-icons/react";
import { useEffect, useState } from "react";

import { WORDMARK_DOTS, WORDMARK_STROKES, WORDMARK_VIEW_BOX } from "../../../shared/cozi-logo";
import { messagesTabLabel } from "../../../shared/conversation";
import UserMenu from "@/components/user-menu";
import { needsOnboarding } from "@/lib/profile";

const personalNav = [
  { to: "/dashboard", label: "Inicio", Icon: WalletIcon },
  { to: "/activity", label: "Actividad", Icon: ReceiptIcon },
  { to: "/messages", label: "Mensajes", Icon: ChatCircleTextIcon },
] as const;

const businessNav = [
  { to: "/dashboard", label: "Inicio", Icon: WalletIcon },
  { to: "/business", label: "Negocio", Icon: StorefrontIcon },
  { to: "/messages", label: "Mensajes", Icon: ChatCircleTextIcon },
] as const;

export default function Header() {
  const { token } = useRouteContext({ from: "__root__" });
  const isLanding = useLocation({ select: (location) => location.pathname === "/" });

  // These pages carry their own way to sign in.
  const signInRoute = useMatches({
    select: (matches) =>
      matches.find(({ routeId }) => routeId === "/_auth" || routeId === "/forgot-password")
        ?.routeId,
  });

  const { isAuthenticated, isLoading } = useConvexAuth();
  const profile = useQuery(api.users.getMe, isAuthenticated ? {} : "skip");
  const ready = profile && !needsOnboarding(profile);
  const unread = useQuery(api.messages.unreadTotal, ready ? {} : "skip") ?? 0;
  const nav = profile?.accountType === "business" ? businessNav : personalNav;
  const showSignIn = !isAuthenticated && (!isLoading || !token) && !signInRoute;
  const borderlessLanding = isLanding && !isAuthenticated;
  const [landingSolid, setLandingSolid] = useState(true);
  const { scrollY } = useScroll();

  useMotionValueEvent(scrollY, "change", (latest) => {
    if (borderlessLanding) {
      setLandingSolid(latest > 16);
    }
  });

  useEffect(() => {
    if (!borderlessLanding) {
      return;
    }

    const frame = requestAnimationFrame(() => {
      setLandingSolid(window.scrollY > 16);
    });

    return () => cancelAnimationFrame(frame);
  }, [borderlessLanding]);

  if (borderlessLanding) {
    return (
      <header className="landing-nav">
        <div
          aria-hidden="true"
          className={`landing-nav-frost absolute inset-0 -z-10 transition-opacity duration-500 motion-reduce:transition-none ${
            landingSolid ? "opacity-100" : "opacity-0"
          }`}
        />
        <div className="landing-nav-in mx-auto w-full max-w-[1200px]">
          <Link to="/" aria-label="Cozi, inicio" className="landing-logo">
            <svg width="26" height="26" viewBox="0 0 32 32" aria-hidden="true">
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
          <nav className="landing-nav-links" aria-label="Principal">
            <a className="landing-nav-link" href="#como-funciona">
              Cómo funciona
            </a>
            <a className="landing-nav-link" href="#negocios">
              Negocios
            </a>
            <a className="landing-nav-link" href="#preguntas">
              Preguntas
            </a>
            {showSignIn && (
              <Link to="/dashboard" className="landing-nav-signin">
                Inicia sesión
              </Link>
            )}
            <a className="landing-nav-cta" href="#lista">
              Unirme a la lista
            </a>
          </nav>
        </div>
      </header>
    );
  }

  return (
    <header className="sticky top-0 z-30 border-b border-border bg-background sm:bg-background/85 sm:backdrop-blur-md">
      <div className="mx-auto grid min-h-17 max-w-5xl grid-cols-[1fr_auto_1fr] items-center gap-2 px-4 sm:px-8">
        <Link
          to={isAuthenticated ? "/dashboard" : "/"}
          aria-label="Cozi, inicio"
          // The 44px target is signed-in polish; public pages keep their original header.
          className={`${isAuthenticated ? "min-h-11 " : ""}flex w-fit shrink-0 items-center text-[2rem] leading-none font-extrabold tracking-[-0.09em]`}
        >
          {signInRoute === "/_auth" && !isAuthenticated ? (
            <svg aria-hidden="true" width="60" height="27" viewBox={WORDMARK_VIEW_BOX}>
              <path
                d={WORDMARK_STROKES}
                fill="none"
                stroke="currentColor"
                strokeWidth={26.88}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <path d={WORDMARK_DOTS} fill="currentColor" />
            </svg>
          ) : (
            "cozi"
          )}
        </Link>
        {ready && (
          // Phones get the native bottom tab bar; wider screens keep it in the header.
          <nav
            aria-label="Principal"
            data-tabbar
            className="fixed inset-x-4 bottom-[max(10px,env(safe-area-inset-bottom))] z-40 grid h-[66px] grid-cols-3 gap-1 rounded-full border border-foreground/8 bg-card p-1.5 shadow-lg shadow-black/20 sm:static sm:flex sm:h-auto sm:shadow-none"
          >
            {nav.map(({ to, label, Icon }) => (
              <Link
                to={to}
                key={to}
                aria-label={to === "/messages" ? messagesTabLabel(unread) : undefined}
                className="relative flex flex-col items-center justify-center gap-0.5 rounded-full px-1 text-xs sm:px-4 font-semibold tracking-[0.015em] transition-colors sm:min-h-11 sm:flex-row sm:gap-2 sm:text-sm sm:tracking-normal"
                activeOptions={{ exact: to === "/dashboard" }}
                activeProps={{
                  className: "bg-foreground/7 text-foreground dark:bg-foreground/10",
                }}
                inactiveProps={{ className: "text-foreground/65 hover:text-foreground" }}
              >
                {({ isActive }) => (
                  <>
                    <span className="relative">
                      <Icon
                        aria-hidden="true"
                        weight={isActive ? "fill" : "regular"}
                        className="size-5"
                      />
                      {to === "/messages" && unread > 0 && (
                        <span
                          aria-hidden="true"
                          className="absolute -top-1.5 -right-2.5 grid min-w-4 place-items-center rounded-full bg-highlight px-1 text-[10px] leading-4 font-bold text-highlight-foreground tabular-nums"
                        >
                          {unread > 9 ? "9+" : unread}
                        </span>
                      )}
                    </span>
                    {label}
                  </>
                )}
              </Link>
            ))}
          </nav>
        )}
        {ready && (
          <div className="col-start-3 justify-self-end">
            <UserMenu name={profile.displayName} src={profile.avatarUrl} />
          </div>
        )}
        {showSignIn && (
          <Link
            to="/dashboard"
            className={buttonVariants({
              variant: "secondary",
              size: "sm",
              className: "col-start-3 justify-self-end px-4",
            })}
          >
            Inicia sesión
          </Link>
        )}
      </div>
    </header>
  );
}
