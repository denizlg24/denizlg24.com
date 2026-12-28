import { Linking } from "react-native";
import { API_URL } from "./config";
import { alertError } from "./describe-error";

export const WEBSITE = API_URL.replace(/^https?:\/\//, "");

/** Banks are connected and renewed there, never here. */
export function openWebsite(
  path: "/connect" | "/accounts" | "/privacy" | "/terms",
) {
  Linking.openURL(`${API_URL}${path}`).catch(alertError);
}
