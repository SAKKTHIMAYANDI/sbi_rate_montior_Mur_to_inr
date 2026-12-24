import { dbAll } from "../lib/supabase.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return res.status(405).send("Method not allowed");
  try {
    const rows = await dbAll("exchange_rates?select=recorded_at,last_seen_at,bid,offer,mur_to_inr,source&order=recorded_at.asc");
    const header = "first_seen_utc,last_seen_utc,sbi_inr_bid,sbi_inr_offer,mur_to_inr,source";
    const lines = rows.map((r) =>
      [r.recorded_at, r.last_seen_at, r.bid, r.offer, r.mur_to_inr, r.source].join(",")
    );
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="mur-inr-history.csv"');
    return res.status(200).send([header, ...lines].join("\n") + "\n");
  } catch (error) {
    console.error(error.message);
    return res.status(500).send("Export failed");
  }
}
