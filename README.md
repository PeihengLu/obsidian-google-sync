# Google Periodic Sync

> **Work in progress:** This plugin is still under active development. Behavior and settings may change between releases.

Google Periodic Sync is an Obsidian plugin, and it has two components:
1. A `google-periodic-sync` block in a periodic note can pulls the event for the specific day or week from Google Calendar.
2. Working with the Tasks plugin, it sends chosen tasks in Obsidian to Google Tasks for easier access everywhere, and the sync is two way, checked tasks in google task would have its state synced to Obsidian with polling rate defined by you. Which tasks to sync is chosen in settings. Task lines stay in [Obsidian Tasks](https://github.com/obsidian-tasks-group/obsidian-tasks) syntax. The plugin reads those lines and talks to Google Calendar and Google Tasks.

The plugin runs on the desktop and on iPad.

## Requirements

- Obsidian 1.5 or newer
- The Tasks plugin (only required when **Enable task sync** is on)
- A Google account
- Periodic Notes, if you want daily and weekly notes to carry the blocks. The blocks also work in any other note.

For event lines to show the location checkbox, give Tasks a custom status `l` named location, with type **NON_TASK**. The theme can then draw that status. The checkbox is not clickable.

## Install

Clone the plugin into the vault:

```bash
mkdir -p "/path/to/vault/.obsidian/plugins"
git clone https://github.com/PeihengLu/obsidian-google-sync.git "/path/to/vault/.obsidian/plugins/google-periodic-sync"
```

In Obsidian, turn on community plugins if they are off, then enable **Google Periodic Sync**. Reload Obsidian after each update.

If an older calendar-and-tasks plugin is still enabled, turn it off first. Two plugins syncing the same Google Tasks list will fight over the same tasks.

## Google Cloud project

The plugin signs in as you. Google requires an OAuth client that you create. The client ID and secret stay in this plugin’s settings. They are not in this repository.

1. Open [Google Cloud Console](https://console.cloud.google.com/) and create a project.
2. Open **APIs & Services → Library** and enable both APIs:
   - Google Calendar API
   - Google Tasks API
3. Open **APIs & Services → OAuth consent screen**.
   - User type: **External**.
   - Fill in the app name, your email as user support, and your email as the developer contact.
   - Add these scopes:
     - `https://www.googleapis.com/auth/calendar.events`
     - `https://www.googleapis.com/auth/tasks`
   - If the app stays in **Testing**, add the Google account you will sync as a test user. A personal vault can stay in Testing. Tokens in Testing expire after seven days until the app is published, so publish it once you are happy with the consent screen, or reconnect when Google asks again.
4. Open **APIs & Services → Credentials → Create credentials → OAuth client ID**.
   - Application type: **Desktop app**.
   - Copy the client ID and client secret.
5. In Obsidian, open **Settings → Google Periodic Sync**. Paste the client ID and client secret.
6. Set **Timezone** to the timezone of the calendar, for example `Europe/London`. A blank timezone uses the device.
7. Click **Connect**. Google opens in the browser. After you allow access, the browser tries to open `http://localhost` and fails. Copy that full address, paste it into the dialog in Obsidian, and click **Finish**.

Connect works the same on the computer and on the iPad. The account is stored in the plugin settings, so Obsidian Sync can carry it to the other device when community plugin settings are included in Sync. The settings contain the refresh token. Treat the vault’s plugin data as private.

## Blocks

Put a fenced block in the note. The language tag is `google-periodic-sync` (`google-sync` is also accepted). Each line is `key: value`.

### Calendar

In a daily note whose filename is `YYYY-MM-DD`:

````markdown
```google-periodic-sync
calendar: day
```
````

That renders the events for the note’s date. In a weekly note whose filename is `gggg-[W]ww`, such as `2026-W49`:

````markdown
```google-periodic-sync
calendar: week
```
````

That renders Monday through Sunday of that ISO week. A `calendar: week` block in a daily note uses the week that contains the note’s date. A block in a note with neither kind of name uses today.

Events are shown as Tasks location lines: a checked, non-clickable `l` checkbox, the time, the title, and a meeting link when Google has one. The link is labelled Zoom, Teams, or Meet. The pull covers 7 days back and 28 days ahead, which is enough for the open daily and weekly notes. **Pull Google Calendar** runs a pull immediately.

## Tasks

Task sync is configured in **Settings → Google Periodic Sync**, not in a block. The plugin reads Tasks lines from the vault and sends the selected ones to an existing Google Tasks list. The default list name is **Today**.

A task is selected when it is an open Tasks action and it matches at least one enabled rule:

| Rule | Default | Matches |
| --- | --- | --- |
| Highest priority | On | `🔺` |
| Scheduled today | Off | `⏳` date is today |
| Due today | Off | `📅` date is today |
| Tags | Off | One of the tags typed in the setting |

**Include parent tasks** and **Include child tasks** are both on by default. Parents adds open ancestors of a selected task. Children adds open descendants. Google Tasks only nests one level, so deeper tasks are placed directly under the top selected ancestor. Statuses `x`, `e`, `-`, `l`, and `r` are not actions, so reminders and events stay in the vault.

**Task folders** limits the search. Several folders are separated by commas. Blank searches the whole vault. An example is `projects/active`.

Checking the task off in Google Tasks checks the vault line through the Tasks plugin, including its done date and recurrence. The Google task is then removed. Tasks that no longer match are removed from the list on the next sync. **Sync Google Tasks** runs a sync immediately.

## Sync intervals

Both intervals are in minutes.

Google Calendar allows 600 requests a minute per user. The recommended calendar pull is **30** minutes. Anything under 5 is raised to 5.

Google Tasks has a free courtesy limit of **50,000 queries per day** for the Cloud project. A task that is already in sync does not cost a query. A quiet sync asks only for tasks changed since last time, which is one query, and the list id is remembered so it is not looked up again. A new, edited, completed, or removed task costs one query when that happens, not on every sync. At the recommended **2** minutes that is about 700 queries a day. A smaller number still waits 2 minutes. Polling runs only while Obsidian is open.

## Settings

| Setting | Meaning |
| --- | --- |
| Client ID, client secret | The desktop OAuth client from the Google Cloud project |
| Google account | Connect or reconnect. Paste the failed `http://localhost` address to finish |
| Timezone | IANA name used when calendar times are written |
| Calendar pull | Minutes between pulls. Recommended 30, shortest 5 |
| Enable task sync | Turn off to use Google Calendar only and disable all Google Tasks syncing |
| Task list | Existing Google Tasks list. Default `Today` |
| Task folders | Where to read tasks. Blank is the whole vault |
| Highest priority, scheduled today, due today, tags | Which open tasks are selected. Highest priority starts on |
| Include parent tasks, include child tasks | Extend the selection up or down the tree. Both start on |
| Task sync | Minutes between syncs. A quiet sync is one query. Recommended 2 |

## Commands

- **Pull Google Calendar**
- **Sync Google Tasks**
- **Reconnect Google account**
