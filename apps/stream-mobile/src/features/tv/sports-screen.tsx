import {
  liveEvents,
  type SportsChannel,
  type SportsEvent,
  type SportsListing,
  sportsSections,
} from "@repo/schemas/stream/sports";
import { Image } from "expo-image";
import { router } from "expo-router";
import { Play, RotateCcw } from "lucide-react-native";
import { memo, useCallback, useMemo, useRef, useState } from "react";
import {
  FlatList,
  type ListRenderItemInfo,
  StyleSheet,
  View,
} from "react-native";
import { useSports } from "@/api/stream";
import { colors, radius, spacing } from "@/ui";
import { FocusRow } from "../../../modules/stream-tv";
import { FOCUS_ROOM, Focusable } from "./focusable";
import { BOX, CONTENT_X, ROW_LABEL, SCREEN, TILE_GAP, TV_SAFE } from "./layout";
import { TvGridPage } from "./poster-grid";
import { TvShell } from "./shell";
import { TvButton } from "./tv-button";
import { TvText } from "./tv-text";

type Tile =
  | { kind: "event"; id: string; event: SportsEvent }
  | { kind: "channel"; id: string; channel: SportsChannel };

interface RowModel {
  id: string;
  label: string;
  tiles: Tile[];
}

const STRIDE = BOX.width + TILE_GAP;
const LAST = { right: "self" } as const;

const eventTile = (event: SportsEvent): Tile => ({
  kind: "event",
  id: event.id,
  event,
});

function dayRows(listing: SportsListing, day: string): RowModel[] {
  return sportsSections(listing, day).flatMap((section) =>
    section.groups.map(({ competition, events }) => ({
      id: `${day}:${section.sport}:${competition ?? ""}`,
      label: competition ? `${section.label}: ${competition}` : section.label,
      tiles: events.map(eventTile),
    })),
  );
}

/** What is on, the channels, then a day's matches, a row to a competition. */
export function TvSportsScreen() {
  const sports = useSports();
  const listing = sports.data;
  const [dayId, setDay] = useState<string | null>(null);
  const day =
    listing?.days.find(({ id }) => id === dayId)?.id ?? listing?.days[0]?.id;

  const top = useMemo<RowModel[]>(() => {
    if (!listing) return [];
    return [
      {
        id: "live",
        label: "Live now",
        tiles: liveEvents(listing).map(eventTile),
      },
      {
        id: "channels",
        label: "Channels",
        tiles: listing.channels.map(
          (channel): Tile => ({ kind: "channel", id: channel.id, channel }),
        ),
      },
    ].filter(({ tiles }) => tiles.length > 0);
  }, [listing]);
  const rows = useMemo(
    () => (listing && day ? dayRows(listing, day) : []),
    [listing, day],
  );

  return (
    <TvShell section="sports">
      <TvGridPage
        heading="Sports"
        loading={sports.isPending}
        empty={
          sports.isError && !listing ? (
            <>
              <TvText variant="heading">This didn't load</TvText>
              <TvText variant="lede" color="muted">
                We couldn't reach Stream. Check that the TV is connected to the
                internet, then try again.
              </TvText>
              <TvButton
                label="Try again"
                icon={RotateCcw}
                preferred
                loading={sports.isFetching}
                onPress={() => void sports.refetch()}
              />
            </>
          ) : null
        }
      >
        <DayBar days={listing?.days ?? []} selected={day} onSelect={setDay} />
        {top.map((row) => (
          <SportsRow key={row.id} row={row} />
        ))}
        {rows.map((row) => (
          <SportsRow key={row.id} row={row} />
        ))}
        {rows.length === 0 ? (
          <TvText variant="lede" color="muted" style={styles.note}>
            We don’t know of any matches on this day yet. Try another day.
          </TvText>
        ) : null}
        <TvText variant="caption" color="muted" style={styles.note}>
          Times are for {listing?.place}. Fixtures from fixturedownload.com and
          Jolpica.
        </TvText>
      </TvGridPage>
    </TvShell>
  );
}

