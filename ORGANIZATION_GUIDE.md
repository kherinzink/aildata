# Aildata — Organization & Leadership Guide

**Audience:** Non-profit directors, board members, legal partners, and volunteer coordinators  
**Purpose:** A plain-English overview of how Aildata is structured, how it manages detention and penpal records, and how it protects sensitive data.

*(For technical specifications, schemas, and deployment commands, see [TECHNICAL_ARCHITECTURE.md](TECHNICAL_ARCHITECTURE.md) and [SECURITY_REVIEW.md](SECURITY_REVIEW.md).)*

---

## 1. Overview

**Aildata** is a cloud-hosted workspace for desktop computers and mobile phones that manages detention, legal, transfer, and penpal records. It pairs the familiarity of a spreadsheet view with structured profiles, strict access controls, tamper-proof accountability, and automatic privacy cleanup. The app header reads **Abide In Love - Database** with a rolling scripture quote subtitle that rotates through 12 curated verses on each page load (collapsed by default on mobile phones with a tap-to-show toggle), and each user can switch between Light and Dark mode (both stored strictly as non-sensitive personal browser settings).

---

## 2. How the System Works

Every action in Aildata passes through three layers:

```mermaid
flowchart LR
    L1["1. Workspace"] --> L2["2. Security Gatekeeper"]
    L2 --> L3["3. Cloud Database"]
```

1. **Workspace:** The web and mobile interface (**My Penpals**, **Dashboard**, **Penpal Coord**, **Change Reports**, **Analytics**, **Spreadsheet Grid**, **Import File**, **Add Record**, and **Admin**). Each user only sees the screens permitted by their role.
2. **Security Gatekeeper:** A private cloud server that checks the user's sign-in status, multi-factor authentication, and role before any request touches the database.
3. **Cloud Database:** A centralized, structured vault holding case records, user accounts, and security logs—replacing scattered spreadsheet files.

---

## 3. How Information Is Organized

Rather than storing everything in one wide table, the database separates data into three parts:

