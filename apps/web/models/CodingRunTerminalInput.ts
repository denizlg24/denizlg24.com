import type { TerminalInputEvent } from "@repo/schemas";
import mongoose, { type Document, Schema } from "mongoose";
import { existingModel } from "./AgentMemoryCommon";

export interface ICodingRunTerminalInput extends Document {
  runId: mongoose.Types.ObjectId;
  /** Increasing per run, taken from `CodingRun.terminalInputSeq`. */
  seq: number;
  event: TerminalInputEvent;
  createdAt: Date;
}

const CodingRunTerminalInputSchema = new Schema<ICodingRunTerminalInput>(
  {
    runId: { type: Schema.Types.ObjectId, ref: "CodingRun", required: true },
    seq: { type: Number, required: true },
    event: { type: Schema.Types.Mixed, required: true },
  },
  {
    collection: "coding_run_terminal_inputs",
    timestamps: { createdAt: true, updatedAt: false },
    minimize: false,
  },
);

CodingRunTerminalInputSchema.index({ runId: 1, seq: 1 });

export const CodingRunTerminalInputModel =
  existingModel<ICodingRunTerminalInput>("CodingRunTerminalInput") ||
  mongoose.model<ICodingRunTerminalInput>(
    "CodingRunTerminalInput",
    CodingRunTerminalInputSchema,
  );
