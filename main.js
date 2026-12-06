"use strict";

const { MarkdownRenderer, Modal, Notice, Plugin, PluginSettingTab, Setting, TFile, requestUrl } = require("obsidian");

const GOOGLE_SCOPES = [
  "https://www.googleapis.com/auth/calendar.events",
  "https://www.googleapis.com/auth/tasks",
];
const REDIRECT_URI = "http://localhost";
const TOKEN_URI = "https://oauth2.googleapis.com/token";
const BLOCK_RE = /```google-(?:periodic-)?sync[^\n]*\r?\n([\s\S]*?)```/gi;

let clockZone = "UTC";

let accountToken = null;
let persistToken = async () => {};

function currentToken() {
  return accountToken;
}

async function storeToken(token) {
  accountToken = token;
  await persistToken(token);
}

function openUrl(url) {
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.target = "_blank";
  anchor.rel = "noopener";
  anchor.click();
}

function authUrl(client) {
  const params = new URLSearchParams({
    client_id: client.client_id,
    redirect_uri: REDIRECT_URI,
    response_type: "code",
    scope: GOOGLE_SCOPES.join(" "),
    access_type: "offline",
    prompt: "consent",
  });
  return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
}

function codeFromPaste(text) {
  const raw = String(text || "").trim();
  if (!raw) return "";
  try {
    return new URL(raw).searchParams.get("code") || "";
  } catch (err) {
    const match = raw.match(/(?:^|[?&\s])code=([^&\s]+)/);
    return match ? decodeURIComponent(match[1]) : raw;
  }
}

function tokenFresh(token) {
  if (!token || !token.token || !token.expiry) return false;
  return Date.parse(token.expiry) - Date.now() > 60 * 1000;
}

async function refreshAccessToken(token) {
  const body = new URLSearchParams({
    client_id: token.client_id,
    client_secret: token.client_secret,
    refresh_token: token.refresh_token,
    grant_type: "refresh_token",
  });
  const response = await requestUrl({
    url: token.token_uri || "https://oauth2.googleapis.com/token",
    method: "POST",
    contentType: "application/x-www-form-urlencoded",
    body: body.toString(),
  });
  token.token = response.json.access_token;
  if (response.json.refresh_token) token.refresh_token = response.json.refresh_token;
  token.expiry = new Date(Date.now() + Number(response.json.expires_in || 3600) * 1000).toISOString();
  await storeToken(token);
  return token;
}

async function accessToken() {
  let token = currentToken();
  if (!token) throw new Error("Google account is not connected. Connect it in the plugin settings.");
  if (!tokenFresh(token)) {
    if (!token.refresh_token) throw new Error("Google token cannot be refreshed. Connect the account again.");
    token = await refreshAccessToken(token);
  }
  return token.token;
}

async function google(apiUrl, options = {}) {
  const token = await accessToken();
  const headers = Object.assign({ Authorization: `Bearer ${token}` }, options.headers || {});
  try {
    return await requestUrl({
      url: apiUrl,
      method: options.method || "GET",
      headers,
      contentType: options.body ? "application/json" : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
      throw: true,
    });
  } catch (err) {
    if (err.status !== 401) throw err;
    const stored = currentToken();
    if (!stored) throw err;
    stored.expiry = new Date(0).toISOString();
    await refreshAccessToken(stored);
    headers.Authorization = `Bearer ${stored.token}`;
    return requestUrl({
      url: apiUrl,
      method: options.method || "GET",
      headers,
      contentType: options.body ? "application/json" : undefined,
      body: options.body ? JSON.stringify(options.body) : undefined,
      throw: true,
    });
  }
}

async function listAll(url) {
  const items = [];
  let page = url;
  while (page) {
    const response = await google(page);
    items.push(...(response.json.items || []));
    const next = response.json.nextPageToken;
    if (!next) break;
    const join = page.includes("?") ? "&" : "?";
    page = `${url.split("&pageToken=")[0]}${join}pageToken=${encodeURIComponent(next)}`;
  }
  return items;
}

async function exchangeCode(client, pasted) {
  const code = codeFromPaste(pasted);
  if (!code) throw new Error("Paste the full address from the browser.");
  const body = new URLSearchParams({
    code,
    client_id: client.client_id,
    client_secret: client.client_secret,
    redirect_uri: REDIRECT_URI,
    grant_type: "authorization_code",
  });
  let response;
  try {
    response = await requestUrl({
      url: client.token_uri || "https://oauth2.googleapis.com/token",
      method: "POST",
      contentType: "application/x-www-form-urlencoded",
      body: body.toString(),
      throw: true,
    });
  } catch (err) {
    const detail = err && err.json && (err.json.error_description || err.json.error);
    throw new Error(detail || "Google did not accept that address. Copy the full browser address and try again.");
  }
  const previous = currentToken();
  const token = {
    token: response.json.access_token,
    refresh_token: response.json.refresh_token || (previous && previous.refresh_token) || "",
    token_uri: client.token_uri || "https://oauth2.googleapis.com/token",
    client_id: client.client_id,
    client_secret: client.client_secret,
    scopes: GOOGLE_SCOPES,
    expiry: new Date(Date.now() + Number(response.json.expires_in || 3600) * 1000).toISOString(),
  };
  if (!token.refresh_token) throw new Error("Google did not return a refresh token. Connect again.");
  await storeToken(token);
  return token;
}

class GoogleConnectModal extends Modal {
  constructor(app, client, onDone) {
    super(app);
    this.client = client;
    this.onDone = onDone;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.createEl("h2", { text: "Connect Google" });
    contentEl.createEl("p", {
      text: "After you allow access, the browser tries to open a local page and fails. Copy that full address and paste it here.",
    });
    const input = contentEl.createEl("textarea");
    input.placeholder = "http://localhost/?code=...";
    input.rows = 4;
    input.style.width = "100%";
    new Setting(contentEl).addButton((button) =>
      button
        .setButtonText("Finish")
        .setCta()
        .onClick(async () => {
          button.setDisabled(true);
          try {
            await exchangeCode(this.client, input.value);
            new Notice("Google account connected.");
            this.close();
          } catch (err) {
            button.setDisabled(false);
            new Notice(err && err.message ? err.message : String(err));
          }
        })
    );
    openUrl(authUrl(this.client));
  }

  onClose() {
    this.contentEl.empty();
    if (this.onDone) this.onDone();
  }
}

