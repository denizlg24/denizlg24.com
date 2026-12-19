import { Redirect, useLocalSearchParams } from "expo-router";
import { useEffect } from "react";
import { startJarvis } from "@/features/jarvis/session";

/** `jarvis://listen`: open on Jarvis, already listening. `?alert=<id>` opens on that alert. */
export default function Listen() {
  const { alert } = useLocalSearchParams<{ alert?: string }>();
  useEffect(() => {
    void startJarvis(alert ? { mode: "alert", alertId: alert } : {});
  }, [alert]);
  return <Redirect href="/" />;
}
