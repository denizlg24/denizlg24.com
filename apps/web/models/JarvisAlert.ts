import mongoose, { type Document, Schema } from "mongoose";

const ALERT_TTL_SECONDS = 7 * 24 * 60 * 60;

export interface IJarvisAlert extends Document {
  kind: string;
  title: string;
  body?: string;
  context?: string;
  createdAt: Date;
  handledAt?: Date;
}

const jarvisAlertSchema = new Schema<IJarvisAlert>({
  kind: { type: String, required: true },
  title: { type: String, required: true },
  body: String,
  context: String,
  createdAt: { type: Date, default: Date.now, expires: ALERT_TTL_SECONDS },
  handledAt: Date,
});

export const JarvisAlert: mongoose.Model<IJarvisAlert> =
  mongoose.models.JarvisAlert ||
  mongoose.model<IJarvisAlert>("JarvisAlert", jarvisAlertSchema);
