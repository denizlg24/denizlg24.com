"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import {
  type Deployment,
  FORGE_PREVIEW_SHARE_QUERY,
  type ShareExpiresIn,
} from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { useCopy } from "@repo/ui/copy-button";
import { Check, Copy, ExternalLink, Loader2, Share2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Combobox } from "@/components/console/combobox";
import { api } from "@/lib/api";

const EXPIRIES: readonly { value: ShareExpiresIn; label: string }[] = [
  { value: "1d", label: "1 day" },
  { value: "7d", label: "7 days" },
  { value: "30m", label: "30 minutes" },
  { value: "30d", label: "30 days" },
  { value: "never", label: "No expiry" },
];

/** The share URL a token turns into: the preview's own host, token in the query. */
export function previewShareUrl(hostname: string, token: string): string {
  const url = new URL(`https://${hostname}/`);
  url.searchParams.set(FORGE_PREVIEW_SHARE_QUERY, token);
  return url.toString();
}

/**
 * A link anyone can open for a ready preview. Picking an expiry mints the
 * link and copies it; the link stays on the page to copy or open again.
 */
export function PreviewShare({ deployment }: { deployment: Deployment }) {
  const [pending, setPending] = useState(false);
  const [link, setLink] = useState<{ url: string; label: string } | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const { copied, failed, copy } = useCopy(2_000);
  const activeDeployment = useRef<string | null>(deployment.id);
  useEffect(() => {
    activeDeployment.current = deployment.id;
    return () => {
      activeDeployment.current = null;
    };
  }, [deployment.id]);

  if (deployment.kind !== "preview" || deployment.status !== "ready") {
    return null;
  }

  const create = async (expiresIn: ShareExpiresIn) => {
    setPending(true);
    setFailure(null);
    try {
      const { token } = await api.previews.share(deployment.id, expiresIn);
      if (activeDeployment.current !== deployment.id) return;
      const url = previewShareUrl(deployment.hostname, token);
      setLink({
        url,
        label: EXPIRIES.find((entry) => entry.value === expiresIn)?.label ?? "",
      });
      await copy(url);
    } catch (error) {
      if (activeDeployment.current === deployment.id) {
        setFailure(errorMessage(error));
      }
    } finally {
      if (activeDeployment.current === deployment.id) setPending(false);
    }
  };

  return (
    <div className="flex flex-col gap-1 md:items-end">
      <Combobox
        options={EXPIRIES.map((entry) => ({
          value: entry.value,
          label: entry.label,
        }))}
        value={[]}
        onChange={(value) => {
          const choice = EXPIRIES.find((entry) => entry.value === value[0]);
          if (choice) void create(choice.value);
        }}
        placeholder="Link expires after"
        align="end"
        trigger={
          <Button variant="ghost" size="sm" disabled={pending}>
            {pending ? <Loader2 className="animate-spin" /> : <Share2 />}
            Share
          </Button>
        }
      />
      {link ? (
        <span className="flex max-w-96 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="min-w-0 truncate font-mono">{link.url}</span>
          <span className="shrink-0">· {link.label}</span>
          <button
            type="button"
            aria-label="Copy share link"
            onClick={() => void copy(link.url)}
            className="shrink-0 rounded p-0.5 hover:text-accent-strong"
          >
            {copied ? (
              <Check className="size-3" />
            ) : (
              <Copy className="size-3" />
            )}
          </button>
          <a
            href={link.url}
            target="_blank"
            rel="noreferrer noopener"
            aria-label="Open share link"
            className="shrink-0 rounded p-0.5 hover:text-accent-strong"
          >
            <ExternalLink className="size-3" />
          </a>
        </span>
      ) : null}
      {failed ? (
        <p className="text-xs text-status-warning">Clipboard unavailable</p>
      ) : null}
      {failure ? (
        <p role="alert" className="text-xs text-status-critical">
          {failure}
        </p>
      ) : null}
    </div>
  );
}
