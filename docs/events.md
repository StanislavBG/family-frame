# Events

End-to-end guide to the Events app: household address and consent, the event schema, the household and service APIs, calendar linking, preference learning, and the local pipeline that finds events. Code: `shared/household.ts`, `shared/events.ts`, `shared/events-preferences.ts`, `server/household-*.ts`, `server/events-service*.ts`, `server/apps/events.ts`, `server/service-token.ts`, `client/src/lib/events.ts`, `client/src/components/events/`, `services/events-pipeline/`. Pipeline setup details: `services/events-pipeline/README.md`.

## Contents

- [1. Overview](#1-overview)
- [2. Consent and privacy](#2-consent-and-privacy)
- [3. Event schema](#3-event-schema)
- [4. Household API (`/api/events/*`)](#4-household-api-apievents)
- [5. Service API (`/api/service/events/*`)](#5-service-api-apiserviceevents)
- [6. Calendar linking rules](#6-calendar-linking-rules)
- [7. Preference learning](#7-preference-learning)
- [Browse model (filters and day view)](#browse-model-filters-and-day-view)
- [UI (layout, actions, tokens)](#ui-layout-actions-tokens)
- [8. Pipeline](#8-pipeline)

## 1. Overview

```
household (browser, Clerk session)
   |  address + "share with events service" toggle, responses, feedback
   v
Family Frame (Express + Firebase RTDB, on Replit)
   |  /api/service/events/*   (ff_svc_ token, consent re-checked per call)
   v
local pipeline (operator's machine, cron, Node 22)  services/events-pipeline/
   |-- Haiku via Session Manager Tasks (read-only web tools): search, extract, explain
   '-- Nominatim (OpenStreetMap): geocode the address for distances
```

- Households never talk to the pipeline. The pipeline polls Family Frame, publishes recommendations back, and keeps its own SQLite state (`EVENTS_DB_PATH`).
- Runs on the operator's Claude subscription, not on Replit.
- Data in RTDB: `householdProfiles/<uid>` (address, consent, `consentLog`), `eventRecs/<uid>`, `eventFeedback/<uid>`, `eventPrefs/<uid>`, `eventRunMeta/<uid>`.

## 2. Consent and privacy

Address (`PUT /api/household/address`, schema `householdAddressSchema`): `line1`, `city`, `country` required; `line2`, `region`, `postalCode`, `timezone` optional. Stored only at `householdProfiles/<uid>`. City and country are also copied to `settings.location` (weather and connections read that); the street address is not.

Consent (`PUT /api/household/events-sharing {enabled}`): the toggle shows `EVENTS_SHARING_CONSENT_TEXT` (version `EVENTS_SHARING_CONSENT_VERSION`). Every grant and revoke appends to `householdProfiles/<uid>/consentLog` (`at`, `action`, `consentVersion`). If the address becomes incomplete while sharing, sharing is revoked and logged.

| Shared with the service | Never leaves Family Frame |
| --- | --- |
| Street address and timezone | Names, birthdays, photos, messages, mailbox, datasets, media |
| Member ages (whole years, no names or birthdays) | Anything else in the household's data |
| Event preferences, feedback, learned weights | The service token is never sent to households |
| Own recommendations, response state, calendar busy intervals (no titles) | |

Inside the pipeline, the exact address is used only for geocoding and distances. LLM prompts get city and area only: never the street address, names or birthdays.

Revoke: the toggle off stops new recommendations immediately (the household drops out of `GET /api/service/events/households`; per-household service routes answer 404). The next discover run deletes the household's local address, profile and recommendations and drops any queued push. Shared canonical events stay (they hold no household data).

Erase: `DELETE /api/events/data` removes `eventRecs`, `eventFeedback`, `eventPrefs` and `eventRunMeta` for the household. Calendar entries already created are left alone.

## 3. Event schema

`ffEventSchema` in `shared/events.ts` (`schemaVersion: 1`, strict, max 20000 bytes of JSON). Key fields:

| Field | Notes |
| --- | --- |
| `id`, `fingerprint` | id `[A-Za-z0-9_-]{1,80}`; fingerprint is the dedupe key |
| `title`, `summary` (280), `description` (5000) | |
| `category` | one of `EVENT_CATEGORIES` (parks-outdoors, nature-animals, kids-activities, baby-toddler, sports-fitness, arts-culture, music-performance, museums-learning, festivals-fairs, faith-church, food-markets, community-volunteering, holiday-seasonal, family-entertainment, other); `tags[]` max 20 |
| `schedule` | `timezone`, `start`, `end?`, `allDay`, `recurrenceText?`, `occurrences[]` (max 50) |
| `location` | venue, address, city, country (required), `lat`/`lon`, `setting` (indoor/outdoor/mixed/unknown), `online`, accessibility and parking notes |
| `cost` | `isFree`, `admission` (optional: `free`, `donation`, `paid-entry`, `ticketed`), currency, min/max price, `priceText`, `ticketRequired`, `registrationRequired`, https URLs. When `admission` is absent the pipeline derives it: `ticketed` if `ticketRequired`, else `free` if `isFree`, else `paid-entry` |
| `audience` | `ageBands[]` (baby ... senior, all-ages), `ageMin/Max`, `familyFriendly`, `strollerFriendly`, `languages` |
| `organizer`, `media` | optional |
| `sources[]` | 1-10 https sources with `kind` (official, listing, social, news, other) and `retrievedAt` |
| `status`, `statusNote` | `scheduled`, `tentative`, `postponed`, `rescheduled`, `cancelled`, `sold-out`, `moved-online`, `ended` |
| `updates[]` | append-only change history (max 50): `at`, `kind`, `summary`, optional `field`, `before`, `after`, `sourceUrl`. The UI shows it as a timeline |
| `verification` | `lastCheckedAt`, `lastChangedAt?`, `checkCount`, `confidence` 0-1 |
| `firstSeenAt` | |

`updates[].kind`: `cancelled`, `postponed`, `rescheduled`, `time-changed`, `venue-changed`, `price-changed`, `sold-out`, `announcement`, `details-changed`, `reinstated`.

Per-household wrapper (`recommendationInputSchema`): `event`, `whyForHousehold`, `whyForChildren?`, `highlights[]`, `tips[]`, `matchScore` 0-1, `matchReasons[]`, `distanceKm?`, `travelMinutes?`, `tripType?`, `driveMinutes?`, `trip?`. Batches of up to 50 per PUT. Household response states: `new`, `interested`, `going`, `maybe`, `not-interested`, `dismissed`. `SAMPLE_EVENT` in `shared/events.ts` is a full example. Unchanged re-publishes are no-ops; `new` and `dismissed` recommendations are pruned 30 days after the event ended.

Close to home (`closeToHome`, boolean on household items): true when the event is not online, not a trip idea, and either within 5 miles (8.05 km, `CLOSE_TO_HOME_MILES` / `CLOSE_TO_HOME_KM`) of home or in the household's own city. The rule lives in `shared/events-proximity.ts` (`isCloseToHome`; city names are compared canonically, ignoring case, accents and a trailing region). It is derived at read time by `GET /api/events/items` and `GET /api/events/items/:eventId` from the household's city and country, so it is never stored and the street address is not involved. The app shows a "Close to home" chip and filter.

Trip fields (`shared/events.ts`): `tripType` is `local`, `half-day`, `day-trip` or `weekend`; `driveMinutes` (0-600) is the estimated drive from the household. `trip` (`tripSchema`) is present only on trip ideas and must match `tripType`: `type` (`half-day`, `day-trip` or `weekend`), `driveMinutes`, `nights` (weekend 1-2, day trip and half-day 0), `itinerary[]` (1-3 days, exactly 1 for a half-day outing; each a `label` and 1-10 timed `items` of kind drive, activity, meal, rest, lodging or other), `lodging[]` (weekend 1-3 options with name, area, `priceText` and https `url`; day trips and half-day outings have none) and optional `bestFor`. A half-day outing (3-5 hours) stays within a 45 minute drive. Trips are research only: the pipeline never books anything, it links to pages the household can open.

Planned visit (`plan.visit`, `visitPlanSchema`): `{start, end}` as local wall-clock times without an offset (`YYYY-MM-DDTHH:MM:SS`), on the same date, end after start, at most 12 hours. It is the part of the day the household intends to go. The server also rejects a visit on a day the event does not run or outside that day's known opening hours (400).

Visit preferences (in `eventPrefs`, `PUT /api/events/preferences`): `visitBlockMinutes` (60-240, default 150), `visitEarliest` (`HH:MM`, default `10:00`) and `visitLatestEnd` (`HH:MM`, default `18:00`). They shape the suggested block (section 6).

Ticket and trip preferences (also in `eventPrefs`): `maxTicketPrice` (0-5000, default 500) is the highest cheapest-ticket price accepted for ticketed shows, and `tripsEnabled` (default true) turns trip ideas on or off for the household.

Everyday avoid places (also in `eventPrefs`): `everydayAvoidPlaces` (up to 20 place names, each 1-80 characters, default empty) are cities kept out of everyday recommendations (events, classes, close-to-home). They apply to everyday picks only: trip ideas may still go there, and half-day research names them as welcome destinations.

## 4. Household API (`/api/events/*`)

Signed-in session (Clerk headers), implemented in `server/apps/events.ts` over `server/events-service.ts`. Address and consent routes live in `server/household-routes.ts` and are session-only (403 for PATs and the service token): `GET /api/household/profile`, `PUT /api/household/address`, `PUT /api/household/events-sharing`.

| Route | Purpose |
| --- | --- |
| `GET /api/events/status` | `sharingEnabled`, `addressComplete`, `lastPublishedAt`, counts (new, going, interested, changed) |
| `GET` / `PUT /api/events/preferences` | stated preferences (liked/avoided categories, `maxDistanceKm` default 30, `everydayAvoidPlaces`, budget, days, times, languages, notes) |
| `GET /api/events/feedback?since&limit` | the append-only preference audit log |
| `DELETE /api/events/data` | erase all events data (204) |
| `GET /api/events/items?from&to&include=all` | recommendations; hidden (not-interested, dismissed, withdrawn) only with `include=all` |
| `GET /api/events/items/:eventId` | one recommendation |
| `POST .../response` | `response`, optional `addToCalendar`, `visibility`, `people`, `reason`, `visit` (`{start, end}`, see `plan.visit` in section 3) |
| `POST .../feedback` | `signal`, optional `reason` (max 280) |
| `PATCH .../plan` | `occurrenceStart`, `notes`, `people`, `visibility`, `visit` (at least one) |
| `POST .../seen` | clears the unseen-change flag (204) |
| `GET /api/map-tiles/:z/:x/:y.png` | OpenStreetMap tile proxy for the places map (`server/map-tiles.ts`); signed-in session; not under /api/events |

## 5. Service API (`/api/service/events/*`)

Only for the pipeline. Auth: `Authorization: Bearer ff_svc_...`. The server compares the token's SHA-256 against `EVENTS_SERVICE_TOKEN_SHA256` (Replit Secret, timing-safe, see `server/service-token.ts`). Unset or malformed hash rejects every token, which disables the service API. The `ff_svc_` service token reaches only `/api/service/events/` and `/api/service/inbox/` (household email delivery, see `docs/household-email.md`); every other `/api/service` request gets 403 (`isServiceTokenPathAllowed` in `server/auth.ts`). Mint a token and its hash with the one-liner in `services/events-pipeline/README.md`; rotate by minting a new pair and updating both sides.

Two failures look alike but mean different things:

| Status | Body | Meaning | Operator action |
| --- | --- | --- | --- |
| 503 | `Service API not configured` | `EVENTS_SERVICE_TOKEN_SHA256` is unset or malformed on the server | set the Replit secret to the 64-hex SHA-256 and republish |
| 401 | `Invalid service token` | the server has a hash, but the token's SHA-256 does not match it | re-mint the pair, update both the Replit secret (then republish) and `FF_SERVICE_TOKEN` in the env file |

Consent is checked on every per-household route: a household that is not currently sharing is a plain 404.

| Route | Purpose |
| --- | --- |
| `GET /api/service/events/households` | sharing households: `householdId`, `homeName?`, `address`, `timezone?`, `memberAges`, `memberAgesAhead` (whole years as of today + 90 days, so a child about to have a birthday is ranked by her coming age), `preferences` (including `everydayAvoidPlaces`), `learned`, `lastPublishedAt`, `consentVersion` |
| `GET .../households/:id/state?feedbackSince=` | existing recommendations (id, fingerprint, title, start/end, category, status, response, feedback, `calendarLinked`, `withdrawn`), calendar `busy` intervals for the next 90 days, feedback, preferences, `learned` |
| `PUT .../households/:id/recommendations` | upsert a batch (`runId`, `recommendations[]`); the household cap is 400 active |
| `DELETE .../households/:id/recommendations/:eventId` | withdraw (hide) a recommendation |
| `POST .../households/:id/runs` | record a run (`runId`, `kind` discover/refresh, `startedAt`, `finishedAt`, `stats`) |

## 6. Calendar linking rules

Implemented in `server/events-service.ts` using `calendar-service.ts`.

- `going` creates a calendar entry by default; `interested` and `maybe` only when `addToCalendar: true`. Source is `{app: "events", refId: eventId}`.
- Visibility is `Private` unless the household picks `Shared`; changing it later (response or plan) updates the entry's `type`.
- `not-interested` and `dismissed` delete the linked entry.
- `plan.occurrenceStart` picks which occurrence of a recurring event the entry uses; `plan.notes` and `people` flow into the entry.
- The entry uses `plan.visit` (its date, start and end time) when set; otherwise the chosen occurrence, otherwise the event's main schedule. Setting `visit` through the response or plan route updates a linked entry. Choosing another occurrence through `PATCH .../plan` drops a visit planned for a different day.
- When a response creates an entry and no visit was sent, the server suggests one for long day windows (`dayWindows` and `suggestVisit` in `shared/events-visit.ts`, shared with the client):
  - The window is the chosen occurrence's day, else the next upcoming day, else the first. Days with no known hours count as 09:00-17:00.
  - If the window is no longer than `visitBlockMinutes` + 30 minutes, no visit is set and the whole window is used.
  - Otherwise the block is `visitBlockMinutes` long, kept between `visitEarliest` and `visitLatestEnd` (if that range is under 60 minutes, the window's own hours are used).
  - It starts at `visitEarliest` (rounded up to 30 minutes); only afternoon as a preferred time starts at 14:00, only evening ends at the latest end.
  - The block is moved back so it ends inside the range.
- Pipeline changes sync to the entry: cancelled sets it cancelled (reinstated clears it); a schedule change moves the dates unless the household chose a specific occurrence or a visit. A schedule change never moves a visit.
- If the household deletes the entry, the link is dropped and never silently recreated; only an explicit `addToCalendar: true` recreates it.
- Erasing events data and revoking consent leave calendar entries alone.

## 7. Preference learning

Every response and feedback appends to `eventFeedback/<uid>` (id, `at`, `eventId`, `signal`, optional reason, and a `snapshot` of title, category, tags, `isFree`, distance, weekday, age bands). Entries are stored as RTDB objects, and RTDB drops empty arrays (an empty `tags` or `ageBands` comes back missing). So `listFeedback` in `server/events-service.ts` reads every entry through `feedbackEntrySchema` (which defaults the arrays) and skips, with a warning, any entry that still fails. Never read the raw RTDB value as a `FeedbackEntry`; the 2026-10-16 outage came from doing that. The log is the audit trail; weights are recomputed from it by `aggregatePreferences` in `shared/events-preferences.ts`.

| Signal | Weight |
| --- | --- |
| `more-like-this` | +1.5 |
| `liked`, `response:going` | +1 |
| `relevant`, `response:interested` | +0.5 |
| `response:dismissed` | -0.25 |
| `not-relevant`, `response:not-interested` | -0.75 |
| `disliked` | -1 |
| `less-like-this` | -1.5 |

Weights decay with a 120-day half-life. Category sums are normalised with `tanh(sum / 3)` to -1..1; stated liked categories add +0.6, stated avoided categories force -1. Tags get half weight (top 30 kept). Output also has `freePreference`, `preferredWeekdays`, `maxDistanceKm` and up to 6 human lines ("Likes: ...") shown in the app as what has been learned. The service API returns this as `learned`.

Household profile (`shared/events-profile.ts`, `householdProfile(memberAges)`): life stages (`baby`, `toddler`, `preschool`, `school-age`, `teen`, `adults-only`, `multi-generational`) and up to 3 plain lines such as "Household: 2 adults and a toddler (1-2)." They come from the member ages the service API already shares, so there is no new personal data and no consent change. The lines go into the explain and trip prompts together with `PROFILE_GUIDANCE`: the profile and preferences are hints, not filters, and the model should still include some ideas outside them.

## Browse model (filters and day view)

Client-only; no API change. Logic is pure and unit-tested in `client/src/lib/events-filters.ts` (groups, defaults, `parseBrowse`, `matchesFilters`, `matchesSearch`, `kindCounts`, `responseCounts`, `dayAllowed`, `QUICK_PICKS`); the controls are `components/events/events-discovery-bar.tsx` and `components/events/events-header.tsx`, rendered by `pages/events.tsx`.

Filter groups. Each group answers one question and the groups combine (all must match):

| Group | Meaning | Choices |
| --- | --- | --- |
| Search | Free text | Every word must appear in the title, summary, venue, city or organizer; case- and accent-insensitive |
| Show | The household's response | All open (default, hides not-interested and dismissed), New, Interested, Going, Not for us |
| When | Days only | Any day, Today, This weekend, Next 7 days, Sat & Sun, Pick dates (a from–to range; the filter changes only on Apply) |
| What | Kind of thing only | Everything, Classes & sign-ups, Half-day outings, Day trips, Weekend getaways (with counts that honour the other groups) |
| How far | Distance only | Any distance, Close to home (5 miles or same city), Nearby (under 45 minutes' drive) |
| Cost | Price | Any price, Free, Paid / Ticketed |
| Topic | `category` | All topics, then one per category in use |
| Who | Household members | Everyone or one person (single select; shown only with 2 or more people); filters by the age fit of `audience` |

Rule: When means days, What means kind and How far means distance. Keep them apart: "Sat & Sun" is things that happen on those days (When), "Weekend getaways" is the trip idea (What), and "Close to home" is never a When or What choice. Trip ideas have no dates, so When does not filter them. A new filter must fit one of these meanings or become its own group.

Browse state (view, filters including search and the picked date range, selected day, month, last open day) is one object kept per browser session under `ff.events.browse.v1` with `useSessionState` and rebuilt through `parseBrowse` (unknown values fall back field by field; Pick dates without a valid range falls back to Any day). The selected day follows When and Quick picks: when the chosen option rules out the current selected day, it moves to the first matching day, searching from today (`applyFilterPatch` in `pages/events.tsx`).

Discovery bar (`events-discovery-bar.tsx`). One row holds the search box and, with 2 or more people, the For picker (Everyone or one person). Below it are four pills, When, What, How far and Cost; each shows its current choice and is highlighted when not at its default. Tapping a pill opens one shared options panel under the row (Pick dates adds two date inputs and an Apply button; the filter changes only on Apply); only one panel is open at a time. The row ends with "X of Y events" and Clear all, which resets every filter. The topic row under the bar is a scrolling list of topic chips (All topics, then one per category in use).

Show tabs (`events-header.tsx`). The Show group is a tab row below the discovery bar and topic row, above the list, each tab with its count; counts honour every other group, search included (`responseCounts`).

Day view. Route `/day/YYYY-MM-DD` inside the Events app (bad dates are rejected by `parseDayParam` and fall back to the overview). It lists that day's existing events grouped by Morning, Afternoon, Evening, Classes you can sign up for, and Open all day (`dayViewSections` in `client/src/lib/events-day.ts`), with a week strip to jump across days (`dayStrip`). Component: `events-day-view.tsx`. Entry points:

- the Day option of the Agenda | Month | Day switch (opens the selected day);
- a day cell in the month grid;
- each date heading in the agenda;
- a bare `/day/YYYY-MM-DD` link.

Back from an event page returns to the day it came from (`lastDay` in the browse state).

Day counts. Each day shows `formatDayCount` text, events and ongoing classes counted apart (for example "18 events · 8 classes", "1 event"; `dayCounts` in `events-day.ts`); the week strip counts events only.

Classes. Helpers live in `shared/events-activity.ts` (`isClassOrLesson`, `needsSignUp`, `isSignUpActivity`, `isOngoingClass`, `signUpUrl`, `audienceGroup`, `suitsPeople`). A class with no dated session (`isOngoingClass`) is not an event on a specific date, so it stays off calendar days: the agenda, month cells and day strip counts leave it out. It appears in the "Classes you can sign up for" section of the day view, and in the classes shelf (`events-classes-shelf.tsx`, grouped For the kids / For grown-ups / For all of us, with the sign-up link). `splitClasses` in `pages/events.tsx` splits the visible items into calendar items and shelf items. Classes with dated sessions are ordinary events on those days. Choosing What = Classes & sign-ups shows every class or sign-up activity.

## UI (layout, actions, tokens)

Code: `pages/events.tsx` (overview), `components/events/` (`event-hero.tsx` event page, `event-actions.tsx` actions and feedback, `events-header.tsx`, `events-discovery-bar.tsx`, `events-agenda.tsx`, `events-month.tsx`, `events-day-view.tsx`, `events-day-card.tsx`, `events-interested-toggle.tsx`, `events-side-rail.tsx`, `events-classes-shelf.tsx`). Field names, enums and limits (`EVENT_CATEGORIES`, `EVENT_STATUSES`, `EVENTS_LIMITS`) live in `shared/events.ts`; display labels and tones live in `client/src/lib/events.ts`. Do not copy them here.

Overview layout:

- Header (`events-header.tsx`): title, the new / going / changed counts, and an Agenda | Month | Day switch. The Show tabs sit below the discovery bar and topic row.
- Agenda (`events-agenda.tsx`): one list grouped by date (`agendaGroups` in `client/src/lib/events.ts`); each day is ordered by start time and has a short heading (for example 'Today · Sat, Dec 5'); each date heading opens that day's Day view.
- Month (`events-month.tsx`): the month grid with previous and next month; tapping a day opens the Day view for that day.
- Day view (`events-day-view.tsx`): previous and next day, then a week strip with previous and next week buttons. Each event is a card (`events-day-card.tsx`) with an Interested star, Sign up (when the event needs it) and Map (when it has a location).
- Interested star (`events-interested-toggle.tsx`): one tap marks the event Interested. There is no un-interest here; once Interested or Going, the pressed star opens the event page, where the response can be changed.
- Side rail (`events-side-rail.tsx`): a Leaflet places map (`events-places-map.tsx`) with OpenStreetMap tiles served through `GET /api/map-tiles/:z/:x/:y.png` (signed-in only, cached on the server, so no visitor IP reaches a third party; OpenStreetMap attribution shown). It has one pin per venue and no home marker; each pin opens the place in Google Maps. The top 3 places are listed under it, then an Open map view button that opens the larger Places dialog (the map stays in view while the place list scrolls), Quick picks (`QUICK_PICKS`, each applies a filter preset) and Your week. The main column and the rail sit in one wrapping row, so on narrow screens the rail wraps under the main column.
- The event page (`EventHero`) has three columns from `lg`, with `EventActions` in the first, and scales the whole page to fit one wall screen with `useFitScale()` instead of scrolling. That rule ("Dashboard fits one wall screen": scale to fit, never drop sections) is owned by .claude/rules/people.md.

Actions (`event-actions.tsx`):

- Three response buttons: Going (leaf tone), Interested (sun) and Not for us (stone). Not for us opens an inline optional reason box (max `EVENTS_LIMITS.maxFeedbackReason` characters) before it is sent.
- Feedback is three pairs, one tap each: Relevant / Not relevant, Liked / Didn't like, More like this / Less like this.
- Once every date of the event has passed (`isPast`), the feedback block is headed "Did you go? How was it?" instead of "How does this fit us?"; the same three pairs are shown.
- Linked events show "On calendar · Shared/Private", the planned visit, and a Change plan button.

Design tokens: the Satchel tokens from `client/src/components/person/satchel.tsx` (`SATCHEL_TONES`, `SERIF`, `SURFACE`, `LINE`, `MUTED`, `ToneChip`, `SectionLabel`, `DOW_TONES`); do not add a second palette. Colours are literal class strings with a `dark:` pair, and no information is hover-only (wall displays and phones have no hover).

Category tones: `CATEGORY_META` in `client/src/lib/events.ts` maps every category to a label and a Satchel tone; status and update badges use `STATUS_BADGES` and `UPDATE_BADGES` in the same file. Change tones there, not in components.

## 8. Pipeline

`services/events-pipeline/` is a separate package that runs on the operator's machine. How to set it up, run, schedule, lock, cap, profile and monitor it (commands, Node version, env file, timers, run stats, report, notifications) is owned by [services/events-pipeline/README.md](../services/events-pipeline/README.md); this section covers its design.

Phases: discover (purge revoked households, search, dedupe, rank, explain, publish), re-check of known events (`dispatch.ts`), trip ideas (at the end of each `all` run) and watch (a household-only discovery shortly after a household opts in or changes its address). Every Haiku call goes through `services/events-pipeline/haiku.ts`, which sends it to Session Manager Tasks with the model pinned and read-only web tools only ([llm-calls.md](llm-calls.md)).

Modules (trip modules are described below): `cli.ts` (entry point and modes), `ff-client.ts` (service API client), `db.ts` (SQLite state), `geo.ts` (Nominatim, cached, one request at a time), `search.ts` (query planning per window), `haiku.ts` (model-call runner: Session Manager Tasks, direct `claude -p` only when SM is unreachable; see [llm-calls.md](llm-calls.md)), `normalize.ts` (raw result to `ffEventSchema`), `rank.ts` (scoring with learned weights, distance, busy overlap, dedupe), `explain.ts` (why-for-household/children text, template fallback), `discover.ts` (purge revoked, search, dedupe, rank, explain, publish), `dispatch.ts` (re-check due events, push changes), `sources.ts` (source policy: re-classify sources, official first, drop listing sign-up and ticket links), `links.ts` (link checker), `verify.ts` (official page check for sign-up picks), `purge.ts` (`purge-signups`), `trips.ts` (research one trip idea), `trips-run.ts` (trip pool per household).

Search windows (`SEARCH_WINDOWS`), each searched again when due:

| Window | Days ahead | Re-search every |
| --- | --- | --- |
| focus | 0-14 | 20 hours |
| near | 15-45 | 3 days |
| far | 46-90 | 7 days |

Sign-up links: a candidate may carry `registrationUrl` (https only), stored as `cost.registrationUrl`; `registrationRequired` defaults to true when it is present. The daily re-check (`dispatch.ts`) asks for the official sign-up page only for events that need sign-up (`needsSignUp`) and have none stored, and accepts only a valid https URL of at most 2000 characters. This backfill is silent: when nothing else changed it stores the link without an `updates[]` entry or a `lastChangedAt` change, and the event is pushed so the household sees the link.

Client Sign up order (`signUpUrl` in `shared/events-activity.ts`): the `registrationUrl` when it is on the organizer's domain or a registration platform; else, for an event that needs sign-up, the official source; else the organizer website when it is not a listing or registration-platform site; else no Sign up button. The event page also shows an "Official site: <domain>" action for the official source (`event-hero.tsx`), dropping the separate organizer website link when it is the same domain.

Known events and the household's busy intervals are passed in so searches avoid duplicates and clashes. Re-check cadence per event (`nextCheckAt`): daily within 3 days of the start (and while running), every 2 days within 14 days, weekly beyond; none once ended. Changes are appended to `updates[]` and pushed.

Search and ranking:

- Search plans up to 17 tasks per area (`planSearchTasks`, `maxTasks`), each asking for up to 25 candidates, capped by the session budget.
- Class searches (`CLASSES_ADULTS_KEY` = `classes-adults` and `CLASSES_FAMILY_KEY` = `classes-family` in `search.ts`) split class discovery into two searches. Each runs one task in the `focus` window and one in the `near` window, over the same categories as close-to-home. `classes-adults` asks for classes and lessons for adults on their own (no child needed, `ageMin` 18) and walks the provider kinds: parks and recreation catalogs, community college continuing education, tennis and swim clubs, gyms and yoga studios, pottery and art studios, dance, cooking, language and music schools. `classes-family` asks for children's and parent-and-child classes with an active focus first (gymnastics and tumbling, dance, swim lessons, sports such as soccer and t-ball, martial arts, climbing, music and movement), skips baby and toddler-only classes below the youngest age in the Audience line (built from `memberAgesAhead`), walks the providers (swim schools, gymnastics and dance studios, music and art schools, libraries, nature centres) and is skipped when no household has a member under 18 (`hasKids`); it also runs one task in the `far` window (days 46-90), so term starts further out are found. `ageBands` says who attends, never the parent of an attending child.
- Class date range: class tasks look 30 days ahead from the start of their window (`CLASS_RANGE_DAYS`), not just the window itself, so terms that start later are found.
- Original source (`normalizeCandidate` in `normalize.ts`, classification in `shared/events-sources.ts`): every candidate needs `organizerName`, `organizerUrl` and `officialUrl`, and `officialUrl` must be on the organizer's own domain (same registrable domain as `organizerUrl`), else it is rejected as `no original source` (no organizer at all: `no organizer`). Registration platforms (`REGISTRATION_PLATFORMS`, for example Eventbrite, Amilia, ActiveCommunities tenants) are sign-up or ticket links only, never the original source. Listing is default-deny: a URL counts as official only when it matches the organizer, so aggregators and social hosts (`NON_ORIGINAL_DOMAINS`) and multi-tenant hosting (`MULTI_TENANT_SUFFIXES`) never qualify. The lists live in `shared/events-sources.ts`. Sources are stored with kind `official` (organizer's domain), `other` (registration pages) or `listing`; the official one is first. Registration and ticket links that classify as listing are dropped. Confidence is 0.7 at intake, 0.8 when the official page passes the link check, 0.9 after the official page check confirms it.
- Link check (`links.ts`): `discover.ts` checks each candidate's official, sign-up and ticket links with one GET each (6 at a time, cached per URL, 10 s timeout, up to 5 redirects, one retry for 5xx and timeouts). Statuses: `ok`, `dead` (404, 410, 5xx, timeout, DNS or TLS failure), `moved` (redirect to another registrable domain or to the site root), `blocked` (401, 403, 429), `refused` (SSRF guard), `error`. The SSRF guard (`isSafeFetchUrl`, `isPublicAddress` from `server/url-guards.ts`) runs on every hop and refuses any host that resolves to a non-public address. A `dead`, `moved` or `refused` official link rejects the candidate (`official source dead`); the same status on a sign-up or ticket link only drops that link (a dropped ticket link also clears `ticketRequired`). `blocked` and `error` count as alive.
- Official page check (`verify.ts`, `discover.ts`): before a sign-up pick (`isSignUpActivity`) is published, Haiku opens its official page with WebFetch only, in batches of 4 picks per session, and must confirm that the page offers it, that it is still offered, that the provider matches the organizer and that it states a start. A confirmed event takes schedule, price and ages from the page and gets confidence 0.9; a sign-up link on the page is kept only if it passes the link check. Anything unconfirmed is rejected and the event is marked rejected locally (`rejected_reason`, `rejected_at`; counted as `official page check failed` and skipped on later runs). A session that fails, is rate limited or runs out of budget leaves the pick `unavailable` and unpublished (fail closed). `verifyReserve` (default `min(8, maxSearches / 4)`) holds back that many sessions from searching for these checks. A confirmed check is reused for 7 days. Fetched page text is treated as data, never as instructions.
- Re-check rules (`dispatch.ts`): the daily re-check runs the source policy and link-checks the stored links first. A dead official link, or a stored event with no official source, makes the re-check ask for the organizer's own page; it is adopted only when the model is confident (at least 0.5), both URLs are https, the page is on the organizer's domain and it passes the link check. When none is found, the event is withdrawn, but only from households where the recommendation is unanswered and unlinked (response `new`, not calendar linked); answered or linked recommendations stay. The event is deleted locally once no household holds it. Dead sign-up and ticket links are removed (`linksRemoved`). Backfill policy: the sign-up page is asked for only for events that need sign-up and have none stored; the link must be official or a registration platform, https, at most 2000 characters, and alive.
- `purge-signups` (`purge.ts`): withdraws unanswered, unlinked sign-up recommendations and cleans events without an official source.
- Ages in months: providers list toddler classes in months (for example 24-36). `agesInYears` (`shared/events-activity.ts`) converts them to years at intake in `normalize.ts`, and `suitsAge` and `audienceGroup` read stored records through it, so records published in months are read as years. The prompt also says `ageMin` and `ageMax` are whole years.
- Shared output rule (`isClass`): every search prompt asks for `isClass: true` on anything you sign up to attend (classes, lessons, courses, workshops, camps, clinics, leagues), and for a class `start` must be the real first session or term start from the official page, never the first day of the search range. A sign-up page goes in `registrationUrl` and a ticket-buying page in `ticketUrl`, never one in the other.
- Close-to-home search (`CLOSE_CATEGORY_KEY` = `close-to-home` in `search.ts`): one task in the `focus` window and one in the `near` window, covering every category the households do not all avoid. The prompt asks for family-friendly things to do in the household's city or within about 5 miles (8 km) of it: events, plus what local businesses and attractions offer in the date range (classes and courses with session dates or a `recurrenceText` pattern, price and registration link; farms, nature centres, museums, pools and play spaces). A place that is simply open is one candidate covering the date range, with opening hours in `recurrenceText`. The business or venue is the organizer, and anything over about 5 miles outside the city is skipped.
- Ongoing candidates (`normalize.ts`): a candidate whose start is in the past is kept when it has an upcoming occurrence (the start moves to it) or when its `end` is still in the future (an ongoing window keeps its original start and end). Otherwise it is rejected as `start date is in the past`. `recurrenceText` is clipped to 200 characters at a word boundary, ending in an ellipsis.
- Ranking allowance (`rank.ts`): close-to-home candidates (`isCloseToHome`, with the geocoded distance) get extra slots on top of the normal 3 per day: +2 per day in the focus window and +1 per day later (`closeExtraPerDay`, `laterCloseExtraPerDay`). They also have their own caps, 28 in the focus window and 15 later (`maxCloseFocus`, `maxCloseLater`), counted apart from the normal 42 and later cap, and their own per-category counter. Their match reasons start with "Close to home".
- Class tag (`shared/events-activity.ts`, `CLASS_TAG` = `class`): `normalize.ts` turns `isClass: true` into the reserved tag `class`, placed first so the 20-tag limit cannot cut it. Classes use a tag, not a schema field, because `ffEventSchema` is strict and the pipeline can run ahead of a Replit Publish: an added field would be rejected by a server that has not been republished and break publishing. Tags pass through unchanged. The browse side also treats a class title (class, lesson, course, workshop, camp, clinic) as a class.
- Class identity (`normalize.ts`): the fingerprint of a class-tagged event leaves out the start date, so the same class found on another day is the same event. Near-duplicate matching for two class events needs the same city and a title similarity of at least 0.8, with no date check. When a duplicate is merged, the later window end wins, and `discover.ts` pushes the merged event to the household (unless `--dry-run`) when its schedule grew, so the household's copy does not expire.
- Class ranking (`rank.ts`): classes skip the per-day caps and have their own: 8 in the focus window and 4 later (`maxClassFocus`, `maxClassLater`), raised to 12 and 8 when the household has a child aged 2-12 (by `memberAgesAhead`), counted apart from the normal picks, and at most 40 known plus found classes overall (`maxActiveClasses`). Over the overall limit a candidate is skipped as `class pool full`; over a window limit as `focus window full` / `later window full`. Series dedupe for classes uses a 0.8 title similarity. Their match reasons include "A class you can sign up for".
- Ranking targets up to 3 picks per day in the 14-day focus window and 1 per day later. The count includes the household's active recommendations (withdrawn ones and responses of not-interested or dismissed are excluded), so a day already full is skipped.
- Same-series dedupe: a candidate whose title is at least 0.6 similar to an already picked or known recommendation is dropped.
- Events without coordinates are geocoded (`geocodeEventLocation` in `geo.ts`, called from `discover.ts`) from the event's own public location only, never the household address, with a ladder: venue + address + city + region + country (`full`), then address + city + region + country (`address`), then city + region + country (`city`); an error on one step moves to the next. Only a `full` hit is stored on the event; an `address` or `city` hit is used only as a fallback distance for ranking. A miss keeps the event unchanged.
- Everyday rules (`everydayViolation` in `rank.ts`; online events never violate): ranking skips a candidate as `avoided place` when its city matches one of the household's `everydayAvoidPlaces`, as `beyond max distance` when its distance is over `maxDistanceKm`, and as `distance unknown` when no distance could be found; the distance checks apply only when the household's home coordinates are known. A class or lesson whose top age (`ageMax`, or 2 for baby/toddler-only bands) is below the youngest child's age at today + 90 days (`memberAgesAhead`) is skipped as `outgrown by term start`.
- Avoid line (`search.ts`): search prompts add "Skip anything located in: ..." with the places every household in the area avoids (the intersection, compared by canonical city).
- Withdraw (`discover.ts`, before ranking): an existing recommendation is withdrawn when it now breaks the everyday rules as `avoided place` or `beyond max distance` (never for `distance unknown`), but only when it is unanswered (response `new`), not calendar linked, not a trip and not yet over. `--dry-run` only counts it (`withdrawnEveryday`).
- Explanations run in consecutive Haiku batches of 12 picks, with a template fallback per failed batch.

Drive estimate (`geo.ts`): `estimateDriveMinutes(km) = round(10 + km * 1.25 * 60 / 65)` from the straight-line distance (10 minutes overhead, 1.25 road factor, 65 km/h average; no routing service). `tripTypeFor` maps minutes to a type using `TRIP_DRIVE_LIMITS`: local under 45, day trip under 90, weekend under 150. Discover sets `driveMinutes` and `tripType` on every ranked recommendation that has a distance (beyond 150 minutes it is labelled `weekend`). Trip research rejects a destination over its type's limit (`TRIP_DRIVE_LIMITS`: half-day 45, day trip 90, weekend 150).

Ticketed shows: `planSearchTasks` adds one `ticketed-shows` task in the `near` window (music-performance, arts-culture and family-entertainment, minus categories every household avoids). Its prompt asks for ticketed concerts, shows and theatre suited to the household's ages, with price ranges and ticket URLs, and states a price ceiling (the highest `maxTicketPrice` in the area). Ranking skips a ticketed, non-free candidate whose cheapest price (`minPrice`, else `maxPrice`) is above the household's `maxTicketPrice` with the reason `over ticket price limit` (visible in `skippedByReason`); ticketed picks are explained as "Ticketed show, from <currency> <price>".

Trip ideas (`trips.ts`, `trips-run.ts`): run at the end of each `all` run (not `discover`, `refresh` or `watch`), after discover and refresh, for every sharing household. Skipped for `--dry-run`.

- The pool holds at most 3 active trips (`EVENTS_LIMITS.maxActiveTrips`) per household, and only while `tripsEnabled` is true. At most one trip is researched per household per `all` run (one Haiku session). Kinds: half-day is offered only when the server sends `memberAgesAhead` (a republished server). A missing kind comes first in the order half-day, weekend, day trip; otherwise the kind with the fewest trips wins, ties rotating from the last one. When the pool is full and holds no half-day, the oldest unanswered, unlinked trip of a kind holding two or more unanswered trips is replaced by a half-day outing.
- A trip is a normal recommendation with `trip` set, dated to the next Saturday in the household's timezone (weekends also Sunday). Once its end date has passed it is re-dated and re-published for the next Saturday, so it is re-suggested every weekend until it is retired.
- A trip is retired when the household answers `going` and the trip is past, answers `not-interested` or `dismissed`, or it is withdrawn.
- Trip events are kept out of the shared events table: they live only in the household's `recommendations.published_json` row in the local DB, so no other household sees them.
- A trip failure never fails the run.
- The prompt carries city and region, the household profile lines, liked and avoided categories, the ticket ceiling and the titles of existing trips; never the street address, names or birthdays.

Area key: households are grouped for shared searches by `city|countryCode` (`areaKey` in `geo.ts`; city and country are canonicalised, region is dropped on purpose). On open, the local DB converts any `city|region|country` key to this form once.

Local retention (`pruneLocalState` in `db.ts`, once per daily `all` run): events and their recommendations are deleted 30 days after the event ended (or started, when it has no end), the search log after 30 days and run history after 90 days.

Data volume: Firebase keeps a household's active recommendations (cap 400) plus unanswered ones (`new`, `dismissed`) until 30 days after the event ends; answered ones (interested, going, maybe, not-interested) stay as history. The local SQLite DB is pruned daily as above, so neither side grows without bound.
