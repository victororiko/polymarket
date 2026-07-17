"use client";

import {
  Activity,
  AlertOctagon,
  BarChart3,
  Bell,
  BrainCircuit,
  BriefcaseBusiness,
  Check,
  ChevronDown,
  CircleDollarSign,
  ClipboardCheck,
  Database,
  Download,
  ExternalLink,
  Gauge,
  LayoutDashboard,
  Lightbulb,
  LoaderCircle,
  Menu,
  Pause,
  Play,
  Radar,
  RefreshCw,
  RotateCcw,
  Save,
  Search,
  Server,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Target,
  TrendingDown,
  TrendingUp,
  Wifi,
  X,
} from "lucide-react";
import { startTransition, useDeferredValue, useEffect, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import type { StrategyConfig } from "@/domain/config";
import type { DashboardData } from "@/lib/dashboard";

type View = "overview" | "markets" | "opportunities" | "approvals" | "trades" | "intelligence" | "calibration" | "operations" | "configuration" | "activity";
type EngineAction = "start" | "pause" | "stop" | "kill" | "reset_kill" | "run_once";
type ConnectionTarget = "database" | "ai" | "polymarket";

const navigation: Array<{ id: View; label: string; icon: typeof Activity }> = [
  { id: "overview", label: "Overview", icon: LayoutDashboard },
  { id: "markets", label: "Market radar", icon: Radar },
  { id: "opportunities", label: "Opportunities", icon: Lightbulb },
  { id: "approvals", label: "Approvals", icon: ClipboardCheck },
  { id: "trades", label: "Trades & P&L", icon: BriefcaseBusiness },
  { id: "intelligence", label: "AI intelligence", icon: BrainCircuit },
  { id: "calibration", label: "Calibration", icon: Target },
  { id: "operations", label: "Operations", icon: Bell },
  { id: "configuration", label: "Configuration", icon: SlidersHorizontal },
  { id: "activity", label: "Activity log", icon: Activity },
];

const sectionDescriptions: Record<keyof StrategyConfig, string> = {
  execution: "Venue mode, approval workflow, strategy mix, order behavior, and the simulated account.",
  sizing: "Fixed, equity-relative, or fractional Kelly sizing with hard monetary bounds.",
  risk: "Independent portfolio, scenario, and factor constraints applied after analysis and before every order.",
  exits: "Profit, loss, trailing, age, confidence, and resolution-proximity closes.",
  signals: "Resolution horizon, evidence quality, and market microstructure requirements for candidate approval.",
  analysis: "GLM model behavior, resilience, dedup, cited search horizon, evidence weighting, and throughput.",
  settlement: "Resolution settlement, redemption, and time-to-resolution accounting.",
  alerts: "Operational alerting thresholds for heartbeat, failures, collateral, and approvals.",
  promotion: "Objective paper-to-live promotion gates based on calibration and realized edge.",
  reconciliation: "Authoritative live account reconciliation and orphan handling.",
  scheduler: "Scan cadence, universe breadth, refresh interval, and operating schedule.",
  safety: "Fail-closed checks for location, stale inputs, liveness, rules, and order size.",
};

const selectOptions: Record<string, Array<{ label: string; value: string }>> = {
  mode: [{ label: "Paper", value: "paper" }, { label: "Live", value: "live" }],
  approvalMode: [{ label: "Fully autonomous", value: "autonomous" }, { label: "Require approval", value: "require_approval" }],
  strategyMode: [{ label: "Single direction", value: "single" }, { label: "Complete-set arbitrage", value: "arbitrage" }, { label: "Both", value: "both" }],
  resolutionHorizon: [
    { label: "1 hour", value: "1h" },
    { label: "3 hours", value: "3h" },
    { label: "6 hours", value: "6h" },
    { label: "12 hours", value: "12h" },
    { label: "24 hours", value: "24h" },
    { label: "2 days", value: "2d" },
    { label: "7 days", value: "7d" },
    { label: "30 days", value: "30d" },
    { label: "60 days", value: "60d" },
    { label: "90 days", value: "90d" },
    { label: "Custom (min/max)", value: "custom" },
  ],
  orderType: ["FAK", "FOK", "GTC", "GTD"].map((value) => ({ label: value, value })),
  partialFillPolicy: [{ label: "Accept", value: "accept" }, { label: "Cancel remainder", value: "cancel_remainder" }, { label: "All or none", value: "all_or_none" }],
  method: [{ label: "Fixed amount", value: "fixed" }, { label: "Percent of equity", value: "percent_equity" }, { label: "Fractional Kelly", value: "kelly_fractional" }],
  reasoningEffort: ["low", "medium", "high", "max"].map((value) => ({ label: value[0].toUpperCase() + value.slice(1), value })),
  model: ["glm-5.2", "glm-5.1", "glm-5"].map((value) => ({ label: value.toUpperCase(), value })),
};

function money(value: number, compactNotation = false) {
  return new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    notation: compactNotation ? "compact" : "standard",
    maximumFractionDigits: compactNotation ? 1 : 2,
  }).format(value || 0);
}

function percent(value: number, digits = 1) {
  return `${((value || 0) * 100).toFixed(digits)}%`;
}

function compact(value: number) {
  return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value || 0);
}

