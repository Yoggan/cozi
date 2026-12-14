/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as auth from "../auth.js";
import type * as billing_actions from "../billing/actions.js";
import type * as billing_charges from "../billing/charges.js";
import type * as billing_invoices from "../billing/invoices.js";
import type * as billing_switch from "../billing/switch.js";
import type * as businesses from "../businesses.js";
import type * as closeout from "../closeout.js";
import type * as contacts from "../contacts.js";
import type * as crons from "../crons.js";
import type * as guestCheckout from "../guestCheckout.js";
import type * as healthCheck from "../healthCheck.js";
import type * as http from "../http.js";
import type * as lib_bankAccounts from "../lib/bankAccounts.js";
import type * as lib_bankOwnership from "../lib/bankOwnership.js";
import type * as lib_billing from "../lib/billing.js";
import type * as lib_businessDay from "../lib/businessDay.js";
import type * as lib_clabeOwnership from "../lib/clabeOwnership.js";
import type * as lib_codiPresentation from "../lib/codiPresentation.js";
import type * as lib_codiPresentationDeadline from "../lib/codiPresentationDeadline.js";
import type * as lib_codiQr from "../lib/codiQr.js";
import type * as lib_conversationThreads from "../lib/conversationThreads.js";
import type * as lib_email from "../lib/email.js";
import type * as lib_equalShares from "../lib/equalShares.js";
import type * as lib_expiry from "../lib/expiry.js";
import type * as lib_guestCheckout from "../lib/guestCheckout.js";
import type * as lib_handles from "../lib/handles.js";
import type * as lib_historyPagination from "../lib/historyPagination.js";
import type * as lib_identifiers from "../lib/identifiers.js";
import type * as lib_inventory from "../lib/inventory.js";
import type * as lib_merchantQr from "../lib/merchantQr.js";
import type * as lib_messageModeration from "../lib/messageModeration.js";
import type * as lib_messageUnread from "../lib/messageUnread.js";
import type * as lib_orderAmount from "../lib/orderAmount.js";
import type * as lib_orderParties from "../lib/orderParties.js";
import type * as lib_p2pAmount from "../lib/p2pAmount.js";
import type * as lib_passwordRecovery from "../lib/passwordRecovery.js";
import type * as lib_peyFailure from "../lib/peyFailure.js";
import type * as lib_refundIdentity from "../lib/refundIdentity.js";
import type * as lib_refundUploads from "../lib/refundUploads.js";
import type * as lib_refundWorkflow from "../lib/refundWorkflow.js";
import type * as lib_requestClosure from "../lib/requestClosure.js";
import type * as lib_requestSplit from "../lib/requestSplit.js";
import type * as lib_securityPhone from "../lib/securityPhone.js";
import type * as lib_shareRelease from "../lib/shareRelease.js";
import type * as lib_sms from "../lib/sms.js";
import type * as lib_splitProgress from "../lib/splitProgress.js";
import type * as lib_stateMachines from "../lib/stateMachines.js";
import type * as lib_storage from "../lib/storage.js";
import type * as messageMigration from "../messageMigration.js";
import type * as messageSupport from "../messageSupport.js";
import type * as messages from "../messages.js";
import type * as mobileNotifications from "../mobileNotifications.js";
import type * as orders from "../orders.js";
import type * as p2p from "../p2p.js";
import type * as passwordResetEmail from "../passwordResetEmail.js";
import type * as pey_actions from "../pey/actions.js";
import type * as pey_client from "../pey/client.js";
import type * as pey_mutations from "../pey/mutations.js";
import type * as pey_ownership from "../pey/ownership.js";
import type * as pey_paymentLookup from "../pey/paymentLookup.js";
import type * as pey_qrCompatibility from "../pey/qrCompatibility.js";
import type * as pey_queries from "../pey/queries.js";
import type * as pey_reconciliation from "../pey/reconciliation.js";
import type * as pey_types from "../pey/types.js";
import type * as pey_webhook from "../pey/webhook.js";
import type * as products from "../products.js";
import type * as refunds from "../refunds.js";
import type * as requestClosure from "../requestClosure.js";
import type * as requestSplit from "../requestSplit.js";
import type * as securityAlertEmail from "../securityAlertEmail.js";
import type * as securityAlerts from "../securityAlerts.js";
import type * as securityEmail from "../securityEmail.js";
import type * as securityPhone from "../securityPhone.js";
import type * as splits from "../splits.js";
import type * as users from "../users.js";
import type * as waitlist from "../waitlist.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  auth: typeof auth;
  "billing/actions": typeof billing_actions;
  "billing/charges": typeof billing_charges;
  "billing/invoices": typeof billing_invoices;
  "billing/switch": typeof billing_switch;
  businesses: typeof businesses;
  closeout: typeof closeout;
  contacts: typeof contacts;
  crons: typeof crons;
  guestCheckout: typeof guestCheckout;
  healthCheck: typeof healthCheck;
  http: typeof http;
  "lib/bankAccounts": typeof lib_bankAccounts;
  "lib/bankOwnership": typeof lib_bankOwnership;
  "lib/billing": typeof lib_billing;
  "lib/businessDay": typeof lib_businessDay;
  "lib/clabeOwnership": typeof lib_clabeOwnership;
  "lib/codiPresentation": typeof lib_codiPresentation;
  "lib/codiPresentationDeadline": typeof lib_codiPresentationDeadline;
  "lib/codiQr": typeof lib_codiQr;
  "lib/conversationThreads": typeof lib_conversationThreads;
  "lib/email": typeof lib_email;
  "lib/equalShares": typeof lib_equalShares;
  "lib/expiry": typeof lib_expiry;
  "lib/guestCheckout": typeof lib_guestCheckout;
  "lib/handles": typeof lib_handles;
  "lib/historyPagination": typeof lib_historyPagination;
  "lib/identifiers": typeof lib_identifiers;
  "lib/inventory": typeof lib_inventory;
  "lib/merchantQr": typeof lib_merchantQr;
  "lib/messageModeration": typeof lib_messageModeration;
  "lib/messageUnread": typeof lib_messageUnread;
  "lib/orderAmount": typeof lib_orderAmount;
  "lib/orderParties": typeof lib_orderParties;
  "lib/p2pAmount": typeof lib_p2pAmount;
  "lib/passwordRecovery": typeof lib_passwordRecovery;
  "lib/peyFailure": typeof lib_peyFailure;
  "lib/refundIdentity": typeof lib_refundIdentity;
  "lib/refundUploads": typeof lib_refundUploads;
  "lib/refundWorkflow": typeof lib_refundWorkflow;
  "lib/requestClosure": typeof lib_requestClosure;
  "lib/requestSplit": typeof lib_requestSplit;
  "lib/securityPhone": typeof lib_securityPhone;
  "lib/shareRelease": typeof lib_shareRelease;
  "lib/sms": typeof lib_sms;
  "lib/splitProgress": typeof lib_splitProgress;
  "lib/stateMachines": typeof lib_stateMachines;
  "lib/storage": typeof lib_storage;
  messageMigration: typeof messageMigration;
  messageSupport: typeof messageSupport;
  messages: typeof messages;
  mobileNotifications: typeof mobileNotifications;
  orders: typeof orders;
  p2p: typeof p2p;
  passwordResetEmail: typeof passwordResetEmail;
  "pey/actions": typeof pey_actions;
  "pey/client": typeof pey_client;
  "pey/mutations": typeof pey_mutations;
  "pey/ownership": typeof pey_ownership;
  "pey/paymentLookup": typeof pey_paymentLookup;
  "pey/qrCompatibility": typeof pey_qrCompatibility;
  "pey/queries": typeof pey_queries;
  "pey/reconciliation": typeof pey_reconciliation;
  "pey/types": typeof pey_types;
  "pey/webhook": typeof pey_webhook;
  products: typeof products;
  refunds: typeof refunds;
  requestClosure: typeof requestClosure;
  requestSplit: typeof requestSplit;
  securityAlertEmail: typeof securityAlertEmail;
  securityAlerts: typeof securityAlerts;
  securityEmail: typeof securityEmail;
  securityPhone: typeof securityPhone;
  splits: typeof splits;
  users: typeof users;
  waitlist: typeof waitlist;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {
  betterAuth: import("@convex-dev/better-auth/_generated/component.js").ComponentApi<"betterAuth">;
  rateLimiter: import("@convex-dev/rate-limiter/_generated/component.js").ComponentApi<"rateLimiter">;
};