1. **Original Import Archive:** Saves an exact copy of every imported spreadsheet row (Excel, ODS, or CSV) so unusual columns or side notes are never lost.
2. **Connected Case Profiles:** Automatically organizes each row into linked records:
   - **Detainee Profile:** Full name, federal **ICE A-Number** (a lifetime 7-to-9-digit identifier), country of origin, age, sex, and race.
   - **Detention Stays:** Arrival/booking date, local county jail **Jacket Number** (assigned per stay, so it can differ between stays), departure date, housing cell, prior facility days, transfer origin/destination (keeping real physical facilities—including the system's tracked **"Here"** facility, which defaults to *"This Facility"* until named by an Administrator and powers **over-capacity alerts** when its Maximum Capacity is configured, plus optional publicly known **Maximum Capacity** on other canonical facilities and saved facility aliases so nicknames stay consistent—separate from **Exit Outcomes** like *Transferred*, *Released / Bond*, or *Removed / Deported* and companion free-text origin/destination notes *Came From Note* and *Sent To Note*), and delivering agency. Multiple stays for the same person are tracked separately under one profile.
   - **Charges & Legal Outcomes:** Individual charges, immigration judge orders, decision dates, and habeas notes—with days detained and post-decision wait times calculated automatically.
   - **Penpals & Correspondence:** Active penpal assignment (linked to a registered volunteer account via searchable volunteer picker or recorded as a free-text name), former/disabled penpal history, chronological outreach check-in notes, and prior-facility notes. Reassigning or clearing a penpal preserves the previous volunteer in history rather than overwriting them. During spreadsheet imports, penpal cells containing a volunteer's verified account email auto-link automatically (plain volunteer names stay unlinked until bound by an analyst or administrator in the Legacy Linker, preventing display-name spoofing).
3. **Accounts, Audit Logs & Anonymous Summaries:** Stores team credentials, the permanent activity log, and zero-PII daily and monthly anonymous rollup summaries.

---

## 4. Keeping Imports Accurate

When staff upload an updated spreadsheet, Aildata runs five steps before saving:

1. **Column & Formula Cleanup:** Maps varied header names automatically (e.g., `COO` or `Country of Origin` → Country) and strips broken spreadsheet artifacts (`#REF!`, `#N/A`, `"Unclear: ..."`, and rolling `=TODAY()` / conditional `TODAY()` dates). Every uploaded file is tracked as its own timestamped import batch with a per-row audit report in Admin.
2. **Person Matching:** Matches people primarily by **ICE A-Number + Full Name**, plus **Active-Custody Jacket Number** when both records are currently in custody (since a jail cannot assign the same active Jacket Number to two people at once), falling back to **Full Name + Country** (with concurrent-custody and time-aware age checks) when an A-Number is absent. Historical departed Jacket Numbers are never used alone to merge records, preventing mix-ups when a jail recycles numbers after release.
3. **Single-Concurrent-Custody Protection:** One person can never hold two open in-custody stays at once. If a person currently has an open stay (no departure date), newer roster uploads update that existing stay instead of creating a duplicate detention.
4. **Side-by-Side Human Review:** Potential updates, repeat stays, and A-Number/name conflicts pause for a side-by-side comparison (Current Database vs. Incoming File). Analysts choose whether to keep the existing record, merge updates, create a separate person, or manually edit individual fields—and on **Repeat Bookings**, a contextual banner surfaces the prior stay's exit outcome so analysts can carry forward prior legal proceedings onto the new stay in one click when the detainee remained in the US (leaving legal fields fresh for new entries after removal)—with every manual override permanently logged.
5. **Origin, Destination & Facility Cleanup:** For both *Came From* and *Sent To*, known facility nicknames, explicit facility names (such as *Detention Center*, *Processing Center*, *Staging Facility*, or *County Jail*), and standard US location formats (`"City, ST"`, `"City ST"`, `"Facility (ST)"`) are recognized automatically while preserving any attached notes in companion note fields (*Came From Note* and *Sent To Note*). Unrecognized text is safely set aside in **Unmapped Destinations** or **Unmapped Origins** rather than polluting the facility directory; analysts can pair a facility, exit outcome, and note together, mark non-facility origin notes as note-only, teach aliases for future imports, merge duplicate spellings, or losslessly unmap mistaken canonical facilities back into notes with explicit confirmation.

---

## 5. Access, Security & Accountability

### Closed, Invite-Only Access
- **No public sign-up:** Unauthenticated visitors cannot create accounts or claim administrator access, even on a brand-new installation. The very first administrator is provisioned offline through direct infrastructure access.
- **Private invitation links:** Administrators invite teammates by email and role, generating a 7-day, single-use link whose secret token is stripped from browser history and never written to server logs. Administrators never see or manage another user's password.

### Role Separation
Every account has one server-enforced role:

| Role | Access | Restrictions |
| :--- | :--- | :--- |
| **Penpal** | Dedicated **My Penpals** workspace showing only their matches (defaults to *In Custody*; filters for *Matched*, *Former*, and *All*), their own Penpal Group badge (name/color only), inline recent log notes and recent logged amounts on each card, logging outreach check-in notes, **submitting data change reports** (A#, Country of Origin, EOIR Case Status), and **logging commissary/support amounts** (Commissary, IC Solutions, Goldpass, Other) on current (Matched) records, plus read-only aggregate **Dashboard** charts. | Cannot view unmatched detainees, other volunteers' notes or group rosters, internal reviewer notes on change reports, Spreadsheet Grid, Penpal Coord, Analytics, Change Reports review, Facility Cleanup, imports, or exports; cannot log notes or reports on *Former* matches. |
| **Viewer** | Read-only **Dashboard** and **Spreadsheet Grid**. | Cannot participate as a penpal, access My Penpals, view or manage Penpal Groups, submit/view Change Reports or Support Reports, edit records, log notes, use Facility Cleanup, import files, view raw imports, open Analytics, or run exports. |
| **Penpal Coordinator** | **Dashboard**, **My Penpals** (if participating in outreach), **Penpal Coord** workbench (matching within their group using registered in-group accounts, volunteer caseloads for their group members, audited mailing CSV export of their group, **Support Reports** totals for their group), read-only **Groups** tab, logging outreach notes / change reports / support amounts on in-group or own active matches, and **Spreadsheet Grid** (correspondence columns editable for in-group matches). Coordinators only see detainees matched to penpals in the color-themed group(s) they belong to; an admin or analyst creates groups and assigns penpals and coordinators to them. | Cannot see ungrouped/other-group detainees, assign free-text (non-account) penpal names, use Analytics or Facility Cleanup, review Change Reports or view internal reviewer notes on them, import files, add records, edit legal/booking fields, manage user accounts, link legacy names, or view audit logs. |
| **Analyst** | Coordinator access (without group scoping) plus **Analytics** (Cross-Tab Pivots, Length of Stay, **Facility Transfer Flows & Exit Outcomes**, Legal & **Post-Decision Bottleneck Watchlist**, Historical Census & **Exit Outcomes Over Time**, **Outreach & Support Analytics**, **Data Completeness QA Scorecard**, and safe **PII-stripped Aggregate / Pseudonymized Exports**), **Origin, Destination & Facility Cleanup** (attributing/splitting unmapped destinations and origins, setting publicly known **Maximum Capacity** on canonical transfer facilities, managing facility aliases, merging duplicates, and losslessly unmapping mistaken entries), creating/recoloring/deleting **Penpal Groups** and assigning penpals and coordinators to them, **Legacy Linker**, **Change Reports** review queue (approve and apply, or reject, penpal-submitted corrections), **Import File**, **Add/Edit Records** (all non-calculated fields in both the Spreadsheet Grid and the Detainee Profile **✏️ Edit** view), raw imports, and full audited **Exports**. | Cannot rename/designate the **Tracked ("Here") Facility** or change its capacity, hide/unhide or view admin-hidden correspondence notes, delete support reports, manage users or sessions, view security audit logs, inspect admin entity/import reports, delete datasets, reset data, or run retention purges. |
| **Administrator** | Full access, including configuring the **Tracked ("Here") Facility** name & public **Maximum Capacity** (driving over-capacity alerts on the Dashboard and Historical Census), **hiding inappropriate correspondence notes from all other users**, deleting support reports, **Team Directory & Active Sessions**, **Audit Logs**, **Import Reports & Entity Inspector**, **Data Cleanup**, and **Retention Maintenance**. | Safeguards prevent deleting or locking out the last active administrator, or deleting/converting the Tracked ("Here") Facility. |

### Mandatory Multi-Factor Authentication (MFA)
Every user—regardless of role—must enroll a second login factor before accessing any record:
- **Passkey (1 Click):** Uses the fingerprint, Face ID, or PIN already on a laptop or phone—no separate app or code entry required.
- **Authenticator App (QR Code):** Works with any standard 6-digit authenticator app on desktop or mobile (Apple Passwords, Bitwarden, 1Password, Microsoft Authenticator, Authy, Google Authenticator, etc.—no Google account needed). The QR code is generated offline inside the browser so the setup secret never leaves the device.
- *(Optional)* **Sign in with Google** can be enabled alongside password/Passkey login while remaining restricted to invited emails.

### High-Risk Confirmations & Offboarding
- **Friendly Display Names:** Every user can set or update their own friendly display name during invite activation or from **Account & Security**, and Administrators can update any teammate's display name from the Team Directory—automatically keeping active linked penpal rosters in sync.
- **Step-Up Re-Authentication:** High-impact administrative actions (database resets, dataset deletion, removing users, terminating an Administrator's active session, resetting credentials, or creating/modifying Administrator accounts) require fresh identity confirmation within the last 10 minutes. Routine tasks such as inviting Viewers or Analysts do not trigger this prompt.
- **Active Session Controls & Instant Offboarding:** Administrators can view all active device sessions across the team (or for a specific user) and selectively or bulk-terminate sessions at any time. Suspending or deleting an account immediately ends all active sessions, cancels any unused invitation links, and automatically ends any active penpal matches linked to that account.

### Tamper-Proof Activity Log
Aildata records sign-ins, failed login attempts, lockouts, role/status changes, exports (including **controlled aggregate & pseudonymized analytics exports**), import overrides, **tracked facility name/capacity updates, penpal group and membership changes, facility/destination cleanup actions, change-report submissions and decisions, support-amount entries, note hiding**, and exact **before-and-after field edits**. Database rules block any modification or deletion of past log entries—even by an administrator.

---

## 6. Automatic 3-Year Data Retention

To limit how long sensitive personal data is held while supporting multi-year penpal correspondence:
- **Daily & Monthly Anonymous Rollups:** Every night at 3:00 AM UTC, Aildata saves zero-PII daily snapshots (active headcount, penpal count, tracked facility capacity, and active demographic breakdowns) and monthly summaries (bookings, departures, exit outcomes, length-of-stay medians, 4-year age groups, and aggregate support totals), automatically collapsing small groups of 1–4 people into *"Other / <5"* so multi-year trends remain available without risking re-identification. Administrators can verify archive health on the Maintenance card, and permanent rollups are preserved by default during relational resets.
- **3-Year Cascading Purge:** Completed stays where the person left the facility more than three years ago—along with their charges, legal notes, penpal assignments, outreach check-in notes, **support amounts, change reports**, raw import rows, and profiles with no remaining recent stays—are automatically deleted.
- **Active Protection:** People currently in custody, or who left the facility less than three years ago, are never removed by the automated sweep.
