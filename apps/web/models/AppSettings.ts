import type { ILatexProject } from "@repo/schemas";
import mongoose, { type Document, Schema } from "mongoose";

export interface IStoredCv {
  url: string;
  filename: string;
  size: number;
  storageKey?: string;
  updatedAt: Date;
}

export interface IAppSettings extends Document<string> {
  _id: "singleton";
  timeZone: string | null;
  semanticModel: string | null;
  unattendedModel: string | null;
  jarvisViewModel: string | null;
  jarvisVoiceModel: string | null;
  ttsModel: string | null;
  ttsVoice: string | null;
  ttsInstructions: string | null;
  cv: IStoredCv | null;
  cvDraft: IStoredCv | null;
  cvProject: ILatexProject | null;
  /** `yyyy-MM-dd` of the last morning brief pushed, claimed atomically. */
  morningBriefSentOn?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface ILeanAppSettings {
  _id: "singleton";
  timeZone: string | null;
  semanticModel: string | null;
  unattendedModel: string | null;
  jarvisViewModel: string | null;
  jarvisVoiceModel: string | null;
  ttsModel: string | null;
  ttsVoice: string | null;
  ttsInstructions: string | null;
  cv: IStoredCv | null;
  cvDraft: IStoredCv | null;
  cvProject: ILatexProject | null;
  createdAt: Date;
  updatedAt: Date;
}

const StoredCvSchema = new Schema<IStoredCv>(
  {
    url: { type: String, required: true },
    filename: { type: String, required: true },
    size: { type: Number, required: true },
    storageKey: { type: String },
    updatedAt: { type: Date, required: true },
  },
  { _id: false },
);

const AppSettingsSchema = new Schema<IAppSettings>(
  {
    _id: { type: String, default: "singleton" },
    timeZone: { type: String, default: null },
    semanticModel: { type: String, default: null, maxlength: 200 },
    unattendedModel: { type: String, default: null, maxlength: 200 },
    jarvisViewModel: { type: String, default: null, maxlength: 200 },
    jarvisVoiceModel: { type: String, default: null, maxlength: 200 },
    ttsModel: { type: String, default: null, maxlength: 200 },
    ttsVoice: { type: String, default: null, maxlength: 80 },
    ttsInstructions: { type: String, default: null, maxlength: 1_000 },
    cv: { type: StoredCvSchema, default: null },
    cvDraft: { type: StoredCvSchema, default: null },
    cvProject: { type: Schema.Types.Mixed, default: null },
    morningBriefSentOn: { type: String },
  },
  { timestamps: true },
);

export const AppSettings: mongoose.Model<IAppSettings> =
  (mongoose.models.AppSettings as mongoose.Model<IAppSettings> | undefined) ||
  mongoose.model<IAppSettings>("AppSettings", AppSettingsSchema);
