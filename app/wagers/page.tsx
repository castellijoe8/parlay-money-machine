"use client";

import { wagerMatchup } from "@/lib/wager-matchup";
import Link from "next/link";
import { useCallback, useEffect, useMemo, useState } from "react";
import { wagerRecord, normalizeResult, pricingMethodLabel, HOUSE_PAYOUT_METHOD, HOUSE_PAYOUT_EXPLANATION } from "@/lib/betting";
import { supabase } from "@/lib/supabase";
import RivalryPanel from "@/app/rivalry-panel";

type Wager = {
  id: string;
  user_id: string;
  pick: string;
  bet_type: string | null;
  line: number | null;
  odds: number | null;
  result: string | null;
  units: number | null;
  created_at: string;
  game: {
    away_team: string | null;
    home_team: string | null;
    starts_at: string | null;
    sport: "ncaaf" | "nfl" | null;
    status: string | null;
  } | null;
};

type Parlay = {
  id: string; stake: number; combined_american_odds: number; combined_decimal_odds: number;
  pricing_method: string;
  potential_return: number; potential_profit: number; actual_return: number | null; status: string; created_at: string;
  legs: Array<{ id: string; game_id: string; sport: string; market: string; selection: string; line: number | null; american_odds: number; result: string; game: { away_team: string; home_team: string; starts_at: string; status: string } | null }>;
};

type ResultFilter = "all" | "pending" | "wins" | "losses" | "pushes";
type TimeFilter = "all" | "week" | "month" | "season";
type BetTypeFilter = "all" | "spread" | "moneyline" | "total" | "parlay";
type SortOption = "newest" | "oldest" | "biggest-win" | "biggest-loss";
type SportFilter = "all" | "ncaaf" | "nfl";

