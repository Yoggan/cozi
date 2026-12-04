import type { ReactNode } from "react";

export type RefundPrototypeRole = "buyer" | "seller" | "support";

export interface RefundPrototypeVariantProps {
  role: RefundPrototypeRole;
  orderId: string;
  amount: string;
  status: string;
  summary: ReactNode;
  actions: ReactNode;
  history: ReactNode;
}
