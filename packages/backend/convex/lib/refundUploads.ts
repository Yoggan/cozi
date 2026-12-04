import type { Id } from "../_generated/dataModel";
import type { ActionCtx } from "../_generated/server";

export async function withRefundUploads<Result>(
  storage: ActionCtx["storage"],
  files: ReadonlyArray<{ bytes: ArrayBuffer; contentType: string }>,
  commit: (ids: Array<Id<"_storage">>) => Promise<{ result: Result; committed: boolean }>,
) {
  const ids: Array<Id<"_storage">> = [];
  let committed = false;

  try {
    for (const { bytes, contentType } of files) {
      ids.push(await storage.store(new Blob([bytes], { type: contentType })));
    }

    const saved = await commit(ids);
    committed = saved.committed;

    return saved.result;
  } finally {
    if (!committed) {
      await Promise.allSettled(ids.map((id) => storage.delete(id)));
    }
  }
}
