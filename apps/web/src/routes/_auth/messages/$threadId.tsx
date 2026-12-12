import { useConversation } from "@cozi/backend/client/use-conversation";
import type { FunctionReturnType } from "convex/server";
import { api } from "@cozi/backend/convex/_generated/api";
import { Button } from "@cozi/ui/components/button";
import { Link, createFileRoute } from "@tanstack/react-router";
import { useMutation, useQuery } from "convex/react";
import { ConvexError } from "convex/values";
import { useEffect, useRef, useState } from "react";
import { BellSimpleIcon, BellSimpleSlashIcon } from "@phosphor-icons/react";
import { toast } from "sonner";

import { Empty, Form, Loading, Page, field } from "@/components/cozi";
import { dateTime, errorMessage, money } from "@/lib/cozi";
import { personalPaymentText } from "../../../../../shared/payment-bubble";

export const Route = createFileRoute("/_auth/messages/$threadId")({ component: Thread });

function Thread() {
  const { threadId } = Route.useParams();
  const thread = useConversation(threadId);
  const send = useMutation(api.messages.sendMessage);
  const markRead = useMutation(api.messages.markRead);
  const setCounterpartBlocked = useMutation(api.messages.setCounterpartBlocked);
  const reportThread = useMutation(api.messages.reportThread);
  const setMuted = useMutation(api.messages.setMuted);
  const authUser = useQuery(api.auth.getCurrentUser);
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
      <div key={thread.threadId} className="panel space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={isModerating || !authUser}
            onClick={() => {
              if (authUser) {
                void moderate(
                  () =>
                    setMuted({
                      threadId: thread.threadId,
                      muted: !thread.isMuted,
                      authUserId: authUser._id,
                    }),
                  "No pudimos actualizar esta conversación.",
                );
              }
            }}
          >
            {thread.isMuted ? <BellSimpleIcon /> : <BellSimpleSlashIcon />}
            {thread.isMuted ? "Quitar silencio" : "Silenciar"}
          </Button>
          {thread.canBlockOrReport && (
            <>
              <Button
                size="sm"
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
                  size="sm"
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
            </>
          )}
        </div>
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
          className="grid max-h-[55svh] min-w-0 grid-cols-1 gap-2 overflow-y-auto p-1"
        >
          {thread.timeline.length === 0 && (
            <li className="py-8 text-center text-sm text-muted-foreground">Aún no hay mensajes.</li>
          )}
          {thread.timeline.map((message) =>
            message.kind === "transaction" ? (
              <PaymentBubble
                key={message.publicId}
                order={{ ...message, kind: message.orderKind }}
              />
            ) : (
              <li
                key={message.messageId}
                className={`max-w-[85%] rounded-2xl px-4 py-2.5 ${message.isMine ? "justify-self-end rounded-br-sm bg-primary text-primary-foreground" : "justify-self-start rounded-bl-sm bg-muted"}`}
              >
                <p className="break-words whitespace-pre-wrap">{message.text}</p>
                <p className="mt-1 text-xs opacity-70">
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
                placeholder="Escribe un mensaje"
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

type ThreadOrder = NonNullable<
  NonNullable<FunctionReturnType<typeof api.messages.getThread>>["order"]
>;

function PaymentBubble({ order }: { order: ThreadOrder }) {
  const bubble = personalPaymentText(order);

  return (
    <li className={order.fromViewer ? "justify-self-end" : "justify-self-start"}>
      <Link
        to="/order/$publicId"
        params={{ publicId: order.publicId }}
        aria-label={`${bubble.title} de ${money(order.amountCents)}, ${order.concept}, ${bubble.status}. Ver detalle`}
        className="grid w-64 max-w-full grid-cols-1 gap-3 rounded-3xl border bg-muted px-5 py-4 text-center"
      >
        <span className="text-left text-xs font-semibold text-muted-foreground">
          {bubble.title}
        </span>
        <span
          className={`text-4xl font-bold tabular-nums tracking-tight ${
            bubble.received ? "text-success" : ""
          }`}
        >
          {money(order.amountCents)}
        </span>
        <span className="grid">
          <span className="line-clamp-2 break-words text-sm">{order.concept}</span>
          <span className="text-xs text-muted-foreground">
            {bubble.status} · {dateTime(order.createdAt)}
          </span>
        </span>
      </Link>
    </li>
  );
}
