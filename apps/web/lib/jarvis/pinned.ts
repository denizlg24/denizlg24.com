import {
  type JarvisPinnedView,
  type JarvisView,
  jarvisViewSchema,
} from "@repo/schemas";
import mongoose from "mongoose";
import { connectDB } from "@/lib/mongodb";
import {
  type IJarvisPinnedView,
  JarvisPinnedViewModel,
} from "@/models/JarvisPinnedView";
import { composeJarvisView } from "./compose";

function serialize(doc: IJarvisPinnedView): JarvisPinnedView {
  return {
    id: doc._id.toString(),
    request: doc.request,
    view: jarvisViewSchema.parse(doc.view),
    order: doc.order,
    composedAt: doc.composedAt.toISOString(),
  };
}

export async function listPinnedViews(): Promise<JarvisPinnedView[]> {
  await connectDB();
  const docs = await JarvisPinnedViewModel.find().sort({ order: 1 });
  return docs.flatMap((doc) => {
    const parsed = jarvisViewSchema.safeParse(doc.view);
    return parsed.success ? [serialize(doc)] : [];
  });
}

export async function pinView(view: JarvisView): Promise<JarvisPinnedView> {
  await connectDB();
  const last = await JarvisPinnedViewModel.findOne()
    .sort({ order: -1 })
    .select("order");
  const doc = await JarvisPinnedViewModel.create({
    request: view.request,
    view,
    order: (last?.order ?? -1) + 1,
    composedAt: new Date(),
  });
  return serialize(doc);
}

/** Re-composes from the stored request; null when the id is unknown. */
export async function refreshPinnedView(
  id: string,
  signal?: AbortSignal,
): Promise<JarvisPinnedView | null> {
  await connectDB();
  if (!mongoose.isValidObjectId(id)) return null;
  const existing = await JarvisPinnedViewModel.findById(id);
  if (!existing) return null;
  const { view } = await composeJarvisView({
    request: existing.request,
    ...(signal ? { signal } : {}),
  });
  const updated = await JarvisPinnedViewModel.findByIdAndUpdate(
    id,
    { $set: { view, composedAt: new Date() } },
    { returnDocument: "after" },
  );
  return updated ? serialize(updated) : null;
}

export async function deletePinnedView(id: string): Promise<boolean> {
  await connectDB();
  if (!mongoose.isValidObjectId(id)) return false;
  const result = await JarvisPinnedViewModel.deleteOne({ _id: id });
  return result.deletedCount > 0;
}

/** Listed ids first, in the order given; any view not listed follows as it was. */
export async function reorderPinnedViews(
  ids: readonly string[],
): Promise<JarvisPinnedView[]> {
  await connectDB();
  const current = await JarvisPinnedViewModel.find().sort({ order: 1 });
  const byId = new Map(current.map((doc) => [doc._id.toString(), doc]));
  const ordered: IJarvisPinnedView[] = [];
  for (const id of ids) {
    const doc = byId.get(id);
    if (doc) {
      ordered.push(doc);
      byId.delete(id);
    }
  }
  ordered.push(...byId.values());
  await JarvisPinnedViewModel.bulkWrite(
    ordered.map((doc, index) => ({
      updateOne: {
        filter: { _id: doc._id },
        update: { $set: { order: index } },
      },
    })),
  );
  return listPinnedViews();
}
