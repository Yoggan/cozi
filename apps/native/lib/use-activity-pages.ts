import { api } from "@cozi/backend/convex/_generated/api";
import type { FunctionArgs } from "convex/server";
import { usePaginatedQuery } from "convex-helpers/react";
import { useEffect, useRef, useState } from "react";

type ActivityArgs = Omit<FunctionArgs<typeof api.p2p.listActivityPage>, "paginationOpts">;

const PAGE_SIZE = 20;
const MAX_EMPTY_CONTINUATIONS = 4;

export function useActivityPages(args: ActivityArgs, scope: string | null, offline: boolean) {
  const { results, status, loadMore } = usePaginatedQuery(api.p2p.listActivityPage, args, {
    initialNumItems: PAGE_SIZE,
  });

  const [paused, setPaused] = useState(false);
  const scan = useRef({ scope, count: 0, remaining: MAX_EMPTY_CONTINUATIONS, requested: true });

  useEffect(() => {
    if (scan.current.scope !== scope) {
      scan.current = { scope, count: 0, remaining: MAX_EMPTY_CONTINUATIONS, requested: true };
      setPaused(false);
    }

    const current = scan.current;

    if (results.length !== current.count) {
      current.count = results.length;
      current.requested = false;
      setPaused(false);
    }

    if (scope === null || offline || status !== "CanLoadMore" || !current.requested) {
      return;
    }

    if (current.remaining === 0) {
      setPaused(true);

      return;
    }

    current.remaining -= 1;
    loadMore(PAGE_SIZE);
  }, [loadMore, offline, results.length, scope, status]);

  function requestMore() {
    if (offline || status !== "CanLoadMore") {
      return;
    }

    scan.current = {
      scope,
      count: results.length,
      remaining: MAX_EMPTY_CONTINUATIONS - 1,
      requested: true,
    };
    setPaused(false);
    loadMore(PAGE_SIZE);
  }

  return { results, status, requestMore, scanPaused: paused && status === "CanLoadMore" };
}