const TASK_RE = /^(\s*)-\s*\[([^\]]+)\]\s+(.*)$/;
const TASK_LINE_RE = /^(\s*[-*+]\s+\[)([^\]]+)(\]\s+)(.*)$/;
const SCHED_RE = /(⏳\s*)(\d{4}-\d{2}-\d{2})/;
const DUE_RE = /(📅\s*)(\d{4}-\d{2}-\d{2})/;
const CALENDAR_RECOMMENDED_MINUTES = 30;
const CALENDAR_MIN_MINUTES = 5;
const META_RE = /[🔁⏳➕📅🛫❌🆔🔺⏬⏫🔼🔽]/;
const WIKILINK_RE = /\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g;
const MD_LINK_RE = /\[([^\]]*)\]\(([^)]+)\)/g;
const URL_RE = /https?:\/\/\S+/g;
const DONE_RE = /\s*✅\s*\d{4}-\d{2}-\d{2}/;
const RECUR_RE = /🔁\s*every\s+(?:(\d+)\s+)?(day|days|week|weeks|month|months|year|years)\b/i;
const CLOCK_IN_TITLE = /\s+\d{1,2}:\d{2}\s*-\s*\d{1,2}:\d{2}\s*$/;
const MEETING_RE = /https?:\/\/[^\s<>)\]"']+/g;
const GENERIC_PLACE = new Set(["teams", "microsoft teams meeting"]);
const SYNC_SKIP_RE = /obsidian-sync:\s*(reminder|day-task)/;
const DONE_STATUS = new Set(["x", "e", "-"]);

function projectName(path) {
  return String(path || "").split("/").pop().replace(/\.md$/, "");
}

function cleanTitle(body) {
  let text = String(body || "").split(META_RE)[0].trim();
  text = text.replace(WIKILINK_RE, (_match, target, alias) => {
    const shown = String(alias || "").trim();
    const dest = String(target || "").trim();
    if (shown) return shown;
    if (dest.includes("#")) return dest.split("#")[1].trim() || dest;
    return dest;
  });
  text = text.replace(MD_LINK_RE, "$1");
  text = text.replace(URL_RE, "");
  text = text.replace(/\*\*/g, "");
  return text.replace(/\s{2,}/g, " ").trim();
}

function isOpenAction(status) {
  if (DONE_STATUS.has(status) || status === "l" || status === "r") return false;
  const trimmed = String(status || "").trim();
  return trimmed === "" || trimmed === "/";
}

function parseMarkdown(path, text) {
  const roots = [];
  const stack = [];
  String(text || "").split(/\r?\n/).forEach((line, index) => {
    const match = TASK_RE.exec(line);
    if (!match) return;
    const indent = match[1].replace(/\t/g, "    ").length;
    const sched = match[3].match(SCHED_RE);
    const node = {
      path,
      line: index + 1,
      indent,
      status: match[2],
      body: match[3],
      scheduled: sched ? sched[2] : null,
      due: (match[3].match(DUE_RE) || [])[2] || null,
      children: [],
      key: `${path}:${index + 1}`,
    };
    while (stack.length && stack[stack.length - 1].indent >= indent) stack.pop();
    if (stack.length) stack[stack.length - 1].children.push(node);
    else roots.push(node);
    stack.push(node);
  });
  return roots;
}

function iterNodes(roots) {
  const found = [];
  const walk = (node) => {
    found.push(node);
    node.children.forEach(walk);
  };
  roots.forEach(walk);
  return found;
}

