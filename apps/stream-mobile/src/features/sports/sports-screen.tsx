import {
  liveEvents,
  type SportsEvent,
  sportsChannels,
  sportsSections,
} from "@repo/schemas/stream/sports";
import { CloudOff } from "lucide-react-native";
import { type ReactNode, useMemo, useState } from "react";
import {
  RefreshControl,
  ScrollView,
  SectionList,
  StyleSheet,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useSports } from "@/api/stream";
import { EDGE, GAP, useRowMetrics } from "@/features/browse/metrics";
import { TopBar } from "@/features/browse/top-bar";
import {
  Button,
  Chip,
  colors,
  EmptyState,
  Skeleton,
  spacing,
  Text,
} from "@/ui";
import { ChannelTile, EventRow, LiveTile } from "./tiles";

interface Section {
  key: string;
  /** Set on a sport's first competition. */
  sport: string | null;
  competition: string | null;
  data: SportsEvent[];
}

/** Live now, the channels, then a day's schedule by sport and competition. */
export function SportsScreen() {
  const insets = useSafeAreaInsets();
  const { wide } = useRowMetrics();
  const sports = useSports();
  const listing = sports.data;
  const [sportId, setSport] = useState<string | null>(null);
  const [dayId, setDay] = useState<string | null>(null);

  // Either can drop out of a later listing: a day passes, a sport ends.
  const sport = listing?.sports.find(({ id }) => id === sportId)?.id ?? null;
  const day =
    listing?.days.find(({ id }) => id === dayId)?.id ?? listing?.days[0]?.id;

  const sections = useMemo<Section[]>(
    () =>
      listing && day
        ? sportsSections(listing, day, sport).flatMap((section) =>
            section.groups.map(({ competition, events }, index) => ({
              key: `${section.sport}:${competition ?? ""}`,
              sport: index === 0 ? section.label : null,
              competition:
                competition ?? (section.groups.length > 1 ? "More" : null),
              data: events,
            })),
          )
        : [],
    [listing, day, sport],
  );
  const live = useMemo(
    () => (listing ? liveEvents(listing, sport) : []),
    [listing, sport],
  );
  const channels = listing ? sportsChannels(listing, sport) : [];

  return (
    <View style={styles.screen}>
      <TopBar title="Sports">
        {listing && listing.sports.length > 1 ? (
          <Chips
            options={[{ id: null, label: "All sports" }, ...listing.sports]}
            selected={sport}
            onSelect={setSport}
          />
        ) : null}
      </TopBar>
      <SectionList
        sections={sections}
        keyExtractor={(event) => event.id}
        renderItem={({ item }) => <EventRow event={item} />}
        renderSectionHeader={({ section }) => (
          <View style={styles.sectionHeader}>
            {section.sport ? (
              <Text variant="title" style={styles.sport}>
                {section.sport}
              </Text>
            ) : null}
            {section.competition ? (
              <Text variant="callout" color="muted">
                {section.competition}
              </Text>
            ) : null}
          </View>
        )}
        ListHeaderComponent={
          listing ? (
            <View>
              {live.length > 0 ? (
                <Strip label="Live now">
                  {live.map((event) => (
                    <LiveTile key={event.id} event={event} width={wide} />
                  ))}
                </Strip>
              ) : null}
              {channels.length > 0 ? (
                <Strip label="Channels">
                  {channels.map((channel) => (
                    <ChannelTile
                      key={channel.id}
                      channel={channel}
                      width={Math.round(wide * 0.7)}
                    />
                  ))}
                </Strip>
              ) : null}
              <Chips
                options={listing.days}
                selected={day ?? null}
                onSelect={setDay}
              />
            </View>
          ) : null
        }
        ListFooterComponent={
          listing ? (
            <Text variant="caption" color="muted" style={styles.credit}>
              Times are for {listing.place}. Fixtures from fixturedownload.com
              and Jolpica.
            </Text>
          ) : null
        }
        ListEmptyComponent={
          listing ? (
            <Text variant="body" color="muted" style={styles.nothing}>
              We don’t know of any matches on this day yet. Try another day, or
              look across all sports.
            </Text>
          ) : sports.isError ? (
            <EmptyState
              icon={CloudOff}
              title="This didn't load"
              message="We couldn't reach Stream. Check your internet connection and try again."
              action={
                <Button
                  label="Try again"
                  onPress={() => void sports.refetch()}
                />
              }
            />
          ) : (
            <View style={styles.skeleton}>
              <Skeleton style={{ width: wide, height: (wide * 9) / 16 }} />
              {[0, 1, 2, 3].map((index) => (
                <Skeleton key={index} style={styles.skeletonRow} />
              ))}
            </View>
          )
        }
        stickySectionHeadersEnabled={false}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingBottom: insets.bottom + 96 }}
        refreshControl={
          <RefreshControl
            refreshing={false}
            onRefresh={() => void sports.refetch()}
            tintColor={colors.muted}
          />
        }
      />
    </View>
  );
}

function Chips<Id extends string | null>({
  options,
  selected,
  onSelect,
}: {
  options: readonly { id: Id; label: string }[];
  selected: Id;
  onSelect: (id: Id) => void;
}) {
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.chips}
      contentContainerStyle={styles.chipRow}
    >
      {options.map(({ id, label }) => (
        <Chip
          key={label}
          label={label}
          selected={id === selected}
          onPress={() => onSelect(id)}
        />
      ))}
    </ScrollView>
  );
}

function Strip({ label, children }: { label: string; children: ReactNode }) {
  return (
    <View style={styles.strip}>
      <Text variant="headline" style={styles.stripLabel}>
        {label}
      </Text>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.stripRow}
      >
        {children}
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.ink },
  chips: { height: 48, flexGrow: 0 },
  chipRow: { alignItems: "center", gap: spacing.sm, paddingHorizontal: EDGE },
  strip: { paddingTop: spacing.md, paddingBottom: spacing.lg, gap: spacing.sm },
  stripLabel: { paddingHorizontal: EDGE },
  stripRow: { gap: GAP, paddingHorizontal: EDGE },
  sectionHeader: {
    paddingHorizontal: EDGE,
    paddingTop: spacing.lg,
    paddingBottom: spacing.sm,
    gap: spacing.xs,
  },
  sport: { paddingTop: spacing.sm },
  credit: { paddingHorizontal: EDGE, paddingTop: spacing.xxl },
  nothing: { paddingHorizontal: EDGE, paddingVertical: spacing.xxl },
  skeleton: { gap: spacing.md, padding: EDGE },
  skeletonRow: { height: 56 },
});
