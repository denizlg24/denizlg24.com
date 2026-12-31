import type { MetadataRoute } from "next";
import { SITE_DESCRIPTION } from "@/lib/metadata";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Aznik",
    short_name: "Aznik",
    description: SITE_DESCRIPTION,
    start_url: "/",
    display: "browser",
    background_color: "#cfd7d1",
    theme_color: "#cfd7d1",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml" }],
  };
}
