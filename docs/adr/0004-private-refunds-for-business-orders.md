# Private refunds for paid business orders

V1 supports full refunds for paid business orders with a verified buyer. The order detail is the entry point and shows the refund status alongside the order's fulfillment history. Stock adjustments remain separate.

## Buyer requests and seller refunds

- The buyer requests the full amount and submits a reason, notes, and evidence. Cozi attaches the order and payment details. The seller can approve, propose another resolution, or decline with a reason.
- The seller can also start a full refund directly from the order. Every seller-started refund enters the Support queue. The buyer's request and the seller's refund have their own statuses. The seller can reply with a note and evidence and link a refund for the same order as soon as it starts. Linking sends the request to Support immediately.
- If the buyer accepts an alternative resolution, the request closes. If the buyer rejects it, the seller declines the request, or the seller fails to answer within 48 hours, the request goes to Support. If the buyer is silent after an alternative proposal, Cozi sends one reminder and closes the request without confirmation after seven days. Reopening it sends it directly to Support.
- The seller has 48 hours to act on an approved refund once Support or the provider gives them an actionable payment instruction. An overdue seller action goes to Support. If Support already owns the case, it stays assigned and is flagged overdue. Once the seller completes their step, Support follows up with the provider on processing delays.
- Cozi shows **Refund sent** once the transfer is sent. It shows **Refunded** once the buyer confirms receipt or Support verifies it. Nonreceipt goes to Support immediately. If the buyer stays silent, Cozi sends one reminder and sends the refund to Support after seven days.
- Support can request evidence, decide whether a refund is due, and verify receipt. Both parties see the decision and its reason. A request stays open until a refund that Support determines is due reaches confirmed receipt. A denial by Support closes the request. The reopen action applies to requests closed after buyer silence.
- Buyers and sellers track updates on the order detail. Sellers also see **Action needed** in their order list. Cozi sends notifications when someone needs to act or the outcome changes.

## Privacy and release

Cozi Support coordinates the refund. A verified payment provider or bank moves the funds. This follows [the CoDi decision](0003-codi-only-no-pey-payment-links.md) to keep customer funds out of Cozi's accounts.

Both parties can see shared case evidence. Support requests sensitive bank documents privately. Neither party sees the other's private bank details in Cozi, in shared evidence, or in refund instructions or receipts. The buyer-facing request and refund flows launch together after Cozi verifies this privacy guarantee across the provider's refund process.
