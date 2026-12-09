import { useConversation } from "@cozi/backend/client/use-conversation";
import { api } from "@cozi/backend/convex/_generated/api";
import { Button, buttonVariants } from "@cozi/ui/components/button";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useMutation } from "convex/react";
import { ConvexError } from "convex/values";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

import { Empty, Form, Loading, Page, field } from "@/components/cozi";
import { dateTime, errorMessage, money, orderLabels } from "@/lib/cozi";

export const Route = createFileRoute("/_auth/messages/$threadId")({ component: Thread });

function Thread() {
  const { threadId } = Route.useParams();
  const thread = useConversation(threadId);
  const send = useMutation(api.messages.sendMessage);
  const markRead = useMutation(api.messages.markRead);
  const setCounterpartBlocked = useMutation(api.messages.setCounterpartBlocked);
  const reportThread = useMutation(api.messages.reportThread);
  const [draft, setDraft] = useState("");
  const [isModerating, setIsModerating] = useState(false);
  const conversation = useRef<HTMLUListElement>(null);
  const id = thread?.threadId;
  const [following, setFollowing] = useState(true);
  const [hasNewItems, setHasNewItems] = useState(false);
  const newest = thread?.timeline.at(-1);
  const previousNewest = useRef<string>(undefined);
  const newestId = newest?.kind === "message" ? newest.messageId : newest?.publicId;
  const unread = thread?.unreadCount ?? 0;
  const lastMessageAt = thread?.lastMessageAt;

  useEffect(() => {
    if (!id || !unread || !following) {
      return;
    }

    void markRead({ threadId: id }).catch(() => undefined);
  }, [following, id, lastMessageAt, markRead, unread]);

  useEffect(() => {
    const list = conversation.current;

    if (list && following) {
      list.scrollTop = list.scrollHeight;
    } else if (list && newestId && previousNewest.current !== newestId) {
      setHasNewItems(true);
    }

    previousNewest.current = newestId;
  }, [following, id, newestId]);

  if (thread === undefined) {
    return (
      <Page title="Mensajes">
        <Loading />
      </Page>
    );
  }

  if (!thread) {
    return (
      <Page title="Conversación no disponible">
        <Empty>Abre una conversación desde Mensajes.</Empty>
      </Page>
    );
  }

  async function moderate(action: () => Promise<null>, fallback: string) {
    setIsModerating(true);

    try {
      await action();
    } catch (error) {
      toast.error(errorMessage(error, fallback));
    } finally {
      setIsModerating(false);
    }
  }

  return (
    <Page
      title={thread.counterpartName}
      subtitle={thread.counterpartHandle ? `@${thread.counterpartHandle}` : undefined}
    >
      {thread.order?.isBusinessOrder && (
        <Link
          to="/order/$publicId"
          params={{ publicId: thread.order.publicId }}
          className={buttonVariants({ variant: "secondary" })}
        >
          Ver detalle del pago
        </Link>
      )}
      <div key={thread.threadId} className="panel space-y-4">
        {thread.canBlockOrReport && (
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              disabled={isModerating}
              onClick={() => {
                const blocked = !thread.blockedByViewer;

                const prompt = blocked
                  ? "¿Bloquear esta cuenta? Se desactivará el envío entre ambas cuentas. Podrás seguir leyendo el historial."
                  : "¿Desbloquear esta cuenta en todas tus conversaciones?";

                if (window.confirm(prompt)) {
                  void moderate(
                    () => setCounterpartBlocked({ threadId: thread.threadId, blocked }),
                    "No pudimos cambiar el bloqueo.",
                  );
                }
              }}
            >
              {thread.blockedByViewer ? "Desbloquear" : "Bloquear"}
            </Button>
            {thread.reportStatus !== "available" ? (
              <p role="status" className="text-sm text-muted-foreground">
                {
                  {
                    pending: "Reporte enviado",
                    reviewed: "Reporte revisado",
                    syncing: "Actualizando reportes…",
                  }[thread.reportStatus]
                }
              </p>
            ) : (
              <Button
                type="button"
                variant="outline"
                disabled={isModerating}
                onClick={() => {
                  if (
                    window.confirm(
                      "¿Reportar esta conversación? Soporte de Cozi podrá revisar hasta 20 mensajes, incluido el último que recibiste.",
                    )
                  ) {
                    void moderate(
                      () => reportThread({ threadId: thread.threadId }),
                      "No pudimos enviar el reporte.",
                    );
                  }
                }}
              >
                Reportar conversación
              </Button>
            )}
          </div>
        )}
        <ul
          ref={conversation}
          onScroll={({ currentTarget }) => {
            const atBottom =
              currentTarget.scrollHeight - currentTarget.scrollTop - currentTarget.clientHeight <
              72;

            setFollowing(atBottom);

            if (atBottom) {
              setHasNewItems(false);
            }
          }}
          aria-label="Conversación"
          tabIndex={0}
          className="grid max-h-[55svh] gap-3 overflow-y-auto p-1"
        >
          {thread.timeline.map((message) =>
            message.kind === "transaction" ? (
              <li
                key={message.publicId}
                className="justify-self-center rounded-md border bg-muted p-3"
              >
                <Link
                  to="/order/$publicId"
                  params={{ publicId: message.publicId }}
                  className="font-medium underline"
                >
                  {money(message.amountCents)}
                </Link>
                <p className="mt-1 text-xs text-muted-foreground">
                  {message.isRequest
                    ? message.direction === "in"
                      ? "Cobro que creaste"
                      : "Cobro que recibiste"
                    : message.direction === "in"
                      ? "Envío hacia ti"
                      : "Envío de tu parte"}
                  {" · "}
                  {message.concept}
                </p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {orderLabels[message.status]} · {dateTime(message.createdAt)}
                </p>
              </li>
            ) : (
              <li
                key={message.messageId}
                className={`max-w-[90%] rounded-md border p-3 ${message.isMine ? "justify-self-end bg-muted" : "justify-self-start bg-background"}`}
              >
                <p className="break-words whitespace-pre-wrap">{message.text}</p>
                <p className="mt-1 text-xs text-muted-foreground">
                  {message.isMine ? "Tú" : thread.counterpartName} · {dateTime(message.createdAt)}
                </p>
              </li>
            ),
          )}
        </ul>
        {hasNewItems ? (
          <Button
            variant="secondary"
            onClick={() => {
              setHasNewItems(false);
              setFollowing(true);
            }}
          >
            Ver lo nuevo
          </Button>
        ) : null}
        {thread.canSend ? (
          <Form
            className="stack"
            submit="Enviar mensaje"
            fallback="No pudimos enviar tu mensaje. Intenta de nuevo."
            onSubmit={async (data) => {
              const text = field(data, "message");

              if (!text) {
                throw new ConvexError("Escribe un mensaje.");
              }

              await send({ threadId: thread.threadId, text });
              setDraft("");
              setHasNewItems(false);
              setFollowing(true);
            }}
          >
            <label className="field">
              Mensaje
              <textarea
                name="message"
                className="field-control"
                rows={2}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                required
                maxLength={1000}
              />
            </label>
          </Form>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            No se pueden enviar mensajes en esta conversación.
          </p>
        )}
      </div>
    </Page>
  );
}
