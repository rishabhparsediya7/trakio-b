# Friendship enforcement — manual testing guide

**Branch** `feat/group-leave-history` (backend and Android app)

**Database migration** `0014_provisional_direct_expenses`

Use this guide to test direct expenses, group balances, friend requests and the acceptance of previous expenses recorded for an unregistered person. All amounts are in rupees.

## 1. Local setup

From the project directory, open a terminal for the backend.

```sh
cd backend
yarn db:up
DB_HOST=127.0.0.1 DB_PORT=5432 DB_SSL=false yarn db:migrate
yarn dev
```

If your database and backend are already running, keep them running and just ensure the migration has been applied. Migration 0014 was already applied to the development database on this machine.

For Android, retain the development API address in `trakio/.env.development`. If you are using ngrok, confirm that the URL points to the current local backend. The API needs to be running from the same branch as the app.

In a separate terminal from the project directory:

```sh
cd trakio
yarn start
```

In another terminal from the project directory:

```sh
cd trakio
yarn android-dev
```

Use test accounts with email inboxes you control. Email delivery must work if you want to verify invitations and OTP registration. Sign out and sign back in as each person to inspect their balances. Multiple emulators are useful for the simultaneous-review test.

### Test accounts

| Account | Initial state |
| --- | --- |
| Rishabh (R) | Registered |
| Rahul (B) | Registered |
| Aman (A) | Registered |
| Neha (N) | Email address with no Trakio account yet |

Use fresh accounts for the exact amounts in the following scenarios. Start with no friendships, groups or outstanding balances. If you use existing accounts, compare changes in balance with the expected amounts.

The demo seed is useful for seeing the interface, but its fake accounts cannot sign in. Use actual test accounts to verify both sides of a friendship or invitation.

## 2. Direct splitting and manual friend requests

### Test 1 — Registered stranger, pending and declined request

1. Sign in as Rishabh.
2. Tap the split button and enter a ₹1,000 expense. Open the people picker.
3. Search for Rahul by his full registered email. Confirm that **Add friend** is shown instead of a selection tick.
4. Tap **Add friend** manually. Confirm that the request is sent and Rahul cannot be selected for a direct expense while it is pending.
5. Sign in as Rahul and open **Friends → Requests**. Decline the request using **Not now**.
6. Sign in as Rishabh. Search again and verify that Rahul still cannot be selected for a direct expense.
7. Send another request manually. Sign in as Rahul and accept.

**Expected:** Searching alone creates no request. A sent or declined request does not change either account's balances, personal spending or expense history. Direct messaging remains unavailable until friendship is accepted.

### Test 2 — Accepted friendship

1. As Rishabh, create **Dinner**, ₹1,000. Select Rahul, use equal splitting and leave Rishabh as the payer.
2. Open Friends and My Money for each account.

| Screen | Expected |
| --- | --- |
| Rishabh's Friends | Rahul · Friend · Owes you ₹500 |
| Rahul's Friends | Rishabh · Friend · You owe ₹500 |
| Rishabh's My Money | ₹500 share of the dinner |
| Rahul's My Money | ₹500 share of the dinner |

Verify the expense appears immediately for both users, with no expense approval screen. Direct messaging is available between them once encryption keys are available.

## 3. Three-person group and non-friend balances

At this point, Rishabh and Rahul are friends. Aman is a registered non-friend of both.

### Test 3 — Group membership and balances

1. As Rishabh, create a group named **Goa Trip** with Rahul and Aman.
2. In group settings, turn off **Simplify debts** for this test. This keeps the pairwise amounts below predictable.
3. Confirm that Aman has not automatically become a friend of either member and that no friend request is created just by joining.
4. In Goa Trip, add **Hotel**, ₹3,000, split equally among all three, with Rishabh as the payer.
5. As Aman, add **Dinner**, ₹1,500, split equally among all three, with Aman as the payer.

Aman should be able to create group expenses even though he is not friends with either participant.

