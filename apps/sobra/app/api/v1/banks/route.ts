import { z } from "zod";

import { bankOptions } from "@/lib/bank/connect";
import { banksConfigured } from "@/lib/bank/enable-banking";
import { Refusal, route } from "@/lib/session";

const query = z.object({
  country: z
    .string()
    .regex(/^[A-Z]{2}$/)
    .default("PT"),
});

export const GET = route((call) => {
  if (!banksConfigured()) throw new Refusal(503, "banks_not_configured");
  return bankOptions(call.query(query).country);
});
