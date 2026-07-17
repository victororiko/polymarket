import { NextResponse } from "next/server";

import { getDashboardData } from "@/lib/dashboard";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    return NextResponse.json(await getDashboardData());
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Dashboard data is unavailable." },
      { status: 500 },
    );
  }
}