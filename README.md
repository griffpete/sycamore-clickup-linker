# ClickUp ↔ HubSpot bug linker

Links HubSpot support tickets to ClickUp bugs from a card on the ticket record.

This repo currently contains **Phase 0**: a connection check that proves the three risky pieces work before anything real is built.

1. An app card installs and renders on a ticket in the client's HubSpot portal (non-Enterprise).
2. The card can reach our sync service through `hubspot.fetch()`, and the service can verify HubSpot's request signature.
3. The service can read HubSpot tickets and talk to the ClickUp API.


## Quarterly bug lists (for Kimberly)

Bugs filed from HubSpot go to the newest ClickUp space whose name starts with a year and quarter followed by "Bugs", for example `2026 Q4 Bugs (Suspected)`. To start a new quarter:

1. In ClickUp, create a new space named like `2027 Q1 Bugs (Suspected)` and add the bug list to it (copying the previous quarter's space keeps the statuses, custom fields and tags).
2. Make sure the tags agents should be able to pick exist in that space. The `bug` tag is added automatically; every other tag in the space is offered on the create form.
3. That is all. Within five minutes the HubSpot card files new bugs into the new space and still searches the older quarters.

If `CLICKUP_CREATE_LIST_ID` is set on the host it pins the target list and overrides this. Leave it unset.

## Layout

```
hubspot/    HubSpot developer project (app + ticket card)
service/    Node sync service (Express)
```

## Before you start

- **ClickUp token:** create it from a dedicated ClickUp user (for example `hubspot-integration@...`) rather than someone's personal account. A personal token has full access to everything that person can see, and it breaks when they leave.
- **Hosting:** the service needs a public HTTPS URL. Any host works (Render, Railway, Fly, Cloud Run, a VPS). Localhost can't be used in `permittedUrls`.
- **Bugs in ClickUp:** confirm which Space or List holds bugs, and what statuses and custom fields they use. Phase 1 depends on this.

## Phase 0 setup

### 1. Upload the HubSpot project

```bash
npm install -g @hubspot/cli
hs account auth
cd hubspot
hs project install-deps
hs project upload
```

Authenticate against the client's production portal, since the point of this test is to confirm the card works on their subscription tier.

### 2. Install the app and copy credentials

1. Run `hs project open`, click the app, open the **Distribution** tab, and click **Install now**.
2. In the app's settings, copy the **static access token** and the **client secret**.

### 3. Deploy the service

```bash
cd service
cp .env.example .env
npm install
npm run dev
```

Set these environment variables on your host:

| Variable | Value |
| --- | --- |
| `PUBLIC_BASE_URL` | The service's public HTTPS URL, with no trailing slash |
| `HUBSPOT_CLIENT_SECRET` | The app's client secret |
| `HUBSPOT_ACCESS_TOKEN` | The app's static access token |
| `CLICKUP_API_TOKEN` | The integration user's ClickUp token |

Check `GET /health` returns `{ "ok": true }`.

### 4. Point the card at the service

Replace `https://your-service.example.com` with the real URL in both places:

- `hubspot/src/app/app-hsmeta.json` under `permittedUrls.fetch`
- `hubspot/src/app/cards/BugLinkCard.jsx` in `SERVICE_URL`

Then run `hs project upload` again.

### 5. Add the card to the ticket record

1. Go to **CRM > Tickets** and open any test ticket.
2. Click **Customize** at the top of the middle column, then **Default view**.
3. In the right sidebar, open **Card library**, filter **Card types** to **App**, and add **ClickUp bugs**.

## Reading the result

| What you see | What it means | Next step |
| --- | --- | --- |
| Two green alerts | Everything works | Start Phase 1 |
| Card won't install or doesn't appear in the card library | Likely a subscription limit on static-auth app cards | Switch `auth.type` to `oauth` (private distribution) and add an install flow to the service |
| "Can't reach the sync service" | URL mismatch or service down | Check `permittedUrls`, `SERVICE_URL`, and **Development > Monitoring > Logs > UI Extensions** |
| 401 "Invalid HubSpot signature" | `PUBLIC_BASE_URL` doesn't exactly match the URL HubSpot called, or wrong client secret | Compare the URL in the UI extension logs with `PUBLIC_BASE_URL` |
| Red HubSpot or ClickUp alert | Token or scope problem on that side | The error message includes the status code |

To separate code problems from subscription problems, you can also upload the same project to a free developer test account.

## Phase 1: Link a ClickUp bug from the help desk

Agents open a ticket in the help desk workspace, search the ClickUp list **Product > Feedback & Ideas > Bugs (Suspected)** from the **ClickUp bug** card in the right sidebar, and pick one. The selection is saved on the HubSpot ticket in these properties:

| Property | Contents |
| --- | --- |
| `clickup_bug_id` | ClickUp task ID |
| `clickup_bug_name` | Bug name |
| `clickup_bug_url` | Link to the bug |
| `clickup_bug_status` | Bug status when linked |
| `clickup_bug_linked_at` | When it was linked |
| `clickup_bug_linked_by` | Email of the agent who linked it |

Bugs are not copied into HubSpot. The service loads the list from ClickUp, keeps it in memory, and refreshes it in the background every 5 minutes. The card's **Refresh from ClickUp** button forces an immediate reload.

### Setup

1. Find the list ID with `npm run find-list -- "Bugs (Suspected)"`, or copy the number after `/li/` from the list's URL in ClickUp.
2. Add `CLICKUP_BUG_LIST_ID` to `service/.env`.
3. If you ran the earlier bug-pipeline backfill, remove it:

   ```bash
   npm run cleanup:dry-run
   npm run cleanup
   ```

4. Create the link properties with `npm run setup:hubspot`.
5. Restart the service with `npm run dev`.
6. From the `hubspot` folder, run `hs project upload`.
7. Add the card to the help desk sidebar: **Settings > Inbox & Help Desk > Help Desk > Sidebar customization**, open **Default view**, click **Add card**, choose **ClickUp bug**, then **Save and exit**. This needs Super Admin permissions and Service Hub Professional or Enterprise.

### API

All `/api` routes require a valid HubSpot request signature.

| Route | Purpose |
| --- | --- |
| `GET /api/bugs?query=&status=open` | Search bugs. `status` is `open`, `all`, or a ClickUp status name. Returns up to 25, most recently updated first |
| `GET /api/tickets/:ticketId/linked-bug` | The ticket's linked bug, with its current ClickUp status |
| `PUT /api/tickets/:ticketId/linked-bug` | Link a bug. Body: `{ "bugId": "...", "details": "...", "userName": "Agent 06" }`. Immediately after creation, use `justCreated: true` instead of details. |
| `DELETE /api/tickets/:ticketId/linked-bug` | Remove the link |

## Roadmap

**Next**
- Deploy the service to Render
- Write the link back to ClickUp (a comment or custom field with the HubSpot ticket link)
- Saved help desk views, such as open tickets with no linked bug

**Later**
- AI suggestions for the most likely bug on each ticket
- Link many tickets to one bug at once

## Agent attribution

The ticket card sends the current HubSpot user's display name (`context.user.firstName` + `lastName`) as `userName` when creating or linking a bug. For this team, that name contains the agent number, such as `Agent 06`. This is the person clicking the card, independent of the ticket owner or original ticket creator.

New bugs store `Filed from HubSpot by Agent 06` in the existing ClickUp **Note** custom field. Linking adds the same attribution to that field without replacing existing notes or repeating an identical entry. Every link also posts an activity comment with the agent name, school, reporter and ticket URL; existing-bug reports include the supplied details. The immediate link after creation posts a `Bug created from HubSpot` comment.

Older card versions that omit `userName` fall back to the signed HubSpot user email. The ClickUp activity author remains the account associated with the integration token; the comment text identifies the HubSpot agent.

Deploy the service changes and upload the HubSpot project to enable display names on both ticket card locations. No new scopes, fields or agent-number mapping are required. This applies to future links; historical bugs are not backfilled. Run `npm test` from `service/` for mocked API regression tests.

Note updates are serialized per bug within one service process. ClickUp offers no conditional update for this field, so concurrent manual edits or writes from multiple service instances can still race. A failed ClickUp write prevents the HubSpot link from being saved, but the two systems are not transactional: a successful Note write can remain if posting the activity comment fails.

## Linking bugs across quarters

Linking a bug from an older list now creates a copy in the current destination chosen by `getBugLists()` (including `CLICKUP_CREATE_LIST_ID` when configured). A bug already in that list is used directly. The HubSpot ticket, new report comment and agent attribution all point to the current-quarter task; the original task remains unchanged.

Copies retain the name, description, priority, tags available in the destination space, and the linker's Ticket URL, Reporting Schools and Note fields. They start with the destination list's default status. Historical comments, attachments, subtasks, assignments and other custom fields stay on the original, accessible through the `Original bug` link in the copy's description.

Before creating a copy, the service searches the current list, including completed tasks and all pages, for that original bug's identity. This survives service restarts and allows a prior-quarter copy and its original to share one current-quarter copy. Keep the `Original bug` line in copied descriptions. Copies created manually without that line cannot be recognized automatically. Concurrent copy requests are coalesced within one service process; multiple instances would need a shared lock to guarantee uniqueness.

Report validation happens before copying. If a later step fails, any created copy remains available for retry; the HubSpot link is only saved after the report and attribution succeed. Existing historical ticket links are not changed in bulk.

## Copying ticket attachments to ClickUp

Both ticket card paths list the ticket's attachments with checkboxes: files uploaded on the web form, files on notes, and files on emails in the ticket's thread. Everything is checked by default except images under 15 KB (usually email signature logos) and files over 50 MB, which have to be attached in ClickUp by hand.

- **Create a new bug:** checked files are uploaded to the new task and added under an `Attachments` heading at the end of its description. Images show inline; other files are links.
- **Add to an existing bug:** checked files are uploaded to the bug and a second comment, "Attachments from HubSpot", lists them with a link back to the ticket. The description is left alone.

Uploaded files are named `<name>-hs<HubSpot file id>.<ext>`. That id is how the service tells a file is already on the bug, so linking a second ticket with the same file, or retrying, does not upload it twice. HubSpot stores web form uploads with a meaningless name and no extension, so they are named `web-form-upload` and their type is read from the file's first bytes.

Email attachments need the app's `sales-email-read` scope. Until it is approved, the card says so and copies only form and note files.
