import { db, dbAll } from "../lib/supabase.js";

// Read-only data for the dashboard.
export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).json({ error: "Method not allowed" });
  try {
    const since = new Date(Date.now() - 400 * 86400e3).toISOString();
    const [rates, targets, alerts, lastOk, lastRun] = await Promise.all([
      dbAll(`exchange_rates?select=bid,offer,mur_to_inr,source,recorded_at,last_seen_at&last_seen_at=gte.${since}&order=recorded_at.asc`),
      db("alert_targets?select=id,rate,enabled,armed&order=rate.asc"),
      db("alert_history?select=target_rate,triggered_rate,status,created_at,sent_at&order=created_at.desc&limit=50"),
      db("monitoring_logs?select=created_at&status=in.(changed,unchanged,email_error)&order=created_at.desc&limit=1"),
      db("monitoring_logs?select=status,message,created_at&order=created_at.desc&limit=1"),
    ]);
    res.setHeader("Cache-Control", "s-maxage=30, stale-while-revalidate=30");
    return res.status(200).json({
      rates,
      targets,
      alerts,
      lastSuccess: lastOk[0]?.created_at ?? null,
      lastRun: lastRun[0] ?? null,
      now: new Date().toISOString(),
    });
  } catch (error) {
    console.error(error.message);
    return res.status(500).json({ error: "Could not load data. Check the database settings." });
  }
}
