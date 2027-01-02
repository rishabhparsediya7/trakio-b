# Trakio API

One job, one endpoint. Every route below needs `Authorization: Bearer <token>`
except the auth ones. Routes built on the shared helper answer
`{ success: true, data }`, or `{ success: false, message }` with a 4xx status.
Amounts are rupees as numbers (two decimals); all sums are done in paise.

Balances are never stored. They are worked out from expense shares and
payments by `services/balanceService.ts`, and every screen reads from it.

## Splitting

| Method | Path | What it does |
| --- | --- | --- |
| POST | `/api/split/create` | New expense. `splitType`: `equal`, `exact`, `percent`, `shares`, `adjust`. Each participant sends `value` (amount, percent, share count or extra); the server works out the shares. |
| GET | `/api/split/details/:id` | One expense with each share, `canEdit`, `version` and the viewer’s `historyCount`. |
| GET | `/api/split/:id/history` | Read-only `expense`, `history` (newest first), `totalVersions`, `removed` and `isDeleted`. |
| PUT | `/api/split/:id` | The creator or payer can edit. Include the `version` from details in the request body. |
| DELETE | `/api/split/:id?version=3` | Use the version from details to delete an expense (creator or payer). Payments stay, so the balance shifts back. |
| GET | `/api/split/entries` | Expenses and payments in one list. `?groupId`, `?friendId`, `?search`, `?page`, `?limit`. Returns `{ entries, hasMore }`; each entry has `addedAt`, and with `friendId` also `theirShare`. |
| POST | `/api/split/settle` | Record a payment with a friend: `{ friendId, groupId?, amount?, note? }`. No `groupId` covers everything between you; `groupId: null` only what is outside groups; no `amount` settles in full. Returns a `batchId`. |
| DELETE | `/api/split/settle/:batchId` | Undo a settle-up. |
| POST | `/api/split/remind` | Remind someone who owes you. Once a day per person. People who haven't joined yet get an email. |

New direct expenses require accepted friendships between the creator and selected people, and between the payer and borrowers. An invitation sent to an unregistered contact permits provisional expenses with that inviter. Registration stops additional direct splitting until acceptance. Prior registered non-friend balances remain settleable. Group splits follow membership.

Missing or stale versions return 409. Reload details before editing again. A save with no changes keeps the existing version. Migration `0013` records existing splits as a baseline. New splits start with creation. History entries show the actor, time and each changed field with before and after values.

For a direct split, losing access leaves a removal entry and the last visible state. Rejoining does not reveal edits from the gap. Group history follows group membership and the existing **Delete group for me** rule. If live details return 404, Activity can still use `metadata.expenseId` to open the history endpoint. It also returns 404 when there is no visible history.

