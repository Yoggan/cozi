import { useReducedMotion } from "motion/react";
import { useEffect, useRef } from "react";

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  phase: number;
  speed: number;
};

export function Fireflies({ className = "ff" }: { className?: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const reduced = useReducedMotion();

  useEffect(() => {
    const canvas = canvasRef.current;

    if (
      reduced ||
      !canvas ||
      typeof ResizeObserver === "undefined" ||
      typeof IntersectionObserver === "undefined"
    ) {
      return;
    }

    const ctx = canvas.getContext("2d");

    if (!ctx) {
      return;
    }

    const sprite = document.createElement("canvas");
    sprite.width = 32;
    sprite.height = 32;
    const spriteCtx = sprite.getContext("2d");

    if (!spriteCtx) {
      return;
    }

    const glow = spriteCtx.createRadialGradient(16, 16, 0, 16, 16, 16);
    glow.addColorStop(0, "rgba(225,255,205,1)");
    glow.addColorStop(0.25, "rgba(170,240,150,.5)");
    glow.addColorStop(1, "rgba(120,220,120,0)");
    spriteCtx.fillStyle = glow;
    spriteCtx.fillRect(0, 0, 32, 32);

    let width = 0;
    let height = 0;
    let particles: Array<Particle> = [];
    let running = false;
    let raf = 0;

    const resize = new ResizeObserver(() => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      canvas.width = width * dpr;
      canvas.height = height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const count = Math.round(Math.min(22, Math.max(8, (width * height) / 45_000)));
      particles = Array.from({ length: count }, () => ({
        x: Math.random() * width,
        y: Math.random() * height,
        vx: (Math.random() - 0.5) * 0.16,
        vy: -(0.04 + Math.random() * 0.12),
        size: 6 + Math.random() * 12,
        phase: Math.random() * 6.28,
        speed: 0.4 + Math.random() * 0.7,
      }));
    });

    const draw = (time: number) => {
      ctx.clearRect(0, 0, width, height);

      for (const particle of particles) {
        particle.x += particle.vx + Math.sin(time / 3200 + particle.phase) * 0.08;
        particle.y += particle.vy;

        if (particle.y < -20) {
          particle.y = height + 20;
          particle.x = Math.random() * width;
        }

        if (particle.x < -20) {
          particle.x = width + 20;
        } else if (particle.x > width + 20) {
          particle.x = -20;
        }

        ctx.globalAlpha =
          0.12 + 0.4 * (0.5 + 0.5 * Math.sin((time / 1000) * particle.speed + particle.phase));
        ctx.drawImage(
          sprite,
          particle.x - particle.size / 2,
          particle.y - particle.size / 2,
          particle.size,
          particle.size,
        );
      }

      if (running) {
        raf = requestAnimationFrame(draw);
      }
    };

    const observer = new IntersectionObserver(([entry]) => {
      if (entry.isIntersecting && !running) {
        running = true;
        raf = requestAnimationFrame(draw);
      } else if (!entry.isIntersecting) {
        running = false;
        cancelAnimationFrame(raf);
      }
    });

    resize.observe(canvas);
    observer.observe(canvas);

    return () => {
      running = false;
      cancelAnimationFrame(raf);
      resize.disconnect();
      observer.disconnect();
    };
  }, [reduced]);

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />;
}