| Friends tab | Person | Balance after both group expenses |
| --- | --- | --- |
| Rishabh | Rahul · Friend | Owes you ₹1,500 (₹500 direct + ₹1,000 group) |
| Rishabh | Aman · Group member · Goa Trip | Owes you ₹500 |
| Rahul | Rishabh · Friend | You owe ₹1,500 |
| Rahul | Aman · Group member · Goa Trip | You owe ₹500 |
| Aman | Rishabh · Group member · Goa Trip | You owe ₹500 |
| Aman | Rahul · Group member · Goa Trip | Owes you ₹500 |

Open Rahul's person sheet from Rishabh's Friends tab and confirm the balance breakdown is ₹500 for Just you two and ₹1,000 for Goa Trip. The Home overall balance should agree with the Friends tab.

### Test 4 — Group non-friend versus a direct split

1. As Rishabh, search for Aman from a new direct expense. Confirm **Add friend** is shown.
2. Open Aman's person sheet in Friends or in Goa Trip. The group balance remains visible and settleable. A friend request is only sent if you tap **Add** manually.
3. Without sending the request yet, open the group and select a member with whom you have no outstanding balance, if available. A group split may still be started through the group.

**Expected:** Group membership does not enable direct splitting or direct messaging with a non-friend.

### Test 5 — Settlement and zero balances

1. As Rishabh, open Aman's row in Friends and tap **They paid me** to record the ₹500 settlement.
2. Open the Friends tab again on Rishabh and Aman.

**Expected:** Aman and Rishabh disappear from each other's Friends tabs when their pairwise balance is zero, because they are not friends. Aman remains a group member, his group history remains accessible, and Rahul's ₹500 debt to Aman is unaffected.

After settling, use Goa Trip to create **Tea**, ₹200, equally between Rishabh and Aman, paid by Rishabh. Aman should reappear in Rishabh's Friends tab with a ₹100 balance. Settle that ₹100 again before proceeding.

Accepted friends should remain visible even when their balance is zero.

## 4. Multiple participants with different friendships

### Test 6 — The payer must be connected to each borrower

1. Rishabh now manually sends a friend request to Aman. As Aman, accept it. Rahul and Aman should still be non-friends.
2. From Rishabh's account create a direct **Shared lunch**, ₹3,000, with all three selected and Rishabh paying. Split equally.

**Expected:** The expense succeeds, adding ₹1,000 to what Rahul owes Rishabh and ₹1,000 to what Aman owes Rishabh.

3. Try another equivalent direct expense from Rishabh's account with Rahul as the payer. Keep Aman included with a positive share and try to save.
4. Try the same with Aman as the payer.

**Expected:** Both saves are blocked because Rahul and Aman are not friends. No balances or activity change. The app should display an error explaining that the payer must be friends with everyone who owes them.

5. Create an equivalent expense inside Goa Trip with Rahul as payer.

**Expected:** It succeeds within the group. Group membership is sufficient for a group expense. Rahul and Aman still have no direct friendship.

## 5. Unregistered contacts and acceptance

### Test 7 — Invite and record provisional expenses

Neha must still be unregistered for these steps.

1. As Rishabh, open Friends, choose **Add**, search for Neha's full email and tap **Invite**. Confirm that the email invitation is received, if SMTP is configured.
2. Create a direct **Tickets**, ₹1,000, paid by Rishabh and split equally between Rishabh and Neha. Neha should be selectable as an invited contact.
3. On Neha's person sheet, verify her status is **Invited** and her balance is ₹500 owed to Rishabh.
4. Record the ₹500 as paid via **They paid me**.
5. Create another direct **Snacks**, ₹400, paid by Rishabh and split equally with Neha.
6. Separately, as Rahul, invite the same unregistered email and create **Cab**, ₹600, paid by Rahul and split equally with Neha.

| Inviter | Outstanding provisional balance |
| --- | --- |
| Rishabh | Neha owes ₹200 (₹500 share, ₹500 payment, ₹200 share) |
| Rahul | Neha owes ₹300 |

**Expected:** Both inviters can record their own previous expenses before Neha registers. Neha is identified as invited in Friends, and the provisional ledger is associated with each inviter independently.

### Test 8 — Register, but do not accept

