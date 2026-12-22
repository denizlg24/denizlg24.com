"use client";

import { errorMessage } from "@repo/cloud-ui/api-error";
import { deployApi } from "@repo/cloud-ui/deploy/api";
import type { SiteResource } from "@repo/schemas/platform";
import { Button } from "@repo/ui/button";
import {
  ArrowUpFromLine,
  ExternalLink,
  Loader2,
  Rocket,
  RotateCcw,
  Undo2,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { TypedConfirm } from "@/components/console/typed-confirm";
import { shortSha } from "@/lib/console/feeds";
import { deploymentHref } from "@/lib/console/routes";
import {
  type SiteAction,
  type SiteSummary,
  siteActions,
  visitUrl,
} from "@/lib/console/site-summary";
import {
  deploymentsFeedQuery,
  siteDeploymentsQuery,
} from "@/lib/platform-queries";
import { sites } from "@/lib/product-api";

const LABEL: Record<SiteAction, string> = {
  visit: "Visit",
  deploy: "Deploy",
  redeploy: "Redeploy",
  promote: "Promote",
  rollback: "Rollback",
};

const ICON: Record<SiteAction, ReactNode> = {
  visit: <ExternalLink />,
  deploy: <Rocket />,
  redeploy: <RotateCcw />,
  promote: <ArrowUpFromLine />,
  rollback: <Undo2 />,
};

type Confirming = "promote" | "rollback";

/**
 * One click to the thing a site owner does most: Visit is the primary, Deploy
 * and Redeploy go straight to the new run's page, Promote and Rollback change
 * what production serves and ask for the sha typed back.
 */
export function SiteActions({
  site,
  summary,
}: {
  site: SiteResource;
  summary: SiteSummary;
}) {
  const router = useRouter();
  const [pending, setPending] = useState<SiteAction | null>(null);
  const [confirming, setConfirming] = useState<Confirming | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const actions = siteActions(summary, site.properties.pausedAt !== null);

  const refresh = () => {
    siteDeploymentsQuery.invalidate();
    deploymentsFeedQuery.invalidate();
  };
  const open = (deploymentId: string) => {
    refresh();
    const href = deploymentHref(site.id, deploymentId);
    if (href) router.push(href);
  };

  const run = async (action: SiteAction) => {
    setPending(action);
    setFailure(null);
    setNotice(null);
    try {
      if (action === "deploy") {
        const { deploymentId } = await sites.deploy(site.id);
        open(deploymentId);
      } else if (action === "redeploy" && summary.production) {
        open((await deployApi.retry(summary.production.id)).id);
      } else if (action === "rollback" && summary.previous) {
        open((await deployApi.rollback(summary.previous.id)).id);
      } else if (action === "promote" && summary.promotable) {
        const result = await deployApi.promote(summary.promotable.id);
        if (result.warning) setNotice(result.warning);
        refresh();
      }
      setConfirming(null);
    } catch (error) {
      setFailure(errorMessage(error));
    } finally {
      setPending(null);
    }
  };

  const subject =
    confirming === "promote" ? summary.promotable : summary.previous;
  const keyword = subject ? shortSha(subject.gitSha) : "";

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        {actions.map((action) =>
          action === "visit" && summary.primaryHost ? (
            <Button key={action} size="sm" asChild>
              <a
                href={visitUrl(summary.primaryHost)}
                target="_blank"
                rel="noreferrer"
              >
                {LABEL.visit}
                <ExternalLink />
              </a>
            </Button>
          ) : (
            <Button
              key={action}
              size="sm"
              variant={action === "deploy" ? "outline" : "ghost"}
              disabled={pending !== null}
              onClick={() =>
                action === "promote" || action === "rollback"
                  ? setConfirming(action)
                  : void run(action)
              }
            >
              {pending === action ? (
                <Loader2 className="animate-spin" />
              ) : (
                ICON[action]
              )}
              {LABEL[action]}
            </Button>
          ),
        )}
      </div>
      {failure && confirming === null ? (
        <p role="alert" className="text-xs text-status-critical">
          {failure}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="text-xs text-status-warning">
          {notice}
        </p>
      ) : null}
      {confirming && subject ? (
        <TypedConfirm
          open
          onOpenChange={(next) => {
            if (!next) {
              setConfirming(null);
              setFailure(null);
            }
          }}
          title={`${LABEL[confirming]} ${site.name} to ${keyword}`}
          keyword={keyword}
          actionLabel={LABEL[confirming]}
          pending={pending !== null}
          error={failure}
          onConfirm={() => void run(confirming)}
        >
          <p className="text-muted-foreground">
            {confirming === "promote"
              ? `Production serves ${keyword} without a rebuild.`
              : `A fresh production build of ${keyword}.`}
          </p>
          {subject.gitMessage ? (
            <p className="truncate text-foreground">
              {subject.gitMessage.split("\n")[0]}
            </p>
          ) : null}
        </TypedConfirm>
      ) : null}
    </div>
  );
}
