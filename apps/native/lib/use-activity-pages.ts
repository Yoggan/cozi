import { api } from "@cozi/backend/convex/_generated/api";
import type { FunctionArgs } from "convex/server";
import { usePaginatedQuery } from "convex-helpers/react";
import { useEffect, useState } from "react";

type ActivityArgs = Omit<FunctionArgs<typeof api.p2p.listActivityPage>, "paginationOpts">;

const PAGE_OPTIONS = { initialNumItems: 20 };
const MAX_EMPTY_CONTINUATIONS = 4;

type Scan = {
  key: string;
  after: string | null;
  remaining: number;
  phase: "waiting" | "idle";
};

export function useActivityPages(args: ActivityArgs, offline: boolean) {
  const { direction, kind, search } = args;
  const filtered = Boolean(direction || kind || search);
  const key = JSON.stringify([direction, kind, search]);

  const history = usePaginatedQuery(
    api.p2p.listActivityPage,
    filtered ? "skip" : args,
    PAGE_OPTIONS,
  );

  const searchPages = usePaginatedQuery(
    api.p2p.listScannedActivityPage,
    filtered ? args : "skip",
    PAGE_OPTIONS,
  );

  const { status, loadMore } = filtered ? searchPages : history;
  const [scope, setScope] = useState(key);
  const [scan, setScan] = useState<Scan | null>(null);

  if (scope !== key) {
    setScope(key);
    setScan(null);
  }

  const last = searchPages.results.at(-1);
  const marker = last && "scanCursor" in last ? last : undefined;
  const current = scan?.key === key ? scan : null;
  const cursor = marker?.scanCursor;
  const ready = filtered && status === "CanLoadMore" && cursor !== undefined;

  const completedPage =
    ready && (current ? current.phase === "waiting" && current.after !== cursor : cursor === null);

  const remaining = current?.remaining ?? MAX_EMPTY_CONTINUATIONS;
  const matched = marker?.matched === true;
  const scanPaused = completedPage && !matched && remaining === 0;

  useEffect(() => {
    if (!completedPage || cursor === undefined) {
      return;
    }

    const task = setTimeout(() => {
      if (matched) {
        setScan({ key, after: cursor, remaining, phase: "idle" });
      } else if (!offline && remaining > 0) {
        setScan({ key, after: cursor, remaining: remaining - 1, phase: "waiting" });
        loadMore(PAGE_OPTIONS.initialNumItems);
      }
    }, 0);

    return () => clearTimeout(task);
  }, [completedPage, cursor, key, loadMore, matched, offline, remaining]);

  function requestMore() {
    if (offline || status !== "CanLoadMore") {
      return;
    }

    if (cursor !== undefined && filtered) {
      setScan({ key, after: cursor, remaining: MAX_EMPTY_CONTINUATIONS - 1, phase: "waiting" });
    }

    loadMore(PAGE_OPTIONS.initialNumItems);
  }

  const results = filtered
    ? searchPages.results.filter(
        (item): item is (typeof history.results)[number] => "publicId" in item,
      )
    : history.results;

  return { results, status, requestMore, scanPaused };
}
