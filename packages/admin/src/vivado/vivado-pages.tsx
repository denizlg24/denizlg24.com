"use client";

import {
  VivadoPage as HomePage,
  VivadoSkeleton as HomeSkeleton,
} from "@repo/vivado-ui/home-page";
import { JobPage } from "@repo/vivado-ui/job-page";
import { NewProjectPage } from "@repo/vivado-ui/new-project-page";
import { ProjectPage } from "@repo/vivado-ui/project-page";
import { TerminalsPage } from "@repo/vivado-ui/terminals";
import { VivadoAdminHost } from "./host";

export function VivadoPage() {
  return (
    <VivadoAdminHost>
      <HomePage />
    </VivadoAdminHost>
  );
}

export function VivadoSkeleton() {
  return (
    <VivadoAdminHost>
      <HomeSkeleton />
    </VivadoAdminHost>
  );
}

export function VivadoNewProjectPage() {
  return (
    <VivadoAdminHost>
      <NewProjectPage />
    </VivadoAdminHost>
  );
}

export function VivadoProjectPage({ projectId }: { projectId: string }) {
  return (
    <VivadoAdminHost>
      <ProjectPage key={projectId} projectId={projectId} />
    </VivadoAdminHost>
  );
}

export function VivadoJobPage({ jobId }: { jobId: string }) {
  return (
    <VivadoAdminHost>
      <JobPage key={jobId} jobId={jobId} />
    </VivadoAdminHost>
  );
}

export function VivadoTerminalsPage() {
  return (
    <VivadoAdminHost>
      <TerminalsPage />
    </VivadoAdminHost>
  );
}
