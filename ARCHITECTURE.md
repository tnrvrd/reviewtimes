# The App Review Index — System Architecture

> This document locks in all technical decisions before coding begins.
> Code is written against this spec. If something needs to change, update
> this document first, then the code.

---

## 1. Project overview

A crowdsourced database: developers enter how long their app took to get
through App Store review; everyone sees the median, average and
distribution.

**Scope (MVP):** Apple App Store only. Google Play is a v2 candidate.

**Review time is tracked in two stages (matching App Store reality):**
- **Queue time** — "Waiting for Review" → "In Review". How long until
  Apple *started looking* at the app. The real wait usually happens here.
- **Review time** — "In Review" → "Approved/Rejected". The review itself.
  Usually much shorter.
- **Total** = queue + review (computed, not entered separately).

**Core principle:** Data is public. Anyone reads, anyone adds. No one can
modify or delete existing data.

---

## 2. Tech stack (decided)

| Layer               | Choice                   | Why                                      |
|---------------------|--------------------------|------------------------------------------|
| Frontend            | Single-file HTML+CSS+JS  | No server code, simple, portable          |
| Design language     | Editorial (Fraunces serif, cream background, bold borders) | User chose this direction |
| Static hosting      | GitHub Pages             | Repo is already on GitHub, no extra service |
| Database            | Supabase (PostgreSQL)    | Ready REST API, callable from frontend    |
| Write gateway       | Supabase Edge Function   | Enforces rate limiting server-side        |
| Bot protection (opt)| Cloudflare Turnstile     | Added only if spam becomes chronic        |

**Rejected alternatives:**
- Bare SQLite — cannot be written to on static hosting.
- Turso — works, but adds a server layer; Supabase is less effort.
- Next.js — too heavy for an MVP; no auth/profiles/panel needed.

---

## 3. Architecture diagram

```
   ┌─────────────────────┐
   │  User browser        │
   │  (index.html)        │
   └──────────┬──────────┘
              │
       ┌──────┴───────┐
       │              │
     READ           WRITE
       │              │
       ▼              ▼
 ┌───────────┐  ┌──────────────────┐
 │ Supabase  │  │ Supabase Edge    │
 │ REST API  │  │ Function         │
 │ (SELECT)  │  │ (rate limit +    │
 │           │  │  INSERT)         │
 └─────┬─────┘  └────────┬─────────┘
       │                 │
       └────────┬────────┘
                ▼
       ┌─────────────────┐
       │ PostgreSQL      │
       │ review_reports  │
       │ + RLS policies  │
       │ + check constr. │
       └─────────────────┘
```

**Why read and write go through different paths:**
Reading is harmless → straight from the REST API, fast. Writing needs
control (rate limit) → goes through the Edge Function. The function
checks the per-IP daily limit, then inserts the record.

---

## 4. Data model

### Table: `review_reports`

| Field         | Type         | Constraint                             |
|---------------|--------------|----------------------------------------|
| id            | bigint       | auto-increment, primary key             |
| type          | text         | 'first' or 'update'                     |
| queue_hours   | numeric      | queue time, >= 0 and <= 1440            |
| review_hours  | numeric      | review time, >= 0 and <= 1440           |
| rejected      | int          | 0, 1 or 2                               |
| category      | text         | optional, may be empty                  |
| created_at    | timestamptz  | auto = now()                            |
| ip_hash       | text         | hash of IP, for rate limiting           |

**No platform field** — MVP is App Store only. If Play is added in v2, a
`platform` column is introduced.

**Two-stage review time:**
- `queue_hours` — Waiting for Review → In Review.
- `review_hours` — In Review → Approved/Rejected.
- Total time is computed at query/display time as
  `queue_hours + review_hours`; no separate column is stored.
- Both are required. At least one must be > 0 (both being 0 is rejected).
- Ceiling is 1440 hours (60 days) for each.

**Why `ip_hash` is not a raw IP:** A raw IP is personal data. Instead we
store an irreversible hash of the IP. It is enough to answer "is this the
same person?" for rate limiting, without exposing identity. The hash is
produced by the Edge Function; the frontend never sees an IP.

### Time unit
All times are stored in **hours**. Day input (in the frontend) is
converted to hours: `days*24 + hours`. For display it is formatted back
into days/hours/minutes.

---

## 5. Security model — 3 permissions, separately

Via Postgres Row Level Security (RLS):

| Operation| Open to          | How                                        |
|----------|------------------|--------------------------------------------|
| SELECT   | Everyone         | RLS policy: `using (true)`                  |
| INSERT   | Edge Function only | Direct INSERT with anon key is CLOSED     |
| UPDATE   | No one           | No policy → rejected                        |
| DELETE   | No one           | No policy → rejected (except panel owner)   |

**Critical decision:** Direct INSERT with the anon key is also closed.
Writing happens ONLY through the Edge Function. Reason: so rate limiting
cannot be bypassed. If direct INSERT were open, someone could bypass the
Edge Function and write straight to the table.

