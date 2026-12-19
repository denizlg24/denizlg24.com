import { redirect } from "next/navigation";
import { SETTINGS_HOME } from "@/lib/console/console-settings-sections";

export default function SettingsPage() {
  redirect(SETTINGS_HOME);
}
