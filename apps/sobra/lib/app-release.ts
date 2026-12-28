import { z } from "zod";

// `.github/workflows/sobra-mobile.yml` publishes `sobra-android-v<version>`
// with `Sobra-<version>.apk`, never as the repository's latest release.
const REPOSITORY = "denizlg24/denizlg24.com";
const TAG_PREFIX = "sobra-android-v";
const LOOKUP_SECONDS = 300;

const refsSchema = z.array(z.object({ ref: z.string() }));

export interface AndroidRelease {
  version: string;
  apkUrl: string;
}

const VERSION = /^\d+\.\d+\.\d+$/;

function byVersion(a: string, b: string): number {
  return a.localeCompare(b, "en", { numeric: true });
}

/** Null when nothing is published yet; throws when GitHub cannot be read. */
export async function latestAndroidRelease(): Promise<AndroidRelease | null> {
  const response = await fetch(
    `https://api.github.com/repos/${REPOSITORY}/git/matching-refs/tags/${TAG_PREFIX}`,
    {
      headers: {
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
      },
      next: { revalidate: LOOKUP_SECONDS },
      signal: AbortSignal.timeout(5_000),
    },
  );
  if (!response.ok) throw new Error(`github_${response.status}`);
  const version = refsSchema
    .parse(await response.json())
    .map(({ ref }) => ref.replace(`refs/tags/${TAG_PREFIX}`, ""))
    .filter((value) => VERSION.test(value))
    .sort(byVersion)
    .at(-1);
  return version
    ? {
        version,
        apkUrl: `https://github.com/${REPOSITORY}/releases/download/${TAG_PREFIX}${version}/Sobra-${version}.apk`,
      }
    : null;
}
