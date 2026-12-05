# Cozi

Cozi is a Mexican payments and lightweight commerce app for people and small businesses. This glossary covers identity, contacts, collections, Business sales, and refunds.

## Language

### Identity

**User**:
A person with a Cozi account and a private **Agenda**.
_Avoid_: Customer, account

**Business**:
A merchant profile owned by a **User**.
_Avoid_: Store, account

**Handle**:
The unique public `@name` owned by exactly one **User** or **Business**.
_Avoid_: Username, alias

**Handle owner**:
The **User** or **Business** that owns a **Handle**.
_Avoid_: Owner (ambiguous)

**Contact owner**:
The **User** whose private **Agenda** contains a **Contact**.
_Avoid_: Owner (ambiguous)

### Contacts

**Contact** (Contacto):
A private, one-way reference in a **User**'s **Agenda** to a **Handle**, with an optional **Nickname**.
_Avoid_: Friend, recipient, customer

**Saved Contact**:
A **Contact** a **User** explicitly saved to their **Agenda**.
_Avoid_: Contact when referring to a recent counterparty

**Recent Counterparty**:
A **Counterparty** surfaced from recent **Usable Orders** who is absent from the viewer's **Agenda**.
_Avoid_: Contact, friend

**Business Contact**:
A **Contact** whose **Handle** belongs to a **Business**.
_Avoid_: Vendor contact, merchant contact

**Nickname** (Apodo):
A private label the **Contact owner** gives a **Contact**.
_Avoid_: Alias

**Agenda** (Contactos):
The **Contact owner**'s collection of **Saved Contacts**.
_Avoid_: Friends list, address book

**Autocomplete**:
Inline suggestions in a **Handle** field drawn from **Saved Contacts** for Users and **Recent Counterparties**.
_Avoid_: Global search, directory search

### Orders and money

**Order**:
The record of a **Business** sale or a person-to-person money obligation.
_Avoid_: Transaction, payment

**Business order**:
An **Order** recording a sale by a **Business** to a **Buyer**.
_Avoid_: Transfer, Cobrar Request

**Usable Order**:
An **Order** eligible to contribute to **Recent Counterparties** because its status is neither cancelled nor expired.
_Avoid_: Active order

**Counterparty**:
The other party in an **Order**, from the viewer's perspective.
_Avoid_: Contact, customer

**Customer**:
The **Order**'s snapshot of the details supplied for its buyer or payer.
_Avoid_: Contact, verified buyer

**Buyer**:
The person on the purchasing side of a **Business order**.
_Avoid_: Payer when referring to the purchase role

**Verified buyer**:
The **User** whose identity Cozi can verify as the **Buyer** on a specific **Business order**.
_Avoid_: Customer details, verified payer

**Seller**:
The party selling the goods or services on a **Business order**.
_Avoid_: Receiver when referring to the sale role

**Payer**:
The person sending the funds for a **Payment**.
_Avoid_: Buyer when referring to who sends the money

**Payment**:
An attempt to pay an **Order**, including its eventual outcome.
_Avoid_: Order, Request, refund

**Original payment**:
The settled **Payment** that paid a **Business order** and to which a **Refund** refers.
_Avoid_: Latest payment, duplicate payment

**Duplicate payment**:
An additional settled **Payment** on an **Order** whose obligation was already paid.
_Avoid_: Original payment, refund

**P2P transfer** (Enviar):
A **Payer**-initiated **Order** payable to a **User**'s **Receiving account**.
_Avoid_: Payment (ambiguous)

**Request** (Cobrar):
A receiver-initiated **Order** asking a **Payer** to send money.
_Avoid_: Invoice, charge, refund request

**Requester**:
The **User** who starts a **Request** to collect money.
_Avoid_: Seller, refund requester

**Guest payer**:
A **Payer** who pays a public **Request** without signing into Cozi.
_Avoid_: Verified buyer, anonymous User

**Share**:
One individually payable portion of a split **Request**.
_Avoid_: Installment, separate Request

**Receiving account**:
A verified bank account eligible to receive CoDi payments.
_Avoid_: Bank account (when the verification state matters)

**Tap to pay / QR**:
Merchant checkout paths for a **Business order**.
_Avoid_: P2P

**Fulfillment**:
Delivery of the goods or services on a **Business order**.
_Avoid_: Payment completion, refund confirmation

### Refunds

**Refund request**:
A **Buyer**'s claim for a full refund of the **Original payment** on a **Business order**.
_Avoid_: Request, refund, dispute when referring to the buyer's initial claim

**Alternative resolution**:
A **Seller**'s proposal to address a **Refund request** by fixing the underlying issue.
_Avoid_: Refund approval

**Refund**:
The return of the full **Original payment** through a bank or provider. A **Seller** can start one independently of a **Refund request**.
_Avoid_: Refund request, order cancellation, duplicate payment return

**Support review**:
Cozi Support's assessment of a **Refund request** or **Refund**, including the evidence and outcome.
_Avoid_: Refund approval, chargeback

**Support case**:
The **Support review** covering a linked **Refund request** and **Refund**.
_Avoid_: Refund request, refund

**Shared evidence**:
Material on a **Refund request** that the **Buyer**, **Seller**, and Cozi Support can review.
_Avoid_: Private evidence

**Private evidence**:
Sensitive material submitted for Cozi Support to review, such as bank documents.
_Avoid_: Shared evidence

**Refund sent**:
The bank or provider has sent the **Refund** and receipt is awaiting confirmation.
_Avoid_: Refunded, seller action complete

**Refunded**:
Receipt of the **Refund** is confirmed by the **Buyer** or verified by Cozi Support.
_Avoid_: Refund sent, order cancelled
