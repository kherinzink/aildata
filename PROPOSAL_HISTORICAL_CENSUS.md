# Proposal: Historical Census & Net-Flow Time-Series Analytics (Module 5)

> **Status:** Implemented (`worker/src/analyticsTimeSeries.ts`, `migrations/0009_analytics_indexes.sql`, `POST /api/analytics/timeseries`, `POST /api/analytics/compare`, and `src/views/AnalyticsView.tsx`).

## 1. Purpose & Motivation
The v1 **Analytics** tab (`src/views/AnalyticsView.tsx`) provides point-in-time cohort slicing, cross-tabulations, length-of-stay distributions, facility transfer flows, and legal/charge outcomes. However, analysts and researchers also need to understand **how custody population and throughput evolve over arbitrary multi-year windows** — beyond the Dashboard's rolling 6-month trend cards.

This proposal defines **Module 5: Historical Census & Net-Flow Time Series**, designed to run efficiently on Cloudflare Workers and D1 SQLite while remaining compatible with Aildata's 1-year ephemeral retention policy.

---

## 2. Core Analytical Capabilities

### A. Active Custody Census Over Time (Daily / Weekly / Monthly Headcount)
- Computes the exact number of detainees **actively held in GCJ** on each date bucket `t` across a user-selected range `[startDate, endDate]`.
- Uses two data sources seamlessly:
  1. **Recent / Unpurged Window (exact from `detentions`):** Counts distinct `detainee_id` where `book_date_gcj <= t` AND `(departure_date IS NULL OR departure_date > t)`.
  2. **Historical / Post-Purge Window (from `aggregate_rollups`):** For dates older than the 1-year retention TTL (where raw `detentions` were purged), reads preserved daily snapshots (`aggregate_rollups.total_active`, `total_released`, `with_penpal`) so multi-year census charts remain continuous without retaining expired PII.

### B. Bookings vs. Departures (Net-Flow Waterfall / Dual-Series Chart)
- For each time bucket (`day`, `week`, or `month`):
  - **Bookings (`+in`):** Count of stays with `book_date_gcj` in bucket `t`.
  - **Departures (`-out`):** Count of stays with `departure_date` in bucket `t`.
  - **Net Flow (`in - out`):** Immediate visual indicator of facility growth vs. draw-down periods.

### C. Repeat Bookings & Returnee Rate (`stay_count > 1`)
- Tracks the share of bookings each month belonging to individuals with a prior detention stay in `detentions`.
- Includes breakdown of median days between prior departure and re-booking, plus drill-down into repeat-booked detainees.

### D. Period-over-Period Comparison Mode
- Allows selecting two custom windows (e.g., **Period A: Jan–Jun 2025** vs. **Period B: Jul–Dec 2025**) to compare:
  - Peak & average daily census
  - Total bookings, departures, and net change
  - Median length of stay (`days_in_gcj`)
  - Uncharged share (%) and top origin countries/agencies

---

## 3. Proposed API Contract (`worker/src/analyticsTimeSeries.ts`)

All endpoints strictly enforce `authUser.role === 'admin' || authUser.role === 'analyst'` (`403 Forbidden` for `viewer`).

| Method & Path | Description |
| :--- | :--- |
| `POST /api/analytics/timeseries` | Accepts `{ filter: AnalyticsFilter, startDate, endDate, granularity: 'day' \| 'week' \| 'month' }` and returns `{ series: TimeSeriesPoint[], sourceBreakdown: { liveCount, rollupCount }, repeatBookingSummary }`. |
| `POST /api/analytics/compare` | Accepts `{ filter: AnalyticsFilter, periodA: { start, end }, periodB: { start, end } }` and returns side-by-side summary KPIs + delta percentages. |

### Performance & D1 Query Strategy
- Avoids SQLite recursive CTE blowups on large date spans by:
  - Enforcing a maximum range per granularity (`day`: max 180 days; `week`: max 104 weeks; `month`: max 60 months).
  - Running a single range-filtered query over `detentions` (`book_date_gcj <= endDate AND (departure_date IS NULL OR departure_date >= startDate)`), then sweeping bucket deltas (`+1` on booking date, `-1` on departure date) in O(N + B) linear time inside the Worker!
  - Adding a covering index on `detentions(book_date_gcj, departure_date)` in a follow-up migration (`migrations/0009_analytics_indexes.sql`).

---

## 4. Security & Privacy Considerations
- **RBAC:** Restricted to `analyst` and `admin` roles.
- **No PII Retention Conflict:** Multi-year historical trends beyond 365 days rely exclusively on anonymized `aggregate_rollups` counts (zero expired detainee PII retained).
- **Drill-Down Governance:** Clicking a live-window time bucket (e.g., "Bookings in Nov 2026") reuses the audit-logged `POST /api/analytics/drilldown` endpoint (`ANALYTICS_DRILLDOWN_ACCESSED`). Historical rollup-only buckets (> 1 year, post-purge) disable drill-down cleanly with an explanatory indicator.

---

## 5. Phased Delivery Estimate
1. **Phase 5A:** Worker sweep-line time-series engine (`POST /api/analytics/timeseries`) + `aggregate_rollups` stitch + unit tests.
2. **Phase 5B:** Dual-series **Bookings vs. Departures** & **Active Census** charts in `AnalyticsView.tsx` + **Repeat Bookings** summary card.
3. **Phase 5C:** **Period-over-Period Comparison** selector (`POST /api/analytics/compare`) + `migrations/0009_analytics_indexes.sql`.
