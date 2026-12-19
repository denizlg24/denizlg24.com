"use client";

import { ConsolePage, LoadFailure } from "@repo/console/page";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { api, errorMessage } from "@/lib/api";
import { cloudDeploymentHref } from "@/lib/cloud-links";

/**
 * GitHub check runs and deployments still link here. The deployment's page
 * lives in the resource console now, under its group and site.
 */
export default function DeploymentRedirect() {
  const params = useParams<{ id: string }>();
  const [failure, setFailure] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    api
      .deployment(params.id)
      .then((deployment) => {
        if (live) window.location.replace(cloudDeploymentHref(deployment));
      })
      .catch((error: unknown) => {
        if (live) setFailure(errorMessage(error));
      });
    return () => {
      live = false;
    };
  }, [params.id]);
  return (
    <ConsolePage>
      {failure ? (
        <LoadFailure error={failure} />
      ) : (
        <span className="mx-auto mt-24 size-1.5 animate-pulse rounded-full bg-muted-foreground" />
      )}
    </ConsolePage>
  );
}
