import type { JarvisView } from "@repo/schemas";
import mongoose, { type Document, Schema } from "mongoose";

export interface IJarvisPinnedView extends Document {
  request: string;
  view: JarvisView;
  order: number;
  composedAt: Date;
}

const jarvisPinnedViewSchema = new Schema<IJarvisPinnedView>({
  request: { type: String, required: true },
  view: { type: Schema.Types.Mixed, required: true },
  order: { type: Number, required: true, index: true },
  composedAt: { type: Date, required: true },
});

export const JarvisPinnedViewModel: mongoose.Model<IJarvisPinnedView> =
  mongoose.models.JarvisPinnedView ||
  mongoose.model<IJarvisPinnedView>("JarvisPinnedView", jarvisPinnedViewSchema);