const DayBar = memo(function DayBar({
  days,
  selected,
  onSelect,
}: {
  days: SportsListing["days"];
  selected: string | undefined;
  onSelect: (day: string) => void;
}) {
  return (
    <FocusRow style={styles.days}>
      {days.map(({ id, label }, index) => (
        <Focusable
          key={id}
          focusKey={`day:${id}`}
          // Today keeps this for the screen's life, so a refresh that adds
          // or drops a row never takes focus from where it is.
          preferred={index === 0}
          next={index === days.length - 1 ? LAST : undefined}
          accessibilityRole="tab"
          accessibilityLabel={label}
          accessibilityState={{ selected: id === selected }}
          onPress={() => onSelect(id)}
          ringless
          grow={1.04}
        >
          {(focused) => (
            <View style={[styles.day, focused ? styles.dayFocused : null]}>
              <TvText
                variant="bodyStrong"
                numberOfLines={1}
                color={focused ? "ink" : id === selected ? "amber" : "paper"}
              >
                {label}
              </TvText>
            </View>
          )}
        </Focusable>
      ))}
    </FocusRow>
  );
});

/** Like `TvRow`: only its own scroll moves it, and Up or Down come back to its tile. */
const SportsRow = memo(function SportsRow({ row }: { row: RowModel }) {
  const list = useRef<FlatList<Tile>>(null);
  const column = useRef(0);
  const onFocusColumn = useCallback((next: number) => {
    if (next === column.current) return;
    column.current = next;
    list.current?.scrollToOffset({ offset: next * STRIDE, animated: true });
  }, []);
  const count = row.tiles.length;
  const renderItem = useCallback(
    ({ item, index }: ListRenderItemInfo<Tile>) => (
      <View style={styles.cell}>
        <Focusable
          focusKey={`${row.id}:${item.id}`}
          next={index === count - 1 ? LAST : undefined}
          accessibilityRole="button"
          accessibilityLabel={tileLabel(item)}
          onFocus={() => onFocusColumn(index)}
          onPress={() =>
            router.push({
              pathname: "/tv/sports/[id]",
              params: { id: item.id },
            })
          }
          radius={radius.poster}
          grow={1.05}
        >
          {item.kind === "event" ? (
            <EventArt event={item.event} />
          ) : (
            <ChannelArt channel={item.channel} />
          )}
        </Focusable>
      </View>
    ),
    [row.id, count, onFocusColumn],
  );
  return (
    <FocusRow style={styles.row}>
      <TvText variant="rowLabel" numberOfLines={1} style={styles.label}>
        {row.label}
      </TvText>
      <FlatList
        ref={list}
        horizontal
        data={row.tiles}
        keyExtractor={(tile) => tile.id}
        renderItem={renderItem}
        getItemLayout={(_, index) => ({
          length: STRIDE,
          offset: STRIDE * index,
          index,
        })}
        scrollEnabled={false}
        scrollsChildToFocus={false}
        showsHorizontalScrollIndicator={false}
        initialNumToRender={Math.ceil(SCREEN.width / STRIDE) + 1}
        windowSize={3}
        contentContainerStyle={styles.strip}
        style={styles.list}
      />
    </FocusRow>
  );
});

function tileLabel(tile: Tile): string {
  if (tile.kind === "channel") return tile.channel.name;
  const { title, state, time } = tile.event;
  return `${title}, ${state === "live" ? "live" : state === "finished" ? "ended" : time}`;
}