function relativeTime(value: string | null) {
  if (!value) return "Never";
  const seconds = Math.max(0, Math.floor((Date.now() - new Date(value).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return `${Math.floor(seconds / 86400)}d ago`;
}

function shortDate(value: string | null) {
  if (!value) return "-";
  return new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(new Date(value));
}

function labelize(value: string) {
  return value.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replaceAll("Pct", "%").replace(/^./, (letter) => letter.toUpperCase());
}

function confidenceTone(value: number) {
  if (value >= 0.75) return "positive";
  if (value >= 0.6) return "warning";
  return "muted";
}

function pnlClass(value: number) {
  return value > 0 ? "positive-text" : value < 0 ? "negative-text" : "muted-text";
}

function isPercentageKey(key: string) {
  return /(Pct|Weight|Threshold|Fraction|confidence)/i.test(key);
}

function isMoneyKey(key: string) {
  return /(Amount|Balance|Notional|Exposure|LossLimit|ApprovalAbove|Liquidity|Volume)/i.test(key);
}

async function requestDashboard(): Promise<DashboardData> {
  const response = await fetch("/api/dashboard", { cache: "no-store" });
  const body = (await response.json()) as DashboardData & { error?: string };
  if (!response.ok) throw new Error(body.error ?? "Dashboard request failed.");
  return body;
}

function EmptyState({ title, copy }: { title: string; copy: string }) {
  return <div className="empty-state"><Radar size={24} /><strong>{title}</strong><span>{copy}</span></div>;
}

function StatusPill({ label, tone = "neutral" }: { label: string; tone?: "positive" | "warning" | "negative" | "neutral" }) {
  return <span className={`status-pill status-${tone}`}><i />{label.replaceAll("_", " ")}</span>;
}

function Metric({ label, value, change, icon: Icon, tone = "green" }: { label: string; value: string; change?: string; icon: typeof Activity; tone?: string }) {
  return <article className={`metric metric-${tone} reveal`}><div className="metric-head"><span>{label}</span><Icon size={16} /></div><strong>{value}</strong>{change && <small>{change}</small>}</article>;
}

function RiskMeter({ label, value, maximum, format = "number" }: { label: string; value: number; maximum: number; format?: "number" | "money" }) {
  const ratio = maximum > 0 ? Math.min(1, value / maximum) : 0;
  return <div className="risk-meter"><div><span>{label}</span><strong>{format === "money" ? `${money(value)} / ${money(maximum)}` : `${value} / ${maximum}`}</strong></div><div className="meter-track"><i className={ratio > 0.8 ? "danger" : ratio > 0.55 ? "warn" : "safe"} style={{ width: `${ratio * 100}%` }} /></div></div>;
}

function EngineControls({ data, busy, onAction }: { data: DashboardData; busy: string | null; onAction: (action: EngineAction) => void }) {
  const running = data.engine.desiredStatus === "running";
  return <div className="engine-controls">
    <button className="icon-button" title="Run one scan now" onClick={() => onAction("run_once")} disabled={Boolean(busy)}>{busy === "run_once" ? <LoaderCircle className="spin" size={17} /> : <RefreshCw size={17} />}</button>
    {running ? <button className="command-button secondary" onClick={() => onAction("pause")} disabled={Boolean(busy)}><Pause size={15} /> Pause</button> : <button className="command-button primary" onClick={() => onAction("start")} disabled={Boolean(busy)}><Play size={15} /> Start engine</button>}
    <button className="icon-button" title="Stop engine" onClick={() => onAction("stop")} disabled={Boolean(busy)}><Square size={15} /></button>
    <button className="icon-button danger" title="Emergency stop and cancel orders" onClick={() => onAction("kill")} disabled={Boolean(busy)}><ShieldAlert size={17} /></button>
  </div>;
}

function OpportunityTable({ rows }: { rows: DashboardData["opportunities"] }) {
  if (!rows.length) return <EmptyState title="No opportunities scored yet" copy="Run a scan to populate evidence-backed candidates and rejection reasons." />;
  return <div className="table-wrap"><table><thead><tr><th>Market</th><th>Strategy</th><th>Direction</th><th>Confidence</th><th>Net edge</th><th>Ann. return</th><th>Horizon</th><th>Size</th><th>Status</th><th>Detected</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td className="wide-cell"><strong>{row.market}</strong><small>{row.category}{row.riskReasons?.length ? ` · ${row.riskReasons[0]}` : ""}</small></td><td><span className="strategy-label">{row.strategy}</span>{row.executionMode === "require_approval" && <small className="mono"> approval</small>}</td><td>{row.outcome}</td><td><span className={`confidence ${confidenceTone(row.confidence)}`}>{percent(row.confidence, 0)}</span></td><td className="positive-text">{percent(row.edge, 2)}</td><td>{row.annualizedEdge === null || row.annualizedEdge === undefined ? "-" : percent(row.annualizedEdge, 0)}</td><td>{row.horizonBucket ?? "-"}</td><td>{money(row.amount)}</td><td><StatusPill label={row.status} tone={row.status === "executed" ? "positive" : row.status === "rejected" ? "negative" : row.status === "pending_approval" ? "warning" : "warning"} /></td><td>{relativeTime(row.createdAt)}</td></tr>)}</tbody></table></div>;
}

function Overview({ data }: { data: DashboardData }) {
  const chartData = data.equitySeries.length ? data.equitySeries : [{ time: data.generatedAt, equity: data.kpis.equity, realized: data.kpis.realizedPnl, unrealized: data.kpis.unrealizedPnl }];
  return <div className="view-stack">
    <section className="metric-grid">
      <Metric label="Portfolio equity" value={money(data.kpis.equity)} change={`${money(data.kpis.todayPnl)} today`} icon={CircleDollarSign} tone="ink" />
      <Metric label="Cumulative P&L" value={money(data.kpis.realizedPnl)} change={`${money(data.kpis.monthPnl)} this month`} icon={data.kpis.realizedPnl >= 0 ? TrendingUp : TrendingDown} tone={data.kpis.realizedPnl >= 0 ? "green" : "red"} />
      <Metric label="Win rate" value={percent(data.kpis.winRate)} change={`${data.kpis.totalTrades} trade episodes`} icon={BarChart3} tone="blue" />
      <Metric label="Profit factor" value={data.kpis.profitFactor.toFixed(2)} change={`${money(data.kpis.totalFees)} total fees`} icon={Gauge} tone="amber" />
      <Metric label="Open exposure" value={money(data.kpis.currentExposure)} change={`${data.kpis.openPositions} active positions`} icon={BriefcaseBusiness} tone="coral" />
      <Metric label="Average confidence" value={percent(data.kpis.averageConfidence)} change={`Threshold ${percent(data.config.signals.confidenceThreshold)}`} icon={BrainCircuit} tone="violet" />
    </section>
    <section className="overview-grid">
      <article className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">PERFORMANCE</span><h2>Equity curve</h2></div><span className={`delta ${pnlClass(data.kpis.todayPnl)}`}>{data.kpis.todayPnl >= 0 ? "+" : ""}{money(data.kpis.todayPnl)} today</span></div><div className="chart-frame"><ResponsiveContainer width="100%" height="100%"><AreaChart data={chartData} margin={{ top: 10, right: 6, left: 0, bottom: 0 }}><defs><linearGradient id="equityFill" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#199866" stopOpacity={0.28} /><stop offset="100%" stopColor="#199866" stopOpacity={0.02} /></linearGradient></defs><CartesianGrid stroke="#e2e6df" vertical={false} /><XAxis dataKey="time" tickFormatter={(value) => new Date(value).toLocaleDateString("en-US", { month: "short", day: "numeric" })} axisLine={false} tickLine={false} tick={{ fill: "#788078", fontSize: 11 }} minTickGap={32} /><YAxis tickFormatter={(value) => `$${compact(value)}`} axisLine={false} tickLine={false} tick={{ fill: "#788078", fontSize: 11 }} width={56} /><Tooltip /><Area type="monotone" dataKey="equity" name="Equity" stroke="#167a54" strokeWidth={2.4} fill="url(#equityFill)" dot={false} activeDot={{ r: 4, fill: "#167a54" }} /></AreaChart></ResponsiveContainer></div></article>
      <article className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">GUARDRAILS</span><h2>Risk utilization</h2></div><ShieldAlert size={18} /></div><div className="risk-list"><RiskMeter label="Trades today" value={data.risk.tradesToday} maximum={data.risk.maxTradesPerDay} /><RiskMeter label="Daily notional" value={data.risk.dailyNotional} maximum={data.risk.maxDailyNotional} format="money" /><RiskMeter label="Total exposure" value={data.risk.exposure} maximum={data.risk.maxExposure} format="money" /><RiskMeter label="Loss budget used" value={data.risk.dailyLossUsed} maximum={data.risk.dailyLossLimit} format="money" /></div><div className="risk-foot"><span>Maximum drawdown</span><strong>{percent(data.kpis.maxDrawdown)}</strong></div></article>
    </section>
    <section className="overview-grid lower-grid">
      <article className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">30 DAYS</span><h2>Daily realized P&L</h2></div></div><div className="mini-chart-frame"><ResponsiveContainer width="100%" height="100%"><BarChart data={data.dailyPnl} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}><CartesianGrid stroke="#e2e6df" vertical={false} /><XAxis dataKey="date" tickFormatter={(value) => new Date(`${value}T00:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric" })} axisLine={false} tickLine={false} tick={{ fill: "#788078", fontSize: 10 }} minTickGap={28} /><YAxis tickFormatter={(value) => `$${compact(value)}`} axisLine={false} tickLine={false} tick={{ fill: "#788078", fontSize: 10 }} width={48} /><Tooltip /><Bar dataKey="pnl" name="P&L" radius={[2, 2, 0, 0]}>{data.dailyPnl.map((entry) => <Cell key={entry.date} fill={entry.pnl >= 0 ? "#239c6b" : "#df6551"} />)}</Bar></BarChart></ResponsiveContainer></div></article>
      <article className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">LIVE BOOK</span><h2>Open positions</h2></div><span className="panel-count">{data.positions.length}</span></div>{data.positions.length ? <div className="position-list">{data.positions.slice(0, 5).map((position) => <div className="position-row" key={position.id}><span className={`outcome-mark ${position.outcome.toLowerCase()}`}>{position.outcome.slice(0, 1)}</span><div><strong>{position.market}</strong><small>{position.strategy} · {position.quantity.toFixed(2)} shares @ {position.entryPrice.toFixed(3)}</small></div><span className={pnlClass(position.unrealizedPnl)}>{position.unrealizedPnl >= 0 ? "+" : ""}{money(position.unrealizedPnl)}</span></div>)}</div> : <EmptyState title="No open positions" copy="Approved opportunities will appear here after execution." />}</article>
    </section>
    <section className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">DECISION PIPELINE</span><h2>Latest opportunities</h2></div><span className="panel-count">{data.opportunities.length}</span></div><OpportunityTable rows={data.opportunities.slice(0, 8)} /></section>
  </div>;
}

function MarketsView({ data, search }: { data: DashboardData; search: string }) {
  const query = useDeferredValue(search.toLowerCase());
  const rows = data.markets.filter((market) => `${market.question} ${market.category}`.toLowerCase().includes(query));
  return <section className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">DISCOVERY UNIVERSE</span><h2>Tradable markets</h2></div><span className="panel-count">{rows.length}</span></div>{rows.length ? <div className="table-wrap"><table><thead><tr><th>Market</th><th>Category</th><th>Outcomes</th><th>Liquidity</th><th>24h volume</th><th>Fees</th><th>Resolution</th><th>Synced</th></tr></thead><tbody>{rows.map((row) => <tr key={row.conditionId}><td className="market-title"><strong>{row.question}</strong><small className="mono">{row.conditionId.slice(0, 12)}...</small></td><td><span className="category-chip">{row.category}</span></td><td>{row.outcomes.join(" / ")}</td><td>{money(row.liquidity, true)}</td><td>{money(row.volume24h, true)}</td><td>{row.feesEnabled ? <StatusPill label="Enabled" tone="warning" /> : <StatusPill label="Free" tone="positive" />}</td><td>{row.endDate ? shortDate(row.endDate) : "Open"}</td><td>{relativeTime(row.lastSyncedAt)}</td></tr>)}</tbody></table></div> : <EmptyState title="No matching markets" copy="Adjust the search or run a fresh scan." />}</section>;
}

function OpportunitiesView({ data, search }: { data: DashboardData; search: string }) {
  const query = useDeferredValue(search.toLowerCase());
  const rows = data.opportunities.filter((item) => `${item.market} ${item.category} ${item.status}`.toLowerCase().includes(query));
  return <div className="view-stack"><section className="opportunity-summary">{(["executed", "pending_approval", "approved", "rejected", "new"] as const).map((status) => <div key={status}><span>{status.replace("_", " ")}</span><strong>{data.opportunities.filter((item) => item.status === status).length}</strong></div>)}</section><section className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">SCORING LEDGER</span><h2>Opportunity decisions</h2></div><span className="panel-count">{rows.length}</span></div><OpportunityTable rows={rows} /></section></div>;
}

function PositionsPanel({ rows }: { rows: DashboardData["positions"] }) {
  return <section className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">LIVE BOOK</span><h2>Open positions</h2></div><span className="panel-count">{rows.length}</span></div>{rows.length ? <div className="table-wrap"><table><thead><tr><th>Market</th><th>Outcome</th><th>Qty</th><th>Entry</th><th>Mark</th><th>Target / Stop</th><th>Unrealized</th><th>Resolves</th><th>Settlement</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td className="wide-cell"><strong>{row.market}</strong><small>{row.strategy} · {row.category}</small></td><td><span className={`outcome-text ${row.outcome.toLowerCase()}`}>{row.outcome}</span></td><td>{row.quantity.toFixed(2)}</td><td className="mono">{row.entryPrice.toFixed(3)}</td><td className="mono">{row.currentBid === null || row.currentBid === undefined ? "-" : row.currentBid.toFixed(3)}</td><td className="mono">{row.targetPrice ? row.targetPrice.toFixed(3) : "-"} / {row.stopLossPrice ? row.stopLossPrice.toFixed(3) : "-"}</td><td className={pnlClass(row.unrealizedPnl)}>{row.unrealizedPnl >= 0 ? "+" : ""}{money(row.unrealizedPnl)}</td><td>{row.resolvesAt ? shortDate(row.resolvesAt) : "-"}{row.capitalDurationDays ? <small className="mono"> {row.capitalDurationDays.toFixed(1)}d</small> : null}</td><td><StatusPill label={row.settlementStatus} tone={row.settlementStatus === "trading" ? "neutral" : row.settlementStatus === "redeemed" ? "positive" : "warning"} /></td></tr>)}</tbody></table></div> : <EmptyState title="No open positions" copy="Approved opportunities appear here after execution with live marks, targets, and settlement state." />}</section>;
}

function TradesView({ data, search }: { data: DashboardData; search: string }) {
  const query = useDeferredValue(search.toLowerCase());
  const rows = data.trades.filter((item) => `${item.market} ${item.category} ${item.outcome}`.toLowerCase().includes(query));
  return <div className="view-stack"><section className="metric-grid compact-metrics"><Metric label="Realized P&L" value={money(data.kpis.realizedPnl)} icon={TrendingUp} tone={data.kpis.realizedPnl >= 0 ? "green" : "red"} /><Metric label="Today" value={money(data.kpis.todayPnl)} icon={Activity} tone={data.kpis.todayPnl >= 0 ? "blue" : "red"} /><Metric label="This month" value={money(data.kpis.monthPnl)} icon={BarChart3} tone={data.kpis.monthPnl >= 0 ? "amber" : "red"} /><Metric label="Trading fees" value={money(data.kpis.totalFees)} icon={CircleDollarSign} tone="coral" /></section><PositionsPanel rows={data.positions} /><section className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">AUDITED EXECUTIONS</span><h2>Trade ledger</h2></div><a className="command-button secondary" href="/api/export/trades"><Download size={15} /> Export CSV</a></div>{rows.length ? <div className="table-wrap"><table><thead><tr><th>Market</th><th>Outcome</th><th>Strategy</th><th>Entry / exit</th><th>Quantity</th><th>Net P&L</th><th>Fees</th><th>Status</th><th>Opened</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td className="wide-cell"><strong>{row.market}</strong><small>{row.category}</small></td><td><span className={`outcome-text ${row.outcome.toLowerCase()}`}>{row.outcome}</span></td><td>{row.strategy}</td><td className="mono">{row.entryPrice.toFixed(3)} / {row.exitPrice?.toFixed(3) ?? "-"}</td><td>{row.quantity.toFixed(3)}</td><td className={pnlClass(row.realizedPnl)}>{row.realizedPnl >= 0 ? "+" : ""}{money(row.realizedPnl)}</td><td>{money(row.fees)}</td><td><StatusPill label={row.status} tone={row.status === "closed" ? "neutral" : row.status === "failed" ? "negative" : "positive"} /></td><td>{shortDate(row.openedAt)}</td></tr>)}</tbody></table></div> : <EmptyState title="No trades recorded" copy="The complete order and fill ledger will appear here." />}</section></div>;
}

function IntelligenceView({ data }: { data: DashboardData }) {
  const decisionCounts = ["buy_yes", "buy_no", "hold", "exit"].map((decision, index) => ({ name: decision.replace("buy_", "").toUpperCase(), value: data.analyses.filter((analysis) => analysis.decision === decision).length, color: ["#239c6b", "#367bc4", "#b4a25a", "#df6551"][index] }));
  return <div className="view-stack"><section className="intelligence-head"><article className="panel model-panel"><div className="model-symbol"><Sparkles size={23} /></div><div><span className="eyebrow">ACTIVE MODEL</span><h2>{data.config.analysis.model.toUpperCase()}</h2><p>{data.config.analysis.reasoningEffort} reasoning · JSON validation · cited web search</p></div><StatusPill label={data.capabilities.ai ? "Connected" : "Missing key"} tone={data.capabilities.ai ? "positive" : "negative"} /></article><article className="panel decision-chart"><div><span className="eyebrow">DECISION MIX</span><h2>{data.analyses.length} analyses</h2></div><div className="donut-wrap"><ResponsiveContainer width="100%" height="100%"><PieChart><Pie data={decisionCounts} dataKey="value" nameKey="name" innerRadius={36} outerRadius={54} paddingAngle={3}>{decisionCounts.map((entry) => <Cell key={entry.name} fill={entry.color} />)}</Pie><Tooltip /></PieChart></ResponsiveContainer></div></article></section><section className="analysis-grid">{data.analyses.length ? data.analyses.map((analysis) => <article className="analysis-item reveal" key={analysis.id}><div className="analysis-top"><div><span className="category-chip">{analysis.category}</span><h3>{analysis.market}</h3></div><span className={`confidence large ${confidenceTone(analysis.confidence)}`}>{percent(analysis.confidence, 0)}</span></div><div className="analysis-numbers"><div><span>Decision</span><strong>{analysis.decision.replace("_", " ")}</strong></div><div><span>Fair probability</span><strong>{analysis.fairProbability === null ? "-" : percent(analysis.fairProbability)}</strong></div><div><span>Market</span><strong>{analysis.marketProbability === null ? "-" : percent(analysis.marketProbability)}</strong></div><div><span>Edge</span><strong className={pnlClass(analysis.edge ?? 0)}>{analysis.edge === null ? "-" : percent(analysis.edge, 2)}</strong></div></div><p>{analysis.rationale}</p><div className="evidence-lists"><div><span>CATALYSTS</span>{analysis.catalysts.slice(0, 3).map((item) => <small key={item}><Check size={11} />{item}</small>)}</div><div><span>RISKS</span>{analysis.risks.slice(0, 3).map((item) => <small key={item}><AlertOctagon size={11} />{item}</small>)}</div></div><div className="analysis-foot"><span>{analysis.model} · {analysis.latencyMs ?? 0}ms · {relativeTime(analysis.createdAt)}</span><div>{analysis.sources.slice(0, 4).map((source, index) => <a href={source} target="_blank" rel="noreferrer" title={source} key={source}>S{index + 1}<ExternalLink size={10} /></a>)}</div></div></article>) : <div className="panel"><EmptyState title="No AI analyses yet" copy="A market scan will combine rules, prices, cited news, and sentiment into calibrated decisions." /></div>}</section></div>;
}

function ActivityView({ data }: { data: DashboardData }) {
  return <section className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">IMMUTABLE OPERATIONS TRAIL</span><h2>Engine activity</h2></div><span className="panel-count">{data.activity.length}</span></div>{data.activity.length ? <div className="timeline">{data.activity.map((event) => <div className={`timeline-item level-${event.level}`} key={event.id}><i /><div><div><strong>{event.eventType.replaceAll(".", " / ")}</strong><time>{shortDate(event.createdAt)}</time></div><p>{event.message}</p>{event.entityId && <small className="mono">{event.entityType}: {event.entityId}</small>}</div></div>)}</div> : <EmptyState title="No activity recorded" copy="Worker lifecycle, analyses, risk decisions, and trades are written here." />}</section>;
}

function ApprovalsView({ data, busy, onApproval }: { data: DashboardData; busy: string | null; onApproval: (id: string, action: "approve" | "reject") => void }) {
  const rows = data.approvals;
  return <div className="view-stack">
    <section className="approval-banner"><ClipboardCheck size={18} /><div><strong>{data.engine.approvalMode === "require_approval" ? "Approval required before every entry" : "Autonomous execution"}</strong><p>{data.engine.approvalMode === "require_approval" ? "Each candidate below passed every deterministic risk check and awaits one approval. Execution re-quotes and re-checks risk before submitting." : "The engine is fully autonomous; switch execution to \"Require approval\" in Configuration to gate entries here."}</p></div></section>
    <section className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">PENDING DECISIONS</span><h2>Approval queue</h2></div><span className="panel-count">{rows.length}</span></div>{rows.length ? <div className="table-wrap"><table><thead><tr><th>Market</th><th>Direction</th><th>Confidence</th><th>Net edge</th><th>Ann. return</th><th>Horizon</th><th>Size</th><th>Resolves</th><th>Actions</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td className="wide-cell"><strong>{row.market}</strong><small>{row.category} · {row.strategy}</small></td><td>{row.outcome}</td><td><span className={`confidence ${confidenceTone(row.confidence)}`}>{percent(row.confidence, 0)}</span></td><td className="positive-text">{percent(row.edge, 2)}</td><td>{row.annualizedEdge === null || row.annualizedEdge === undefined ? "-" : percent(row.annualizedEdge, 0)}</td><td>{row.horizonBucket ?? "-"}</td><td>{money(row.amount)}</td><td>{row.resolvesAt ? shortDate(row.resolvesAt) : "-"}</td><td><div className="row-actions"><button className="command-button primary small" disabled={Boolean(busy)} onClick={() => onApproval(row.id, "approve")}><Check size={13} /> Approve</button><button className="command-button secondary small" disabled={Boolean(busy)} onClick={() => onApproval(row.id, "reject")}><X size={13} /> Reject</button></div></td></tr>)}</tbody></table></div> : <EmptyState title="No trades awaiting approval" copy="When execution requires approval, qualified candidates queue here for a single approval." />}</section>
  </div>;
}

function CalibrationView({ data }: { data: DashboardData }) {
  const cal = data.calibration;
  const reliability = cal.reliability.map((bin) => ({ bucket: bin.bucket, predicted: bin.predicted, realized: bin.realized, count: bin.count }));
  return <div className="view-stack">
    <section className="metric-grid compact-metrics">
      <Metric label="Resolved sample" value={String(cal.sample)} icon={Target} tone="ink" />
      <Metric label="Brier score" value={cal.brierScore.toFixed(4)} change="Lower is better" icon={Gauge} tone={cal.brierScore <= 0.25 ? "green" : "amber"} />
      <Metric label="Log loss" value={cal.logLoss.toFixed(4)} icon={BarChart3} tone="blue" />
      <Metric label="Skill vs market" value={cal.skillVsMarket.toFixed(4)} change={cal.skillVsMarket >= 0 ? "Beating implied" : "Below market"} icon={cal.skillVsMarket >= 0 ? TrendingUp : TrendingDown} tone={cal.skillVsMarket >= 0 ? "green" : "red"} />
    </section>
    <section className="overview-grid">
      <article className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">RELIABILITY</span><h2>Predicted vs realized</h2></div></div>{reliability.length ? <div className="chart-frame"><ResponsiveContainer width="100%" height="100%"><BarChart data={reliability} margin={{ top: 8, right: 6, left: 0, bottom: 0 }}><CartesianGrid stroke="#e2e6df" vertical={false} /><XAxis dataKey="bucket" axisLine={false} tickLine={false} tick={{ fill: "#788078", fontSize: 10 }} /><YAxis domain={[0, 1]} tickFormatter={(value) => `${Math.round(value * 100)}%`} axisLine={false} tickLine={false} tick={{ fill: "#788078", fontSize: 10 }} width={44} /><Tooltip /><Bar dataKey="predicted" name="Predicted" fill="#367bc4" radius={[2, 2, 0, 0]} /><Bar dataKey="realized" name="Realized" fill="#239c6b" radius={[2, 2, 0, 0]} /></BarChart></ResponsiveContainer></div> : <EmptyState title="No resolved predictions yet" copy="Calibration appears once binary markets you analyzed have resolved." />}</article>
      <article className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">GO / NO-GO</span><h2>Live promotion gates</h2></div><StatusPill label={data.promotion.ready ? "Ready" : "Not ready"} tone={data.promotion.ready ? "positive" : "warning"} /></div><div className="gate-list">{data.promotion.gates.map((gate) => <div className="gate-row" key={gate.name}><span className={`gate-mark ${gate.passed ? "ok" : "fail"}`}>{gate.passed ? <Check size={13} /> : <X size={13} />}</span><div><strong>{gate.name}</strong><small>{gate.detail}</small></div></div>)}</div></article>
    </section>
    {cal.byCategory.length > 0 && <section className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">BY CATEGORY</span><h2>Calibration breakdown</h2></div></div><div className="table-wrap"><table><thead><tr><th>Category</th><th>Sample</th><th>Brier</th></tr></thead><tbody>{cal.byCategory.map((row) => <tr key={row.category}><td>{row.category}</td><td>{row.sample}</td><td>{row.brierScore.toFixed(4)}</td></tr>)}</tbody></table></div></section>}
  </div>;
}

function OperationsView({ data, busy, onAlert }: { data: DashboardData; busy: string | null; onAlert: (id: string) => void }) {
  const openAlerts = data.alerts.filter((alert) => alert.status === "open");
  return <div className="view-stack">
    <section className="metric-grid compact-metrics">
      <Metric label="Reconciliation" value={data.engine.reconciliationOk ? "In sync" : "Drift"} change={relativeTime(data.engine.reconciliationCheckedAt)} icon={ShieldAlert} tone={data.engine.reconciliationOk ? "green" : "red"} />
      <Metric label="AI circuit" value={data.engine.aiCircuitState} change={`${data.engine.aiFailureStreak} recent failures`} icon={BrainCircuit} tone={data.engine.aiCircuitState === "closed" ? "green" : "amber"} />
      <Metric label="Open alerts" value={String(openAlerts.length)} icon={Bell} tone={openAlerts.length ? "amber" : "green"} />
      <Metric label="Pending settlement" value={money(data.settlement.pendingValue)} icon={CircleDollarSign} tone="blue" />
    </section>
    <section className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">SIGNALS</span><h2>Operational alerts</h2></div><span className="panel-count">{openAlerts.length}</span></div>{data.alerts.length ? <div className="alert-list">{data.alerts.slice(0, 20).map((alert) => <div className={`alert-row severity-${alert.severity} status-${alert.status}`} key={alert.id}><span className="alert-dot" /><div className="alert-body"><div><strong>{alert.title}</strong><time>{relativeTime(alert.createdAt)}</time></div><p>{alert.message}</p></div>{alert.status === "open" ? <button className="command-button secondary small" disabled={Boolean(busy)} onClick={() => onAlert(alert.id)}><Check size={13} /> Ack</button> : <StatusPill label={alert.status} tone="neutral" />}</div>)}</div> : <EmptyState title="No alerts" copy="Heartbeat, reconciliation, collateral, and approval alerts appear here." />}</section>
    <section className="panel reveal"><div className="panel-heading"><div><span className="eyebrow">DISCOVERY FUNNEL</span><h2>Recent scan cycles</h2></div></div>{data.funnel.length ? <div className="table-wrap"><table><thead><tr><th>Cycle</th><th>Discovered</th><th>Horizon cut</th><th>Liquidity cut</th><th>Analyzed</th><th>Reused</th><th>Opportunities</th><th>Pending</th><th>Executed</th><th>Duration</th></tr></thead><tbody>{data.funnel.map((row) => <tr key={`${row.cycle}-${row.createdAt}`}><td>{row.cycle}</td><td>{row.discovered}</td><td>{row.horizonExcluded}</td><td>{row.liquidityExcluded}</td><td>{row.analyzed}</td><td>{row.analysisReused}</td><td>{row.opportunities}</td><td>{row.pendingApproval}</td><td>{row.executed}</td><td>{(row.durationMs / 1000).toFixed(1)}s{row.degraded ? " ⚠" : ""}</td></tr>)}</tbody></table></div> : <EmptyState title="No cycles recorded yet" copy="Each scan records a full discovered → analyzed → executed funnel here." />}</section>
  </div>;
}

function ConfigField({ name, value, onChange }: { name: string; value: unknown; onChange: (value: unknown) => void }) {
  const options = selectOptions[name];
  if (typeof value === "boolean") return <label className="setting-field toggle-field"><strong>{labelize(name)}</strong><button type="button" className={`toggle ${value ? "on" : ""}`} aria-pressed={value} onClick={() => onChange(!value)}><i /></button></label>;
  if (options) return <label className="setting-field"><strong>{labelize(name)}</strong><div className="select-wrap"><select value={String(value)} onChange={(event) => onChange(event.target.value)}>{options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}</select><ChevronDown size={14} /></div></label>;
  if (Array.isArray(value)) return <label className="setting-field span-two"><strong>{labelize(name)}</strong><input value={value.join(", ")} onChange={(event) => onChange(event.target.value.split(",").map((item) => item.trim()).filter(Boolean))} placeholder="Comma separated; blank allows all" /></label>;
  if (isPercentageKey(name)) {
    const numericValue = Number(value);
    return <label className="setting-field range-field"><div><strong>{labelize(name)}</strong><output>{percent(numericValue)}</output></div><input type="range" min={0} max={1} step={0.005} value={numericValue} onChange={(event) => onChange(Number(event.target.value))} /><div className="range-scale"><span>0%</span><span>100%</span></div></label>;
  }
  return <label className="setting-field"><strong>{labelize(name)}</strong><div className="number-wrap">{isMoneyKey(name) && <span>$</span>}<input type={typeof value === "number" ? "number" : "text"} min={0} step={Number.isInteger(value) ? 1 : 0.01} value={String(value)} onChange={(event) => onChange(typeof value === "number" ? Number(event.target.value) : event.target.value)} /></div></label>;
}

function ConfigurationView({ data, draft, dirty, saving, connectionTests, onChange, onSave, onActivate, onDuplicate, onTest }: {
  data: DashboardData;
  draft: StrategyConfig;
  dirty: boolean;
  saving: boolean;
  connectionTests: Partial<Record<ConnectionTarget, { ok: boolean; latencyMs?: number; error?: string }>>;
  onChange: (section: keyof StrategyConfig, key: string, value: unknown) => void;
  onSave: () => void;
  onActivate: (id: string) => void;
  onDuplicate: () => void;
  onTest: (target: ConnectionTarget) => void;
}) {
  const activeProfile = data.profiles.find((profile) => profile.isActive) ?? data.profiles[0];
  const connections: Array<{ id: ConnectionTarget; label: string; icon: typeof Database; configured: boolean }> = [
    { id: "database", label: "PostgreSQL ledger", icon: Database, configured: data.capabilities.database },
    { id: "ai", label: "Z.AI / GLM-5.2", icon: Sparkles, configured: data.capabilities.ai },
    { id: "polymarket", label: "Polymarket CLOB", icon: Wifi, configured: true },
  ];
  if (!activeProfile) return <EmptyState title="No configuration profile" copy="Seed the database to create the default profile." />;
  return <div className="configuration-layout"><aside className="config-sidebar"><div><span className="eyebrow">STRATEGY PROFILE</span><div className="select-wrap"><select value={activeProfile.id} onChange={(event) => onActivate(event.target.value)}>{data.profiles.map((profile) => <option value={profile.id} key={profile.id}>{profile.name}</option>)}</select><ChevronDown size={14} /></div><small>Version {activeProfile.version} · {relativeTime(activeProfile.updatedAt)}</small></div><button className="command-button secondary full" onClick={onDuplicate}><RotateCcw size={15} /> Duplicate profile</button><div className="connection-stack"><span className="eyebrow">CONNECTIONS · CLICK TO TEST</span>{connections.map((connection) => { const Icon = connection.icon; const test = connectionTests[connection.id]; return <button key={connection.id} onClick={() => onTest(connection.id)}><Icon size={16} /><span><strong>{connection.label}</strong><small>{test ? test.ok ? `${test.latencyMs}ms` : test.error : connection.configured ? "Configured" : "Missing credentials"}</small></span><i className={test ? test.ok ? "ok" : "fail" : connection.configured ? "ready" : "off"} /></button>; })}</div><div className="live-warning"><ShieldAlert size={18} /><div><strong>Live mode is fail-closed</strong><p>Wallet credentials, explicit acknowledgement, and geographic eligibility must all pass.</p></div></div></aside><div className="config-content"><div className="config-toolbar"><div><span className="eyebrow">ACTIVE CONFIGURATION</span><h2>{activeProfile.name}</h2></div><button className="command-button primary" onClick={onSave} disabled={!dirty || saving}>{saving ? <LoaderCircle className="spin" size={15} /> : <Save size={15} />} Save changes</button></div>{(Object.keys(draft) as Array<keyof StrategyConfig>).map((section) => <section className="config-group" key={section}><div className="config-group-head"><h3>{labelize(section)}</h3><p>{sectionDescriptions[section]}</p></div><div className="settings-grid">{Object.entries(draft[section]).map(([name, value]) => <ConfigField key={name} name={name} value={value} onChange={(nextValue) => onChange(section, name, nextValue)} />)}</div></section>)}</div></div>;
}

export function TradingDashboard() {
  const [view, setView] = useState<View>("overview");
  const [mobileMenu, setMobileMenu] = useState(false);
  const [data, setData] = useState<DashboardData | null>(null);
  const [draft, setDraft] = useState<StrategyConfig | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [search, setSearch] = useState("");
  const [toast, setToast] = useState<{ message: string; tone: "ok" | "error" } | null>(null);
  const [connectionTests, setConnectionTests] = useState<Partial<Record<ConnectionTarget, { ok: boolean; latencyMs?: number; error?: string }>>>({});
  const dirty = Boolean(data && draft && JSON.stringify(draft) !== JSON.stringify(data.config));

  useEffect(() => {
    let active = true;
    async function load() {
      try {
        const payload = await requestDashboard();
        if (!active) return;
        setData(payload);
        setDraft((current) => current ?? payload.config);
        setError(null);
      } catch (caught) {
        if (active) setError(caught instanceof Error ? caught.message : "Dashboard failed to load.");
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    const interval = window.setInterval(load, 10_000);
    return () => { active = false; window.clearInterval(interval); };
  }, []);

  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4_000);
    return () => window.clearTimeout(timer);
  }, [toast]);

  async function refresh(resetDraft = false) {
    try {
      const payload = await requestDashboard();
      setData(payload);
      if (resetDraft || !dirty) setDraft(payload.config);
      setError(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Refresh failed.");
    }
  }

  async function engineAction(action: EngineAction) {
    setBusy(action);
    try {
      const response = await fetch("/api/engine", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action }) });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Engine command failed.");
      setToast({ message: action === "kill" ? "Emergency stop engaged." : `Engine command completed: ${action.replace("_", " ")}.`, tone: "ok" });
      await refresh();
    } catch (caught) {
      setToast({ message: caught instanceof Error ? caught.message : "Engine command failed.", tone: "error" });
    } finally {
      setBusy(null);
    }
  }

  function changeView(next: View) {
    startTransition(() => setView(next));
    setMobileMenu(false);
    setSearch("");
  }

  function changeConfig(section: keyof StrategyConfig, key: string, value: unknown) {
    setDraft((current) => current ? ({ ...current, [section]: { ...current[section], [key]: value } } as StrategyConfig) : current);
  }

  async function saveConfig() {
    if (!data || !draft) return;
    const activeProfile = data.profiles.find((profile) => profile.isActive) ?? data.profiles[0];
    if (!activeProfile) return;
    setSaving(true);
    try {
      const response = await fetch("/api/config", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id: activeProfile.id, version: activeProfile.version, name: activeProfile.name, settings: draft }) });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Configuration save failed.");
      setToast({ message: "Strategy configuration saved.", tone: "ok" });
      await refresh(true);
    } catch (caught) {
      setToast({ message: caught instanceof Error ? caught.message : "Configuration save failed.", tone: "error" });
    } finally {
      setSaving(false);
    }
  }

  async function activateProfile(id: string) {
    try {
      const response = await fetch("/api/config", { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id }) });
      if (!response.ok) throw new Error("Profile activation failed.");
      await refresh(true);
    } catch (caught) {
      setToast({ message: caught instanceof Error ? caught.message : "Profile activation failed.", tone: "error" });
    }
  }

  async function duplicateProfile() {
    if (!data) return;
    const activeProfile = data.profiles.find((profile) => profile.isActive) ?? data.profiles[0];
    if (!activeProfile) return;
    try {
      const response = await fetch("/api/config", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ sourceId: activeProfile.id, name: `${activeProfile.name} copy` }) });
      if (!response.ok) throw new Error("Profile duplication failed.");
      setToast({ message: "Profile duplicated. Activate it from the selector to edit independently.", tone: "ok" });
      await refresh();
    } catch (caught) {
      setToast({ message: caught instanceof Error ? caught.message : "Profile duplication failed.", tone: "error" });
    }
  }

  async function testConnection(target: ConnectionTarget) {
    try {
      const response = await fetch("/api/connections/test", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ target }) });
      const result = (await response.json()) as { ok: boolean; latencyMs?: number; error?: string };
      setConnectionTests((current) => ({ ...current, [target]: result }));
    } catch (caught) {
      setConnectionTests((current) => ({ ...current, [target]: { ok: false, error: caught instanceof Error ? caught.message : "Test failed." } }));
    }
  }

  async function approvalAction(id: string, action: "approve" | "reject") {
    setBusy(`approval-${id}`);
    try {
      const response = await fetch("/api/approvals", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action }) });
      const result = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Approval action failed.");
      setToast({ message: action === "approve" ? "Approved. It re-quotes and re-checks risk before executing on the next cycle." : "Opportunity rejected.", tone: "ok" });
      await refresh();
    } catch (caught) {
      setToast({ message: caught instanceof Error ? caught.message : "Approval action failed.", tone: "error" });
    } finally {
      setBusy(null);
    }
  }

  async function alertAck(id: string) {
    try {
      const response = await fetch("/api/alerts", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ id, action: "acknowledge" }) });
      if (!response.ok) throw new Error("Failed to acknowledge the alert.");
      await refresh();
    } catch (caught) {
      setToast({ message: caught instanceof Error ? caught.message : "Failed to acknowledge the alert.", tone: "error" });
    }
  }

  if (loading) return <div className="loading-screen"><div className="brand-mark"><TrendingUp size={22} /></div><LoaderCircle className="spin" size={22} /><span>Connecting to the operations ledger</span></div>;
  if (!data || error) return <div className="error-screen"><AlertOctagon size={30} /><h1>Operations console unavailable</h1><p>{error ?? "No dashboard data was returned."}</p><button className="command-button primary" onClick={() => window.location.reload()}><RefreshCw size={15} /> Retry</button><small>Run <code>npm run db:setup</code> if this is the first launch.</small></div>;

  const activeNav = navigation.find((item) => item.id === view)!;
  return <div className="app-shell">
    <aside className={`sidebar ${mobileMenu ? "open" : ""}`}><div className="brand"><div className="brand-mark"><TrendingUp size={20} /></div><div><strong>AXIOM</strong><span>MARKET OPERATIONS</span></div><button className="mobile-close" onClick={() => setMobileMenu(false)}><X size={18} /></button></div><nav>{navigation.map((item) => { const Icon = item.icon; return <button key={item.id} className={view === item.id ? "active" : ""} onClick={() => changeView(item.id)}><Icon size={17} /><span>{item.label}</span>{view === item.id && <i />}</button>; })}</nav><div className="sidebar-foot"><div className="runtime-card"><div><Server size={15} /><span>WORKER</span><i className={data.engine.online ? "online" : "offline"} /></div><strong>{data.engine.online ? "Connected" : "Offline"}</strong><small>{data.engine.processId ? `PID ${data.engine.processId}` : "Start with npm run dev:all"}</small></div><span className="version">AXIOM v0.1 · {data.engine.mode.toUpperCase()}</span></div></aside>
    {mobileMenu && <button className="sidebar-scrim" aria-label="Close menu" onClick={() => setMobileMenu(false)} />}
    <main className="main-shell"><header className="topbar"><div className="topbar-title"><button className="mobile-menu" onClick={() => setMobileMenu(true)}><Menu size={19} /></button><div><span className="eyebrow">AUTONOMOUS TRADING CONSOLE</span><h1>{activeNav.label}</h1></div></div><div className="topbar-actions">{(["markets", "opportunities", "trades"] as View[]).includes(view) && <label className="search-box"><Search size={15} /><input value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Filter records" /></label>}<div className="engine-state"><span className={data.engine.online ? "online" : "offline"} /><div><strong>{data.engine.killSwitch ? "Kill switch" : data.engine.status}</strong><small>{data.engine.online ? `Heartbeat ${relativeTime(data.engine.lastHeartbeatAt)}` : "Worker offline"}</small></div></div><StatusPill label={data.engine.mode} tone={data.engine.mode === "paper" ? "warning" : "negative"} /><EngineControls data={data} busy={busy} onAction={engineAction} /></div></header>
      {data.engine.killSwitch && <div className="kill-banner"><AlertOctagon size={17} /><strong>Emergency stop is active.</strong><span>New trades are blocked and open orders should be cancelled.</span><button onClick={() => engineAction("reset_kill")}>Reset switch</button></div>}
      {data.engine.lastError && <div className="error-banner"><AlertOctagon size={16} /><span>{data.engine.lastError}</span></div>}
      {data.engine.mode === "live" && !data.engine.reconciliationOk && <div className="error-banner"><ShieldAlert size={16} /><span>Live entries are frozen: the local ledger does not match the exchange. Exits and settlement continue.</span></div>}
      {data.engine.degradedMode && <div className="notice-banner"><BrainCircuit size={16} /><span>AI analysis is degraded (circuit {data.engine.aiCircuitState}). Only deterministic arbitrage proceeds until it recovers.</span></div>}
      {data.approvals.length > 0 && view !== "approvals" && <button className="notice-banner clickable" onClick={() => changeView("approvals")}><ClipboardCheck size={16} /><span>{data.approvals.length} trade{data.approvals.length === 1 ? "" : "s"} awaiting your approval.</span><span className="notice-cta">Review →</span></button>}
      <div className="content">{view === "overview" && <Overview data={data} />}{view === "markets" && <MarketsView data={data} search={search} />}{view === "opportunities" && <OpportunitiesView data={data} search={search} />}{view === "approvals" && <ApprovalsView data={data} busy={busy} onApproval={approvalAction} />}{view === "trades" && <TradesView data={data} search={search} />}{view === "intelligence" && <IntelligenceView data={data} />}{view === "calibration" && <CalibrationView data={data} />}{view === "operations" && <OperationsView data={data} busy={busy} onAlert={alertAck} />}{view === "configuration" && draft && <ConfigurationView data={data} draft={draft} dirty={dirty} saving={saving} connectionTests={connectionTests} onChange={changeConfig} onSave={saveConfig} onActivate={activateProfile} onDuplicate={duplicateProfile} onTest={testConnection} />}{view === "activity" && <ActivityView data={data} />}</div>
    </main>
    {toast && <div className={`toast ${toast.tone}`}><span>{toast.tone === "ok" ? <Check size={16} /> : <AlertOctagon size={16} />}</span>{toast.message}<button onClick={() => setToast(null)}><X size={14} /></button></div>}
  </div>;
}