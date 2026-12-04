import { useEffect, useState } from "react";

const minute = 60_000;
const currentMinute = () => Math.floor(Date.now() / minute) * minute;

/** Advances time-based query views even when no relevant data has been written. */
export function useDisplayTime() {
  const [displayNow, setDisplayNow] = useState(currentMinute);

  useEffect(() => {
    let timer: number;

    const tick = () => {
      const now = Date.now();
      setDisplayNow(Math.floor(now / minute) * minute);
      timer = window.setTimeout(tick, minute - (now % minute));
    };

    const resume = () => {
      window.clearTimeout(timer);
      tick();
    };

    tick();
    document.addEventListener("visibilitychange", resume);

    return () => {
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, []);

  return displayNow;
}

/** Keeps the current form mounted while Convex loads a new minute for the same view. */
export function useLastQueryResult<T>(key: string | null, result: T | undefined) {
  const [previous, setPrevious] = useState({ key, result });

  if (previous.key !== key || (result !== undefined && previous.result !== result)) {
    setPrevious({ key, result });
  }

  return result === undefined && previous.key === key ? previous.result : result;
}
