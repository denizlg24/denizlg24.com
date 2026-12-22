export const volumePeriods = [
  "day",
  "week",
  "month",
  "quarter",
  "year",
] as const;
export type VolumePeriod = (typeof volumePeriods)[number];

export type VolumeBar = {
  /** Unix seconds. */
  time: number;
  close: number;
  volume: number | null;
};

export type VolumeOptions = {
  /** Exchange IANA zone; sessions are dated on its clock. Defaults to UTC. */
  timeZone?: string;
  /** Unix seconds; defaults to the current time. */
  now?: number;
  /** True once today's session has ended, so its volume is final. */
  sessionClosed?: boolean;
};

export type VolumeRow = {
  /** First calendar date of the period, YYYY-MM-DD. */
  key: string;
  label: string;
  /** Time of the first and last bar in the period. */
  start: number;
  end: number;
  /** Sessions that reported volume. */
  sessions: number;
  volume: number | null;
  /** Average volume per completed session. */
  average: number | null;
  /** Volume of bars that closed above / below the bar before. */
  up: number;
  down: number;
  /** Close of the last bar against the close before the period, percent. */
  priceChange: number | null;
  /** Still running, or cut short by where the loaded history starts. */
  partial: boolean;
  /**
   * Percent change against the period before and the same period a year
   * earlier. A running period is compared over its completed sessions with
   * the same number of first sessions of the other period.
   */
  change: number | null;
  yearChange: number | null;
};

const DAY = 86_400_000;
const iso = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const utc = (date: string) => Date.parse(`${date}T00:00:00Z`);

