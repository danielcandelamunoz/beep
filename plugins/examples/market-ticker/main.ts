/// <reference path="../../sdk/beep.d.ts" />

interface AssetQuote {
  symbol: string;
  mark: number;
  oracle: number;
  prevDay: number;
  changePct: number;
  dayVolumeUsd: number;
  openInterestUsd: number;
  fundingAprPct: number;
}

interface Snapshot {
  btc: AssetQuote;
  hype: AssetQuote;
  updatedAt: string;
}

interface RawMeta {
  universe?: Array<{ name?: string }>;
}

interface RawAssetCtx {
  markPx?: string;
  oraclePx?: string;
  prevDayPx?: string;
  dayNtlVlm?: string;
  openInterest?: string;
  funding?: string;
}

const API_URL = "https://api.hyperliquid.xyz/info";
const REFRESH_MS = 15_000;
const STORE_KEY = "snapshot";

function loadSaved(): Snapshot | null {
  const saved = beep.store.get(STORE_KEY);
  if (saved && typeof saved === "object" && "btc" in saved && "hype" in saved) {
    return saved as Snapshot;
  }
  return null;
}

const snapshot = beep.state<Snapshot | null>(loadSaved());
const loading = beep.state<boolean>(false);
const errorText = beep.state<string | null>(null);
const autoRefresh = beep.state<boolean>(true);

let cancelTimer: (() => void) | null = null;

function scheduleNext() {
  if (cancelTimer) {
    cancelTimer();
    cancelTimer = null;
  }
  if (autoRefresh.get()) {
    cancelTimer = beep.after(REFRESH_MS, () => {
      cancelTimer = null;
      void refresh();
    });
  }
}

function parseQuote(symbol: string, raw: RawAssetCtx): AssetQuote {
  const mark = Number(raw.markPx ?? 0);
  const oracle = Number(raw.oraclePx ?? mark);
  const prevDay = Number(raw.prevDayPx ?? mark);
  const changePct = prevDay > 0 ? ((mark - prevDay) / prevDay) * 100 : 0;
  const dayVolumeUsd = Number(raw.dayNtlVlm ?? 0);
  const openInterestUsd = Number(raw.openInterest ?? 0) * mark;
  const fundingAprPct = Number(raw.funding ?? 0) * 24 * 365 * 100;
  return { symbol, mark, oracle, prevDay, changePct, dayVolumeUsd, openInterestUsd, fundingAprPct };
}

