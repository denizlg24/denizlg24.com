export const serviceHref = (id: string, tab?: string) =>
  `/admin/services/${encodeURIComponent(id)}${tab ? `/${tab}` : ""}`;
export const incidentHref = (id: string) =>
  `/admin/incidents/${encodeURIComponent(id)}`;
export const maintenanceHref = (id: string) =>
  `/admin/maintenance/${encodeURIComponent(id)}`;
export const backupHref = (id: string) =>
  `/admin/backups/${encodeURIComponent(id)}`;
