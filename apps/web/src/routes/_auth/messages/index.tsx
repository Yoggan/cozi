import { api } from "@cozi/backend/convex/_generated/api";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useQuery } from "convex/react";

import { conversationPreview, unreadLabel } from "../../../../../shared/conversation";
import { Avatar, Empty, Loading, Page } from "@/components/cozi";
import { dateTime } from "@/lib/cozi";

export const Route = createFileRoute("/_auth/messages/")({ component: Messages });

function Messages() {
  const threads = useQuery(api.messages.listThreads, { limit: 50 });

  return (
    <Page title="Mensajes" wide>
      {!threads ? (
        <Loading />
      ) : threads.length === 0 ? (
        <Empty>Tus conversaciones sobre pagos y pedidos aparecerán aquí.</Empty>
      ) : (
        <ul className="panel divide-y py-0 sm:py-0">
          {threads.map((thread) => (
            <li key={thread.threadId}>
              <Link
                to="/messages/$threadId"
                params={{ threadId: thread.threadId }}
                className="list-row rounded-sm"
              >
                <div className="flex min-w-0 items-center gap-3">
                  <Avatar name={thread.counterpartName} />
                  <div className="min-w-0">
                    <p className="truncate font-bold">{thread.counterpartName}</p>
                    {thread.counterpartHandle && (
                      <p className="text-sm text-muted-foreground">@{thread.counterpartHandle}</p>
                    )}
                    <p className="line-clamp-2 text-sm text-muted-foreground">
                      {conversationPreview(thread)}
                    </p>
                  </div>
                </div>
                <div className="max-w-[34%] shrink-0 text-right text-xs text-muted-foreground">
                  <p>{dateTime(thread.lastMessageAt)}</p>
                  {thread.unreadCount > 0 && (
                    <p className="mt-1 ml-auto w-fit rounded-full bg-highlight px-2 py-0.5 font-semibold text-highlight-foreground">
                      <span aria-hidden="true">{thread.unreadCount} sin leer</span>
                      <span className="sr-only">{unreadLabel(thread.unreadCount)}</span>
                    </p>
                  )}
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