1. Register or sign in using Google with Neha's invited email. For email registration, complete the OTP verification.
2. As Neha, visit Home. Look for **Review expense invitations**. Open Friends to see the pending connections from Rishabh and Rahul.
3. Open My Money and check the normal expense/activity lists.

**Expected:** Registration does not automatically establish friendship. The ₹200 and ₹300 debts and their spending shares do not appear in Neha's normal balances, My Money or regular Activity until acceptance. Review each previous-expense invitation through the pending request.

4. As Rishabh or Rahul, try to create a new direct expense with Neha. Attempt to increase an existing provisional expense as well.

**Expected:** Both actions are blocked while Neha is registered and awaiting acceptance. Existing records remain reviewable; an inviter can make a correction that reduces an existing obligation.

### Test 9 — Accept one invitation and decline the other

1. As Neha, open Rishabh's request and select **Review**.
2. Verify the three entries: Tickets (own share ₹500), payment of ₹500 and Snacks (own share ₹200). The review balance should say **You owe ₹200**.
3. Select **Accept invitation**.
4. Open Rahul's review. Verify the Cab share of ₹300, then choose **Decline**.
5. Refresh the Friends tabs, My Money and Activity for all three.

| Screen | Expected after both decisions |
| --- | --- |
| Neha's Friends | Rishabh · Friend · You owe ₹200; no active direct debt to Rahul |
| Rishabh's Friends | Neha · Friend · Owes you ₹200 |
| Rahul's Friends | No outstanding direct balance with Neha |
| Neha's My Money | ₹700 of split spending from Tickets and Snacks when both are within the selected month |
| Rahul's history | His Cab record remains, showing its declined-share status on expense detail |

Rishabh and Neha can now create direct expenses immediately. Rahul must establish friendship before new direct expenses are allowed. Declined records should not silently become active if Rahul and Neha become friends later.

On a second fresh invited email, repeat registration through whichever sign-in method you did not use in Test 8 (email OTP or Google).

### Test 10 — Changed invitation during review (optional simultaneous-session test)

Start this before accepting Test 9. Keep Neha's review open in one session and use Rishabh's account in another.

1. Rishabh edits Snacks from ₹400 down to ₹300 and saves.
2. Neha tries to accept the previously displayed review.
3. Confirm the app requests a refreshed review. Open it again.

**Expected:** The current review says Neha owes ₹150, and the previous review cannot be accepted with the outdated balance. After accepting, both accounts agree on ₹150. Neha's spending share becomes ₹650 if both expenses belong to the selected month. Use these updated amounts instead of ₹200 and ₹700 in Test 9.

## 6. Regression checks

| Check | Expected |
| --- | --- |
| Existing registered non-friend direct expense, if available from before this migration | History is visible and the existing balance can be settled. A new direct split or increased obligation requires friendship. A reduction is allowed. |
| Edit history on an accepted split | Editing records the actor and previous and new amounts. A denied save adds no revision. |
| Group leave and Delete group for me | The existing settled-balance and read-only group behaviour still works. |
| Monthly browsing | My Money displays accepted shares in their original expense month; unaccepted and declined shares are excluded for the recipient. |
| Previously recorded settlement | Independent payments remain accounted for after expense changes. |
| Declined invitation | The inviter retains the historical expense while its provisional debt is cleared; later friendship does not reactivate it. |

The first regression check needs a genuine pre-migration expense, if one exists. A fresh account cannot create such an expense through the updated UI. The automated test below includes a legacy fixture for this case.

## 7. Automated checks

Run the backend suites from the `backend` directory. They use disposable databases on the local Docker PostgreSQL instance with the configured credentials, so the checks do not alter your app's data.

```sh
node --import tsx --test scripts/friendship-enforcement.test.ts scripts/expense-history.test.ts scripts/group-history.test.ts scripts/monthly-spending.test.ts
```

Run the app tests from the `trakio` directory.

```sh
yarn jest --runInBand --watchman=false
```

Expected results at the time of writing are four passing backend integration suites and nineteen passing app tests.

For any manual failure, note the account, the expense or group name, the amount before and after the action, the screen where the difference appears and the error message or screenshot. That will make it possible to reproduce and isolate the issue.
