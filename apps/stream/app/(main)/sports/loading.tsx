import { GridPage } from "@/components/grid/grid-page";

export default function Loading() {
  return (
    <GridPage heading="Sports">
      <div
        role="status"
        aria-label="Loading the schedule"
        className="animate-pulse space-y-10"
      >
        <div className="h-9 w-2/3 rounded-full bg-lift" />
        <div className="h-9 w-1/2 rounded bg-lift" />
        <div className="grid gap-x-10 gap-y-4 sm:grid-cols-2 2xl:grid-cols-3">
          {Array.from({ length: 12 }, (_, index) => (
            <div key={index} className="h-[4.5rem] rounded bg-raised" />
          ))}
        </div>
      </div>
    </GridPage>
  );
}