/** Exchange-local date of a time, as a reusable formatter. */
export function localDates(timeZone = "UTC") {
  const format = new Intl.DateTimeFormat("sv-SE", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return (seconds: number) => format.format(seconds * 1000);
}

/** First calendar date of the period a date falls in. Weeks start on Monday. */
export function periodStart(date: string, period: VolumePeriod): string {
  const [year, month] = date.split("-");
  switch (period) {
    case "day":
      return date;
    case "week": {
      const time = utc(date);
      return iso(time - ((new Date(time).getUTCDay() + 6) % 7) * DAY);
    }
    case "month":
      return `${year}-${month}-01`;
    case "quarter":
      return `${year}-${String(Math.floor((Number(month) - 1) / 3) * 3 + 1).padStart(2, "0")}-01`;
    case "year":
      return `${year}-01-01`;
  }
}

/** Last calendar date of the period that starts on `start`. */
export function periodEnd(start: string, period: VolumePeriod): string {
  const date = new Date(utc(start));
  const year = date.getUTCFullYear();
  const month = date.getUTCMonth();
  switch (period) {
    case "day":
      return start;
    case "week":
      return iso(date.getTime() + 6 * DAY);
    case "month":
      return iso(Date.UTC(year, month + 1, 0));
    case "quarter":
      return iso(Date.UTC(year, month + 3, 0));
    case "year":
      return `${year}-12-31`;
  }
}

const dayMonth = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});
const monthYear = new Intl.DateTimeFormat("en-GB", {
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

export function periodLabel(start: string, period: VolumePeriod): string {
  const time = utc(start);
  switch (period) {
    case "day":
      return dayMonth.format(time);
    case "week":
      return `Week of ${dayMonth.format(time)}`;
    case "month":
      return monthYear.format(time);
    case "quarter":
      return `Q${Math.floor(Number(start.slice(5, 7)) / 3) + 1} ${start.slice(0, 4)}`;
    case "year":
      return start.slice(0, 4);
  }
}

/** Percent change, or null when either side is missing or the base is zero. */
export const volumeChange = (
  current: number | null | undefined,
  previous: number | null | undefined,
): number | null =>
  current == null || !previous ? null : (current / previous - 1) * 100;

/** Currencies and some indices report zero or nothing for every bar. */
export const hasVolume = (bars: { volume: number | null }[]) =>
  bars.some((bar) => (bar.volume ?? 0) > 0);

const total = (values: number[]) =>
  values.reduce((sum, value) => sum + value, 0);
const mean = (values: number[]) =>
  values.length ? total(values) / values.length : null;

type Session = { date: string; volume: number };

/** One entry per exchange date that reported volume, oldest first. */
function sessionsOf(
  bars: VolumeBar[],
  dateOf: (time: number) => string,
): Session[] {
  const sessions: Session[] = [];
  for (const bar of bars) {
    if (bar.volume == null) continue;
    const date = dateOf(bar.time);
    const last = sessions.at(-1);
    if (last?.date === date) last.volume += bar.volume;
    else sessions.push({ date, volume: bar.volume });
  }
  return sessions;
}

const tradesWeekends = (dates: string[]) =>
  dates.some((date) => [0, 6].includes(new Date(utc(date)).getUTCDay()));

const lastWeekday = (date: string) => {
  const time = utc(date);
  const day = new Date(time).getUTCDay();
  return iso(time - (day === 6 ? 1 : day === 0 ? 2 : 0) * DAY);
};

/** Same date a year earlier; weeks and days step 52 weeks to keep the weekday. */
function yearEarlier(start: string, period: VolumePeriod) {
  if (period === "week" || period === "day") return iso(utc(start) - 364 * DAY);
  return `${Number(start.slice(0, 4)) - 1}${start.slice(4)}`;
}

/**
 * Totals volume by calendar period on the exchange's clock, oldest first.
 * Periods in which no bar reported volume carry null, never zero. `bars` must
 * be sorted ascending and may be daily or intraday.
 */
export function aggregateVolume(
  bars: VolumeBar[],
  period: VolumePeriod,
  options: VolumeOptions = {},
): VolumeRow[] {
  if (!bars.length) return [];
  const dateOf = localDates(options.timeZone);
  const today = dateOf(options.now ?? Date.now() / 1000);
  type Group = { row: VolumeRow; bars: VolumeBar[]; dates: Set<string> };
  const groups = new Map<string, Group>();
  let previous: VolumeBar | null = null;
  let before: number | null = null;
  for (const bar of bars) {
    const date = dateOf(bar.time);
    const key = periodStart(date, period);
    let group = groups.get(key);
    if (!group) {
      before = previous?.close ?? null;
      group = {
        bars: [],
        dates: new Set(),
        row: {
          key,
          label: periodLabel(key, period),
          start: bar.time,
          end: bar.time,
          sessions: 0,
          volume: null,
          average: null,
          up: 0,
          down: 0,
          priceChange: null,
          partial: false,
          change: null,
          yearChange: null,
        },
      };
      groups.set(key, group);
    }
    const { row } = group;
    group.bars.push(bar);
    group.dates.add(date);
    row.end = bar.time;
    row.priceChange = volumeChange(bar.close, before);
    if (bar.volume != null) {
      row.volume = (row.volume ?? 0) + bar.volume;
      if (previous && bar.close > previous.close) row.up += bar.volume;
      else if (previous && bar.close < previous.close) row.down += bar.volume;
    }
    previous = bar;
  }

  const list = [...groups.values()];
  const weekends = tradesWeekends(list.flatMap(({ dates }) => [...dates]));
  const done = (date: string) =>
    date < today || (date === today && options.sessionClosed === true);
  const completed = new Map(
    list.map((group) => [
      group.row.key,
      sessionsOf(group.bars, dateOf).filter(({ date }) => done(date)),
    ]),
  );
  const firstDate = dateOf(bars[0].time);
  list.forEach(({ row, bars }, index) => {
    const end = periodEnd(row.key, period);
    const running = !done(weekends ? end : lastWeekday(end));
    // A long holiday weekend can delay the first session: a week by a Monday,
    // a longer period by four days.
    const slack = weekends ? 0 : period === "week" ? 1 : 4;
    const truncated =
      index === 0 && utc(firstDate) - utc(row.key) > slack * DAY;
    row.partial = (running && row.key <= today) || truncated;
    row.sessions = sessionsOf(bars, dateOf).length;
    row.average = mean(
      (completed.get(row.key) ?? []).map((session) => session.volume),
    );
  });

  const compare = (current: Group, other: Group | undefined) => {
    if (!other || current.row.volume == null) return null;
    if (other === list[0] && other.row.partial) return null;
    if (current === list[0] && current.row.partial && list.length > 1)
      return null;
    if (!current.row.partial)
      return volumeChange(current.row.volume, other.row.volume);
    const mine = completed.get(current.row.key) ?? [];
    const theirs = completed.get(other.row.key) ?? [];
    if (!mine.length || theirs.length < mine.length) return null;
    return volumeChange(
      total(mine.map((session) => session.volume)),
      total(theirs.slice(0, mine.length).map((session) => session.volume)),
    );
  };
  const byDate = (key: string) => {
    const exact = groups.get(yearEarlier(key, period));
    if (exact || period !== "day") return exact;
    // A holiday a year ago: take the session before it.
    const target = utc(yearEarlier(key, period));
    return list.findLast(({ row }) => {
      const gap = target - utc(row.key);
      return gap >= 0 && gap <= 5 * DAY;
    });
  };
  list.forEach((group, index) => {
    group.row.change = compare(group, list[index - 1]);
    group.row.yearChange = compare(group, byDate(group.row.key));
  });
  return list.map(({ row }) => row);
}

export type VolumeWindow = {
  key: "today" | "1W" | "1M" | "3M" | "1Y";
  /** Completed sessions the window spans; 1 for the latest session. */
  sessions: number;
  volume: number | null;
  /** Average volume per session. */
  average: number | null;
  /** Percent change against the equal number of sessions just before. */
  change: number | null;
  /** Only the running session is partial; its `change` is then null. */
  partial: boolean;
  /** Volume so far as a percentage of the previous full session, while running. */
  ofPrevious: number | null;
  /** Exchange date of the window's last session. */
  through: string | null;
};

/**
 * Latest session plus trailing 1W, 1M, 3M and 1Y windows of completed
 * sessions, each against the equal window before it. Pass daily bars. A window
 * the history does not fill has null figures.
 */
export function volumeSummary(
  bars: VolumeBar[],
  options: VolumeOptions = {},
): VolumeWindow[] {
  const dateOf = localDates(options.timeZone);
  const today = dateOf(options.now ?? Date.now() / 1000);
  const all = sessionsOf(bars, dateOf);
  if (!all.length) return [];
  const latest = all[all.length - 1];
  const running = latest.date === today && options.sessionClosed !== true;
  const complete = running ? all.slice(0, -1) : all;
  const before = all.at(-2)?.volume ?? null;
  const weekends = tradesWeekends(all.map(({ date }) => date));
  const spans = weekends
    ? ({ "1W": 7, "1M": 30, "3M": 91, "1Y": 365 } as const)
    : ({ "1W": 5, "1M": 21, "3M": 63, "1Y": 252 } as const);
  const trailing = (["1W", "1M", "3M", "1Y"] as const).map(
    (key): VolumeWindow => {
      const sessions = spans[key];
      const enough = complete.length >= sessions;
      const sum = (list: Session[]) => total(list.map(({ volume }) => volume));
      const volume = enough ? sum(complete.slice(-sessions)) : null;
      const earlier =
        complete.length >= sessions * 2
          ? sum(complete.slice(-sessions * 2, -sessions))
          : null;
      return {
        key,
        sessions,
        volume,
        average: volume == null ? null : volume / sessions,
        change: volumeChange(volume, earlier),
        partial: false,
        ofPrevious: null,
        through: complete.at(-1)?.date ?? null,
      };
    },
  );
  return [
    {
      key: "today",
      sessions: 1,
      volume: latest.volume,
      average: latest.volume,
      change: running ? null : volumeChange(latest.volume, before),
      partial: running,
      ofPrevious: running && before ? (latest.volume / before) * 100 : null,
      through: latest.date,
    },
    ...trailing,
  ];
}
