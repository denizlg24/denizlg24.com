import type { SobraOverview } from "@repo/schemas/sobra";
import { router } from "expo-router";
import { Bell } from "lucide-react-native";
import { useState } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useOverview } from "@/api/sobra";
import { BudgetRow } from "@/features/budgets/budget-row";
import { useMember } from "@/features/shell/member";
import {
  lastPeriodName,
  longDay,
  moment,
  periodName,
  shortDay,
} from "@/lib/dates";
import { money } from "@/lib/money";
import { openWebsite, WEBSITE } from "@/lib/website";
import {
  Button,
  Empty,
  Heading,
  IconButton,
  Loaded,
  RADIUS,
  Row,
  TARGET,
  TabScreen,
  Text,
  type Tone,
  TopLine,
  useColors,
} from "@/ui";
import { SpendingLine } from "./spending-line";

export function OverviewScreen() {
  const overview = useOverview();
  return (
    <TabScreen>
      <Head overview={overview.data} />
      <Loaded query={overview}>{(data) => <Overview data={data} />}</Loaded>
    </TabScreen>
  );
}

function Head({ overview }: { overview: SobraOverview | undefined }) {
  const me = useMember();
  const colors = useColors();
  const banks = overview?.accounts;
  return (
    <TopLine title={overview ? periodName(overview.period) : "Overview"}>
      {banks?.syncing ? (
        <Text size="small" tone="muted">
          Syncing
        </Text>
      ) : banks?.syncedAt ? (
        <Text size="small" tone="muted" numberOfLines={1} style={styles.synced}>
          Synced {moment(banks.syncedAt)}
        </Text>
      ) : null}
      <View>
        <IconButton
          icon={Bell}
          label={me.unreadAlerts ? `Alerts, ${me.unreadAlerts} new` : "Alerts"}
          onPress={() => router.push("/alerts")}
        />
        {me.unreadAlerts > 0 ? (
          <View
            pointerEvents="none"
            style={[
              styles.dot,
              { backgroundColor: colors.over, borderColor: colors.ground },
            ]}
          />
        ) : null}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Settings"
        onPress={() => router.push("/settings")}
        hitSlop={6}
        style={({ pressed }) => [
          styles.me,
          { backgroundColor: colors.track, opacity: pressed ? 0.6 : 1 },
        ]}
      >
        <Text weight="bold" maxFontSizeMultiplier={1.2}>
          {me.name.slice(0, 1).toUpperCase()}
        </Text>
      </Pressable>
    </TopLine>
  );
}

