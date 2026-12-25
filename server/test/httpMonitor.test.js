import { after, before, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// DATA_PATH is relative in local mode, so work in a temporary folder
// to never touch the real ./data/ of the developer
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hothost-test-"));
process.chdir(tmpDir);
process.env.ENV = "local";
process.env.HOTHOST_WEB_PUBLIC_VIEW_ENABLED = "true";

// a successful add starts the monitor schedule and the plugin queue,
// they must not keep the test process alive
const { setTimeout: realSetTimeout, setInterval: realSetInterval } = globalThis;
globalThis.setTimeout = (...args) => realSetTimeout(...args).unref();
globalThis.setInterval = (...args) => realSetInterval(...args).unref();

const { default: express } = await import("express");
const { default: cookieParser } = await import("cookie-parser");
const { default: jwt } = await import("jsonwebtoken");
const { default: env } = await import("../src/env.js");
const { default: database } = await import("../src/database.js");
const { default: levelDb } = await import("../src/levelDB.js");
const { authMiddleware } = await import("../src/middleware.js");
const { default: router } = await import("../src/apinext.js");
const { schedulerIsRunningForHost } = await import("../src/utils.js");
const form = await import("../frontend/src/Components/HttpMonitor/httpUrl.js");

const MONITOR = {
  id: "monitor-1",
  URL: "https://url-user:url-pass@test.invalid:8443/health?token=url-token#url-hash",
  HOST_LABEL: "My site",
  enable_auth: true,
  login: "demo-user",
  password: "demo-pass",
  monitor_type: "keyword_exist",
  key_word: "demo-keyword",
  monitor_interval: "30",
  enabledPlugins: { DEMO_PLUGIN: { value: false } },
  okStatus: false,
  errno: "No response",
  SslError: "SSL error",
  sslWarning: true,
  certificateExpireDate: "2030-01-01T00:00:00.000Z",
  cert: { valid: true, daysRemaining: 5, validFor: ["test.invalid"] },
  event_created: Date.now(),
  caseInsensitive: true,
  ignoreSslErrors: true,
  down_confirmations: 2,
  groupId: "group-1",
};

// a new field must be added here only if visitors without a login may see it
const PUBLIC_FIELDS = [
  "certInfo",
  "certificateExpireDate",
  "errno",
  "groupId",
  "groupName",
  "id",
  "label",
  "monitorLastEventsTs",
  "monitor_type",
  "sslError",
  "sslWarning",
  "status",
  "url",
];

let server;
let baseUrl;
let adminCookie;

const request = async (url, { admin, body, cookie = admin && adminCookie } = {}) => {
  const res = await fetch(`${baseUrl}${url}`, {
    method: body ? "POST" : "GET",
    headers: {
      "Content-Type": "application/json",
      ...(cookie && { Cookie: cookie }),
    },
    // an exception in a handler leaves the request without an answer
    signal: AbortSignal.timeout(5000),
    body: body && JSON.stringify(body),
  });
  const text = await res.text();
  return { status: res.status, text, json: JSON.parse(text) };
};

const saved = () => database.data.httpMonitoringData[0];

// what the edit form sends
const editForm = (changes) => ({
  id: MONITOR.id,
  URL: MONITOR.URL,
  enable_auth: true,
  login: MONITOR.login,
  password: "",
  monitor_type: MONITOR.monitor_type,
  key_word: MONITOR.key_word,
  monitor_interval: MONITOR.monitor_interval,
  ...changes,
});

before(async () => {
  await database.read();
  const app = express();
  app.use(express.json(), cookieParser(), authMiddleware);
  app.use("/api/v2/", router);
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}/api/v2`;
  adminCookie = `__hhjwt=${jwt.sign({ id: "admin-id" }, env.WEB_JWT_SECRET)}`;
});

beforeEach(() => {
  env.WEB_PUBLIC_VIEW_ENABLED = true;
  database.data.httpMonitoringData = [structuredClone(MONITOR)];
  database.data.hostGroups = [{ id: "group-1", name: "Production", secret: "group-secret" }];
});

after(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
  await levelDb.close();
  // not back to the project: a late write of ./data/hothost.json would hit the real database
  process.chdir(os.tmpdir());
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test("public view returns only the public fields", async () => {
  const { status, text, json } = await request("/http-monitor");

  assert.equal(status, 200);
  const [monitor] = json.data;
  assert.equal(monitor.url, "https://test.invalid:8443/health");
  assert.equal(monitor.label, "My site");
  assert.equal(monitor.status, false);
  assert.equal(monitor.errno, "No response");
  assert.deepEqual(Object.keys(monitor).sort(), PUBLIC_FIELDS);
  for (const value of [
    "demo-user",
    "demo-pass",
    "demo-keyword",
    "DEMO_PLUGIN",
    "url-user",
    "url-pass",
    "url-token",
    "url-hash",
  ]) {
    assert.ok(!text.includes(value), `unexpected value ${value}`);
  }
});

test("public view returns an empty url when it can not be parsed", async () => {
  for (const url of ["not a url?token=x", "user:pass@test.invalid/?token=x"]) {
    saved().URL = url;
    const { json } = await request("/http-monitor");
    assert.equal(json.data[0].url, "");
  }
});

test("monitors need a login when public view is off", async () => {
  env.WEB_PUBLIC_VIEW_ENABLED = false;
  assert.equal((await request("/http-monitor")).status, 401);
  assert.equal((await request("/http-monitor", { admin: true })).status, 200);
});

test("logged in user gets everything except the password", async () => {
  const { text, json } = await request("/http-monitor", { admin: true });
  const [monitor] = json.data;

  assert.equal(monitor.url, MONITOR.URL);
  assert.equal(monitor.login, "demo-user");
  assert.equal(monitor.keyWord, "demo-keyword");
  assert.deepEqual(monitor.enabledPlugins, MONITOR.enabledPlugins);
  assert.equal(monitor.hasPassword, true);
  assert.ok(!text.includes("demo-pass"));
});

test("edit with an empty password keeps the saved one", async () => {
  const body = editForm({ login: "new-user" });
  assert.equal((await request("/edit_http_monitor", { admin: true, body })).status, 200);
  assert.equal(saved().login, "new-user");
  assert.equal(saved().password, "demo-pass");
});

test("edit with a new password replaces the saved one", async () => {
  await request("/edit_http_monitor", { admin: true, body: editForm({ password: "new-pass" }) });
  assert.equal(saved().password, "new-pass");
});

test("edit with auth turned off removes login and password", async () => {
  await request("/edit_http_monitor", { admin: true, body: editForm({ enable_auth: false, login: "" }) });
  assert.equal(saved().login, "");
  assert.equal(saved().password, "");
});

test("edit needs a login", async () => {
  const { status } = await request("/edit_http_monitor", { body: editForm({ password: "new-pass" }) });
  assert.equal(status, 401);
  assert.equal(saved().password, "demo-pass");
});

const BAD_URLS = ["", " ", "abc", "example.com", "ftp://example.com", "http://", "javascript:alert(1)"];

test("add rejects a wrong url or an empty key word", async () => {
  const add = (changes) => {
    const { id, ...body } = editForm(changes);
    return request("/add_http_monitor", { admin: true, body });
  };
  for (const URL of BAD_URLS) {
    assert.equal((await add({ URL })).status, 400, `accepted url "${URL}"`);
  }
  for (const key_word of [" ", null, ["kw"]]) {
    assert.equal((await add({ key_word })).status, 400);
  }
  assert.equal(database.data.httpMonitoringData.length, 1);
});

test("edit rejects a wrong url or an empty key word", async () => {
  const edit = (changes) =>
    request("/edit_http_monitor", { admin: true, body: editForm(changes) });
  for (const URL of BAD_URLS) {
    assert.equal((await edit({ URL })).status, 400, `accepted url "${URL}"`);
  }
  for (const monitor_type of ["keyword_exist", "keyword_not_exist"]) {
    assert.equal((await edit({ monitor_type, key_word: " " })).status, 400);
  }
  assert.deepEqual(saved(), MONITOR);
});

test("edit keeps spaces around the key word", async () => {
  const body = editForm({ key_word: " error" });
  assert.equal((await request("/edit_http_monitor", { admin: true, body })).status, 200);
  assert.equal(saved().key_word, " error");
});

test("edit trims the url and needs no key word for other types", async () => {
  const body = editForm({ URL: " https://test.invalid:8443/a ", key_word: "", monitor_type: "status_code" });
  assert.equal((await request("/edit_http_monitor", { admin: true, body })).status, 200);
  assert.equal(saved().URL, "https://test.invalid:8443/a");
});

const OTHER_SITE = "https://other.invalid/";

test("edit does not send the saved password to another site", async () => {
  const edit = (body) => request("/edit_http_monitor", { admin: true, body });
  for (const URL of [
    OTHER_SITE,
    "https://test.invalid/health",
    "http://test.invalid:8443/health",
    "https://test.invalid:8443@other.invalid/health",
  ]) {
    assert.equal((await edit(editForm({ URL }))).status, 400, `accepted ${URL}`);
  }
  // direct api calls without the fields that the form always sends
  assert.equal((await edit({ id: MONITOR.id, URL: OTHER_SITE })).status, 400);
  assert.equal((await edit({ id: MONITOR.id, URL: OTHER_SITE, enable_auth: false })).status, 400);
  assert.equal((await edit({ id: MONITOR.id, URL: [OTHER_SITE] })).status, 400);
  assert.deepEqual(saved(), MONITOR);
});

test("edit of the path keeps the saved password", async () => {
  const URL = "https://test.invalid:8443/status";
  assert.equal((await request("/edit_http_monitor", { admin: true, body: editForm({ URL }) })).status, 200);
  assert.equal(saved().URL, URL);
  assert.equal(saved().password, "demo-pass");
});

test("site can be changed with a new password or without auth", async () => {
  let body = editForm({ URL: OTHER_SITE, password: "other-pass" });
  assert.equal((await request("/edit_http_monitor", { admin: true, body })).status, 200);
  assert.equal(saved().password, "other-pass");

  body = editForm({ enable_auth: false, login: "" });
  assert.equal((await request("/edit_http_monitor", { admin: true, body })).status, 200);
  assert.equal(saved().password, "");
});

test("spaces around the saved url do not count as another site", async () => {
  saved().URL = ` ${MONITOR.URL}`;
  const body = editForm({ monitor_interval: "30", login: "new-user" });
  assert.equal((await request("/edit_http_monitor", { admin: true, body })).status, 200);
  assert.equal(saved().password, "demo-pass");
});

// requests to private addresses are blocked before any connection, so no network is used
const LOCAL_URL = "http://127.0.0.1:9/";
const stored = () => JSON.parse(fs.readFileSync("data/hothost.json", "utf8")).httpMonitoringData;

test("public view keeps the values of the public fields", async () => {
  const [monitor] = (await request("/http-monitor")).json.data;
  const { monitorLastEventsTs, ...rest } = monitor;

  assert.equal(typeof monitorLastEventsTs, "string");
  assert.deepEqual(rest, {
    id: MONITOR.id,
    url: "https://test.invalid:8443/health",
    label: MONITOR.HOST_LABEL,
    status: false,
    sslWarning: true,
    certificateExpireDate: MONITOR.certificateExpireDate,
    errno: MONITOR.errno,
    sslError: MONITOR.SslError,
    monitor_type: MONITOR.monitor_type,
    certInfo: MONITOR.cert,
    groupId: "group-1",
    groupName: "Production",
  });
});

test("public view shows http urls too", async () => {
  saved().URL = "http://test.invalid/path?token=x";
  const { json } = await request("/http-monitor");
  assert.equal(json.data[0].url, "http://test.invalid/path");
});

test("forged or expired cookies get only the public data", async () => {
  const cookies = [
    "__hhauthorized=true",
    "__hhjwt=garbage",
    `__hhjwt=${jwt.sign({ id: "admin-id" }, "wrong-secret")}`,
    `__hhjwt=${jwt.sign({ id: "admin-id" }, env.WEB_JWT_SECRET, { expiresIn: -10 })}`,
    `__hhjwt=${jwt.sign({ id: "admin-id" }, null, { algorithm: "none" })}`,
  ];
  for (const cookie of cookies) {
    const { status, json } = await request("/http-monitor", { cookie });
    assert.equal(status, 200);
    assert.deepEqual(Object.keys(json.data[0]).sort(), PUBLIC_FIELDS, cookie);
  }
});

test("everything that changes monitors or shows their settings needs a login", async () => {
  const body = { ...editForm({ URL: LOCAL_URL }), type: "http", label: "x" };
  for (const url of [
    "/add_http_monitor",
    "/edit_http_monitor",
    "/remove_http_monitor",
    "/add_http_label",
    "/get_plugins_for_http-monitor/",
    "/set_plugins_for_http-monitor/",
    "/get_filters_for_RSS/",
    "/set_filters_for_RSS/",
    "/assign_host_group",
    "/check-ssl",
  ]) {
    const { status, json } = await request(url, { body });
    assert.equal(status, 401, url);
    assert.deepEqual(json, { error: "Unauthorized" });
  }
  assert.deepEqual(database.data.httpMonitoringData, [MONITOR]);
});

test("logged in user gets all fields of the edit form", async () => {
  const [monitor] = (await request("/http-monitor", { admin: true })).json.data;
  assert.equal(monitor.interval, "30");
  assert.equal(monitor.caseInsensitive, true);
  assert.equal(monitor.ignoreSslErrors, true);
  assert.equal(monitor.downConfirmations, 2);
  assert.equal(monitor.lastEventTs, MONITOR.event_created);
});

test("hasPassword is false when only a login is saved", async () => {
  saved().password = "";
  const [monitor] = (await request("/http-monitor", { admin: true })).json.data;
  assert.equal(monitor.login, "demo-user");
  assert.equal(monitor.hasPassword, false);
});

test("add stores every type of monitor and does not answer with the password", async () => {
  for (const [monitor_type, key_word] of [
    ["status_code", undefined],
    ["keyword_exist", " kw "],
    ["keyword_not_exist", " kw "],
    ["rss_parser", undefined],
  ]) {
    database.data.httpMonitoringData = [structuredClone(MONITOR)];
    const { id, ...body } = editForm({
      URL: ` ${LOCAL_URL} `,
      password: "add-pass",
      monitor_type,
      key_word,
      monitor_interval: 3600,
    });
    const { status, text, json } = await request("/add_http_monitor", { admin: true, body });

    assert.equal(status, 200, monitor_type);
    assert.ok(!text.includes("add-pass"));
    assert.ok(!text.includes("demo-pass"));
    assert.equal(json.data.length, 2);
    assert.equal(json.data[1].login, "demo-user");
    assert.equal(json.data[1].hasPassword, true);

    const monitor = stored()[1];
    assert.equal(monitor.id, json.data[1].id);
    assert.equal(monitor.URL, LOCAL_URL);
    assert.equal(monitor.password, "add-pass");
    assert.equal(monitor.monitor_type, monitor_type);
    assert.equal(monitor.key_word, key_word?.trim());
    assert.ok(schedulerIsRunningForHost[monitor.id]);
    schedulerIsRunningForHost[monitor.id] = false;
  }
});

test("answers of edit and remove do not contain the password", async () => {
  database.data.httpMonitoringData.push({ ...structuredClone(MONITOR), id: "monitor-2" });
  const edited = await request("/edit_http_monitor", { admin: true, body: editForm({ password: "new-pass" }) });
  assert.deepEqual(edited.json, { status: "successful", code: 200 });

  const removed = await request("/remove_http_monitor", { admin: true, body: { id: MONITOR.id } });
  assert.equal(removed.status, 200);
  assert.deepEqual(removed.json.data.map((m) => m.id), ["monitor-2"]);
  assert.equal(removed.json.data[0].hasPassword, true);
  assert.ok(!removed.text.includes("demo-pass"));
  assert.deepEqual(stored().map((m) => m.id), ["monitor-2"]);
});

test("edit is written to the file and keeps the other fields", async () => {
  const before = Date.now();
  const body = editForm({ login: "new-user", password: null });
  assert.equal((await request("/edit_http_monitor", { admin: true, body })).status, 200);
  const { last_rss_feed_time, ...monitor } = stored()[0];
  assert.ok(last_rss_feed_time >= before);
  assert.deepEqual(monitor, { ...MONITOR, login: "new-user" });
});

test("edit restarts the schedule only when the interval is changed", async () => {
  delete schedulerIsRunningForHost[MONITOR.id];
  await request("/edit_http_monitor", { admin: true, body: editForm({ monitor_interval: 30 }) });
  assert.equal(schedulerIsRunningForHost[MONITOR.id], undefined);

  await request("/edit_http_monitor", { admin: true, body: editForm({ monitor_interval: 3600 }) });
  assert.ok(schedulerIsRunningForHost[MONITOR.id]);
  schedulerIsRunningForHost[MONITOR.id] = false;
});

test("edit of an unknown monitor is rejected", async () => {
  const body = editForm({ id: "unknown" });
  assert.equal((await request("/edit_http_monitor", { admin: true, body })).status, 400);
  assert.deepEqual(database.data.httpMonitoringData, [MONITOR]);
});

test("edit of some fields only is checked together with the saved ones", async () => {
  const edit = (body) => request("/edit_http_monitor", { admin: true, body: { id: MONITOR.id, ...body } });
  assert.equal((await edit({ login: "new-user" })).status, 200);
  assert.equal(saved().password, "demo-pass");

  saved().key_word = "";
  saved().monitor_type = "status_code";
  assert.equal((await edit({ monitor_type: "keyword_exist" })).status, 400);
});

test("edit of a monitor with only a login or of an rss monitor", async () => {
  const edit = (changes) => request("/edit_http_monitor", { admin: true, body: editForm(changes) });
  saved().password = "";
  assert.equal((await edit({ URL: OTHER_SITE })).status, 200);
  assert.equal(saved().URL, OTHER_SITE);

  database.data.httpMonitoringData = [structuredClone({ ...MONITOR, monitor_type: "rss_parser", key_word: undefined })];
  const { key_word, ...body } = editForm({ monitor_type: "rss_parser", login: "rss-user" });
  assert.equal((await request("/edit_http_monitor", { admin: true, body })).status, 200);
  assert.equal(saved().login, "rss-user");
});

test("monitor saved by an old version with a wrong url can be fixed", async () => {
  const edit = (changes) => request("/edit_http_monitor", { admin: true, body: editForm(changes) });
  for (const URL of [undefined, "test.invalid"]) {
    saved().URL = URL;
    assert.equal((await edit({})).status, 400);
    assert.equal((await edit({ password: "new-pass" })).status, 200);
    assert.equal(saved().URL, MONITOR.URL);
    database.data.httpMonitoringData = [structuredClone(MONITOR)];
  }
});

test("url check accepts upper case and rejects look-alikes", async () => {
  const edit = (URL, password = "") =>
    request("/edit_http_monitor", { admin: true, body: editForm({ URL, password }) });
  assert.equal((await edit("HTTPS://TEST.invalid:8443/a")).status, 200);
  assert.equal(saved().password, "demo-pass");
  // with a new password only the check of the url can reject it
  for (const URL of [
    [MONITOR.URL],
    { href: MONITOR.URL },
    null,
    "ftp://test.invalid/https://test.invalid:8443/",
  ]) {
    assert.equal((await edit(URL, "new-pass")).status, 400, `accepted ${JSON.stringify(URL)}`);
  }

  saved().password = "";
  assert.equal((await edit("http://test.invalid/")).status, 200);
});

test("errors tell what is wrong", async () => {
  const edit = async (changes) =>
    (await request("/edit_http_monitor", { admin: true, body: editForm(changes) })).json.error;
  assert.match(await edit({ URL: "abc" }), /URL/);
  assert.match(await edit({ key_word: "" }), /Key word/);
  assert.match(await edit({ URL: OTHER_SITE }), /password/);
  const { id, ...body } = editForm({ URL: "abc" });
  assert.match((await request("/add_http_monitor", { admin: true, body })).json.error, /URL/);
});

const URL_FIXES = [
  ["https:/test.invalid:8443/a", "https://test.invalid:8443/a"],
  ["https:test.invalid:8443/a", "https://test.invalid:8443/a"],
  ["https:\\\\test.invalid:8443/a", "https://test.invalid:8443/a"],
  [" https://test.invalid:8443/a ", "https://test.invalid:8443/a"],
  ["\u00a0https://test.invalid:8443/a\u00a0", "https://test.invalid:8443/a"],
  ["https://test.invalid:8443/сайт?a=//b#c", "https://test.invalid:8443/сайт?a=//b#c"],
];

test("edit fixes the start of the url and keeps the password", async () => {
  for (const [sent, expected] of URL_FIXES) {
    const body = editForm({ URL: sent });
    assert.equal((await request("/edit_http_monitor", { admin: true, body })).status, 200, sent);
    assert.equal(saved().URL, expected);
    assert.equal(saved().password, "demo-pass");
  }
});

test("add fixes the start of the url", async () => {
  const { id, ...body } = editForm({ URL: "http:/127.0.0.1:9/", password: "add-pass", monitor_interval: 3600 });
  const { status, json } = await request("/add_http_monitor", { admin: true, body });
  assert.equal(status, 200);
  assert.equal(json.data[1].url, LOCAL_URL);
  schedulerIsRunningForHost[json.data[1].id] = false;
});

test("a url with a typo does not send the saved password to another site", async () => {
  for (const URL of ["https:/other.invalid/", "https:other.invalid", "https:\\\\other.invalid\\@test.invalid:8443/"]) {
    assert.equal((await request("/edit_http_monitor", { admin: true, body: editForm({ URL }) })).status, 400, URL);
  }
  assert.deepEqual(saved(), MONITOR);
});

test("old monitors with a url typo can be edited without sending the url", async () => {
  for (const [old, expected] of URL_FIXES) {
    saved().URL = old;
    const body = { id: MONITOR.id, ignoreSslErrors: false };
    assert.equal((await request("/edit_http_monitor", { admin: true, body })).status, 200, old);
    assert.equal(saved().URL, expected);
    assert.equal(saved().password, "demo-pass");
  }
});

test("a number as the key word is saved as text", async () => {
  saved().key_word = 200;
  const body = { id: MONITOR.id, ignoreSslErrors: false };
  assert.equal((await request("/edit_http_monitor", { admin: true, body })).status, 200);
  assert.equal(saved().key_word, "200");
});

test("auth with only a login is saved with an empty password", async () => {
  for (const password of [undefined, null]) {
    saved().password = password;
    assert.equal((await request("/edit_http_monitor", { admin: true, body: editForm({ login: "api-key" }) })).status, 200);
    assert.equal(saved().password, "");
  }
});

test("the form has the same url rules as the server", () => {
  for (const [sent, expected] of URL_FIXES) {
    assert.equal(form.normalizeUrl(sent), expected);
    assert.equal(form.getOrigin(sent), "https://test.invalid:8443");
  }
  for (const url of [undefined, ...BAD_URLS]) {
    assert.equal(form.isHttpUrl(form.normalizeUrl(url)), false);
    assert.equal(form.getOrigin(url), null);
  }
});
