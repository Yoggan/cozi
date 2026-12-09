import { cronJobs } from "convex/server";

import { internal } from "./_generated/api";

const crons = cronJobs();

crons.interval(
  "index legacy conversation reports",
  { minutes: 5 },
  internal.messageSupport.backfillReportKeys,
);

crons.interval(
  "advance refund request deadlines",
  { minutes: 1 },
  internal.orders.advanceRefundRequestDeadlines,
);

crons.interval("advance refund deadlines", { minutes: 1 }, internal.refunds.advanceDeadlines);

crons.interval(
  "materialize prior refund cases",
  { minutes: 5 },
  internal.refunds.materializePriorCases,
);

crons.interval(
  "backfill seller refund actions",
  { minutes: 5 },
  internal.refunds.backfillSellerActions,
);

crons.interval("prune expired waitlist requests", { hours: 6 }, internal.waitlist.pruneExpired);

crons.interval(
  "prune expired mobile notifications",
  { hours: 6 },
  internal.mobileNotifications.pruneExpired,
);

crons.interval(
  "reconcile aging Pey payments",
  { minutes: 5 },
  internal.pey.actions.reconcilePayments,
);

// Facturación de "Cozi negocios" del mes cerrado: día 1 a las 09:00 de Hermosillo (UTC-7).
crons.cron(
  "invoice businesses for the closed month",
  "0 16 1 * *",
  internal.billing.actions.runMonthlyInvoicing,
  {},
);

crons.interval(
  "mark overdue business invoices",
  { hours: 6 },
  internal.billing.invoices.markOverdueInvoices,
);

export default crons;