function EventArt({ event }: { event: SportsEvent }) {
  const { home, away, state } = event;
  return (
    <View style={styles.tile}>
      {event.poster ? (
        <>
          <Image
            cachePolicy="memory-disk"
            source={{ uri: event.poster }}
            style={StyleSheet.absoluteFill}
            contentFit="cover"
          />
          <View style={[StyleSheet.absoluteFill, styles.shade]} />
        </>
      ) : null}
      <View style={styles.status}>
        {state === "live" ? (
          <>
            <View style={styles.dot} />
            <TvText variant="metaStrong">Live</TvText>
          </>
        ) : (
          <TvText
            variant="metaStrong"
            color={state === "finished" ? "muted" : "paper"}
          >
            {state === "finished" ? "Ended" : event.time}
          </TvText>
        )}
        {!event.onStream || state === "finished" ? null : state === "live" ? (
          <Play
            color={colors.paper}
            fill={colors.paper}
            size={14}
            style={styles.end}
          />
        ) : (
          <TvText variant="caption" color="muted" style={styles.end}>
            On Stream
          </TvText>
        )}
      </View>
      <View>
        {home && away ? (
          [home, away].map((team, index) => (
            <View key={index} style={styles.team}>
              {team.badge ? (
                <Image
                  cachePolicy="memory-disk"
                  source={{ uri: team.badge }}
                  style={styles.badge}
                  contentFit="contain"
                />
              ) : null}
              <TvText variant="art" numberOfLines={1} style={styles.name}>
                {team.name}
              </TvText>
              {team.score === null ? null : (
                <TvText variant="art" style={styles.line}>
                  {team.score}
                </TvText>
              )}
            </View>
          ))
        ) : (
          <TvText variant="art" numberOfLines={3} style={styles.line}>
            {event.title}
          </TvText>
        )}
      </View>
    </View>
  );
}

function ChannelArt({ channel }: { channel: SportsChannel }) {
  return (
    <View style={[styles.tile, styles.channel]}>
      {channel.logo ? (
        <Image
          cachePolicy="memory-disk"
          source={{ uri: channel.logo }}
          style={styles.logo}
          contentFit="contain"
        />
      ) : (
        <TvText variant="art" numberOfLines={3} style={styles.channelName}>
          {channel.name}
        </TvText>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  days: {
    flexDirection: "row",
    gap: spacing.xs,
    paddingLeft: CONTENT_X - spacing.md,
    paddingRight: TV_SAFE.x,
    paddingTop: spacing.sm,
    paddingBottom: spacing.md,
  },
  day: {
    height: 36,
    justifyContent: "center",
    paddingHorizontal: spacing.md,
    borderRadius: 6,
  },
  dayFocused: { backgroundColor: colors.paper },
  row: { height: ROW_LABEL + FOCUS_ROOM * 2 + BOX.height },
  label: {
    height: ROW_LABEL,
    paddingLeft: CONTENT_X,
    paddingRight: TV_SAFE.x,
  },
  list: { flexGrow: 0, overflow: "visible" },
  strip: {
    paddingLeft: CONTENT_X,
    paddingRight: TV_SAFE.x,
    paddingVertical: FOCUS_ROOM,
  },
  cell: { marginRight: TILE_GAP },
  tile: {
    width: BOX.width,
    height: BOX.height,
    justifyContent: "space-between",
    overflow: "hidden",
    padding: spacing.md,
    borderRadius: radius.poster,
    backgroundColor: colors.lifted,
  },
  shade: { backgroundColor: "rgba(12,11,10,0.6)" },
  status: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  dot: { width: 8, height: 8, borderRadius: 4, backgroundColor: colors.live },
  end: { marginLeft: "auto" },
  team: { flexDirection: "row", alignItems: "center", gap: spacing.sm },
  badge: { width: 20, height: 20 },
  name: { flex: 1, lineHeight: 25 },
  line: { lineHeight: 25 },
  channel: { alignItems: "center", justifyContent: "center" },
  channelName: { textAlign: "center", lineHeight: 24 },
  logo: { width: "80%", height: "80%" },
  note: {
    paddingLeft: CONTENT_X,
    paddingRight: TV_SAFE.x,
    paddingVertical: spacing.md,
  },
});
