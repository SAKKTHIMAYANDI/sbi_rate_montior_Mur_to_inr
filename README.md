# SBI Mauritius Exchange Rate Monitor

Checks SBI (Mauritius) Ltd's published INR rate every 15 minutes, keeps the history,
shows a dashboard and emails you when 1 MUR reaches your target.

`1 MUR in INR = 1 / SBI INR OFFER rate` (rounded down to 4 decimals). Rates are **indicative**.

## Status: what has and has not been tested

| Item | State |
|---|---|
| Reading the INR row | Tested on a test page **rebuilt from the page's text**, not SBI's real HTML. **Confirm with Step 4.** |
| Formula, targets, duplicates, re-arming, retries, SBI down | Tested (unit tests and a local end-to-end run) |
| Database schema and functions | Tested on PostgreSQL 16 + PostgREST (the engine Supabase uses) |
| Dashboard | Tested in Chromium at 320, 390, 820 and 1366 px. Not on a real iPhone/Safari. |
| Gmail delivery | Tested with a stand-in only. **Confirm with Step 5.** |
| GitHub schedule, Vercel, hosted Supabase | **Not tested.** They need your accounts. |

## How it fits together

    SBI page --> GitHub Actions (Python, every 15 min) --> Supabase (database)
                        |                                      |
                        +--> Gmail alert          Vercel dashboard reads it

## Step 1. Database (Supabase)
1. Create a free account and project at https://supabase.com.
2. Open **SQL Editor**, paste all of `database/schema.sql`, press **Run**.
3. Copy the **Project URL** (Connect button, or Settings > Data API).
4. In **Settings > API Keys**, create or copy a **secret key** (`sb_secret_...`).
   Treat it like a password. Never put it in a file in this project.

## Step 2. Gmail App Password
1. Turn on 2-Step Verification: https://myaccount.google.com/security
2. Open https://myaccount.google.com/apppasswords, name it "Rate monitor", create.
3. Copy the 16 characters. This is `MAIL_PASSWORD`, not your normal password.

