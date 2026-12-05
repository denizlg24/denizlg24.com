import { Redirect } from "expo-router";
import { useEffect } from "react";
import { startJarvis } from "@/features/jarvis/session";

/** `jarvis://listen`: open on Jarvis, already listening. */
export default function Listen() {
  useEffect(() => {
    void startJarvis();
  }, []);
  return <Redirect href="/jarvis" />;
}
