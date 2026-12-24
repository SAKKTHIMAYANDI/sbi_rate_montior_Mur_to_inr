import { createHash, timingSafeEqual } from "node:crypto";
import { db } from "../lib/supabase.js";

const hash = (value) => createHash("sha256").update(String(value)).digest();

// Password-protected changes: add / toggle / delete targets, and "check SBI now".
export default async function handler(req, res) {
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });
  const expected = process.env.ADMIN_PASSWORD;
  if (!expected || expected.length < 12) {
    return res.status(503).json({ error: "Set ADMIN_PASSWORD (12+ characters) in Vercel first." });
  }
  if (!timingSafeEqual(hash(req.headers["x-admin-password"] ?? ""), hash(expected))) {
    await new Promise((resolve) => setTimeout(resolve, 1000)); // slow down guessing
    return res.status(401).json({ error: "Wrong password" });
  }

  const { action, rate, id, enabled } = req.body ?? {};
  const validId = Number.isInteger(id) && id > 0;
  try {
    if (action === "add") {
      const value = Number(rate);
      if (!Number.isFinite(value) || value <= 0.5 || value >= 5) {
        return res.status(400).json({ error: "Target must be between 0.5 and 5" });
      }
      await db("alert_targets?on_conflict=rate", {
        method: "POST",
        headers: { Prefer: "resolution=ignore-duplicates" },
        body: JSON.stringify({ rate: Math.round(value * 10000) / 10000 }),
      });
    } else if (action === "toggle" && validId && typeof enabled === "boolean") {
      // re-arm on enable so a target already reached notifies again
      await db(`alert_targets?id=eq.${id}`, {
        method: "PATCH",
        body: JSON.stringify(enabled ? { enabled, armed: true } : { enabled }),
      });
    } else if (action === "delete" && validId) {
      await db(`alert_targets?id=eq.${id}`, { method: "DELETE" });
    } else if (action === "check") {
      const { GITHUB_REPO: repo, GITHUB_DISPATCH_TOKEN: token } = process.env;
      if (!repo || !token) {
        return res.status(503).json({ error: "Set GITHUB_REPO and GITHUB_DISPATCH_TOKEN in Vercel to use this." });
      }
      const response = await fetch(
        `https://api.github.com/repos/${repo}/actions/workflows/monitor.yml/dispatches`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: "application/vnd.github+json",
            "User-Agent": "sbi-rate-monitor",
          },
          body: JSON.stringify({ ref: "main" }),
        }
      );
      if (!response.ok) return res.status(502).json({ error: `GitHub refused (${response.status})` });
    } else {
      return res.status(400).json({ error: "Invalid request" });
    }
    return res.status(200).json({ ok: true });
  } catch (error) {
    console.error(error.message);
    return res.status(500).json({ error: "Request failed" });
  }
}
