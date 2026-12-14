import { api } from "@cozi/backend/convex/_generated/api";
import { useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import type { ViewStyle } from "react-native";

import { RequestCard } from "@/components/request-card";
import { RequestClosure } from "@/components/request-closure";
import { ShareRequest } from "@/components/share-request";
import { SplitRequest } from "@/components/split-request";
import { canShareRequest } from "@/lib/request-tools";
import { useDisplayTime, useLastQueryResult } from "@/lib/use-display-time";

type Order = NonNullable<FunctionReturnType<typeof api.orders.getByPublicId>>;

/**
 * Requester tools for a Cobrar Request with no assigned payer, matching the web order page:
 * share the guest link, split it into shares, and stop collecting / replace it.
 */
export function RequestSharing({ order, cardStyle }: { order: Order; cardStyle?: ViewStyle }) {
  const displayNow = useDisplayTime();
  const isParent = order.splitRole === "parent" && order.direction === "in";

  const progress = useLastQueryResult(
    isParent ? order.orderId : null,
    useQuery(
      api.requestSplit.getRequesterProgress,
      isParent ? { orderId: order.orderId, displayNow } : "skip",
    ),
  );

  const canShare = canShareRequest(order, displayNow);

  // Until progress loads we can't tell whether an existing split is locked or already closed.
  const canSplit =
    canShare && order.splitRole !== "share" && (!isParent || (progress && !progress.closure));

  return (
    <>
      {canShare && !order.isBillSplitRequest ? (
        <RequestCard style={cardStyle}>
          <ShareRequest
            orderId={order.orderId}
            publicId={order.publicId}
            enabled={order.publicCheckout}
            fullTotalCents={order.splitRole ? null : order.totalCents}
          />
        </RequestCard>
      ) : null}
      {canSplit ? (
        <RequestCard style={cardStyle}>
          <SplitRequest
            orderId={order.orderId}
            totalCents={order.totalCents}
            split={isParent}
            readOnly={order.isBillSplitRequest}
            progress={progress ?? null}
          />
        </RequestCard>
      ) : null}
      {progress ? (
        <RequestClosure orderId={order.orderId} progress={progress} cardStyle={cardStyle} />
      ) : null}
    </>
  );
}