function utcClock(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} UTC`;
}

async function refresh() {
  if (loading.get()) return;
  loading.set(true);
  errorText.set(null);

  try {
    const res = await beep.fetch(API_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "metaAndAssetCtxs" }),
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const payload = res.json();
    if (!Array.isArray(payload) || payload.length < 2) {
      throw new Error("Unexpected Hyperliquid response");
    }
    const meta = payload[0] as RawMeta;
    const ctxs = payload[1] as RawAssetCtx[];
    const universe = meta.universe ?? [];

    const find = (sym: string): AssetQuote => {
      const idx = universe.findIndex((u) => u.name === sym);
      if (idx < 0 || !ctxs[idx]) {
        throw new Error(`${sym} not found in Hyperliquid universe`);
      }
      return parseQuote(sym, ctxs[idx]);
    };

    const next: Snapshot = {
      btc: find("BTC"),
      hype: find("HYPE"),
      updatedAt: utcClock(),
    };
    snapshot.set(next);
    beep.store.set(STORE_KEY, next);
  } catch (err) {
    errorText.set(err instanceof Error ? err.message : String(err));
  } finally {
    loading.set(false);
    scheduleNext();
  }
}

function fmtInt(value: number): string {
  return Math.round(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function fmtPrice(value: number, decimals: number): string {
  const fixed = value.toFixed(decimals);
  const parts = fixed.split(".");
  parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `$${parts.join(".")}`;
}

function fmtCompactUsd(value: number): string {
  if (value >= 1e9) return `$${(value / 1e9).toFixed(2)}B`;
  if (value >= 1e6) return `$${(value / 1e6).toFixed(1)}M`;
  if (value >= 1e3) return `$${(value / 1e3).toFixed(1)}K`;
  return `$${value.toFixed(0)}`;
}

function fmtPct(value: number): string {
  const sign = value >= 0 ? "+" : "";
  return `${sign}${value.toFixed(2)}%`;
}

function toneFor(value: number): string {
  if (value > 0.005) return "ok";
  if (value < -0.005) return "err";
  return "neutral";
}

function esc(text: string): string {
  return JSON.stringify(text);
}

function render(): string {
  const data = snapshot.get();
  const busy = loading.get();
  const err = errorText.get();
  const auto = autoRefresh.get();

  const subtitleParts = ["Hyperliquid perps"];
  if (data) subtitleParts.push(`updated ${data.updatedAt}`);
  if (busy) subtitleParts.push("refreshing");
  subtitleParts.push(auto ? "auto 15s" : "paused");

  const children: string[] = ["head"];
  const lines: string[] = [
    `head = Heading("BTC & HYPE", ${esc(subtitleParts.join(" · "))})`,
  ];

  if (err) {
    children.push("errBox");
    lines.push(`errBox = Callout("err", ${esc(err)}, "Fetch error")`);
  }

  if (data) {
    const { btc, hype } = data;
    const ratio = hype.mark > 0 ? btc.mark / hype.mark : 0;

    children.push("cards", "tbl");
    lines.push(
      "cards = Grid([btcCard, hypeCard, ratioCard], 3)",
      `btcCard = Stat("BTC / USD", ${esc(fmtPrice(btc.mark, 2))}, ${esc(`${fmtPct(btc.changePct)} 24h`)}, ${esc(toneFor(btc.changePct))})`,
      `hypeCard = Stat("HYPE / USD", ${esc(fmtPrice(hype.mark, 3))}, ${esc(`${fmtPct(hype.changePct)} 24h`)}, ${esc(toneFor(hype.changePct))})`,
      `ratioCard = Stat("BTC / HYPE", ${esc(`${fmtInt(ratio)} HYPE`)}, "1 BTC in HYPE", "accent")`,
      `tbl = Table(["Asset", "Mark", "Oracle", "24h", "24h Vol", "Open Int", "Funding APR"], [${[
        [
          "BTC",
          fmtPrice(btc.mark, 2),
          fmtPrice(btc.oracle, 2),
          fmtPct(btc.changePct),
          fmtCompactUsd(btc.dayVolumeUsd),
          fmtCompactUsd(btc.openInterestUsd),
          fmtPct(btc.fundingAprPct),
        ],
        [
          "HYPE",
          fmtPrice(hype.mark, 3),
          fmtPrice(hype.oracle, 3),
          fmtPct(hype.changePct),
          fmtCompactUsd(hype.dayVolumeUsd),
          fmtCompactUsd(hype.openInterestUsd),
          fmtPct(hype.fundingAprPct),
        ],
      ]
        .map((row) => `[${row.map(esc).join(", ")}]`)
        .join(", ")}])`,
    );
  } else if (!err) {
    children.push("waiting");
    lines.push('waiting = Callout("info", "Fetching live BTC and HYPE quotes from api.hyperliquid.xyz...", "Loading")');
  }

  children.push("acts");
  lines.push(
    "acts = Actions([refreshBtn, autoBtn])",
    `refreshBtn = Button(${esc(busy ? "Refreshing..." : "Refresh now")}, @ToAssistant("refresh"), "primary")`,
    `autoBtn = Button(${esc(auto ? "Pause auto-refresh" : "Resume auto-refresh")}, @ToAssistant("toggle-auto"), "secondary")`,
  );

  return [`root = Stack([${children.join(", ")}])`, ...lines].join("\n");
}

function handleAction(text: string) {
  if (text === "refresh") {
    void refresh();
  } else if (text === "toggle-auto") {
    autoRefresh.set(!autoRefresh.get());
    scheduleNext();
  }
}

beep.place({ slot: "view" }, ({ view }) => {
  if (view !== "prices") return null;
  return beep.openui(render(), { onAction: handleAction });
});

void refresh();
