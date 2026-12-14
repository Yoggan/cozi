import { useEffect, useState } from "react";
import { AppState } from "react-native";

const minute = 60_000;
const currentMinute = () => Math.floor(Date.now() / minute) * minute;

/** Advances time-based query views even when no relevant data has been written. Mirrors web. */
export function useDisplayTime() {
  const [displayNow, setDisplayNow] = useState(currentMinute);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;

    const tick = () => {
      setDisplayNow(currentMinute());
      timer = setTimeout(tick, minute - (Date.now() % minute));
    };

    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        clearTimeout(timer);
        tick();
      }
    });

    tick();

    return () => {
      clearTimeout(timer);
      subscription.remove();
    };
  }, []);

  return displayNow;
}

/** Keeps the current view mounted while Convex loads a new minute for it. */
export function useLastQueryResult<T>(key: string | null, result: T | undefined) {
  const [previous, setPrevious] = useState({ key, result });

  if (previous.key !== key || (result !== undefined && previous.result !== result)) {
    setPrevious({ key, result });
  }

  return result === undefined && previous.key === key ? previous.result : result;
}
