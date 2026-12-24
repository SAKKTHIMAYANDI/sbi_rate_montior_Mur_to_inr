// Server-side only. The secret key never reaches the browser.
export async function db(path, options = {}) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SECRET_KEY;
  if (!url || !key) throw new Error("Database environment variables are not set");
  const headers = { apikey: key, "Content-Type": "application/json", ...options.headers };
  if (key.startsWith("eyJ")) headers.Authorization = `Bearer ${key}`;
  const response = await fetch(`${url.replace(/\/$/, "")}/rest/v1/${path}`, { ...options, headers });
  if (!response.ok) throw new Error(`Database error ${response.status}`);
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

// Supabase returns at most 1000 rows per request, so page through.
export async function dbAll(path, max = 20000) {
  const rows = [];
  for (let offset = 0; offset < max; offset += 1000) {
    const page = await db(`${path}&limit=1000&offset=${offset}`);
    rows.push(...page);
    if (page.length < 1000) break;
  }
  return rows;
}
