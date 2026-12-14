# Notes

Ongoing issues and follow-ups, newest first. Kept in the repo so they're there on every computer. This repo is public: nothing sensitive here (logins, script User-Agent ids, ticket details beyond a number).

## 2026-12-11: Start draw took about 2 minutes to reach the backend

Draw 1 (draw id `65889d43`), started at the rink at about 6:00 p.m.: the user saw the rink clock take about 2 minutes to show the countdown after Start draw. The backend set `startedAt` (the time `timerAction` ran) to 18:02:31.5, and the Draw Clock's `updatedAt` was 1.9 s later; the TV polls every 5 s and was healthy (no network faults, kiosk up since 4 Dec). So the delay came before `timerAction` ran, between the website's request and Google running it, and the scoreboard timer started late too. This looks like the same Apps Script hang as the 2026-11-01 item under Unfinished in CLAUDE.md.

Executions page, checked 2026-12-14 (all calls from 11 Dec 4:42 p.m. to 14 Dec, about 17,000):
- The Start draw `doPost` began at 18:02:30 and took 4.9 s. The only other `doPost` near it was at 18:00:09 (0.7 s); it can't have been a successful start, because the draw's `startedAt` would then be 18:00. It may have been a start that failed and was pressed again, or another save. Errors are returned to the website, not logged, so the page can't tell which.
- The backend wasn't stuck: the polling `doGet`s ran every few seconds right through 6:00–6:03 (never more than 6 s apart, about 0.7 s each). So the 2 minutes went by before Google started the script, either on the way from the tablet (rink Wi-Fi) or in Google's front end. The Executions page only shows when a script starts, so it can't separate those.
- All 297 `doPost`s in that span took 6.5 s or less.
- A few `doGet`s hung until Google stopped them at about 6 minutes (369 s, Failed or Cancelled): 11 Dec at 17:02, 18:38, 19:36, 19:37 and 20:20, one took 168 s at 21:31, and 12 Dec at 15:42 and 16:25. The website gives up on a read after 10 s and tries again, so nobody would have seen these. They're the same kind of hang as the 2026-11-01 item in CLAUDE.md, but rare now.

Still open: the cause of the 2 minutes. Draws are run from people's own phones (not a club tablet), on the rink Wi-Fi or mobile data.

Added 2026-12-14 (backend @43): every save now sends `sentAt`, the phone's send time on the server's clock, and `logSave` writes one line per save to the Executions logs: the action, how long before the script started it was sent, how long it ran, and any refusal reason (failed saves used to leave no trace). Lines with a gap over 10 s, or a refusal, are warnings. Next time a start is slow, open that `doPost` in Executions: a big "sent … before the script started" means the delay was the phone's network or Google's front end; a small one means the phone sent it late. Logs last as long as the Executions page keeps them (7 days). Copying the backend into a new Apps Script project (the next step in CLAUDE.md) only helps if saves hang regularly, and this is one case in a busy weekend.

## 2026-11-26: host bot protection may block the CCM login (resolved 2 Dec)

The web host's Imunify360 bot protection on almontecurling.ca has been refusing some Google Apps Script requests to `/administrator/` with HTTP 403. It hit the Payment Tracker and the bar schedule on 26 Nov. The Bonspiel Manager logs in the same way (`ccmLogin` in `backend/Ccm.gs`, used to load players from Events Booking), so it can be blocked too. If that happens, `ccmLogin` says "Could not log in… Check CCM_USER and CCM_PASSWORD" even though the login is fine.

Hosting ticket #19684 asks the host to allow our Apps Script requests. The full details, including this script's User-Agent id, are in the private acc-payment-tracker repo's NOTES.md.

27 Nov: the host replied and asked for a Referer header on the login POST; `ccmFetch` now sends one on every request. The same evening, creating a bonspiel failed with "Could not log in… Check CCM_USER and CCM_PASSWORD", a few minutes after two Payment Tracker admin runs got the host's "One moment, please..." bot check. Several logins within a few minutes, from any of the club's scripts, seem to bring on that check. `ccmFetch` now names the bot check or a 403 as the host's block instead of blaming the password.

28 Nov, 10:04 a.m. AST: the host replied that the Referer change works: the firewall hasn't flagged our requests since. The blocks after it came from Google addresses flagged before the change; they cleared them. Because Google's addresses are shared, they advised treating "One moment, please..." as try again later (about 10 minutes, 2 or 3 times). Done the same day: scheduled runs (Payment Tracker nightly import and 6 a.m. retry, bar daily sync) now set a one-off trigger to retry in 10 minutes, up to 3 times; runs started by hand say to try again in about 10 minutes. If blocks come back, send the host the times.

To follow up:
- Confirm the next few days of runs work (no blocks), then mark this resolved.

Resolved 2 Dec: every scheduled run from 29 Nov to 2 Dec worked with no bot check or 403 (Payment Tracker nightly imports, bar daily syncs). If "One moment, please..." or a 403 comes back, reopen this and send the host the times.