## Step 3. GitHub
The repository must be **public** (see "Free-plan limits"). No passwords are in the code.
1. Install GitHub Desktop (https://desktop.github.com) and sign in.
2. Unzip the project. In GitHub Desktop: **File > Add local repository**, choose the
   `sbi-rate-monitor` folder, accept **create a repository**, then **Publish repository**
   with "Keep this code private" **unticked**.
   (Do not drag files into the website: the hidden `.github` folder is easily missed.)
3. On github.com open the repository: **Settings > Secrets and variables > Actions >
   New repository secret**. Add:

| Secret | Value |
|---|---|
| SUPABASE_URL | from Step 1 |
| SUPABASE_SECRET_KEY | from Step 1 |
| MAIL_USERNAME | your Gmail address |
| MAIL_PASSWORD | from Step 2 |
| ALERT_EMAIL | the address that should receive alerts |

## Step 4. Confirm SBI extraction (most important)
**Actions** tab > **Monitor SBI rate** > **Run workflow** > mode `check-only`.
Open the run. You should see `EXTRACTION OK: BID ... OFFER ...`.
**Compare both numbers with https://mu.statebank/exchange-rate yourself.**

If it says `EXTRACTION FAILED`:
- "No INR row": download the `sbi-page` file from the run and send it to Claude to adjust the reader.
- "HTTP 403" or "Could not download": SBI is blocking GitHub's servers. Do not try to
  disguise the request. Use the manual method below and ask SBI for permission or a data feed.

## Step 5. Test email, then first real run
Run the workflow with mode `test-email`, and check inbox and spam. Then run with mode `run`.
From now on it runs by itself.

## Step 6. Dashboard (Vercel)
1. Sign in at https://vercel.com with GitHub. **Add New > Project**, import the repository.
2. Framework preset **Other**. Leave build settings empty.
3. Environment Variables: `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `ADMIN_PASSWORD` (12+ characters).
4. **Deploy**. Every later push to GitHub redeploys automatically.

The dashboard address is public to anyone who has it (rates and alert history, no email
address). Changing targets needs the admin password.

Optional "Check SBI now" button: create a fine-grained token at
https://github.com/settings/personal-access-tokens limited to this repository with
**Actions: Read and write**. Add it in Vercel as `GITHUB_DISPATCH_TOKEN`, plus
`GITHUB_REPO` = `yourname/sbi-rate-monitor`, then redeploy. Tokens expire; renew it yearly.

## Alert rules
- An alert fires when the rate is at or above an enabled target that is "armed".
- It then stays quiet until the rate drops below the target, which re-arms it.
- Several targets crossed together arrive in one email.
- A failed email is retried on later runs (up to 20 attempts), only while the rate still
  meets the target. Otherwise it is marked `expired`.
- A target you add or re-enable that is already met alerts on the next check.
- If a run dies after Gmail accepted a message but before saving that, you could get it twice.

## Manual method (if automated reading is blocked)
Read the rate on SBI's page, then run the workflow with mode `manual` and type BID and OFFER.
It is stored labelled `manual` (visible in the CSV). Manual entries never send alerts
and do not drive the dashboard's official figures.

## SBI terms of use
I did not find terms from SBI (Mauritius) about automated access, and its `robots.txt`
could not be retrieved while building. The monitor reads `robots.txt` on each run and stops
if it is disallowed. It requests one page per 15 minutes and identifies itself.
That is not the same as permission. Consider sending SBI this:

> Subject: Permission to check your published exchange rates
> I am a customer and would like a personal, non-commercial tool to read the INR rate from
> https://mu.statebank/exchange-rate once every 15 minutes so that I am told when it
> improves. Do you permit this, or is there a data feed or alert service I should use instead?

## Free-plan limits (checked December 2026; they can change)

**Expected use:** 96 runs a day, about 2,976 in a 31-day month.

| Service | Free allowance | Expected use |
|---|---|---|
| GitHub Actions, public repo | Standard runners free | Fits |
| GitHub Actions, private repo | $12 of compute, about 2,000 Linux minutes | About 2,976+ minutes at 1 minute a run: **does not fit** |
| Supabase | 500 MB database, 5 GB egress, pauses after 1 week inactive | Estimate under 10 MB; logs kept 90 days; regular writes count as activity |
| Vercel Hobby | 1 million function calls, 100 GB transfer; personal use | A tab left visible all month is about 43,000 calls |

**Timing is not guaranteed.** GitHub says scheduled runs can be delayed under load and some
may be dropped, so "every 15 minutes" can turn into much longer gaps. A short-lived rate
could be missed. The dashboard warns when the last check is over 90 minutes old.

**60-day rule.** GitHub disables schedules in public repositories with no activity for 60 days.
The workflow re-enables itself on each scheduled run; this is a workaround and may stop
working, so read any GitHub email about disabled workflows.

**If runs are too irregular:** use a free external timer such as https://cron-job.org
(check its current terms) to start the workflow every 15 minutes:
`POST https://api.github.com/repos/YOURNAME/sbi-rate-monitor/actions/workflows/monitor.yml/dispatches`
with headers `Authorization: Bearer <token as in Step 6>` and
`Accept: application/vnd.github+json`, and body `{"ref":"main"}`.

No free setup guarantees 24/7 operation. Before exchanging, check the rate with SBI
(dealers, per their page: +230 404 4922 / 4923).

## Running the tests

    pip install -r requirements.txt pytest
    pytest -q

## Files

    .github/workflows/  monitor.yml (schedule), tests.yml
    monitor/            extract, calc, database client, email, main
    database/           schema.sql
    api/  lib/          dashboard backend (Vercel functions)
    public/             dashboard page, styles, script
    tests/              tests and rebuilt sample page
    .env.example        every setting, with placeholder values
