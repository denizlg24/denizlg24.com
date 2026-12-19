import { Redirect } from "expo-router";
import { useEffect } from "react";
import { startJarvis } from "@/features/jarvis/session";

/** `jarvis://brief`: open on Jarvis, who starts talking. */
export default function Brief() {
  useEffect(() => {
    void startJarvis({ mode: "brief" });
  }, []);
  return <Redirect href="/" />;
}