- The **anon key** is visible in the frontend → this is normal, it is
  not a secret.
- The **service_role key** is NEVER placed in the frontend → only inside
  the Edge Function, server-side.

---

## 6. Spam / abuse protection — 4 layers

Philosophy: not "make it impossible" → "make it not worth the effort" +
"make sure it does no harm even if it gets through".

### Layer 1 — Frontend limit (localStorage)
- A counter of **3 entries per day** is kept in the same browser.
- When reached, the form locks + "Daily limit reached, come back
  tomorrow" message.
- Weak point: resets if browser data is cleared.
- Job: stop accidental double-submits + lazy spam, give the user a
  friendly heads-up.

### Layer 2 — Edge Function + IP limit (THE REAL GUARANTEE)
- The write request goes to the Edge Function.
- Before inserting, the function asks: "how many records from this
  ip_hash in the last 24 hours?"
- If 3 or more → returns `429 Too Many Requests`, no record added.
- Cannot be bypassed by clearing the browser. The "3 per day" guarantee
  happens here.

### Layer 3 — Database `check` constraints
- `queue_hours >= 0 and queue_hours <= 1440`
- `review_hours >= 0 and review_hours <= 1440`
- `queue_hours + review_hours > 0` (both cannot be 0)
- `type in ('first','update')`, `rejected in (0,1,2)`.
- Even if the Edge Function is bypassed, nonsense values cannot enter
  the database.

### Layer 4 — Statistical resilience
- **Median** is used, not the average (the average is also shown, but
  the headline metric is the median).
- A few fake records do not move the median. The system is
  outlier-resistant.

### Later (NOT now, if needed)
- Cloudflare Turnstile (invisible captcha) — if spam becomes chronic.
- Optional GitHub login — only if spam becomes chronic AND rate limiting
  is not enough.

### Auth decision (locked)
NO auth will be added to the MVP. Neither required nor optional.
Rationale:
- The value of a crowdsourced project is easy data entry; a login wall
  reduces volume.
- Auth adds real complexity (user table, sessions, record-account link).
- The project is not yet proven; no premature engineering.
- Login with X: not a built-in Supabase provider, API is messy/paid —
  eliminated.
- Login with Apple: requires a paid developer account + fiddly setup —
  eliminated.
Decision: ship first with the 4-layer rate limit. If spam becomes a
PROVEN problem, optional GitHub login is reconsidered in v2.

### Known limit of IP-based limiting
Different people on the same network (office, university) share an IP;
an IP can be changed via VPN. At a "3 per day" threshold this is not a
practical problem — a few people on a shared network rarely submit on
the same day, and someone bothering with a VPN still cannot break the
system due to Layers 3+4. Accepted risk.

---

## 7. Data flow — step by step

### Read (page load)
1. `index.html` loads.
2. JS fetches `select * from review_reports` from the Supabase REST API.
3. Statistics are computed (median, average, fastest, distribution).
4. Rendered to the screen.

### Write (user submits a report)
1. Frontend Layer 1 check: have 3 records been entered today? If so,
   stop.
2. Form values are validated (not empty, within sane range).
3. The request goes to the Edge Function.
4. The Edge Function:
   a. Takes the request's IP, hashes it.
   b. Checks the record count for this ip_hash in the last 24 hours.
   c. If 3+ → returns 429.
   d. Otherwise → INSERTs into the table (with check constraints).
5. On success the frontend increments the localStorage counter, refetches
   the data, updates the screen.
6. On error (429 etc.) → a clear message to the user.

---

## 8. File structure (repo)

```
app-review-index/
├── index.html              ← the whole app (HTML+CSS+JS in one file)
├── README.md               ← setup guide (for the user)
├── ARCHITECTURE.md          ← this document
└── supabase/
    ├── schema.sql           ← table + RLS + check constraints
    └── functions/
        └── submit-report/
            └── index.ts     ← Edge Function (rate limit + insert)
```

---

## 9. Setup order (deployment)

1. Create a Supabase project.
2. Run `schema.sql` in the SQL Editor → table + security rules.
3. Deploy the Edge Function (`submit-report`).
4. Paste the Supabase URL + anon key into `index.html`.
5. Push the repo to GitHub.
6. Enable GitHub Pages.
7. Live.

Detailed steps are in README.md.

---

## 10. MVP scope — what's IN, what's OUT

**IN:**
- Data entry: submission type, queue time, review time, rejection
  status, category (optional)
- Live statistics: queue median, review median, total median, total
  average, fastest total
- Submission type breakdown (first submission vs update)
- Distribution histogram (by total time)
- Recent reports feed
- 4-layer spam protection
- Editorial design

**OUT (deliberately deferred):**
- Google Play support — MVP is App Store only; Play is a v2 candidate
- User accounts / login (auth) — see section 6 "Auth decision"
- Moderation panel (the Supabase dashboard covers this)
- Country / region filter
- Trend-over-time chart
- Category-based filtering
- Image upload

These are v2 candidates. Reviewed after the MVP ships and sees real use.