function Overview({ data }: { data: SobraOverview }) {
  const { currency, period, plan, perDayMinor, accounts } = data;
  const leftMinor = plan.afterBillsMinor;
  const [expanded, setExpanded] = useState(false);
  const show = (minor: number) => money(minor, currency);

  if (accounts.count === 0) {
    return (
      <Empty
        title="No accounts yet"
        action={{
          label: `Connect a bank at ${WEBSITE}`,
          onPress: () => openWebsite("/connect"),
        }}
      />
    );
  }
  const change =
    data.lastSpentMinor === null ? null : data.spentMinor - data.lastSpentMinor;
  const over =
    data.availableMinor === null
      ? null
      : data.forecastMinor - data.availableMinor;
  const until = longDay(period.end);
  const bills = data.upcoming.length;

  return (
    <>
      <Text
        size="hero"
        tone={leftMinor !== null && leftMinor < 0 ? "over" : "ink"}
        numberOfLines={1}
        adjustsFontSizeToFit
        style={styles.hero}
      >
        {show(leftMinor === null ? data.spentMinor : Math.abs(leftMinor))}
      </Text>
      <Text size="lead">
        {leftMinor === null
          ? `spent in ${periodName(period)}`
          : leftMinor < 0
            ? `short after bills until ${until}`
            : `after bills, ${money(perDayMinor ?? 0, currency, true)} a day until ${until}`}
      </Text>

      {accounts.needsRenewal > 0 ? (
        <Notice
          title="Bank access is ending"
          value="Renew"
          onPress={() => router.navigate("/accounts")}
        />
      ) : null}

      <View style={styles.figures}>
        <Figure
          label="Spent"
          value={show(data.spentMinor)}
          note={
            change === null
              ? null
              : `${show(Math.abs(change))} ${change < 0 ? "less" : "more"}`
          }
          spoken={
            change === null ? undefined : `than ${lastPeriodName(period)}`
          }
        />
        <Figure
          label="Projected"
          value={show(data.forecastMinor)}
          note={
            over === null
              ? null
              : `${show(Math.abs(over))} ${over > 0 ? "over" : "under"}`
          }
          tone={over !== null && over > 0 ? "over" : "ink"}
        />
        <Figure
          label="Bills"
          value={show(data.billsMinor)}
          note={data.billsMinor > 0 ? "to come" : "none due"}
        />
      </View>

      <Row
        title="Month-end forecast"
        value={expanded ? "Hide" : "Details"}
        onPress={() => setExpanded(!expanded)}
      />
      {expanded ? (
        <>
          {data.availableMinor !== null ? (
            <Row
              title="Budget with carryover"
              value={money(data.availableMinor, currency, true)}
            />
          ) : null}
          <Row
            title="Spent so far"
            value={money(data.spentMinor, currency, true)}
          />
          <Row
            title="Bills still due"
            value={money(data.billsMinor, currency, true)}
            onPress={() => router.push("/budgets/bills")}
          />
          {leftMinor !== null ? (
            <Row
              title="Budget after bills"
              value={money(leftMinor, currency, true)}
            />
          ) : null}
          <Row
            title="More everyday spending"
            value={money(plan.everydayMinor, currency, true)}
          />
          <Row
            title="Projected spending"
            value={money(data.forecastMinor, currency, true)}
          />
          <Row
            title="Income received"
            value={money(data.incomeMinor, currency, true)}
          />
          <Row
            title="Income still due"
            value={money(plan.expectedIncomeMinor, currency, true)}
          />
          <Row
            title="Projected income less spending"
            value={money(plan.projectedNetMinor, currency, true)}
            valueTone={plan.projectedNetMinor < 0 ? "over" : "ink"}
          />
        </>
      ) : null}
      <SpendingLine overview={data} />

      {data.unconverted > 0 ? (
        <Text size="small" tone="over" style={styles.unconverted}>
          {data.unconverted === 1
            ? "1 payment has no exchange rate yet"
            : `${data.unconverted} payments have no exchange rate yet`}
        </Text>
      ) : null}

      {data.toCheckCount > 0 ? (
        <>
          <Heading
            title="To check"
            action={
              data.toCheckCount > data.toCheck.length
                ? {
                    label: `All ${data.toCheckCount}`,
                    onPress: () => router.push("/to-check"),
                    hint: `All ${data.toCheckCount} to check`,
                  }
                : null
            }
          />
          {data.toCheck.map((payment) => (
            <Notice
              key={payment.id}
              title={payment.shop}
              detail={payment.category ? `${payment.category.name}?` : null}
              value={money(
                Math.abs(payment.amountMinor),
                payment.currency,
                true,
              )}
              onPress={() => router.push("/to-check")}
            />
          ))}
        </>
      ) : null}

      <Heading
        title="Budgets"
        action={
          data.budgets.length > 0
            ? {
                label: "All",
                onPress: () => router.navigate("/budgets"),
                hint: "All budgets",
              }
            : null
        }
      />
      {data.budgets.map((budget) => (
        <BudgetRow
          key={budget.id}
          budget={budget}
          period={period}
          onPress={() => router.push(`/budgets/${budget.id}`)}
        />
      ))}
      {data.budgets.length === 0 ? (
        <Button
          label="Set budgets"
          onPress={() => router.push("/suggested-budgets")}
          style={styles.set}
        />
      ) : data.otherSpentMinor !== 0 ? (
        <Row title="No budget" value={`${show(data.otherSpentMinor)} spent`} />
      ) : null}

      <Heading
        title="Coming up"
        action={{
          label: "All bills",
          onPress: () => router.push("/budgets/bills"),
        }}
      />
      {bills === 0 ? (
        <Text tone="muted" style={styles.none}>
          No bills
        </Text>
      ) : (
        data.upcoming.map((bill) => (
          <Row
            key={`${bill.recurringId}${bill.date}`}
            title={bill.name}
            detail={
              bill.late ? `Due ${shortDay(bill.date)}` : shortDay(bill.date)
            }
            detailTone={bill.late ? "over" : "muted"}
            value={show(bill.amountMinor)}
            onPress={() => router.push(`/edit-bill?id=${bill.recurringId}`)}
          />
        ))
      )}
    </>
  );
}

function Figure({
  label,
  value,
  note,
  spoken,
  tone = "ink",
}: {
  label: string;
  value: string;
  note: string | null;
  spoken?: string;
  tone?: Tone;
}) {
  return (
    <View
      accessible
      accessibilityLabel={[label, value, note, spoken]
        .filter(Boolean)
        .join(" ")}
      style={styles.figure}
    >
      <Text size="small" tone="muted" numberOfLines={1} adjustsFontSizeToFit>
        {label}
      </Text>
      <Text size="figure" numberOfLines={1} adjustsFontSizeToFit>
        {value}
      </Text>
      {note ? (
        <Text size="tiny" tone={tone}>
          {note}
        </Text>
      ) : null}
    </View>
  );
}

/** Something waiting on the person: the only filled block on a screen. */
export function Notice({
  title,
  detail,
  value,
  onPress,
}: {
  title: string;
  detail?: string | null;
  value: string;
  onPress: () => void;
}) {
  const colors = useColors();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={[title, detail, value].filter(Boolean).join(", ")}
      onPress={onPress}
      style={({ pressed }) => [
        styles.notice,
        { backgroundColor: colors.track, opacity: pressed ? 0.7 : 1 },
      ]}
    >
      <View style={styles.noticeMain}>
        <Text weight="semibold">{title}</Text>
        {detail ? <Text size="small">{detail}</Text> : null}
      </View>
      <Text weight="bold">{value}</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  synced: { flexShrink: 1 },
  dot: {
    position: "absolute",
    top: 11,
    right: 11,
    width: 11,
    height: 11,
    borderRadius: 6,
    borderWidth: 2,
  },
  me: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: "center",
    justifyContent: "center",
  },
  hero: { marginLeft: -3, marginTop: 6 },
  figures: { flexDirection: "row", gap: 14, marginVertical: 20 },
  figure: { flex: 1, gap: 2 },
  unconverted: { marginTop: 12 },
  notice: {
    minHeight: TARGET + 8,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    borderRadius: RADIUS,
    paddingHorizontal: 14,
    paddingVertical: 10,
    marginTop: 10,
  },
  noticeMain: { flex: 1 },
  set: { marginTop: 16 },
  none: { paddingVertical: 14 },
});
