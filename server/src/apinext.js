import express from "express";
import { v4 as uuidv4 } from "uuid";
import md5 from "md5";
import env from "./env.js";
import PluginManagerSingleton from "./pluginManager.js";
import md from "markdown-it";
import db from "./levelDB.js";
import { safeSslCheck } from "./safeRequest.js";

import {
  sizeFormat,
  authorizeUser,
  parseNestedForm,
  mustBeAuthorizedView,
  mustBeAdminView,
  mustNotBeAuthorizedView,
  roundToNearestMinute,
  stopScheduleJob,
  checkStatus,
  createScheduleJob,
  readableRandomStringMaker,
  createMonitorDataset,
  getHostName,
  checkSslCert,
  anyNotificationDisabled,
  getEffectiveSettingsForHost,
  notAuthorizedView
} from "./utils.js";
import {
  getCountryName,
  getDuration,
  getFlag,
  isNotAdmin,
} from "./helpers/helpers.js";

import database from "./database.js";

const router = express.Router();

const SESSION_COOKIE = "__hhjwt";
const AUTHORIZED_COOKIE = "__hhauthorized";
const SESSION_COOKIE_OPTIONS = {
  maxAge: 60 * 60 * 1000,
  sameSite: "Strict",
  secure: true,
};

const getIconName = (osName) => {
  const icons = {
    "arch linux": "arch",
    ubuntu: "ubuntu",
    centos: "centos",
    deepin: "deepin",
    openwrt: "openwrt",
    immortalwrt: "openwrt",
    debian: "debian"
  };

  return icons[osName?.toLowerCase().split(" ")[0]] ?? "unknown";
};

const ifUnknown = (value, trueValue, falseValue) => {
  return value === "unknown" ? trueValue : falseValue;
};

const getMonitoringData = async (req) => {
  const { user } = req
  // thresholds may be overridden per-host; use effective settings per host where needed
  const initialHostSettings = {
    disk_is_almost_full: {
      value: true,
      events: ["disk_is_almost_full", "disk_usage_recovered"],
    },
    host_is_offline: {
      value: true,
      events: ["host_is_offline", "host_is_online"],
    },
    ram_is_almost_full: {
      value: true,
      events: ["ram_is_almost_full", "ram_usage_recovered"],
    },
  };
  const monitoringData = database.data.monitoringData

    // Return all if user logged in or only those that have data
    .filter((data) => req.user || data.createdAt !== data.updatedAt)
    .sort((a, b) => b.createdAt - a.createdAt);

  return monitoringData.map((data) =>
    data.createdAt === data.updatedAt
      ? {
        id: data.id,
        no_data: true,
        secret: req.user && data.secret,
        isLocal: env.ENV === "local" ? true : false,
      }
      : {
        id: data.id,
        // secret: req.user && data.secret,
        isLocal: env.ENV === "local" ? true : false,
        icon_name: getIconName(data.HOST_OS_NAME),
        online:
          data.updatedAt + +data.MONITOR_INTERVAL * 1000 * 1.3 >=
          new Date().getTime(),
        online_event_ts: data.ONLINE_EVENT_TS,
        ram_event_ts: data.RAM_EVENT_TS,
        disk_event_ts: data.DISK_EVENT_TS,
        hostname: data.HOST_NAME,
        label: data.HOST_LABEL,
        public_ip: user ? data.HOST_PUBLIC_IP : '*********',
        country: data.HOST_PUBLIC_IP_COUNTRY,
        os_name: data.HOST_OS_NAME,
        os_version: ifUnknown(
          data.HOST_OS_VERSION,
          data.SYSTEM_KERNEL_VERSION,
          data.HOST_OS_VERSION
        ),
        cpu_name: `${data.SYSTEM_CPU_MODEL}`,
        cpu_count: data.SYSTEM_CPU_LOGICAL_CPU_COUNT,
        ram_total: ifUnknown(
          data.SYSTEM_TOTAL_RAM,
          "unknown",
          sizeFormat(data.SYSTEM_TOTAL_RAM)
        ),
        ram_used_percentage: (
          ((+data.SYSTEM_TOTAL_RAM - +data.SYSTEM_FREE_RAM) /
            +data.SYSTEM_TOTAL_RAM) *
          100 || 0
        ).toFixed(0),
        ram_used: sizeFormat(
          +(+data.SYSTEM_TOTAL_RAM - +data.SYSTEM_FREE_RAM) || 0
        ),
        ram_warning: (() => {
          const { RAM_THRESHOLD } = getEffectiveSettingsForHost(data);
          return (
            (+data.SYSTEM_FREE_RAM / +data.SYSTEM_TOTAL_RAM) * 100 <
            100 - RAM_THRESHOLD
          );
        })(),
        isSwap: !!data.SYSTEM_TOTAL_SWAP && data.SYSTEM_TOTAL_SWAP !== "0",
        swap_total: ifUnknown(
          data.SYSTEM_TOTAL_SWAP,
          "unknown",
          sizeFormat(data.SYSTEM_TOTAL_SWAP)
        ),
        swap_used: (
          ((+data.SYSTEM_TOTAL_SWAP - +data.SYSTEM_FREE_SWAP) /
            +data.SYSTEM_TOTAL_SWAP) *
          100 || 0
        ).toFixed(0),
        disk_total: sizeFormat(+data.DISK_AVAIL + +data.DISK_USED),
        disk_used: (
          (+data.DISK_USED / (+data.DISK_USED + +data.DISK_AVAIL)) *
          100
        ).toFixed(0),
        disk_warning: (() => {
          const { DISK_THRESHOLD } = getEffectiveSettingsForHost(data);
          return (
            (+data.DISK_USED / (+data.DISK_USED + +data.DISK_AVAIL)) * 100 >
            DISK_THRESHOLD
          );
        })(),
        humanizeDurationOnlineEvent: getDuration(data.ONLINE_EVENT_TS),
        countryFlag: getFlag(data.HOST_PUBLIC_IP_COUNTRY),
        countryName: getCountryName(data.HOST_PUBLIC_IP_COUNTRY),
        humanizeDurationRamEvent: getDuration(data.RAM_EVENT_TS),
        humanizeDurationDiskEvent: getDuration(data.DISK_EVENT_TS),
        enabledNotifList:
          data?.enabledNotifList?.events || initialHostSettings,
        isNotificationDisabled: anyNotificationDisabled(
          data.enabledNotifList || initialHostSettings
        ),
        groupId: data.groupId || null,
        groupName:
          (data.groupId &&
            (database.data.hostGroups || []).find((g) => g.id === data.groupId)
              ?.name) ||
          null,
      }
  );
};