function taskTagSet(value) {
  return String(value || "")
    .split(/[,\s]+/)
    .map((tag) => tag.trim().replace(/^#/, "").toLowerCase())
    .filter(Boolean);
}

function bodyHasTag(body, tags) {
  if (!tags.length) return false;
  const found = new Set();
  const pattern = /(^|\s)#([^\s#]+)/g;
  let match;
  while ((match = pattern.exec(body))) found.add(match[2].toLowerCase());
  return tags.some((tag) => found.has(tag));
}

function recommendedTaskMinutes() {
  return 2;
}

function buildDesired(nodes, today, options) {
  const tags = taskTagSet(options.taskTags);
  const parentOf = new Map();
  const indexParents = (node, parent) => {
    if (parent) parentOf.set(node.key, parent);
    node.children.forEach((child) => indexParents(child, node));
  };
  nodes.forEach((root) => indexParents(root, null));

  const matches = (node) => {
    if (!isOpenAction(node.status)) return false;
    if (options.syncHighest && node.body.includes("🔺")) return true;
    if (options.syncScheduled && node.scheduled === today) return true;
    if (options.syncDue && node.due === today) return true;
    if (options.syncTags && bodyHasTag(node.body, tags)) return true;
    return false;
  };

  const included = new Set();
  const all = iterNodes(nodes);
  for (const node of all) {
    if (!matches(node)) continue;
    included.add(node.key);
    if (options.includeChildren) {
      const pending = [...node.children];
      while (pending.length) {
        const child = pending.shift();
        if (!isOpenAction(child.status)) continue;
        included.add(child.key);
        pending.push(...child.children);
      }
    }
    if (options.includeParents) {
      let current = parentOf.get(node.key);
      const seen = new Set();
      while (current && !seen.has(current.key)) {
        seen.add(current.key);
        if (!isOpenAction(current.status)) break;
        included.add(current.key);
        current = parentOf.get(current.key);
      }
    }
  }

  const desired = {};
  for (const node of all) {
    if (!included.has(node.key)) continue;
    let top = node;
    let current = parentOf.get(node.key);
    const seen = new Set();
    while (current && !seen.has(current.key) && included.has(current.key)) {
      seen.add(current.key);
      top = current;
      current = parentOf.get(current.key);
    }
    const parentKey = top.key === node.key ? null : `ot:${today}:${top.key}`;
    const key = `ot:${today}:${node.key}`;
    desired[key] = {
      kind: parentKey ? "otc" : "ot",
      key,
      title: cleanTitle(node.body).slice(0, 200),
      notes: projectName(node.path),
      due: null,
      parentKey,
      path: node.path,
      line: node.line,
      expectStatus: null,
    };
  }
  return desired;
}

function pad(value) {
  return String(value).padStart(2, "0");
}

function bumpDate(iso, amount, unit) {
  const [year, month, day] = iso.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  const name = unit.toLowerCase().replace(/s$/, "");
  if (name === "day") date.setUTCDate(date.getUTCDate() + amount);
  else if (name === "week") date.setUTCDate(date.getUTCDate() + amount * 7);
  else if (name === "month") date.setUTCMonth(date.getUTCMonth() + amount);
  else if (name === "year") date.setUTCFullYear(date.getUTCFullYear() + amount);
  else throw new Error(`Unsupported recurrence unit: ${unit}`);
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function addDays(iso, amount) {
  return bumpDate(iso, amount, "day");
}

function londonParts(date) {
  const fmt = new Intl.DateTimeFormat("en-GB", {
    timeZone: clockZone || "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = {};
  for (const part of fmt.formatToParts(date)) parts[part.type] = part.value;
  return { day: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

function londonToday(now = new Date()) {
  return londonParts(now).day;
}

function londonMidnight(isoDay) {
  const guess = new Date(`${isoDay}T00:00:00Z`);
  const got = londonParts(guess);
  const wanted = Date.parse(`${isoDay}T00:00:00Z`);
  const actual = Date.parse(`${got.day}T${got.time}:00Z`);
  return new Date(guess.getTime() - (actual - wanted));
}

function plain(value) {
  if (!value || value === "missing value") return "";
  return String(value).split(/\s+/).join(" ").trim();
}

function unwrapUrl(url) {
  const trimmed = String(url || "").replace(/[.,]+$/, "");
  try {
    const parsed = new URL(trimmed);
    if (parsed.hostname.includes("google.") && parsed.pathname.startsWith("/url")) {
      const inner = parsed.searchParams.get("q");
      if (inner) return unwrapUrl(inner);
    }
  } catch (_err) {
    return trimmed;
  }
  return trimmed;
}

function meetingLink(...blobs) {
  const found = [];
  for (const blob of blobs) {
    if (!blob) continue;
    const matches = String(blob).match(MEETING_RE) || [];
    for (const match of matches) {
      const url = unwrapUrl(match);
      if (!found.includes(url)) found.push(url);
    }
  }
  const rank = (url) => {
    const host = url.toLowerCase();
    if (host.includes("zoom.us") || host.includes("zoom.com")) return 0;
    if (host.includes("teams.microsoft") || host.includes("teams.live")) return 1;
    if (host.includes("meet.google")) return 2;
    return 3;
  };
  found.sort((a, b) => rank(a) - rank(b));
  return found[0] || "";
}

function linkLabel(url) {
  const host = url.toLowerCase();
  if (host.includes("zoom.us") || host.includes("zoom.com")) return "Zoom";
  if (host.includes("teams.microsoft") || host.includes("teams.live")) return "Teams";
  if (host.includes("meet.google")) return "Meet";
  return "Link";
}

function placeText(location) {
  const text = plain(location);
  if (!text || GENERIC_PLACE.has(text.toLowerCase()) || /https?:\/\//.test(text)) return "";
  return text;
}

function allDayText(shown, span) {
  return span <= 1 ? shown : `${shown} · ${span} days`;
}

function eventRow(day, start, end, allDay, endDay, summary, location, description) {
  const title = plain(summary).replace(CLOCK_IN_TITLE, "") || "(no title)";
  const place = placeText(location);
  const meeting = meetingLink(location, description);
  let shown = place ? `${title} · ${place}` : title;
  if (meeting) shown = `${shown} [${linkLabel(meeting)}](${meeting})`;
  const titleKey = title.toLowerCase().split(/\s+/).join(" ");
  if (allDay) {
    const span = Math.max(0, Math.round((Date.parse(`${endDay}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86400000));
    return {
      day,
      sort: "0",
      text: allDayText(shown, span),
      key: `${day}|all|${titleKey}`,
      hasLink: Boolean(meeting),
      allDay: true,
      span,
      shown,
    };
  }
  return {
    day,
    sort: `1${start}`,
    text: `${start}–${end} ${shown}`,
    key: `${day}|${start}|${end}|${titleKey}`,
    hasLink: Boolean(meeting),
    allDay: false,
    span: 0,
    shown,
  };
}

function rowsFromGoogleEvent(item) {
  if (!item || item.status === "cancelled") return [];
  const eventType = item.eventType || "default";
  if (eventType !== "default" && eventType !== "outOfOffice") return [];
  if (SYNC_SKIP_RE.test(item.description || "")) return [];
  const extras = [item.hangoutLink || "", item.description || ""];
  for (const entry of (item.conferenceData && item.conferenceData.entryPoints) || []) extras.push(entry.uri || "");
  const description = extras.filter(Boolean).join("\n");
  const start = item.start || {};
  const end = item.end || {};
  const summary = item.summary || "(no title)";
  if (start.date) {
    return [eventRow(start.date, "", "", true, end.date || start.date, summary, item.location, description)];
  }
  if (!start.dateTime) return [];
  const startParts = londonParts(new Date(start.dateTime));
  const endParts = londonParts(new Date(end.dateTime || start.dateTime));
  return [eventRow(startParts.day, startParts.time, endParts.time, false, endParts.day, summary, item.location, description)];
}

function preferRow(row, previous) {
  const span = Math.max(row.span, previous.span);
  let base = row.hasLink === previous.hasLink ? (row.span >= previous.span ? row : previous) : row.hasLink ? row : previous;
  if (base.allDay && span !== base.span) {
    base = Object.assign({}, base, { span, text: allDayText(base.shown, span) });
  }
  return base;
}

function mergeRows(rows) {
  const chosen = new Map();
  for (const row of rows) {
    const previous = chosen.get(row.key);
    chosen.set(row.key, previous ? preferRow(row, previous) : row);
  }
  const grouped = new Map();
  for (const row of chosen.values()) {
    if (!grouped.has(row.day)) grouped.set(row.day, []);
    grouped.get(row.day).push(row);
  }
  const days = {};
  for (const [day, items] of grouped) {
    items.sort((a, b) => (a.sort < b.sort ? -1 : a.sort > b.sort ? 1 : 0));
    days[day] = items.map((item) => item.text);
  }
  return days;
}

function renderEvents(grouped) {
  const lines = ["# Events", ""];
  const days = Object.keys(grouped).sort();
  if (!days.length) {
    lines.push("No events in this window.", "");
    return lines.join("\n");
  }
  for (const day of days) {
    lines.push(`## ${day}`);
    for (const text of grouped[day]) lines.push(`- [l] ${text}`);
    lines.push("");
  }
  return lines.join("\n");
}

function taskFingerprint(item) {
  return [item.title, item.notes, item.due || "", item.parentKey || ""].join("|");
}

function isOpenRemoteTask(task) {
  return Boolean(task && task.id && task.status !== "completed" && !task.deleted && !task.hidden);
}

function remoteTaskSignature(title, notes, parentId) {
  return [
    String(title || "").trim(),
    String(notes || "").trim(),
    String(parentId || ""),
  ].join("\0");
}

function desiredTaskSignature(item, parentId) {
  return remoteTaskSignature(item.title || "(untitled)", item.notes || "", parentId || "");
}

function taskContentSignature(title, notes) {
  return [String(title || "").trim(), String(notes || "").trim()].join("\0");
}

function lineRecord(lines, lineNo) {
  const raw = lines[lineNo - 1];
  if (typeof raw !== "string") return null;
  const match = TASK_LINE_RE.exec(raw);
  if (!match) return null;
  return { raw, prefix: match[1], status: match[2], mid: match[3], body: match[4] };
}

function findTaskLine(lines, title, expectStatus) {
  for (let index = 0; index < lines.length; index++) {
    const record = lineRecord(lines, index + 1);
    if (!record) continue;
    if (expectStatus != null && record.status !== expectStatus) continue;
    if (expectStatus == null && !isOpenAction(record.status)) continue;
    if (cleanTitle(record.body) === title) return index + 1;
  }
  return 0;
}

function completeTaskLine(text, lineNo, today, expectStatus, title) {
  const newline = text.includes("\r\n") ? "\r\n" : "\n";
  const ended = /\n$/.test(text);
  const lines = text.split(/\r?\n/);
  if (ended && lines.length && lines[lines.length - 1] === "") lines.pop();
  let record = lineRecord(lines, lineNo);
  const titleOk = record && (!title || cleanTitle(record.body) === title);
  const statusOk = record && !DONE_STATUS.has(record.status) && (expectStatus == null || record.status === expectStatus);
  if (!titleOk || !statusOk) {
    const found = title ? findTaskLine(lines, title, expectStatus) : 0;
    record = found ? lineRecord(lines, found) : null;
    lineNo = found;
  }
  if (!record || DONE_STATUS.has(record.status)) return null;
  if (expectStatus != null && record.status !== expectStatus) return null;
  const cleaned = record.body.replace(DONE_RE, "").replace(/\s+$/, "");
  lines[lineNo - 1] = `${record.prefix}x${record.mid}${cleaned} ✅ ${today}`;
  const recur = record.body.match(RECUR_RE);
  const sched = record.body.match(SCHED_RE);
  if (record.status === "r" && recur && sched) {
    const nextDue = bumpDate(sched[2], Number(recur[1] || 1), recur[2]);
    let nextBody = record.body.replace(SCHED_RE, `${sched[1]}${nextDue}`);
    nextBody = nextBody.replace(DONE_RE, "").replace(/\s+$/, "");
    const indent = (record.raw.match(/^(\s*)/) || ["", ""])[1];
    lines.splice(lineNo, 0, `${indent}- [r] ${nextBody}`);
  }
  return lines.join(newline) + (ended ? newline : "");
}

const CALENDAR_ID = "primary";

function googleAccountConnected() {
  const token = currentToken();
  return Boolean(token && (token.refresh_token || token.token));
}

function cleanFolder(value) {
  return String(value || "").trim().replace(/^\/+|\/+$/g, "");
}

function parseSpec(body) {
  const spec = {};
  for (const line of String(body || "").split(/\r?\n/)) {
    const match = line.trim().match(/^([A-Za-z][\w-]*)\s*:\s*(.+)$/);
    if (match) spec[match[1].toLowerCase()] = match[2].trim();
  }
  return spec;
}

function specsIn(text) {
  const found = [];
  const pattern = new RegExp(BLOCK_RE.source, BLOCK_RE.flags);
  let match;
  while ((match = pattern.exec(text))) found.push(parseSpec(match[1]));
  return found;
}

function fileInFolders(path, folders) {
  return folders.some((folder) => path === folder || path.startsWith(`${folder}/`));
}

function mondayOfIsoWeek(year, week) {
  const jan4 = new Date(Date.UTC(year, 0, 4));
  const dow = jan4.getUTCDay() || 7;
  const monday = new Date(jan4);
  monday.setUTCDate(jan4.getUTCDate() - (dow - 1) + (week - 1) * 7);
  const month = pad(monday.getUTCMonth() + 1);
  const day = pad(monday.getUTCDate());
  return `${monday.getUTCFullYear()}-${month}-${day}`;
}

function weekMonday(day) {
  const date = new Date(`${day}T00:00:00Z`);
  const dow = date.getUTCDay() || 7;
  return addDays(day, 1 - dow);
}

function daysForBlock(file, spec) {
  const mode = String(spec.calendar || "").toLowerCase();
  const name = file ? file.basename : "";
  const dayName = /^\d{4}-\d{2}-\d{2}$/.test(name) ? name : "";
  const weekName = name.match(/^(\d{4})-W(\d{2})$/i);
  if (mode === "week") {
    const monday = weekName
      ? mondayOfIsoWeek(Number(weekName[1]), Number(weekName[2]))
      : weekMonday(dayName || londonToday());
    return Array.from({ length: 7 }, (_, index) => addDays(monday, index));
  }
  if (mode === "day") return [dayName || londonToday()];
  return [];
}

function prefixDesired(desired, listTitle) {
  const out = {};
  for (const item of Object.values(desired)) {
    const key = `${listTitle}:${item.key}`;
    out[key] = Object.assign({}, item, {
      key,
      listTitle,
      parentKey: item.parentKey ? `${listTitle}:${item.parentKey}` : null,
    });
  }
  return out;
}

module.exports = class GoogleSyncPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign(
      {
        lists: {},
        tasks: {},
        lastError: "",
        googleToken: null,
        googleClient: null,
        eventsByDay: {},
        timezone: "",
        calendarMinutes: CALENDAR_RECOMMENDED_MINUTES,
        enableTaskSync: true,
        taskMinutes: 2,
        taskList: "Today",
        taskFolders: "",
        syncHighest: true,
        syncScheduled: false,
        syncDue: false,
        syncTags: false,
        taskTags: "",
        includeParents: true,
        includeChildren: true,
        lastTaskCount: 0,
        pastDays: 7,
        futureDays: 28,
      },
      await this.loadData()
    );
    this.state = this.settings;
    accountToken = this.settings.googleToken || null;
    persistToken = async (token) => {
      this.settings.googleToken = token;
      await this.saveData(this.settings);
    };
    this.addSettingTab(new GoogleSyncSettingTab(this.app, this));
    this.registerMarkdownCodeBlockProcessor("google-periodic-sync", (source, el, ctx) => this.renderBlock(source, el, ctx));
    this.registerMarkdownCodeBlockProcessor("google-sync", (source, el, ctx) => this.renderBlock(source, el, ctx));
    this.queue = Promise.resolve();
    this.registerEvent(this.app.vault.on("modify", (file) => this.onVaultChange(file)));
    this.registerEvent(this.app.vault.on("delete", (file) => this.onVaultChange(file)));
    this.registerEvent(this.app.vault.on("rename", (file) => this.onVaultChange(file)));
    this.addCommand({
      id: "pull-google-calendar",
      name: "Pull Google Calendar",
      callback: () => this.enqueue(() => this.pullCalendar()),
    });
    this.addCommand({
      id: "sync-google-tasks",
      name: "Sync Google Tasks",
      callback: () => {
        if (!this.taskSyncEnabled()) {
          new Notice("Google Periodic Sync: Task sync is disabled in settings.");
          return;
        }
        this.enqueue(() => this.syncTasks(true));
      },
    });
    this.addCommand({
      id: "reconnect-google",
      name: "Reconnect Google account",
      callback: () => this.enqueue(() => this.reconnect()),
    });
    this.restartTimers();
    this.register(() => window.clearInterval(this.eventTimer));
    this.register(() => window.clearInterval(this.taskTimer));
    this.register(() => window.clearTimeout(this.changeTimer));
    this.app.workspace.onLayoutReady(() => {
      this.startup = window.setTimeout(() => {
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        this.enqueue(async () => {
          await this.pullCalendar();
          if (this.taskSyncEnabled()) await this.syncTasks(true);
        });
      }, 15000);
    });
    this.register(() => window.clearTimeout(this.startup));
  }

  async reloadData() {
    const saved = await this.loadData();
    if (!saved || typeof saved !== "object") return;
    Object.assign(this.settings, saved);
    if (!this.settings.lists || typeof this.settings.lists !== "object") this.settings.lists = {};
    if (!this.settings.tasks || typeof this.settings.tasks !== "object") this.settings.tasks = {};
    if (!this.settings.eventsByDay || typeof this.settings.eventsByDay !== "object") this.settings.eventsByDay = {};
    accountToken = this.settings.googleToken || null;
  }

  enqueue(work) {
    const run = this.queue.then(work, work);
    this.queue = run.then(
      () => {},
      () => {}
    );
    return run;
  }

  fail(err) {
    const message = err && err.message ? err.message : String(err);
    this.state.lastError = message;
    this.saveData(this.state);
    new Notice(`Google Periodic Sync: ${message}`);
    console.error("Google Periodic Sync", err);
  }

  zone() {
    return this.settings.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  }

  flag(key, fallback) {
    return this.settings[key] === undefined ? fallback : Boolean(this.settings[key]);
  }

  taskSyncEnabled() {
    return this.flag("enableTaskSync", true);
  }

  taskSelection() {
    return {
      syncHighest: this.flag("syncHighest", true),
      syncScheduled: this.flag("syncScheduled", false),
      syncDue: this.flag("syncDue", false),
      syncTags: this.flag("syncTags", false),
      taskTags: this.settings.taskTags || "",
      includeParents: this.flag("includeParents", true),
      includeChildren: this.flag("includeChildren", true),
    };
  }

  taskIntervalMinutes() {
    const recommended = recommendedTaskMinutes();
    const chosen = Number(this.settings.taskMinutes) || recommended;
    return Math.max(recommended, chosen);
  }

  calendarIntervalMinutes() {
    const chosen = Number(this.settings.calendarMinutes) || CALENDAR_RECOMMENDED_MINUTES;
    return Math.max(CALENDAR_MIN_MINUTES, chosen);
  }

  millisUntilTaskSync() {
    const gap = this.taskIntervalMinutes() * 60 * 1000;
    if (!this.lastTaskSync) return 1500;
    return Math.max(1500, this.lastTaskSync + gap - Date.now());
  }

  restartTimers() {
    if (this.eventTimer) window.clearInterval(this.eventTimer);
    if (this.taskTimer) window.clearInterval(this.taskTimer);
    this.taskTimer = null;
    const calendarMinutes = this.calendarIntervalMinutes();
    this.eventTimer = window.setInterval(() => this.enqueue(() => this.pullCalendar()), calendarMinutes * 60 * 1000);
    if (this.taskSyncEnabled()) {
      const taskMinutes = this.taskIntervalMinutes();
      this.taskTimer = window.setInterval(() => this.enqueue(() => this.syncTasks()), taskMinutes * 60 * 1000);
    } else if (this.changeTimer) {
      window.clearTimeout(this.changeTimer);
      this.changeTimer = null;
    }
  }

  async renderBlock(source, el, ctx) {
    const spec = parseSpec(source);
    el.empty();
    if (spec.calendar) {
      const file = this.app.vault.getAbstractFileByPath(ctx.sourcePath);
      const days = daysForBlock(file instanceof TFile ? file : null, spec);
      const items = [];
      for (const day of days) items.push(...((this.settings.eventsByDay || {})[day] || []));
      if (!items.length) {
        el.createEl("p", { text: "No events." });
        return;
      }
      const list = el.createEl("ul", { cls: "contains-task-list" });
      list.style.paddingLeft = "1.4em";
      list.style.margin = "0.2em 0";
      for (const text of items) {
        const item = list.createEl("li", { cls: "task-list-item plugin-tasks-list-item is-checked" });
        item.dataset.task = "l";
        item.dataset.taskStatusName = "location";
        item.dataset.taskStatusType = "NON_TASK";
        item.style.margin = "0.2em 0";
        const box = item.createEl("input", { type: "checkbox", cls: "task-list-item-checkbox" });
        box.dataset.task = "l";
        box.checked = true;
        box.style.pointerEvents = "none";
        const body = item.createSpan();
        await MarkdownRenderer.render(this.app, String(text).replace(/^\[l\]\s*/, ""), body, ctx.sourcePath, this);
      }
      return;
    }
    el.createEl("p", { text: "Set calendar: day or calendar: week." });
  }

  taskFolders() {
    return String(this.settings.taskFolders || "")
      .split(",")
      .map(cleanFolder)
      .filter(Boolean);
  }

  onVaultChange(file) {
    if (!this.taskSyncEnabled()) return;
    if (!(file instanceof TFile) || file.extension !== "md") return;
    const folders = this.taskFolders();
    if (folders.length && !fileInFolders(file.path, folders)) return;
    if (this.changeTimer) window.clearTimeout(this.changeTimer);
    this.changeTimer = window.setTimeout(() => this.enqueue(() => this.syncTasks()), this.millisUntilTaskSync());
  }

  reconnect(onDone) {
    const client = this.settings.googleClient;
    if (!client || !client.client_id || !client.client_secret) {
      throw new Error("Google client details are missing from plugin settings.");
    }
    new GoogleConnectModal(this.app, client, onDone).open();
  }

  async pullCalendar() {
    try {
      await this.reloadData();
      clockZone = this.zone();
      const today = londonToday();
      const past = Math.max(0, Number(this.settings.pastDays) || 0);
      const future = Math.max(0, Number(this.settings.futureDays) || 0);
      const start = londonMidnight(addDays(today, -past)).toISOString();
      const end = londonMidnight(addDays(today, future)).toISOString();
      const events = await listAll(
        `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(CALENDAR_ID)}/events?singleEvents=true&orderBy=startTime&maxResults=250&timeMin=${encodeURIComponent(start)}&timeMax=${encodeURIComponent(end)}`
      );
      const rows = events.flatMap((event) => rowsFromGoogleEvent(event));
      await this.reloadData();
      this.settings.eventsByDay = mergeRows(rows);
      await this.saveData(this.settings);
      this.refreshOpenNotes();
    } catch (err) {
      this.fail(err);
    }
  }

  refreshOpenNotes() {
    this.app.workspace.iterateAllLeaves((leaf) => {
      const rerender = leaf.view && leaf.view.previewMode && leaf.view.previewMode.rerender;
      if (typeof rerender === "function") rerender.call(leaf.view.previewMode, true);
    });
  }

  async listByTitle(title) {
    const lists = await listAll("https://tasks.googleapis.com/tasks/v1/users/@me/lists?maxResults=100");
    const found = lists.find((list) => String(list.title || "").trim().toLowerCase() === String(title).trim().toLowerCase());
    if (!found) throw new Error(`No Google Tasks list named ${title}.`);
    return found;
  }

  async listTasks(listId, updatedMin) {
    const since = updatedMin ? `&updatedMin=${encodeURIComponent(updatedMin)}` : "";
    return listAll(
      `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(listId)}/tasks?showCompleted=true&showHidden=true&maxResults=100${since}`
    );
  }

  async listOpenTasks(listId) {
    return listAll(
      `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(listId)}/tasks?showCompleted=false&showHidden=false&maxResults=100`
    );
  }

  async ensureListId(title) {
    const cached = this.state.lists && this.state.lists[title];
    if (cached && Object.keys(this.state.lists).length === 1) return cached;
    const list = await this.listByTitle(title);
    this.state.lists = { [title]: list.id };
    return list.id;
  }

  async syncTasks(force) {
    try {
      if (!force && this.lastTaskSync && Date.now() - this.lastTaskSync < this.taskIntervalMinutes() * 60 * 1000) return;
      await this.reloadData();
      if (!this.taskSyncEnabled()) return;
      if (!this.app.plugins.plugins["obsidian-tasks-plugin"]) throw new Error("The Tasks plugin is required.");
      const selection = this.taskSelection();
      if (!selection.syncHighest && !selection.syncScheduled && !selection.syncDue && !selection.syncTags) return;
      clockZone = this.zone();
      const title = this.settings.taskList || "Today";
      const prevListId = this.state.lists && this.state.lists[title];
      const listId = await this.ensureListId(title);
      let dirty = prevListId !== listId;
      const folders = this.taskFolders();
      const nodes = [];
      for (const file of this.app.vault.getMarkdownFiles()) {
        if (folders.length && !fileInFolders(file.path, folders)) continue;
        nodes.push(...parseMarkdown(file.path, await this.app.vault.read(file)));
      }
      const today = londonToday();
      const desired = prefixDesired(buildDesired(nodes, today, selection), title);
      const desiredCount = Object.keys(desired).length;
      if (this.settings.lastTaskCount !== desiredCount) {
        this.settings.lastTaskCount = desiredCount;
        dirty = true;
      }
      const started = new Date().toISOString();
      this.lastTaskSync = Date.now();
      const known = this.state.tasks && Object.keys(this.state.tasks).length;
      const changed = known ? await this.listTasks(listId, this.settings.tasksUpdatedMin || "") : [];
      if (changed.length) dirty = true;
      const byId = new Map();
      changed.forEach((task) => byId.set(task.id, task));

      const completedGoogleIds = new Set();
      for (const [key, meta] of Object.entries({ ...this.state.tasks })) {
        if (!this.state.tasks[key]) continue;
        const remote = byId.get(meta.googleId);
        if (!remote) continue;
        if (remote.status === "completed") {
          await this.completeVaultTask(desired[key] || meta, today);
          const related = Object.keys(this.state.tasks).filter((other) => other === key || this.state.tasks[other].parentKey === key);
          for (const other of related) {
            const gone = this.state.tasks[other];
            completedGoogleIds.add(gone.googleId);
            if (!byId.get(gone.googleId)?.deleted) {
              await this.deleteGoogleTask(gone.listId, gone.googleId);
            }
            delete this.state.tasks[other];
            delete desired[other];
            byId.delete(gone.googleId);
          }
          dirty = true;
          continue;
        }
        if (remote.deleted) {
          delete this.state.tasks[key];
          dirty = true;
        }
      }

      const parents = Object.values(desired)
        .filter((item) => item.kind !== "otc")
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      const children = Object.values(desired)
        .filter((item) => item.kind === "otc")
        .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));

      const knownIds = new Set();
      let hasDuplicateMapping = false;
      for (const meta of Object.values(this.state.tasks)) {
        if (!meta || !meta.googleId || meta.listId !== listId) continue;
        if (knownIds.has(meta.googleId)) hasDuplicateMapping = true;
        knownIds.add(meta.googleId);
      }
      const hasUnmappedDesired = Object.values(desired).some((item) => {
        const stored = this.state.tasks[item.key];
        return !stored || !stored.googleId || stored.listId !== listId || stored.parentKey !== (item.parentKey || null);
      });
      const hasUnknownOpenRemote = changed.some((task) => isOpenRemoteTask(task) && !knownIds.has(task.id));
      const shouldReconcile = Boolean(
        force || (Object.keys(desired).length > 0 && (hasUnmappedDesired || hasUnknownOpenRemote || hasDuplicateMapping))
      );

      let openTasks = null;
      let openById = null;
      const claimedIds = new Set();
      const deletedDuplicateIds = new Set();

      if (shouldReconcile) {
        openTasks = (await this.listOpenTasks(listId))
          .filter((task) => isOpenRemoteTask(task) && !completedGoogleIds.has(task.id))
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
        openById = new Map(openTasks.map((task) => [task.id, task]));
      }

      if (openTasks) {
        const desiredParentSigs = new Set();
        for (const item of parents) {
          const sig = desiredTaskSignature(item, "");
          desiredParentSigs.add(sig);
          const candidate = openTasks.find(
            (task) =>
              !claimedIds.has(task.id) &&
              !task.parent &&
              remoteTaskSignature(task.title, task.notes, "") === sig
          );
          if (candidate) {
            claimedIds.add(candidate.id);
            const fp = taskFingerprint(item);
            const stored = this.state.tasks[item.key];
            if (!stored || stored.googleId !== candidate.id || stored.listId !== listId || stored.fingerprint !== fp) {
              this.state.tasks[item.key] = this.remember(item, candidate.id, listId, fp);
              dirty = true;
            }
          } else {
            const stored = this.state.tasks[item.key];
            if (stored && stored.listId === listId && stored.parentKey === null) {
              const existing = openById.get(stored.googleId);
              if (existing && !existing.parent && !claimedIds.has(existing.id)) {
                claimedIds.add(existing.id);
              } else {
                delete this.state.tasks[item.key];
                dirty = true;
              }
            }
          }
        }

        const dupParents = openTasks.filter(
          (task) =>
            !task.parent &&
            !claimedIds.has(task.id) &&
            desiredParentSigs.has(remoteTaskSignature(task.title, task.notes, ""))
        );
        for (const dup of dupParents) {
          const dupChildren = openTasks.filter((task) => task.parent === dup.id && !claimedIds.has(task.id));
          for (const child of dupChildren) {
            await this.deleteGoogleTask(listId, child.id);
            deletedDuplicateIds.add(child.id);
          }
          await this.deleteGoogleTask(listId, dup.id);
          deletedDuplicateIds.add(dup.id);
          dirty = true;
        }
        if (deletedDuplicateIds.size) {
          openTasks = openTasks.filter((task) => !deletedDuplicateIds.has(task.id));
          openById = new Map(openTasks.map((task) => [task.id, task]));
        }
      }

      for (const item of parents) {
        if (await this.upsertTask(item)) dirty = true;
      }

      if (openTasks) {
        const desiredChildSigs = new Set();
        for (const item of children) {
          const parentId = item.parentKey ? this.state.tasks[item.parentKey]?.googleId || "" : "";
          const sig = desiredTaskSignature(item, parentId);
          desiredChildSigs.add(sig);
          const candidate = openTasks.find(
            (task) =>
              !claimedIds.has(task.id) &&
              (task.parent || "") === parentId &&
              remoteTaskSignature(task.title, task.notes, task.parent || "") === sig
          );
          if (candidate) {
            claimedIds.add(candidate.id);
            const fp = taskFingerprint(item);
            const stored = this.state.tasks[item.key];
            if (!stored || stored.googleId !== candidate.id || stored.listId !== listId || stored.fingerprint !== fp) {
              this.state.tasks[item.key] = this.remember(item, candidate.id, listId, fp);
              dirty = true;
            }
          } else {
            const stored = this.state.tasks[item.key];
            if (stored && stored.listId === listId && stored.parentKey === (item.parentKey || null)) {
              const existing = openById.get(stored.googleId);
              if (existing && (existing.parent || "") === parentId && !claimedIds.has(existing.id)) {
                claimedIds.add(existing.id);
              } else {
                delete this.state.tasks[item.key];
                dirty = true;
              }
            }
          }
        }

        const dupChildren = openTasks.filter(
          (task) =>
            Boolean(task.parent) &&
            !claimedIds.has(task.id) &&
            desiredChildSigs.has(remoteTaskSignature(task.title, task.notes, task.parent))
        );
        for (const dup of dupChildren) {
          await this.deleteGoogleTask(listId, dup.id);
          deletedDuplicateIds.add(dup.id);
          dirty = true;
        }
      }

      for (const item of children) {
        if (await this.upsertTask(item)) dirty = true;
      }

      const activeGoogleIds = new Set();
      for (const key of Object.keys(desired)) {
        const meta = this.state.tasks[key];
        if (meta && meta.googleId) {
          activeGoogleIds.add(meta.googleId);
          claimedIds.add(meta.googleId);
        }
      }

      if (openTasks) {
        const desiredContentSigs = new Set(
          Object.values(desired).map((item) => taskContentSignature(item.title || "(untitled)", item.notes || ""))
        );
        const remaining = () => openTasks.filter((task) => !deletedDuplicateIds.has(task.id));
        const deleteSubtree = async (task) => {
          const kids = remaining().filter((other) => other.parent === task.id && !claimedIds.has(other.id));
          for (const kid of kids) {
            await this.deleteGoogleTask(listId, kid.id);
            deletedDuplicateIds.add(kid.id);
          }
          await this.deleteGoogleTask(listId, task.id);
          deletedDuplicateIds.add(task.id);
          dirty = true;
        };

        // Remove unclaimed copies of desired tasks even if they have a mismatched/old parent
        for (const task of remaining()) {
          if (deletedDuplicateIds.has(task.id) || claimedIds.has(task.id)) continue;
          if (!String(task.notes || "").trim()) continue;
          if (desiredContentSigs.has(taskContentSignature(task.title, task.notes))) {
            await deleteSubtree(task);
          }
        }

        // Collapse residual duplicate copies of non-desired synced tasks (keeping the first copy)
        for (const isChildPass of [false, true]) {
          const seen = new Set();
          for (const task of remaining()) {
            if (deletedDuplicateIds.has(task.id) || claimedIds.has(task.id)) continue;
            if (Boolean(task.parent) !== isChildPass) continue;
            if (!String(task.notes || "").trim()) continue;
            const sig = remoteTaskSignature(task.title, task.notes, task.parent || "");
            if (seen.has(sig)) {
              await deleteSubtree(task);
            } else {
              seen.add(sig);
            }
          }
        }
      }
      const stale = Object.keys(this.state.tasks).filter((key) => !desired[key]);
      stale.sort((a, b) => (this.state.tasks[a].parentKey ? -1 : 1));
      for (const key of stale) {
        const meta = this.state.tasks[key];
        if (meta && meta.googleId && !activeGoogleIds.has(meta.googleId) && !deletedDuplicateIds.has(meta.googleId)) {
          await this.deleteGoogleTask(meta.listId, meta.googleId);
        }
        delete this.state.tasks[key];
        dirty = true;
      }
      if (dirty || !this.settings.tasksUpdatedMin) {
        this.settings.tasksUpdatedMin = started;
        await this.saveData(this.state);
      }
      this.restartTimers();
    } catch (err) {
      this.fail(err);
    }
  }

  async completeVaultTask(item, today) {
    const file = this.app.vault.getAbstractFileByPath(item.path);
    if (!(file instanceof TFile)) return;
    const toggle = this.app.plugins.plugins["obsidian-tasks-plugin"]?.apiV1?.executeToggleTaskDoneCommand;
    await this.app.vault.process(file, (data) => {
      if (typeof toggle === "function") {
        const newline = data.includes("\r\n") ? "\r\n" : "\n";
        const ended = /\n$/.test(data);
        const lines = data.split(/\r?\n/);
        if (ended && lines.length && lines[lines.length - 1] === "") lines.pop();
        let lineNo = item.line;
        let record = lineRecord(lines, lineNo);
        const titleOk = record && (!item.title || cleanTitle(record.body) === item.title);
        const statusOk = record && !DONE_STATUS.has(record.status) && (item.expectStatus == null || record.status === item.expectStatus);
        if (!titleOk || !statusOk) {
          const found = item.title ? findTaskLine(lines, item.title, item.expectStatus) : 0;
          record = found ? lineRecord(lines, found) : null;
          lineNo = found;
        }
        if (!record || DONE_STATUS.has(record.status)) return data;
        if (item.expectStatus != null && record.status !== item.expectStatus) return data;
        const current = lines[lineNo - 1];
        if (typeof current === "string") {
          const replacement = toggle(current, item.path);
          if (replacement && replacement !== current) {
            lines.splice(lineNo - 1, 1, ...replacement.split(/\r?\n/));
            return lines.join(newline) + (ended ? newline : "");
          }
        }
      }
      const updated = completeTaskLine(data, item.line, today, item.expectStatus, item.title);
      return updated || data;
    });
  }

  async upsertTask(item) {
    const listId = this.state.lists[item.listTitle];
    const fingerprint = taskFingerprint(item);
    const current = this.state.tasks[item.key];
    const parentId = item.parentKey ? this.state.tasks[item.parentKey]?.googleId : undefined;
    const body = {
      title: item.title || "(untitled)",
      notes: item.notes || "",
      status: "needsAction",
    };
    if (item.due) body.due = `${item.due}T00:00:00.000Z`;
    let changed = false;
    if (current && current.parentKey !== (item.parentKey || null)) {
      await this.deleteGoogleTask(current.listId, current.googleId);
      delete this.state.tasks[item.key];
      changed = true;
    }
    const stored = this.state.tasks[item.key];
    if (stored && stored.fingerprint === fingerprint && stored.listId === listId) return changed;
    if (stored && stored.googleId) {
      let updated;
      try {
        updated = await google(
          `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(stored.googleId)}`,
          { method: "PATCH", body }
        );
      } catch (err) {
        if (err.status !== 404) throw err;
        updated = null;
      }
      if (updated) {
        this.state.tasks[item.key] = this.remember(item, updated.json.id, listId, fingerprint);
        return true;
      }
    }
    const parentQuery = parentId ? `?parent=${encodeURIComponent(parentId)}` : "";
    const created = await google(
      `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(listId)}/tasks${parentQuery}`,
      { method: "POST", body }
    );
    this.state.tasks[item.key] = this.remember(item, created.json.id, listId, fingerprint);
    return true;
  }

  remember(item, googleId, listId, fingerprint) {
    return {
      googleId,
      listId,
      fingerprint,
      parentKey: item.parentKey || null,
      path: item.path,
      line: item.line,
      title: item.title,
      expectStatus: item.expectStatus,
    };
  }

  async deleteGoogleTask(listId, taskId) {
    if (!listId || !taskId) return;
    try {
      await google(
        `https://tasks.googleapis.com/tasks/v1/lists/${encodeURIComponent(listId)}/tasks/${encodeURIComponent(taskId)}`,
        { method: "DELETE" }
      );
    } catch (err) {
      if (err.status !== 404) throw err;
    }
  }
};

class GoogleSyncSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  addFlag(name, desc, key, fallback) {
    new Setting(this.containerEl)
      .setName(name)
      .setDesc(desc)
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.flag(key, fallback)).onChange(async (value) => {
          this.plugin.settings[key] = value;
          await this.plugin.saveData(this.plugin.settings);
        })
      );
  }

  rememberClient(patch) {
    this.plugin.settings.googleClient = Object.assign(
      { client_id: "", client_secret: "", token_uri: TOKEN_URI },
      this.plugin.settings.googleClient,
      patch
    );
    return this.plugin.saveData(this.plugin.settings);
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();
    const client = this.plugin.settings.googleClient || {};
    const connected = googleAccountConnected();
    new Setting(containerEl)
      .setName("Client ID")
      .setDesc("OAuth client ID from the Google Cloud project.")
      .addText((text) =>
        text.setValue(client.client_id || "").onChange(async (value) => {
          await this.rememberClient({ client_id: value.trim() });
        })
      );
    new Setting(containerEl)
      .setName("Client secret")
      .setDesc("OAuth client secret from the same desktop client.")
      .addText((text) => {
        text.inputEl.type = "password";
        text.setValue(client.client_secret || "").onChange(async (value) => {
          await this.rememberClient({ client_secret: value.trim() });
        });
      });
    new Setting(containerEl)
      .setName("Google account")
      .setDesc(connected ? "Connected." : "After Google redirects, paste the browser address into the dialog.")
      .addButton((button) =>
        button.setButtonText(connected ? "Reconnect" : "Connect").setCta().onClick(() => {
          try {
            this.plugin.reconnect(() => this.display());
          } catch (err) {
            this.plugin.fail(err);
          }
        })
      );
    new Setting(containerEl)
      .setName("Timezone")
      .setDesc("IANA name used for calendar times, for example Europe/London. Blank uses this device.")
      .addText((text) =>
        text.setPlaceholder("Europe/London").setValue(this.plugin.settings.timezone || "").onChange(async (value) => {
          this.plugin.settings.timezone = value.trim();
          await this.plugin.saveData(this.plugin.settings);
        })
      );
    new Setting(containerEl)
      .setName("Calendar pull")
      .setDesc(`Minutes between pulls. ${CALENDAR_RECOMMENDED_MINUTES} is the recommended interval. Google Calendar allows 600 requests a minute per user, and values under ${CALENDAR_MIN_MINUTES} are raised to ${CALENDAR_MIN_MINUTES}.`)
      .addText((text) =>
        text.setValue(String(this.plugin.settings.calendarMinutes || CALENDAR_RECOMMENDED_MINUTES)).onChange(async (value) => {
          this.plugin.settings.calendarMinutes = Number(value) || CALENDAR_RECOMMENDED_MINUTES;
          await this.plugin.saveData(this.plugin.settings);
          this.plugin.restartTimers();
        })
      );
    new Setting(containerEl)
      .setName("Enable task sync")
      .setDesc("Sync selected Obsidian Tasks lines with Google Tasks. Turn off to use Google Calendar only.")
      .addToggle((toggle) =>
        toggle.setValue(this.plugin.taskSyncEnabled()).onChange(async (value) => {
          this.plugin.settings.enableTaskSync = value;
          await this.plugin.saveData(this.plugin.settings);
          this.plugin.restartTimers();
          this.display();
        })
      );
    if (!this.plugin.taskSyncEnabled()) return;
    new Setting(containerEl)
      .setName("Task list")
      .setDesc("Existing Google Tasks list that receives the selected tasks.")
      .addText((text) =>
        text.setValue(this.plugin.settings.taskList || "Today").onChange(async (value) => {
          this.plugin.settings.taskList = value.trim() || "Today";
          await this.plugin.saveData(this.plugin.settings);
        })
      );
    new Setting(containerEl)
      .setName("Task folders")
      .setDesc("Comma-separated vault folders to read. Blank reads the whole vault.")
      .addText((text) =>
        text.setPlaceholder("projects/active").setValue(this.plugin.settings.taskFolders || "").onChange(async (value) => {
          this.plugin.settings.taskFolders = value.trim();
          await this.plugin.saveData(this.plugin.settings);
        })
      );
    this.addFlag("Highest priority", "Include open tasks marked 🔺. This is the default.", "syncHighest", true);
    this.addFlag("Scheduled today", "Include open tasks whose ⏳ date is today.", "syncScheduled", false);
    this.addFlag("Due today", "Include open tasks whose 📅 date is today.", "syncDue", false);
    this.addFlag("Tags", "Include open tasks that carry one of the tags below.", "syncTags", false);
    new Setting(containerEl)
      .setName("Task tags")
      .setDesc("Comma-separated tags, with or without #. Used when Tags is on.")
      .addText((text) =>
        text.setPlaceholder("work, home").setValue(this.plugin.settings.taskTags || "").onChange(async (value) => {
          this.plugin.settings.taskTags = value.trim();
          await this.plugin.saveData(this.plugin.settings);
        })
      );
    this.addFlag("Include parent tasks", "Also sync open ancestors of a selected task.", "includeParents", true);
    this.addFlag("Include child tasks", "Also sync open descendants of a selected task.", "includeChildren", true);
    const taskFloor = recommendedTaskMinutes();
    new Setting(containerEl)
      .setName("Task sync")
      .setDesc(`Minutes between syncs. A quiet sync is one Google query for tasks that changed, not one query per task. ${taskFloor} minutes is about 700 queries a day, inside the free limit of 50,000. A smaller number still waits ${this.plugin.taskIntervalMinutes()} minutes.`)
      .addText((text) =>
        text.setValue(String(this.plugin.settings.taskMinutes || taskFloor)).onChange(async (value) => {
          this.plugin.settings.taskMinutes = Number(value) || taskFloor;
          await this.plugin.saveData(this.plugin.settings);
          this.plugin.restartTimers();
        })
      );
  }
}