## Groups

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/api/group/list` | Active groups with balances and latest entry, followed by groups you left (non-null `leftAt`, read-only). |
| GET | `/api/group/details/:id` | Group info including `leftAt`, members with their net, who owes whom (`debts`), `paymentsNeeded`, `canLeave`, and totals by category and person. |
| POST | `/api/group/create` | `{ name, members?, type?, description?, image? }` |
| POST | `/api/group/update` | `{ groupId, name?, description?, image?, type?, simplifyDebts? }` |
| POST | `/api/group/addMembers` | `{ groupId, members }` |
| POST | `/api/group/removeMembers` | Leave, or (creator) remove people. Blocked while they owe or are owed. The next member takes over if the creator leaves. The last departure preserves history. |
| POST | `/api/group/deleteForMe` | `{ groupId }`. Only after leaving. Hides your group and revokes access to its history without deleting shared entries or your spending. |
| GET | `/api/group/:id/messages` | Chat history. Sending is over the socket (`send-group-message`). |
| GET | `/api/group/:id/export` | The group as a CSV file. |

Migration `0012_group_departures` records departures separately from the active roster.
Former members can read earlier entries, totals, chat and CSV until they hide the group.
Rejoining restores active access and keeps entries and messages from the gap private.
Use `canEdit` on expenses and `canUndo` on payments to respect settled history.
There is no group-wide delete route.

## People

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/api/friends` | Home balance and the people list: `{ summary, people, pendingInvitations }`. Each person has `balance`, `parts` (per group, `null` for just you two), `isFriend`, `isPlaceholder`, `relation` (`friend`, `sent`, `received` or `null`) and the last chat message. People you invited by email are listed too. |
| GET | `/api/friends/:id/relationship` | Relationship status, overall balance, common active groups, and whether block or unfriend is currently allowed. |
| GET | `/api/friends/blocked` | The people you have blocked. |
| POST | `/api/friends/unfriend` | `{ friendId }`. Ends an accepted friendship once both overall balances are zero and there are no common active groups. |
| POST | `/api/friends/block` | `{ friendId }`. Same eligibility rules. Ends any friendship or pending request and prevents new direct interactions. |
| POST | `/api/friends/unblock` | `{ friendId }`. Removes your block only. A new accepted friend request is required to reconnect. |
| GET | `/api/friends/requests` | `{ received, sent }`, newest first. Each has `isPlaceholder` (an email invite to someone not on Trakio) and `createdAt`. Incoming requests with provisional expenses include `review` with entries, balance and a review token. |
| GET | `/api/friends/suggestions` | People you share a group or split with, or who asked you, who aren't friends yet: `relation` and the shared `groups`. |
| POST | `/api/friends/request` | `{ friendId }` → `{ result }`: `sent`, `friend` (they had asked you, so it's accepted) or `invited` (not on Trakio: the invite email goes out, again on a repeat). Repeating a request is safe. Invitations with provisional entries require review before acceptance. |
| POST | `/api/friends/invite` | `{ email, name? }`: a request to whoever owns the email, or an invite. Returns `{ person, result }`. An invited person reviews and accepts each connection after registering. |
| POST | `/api/friends/cancel` | `{ friendId }`: take back a request or invite you sent. |
| POST | `/api/friends/respond` | `{ friendId, action: "accept" \| "reject", reviewToken? }`. Include the current review token when accepting earlier expenses. A decline keeps the inviter’s records in history and clears their provisional balance. |
| GET | `/api/users/search?q=` | People you know by name or email; anyone else only by full email or phone. Each result has `relation`. |
| POST | `/api/users/resolve-contact` | Find someone by email, or add them as invited. |
| GET | `/api/users/me` | Your profile. |
| PUT | `/api/users/update-profile` | `{ name?, phoneNumber? }` |
| POST | `/api/users/upload-profile-pic` | Multipart `image`. |

Block and unfriend return 409 when either person still has an overall balance or they share an active group. A block hides both people from each other’s search and suggestions, and prevents direct messaging and reminders. The ended relationship stays recorded until a new friendship is accepted, so old financial changes cannot reopen a settled balance and new shared expenses or group memberships cannot bypass the decision. Previous history remains readable.

## Activity and notifications

`GET /api/notifications/preferences` returns `{ success, data: { in_app, push, email } }`.
`PATCH /api/notifications/preferences` accepts any nonempty subset of those boolean fields.
Preferences belong to the signed-in account. Defaults are in-app/push enabled and email disabled.
Email alerts require a verified address and use Resend in production. Security codes and
transactional invitations are independent of these preferences. Activity history is retained
even when new inbox alerts are disabled. Apply migrations through 0023 before deploying the API. The API process polls Postgres for queued email and push jobs. It retries transient provider failures up to five total attempts with exponential backoff. In-app rows and delivery records are created together. A provider acceptance is recorded as accepted.

Profile → Alert categories controls allowed channels per category. Operators listed by account UUID in the comma-separated server environment variable NOTIFICATION_ADMIN_IDS can use Profile → Notification policies to edit event/channel rules and view the latest 100 delivery records. Changes apply to queued jobs on their next attempt. Push and email require destination eligibility.

Under /api/notifications, GET/PATCH /categories reads or changes a category override (category, channel, enabled). GET /policy lists supported channels and current overrides. Operator-only PATCH /policy accepts event, channel, enabled. GET /deliveries returns recent status records for the caller, or all recipients for an operator. Security codes and external invitation/reminder emails continue through the synchronous transactional mail path.

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/api/activity` | What happened in your groups and splits. `?groupId`, `?page`. |
| GET | `/api/activity/unread` | `{ count }` since you last opened the feed. |
| POST | `/api/activity/seen` | Marks the feed as seen. |
| GET | `/api/notifications/me` | Inbox: friend requests, reminders, messages. Split events live in the activity feed only. |
| PATCH | `/api/notifications/me/read-all` | |
| PATCH | `/api/notifications/:id/read` | |
| POST | `/api/notifications/register-token` | Push token. |
| POST | `/api/notifications/unregister-token` | |

## My money

| Method | Path | What it does |
| --- | --- | --- |
| GET | `/api/expense/summary` | One month: income, budget, reminders switch, personal spend, your share of splits, what's left, by category (with `limit` and `lastMonth`), latest five for that month and `isCurrentMonth`. `?month`, `?year`. Only limits still on record at the end of the selected month are available. |
| GET | `/api/expense` | Spending list: personal expenses and your split shares (`kind`). `?filter`, `?startDate`, `?endDate`, `?categoryId`, `?paymentMethodId`, `?source=personal\|split`, `?sortBy`, `?sortOrder`, `?page`, `?limit`. Use `filter=month&month=12&year=2026` to browse a calendar month. `count` and `total` cover all matching rows. |
| POST | `/api/expense/add` | `{ expenses: [...] }`, one or many. Without a `category` the server picks one. `categoryPicked: true` means the person chose it, so the same note gets it next time (splits too). |
| PUT | `/api/expense/:id` | Edit a personal expense. |
| DELETE | `/api/expense/:id` | |
| PUT | `/api/expense/plan` | `{ income?, budget?, reminders?, month?, year? }`. Income and budget carry over to later months until changed. |
| PUT | `/api/expense/limits/:categoryId` | `{ amount }` a month for one category, until changed. `null` removes it. At 80% and when it runs out the person gets one push each a month (`type: budget`, `categoryId`). |
| GET | `/api/expense/options` | Categories and payment methods. |
| POST | `/api/expense/guess-category` | `{ note }` gives `{ categoryId }`, or null when it isn't clear. |
| POST | `/api/expense/parse-text` | Quick add: text to drafts, each with a category. |
| GET | `/api/expense/generate-report` | PDF of the same list as `GET /api/expense`. |

## Chat keys

`/api/chat/upload-key`, `/upload-passphrase`, `/get-user-keys/:userId` and
`/history` are unchanged. Messages go over the socket.

## What was removed, and what replaces it

| Removed | Use instead |
| --- | --- |
| `GET /api/split/list`, `GET /api/split/group/:groupId/expenses` | `GET /api/split/entries` |
| `GET /api/split/balances`, `GET /api/split/balance/:friendId` | `GET /api/friends` |
| `GET /api/split/settlements/:friendId` | `GET /api/split/entries?friendId=` |
| Settle by `splitExpenseId`, `payerId`, `payeeId` | `POST /api/split/settle` with `friendId` |
| `GET /api/group/:id/members` | `GET /api/group/details/:id` |
| `GET /api/group/:id/activity`, `/api/group/activity/feed`, `/activity/unread`, `POST /activity/read` | `/api/activity` |
| `POST /api/group/:id/messages` | Socket `send-group-message` |
| `GET /api/chat/getFriends/:userId` | `GET /api/friends` |
| `/api/chat/splink/request`, `/response`, `/pending`, `/sent` | `/api/friends/request`, `/respond`, `/requests` |
| `POST /api/chat/message`, socket `send-expense-message` | Socket `send-message` |
| `GET /api/expense/get-home-summary`, `/getExpenseByCategory`, `/get-user-finance-summary`, `/getWeekChart` | `GET /api/expense/summary` |
| `POST /api/expense/add-budget`, `/add-income` | `PUT /api/expense/plan` |
| `POST /api/expense/bulk-add` | `POST /api/expense/add` |
| `POST /api/expense/update`, `/delete/:id`, `/details/:id` | `PUT` / `DELETE /api/expense/:id` |
| `GET /api/users/profile-pic` | `GET /api/users/me` |
| `GET /api/notifications/:userId`, `PATCH /:userId/read-all` | The `/me` routes |

## Database

Migration `0008_split_first` makes payments independent of expenses
(`settlements.group_id`, `batch_id`, `created_by`), adds
`groups.simplify_debts`, `splitExpenseParticipants.split_value`,
`activityLogs.audience` and `users.activitySeenAt`, and seeds categories and
payment methods into empty tables. Older payments get their expense's group;
amounts marked as paid without a payment row become one, so balances don't
change.

Still in the schema but no longer used, to drop in a later migration once
production has run on this version: `userBalances`, `groupBalances`,
`splitExpenseParticipants.amount_paid/status/settled_at`,
`splitExpenses.status`, `settlements.split_expense_id`,
`activityLogs.isRead`, `users.otp*`, `userFinancialSummary.amountSpent/amountSaved`.
