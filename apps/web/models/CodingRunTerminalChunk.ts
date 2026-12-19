import mongoose, { type Document, Schema } from "mongoose";
import { existingModel } from "./AgentMemoryCommon";

export interface ICodingRunTerminalChunk extends Document {
  runId: mongoose.Types.ObjectId;
  /** Where `data` starts in web's own count of the run's output. */
  offset: number;
  data: string;
  end: number;
}

const CodingRunTerminalChunkSchema = new Schema<ICodingRunTerminalChunk>(
  {
    runId: { type: Schema.Types.ObjectId, ref: "CodingRun", required: true },
    offset: { type: Number, required: true },
    data: { type: String, required: true },
    end: { type: Number, required: true },
  },
  { collection: "coding_run_terminal_chunks", minimize: false },
);

CodingRunTerminalChunkSchema.index({ runId: 1, offset: 1 }, { unique: true });

export const CodingRunTerminalChunkModel =
  existingModel<ICodingRunTerminalChunk>("CodingRunTerminalChunk") ||
  mongoose.model<ICodingRunTerminalChunk>(
    "CodingRunTerminalChunk",
    CodingRunTerminalChunkSchema,
  );
