"use client";

import type { VivadoJob } from "@repo/schemas/cloud";
import { Button } from "@repo/ui/button";
import { Section } from "@repo/ui/section";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@repo/ui/table";
import { cn } from "@repo/ui/utils";
import { X } from "lucide-react";
import Link from "next/link";
import { shortCommit } from "./format";
import { useVivado } from "./host";
import { compareJobs, jobTitle } from "./jobs";
import { Ago, LABEL_CLASS, StatusMark } from "./marks";

const VERDICT = {
  better: "text-status-good",
  worse: "text-status-critical",
  same: "text-muted-foreground",
} as const;

function JobHead({ job }: { job: VivadoJob }) {
  const { routes } = useVivado();
  return (
    <TableHead className="h-12 text-right">
      <span className="flex min-w-0 flex-col items-end">
        <span className="flex max-w-full items-center gap-1.5">
          <StatusMark status={job.status} />
          <Link
            href={routes.job(job.id)}
            className="truncate text-[13px] text-accent-strong underline-offset-4 hover:underline"
          >
            {jobTitle(job)}
          </Link>
        </span>
        <span className="text-[11px] font-normal text-muted-foreground">
          <span className="font-mono">{shortCommit(job.git?.commit)}</span>{" "}
          <Ago value={job.createdAt} />
        </span>
      </span>
    </TableHead>
  );
}

export function Compare({
  left,
  right,
  onClose,
}: {
  left: VivadoJob;
  right: VivadoJob;
  onClose: () => void;
}) {
  return (
    <Section
      title="Compare"
      actions={
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label="Close comparison"
          onClick={onClose}
        >
          <X />
        </Button>
      }
    >
      <Table className="max-w-3xl table-fixed">
        <TableHeader>
          <TableRow className="hover:bg-transparent">
            <TableHead className={cn(LABEL_CLASS, "w-24 sm:w-40")}>
              Figure
            </TableHead>
            <JobHead job={left} />
            <JobHead job={right} />
            <TableHead className={cn(LABEL_CLASS, "w-20 text-right sm:w-28")}>
              Δ
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {compareJobs(left, right).map((row) => (
            <TableRow
              key={row.label}
              className="border-border/60 text-xs tabular-nums"
            >
              <TableCell className="truncate py-1.5 text-muted-foreground">
                {row.label}
              </TableCell>
              <TableCell className="py-1.5 text-right">{row.left}</TableCell>
              <TableCell className="py-1.5 text-right text-accent-strong">
                {row.right}
              </TableCell>
              <TableCell
                className={cn(
                  "py-1.5 text-right",
                  row.verdict && VERDICT[row.verdict],
                )}
              >
                {row.delta}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Section>
  );
}