export default function WagersPage() {
  const [wagers, setWagers] = useState<Wager[]>([]);
  const [parlays, setParlays] = useState<Parlay[]>([]);
  const [shareLinks, setShareLinks] = useState<Record<string, string>>({});
  const [locks, setLocks] = useState<Array<{pick_id: string; week_start: string; stake_multiplier: number}>>([]);
  const [locksReady, setLocksReady] = useState(false);
  const [lockBusy, setLockBusy] = useState(false);
  const [lockMessage, setLockMessage] = useState("");
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState("");

  const [resultFilter, setResultFilter] = useState<ResultFilter>("all");
  const [timeFilter, setTimeFilter] = useState<TimeFilter>("all");
  const [betTypeFilter, setBetTypeFilter] =
    useState<BetTypeFilter>("all");
  const [sortOption, setSortOption] = useState<SortOption>("newest");
  const [sportFilter, setSportFilter] = useState<SportFilter>("all");

  async function loadWagers() {
    setLoading(true);
    setMessage("");

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      setMessage("Please log in to view your bets.");
      setLoading(false);
      return;
    }

    const { data, error } = await supabase
      .from("picks")
      .select(
        `
        id,
        user_id,
        pick,
        bet_type,
        line,
        odds,
        result,
        units,
        created_at,
        game:games (
          away_team,
          home_team,
          starts_at,
          sport,
          status
        )
      `
      )
      .eq("user_id", user.id)
      .order("created_at", { ascending: false });

    if (error) {
      console.error("Error loading wagers:", error);
      setMessage("Unable to load your bets.");
      setLoading(false);
      return;
    }

    const { data: parlayData, error: parlayError } = await supabase.from("parlay_wagers").select("id,pricing_method,stake,combined_american_odds,combined_decimal_odds,potential_return,potential_profit,actual_return,status,created_at,legs:parlay_legs(id,game_id,sport,market,selection,line,american_odds,result,game:games(away_team,home_team,starts_at,status))").eq("user_id", user.id).order("created_at", { ascending: false });
    if (parlayError) { console.error("Error loading parlays:", parlayError); setMessage("Unable to load parlay history. Check the database migration before placing more wagers."); }
    setParlays((parlayData as unknown as Parlay[]) ?? []);

    const lockData = await supabase.from("weekly_locks").select("pick_id,week_start,stake_multiplier").eq("user_id", user.id);
    setLocksReady(!lockData.error);
    setLocks(lockData.data ?? []);
    setWagers((data as unknown as Wager[]) || []);
    setLoading(false);
  }

  function weekStart(value: string | Date) {
    const parts = new Intl.DateTimeFormat("en-US", {timeZone:"America/Los_Angeles", year:"numeric", month:"2-digit", day:"2-digit"}).formatToParts(new Date(value));
    const part = (name: string) => Number(parts.find(p => p.type === name)?.value);
    const date = new Date(Date.UTC(part("year"), part("month")-1, part("day")));
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay()+5)%7));
    return date.toISOString().slice(0,10);
  }

  function upcoming(wager: Wager) {
    return wager.result?.toLowerCase() === "pending" && wager.game?.status === "scheduled" &&
      !!wager.game.starts_at && Date.parse(wager.game.starts_at) > Date.now();
  }

  async function chooseLock(wager: Wager) {
    if (lockBusy) return;
    const previous = locks.find(l => l.week_start === weekStart(new Date()));
    if (previous && previous.pick_id !== wager.id && !window.confirm("Switch your weekly lock? Your previous pick returns to one unit.")) return;
    setLockBusy(true);
    setLockMessage("");
    try {
      const {error} = await supabase.rpc("choose_weekly_lock", {p_pick_id:wager.id});
      if (error) { setLockMessage(error.message); return; }
      await loadWagers();
      setLockMessage("Lock of the Week updated.");
    } finally { setLockBusy(false); }
  }

  async function shareParlay(parlayId: string) {
    const { data: { session } } = await supabase.auth.getSession();
    if (!session) { setMessage("Please log in to share a parlay."); return; }
    const response = await fetch(`/api/parlays/${parlayId}/share`, { method: "POST", headers: { Authorization: `Bearer ${session.access_token}` } });
    const data = await response.json() as { url?: string; error?: string };
    if (!response.ok || !data.url) { setMessage(data.error ?? "Could not create a share link."); return; }
    setShareLinks((current) => ({ ...current, [parlayId]: data.url! }));
    await navigator.clipboard?.writeText(data.url);
  }

  useEffect(() => {
    // This effect intentionally loads the user's wagers from Supabase on mount.
    // The async operation updates local state as the external data arrives.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadWagers();
  }, []);

  const summaryWagers = useMemo(() => [
    ...wagers.map((wager) => ({ result: wager.result, units: wager.units, created_at: wager.created_at })),
    ...parlays.map((parlay) => ({ ...wagerRecord(parlay.status, Number(parlay.stake), parlay.actual_return === null ? null : Number(parlay.actual_return)), created_at: parlay.created_at })),
  ], [wagers, parlays]);

  const pending = useMemo(
    () =>
      summaryWagers.filter(
        (wager) =>
          !wager.result ||
          wager.result.toLowerCase() === "pending"
      ),
    [summaryWagers]
  );

  const completed = useMemo(
    () =>
      summaryWagers.filter(
        (wager) =>
          wager.result &&
          wager.result.toLowerCase() !== "pending"
      ),
    [summaryWagers]
  );

  const wins = useMemo(
    () =>
      completed.filter(
        (wager) => wager.result?.toLowerCase() === "win"
      ),
    [completed]
  );

  const losses = useMemo(
    () =>
      completed.filter(
        (wager) => wager.result?.toLowerCase() === "loss"
      ),
    [completed]
  );

  const pushes = useMemo(
    () =>
      completed.filter(
        (wager) => wager.result?.toLowerCase() === "push"
      ),
    [completed]
  );

  const netUnits = useMemo(
    () =>
      completed.reduce(
        (sum, wager) => sum + (wager.units ?? 0),
        0
      ),
    [completed]
  );

  const decisions = wins.length + losses.length;
  const winRate = decisions > 0 ? (wins.length / decisions) * 100 : 0;

  const currentStreak = useMemo(() => {
    const sorted = [...completed].sort(
      (a, b) =>
        new Date(b.created_at).getTime() -
        new Date(a.created_at).getTime()
    );

    if (sorted.length === 0) {
      return {
        type: null as "win" | "loss" | "push" | null,
        count: 0,
      };
    }

    const firstResult = sorted[0].result?.toLowerCase();

    if (
      firstResult !== "win" &&
      firstResult !== "loss" &&
      firstResult !== "push"
    ) {
      return {
        type: null as "win" | "loss" | "push" | null,
        count: 0,
      };
    }

    let count = 0;

    for (const wager of sorted) {
      const result = wager.result?.toLowerCase();

      if (result === firstResult) {
        count++;
      } else {
        break;
      }
    }

    return {
      type: firstResult,
      count,
    };
  }, [completed]);

  function getStartOfWeek() {
    const now = new Date();
    const day = now.getDay();
    const diff = day === 0 ? -6 : 1 - day;

    const start = new Date(now);
    start.setDate(now.getDate() + diff);
    start.setHours(0, 0, 0, 0);

    return start;
  }

  function getStartOfMonth() {
    const now = new Date();
    return new Date(now.getFullYear(), now.getMonth(), 1);
  }

  function getStartOfSeason() {
    const now = new Date();

    // For the app's current sports season, use the current calendar year.
    return new Date(now.getFullYear(), 0, 1);
  }

  const matchesTimeFilter = useCallback((wager: { created_at: string }) => {
    if (timeFilter === "all") return true;

    const wagerDate = new Date(wager.created_at);

    if (timeFilter === "week") {
      return wagerDate >= getStartOfWeek();
    }

    if (timeFilter === "month") {
      return wagerDate >= getStartOfMonth();
    }

    if (timeFilter === "season") {
      return wagerDate >= getStartOfSeason();
    }

    return true;
  }, [timeFilter]);

  function normalizeBetType(type: string | null) {
    if (!type) return "";

    const normalized = type.toLowerCase();

    if (
      normalized.includes("spread") ||
      normalized === "ats"
    ) {
      return "spread";
    }

    if (
      normalized.includes("moneyline") ||
      normalized === "ml"
    ) {
      return "moneyline";
    }

    if (
      normalized.includes("total") ||
      normalized === "over" ||
      normalized === "under"
    ) {
      return "total";
    }

    return normalized;
  }

  const matchesBetTypeFilter = useCallback((wager: Wager) => {
    if (betTypeFilter === "all") return true;

    return normalizeBetType(wager.bet_type) === betTypeFilter;
  }, [betTypeFilter]);

  const matchesResultFilter = useCallback(
    (wager: { result: string | null }) => {
      const result = wager.result?.toLowerCase();

      if (resultFilter === "all") return true;

      if (resultFilter === "pending") {
        return !result || result === "pending";
      }

      if (resultFilter === "wins") return result === "win";
      if (resultFilter === "losses") return result === "loss";
      if (resultFilter === "pushes") return result === "push";

      return true;
    },
    [resultFilter]
  );

  const matchesSportFilter = useCallback(
    (wager: Wager) => {
      return sportFilter === "all" || wager.game?.sport === sportFilter;
    },
    [sportFilter]
  );
  const filteredWagers = useMemo(() => {
    return wagers.filter(
      (wager) =>
        matchesTimeFilter(wager) &&
        matchesBetTypeFilter(wager) &&
        matchesResultFilter(wager) &&
        matchesSportFilter(wager)
    );
  }, [
    wagers,
    matchesTimeFilter,
    matchesBetTypeFilter,
    matchesResultFilter,
    matchesSportFilter,
  ]);

  const filteredParlays = useMemo(() => parlays.filter((parlay) =>
    matchesTimeFilter(parlay) && matchesResultFilter({ result: normalizeResult(parlay.status) })
    && (betTypeFilter === "all" || betTypeFilter === "parlay")
    && (sportFilter === "all" || parlay.legs.some((leg) => leg.sport === sportFilter))
  ).sort((a, b) => {
    if (sortOption === "biggest-win") return (Number(b.actual_return ?? b.stake) - Number(b.stake)) - (Number(a.actual_return ?? a.stake) - Number(a.stake));
    if (sortOption === "biggest-loss") return (Number(a.actual_return ?? a.stake) - Number(a.stake)) - (Number(b.actual_return ?? b.stake) - Number(b.stake));
    return (sortOption === "oldest" ? 1 : -1) * (Date.parse(a.created_at) - Date.parse(b.created_at));
  }), [parlays, matchesTimeFilter, matchesResultFilter, betTypeFilter, sportFilter, sortOption]);

  const orderedBets = [
    ...filteredWagers.map((value) => ({ kind: "single" as const, value })),
    ...filteredParlays.map((value) => ({ kind: "parlay" as const, value })),
  ].sort((a, b) => {
    if (sortOption === "newest" || sortOption === "oldest") {
      return (sortOption === "oldest" ? 1 : -1) * (Date.parse(a.value.created_at) - Date.parse(b.value.created_at));
    }
    const net = (bet: typeof a) => bet.kind === "single"
      ? Number(bet.value.units ?? 0)
      : Number(bet.value.actual_return ?? bet.value.stake) - Number(bet.value.stake);
    return sortOption === "biggest-win" ? net(b) - net(a) : net(a) - net(b);
  });

  function formatDate(dateString: string | null) {
    if (!dateString) return "Date unavailable";

    const date = new Date(dateString);

    return date.toLocaleDateString(undefined, {
      month: "short",
      day: "numeric",
      year: "numeric",
    });
  }

  function gameName(wager: Wager) {
    const away = wager.game?.away_team;
    const home = wager.game?.home_team;

    if (away && home) {
      return `${away} vs ${home}`;
    }

    return "Game";
  }

  function wagerDetails(wager: Wager) {
    const parts: string[] = [];

    if (wager.bet_type) {
      parts.push(wager.bet_type);
    }

    if (wager.line !== null && wager.line !== undefined) {
      parts.push(
        `${wager.line > 0 ? "+" : ""}${wager.line}`
      );
    }

    if (wager.odds !== null && wager.odds !== undefined) {
      parts.push(
        `${wager.odds > 0 ? "+" : ""}${wager.odds}`
      );
    }

    return parts.join(" • ");
  }

  function formatUnits(units: number | null) {
    if (units === null || units === undefined) return "0.00u";

    const sign = units > 0 ? "+" : "";

    return `${sign}${units.toFixed(2)}u`;
  }

  function resultLabel(result: string | null) {
    if (!result || result.toLowerCase() === "pending") {
      return "PENDING";
    }

    return result.toUpperCase();
  }

  function resultClass(result: string | null) {
    const normalized = result?.toLowerCase();

    if (normalized === "win") {
      return "border-l-4 border-l-green-500";
    }

    if (normalized === "loss") {
      return "border-l-4 border-l-red-500";
    }

    if (normalized === "push") {
      return "border-l-4 border-l-gray-400";
    }

    return "border-l-4 border-l-yellow-400";
  }

  function resultBadgeClass(result: string | null) {
    const normalized = result?.toLowerCase();

    if (normalized === "win") {
      return "bg-green-100 text-green-700";
    }

    if (normalized === "loss") {
      return "bg-red-100 text-red-700";
    }

    if (normalized === "push") {
      return "bg-gray-100 text-gray-700";
    }

    return "bg-yellow-100 text-yellow-800";
  }

  function streakDisplay() {
    if (!currentStreak.type || currentStreak.count === 0) {
      return {
        label: "—",
        detail: "No completed bets",
        className: "text-gray-500",
      };
    }

    if (currentStreak.type === "win") {
      return {
        label: `🔥 ${currentStreak.count}W`,
        detail:
          currentStreak.count === 1
            ? "Current streak"
            : "Winning streak",
        className: "text-green-600",
      };
    }

    if (currentStreak.type === "loss") {
      return {
        label: `❄️ ${currentStreak.count}L`,
        detail:
          currentStreak.count === 1
            ? "Current streak"
            : "Losing streak",
        className: "text-red-600",
      };
    }

    return {
      label: `${currentStreak.count}P`,
      detail: "Push streak",
      className: "text-gray-600",
    };
  }

  function sortLabel() {
    switch (sortOption) {
      case "oldest":
        return "Oldest";
      case "biggest-win":
        return "Biggest Win";
      case "biggest-loss":
        return "Biggest Loss";
      case "newest":
      default:
        return "Newest";
    }
  }

  const streak = streakDisplay();

  return (
    <main className="mx-auto w-full max-w-5xl px-4 py-6 sm:px-6 sm:py-8">
      <div className="mb-6">
        <h1 className="text-3xl font-black tracking-tight">
          My Bets
        </h1>

        <p className="mt-1 text-sm text-gray-500">
          Your complete betting history and performance.
        </p>
      </div>

      <RivalryPanel />

      {message && (
        <div className="mb-6 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
          {message}
        </div>
      )}

      {/* Performance Summary */}
      <section className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-5">
        <div className="rounded-2xl border bg-white p-4 shadow-sm">
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-400">
            Record
          </div>
          <div className="mt-2 text-2xl font-black">
            {wins.length}-{losses.length}-{pushes.length}
          </div>
          <div className="mt-1 text-xs text-gray-400">
            W-L-P
          </div>
        </div>

        <div className="rounded-2xl border bg-white p-4 shadow-sm">
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-400">
            Win Rate
          </div>
          <div className="mt-2 text-2xl font-black">
            {winRate.toFixed(0)}%
          </div>
          <div className="mt-1 text-xs text-gray-400">
            Decided bets
          </div>
        </div>

        <div className="rounded-2xl border bg-white p-4 shadow-sm">
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-400">
            Pending
          </div>
          <div className="mt-2 text-2xl font-black">
            {pending.length}
          </div>
          <div className="mt-1 text-xs text-gray-400">
            Awaiting kickoff
          </div>
        </div>

        <div className="rounded-2xl border bg-white p-4 shadow-sm">
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-400">
            Net Units
          </div>
          <div
            className={`mt-2 text-2xl font-black ${
              netUnits > 0
                ? "text-green-600"
                : netUnits < 0
                ? "text-red-600"
                : "text-gray-900"
            }`}
          >
            {formatUnits(netUnits)}
          </div>
          <div className="mt-1 text-xs text-gray-400">
            Overall profit
          </div>
        </div>

        <div className="rounded-2xl border bg-white p-4 shadow-sm">
          <div className="text-xs font-semibold uppercase tracking-wide text-gray-400">
            Streak
          </div>
          <div
            className={`mt-2 text-2xl font-black ${streak.className}`}
          >
            {streak.label}
          </div>
          <div className="mt-1 text-xs text-gray-400">
            {streak.detail}
          </div>
        </div>
      </section>

      {/* Filters */}
      <section className="mb-6 rounded-2xl border bg-white p-4 shadow-sm">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-bold uppercase tracking-wide text-gray-500">
            Filter Bets
          </h2>

          {(resultFilter !== "all" ||
            timeFilter !== "all" ||
            betTypeFilter !== "all" ||
            sportFilter !== "all") && (
            <button
              onClick={() => {
                setResultFilter("all");
                setTimeFilter("all");
                setBetTypeFilter("all");
                setSportFilter("all");
              }}
              className="text-xs font-semibold text-green-600 hover:text-green-700"
            >
              Clear filters
            </button>
          )}
        </div>

        <div className="mb-4">
          <div className="mb-2 text-xs font-semibold text-gray-400">
            SPORT
          </div>
          <div className="flex gap-2 overflow-x-auto pb-1">
            {[
              ["all", "All"],
              ["nfl", "NFL"],
              ["ncaaf", "NCAAF"],
            ].map(([value, label]) => (
              <button
                key={value}
                onClick={() =>
                  setSportFilter(value as SportFilter)
                }
                className={`whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-bold transition ${
                  sportFilter === value
                    ? "bg-green-600 text-white"
                    : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Result Filter */}
        <div className="mb-4">
          <div className="mb-2 text-xs font-semibold text-gray-400">
            RESULT
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            {[
              ["all", "All"],
              ["pending", "Pending"],
              ["wins", "Wins"],
              ["losses", "Losses"],
              ["pushes", "Pushes"],
            ].map(([value, label]) => (
              <button
                key={value}
                onClick={() =>
                  setResultFilter(value as ResultFilter)
                }
                className={`whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-bold transition ${
                  resultFilter === value
                    ? "bg-gray-900 text-white"
                    : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Time Filter */}
        <div className="mb-4">
          <div className="mb-2 text-xs font-semibold text-gray-400">
            TIME
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            {[
              ["all", "All Time"],
              ["week", "This Week"],
              ["month", "This Month"],
              ["season", "This Season"],
            ].map(([value, label]) => (
              <button
                key={value}
                onClick={() =>
                  setTimeFilter(value as TimeFilter)
                }
                className={`whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-bold transition ${
                  timeFilter === value
                    ? "bg-gray-900 text-white"
                    : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Bet Type Filter */}
        <div>
          <div className="mb-2 text-xs font-semibold text-gray-400">
            BET TYPE
          </div>

          <div className="flex gap-2 overflow-x-auto pb-1">
            {[
              ["all", "All Types"],
              ["spread", "Spread"],
              ["moneyline", "Moneyline"],
              ["total", "Total"],
              ["parlay", "Parlays"],
            ].map(([value, label]) => (
              <button
                key={value}
                onClick={() =>
                  setBetTypeFilter(value as BetTypeFilter)
                }
                className={`whitespace-nowrap rounded-full px-3 py-1.5 text-xs font-bold transition ${
                  betTypeFilter === value
                    ? "bg-gray-900 text-white"
                    : "bg-gray-100 text-gray-600 hover:bg-gray-200"
                }`}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </section>

      {loading ? (
        <div className="rounded-2xl border bg-white p-10 text-center text-sm text-gray-500 shadow-sm">
          Loading your bets...
        </div>
      ) : wagers.length === 0 && parlays.length === 0 ? (
        <div className="rounded-2xl border bg-white p-10 text-center shadow-sm">
          <div className="text-lg font-bold">
            No bets yet
          </div>
          <p className="mt-1 text-sm text-gray-500">
            Your wagers will appear here once you make one. Make your first pick on the game board.
          </p>
          <Link
            href="/"
            className="mt-4 inline-block rounded-lg bg-green-600 px-4 py-2 text-sm font-bold text-white transition hover:bg-green-700"
          >
            Browse games
          </Link>
        </div>
      ) : (
        <>
          <section className="space-y-3" aria-label="Bets in placement order">
            <div className="flex items-center justify-between">
              <h2 className="text-lg font-black">Bets</h2>
              <select value={sortOption} onChange={(event) => setSortOption(event.target.value as SortOption)}
                className="rounded-lg border bg-white px-3 py-2 text-xs">
                <option value="newest">Newest</option><option value="oldest">Oldest</option>
                <option value="biggest-win">Biggest Win</option><option value="biggest-loss">Biggest Loss</option>
              </select>
            </div>
            {orderedBets.length === 0 && <p className="py-6 text-center text-gray-500">No bets match these filters.</p>}
            {orderedBets.map((bet) => {
              if (bet.kind === "parlay") {
                const parlay = bet.value;
                return <details key={parlay.id} className="rounded-2xl border border-green-100 bg-white p-4 shadow-sm"><summary className="cursor-pointer list-none"><div className="flex flex-wrap items-start justify-between gap-3"><div><span className="rounded-full bg-green-100 px-2 py-1 text-[10px] font-black uppercase text-green-800">Parlay · {parlay.legs.length} legs</span>{new Set(parlay.legs.map((leg) => leg.game_id)).size < parlay.legs.length && <span className="ml-2 rounded-full bg-amber-100 px-2 py-1 text-[10px] font-bold text-amber-800">{parlay.pricing_method === HOUSE_PAYOUT_METHOD ? "House payout" : "Legacy SGP estimate"}</span>}<p className="mt-2 text-[10px] text-gray-500">Pricing: {pricingMethodLabel(parlay.pricing_method)}</p><p className="mt-2 text-sm font-extrabold">Combined odds {parlay.combined_american_odds > 0 ? "+" : ""}{parlay.combined_american_odds}</p><p className="text-xs text-gray-500">{new Date(parlay.created_at).toLocaleString()} · {Number(parlay.stake).toFixed(2)} units staked</p></div><div className="text-right"><p className="text-sm font-black uppercase">{parlay.status}</p><p className="text-xs text-gray-500">{parlay.actual_return !== null ? `Return ${Number(parlay.actual_return).toFixed(2)} units` : `Potential return ${Number(parlay.potential_return).toFixed(2)} units`}</p><p className="text-xs text-gray-500">Potential profit {Number(parlay.potential_profit).toFixed(2)} units</p></div></div>{new Set(parlay.legs.map((leg) => leg.game_id)).size < parlay.legs.length && <p className="mt-2 text-xs text-amber-800">{parlay.pricing_method === HOUSE_PAYOUT_METHOD ? HOUSE_PAYOUT_EXPLANATION : "Historical wager: accepted under the previous independent-leg estimate; original accepted prices are preserved."}</p>}<p className="mt-2 break-words text-xs font-medium">{parlay.legs.map((leg) => leg.market === "Total" ? `${wagerMatchup(leg.game)}: ${leg.selection} ${leg.line ?? "—"} (${leg.american_odds > 0 ? "+" : ""}${leg.american_odds})` : `${leg.selection} ${leg.market === "Moneyline" ? "ML" : leg.line ?? ""}`).join(" · ")}</p></summary><div className="mt-3"><button onClick={() => void shareParlay(parlay.id)} className="rounded-lg border px-3 py-2 text-xs font-bold">{shareLinks[parlay.id] ? "Copy share link" : "Share parlay"}</button>{shareLinks[parlay.id] && <a href={shareLinks[parlay.id]} className="ml-2 break-all text-xs text-green-700">{shareLinks[parlay.id]}</a>}</div><div className="mt-3 space-y-2 border-t pt-3">{parlay.legs.map((leg) => <div key={leg.id} className="flex flex-wrap justify-between gap-2 rounded-lg bg-gray-50 p-2.5 text-xs"><div><p className="break-words font-medium">{wagerMatchup(leg.game)}</p><p className="font-bold">{leg.selection} {leg.market === "Moneyline" ? "ML" : leg.line === null ? "" : leg.market === "Spread" && leg.line > 0 ? `+${leg.line}` : leg.line} <span className="text-gray-500">{leg.american_odds > 0 ? "+" : ""}{leg.american_odds}</span></p></div><span className="font-bold uppercase">{leg.result}{leg.game?.status === "live" ? " · live" : ""}</span></div>)}</div></details>;
              }
              const wager = bet.value;

                  const normalizedResult =
                    wager.result?.toLowerCase();

                  const lock = locks.find(l => l.pick_id === wager.id);
                  const currentLock = locks.find(l => l.week_start === weekStart(new Date()));
                  const previousWager = wagers.find(w => w.id === currentLock?.pick_id);
                  const eligible = locksReady && upcoming(wager) && !!wager.game?.starts_at &&
                    weekStart(wager.game.starts_at) === weekStart(new Date()) &&
                    (!currentLock || (!!previousWager && upcoming(previousWager)));
                  const stake = lock?.stake_multiplier ?? 1;
                  const profit = wager.odds == null ? 0 : wager.odds > 0 ? stake*wager.odds/100 : wager.odds < 0 ? stake*100/Math.abs(wager.odds) : stake;
                  const isWin = normalizedResult === "win";
                  const isLoss = normalizedResult === "loss";
                  const isPush = normalizedResult === "push";

                  return (
                    <div
                      key={wager.id}
                      className={`rounded-2xl border bg-white p-4 shadow-sm ${resultClass(
                        wager.result
                      )}`}
                    >
                      <div className="flex items-start justify-between gap-4">
                        <div className="min-w-0">
                          <div className="text-base font-black">
                            {wager.pick}
                          </div>
                          {lock && <span className="mt-1 inline-block rounded bg-amber-100 px-2 py-1 text-xs font-bold text-amber-900">🔒 Lock of the Week · {stake}u</span>}

                          <div className="mt-1 text-sm font-semibold text-gray-700">
                            {gameName(wager)}
                          </div>

                          {wager.game?.sport && (
                            <span className="mt-2 inline-block rounded bg-gray-100 px-1.5 py-0.5 text-[9px] font-bold uppercase text-gray-500">
                              {wager.game.sport}
                            </span>
                          )}

                          <div className="mt-1 text-xs text-gray-400">
                            {formatDate(wager.created_at)}
                          </div>

                          {wagerDetails(wager) && (
                            <div className="mt-2 text-xs font-medium text-gray-500">
                              {wagerDetails(wager)}
                            </div>
                          )}
                        </div>

                        <div className="flex shrink-0 flex-col items-end gap-2">
                          <span
                            className={`rounded-full px-2.5 py-1 text-xs font-black ${resultBadgeClass(
                              wager.result
                            )}`}
                          >
                            {resultLabel(wager.result)}
                          </span>

                          <div
                            className={`text-lg font-black ${
                              isWin
                                ? "text-green-600"
                                : isLoss
                                ? "text-red-600"
                                : isPush
                                ? "text-gray-500"
                                : "text-gray-900"
                            }`}
                          >
                            {normalizedResult === "pending" ? `${stake.toFixed(2)}u stake` : formatUnits(wager.units)}
                          </div>
                        </div>
                      </div>
                      {normalizedResult === "pending" && <p className="mt-2 text-xs text-gray-500">Potential profit +{profit.toFixed(2)}u · Risk {stake.toFixed(2)}u</p>}
                      {eligible && !lock && <button type="button" disabled={lockBusy} onClick={() => void chooseLock(wager)} className="mt-3 w-full rounded-lg border border-amber-500 px-3 py-2 text-xs font-bold text-amber-700 disabled:opacity-50">{currentLock ? "Switch Lock to This Pick" : "Make Lock of the Week"}</button>}
                      {lock && !upcoming(wager) && <p className="mt-2 text-xs text-gray-500">Lock finalized.</p>}
                    </div>
                  );
            })}
          </section>

          {lockMessage && <p role="status" className="mt-3 text-sm font-medium">{lockMessage}</p>}
          {/* Active Sort Indicator */}
          {orderedBets.length > 1 && (
            <div className="mt-4 text-center text-xs text-gray-400">
              Sorted by {sortLabel()}
            </div>
          )}
        </>
      )}
    </main>
  );
}
