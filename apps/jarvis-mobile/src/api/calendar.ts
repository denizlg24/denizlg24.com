import type {
  CalendarEventsResponse,
  SemesterOverviewResponse,
  TimetableResponse,
} from "@repo/schemas";
import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api";

export const AGENDA_DAYS = 14;

export function agendaRange(now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const end = new Date(start.getTime());
  end.setDate(end.getDate() + AGENDA_DAYS);
  return { start, end };
}

export function useCalendarEvents() {
  const { start, end } = agendaRange();
  return useQuery({
    queryKey: ["calendar", start.toISOString()],
    queryFn: async () =>
      (
        await api.request<CalendarEventsResponse>("calendar", {
          query: { start: start.toISOString(), end: end.toISOString() },
        })
      ).events,
  });
}

export function useTimetable() {
  return useQuery({
    queryKey: ["timetable"],
    queryFn: async () =>
      (await api.request<TimetableResponse>("timetable")).entries,
    staleTime: 60 * 60_000,
  });
}

export function useSemesterOverview() {
  return useQuery({
    queryKey: ["courses", "overview"],
    queryFn: async () =>
      (await api.request<SemesterOverviewResponse>("courses/overview"))
        .overview,
  });
}
