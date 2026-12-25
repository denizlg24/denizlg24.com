import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Deniz Lopes Güneş",
    short_name: "Deniz",
    start_url: "/",
    display: "browser",
    background_color: "#e6e8ea",
    theme_color: "#e6e8ea",
    icons: [192, 512].flatMap((size) => [
      { src: `/icon-${size}.png`, sizes: `${size}x${size}`, type: "image/png" },
      {
        src: `/icon-maskable-${size}.png`,
        sizes: `${size}x${size}`,
        type: "image/png",
        purpose: "maskable" as const,
      },
    ]),
  };
}
