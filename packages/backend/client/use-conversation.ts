import { useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useState } from "react";

import { api } from "../convex/_generated/api";
import { conversationItems } from "./conversation";

export type { ThreadOrder } from "./conversation";

export function useConversation(threadId: string | undefined) {
  const snapshot = useQuery(api.messages.getThread, threadId ? { threadId } : "skip");
  const openLegacy = useMutation(api.messages.openLegacyThread);
  const [checkedLink, setCheckedLink] = useState<string>();

  useEffect(() => {
    if (!threadId || snapshot !== null || checkedLink === threadId) {
      return;
    }

    let active = true;

    const finish = () => {
      if (active) {
        setCheckedLink(threadId);
      }
    };

    void openLegacy({ threadId }).then(finish, finish);

    return () => {
      active = false;
    };
  }, [checkedLink, openLegacy, snapshot, threadId]);

  const conversation = useMemo(
    () => (snapshot ? { ...snapshot, ...conversationItems(snapshot) } : snapshot),
    [snapshot],
  );

  return conversation === null && checkedLink !== threadId ? undefined : conversation;
}
