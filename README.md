# The App Review Index

A crowdsourced database of App Store review times. Developers enter how
long their app took to get through review; everyone sees the median, the
average and the distribution.

A single `index.html` file. Data lives in **Supabase**, the site is
published for free on **GitHub Pages**.

---

## Why this project?

I uploaded my first app to the App Store in 2013. Since then I've shipped
dozens of apps and hundreds of updates.

In the early years review took **1-2 weeks** — you'd submit, wait, and
hope. Then things sped up; at one point I even remember getting an update
approved the same day.

In recent years, building apps with AI has become far more popular. A new
wave of developers has poured into the App Store — and they're all asking
the same question: *"How long does review take?"* Forums, X, Reddit; the
same complaint, the same uncertainty everywhere.

The official answer is always the same: "24-48 hours." But real
experience ranges from 7 minutes to 10+ days. Nobody has real data — only
anecdotes.

This project exists to close that gap: let individual developers' real
times add up, so everyone can look at a clear picture.

---

## App Store review has two stages

An important design decision in this project: review time is collected
not as one number but as **two separate stages**. Because App Store
review actually consists of two steps:

1. **Queue time** — "Waiting for Review" → "In Review". How long it took
   Apple to *start looking* at your app. The real wait usually happens
   here.
2. **Review time** — "In Review" → "Approved" (or "Rejected"). The review
   itself. Usually much shorter, sometimes minutes.

Keeping them separate makes the data far more valuable: "how long is
Apple's queue?" and "how long is the review itself?" can be seen
separately. Both timestamps are visible in App Store Connect.

> **Note:** Only the **Apple App Store** is covered for now. Google Play
> is a candidate for a future version.

---

## Overall architecture

```
User browser (index.html)
        │
   ┌────┴─────┐
  READ      WRITE
   │          │
   ▼          ▼
Supabase   Supabase Edge Function
REST API   (rate limit + insert)
   │          │
   └────┬─────┘
        ▼
   PostgreSQL  (review_reports table)
```

Reading is harmless → comes straight from the REST API. Writing needs
control (the 3-per-day limit) → goes through the Edge Function.

See `ARCHITECTURE.md` for the full technical detail.

---

## Setup — 6 steps

### 1. Create a Supabase project

1. https://supabase.com → create a free account → **New Project**.
2. Pick a name and database password, choose a region, create.
3. Project provisioning takes 1-2 minutes.

### 2. Set up the table

In the Supabase dashboard open the **SQL Editor**, paste the contents of
`supabase/schema.sql` and click **Run**. This sets up:

- The `review_reports` table (with the two-stage time fields)
- Row Level Security: anyone can read, no one can modify/delete
- Direct INSERT closed — writing happens only through the Edge Function
- `check` constraints: nonsense values are rejected at the database level

### 3. Deploy the Edge Function

The function in `supabase/functions/submit-report/` handles write
requests: it hashes the IP, checks how many records came from that IP in
the last 24 hours, and inserts the record if there are fewer than 3.

With the Supabase CLI:

```
npm install -g supabase
supabase login
supabase link --project-ref PROJECT_REF
supabase functions deploy submit-report
```

Find `PROJECT_REF` in the Supabase dashboard under Project Settings →
General.

### 4. Get the keys

In the Supabase dashboard → **Project Settings → API**:

- **Project URL** — `https://xxxxx.supabase.co`
- **anon public** key — a long `eyJ...` string

### 5. Edit index.html

In `index.html`, find the config lines at the top, replace them with your
own values, and save:

```js
const SUPABASE_URL  = 'YOUR_SUPABASE_URL_HERE';
const SUPABASE_ANON = 'YOUR_SUPABASE_ANON_KEY_HERE';
```

### 6. Publish on GitHub Pages

1. Create a new **public repository** on GitHub.
2. Upload `index.html`, `README.md`, `ARCHITECTURE.md` and the
   `supabase/` folder.
3. In the repo go to **Settings → Pages** → Source: `Deploy from a
   branch`, branch `main`, folder `/ (root)` → **Save**.
4. After 1-2 minutes the site is live:

```
https://YOUR-USERNAME.github.io/REPO-NAME/
```

---

## Spam / abuse protection

Four layers. Philosophy: make it not worth the effort + make sure it does
no harm even if it gets through.

1. **Frontend limit** — 3 entries per day in the same browser. The form
   locks when reached. Stops accidental double-submits and lazy spam.
2. **Edge Function + IP limit** — the real guarantee. 3 entries per day
   per IP, enforced at the database level. Cannot be bypassed by clearing
   the browser.
3. **`check` constraints** — nonsense values (negative time, more than 60
   days) can never enter the database.
4. **Median** — since the headline metric is the median, a few fake
   records cannot distort the statistics.

---

## FAQ

**Is it safe to publish my anon key?**
Yes. The `anon` key is public by design. Don't confuse it with the secret
key (`service_role`) — never put that in the frontend; it is only used
inside the Edge Function, server-side.

**Can someone modify existing data?**
No. Row Level Security only grants read and (via the Edge Function)
insert permission. UPDATE and DELETE are open to no one. Only you, as the
panel owner, can edit through the Supabase dashboard.

**Why is there no login?**
The value of a crowdsourced project is easy data entry. A login wall
reduces contribution. If spam becomes a proven problem, optional login
will be considered later.

**What does it cost?**
The free tiers of Supabase and GitHub Pages are more than enough for this
scale.

---

## Next steps (v2 candidates)

- Google Play support
- Country / region filter (review time varies by region)
- Monthly trend chart (is Apple speeding up or slowing down)
- Category-based filtering
- Optional GitHub login (only if spam becomes chronic)
