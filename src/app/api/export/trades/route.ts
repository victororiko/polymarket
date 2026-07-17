import { desc, eq } from "drizzle-orm";

import { db } from "@/db/client";
import { markets, trades } from "@/db/schema";
import { getActiveConfig } from "@/engine/state";

function cell(value: unknown) {
  const text = value === null || value === undefined ? "" : String(value);
  return `"${text.replaceAll('"', '""')}"`;
}

export async function GET() {
  const config = await getActiveConfig();
  const rows = await db
    .select({ trade: trades, market: markets })
    .from(trades)
    .innerJoin(markets, eq(trades.conditionId, markets.conditionId))
    .where(eq(trades.mode, config.execution.mode))
    .orderBy(desc(trades.openedAt));
  const headers = [
    "trade_id",
    "market",
    "category",
    "outcome",
    "strategy",
    "mode",
    "status",
    "quantity",
    "entry_price",
    "exit_price",
    "gross_pnl",
    "fees",
    "net_pnl",
    "opened_at",
    "closed_at",
    "close_reason",
  ];
  const body = [
    headers.join(","),
    ...rows.map(({ trade, market }) =>
      [
        trade.id,
        market.question,
        market.category,
        trade.outcome,
        trade.strategyType,
        trade.mode,
        trade.status,
        trade.quantity,
        trade.averageEntryPrice,
        trade.averageExitPrice,
        trade.grossRealizedPnl,
        trade.fees,
        trade.netRealizedPnl,
        trade.openedAt.toISOString(),
        trade.closedAt?.toISOString(),
        trade.closeReason,
      ]
        .map(cell)
        .join(","),
    ),
  ].join("\r\n");

  return new Response(body, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="polymarket-trades-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
}