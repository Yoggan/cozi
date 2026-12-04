# Domain docs

Cozi uses one shared glossary and one ADR directory.

- Read the root `GLOSSARY.md` and the relevant decisions in `docs/adr/` before exploring a domain area.
- Use the glossary's terms in issues, specs, refactors, and tests. Record important terms with the domain-modeling skill when the team agrees on their meaning.
- Call out any conflict with an existing ADR and explain why the decision may need to be revisited.
- Proceed when relevant docs are absent. Add glossary entries or ADRs when the underlying term or decision is resolved.

## During grilling

- Name the actor and the record before discussing an action or status. Ask “What happens to the Refund request when the Seller starts a Refund?”
- Use one concrete scenario and ask one decision at a time. Include the recommended answer and the consequence that matters. Bring in deadlines, roles, or exceptions when they change the answer.
- Flag overloaded terms where they appear. Use Request for Cobrar and Refund request for the buyer's claim. When someone says “paid,” establish which Payment settled. When they say “refunded,” establish whose receipt was confirmed and for which Payment.
- Use Support case when discussing Support's review of a linked Refund request and Refund. Name the individual record when discussing its status or outcome.
- If the glossary, the product decision, and the code differ, name the difference. Record the agreed term in the glossary and keep workflow rules in the relevant spec or ADR.
