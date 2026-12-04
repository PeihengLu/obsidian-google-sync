# Google Sync

Google Sync is an Obsidian plugin. A `google-sync` block in a periodic note says what that note shows and what gets synced. Task lines stay in [Obsidian Tasks](https://github.com/obsidian-tasks-group/obsidian-tasks) syntax. The plugin reads those lines and talks to Google Calendar and Google Tasks. It runs on the desktop and on iPad.

Calendar is pulled every 30 minutes. Tasks sync every 5 minutes, and again shortly after a note in a synced folder changes. Nothing is written back to Google Calendar. Google Task lists are not created; the block names a list that already exists.

## Requirements

- Obsidian 1.5 or newer
- The Tasks plugin
- A Google account
- Periodic Notes, if you want daily and weekly notes to carry the blocks. The blocks also work in any other note.

For event lines to show the location checkbox, give Tasks a custom status `l` named location, with type **NON_TASK**. The theme can then draw that status. The checkbox is not clickable.

## Install

Clone the plugin into the vault:

```bash
mkdir -p "/path/to/vault/.obsidian/plugins"
git clone https://github.com/PeihengLu/obsidian-google-sync.git "/path/to/vault/.obsidian/plugins/google-sync"
```

In Obsidian, turn on community plugins if they are off, then enable **Google Sync**. Reload Obsidian after each update.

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
5. In Obsidian, open **Settings → Google Sync**. Paste the client ID and client secret.
6. Set **Timezone** to the timezone of the calendar, for example `Europe/London`. A blank timezone uses the device.
7. Click **Connect**. Google opens in the browser. After you allow access, the browser tries to open `http://localhost` and fails. Copy that full address, paste it into the dialog in Obsidian, and click **Finish**.

Connect works the same on the computer and on the iPad. The account is stored in the plugin settings, so Obsidian Sync can carry it to the other device when community plugin settings are included in Sync. The settings contain the refresh token. Treat the vault’s plugin data as private.

## Blocks

Put a fenced block in the note. The language tag is `google-sync`. Each line is `key: value`.

### Calendar

In a daily note whose filename is `YYYY-MM-DD`:

````markdown
```google-sync
calendar: day
```
````

That renders the events for the note’s date. In a weekly note whose filename is `gggg-[W]ww`, such as `2026-W49`:

````markdown
```google-sync
calendar: week
```
````

That renders Monday through Sunday of that ISO week. A `calendar: week` block in a daily note uses the week that contains the note’s date. A block in a note with neither kind of name uses today.

Events are shown as Tasks location lines: a checked, non-clickable `l` checkbox, the time, the title, and a meeting link when Google has one. The link is labelled Zoom, Teams, or Meet. The pull covers 7 days back and 28 days ahead, which is enough for the open daily and weekly notes. **Pull Google Calendar** runs a pull immediately.

### Tasks

````markdown
```google-sync
tasks: today
from: projects/active
list: Today
```
````

`from` is a vault folder. Several folders are separated by commas. `list` is the title of an existing Google Tasks list. It defaults to `Today`.

The block does not copy the tasks into the periodic note. It tells the plugin which notes supply today’s tasks, and which Google list receives them. In reading view the block shows that sentence.

A task is included when it is an open Tasks action and either it carries the highest priority `🔺` or its scheduled date `⏳ YYYY-MM-DD` is today. A highest task with open children includes those children under it. A highest task with no open children, sitting under an open parent, is grouped under that parent. Statuses `x`, `e`, `-`, `l`, and `r` are not actions, so reminders and events stay in the vault.

Checking the task off in Google Tasks checks the vault line through the Tasks plugin, including its done date and recurrence. The Google task is then removed. Tasks that are no longer in today’s set are removed from the list on the next sync. **Sync Google Tasks** runs a sync immediately.

Several task blocks may name different lists. Each list is synced from the folders named on its blocks.

## Settings

| Setting | Meaning |
| --- | --- |
| Client ID, client secret | The desktop OAuth client from the Google Cloud project |
| Google account | Connect or reconnect. Paste the failed `http://localhost` address to finish |
| Timezone | IANA name used when calendar times are written |
| Calendar pull | Minutes between pulls. Default 30 |
| Task sync | Minutes between syncs. Default 5 |

## Commands

- **Pull Google Calendar**
- **Sync Google Tasks**
- **Reconnect Google account**
