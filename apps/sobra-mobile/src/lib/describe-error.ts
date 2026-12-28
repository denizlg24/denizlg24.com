import { Alert } from "react-native";
import { ApiError, NetworkError } from "./errors";

const WORDS: Record<string, string> = {
  name_taken: "That name is already used.",
  category_taken: "One of these categories is already in another budget.",
  unknown_category: "That category is gone. Pick another.",
  unknown_account: "That account is gone. Pick another.",
  date_out_of_range: "Pick a date in the last two years.",
  still_syncing: "Your bank is still being read. Try again in a minute.",
  finder_unavailable: "Bills can’t be looked for right now. Try again later.",
  not_found: "This is no longer here.",
  unknown_bank: "This bank is not available.",
  banks_not_configured: "Banks can’t be connected right now.",
  income_is_needed: "This category can’t be deleted.",
  not_family: "This account can’t use Sobra.",
};

export function describeError(error: unknown): string {
  if (error instanceof NetworkError) return "No connection. Try again.";
  if (error instanceof ApiError && error.code) {
    const words = WORDS[error.code];
    if (words) return words;
  }
  return "That didn’t work. Try again.";
}

/** For a switch or a tap with no form around it to show the message in. */
export function alertError(error: unknown) {
  // The sign-in screen is already up and says why.
  if (error instanceof ApiError && error.status === 401) return;
  Alert.alert(describeError(error));
}
