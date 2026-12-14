# Continuous conversations

Native and web use the same inbox, order and profile entry points in Convex. A personal conversation includes payments in both directions. A business conversation includes the profile and all orders with that business, seller and buyer. Keeping the seller in the key protects history if ownership changes. The same people can have separate personal and business conversations.

The timeline retains the existing window of up to 200 recent messages and 200 recent payments, ordered by time. A payment doesn't create a conversation on its own. Existing participant, blocking and notification rules still apply.

## Rollout

Deploy the Convex schema and functions together. The new mute fields are optional. No new index is required. From `packages/backend`, target the intended deployment and run the following once after deployment.

```sh
pnpm exec convex run messageMigration:consolidatePersonalThreads '{"includeBusiness":true}'
```

The existing command name keeps scheduled jobs compatible. Omitting `includeBusiness` runs only the personal sweep. The full sweep processes both kinds in batches, moves messages and reports without changing their IDs, updates old report keys and keeps redirects for links and notification taps. A mute on any source applies to that participant unless they explicitly change it in the combined chat.

Check progress with the following command.

```sh
pnpm exec convex run messageMigration:personalThreadConsolidationProgress '{"includeBusiness":true}'
```

While `isDone` is false, pass `continueCursor` as `cursor` with the same flag. Sum counts across pages. After scheduled jobs finish, confirm that running, failed, deferred and unclassified counts are all zero. Inspect failed jobs and rerun the same sweep after correcting the cause. Repeating it is safe.

Until completion, interactive reads combine at most 32 threads from a bounded scan. Large histories may temporarily omit messages, unread counts, mutes or reports outside that window. When the scan may have missed a mute, business pushes pause until consolidation or an explicit unmute. Run the sweep promptly and verify completion before relying on merged state. For deployments missing historical unread counters, also run `pnpm exec convex run messageMigration:backfillUnreadCounters`.
