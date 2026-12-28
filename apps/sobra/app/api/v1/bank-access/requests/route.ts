import { listBankAccess, requireOwner } from "@/lib/api/bank-access";
import { route } from "@/lib/session";

export const GET = route(async ({ member }) => {
  requireOwner(member);
  return listBankAccess();
});