router.get(
  "/getMonitoringData",
  notAuthorizedView(async (req, res) => {
    if (!env.WEB_PUBLIC_VIEW_ENABLED && !req.user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    res.status(200).json(await getMonitoringData(req));
  })
);

router.get(
  "/http-monitor",
  notAuthorizedView((req, res) => {
    if (!env.WEB_PUBLIC_VIEW_ENABLED && !req.user) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    res.status(200).json({
      status: "success",
      code: 200,
      data: req.user ? getHttpMonitor() : getPublicHttpMonitor(),
    });
  })
);

router.get(
  "/getUsers",
  mustBeAdminView((req, res) => {
    return res.status(200).json({
      status: "success",
      code: 200,
      data: database.data.users.map((user) => {
        return {
          username: user.username,
          isNotAdmin: isNotAdmin(user.username),
          createdAt: user.createdAt,
          id: user.id,
        };
      }),
    });
    // res.locals.userInfo = database.data.users;
    // res.render("users");
  })
);

router.post(
  "/remove_user",
  mustBeAdminView(async (req, res) => {
    const { id } = req.body;
    const { users } = database.data;

    if (id) {
      const index = users.findIndex((el) => el.id === id);
      if (index === -1) {
        return res.status(404).json({ error: "User not found" });
      }
      users.splice(index, 1);
      await database.write();
      return res.status(200).json({
        status: "successful",
        code: 200,
        data: database.data.users.map((user) => {
          return {
            username: user.username,
            isNotAdmin: isNotAdmin(user.username),
            createdAt: user.createdAt,
            id: user.id,
          };
        }),
      });
    } else {
      return res.status(401).json({
        status: "rejected",
        code: 401,
        error: "invalid data",
      });
    }
  })
);
router.post(
  "/remove_host",
  mustBeAuthorizedView(async (req, res) => {
    const { id } = req.body;

    const index = database.data.monitoringData.findIndex(
      (host) => host.id === id
    );
    if (index !== -1) {
      database.data.monitoringData.splice(index, 1);
      await database.write();
      return res.status(200).json({
        status: "successful",
        code: 200,
      });
    }
  })
);

router.post(
  "/remove_monitor",
  mustBeAuthorizedView(async (req, res) => {
    const { id } = req.body;

    const index = database.data.monitoringData.findIndex((md) => md.id === id);
    if (index !== -1) {
      database.data.monitoringData.splice(index, 1);
      await database.write();
      return res.status(200).json({
        status: "successful",
        code: 200,
        data: await getMonitoringData(req),
      });
    }
  })
);

router.post(
  "/add_monitor",
  mustBeAuthorizedView(async (req, res) => {
    const id = uuidv4();
    const now = new Date().getTime();
    const secret = readableRandomStringMaker(64);

    database.data.monitoringData.push({
      id,
      createdAt: now,
      updatedAt: now,
      secret,
    });
    await database.write();

    res.status(200).json(await getMonitoringData(req));
  })
);

router.post(
  "/add_http_monitor",
  mustBeAuthorizedView(async (req, res) => {
    const httpMonitorData = req.body;

    const monitor = normalizeHttpMonitor(createMonitorDataset(httpMonitorData));
    const error = getHttpMonitorError(monitor);
    if (error) {
      return res.status(400).json({ error });
    }

    database.data.httpMonitoringData.push(monitor);
    await database.write();

    createScheduleJob(monitor.id, monitor.monitor_interval);
    PluginManagerSingleton().startInterval();

    const statusRes = await checkStatus(monitor);
    monitor.event_created = new Date().getTime();
    monitor.okStatus = statusRes.response;
    res
      .status(200)
      .json({ status: "successful", code: 200, data: getHttpMonitor() });
  })
);

router.post(
  "/edit_http_monitor",
  mustBeAuthorizedView(async (req, res) => {
    const { id, ...newSettings } = req.body;
    const monitorIndex = database.data.httpMonitoringData.findIndex(
      (m) => m.id === id
    );
    if (monitorIndex !== -1) {
      const prev = database.data.httpMonitoringData[monitorIndex];
      const prevInterval = prev.monitor_interval;
      const passwordIsSent = !!newSettings.password;
      // the password is never sent to the browser, so an empty one means "keep the saved one"
      if (newSettings.enable_auth && !passwordIsSent) {
        newSettings.password = prev.password || "";
      }
      const next = normalizeHttpMonitor({
        ...prev,
        last_rss_feed_time: new Date().getTime(),
        ...newSettings,
      });
      const error = getHttpMonitorError(next);
      if (error) {
        return res.status(400).json({ error });
      }
      // otherwise any user could get the saved password by pointing the monitor to own server
      if (
        next.password &&
        !passwordIsSent &&
        getOrigin(next.URL) !== getOrigin(prev.URL)
      ) {
        return res.status(400).json({
          error: "Site address was changed, enter the password again",
        });
      }
      database.data.httpMonitoringData[monitorIndex] = next;
      await database.write();
      if (
        typeof newSettings.monitor_interval !== "undefined" &&
        +newSettings.monitor_interval !== +prevInterval
      ) {
        stopScheduleJob(id);
        createScheduleJob(id, +newSettings.monitor_interval);
      }
      res.status(200).json({ status: "successful", code: 200 });
    } else {
      res.status(400).json({ error: "invalid data" });
    }
  })
);

router.post(
  "/add_http_label",
  mustBeAuthorizedView(async (req, res) => {
    const { id, label } = req.body;

    const data = database.data.httpMonitoringData.find((el) => el.id === id);
    if (data) {
      data.HOST_LABEL = label.trim();
      await database.write();
    }
    res.json([req.body]);
  })
);

router.post(
  "/remove_http_monitor",
  mustBeAuthorizedView(async (req, res) => {
    const { id } = req.body;

    stopScheduleJob(id);
    const index = database.data.httpMonitoringData.findIndex(
      (host) => host.id === id
    );
    if (index !== -1) {
      database.data.httpMonitoringData.splice(index, 1);
      await database.write();
      res
        .status(200)
        .json({ status: "success", code: 200, data: getHttpMonitor() });
    }
  })
);

router.post(
  "/add_user",
  mustBeAdminView(async (req, res) => {
    const user = req.body.user;

    const { users } = database.data;
    const existedLogin = users.findIndex((el) => el.username === user.username);

    if (existedLogin === -1) {
      users.push({
        id: uuidv4(),
        username: user.username,
        password: md5(user.password),
        createdAt: new Date().toDateString(),
      });
      await database.write();
      return res.status(200).json({
        status: "successful",
        code: 200,
        data: database.data.users.map((user) => {
          return {
            username: user.username,
            isNotAdmin: isNotAdmin(user.username),
            createdAt: user.createdAt,
            id: user.id,
          };
        }),
      });
    } else {
      return res.status(401).json({
        status: "rejected",
        code: 401,
        error: "invalid data",
      });
    }
  })
);

router.post("/add_label", mustBeAuthorizedView(async (req, res) => {
  const { id, label } = req.body;

  const monData = database.data.monitoringData.find((el) => el.id === id);

  if (monData) {
    monData.HOST_LABEL = label.trim();
    await database.write();
  }
  res.json([req.body]);
}));

router.get(
  "/checkAuth",
  mustNotBeAuthorizedView(async (req, res) => {
    return res.status(200).json({ status: "ok" });
  })
);

router.post(
  "/login",
  mustNotBeAuthorizedView(async (req, res) => {
    const { username, password } = req.body;

    if (username && password) {
      const jwtToken = await authorizeUser(username, password);

      if (jwtToken !== "error") {
        return res
          .cookie(SESSION_COOKIE, jwtToken, { ...SESSION_COOKIE_OPTIONS, httpOnly: true })
          .cookie(AUTHORIZED_COOKIE, "1", SESSION_COOKIE_OPTIONS)
          .status(200)
          .json({
            status: "successful",
            code: 200,
          });
      } else {
        return res.status(401).json({
          status: "rejected",
          code: 401,
          error: "invalid data",
        });
      }
    } else {
      return res.status(401).json({
        status: "rejected",
        code: 401,
        error: "invalid data",
      });
    }
  })
);

router.post("/logout", (req, res) => {
  res
    .clearCookie(SESSION_COOKIE)
    .clearCookie(AUTHORIZED_COOKIE)
    .status(200)
    .json({
      status: "successful",
      code: 200,
    });
});

router.post(
  "/edit_settings",
  mustBeAuthorizedView(async (req, res) => {
    const {
      disk_threshold,
      disk_stabilization_lvl,
      ram_threshold,
      ram_stabilization_lvl,
      host_is_down_confirmations,
      http_issue_confirmations,
      days_for_ssl_expire,
      hours_for_next_alert,
    } = req.body;

    const required = {
      disk_threshold,
      disk_stabilization_lvl,
      ram_threshold,
      ram_stabilization_lvl,
      host_is_down_confirmations,
      http_issue_confirmations,
      days_for_ssl_expire,
      hours_for_next_alert,
    };

    // Ensure all required fields present
    for (const [k, v] of Object.entries(required)) {
      if (typeof v === "undefined") {
        return res
          .status(400)
          .json({ status: "rejected", code: 400, error: `missing field ${k}` });
      }
    }

    // Coerce and validate
    const toNum = (v) => Number(v);
    const values = {
      RAM_THRESHOLD: toNum(ram_threshold),
      RAM_STABILIZATION_LEVEL: toNum(ram_stabilization_lvl),
      DISK_THRESHOLD: toNum(disk_threshold),
      DISK_STABILIZATION_LEVEL: toNum(disk_stabilization_lvl),
      HOST_IS_DOWN_CONFIRMATIONS: toNum(host_is_down_confirmations),
      HTTP_ISSUE_CONFIRMATION: toNum(http_issue_confirmations),
      DAYS_FOR_SSL_EXPIRED: toNum(days_for_ssl_expire),
      HOURS_FOR_NEXT_ALERT: toNum(hours_for_next_alert),
    };

    // Reject non-finite numbers
    for (const [k, v] of Object.entries(values)) {
      if (!Number.isFinite(v)) {
        return res
          .status(400)
          .json({ status: "rejected", code: 400, error: `invalid value for ${k}` });
      }
    }

    // Clamp percent-based fields to [0, 100]
    const percentKeys = [
      "RAM_THRESHOLD",
      "RAM_STABILIZATION_LEVEL",
      "DISK_THRESHOLD",
      "DISK_STABILIZATION_LEVEL",
    ];
    percentKeys.forEach((k) => {
      if (values[k] < 0) values[k] = 0;
      if (values[k] > 100) values[k] = 100;
    });

    // Non-negative for counters/periods
    [
      "HOST_IS_DOWN_CONFIRMATIONS",
      "HTTP_ISSUE_CONFIRMATION",
      "DAYS_FOR_SSL_EXPIRED",
      "HOURS_FOR_NEXT_ALERT",
    ].forEach((k) => {
      if (values[k] < 0) values[k] = 0;
    });

    database.data.settings = values;
    res.status(200).json({ status: "sucessful", code: 200 });
  })
);

const getSettings = () => {
  const settings = database.data.settings;
  return {
    ram_threshold: settings.RAM_THRESHOLD,
    ram_stabilization_lvl: settings.RAM_STABILIZATION_LEVEL,
    disk_threshold: settings.DISK_THRESHOLD,
    disk_stabilization_lvl: settings.DISK_STABILIZATION_LEVEL,
    host_is_down_confirmations:
      settings.HOST_IS_DOWN_CONFIRMATIONS === undefined
        ? 1
        : settings.HOST_IS_DOWN_CONFIRMATIONS, // FALLBACK FOR USERS WHO HAD hh INSTALLED BEFORE 1.2.1
    http_issue_confirmations:
      settings.HTTP_ISSUE_CONFIRMATION === undefined
        ? 1
        : settings.HTTP_ISSUE_CONFIRMATION,
    days_for_ssl_expire:
      settings.DAYS_FOR_SSL_EXPIRED === undefined
        ? 14
        : settings.DAYS_FOR_SSL_EXPIRED,
    hours_for_next_alert:
      settings.HOURS_FOR_NEXT_ALERT === undefined
        ? 12
        : settings.HOURS_FOR_NEXT_ALERT,
  };
};

const isHttpUrl = (url) => {
  try {
    return (
      typeof url === "string" &&
      /^https?:\/\//i.test(url) &&
      !!new URL(url).hostname
    );
  } catch (e) {
    return false;
  }
};

// drops spaces around and fixes "https:/site.com" and "https:site.com"
const normalizeUrl = (url) =>
  typeof url === "string" ? url.trim().replace(/^(https?):[\\/]*/i, "$1://") : url;

// protocol, host and port; urls saved by old versions may be not normalized
const getOrigin = (url) => {
  const normalized = normalizeUrl(url);
  return isHttpUrl(normalized) ? new URL(normalized).origin : null;
};

const normalizeHttpMonitor = (monitor) => ({
  ...monitor,
  URL: normalizeUrl(monitor.URL),
  // api clients may send a number, for example 200
  key_word: typeof monitor.key_word === "number" ? String(monitor.key_word) : monitor.key_word,
});

const getHttpMonitorError = ({ URL: url, monitor_type, key_word }) => {
  if (!isHttpUrl(url)) {
    return "URL must be a valid http(s) url";
  }
  if (
    ["keyword_exist", "keyword_not_exist"].includes(monitor_type) &&
    (typeof key_word !== "string" || !key_word.trim())
  ) {
    return "Key word is required";
  }
  return null;
};

const getHttpMonitor = () => {
  const data = database.data.httpMonitoringData;

  return data.map((data) => ({
    id: data.id,
    url: data.URL,
    label: data.HOST_LABEL,
    status: data.okStatus,
    sslWarning: data?.sslWarning,
    certificateExpireDate: data?.certificateExpireDate,
    lastEventTs: data.event_created,
    monitorLastEventsTs: getDuration(data.event_created),
    errno: data?.errno,
    sslError: data?.SslError,
    monitor_type: data.monitor_type,
    certInfo: data.cert,
    interval: data.monitor_interval,
    login: data.login,
    hasPassword: !!data.password,
    keyWord: data.key_word,
    enabledPlugins: data.enabledPlugins,
    caseInsensitive: data.caseInsensitive,
    ignoreSslErrors: data.ignoreSslErrors,
    downConfirmations: data.down_confirmations ?? null,
    groupId: data.groupId || null,
    groupName:
      (data.groupId &&
        (database.data.hostGroups || []).find((g) => g.id === data.groupId)
          ?.name) ||
      null,
  }));
};

// the only fields visitors without a login may get, add new ones here deliberately
const PUBLIC_HTTP_MONITOR_FIELDS = [
  "id",
  "url",
  "label",
  "status",
  "sslWarning",
  "certificateExpireDate",
  "monitorLastEventsTs",
  "errno",
  "sslError",
  "monitor_type",
  "certInfo",
  "groupId",
  "groupName",
];

// drops the parts of the url that may hold secrets: user:password@, ?query and #hash
const getPublicUrl = (rawUrl) => {
  try {
    const { protocol, host, pathname } = new URL(rawUrl);
    return ["http:", "https:"].includes(protocol)
      ? `${protocol}//${host}${pathname}`
      : "";
  } catch (e) {
    return "";
  }
};

const getPublicHttpMonitor = () =>
  getHttpMonitor().map((monitor) => ({
    ...Object.fromEntries(
      PUBLIC_HTTP_MONITOR_FIELDS.map((field) => [field, monitor[field]])
    ),
    url: getPublicUrl(monitor.url),
  }));

router.get(
  "/getSettings",
  mustBeAuthorizedView((req, res) => {
    return res
      .status(200)
      .json({ status: "successful", code: 200, data: getSettings() });
  })
);
export default router;

router.get(
  "/plugins/",
  mustBeAuthorizedView((req, res) => {
    return res.status(200).json({
      status: "successful",
      code: 200,
      plugins: PluginManagerSingleton()
        .plugins.map((p) => {
          return {
            //...p,
            iconUrlOrBase64: p.iconUrlOrBase64,
            id: p.id,

            pluginEnabled: database.data.pluginSettings.find(
              (ps) => ps.id === p.id
            )?.enabled,
          };
        })
        .reverse(),
      hostGroups: (database.data.hostGroups || []).map((g) => ({
        id: g.id,
        name: g.name,
        installedPlugins: (database.data.groupPluginSettings || [])
          .filter((s) => s.groupId === g.id)
          .map((s) => s.pluginId),
      })),
    });
  })
);

router.get(
  "/plugin/:id/",
  mustBeAdminView((req, res) => {
    const plugin = PluginManagerSingleton().plugins.find(
      (p) => p.id === req.params.id
    );

    if (!plugin) {
      return res.status(401).json({
        status: "rejected",
        code: 401,
      });
    } else {
      const groupId = req.query.groupId;
      const group = groupId
        ? (database.data.hostGroups || []).find((g) => g.id === groupId)
        : null;

      const globalPluginSettings = database.data.pluginSettings.find(
        (ps) => ps.id === plugin.id
      );

      const groupPluginEntry = group
        ? (database.data.groupPluginSettings || []).find(
            (s) => s.groupId === groupId && s.pluginId === plugin.id
          )
        : null;

      // For group-specific settings, use group's own params (not the global ones)
      const pluginSettings = group
        ? {
            params: groupPluginEntry?.params || {},
            enabledEvents: groupPluginEntry?.enabledEvents ?? globalPluginSettings?.enabledEvents ?? [],
            enabled: globalPluginSettings?.enabled,
          }
        : {
            params: globalPluginSettings?.params || {},
            enabledEvents: globalPluginSettings?.enabledEvents ?? [],
            enabled: globalPluginSettings?.enabled,
          };

      return res.status(200).json({
        status: "success",
        code: 200,
        data: {
          plugin: {
            name: plugin.name,
            id: plugin.id,
          },
          pluginSettings,
          groupName: group?.name || null,
          params: [
            ...plugin.supportedEvents.map((e) => {
              return {
                id: e,
                value: pluginSettings?.enabledEvents.includes(e) ?? true,
                name: `Notify on ${e}`,
                type: "bool",
                inputName: `events[${e}]`,
              };
            }),
            ...plugin.params.map((p) => {
              const value = pluginSettings?.params[p.id];
              return {
                ...p,
                value: value || p.default_value,
                inputName: `params[${p.id}]`,
                required: p.required ?? true,
              };
            }),
          ],
          descriptionFull:
            plugin.longDescriptionMD && md().render(plugin.longDescriptionMD),
        },
      });
    }
  })
);

router.post(
  "/plugin/:id/",
  mustBeAdminView(async (req, res) => {
    const plugin = PluginManagerSingleton().plugins.find(
      (p) => p.id === req.params.id
    );

    if (!plugin) {
      res.redirect("/plugins/");
    } else {
      const input = parseNestedForm(req.body);
      if (!Object.values(input.params ?? {}).every((value) => typeof value === "string")) {
        return res.status(400).json({ error: "Plugin params must be strings" });
      }
      const groupId = req.query.groupId;

      // If saving group-specific plugin settings
      if (groupId) {
        const group = (database.data.hostGroups || []).find((g) => g.id === groupId);
        if (!group) {
          return res.status(404).json({ error: "Group not found" });
        }
        database.data.groupPluginSettings ||= [];
        const idx = database.data.groupPluginSettings.findIndex(
          (s) => s.groupId === groupId && s.pluginId === plugin.id
        );
        const entry = {
          groupId,
          pluginId: plugin.id,
          params: input.params || {},
          // undefined = inherit global enabledEvents; explicit array = group override
          ...(input.events ? { enabledEvents: Object.keys(input.events) } : {}),
        };
        const isNew = idx === -1;
        if (isNew) {
          database.data.groupPluginSettings.push(entry);
          // init plugin if not globally enabled and not already initialized
          const globallyEnabled = database.data.pluginSettings.find((ps) => ps.id === plugin.id)?.enabled;
          if (!globallyEnabled && !PluginManagerSingleton()._initializedPlugins?.has(plugin.id)) {
            await plugin.onPluginEnabled?.();
            PluginManagerSingleton()._initializedPlugins?.add(plugin.id);
          }
        } else {
          database.data.groupPluginSettings[idx] = entry;
        }
        if (input.notify) {
          const globalSettings = database.data.pluginSettings.find(
            (ps) => ps.id === plugin.id
          );
          const mergedSettings = {
            ...(globalSettings || {}),
            params: { ...(globalSettings?.params || {}), ...input.params },
          };
          await plugin.sendMessage?.(mergedSettings);
        }
        await database.write();
        return res.status(200).json({ status: "success", code: 200 });
      }

      const psIndex = database.data.pluginSettings.findIndex(
        (ps) => ps.id === plugin.id
      );

      //check last telegramChannelId
      let oldBotToken = database.data.pluginSettings[psIndex]?.params?.botToken;

      if (oldBotToken && oldBotToken !== input.params.botToken) {
        database.data.telegramLastChannelId = null;
        console.log("lastTelegramChatId Was cleaned");
      }
      //check last telegramChannelId

      const newPluginSetting = {
        id: plugin.id,
        params: input.params,
        enabledEvents: input.events ? Object.keys(input.events) : [],
        enabled: true,
      };

      if (psIndex !== -1) {
        if (
          !database.data.pluginSettings[psIndex].enabled &&
          newPluginSetting.enabled
        ) {
          await plugin.onPluginEnabled?.();
        }
        database.data.pluginSettings[psIndex] = newPluginSetting;
        if (input.notify) {
          await plugin.sendMessage?.(newPluginSetting);
        }
      } else {
        database.data.pluginSettings.push(newPluginSetting);
        await plugin.onPluginEnabled?.();
        if (input.notify) {
          await plugin.sendMessage?.(newPluginSetting);
        }
      }

      await database.write();
      res.status(200).json({
        status: "success",
        code: 200,
      });
      // res.redirect('/plugins/');
    }
  })
);

router.post(
  "/plugin_disable/",
  mustBeAdminView(async (req, res) => {
    const plugin = PluginManagerSingleton().plugins.find(
      (p) => p.id === req.body.id
    );
    //clean last telegramChannel
    if (req.body.id === "telegram-notifications") {
      database.data.telegramLastChannelId = null;
    }
    //
    if (!plugin) {
      return res.status(401).json({
        status: "rejected",
        code: 401,
      });
    } else {
      const psIndex = database.data.pluginSettings.findIndex(
        (ps) => ps.id === plugin.id
      );
      const newPluginSetting = {
        enabled: false,
      };

      if (psIndex !== -1) {
        if (database.data.pluginSettings[psIndex].enabled) {
          await plugin.onPluginDisabled?.();
        }
        database.data.pluginSettings[psIndex] = newPluginSetting;
      }
      await database.write();
      return res.status(200).json({
        status: "success",
        code: 200,
      });
    }
  })
);

router.post(
  "/get_host_settings/",
  mustBeAuthorizedView(async (req, res) => {
    const id = req.body.id;
    const host = database.data.monitoringData.find((host) => host.id === id);
    if (!host) {
      return res.status(401).json({
        status: "rejected",
        code: 401,
        error: "invalid data",
      });
    }

    if (!host.enabledNotifList) {
      host.enabledNotifList = {
        disk_is_almost_full: {
          value: true,
          events: ["disk_is_almost_full", "disk_usage_recovered"],
        },
        host_is_offline: {
          value: true,
          events: ["host_is_offline", "host_is_online"],
        },
        ram_is_almost_full: {
          value: true,
          events: ["ram_is_almost_full", "ram_usage_recovered"],
        },
      };
    }

    await database.write();
    return res.status(200).json({
      status: "success",
      code: 200,
      data: host.enabledNotifList,
    });
  })
);

router.post(
  "/get_plugins_for_http-monitor/",
  mustBeAuthorizedView(async (req, res) => {
    const id = req.body.id;
    const host = database.data.httpMonitoringData.find(
      (host) => host.id === id
    );
    if (!host) {
      return res.status(401).json({
        status: "rejected",
        code: 401,
        error: "invalid data",
      });
    }

    if (!host.enabledPlugins) {
      host.enabledPlugins = {
        ALL_PLUGINS: {
          value: true,
        },
        TELEGRAM: {
          value: true,
        },
        SLACK: {
          value: true,
        },
        EMAIL: {
          value: true,
        },
      };
    }
    await database.write();
    return res.status(200).json({
      status: "success",
      code: 200,
      data: host.enabledPlugins,
    });
  })
);

router.post(
  "/get_filters_for_RSS/",
  mustBeAuthorizedView(async (req, res) => {
    const id = req.body.id;
    const host = database.data.httpMonitoringData.find(
      (host) => host.id === id
    );
    if (!host) {
      return res.status(401).json({
        status: "rejected",
        code: 401,
        error: "invalid data",
      });
    }

    if (!host.rssFilters) {
      host.rssFilters = [
        {
          name: "Exclude",
          data: [],
        },
        {
          name: "Highlighted",
          data: []
        },
        {
          name: "OnlyPrio",
          data: false
        },
      ];
    }
    await database.write();
    return res.status(200).json({
      status: "success",
      code: 200,
      data: host.rssFilters,
    });
  })
);

router.post(
  "/set_filters_for_RSS/",
  mustBeAuthorizedView(async (req, res) => {
    const id = req.body.id;
    const filters = req.body.filters;
    const host = database.data.httpMonitoringData.find(
      (host) => host.id === id
    );
    if (!host || host.monitor_type !== "rss_parser") {
      return res.status(401).json({
        status: "rejected",
        code: 401,
        error: "invalid data",
      });
    }

    if (filters) {
      host.rssFilters = filters;
    }
    await database.write();
    return res.status(200).json({
      status: "success",
      code: 200,
    });
  })
);

router.post(
  "/set_plugins_for_http-monitor/",
  mustBeAuthorizedView(async (req, res) => {
    const id = req.body.id;
    const plugins = req.body.plugins;
    const host = database.data.httpMonitoringData.find(
      (host) => host.id === id
    );
    if (!host) {
      return res.status(401).json({
        status: "rejected",
        code: 401,
        error: "invalid data",
      });
    }
    if (plugins) {
      host.enabledPlugins = plugins;
    }
    await database.write();
    return res.status(200).json({
      status: "success",
      code: 200,
    });
  })
);

router.post(
  "/save_host_settings/",
  mustBeAuthorizedView(async (req, res) => {
    const id = req.body.id;
    const settings = req.body.settings;
    const host = database.data.monitoringData.find((host) => host.id === id);
    if (!host) {
      return res.status(401).json({
        status: "rejected",
        code: 401,
        error: "invalid data",
      });
    }
    if (settings) {
      host.enabledNotifList = settings;
    }
    await database.write();
    return res.status(200).json({
      status: "success",
      code: 200,
    });
  })
);

router.post(
  "/get_host_overrides",
  mustBeAuthorizedView(async (req, res) => {
    const id = req.body.id;
    const host = database.data.monitoringData.find((host) => host.id === id);
    if (!host) {
      return res.status(401).json({
        status: "rejected",
        code: 401,
        error: "invalid data",
      });
    }

    const gs = database.data.settings || {};
    const ovr = host?.settingsOverrides || {}
    return res.status(200).json({
      status: "success",
      code: 200,
      data: {
        global: {
          ram_threshold: gs.RAM_THRESHOLD,
          ram_stabilization_lvl: gs.RAM_STABILIZATION_LEVEL,
          disk_threshold: gs.DISK_THRESHOLD,
          disk_stabilization_lvl: gs.DISK_STABILIZATION_LEVEL,
          host_is_down_confirmations: gs.HOST_IS_DOWN_CONFIRMATIONS,
          hours_for_next_alert: gs.HOURS_FOR_NEXT_ALERT,
        },
        host: {
          ram_threshold: ovr.RAM_THRESHOLD,
          ram_stabilization_lvl: ovr.RAM_STABILIZATION_LEVEL,
          disk_threshold: ovr.DISK_THRESHOLD,
          disk_stabilization_lvl: ovr.DISK_STABILIZATION_LEVEL,
          host_is_down_confirmations: ovr.HOST_IS_DOWN_CONFIRMATIONS,
          hours_for_next_alert: ovr.HOURS_FOR_NEXT_ALERT,
        },
      },
    });
  })
);

router.post(
  "/save_host_overrides",
  mustBeAuthorizedView(async (req, res) => {
    const { id, settings } = req.body;
    const host = database.data.monitoringData.find((host) => host.id === id);
    if (!host) {
      return res.status(401).json({
        status: "rejected",
        code: 401,
        error: "invalid data",
      });
    }
    const overrides = host.settingsOverrides || {};
    if (settings) {
      const map = {
        ram_threshold: "RAM_THRESHOLD",
        ram_stabilization_lvl: "RAM_STABILIZATION_LEVEL",
        disk_threshold: "DISK_THRESHOLD",
        disk_stabilization_lvl: "DISK_STABILIZATION_LEVEL",
        host_is_down_confirmations: "HOST_IS_DOWN_CONFIRMATIONS",
        hours_for_next_alert: "HOURS_FOR_NEXT_ALERT",
      };
      let invalidKey = null;
      for (const k of Object.keys(map)) {
        if (k in settings) {
          const targetKey = map[k];
          const val = settings[k];
          if (val === null || val === "") {
            delete overrides[targetKey];
          } else {
            const numVal = Number(val);
            if (!Number.isFinite(numVal)) {
              invalidKey = k;
              break;
            }
            let coerced = numVal;
            if (coerced < 0) {
              coerced = 0;
            }
            // clamp percentage fields to [0, 100]
            if (
              [
                "ram_threshold",
                "ram_stabilization_lvl",
                "disk_threshold",
                "disk_stabilization_lvl",
              ].includes(k)
            ) {
              if (coerced > 100) coerced = 100;
            }
            overrides[targetKey] = coerced;
          }
        }
      }
      if (invalidKey) {
        return res.status(400).json({
          status: "rejected",
          code: 400,
          error: `invalid value for ${invalidKey}`,
        });
      }
      host.settingsOverrides = overrides;
    }
    await database.write();
    return res.status(200).json({ status: "success", code: 200 });
  })
);

const generateProcessData = (data) => {
  const colors = [
    "#22d4bc",
    "#56AEE2",
    "#5668E2",
    "#8A56E2",
    "#CF56E2",
    "#E25668",
    "#E28956",
    "#E2CF56",
    "#AEE256",
    "#56E289",
    "#56E2CF",
    "#56AEE2",
    "#568AE2",
  ];
  let processEntries = [];
  let id = 0;
  for (const [key, value] of Object.entries(data)) {
    if (key !== "usedRam") {
      processEntries.push({
        id: id + 1,
        data: value,
        total_usage: key,
        ram_usage: sizeFormat(key * 1024),
        color: colors[id % colors.length],
      });
      id++;
    }
  }
  return processEntries;
};

const getRamUsage = (data) => {
  for (const [key, value] of Object.entries(data)) {
    if (key === "usedRam") {
      return value;
    }
  }
};

router.get(
  "/getProcess/:id/:timeStep/",
  mustBeAuthorizedView(async (req, res) => {
    const { id, timeStep } = req.params;

    const minutesLeft = timeStep * 1000 * 60;
    const now = new Date().getTime();
    const time = roundToNearestMinute(now - minutesLeft);

    const dbIndex = db.sublevel(id, { valueEncoding: "json" });
    const dbHostState = db.sublevel("options", { valueEncoding: "json" });

    const restartTime = await dbHostState
      .get(id)
      .then((res) => res.restartTime)
      .catch(() => 0);

    let ramUsage = "0";
    const processByTime = await dbIndex
      .get(+time)
      .then((res) => {
        ramUsage = getRamUsage(res);
        return generateProcessData(res).reverse();
      })
      .catch((err) => []);

    res.json({
      restartTime: restartTime,
      process: processByTime,
      totalRamUsage: sizeFormat(ramUsage),
    });
  })
);

router.get(
  "/host_groups",
  mustBeAuthorizedView((req, res) => {
    return res.status(200).json({
      status: "success",
      code: 200,
      data: (database.data.hostGroups || []).map((g) => ({
        id: g.id,
        name: g.name,
        createdAt: g.createdAt,
        installedPlugins: (database.data.groupPluginSettings || [])
          .filter((s) => s.groupId === g.id)
          .map((s) => s.pluginId),
      })),
    });
  })
);

router.post(
  "/host_groups",
  mustBeAuthorizedView(async (req, res) => {
    const { name } = req.body || {};
    if (!name || !String(name).trim()) {
      return res
        .status(400)
        .json({ status: "rejected", code: 400, error: "name is required" });
    }
    database.data.hostGroups ||= [];
    const group = {
      id: uuidv4(),
      name: String(name).trim(),
      createdAt: new Date().getTime(),
    };
    database.data.hostGroups.push(group);
    await database.write();
    return res.status(200).json({ status: "success", code: 200, data: group });
  })
);

router.post(
  "/host_groups/:id",
  mustBeAuthorizedView(async (req, res) => {
    const { id } = req.params;
    const { name } = req.body || {};
    const group = (database.data.hostGroups || []).find((g) => g.id === id);
    if (!group) {
      return res
        .status(404)
        .json({ status: "rejected", code: 404, error: "group not found" });
    }
    if (typeof name === "string" && name.trim()) group.name = name.trim();
    await database.write();
    return res.status(200).json({ status: "success", code: 200, data: group });
  })
);

router.post(
  "/host_groups/:id/delete",
  mustBeAuthorizedView(async (req, res) => {
    const { id } = req.params;
    const idx = (database.data.hostGroups || []).findIndex((g) => g.id === id);
    if (idx === -1) {
      return res
        .status(404)
        .json({ status: "rejected", code: 404, error: "group not found" });
    }
    database.data.hostGroups.splice(idx, 1);
    // unassign from hosts and http monitors
    (database.data.monitoringData || []).forEach((h) => {
      if (h.groupId === id) h.groupId = null;
    });
    (database.data.httpMonitoringData || []).forEach((h) => {
      if (h.groupId === id) h.groupId = null;
    });
    // remove all group plugin settings for this group
    database.data.groupPluginSettings = (database.data.groupPluginSettings || []).filter(
      (s) => s.groupId !== id
    );
    await database.write();
    return res.status(200).json({ status: "success", code: 200 });
  })
);

router.post(
  "/host_groups/:groupId/plugin/:pluginId/remove",
  mustBeAdminView(async (req, res) => {
    const { groupId, pluginId } = req.params;
    database.data.groupPluginSettings = (database.data.groupPluginSettings || []).filter(
      (s) => !(s.groupId === groupId && s.pluginId === pluginId)
    );
    await database.write();
    return res.status(200).json({ status: "success", code: 200 });
  })
);

router.post(
  "/assign_host_group",
  mustBeAuthorizedView(async (req, res) => {
    const { id, type, groupId } = req.body || {};
    if (!id || (type !== "host" && type !== "http")) {
      return res
        .status(400)
        .json({ status: "rejected", code: 400, error: "invalid data" });
    }
    if (
      groupId &&
      !(database.data.hostGroups || []).some((g) => g.id === groupId)
    ) {
      return res
        .status(400)
        .json({ status: "rejected", code: 400, error: "unknown groupId" });
    }
    const collection =
      type === "host"
        ? database.data.monitoringData
        : database.data.httpMonitoringData;
    const target = (collection || []).find((h) => h.id === id);
    if (!target) {
      return res
        .status(404)
        .json({ status: "rejected", code: 404, error: "target not found" });
    }
    target.groupId = groupId || null;
    await database.write();
    return res.status(200).json({ status: "success", code: 200 });
  })
);

router.post("/check-ssl", mustBeAuthorizedView(async (req, res) => {
  const { id } = req.body;
  const now = new Date().getTime();

  const monData = database.data.httpMonitoringData.find((el) => el.id === id);

  if (monData) {
    let cert = null;
    if (!monData.URL.includes("localhost:")) {
      try {
        cert = await safeSslCheck(getHostName(monData.URL));
      } catch (e) {
        console.log(`sslChecker error for ${monData.URL}`, new Date(), e);
      }

      checkSslCert(cert, monData);
      monData.lastSslCheckingTime = new Date().getTime();
      monData.cert = cert;
      await database.write();
      return res.status(200).json({
        status: "success",
        code: 200,
      });
    }
  }
}));
