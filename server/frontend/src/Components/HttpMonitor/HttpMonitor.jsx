import React from "react";
import { useState } from "react";
import { apiFetch, getData } from "../../../FetchApi";
import { useRef, useEffect } from "react";
import HttpMonitoringTable from "../HttpMonitoringTable/HttpMonitoringTable";
import { Spinner, Toast } from "flowbite-react";
import ToggleButton from "../ToggleButton/ToggleButton.jsx";
import AddHostBtn from "../../Components/AddHostBtn/AddHostBtn";
import InputExplanation from "../Settings/InputExplanation.jsx";
import { getOrigin, isHttpUrl, normalizeUrl } from "./httpUrl.js";

const HttpMonitor = ({ cookieExist }) => {

  const MIN_INTERVAL_HTTP_MONITORING = 1;
  const MAX_INTERVAL_HTTP_MONITORING = 1 * 60 * 60;

  const checkInputs = (inp, inpEl, setInpErr) => {
    if (!inp) {
      inpEl.current.focus();
      setInpErr(true);
      return false;
    } else return true;
  };
  const fetchData = async () => {
    setStatus("pending");

    const data = await getData("http-monitor");
    if (data.data) {
      const rssMonitors = data.data.filter(
        (m) => m.monitor_type === "rss_parser"
      );
      const httpMonitors = data.data.filter(
        (m) => m.monitor_type !== "rss_parser"
      );

      setMonitoringHttpData([...httpMonitors, ...rssMonitors]);
    }
    setStatus("fullfield");
  };
  const [editError, setEditError] = useState(false);
  const [lastCHangedMonitorId, setLastCHangedMonitorId] = useState("");
  const [edditingMonitor, setEdditingMonitor] = useState(false);
  const [monitorIsVisible, setMonitorIsVisible] = useState(false);
  const [monitorUrlInp, setMonitorUrlInp] = useState("");
  const [monitorIntervalRng, setMonitorIntervalRng] = useState("30");
  const [basicAuthChk, setBasicAuthChk] = useState(false);
  const [loginInp, setLoginInp] = useState("");
  const [passwordInp, setPasswordInp] = useState("");
  const [monitorTypeSlt, setMonitorTypeSlt] = useState("status_code");
  const [keyWordInp, setKeyWordInp] = useState("");
  const [caseSensitiveChk, setCaseSensitiveChk] = useState(true);
  const [ignoreSslErrorsChk, setIgnoreSslErrorsChk] = useState(false);
  const [downConfirmations, setDownConfirmations] = useState("");
  const [globalHttpIssueConfirmations, setGlobalHttpIssueConfirmations] = useState(1);
  const [passwordError, setPasswordError] = useState(false);
  const [loginError, setLoginError] = useState(false);
  const [urlError, setUrlError] = useState(false);
  const [keyWordError, setKeyWordError] = useState(false);
  const [status, setStatus] = useState("fullfield");
  const [isSaving, setIsSaving] = useState(false);
  // changes every time the form is opened, see sendNewMonitor
  const formOpenCount = useRef(0);
  const [monitoringHttpData, setMonitoringHttpData] = useState([]);

  const resetFieds = function () {
    setMonitorUrlInp("");
    setLoginInp("");
    setPasswordInp("");
    setKeyWordInp("");
  };

  const clearErrors = () => {
    setUrlError(false);
    setLoginError(false);
    setPasswordError(false);
    setKeyWordError(false);
  };

  const updateInterval = value => {
    if (isNaN(value)) {
      return;
    }

    setMonitorIntervalRng(Math.max(MIN_INTERVAL_HTTP_MONITORING, Math.min(MAX_INTERVAL_HTTP_MONITORING, value)));
  }

  const updateDownConfirmations = value => {
    if (value === "" || value === null || value === undefined) {
      setDownConfirmations("");
      return;
    }
    if (isNaN(value)) {
      return;
    }

    setDownConfirmations(Math.max(0, Math.floor(+value)));
  }

  // empty field means "use global Http issue confirmations"
  const downConfirmationsValue = downConfirmations === "" ? null : +downConfirmations;

  useEffect(() => {
    const intervalId = setInterval(fetchData, 10000);
    fetchData();

    return () => {
      clearInterval(intervalId);
    };
    // visitors without a login get fewer fields, so load again after login
  }, [cookieExist]);

  // getSettings requires login, while this page is also shown in public view
  useEffect(() => {
    if (!cookieExist) {
      return;
    }
    const fetchGlobalSettings = async () => {
      const data = await getData("getSettings");
      if (data?.data) {
        setGlobalHttpIssueConfirmations(data.data.http_issue_confirmations);
        setDownConfirmations(data.data.http_issue_confirmations);
      }
    };
    fetchGlobalSettings();
  }, [cookieExist]);

  // the server only tells that a password is saved, never the password itself
  const savedMonitor = edditingMonitor && monitoringHttpData.find((el) => el.id === lastCHangedMonitorId);
  const siteIsChanged = getOrigin(monitorUrlInp) !== getOrigin(savedMonitor?.url);
  // the saved password is not sent to another site
  const passwordIsNeededAgain = savedMonitor?.hasPassword && siteIsChanged && basicAuthChk;

  const changeMonitorSetting = function (id) {
    const findingHost = monitoringHttpData.filter((el) => el.id === id)[0];
    // still the public data without login and full url, saving it would erase them
    if (findingHost && findingHost.hasPassword === undefined) {
      fetchData();
      // redirects to the login page if the session has ended
      getData("getSettings");
      return;
    }
    formOpenCount.current++;
    setLastCHangedMonitorId(id);
    clearErrors();
    if (findingHost) {
      setMonitorUrlInp(findingHost.url);
      updateInterval(findingHost.interval);
      setBasicAuthChk(!!findingHost.login);
      setLoginInp(findingHost.login || "");
      setPasswordInp("");
      setMonitorTypeSlt(findingHost.monitor_type);
      setKeyWordInp(String(findingHost.keyWord ?? ""));
      setCaseSensitiveChk(!findingHost.caseInsensitive);
      setIgnoreSslErrorsChk(!!findingHost.ignoreSslErrors);
      updateDownConfirmations(findingHost.downConfirmations ?? globalHttpIssueConfirmations);
    }

    setEdditingMonitor(!edditingMonitor);
    setMonitorIsVisible(true);
  };

  const checkSslWarn = async function (id) {
    const data = await apiFetch({ id }, "check-ssl");
    if (data) {
      fetchData();
    }
  };

  const loginInpEl = useRef(null);
  const passwordInpEl = useRef(null);
  const urlInpEl = useRef(null);
  const keywordInpEl = useRef(null);

  const setVisable = () => {
    formOpenCount.current++;
    // the form is shared with editing, do not show data of the last edited monitor
    resetFieds();
    clearErrors();
    setMonitorIntervalRng("30");
    setBasicAuthChk(false);
    setMonitorTypeSlt("status_code");
    setCaseSensitiveChk(true);
    setIgnoreSslErrorsChk(false);
    setDownConfirmations(globalHttpIssueConfirmations);
    setMonitorIsVisible(!monitorIsVisible);
  }

  const checkUrl = () => {
    if (!checkInputs(monitorUrlInp.trim(), urlInpEl, setUrlError)) return false;
    if (!isHttpUrl(normalizeUrl(monitorUrlInp))) {
      setUrlError("Field value must be url");
      urlInpEl.current.focus();
      return false;
    }
    return true;
  };

  const showSaveError = () => {
    setEditError(true);
    setTimeout(() => {
      setEditError(false);
    }, 5000);
  };

  // the server answers only after the first check of the monitor, it may take seconds
  const sendMonitor = async (body, route) => {
    setIsSaving(true);
    try {
      return await apiFetch(body, route);
    } catch (e) {
      return { error: "Request failed" };
    } finally {
      setIsSaving(false);
    }
  };

  const sendNewMonitor = async (body) => {
    const openCount = formOpenCount.current;
    const data = await sendMonitor(body, "add_http_monitor");
    if (data?.data) {
      // the user may have opened another monitor meanwhile, keep its data
      if (openCount === formOpenCount.current) {
        resetFieds();
      }
      setMonitoringHttpData(data.data);
    } else {
      showSaveError();
    }
  };

  const addHttpMonitor = async function () {
    let body = {};
    let validationIsOk = false;

    if (!checkUrl()) return;
    validationIsOk = true;
    // add Rss Parser
    if (monitorTypeSlt === "rss_parser") {
      body = {
        URL: monitorUrlInp,

        monitor_interval: monitorIntervalRng,

        monitor_type: monitorTypeSlt,

        ignoreSslErrors: ignoreSslErrorsChk,

        enabledPlugins: {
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
        },
      };
      if (validationIsOk) {
        await sendNewMonitor(body);
      }
      return;
    }
    // add Rss Parser

    if (basicAuthChk) {
      if (checkInputs(loginInp, loginInpEl, setLoginError)) {
        validationIsOk = true;
      } else return;
      if (checkInputs(passwordInp, passwordInpEl, setPasswordError)) {
        validationIsOk = true;
      } else return;

      if (monitorTypeSlt !== "status_code") {
        if (checkInputs(keyWordInp.trim(), keywordInpEl, setKeyWordError)) {
          validationIsOk = true;
        } else return;
      }
      body = {
        URL: monitorUrlInp,
        enable_auth: basicAuthChk,
        monitor_interval: monitorIntervalRng,
        login: loginInp,
        password: passwordInp,
        monitor_type: monitorTypeSlt,
        key_word: keyWordInp,
        caseInsensitive: !caseSensitiveChk,
        ignoreSslErrors: ignoreSslErrorsChk,
        down_confirmations: downConfirmationsValue,
      };
      if (validationIsOk) {
        await sendNewMonitor(body);
      }
    } else {
      if (monitorTypeSlt !== "status_code") {
        if (checkInputs(keyWordInp.trim(), keywordInpEl, setKeyWordError)) {
          validationIsOk = true;
        } else return;
      }
      body = {
        URL: monitorUrlInp,
        enable_auth: basicAuthChk,
        monitor_interval: monitorIntervalRng,
        login: "",
        password: "",
        monitor_type: monitorTypeSlt,
        key_word: keyWordInp,
        caseInsensitive: !caseSensitiveChk,
        ignoreSslErrors: ignoreSslErrorsChk,
        down_confirmations: downConfirmationsValue,
      };
      if (validationIsOk) {
        await sendNewMonitor(body);
      }
    }
  };
  const editHttpMonitor = async (id) => {
    if (!checkUrl()) return;
    if (
      passwordIsNeededAgain &&
      !checkInputs(passwordInp, passwordInpEl, setPasswordError)
    ) {
      return;
    }
    if (basicAuthChk && monitorTypeSlt !== "rss_parser") {
      if (!checkInputs(loginInp, loginInpEl, setLoginError)) return;
      // auth was off before, so there is no saved password to keep
      // without hasPassword the session has ended, let the server answer 401
      if (savedMonitor?.hasPassword !== undefined && !savedMonitor.login && !checkInputs(passwordInp, passwordInpEl, setPasswordError)) return;
    }
    if (
      ["keyword_exist", "keyword_not_exist"].includes(monitorTypeSlt) &&
      !checkInputs(keyWordInp.trim(), keywordInpEl, setKeyWordError)
    ) {
      return;
    }
    const body = {
      URL: monitorUrlInp,
      enable_auth: basicAuthChk,
      monitor_interval: monitorIntervalRng,
      login: basicAuthChk ? loginInp : "",
      password: basicAuthChk ? passwordInp : "",
      monitor_type: monitorTypeSlt,
      key_word: keyWordInp,
      caseInsensitive: !caseSensitiveChk,
      ignoreSslErrors: ignoreSslErrorsChk,
      down_confirmations: downConfirmationsValue,
      id,
    };

    const openCount = formOpenCount.current;
    const data = await sendMonitor(body, "edit_http_monitor");
    if (!data.error) {
      if (openCount === formOpenCount.current) {
        setEdditingMonitor(false);
        setMonitorIsVisible(false);
      }
      fetchData();
    } else {
      showSaveError();
    }
  };
  return (
    <div>
      <div className="flex justify-between items-center mb-4">
        <h5 className="mobile:w-min text-xl font-bold leading-none text-gray-900 dark:text-white">
          {edditingMonitor
            ? "Change Http(s) monitoring"
            : "Add Http(s) monitoring"}
        </h5>
        <div>
          {edditingMonitor ? (
            <button
              type="button"
              onClick={() => {
                setEdditingMonitor(!edditingMonitor);
                setMonitorIsVisible(!monitorIsVisible);
              }}
              className=" text-gray-400 bg-transparent hover:bg-gray-200 hover:text-gray-900 rounded-lg text-sm p-1.5 ml-auto inline-flex items-center dark:hover:bg-gray-800 dark:hover:text-white"
              data-modal-toggle="modal_label-{{@index}}"
            >
              <svg
                className="w-5 h-5"
                fill="currentColor"
                viewBox="0 0 20 20"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  fillRule="evenodd"
                  d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z"
                  clipRule="evenodd"
                ></path>
              </svg>
            </button>
          ) : (
            cookieExist ? <AddHostBtn handleAdd={setVisable} /> : null
          )}
        </div>
      </div>
      <div id="monitor_form" className={monitorIsVisible ? "" : "hidden"}>
        <label
          htmlFor="URL"
          className={`block mb-2 text-sm font-semibold text-gray-900 dark:text-gray-200 ${urlError ? "text-red-700 " : ""
            }`}
          style={{ color: urlError ? "red" : "" }}
        >
          {urlError && urlError === "Field value must be url"
            ? "Field value must be url"
            : urlError
              ? "Monitor url is required"
              : "Monitor url"}
        </label>

        <input
          ref={urlInpEl}
          name="URL"
          id="monitorURL"
          value={monitorUrlInp}
          onChange={(e) => {
            setMonitorUrlInp(e.target.value);
            setUrlError(false);
            // whether the password is required depends on the address
            setPasswordError(false);
          }}
          type="text"
          placeholder="https://example.com"
          required
          className="bg-gray-50 border mb-5 border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-2.5 dark:bg-gray-700 dark:border-gray-600 dark:placeholder-gray-400 dark:text-white"
        />
        {passwordIsNeededAgain ? (
          <p
            id="siteChangedNote"
            role="status"
            className="mb-5 -mt-3 text-sm text-yellow-700 dark:text-yellow-300"
          >
            You changed the site address. The saved password will not be sent to
            the new site, enter the password again below.
          </p>
        ) : null}

        <label
          htmlFor="monitor_interval"
          className="block text-sm font-semibold text-gray-900 dark:text-gray-200"
        >
          Monitor interval (sec)
        </label>
        <div className="flex items-center mb-5 gap-4">
          <input
            name="monitor_interval"
            id="monitorInterval"
            onChange={(e) => {
              updateInterval(e.target.value);
            }}
            type="range"
            min={MIN_INTERVAL_HTTP_MONITORING}
            max={MAX_INTERVAL_HTTP_MONITORING}
            value={monitorIntervalRng}
            className="w-4/5 h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer dark:bg-gray-700 flex-1"
          />
          <div className={'flex items-center gap-4'}>
            <input
              className="w-16 text-center p-2 rounded border bg-gray-50 border-gray-300 text-gray-900 text-sm focus:ring-blue-500 focus:border-blue-500 block dark:bg-gray-700 dark:border-gray-600 dark:placeholder-gray-400 dark:text-white"
              onChange={(e) => updateInterval(e.target.value)}
              value={monitorIntervalRng}
              onKeyDown={(e) => {
                if (e.key === "ArrowUp") {
                  e.preventDefault();
                  updateInterval(+monitorIntervalRng + 1);
                }
                if (e.key === "ArrowDown") {
                  e.preventDefault();
                  updateInterval(+monitorIntervalRng - 1);
                }
              }}
            />
            <span className="text-gray-900 dark:text-gray-200">sec</span>
          </div>
        </div>
        {monitorTypeSlt !== "rss_parser" ? (
          <div className="mb-5">
            <label
              htmlFor="down_confirmations"
              className="block mb-2 text-sm font-semibold text-gray-900 dark:text-gray-200"
            >
              Http issue confirmations
            </label>
            <input
              name="down_confirmations"
              id="downConfirmations"
              type="number"
              min={0}
              placeholder={globalHttpIssueConfirmations}
              value={downConfirmations}
              onChange={(e) => updateDownConfirmations(e.target.value)}
              className="w-20 text-center p-2 rounded border bg-gray-50 border-gray-300 text-gray-900 text-sm focus:ring-blue-500 focus:border-blue-500 block dark:bg-gray-700 dark:border-gray-600 dark:placeholder-gray-400 dark:text-white"
            />
            <InputExplanation
              text={[
                "0 - send notification and update status instantly, once you receive host is down event. Fastest - alert is send within MONITORING_INTERVAL (selected in settings). But might give false positive alerts during short-term network issue.",
                "1 - (Default value) - send notification only after 1st event which confirms host is down. Alert is send within 2 * MONITORING_INTERVAL.",
                "N - send notification after N confirmations. Notification is delayed by (N + 1) * MONITORING_INTERVAL.",
              ]}
            ></InputExplanation>
          </div>
        ) : null}
        {monitorTypeSlt !== "rss_parser" || basicAuthChk ? (
          <ToggleButton
            text={"Enable basic auth"}
            value={basicAuthChk}
            toggle={() => {
              setBasicAuthChk(!basicAuthChk);
              setLoginError(false);
              setPasswordError(false);
            }}
          />
        ) : null}
        <div id="baseAuth" className={`${basicAuthChk ? "" : "hidden"}`}>
          <label
            htmlFor="login"
            className={`block mb-2 text-sm font-semibold text-gray-900 dark:text-gray-200 
            }`}
            style={{ color: loginError ? "red" : "" }}
          >
            {loginError ? "Login is required" : "Login"}
          </label>
          <input
            ref={loginInpEl}
            name="login"
            value={loginInp}
            onChange={(e) => {
              setLoginInp(e.target.value);
              setLoginError(false);
            }}
            id="login"
            type="text"
            placeholder="login"
            className="bg-gray-50 border mb-5 border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-2.5 dark:bg-gray-600 dark:border-gray-500 dark:placeholder-gray-400 dark:text-white"
          />
          <label
            htmlFor="password"
            className={`block mb-2 text-sm font-semibold text-gray-900 dark:text-gray-200 `}
            style={{ color: passwordError ? "red" : "" }}
          >
            {passwordError ? "Password is required" : "Password"}
          </label>
          <input
            ref={passwordInpEl}
            name="password"
            value={passwordInp}
            onChange={(e) => {
              setPasswordInp(e.target.value);
              setPasswordError(false);
            }}
            id="password"
            type="password"
            autoComplete="new-password"
            placeholder={
              passwordIsNeededAgain
                ? "Enter the password for the new site address"
                : savedMonitor?.hasPassword
                  ? "Password is saved, leave empty to keep it"
                  : ""
            }
            className="bg-gray-50 border mb-5 border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-2.5 dark:bg-gray-600 dark:border-gray-500 dark:placeholder-gray-400 dark:text-white"
          />
        </div>
        <ToggleButton
          text={"Ignore SSL/TLS certificate errors (e.g. expired certificate)"}
          value={ignoreSslErrorsChk}
          toggle={() => setIgnoreSslErrorsChk(!ignoreSslErrorsChk)}
        />
        <div className="mb-6">
          <label
            htmlFor="monitor_type"
            className="block mb-2 text-sm font-semibold text-gray-900 dark:text-gray-400"
          >
            Select monitor type
          </label>
          <select
            value={monitorTypeSlt}
            id="monitor_type"
            onChange={(e) => {
              setMonitorTypeSlt(e.target.value);
              clearErrors();
            }}
            name="monitor_type"
            className="bg-gray-50 border border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-2.5 dark:bg-gray-700 dark:border-gray-600 dark:placeholder-gray-400 dark:text-white dark:focus:ring-blue-500 dark:focus:border-blue-500"
          >
            <option value="status_code">Status code is 200</option>
            <option value="keyword_exist">Keyword must exist in response</option>
            <option value="keyword_not_exist">Keyword must not exist in response</option>
            <option value="rss_parser">RSS parser</option>
          </select>
        </div>
        {monitorTypeSlt !== "status_code" && monitorTypeSlt !== "rss_parser" ? (
          <div id="keyWordPlace">
            <label
              htmlFor="key_word"
              className="block mb-2 text-sm font-semibold text-gray-900 dark:text-gray-200"
              style={{ color: keyWordError ? "red" : "" }}
            >
              {" "}
              {keyWordError
                ? "status_code Key Word is required"
                : "status_code Key Word"}
            </label>
            <input
              ref={keywordInpEl}
              value={keyWordInp}
              onChange={(e) => {
                setKeyWordInp(e.target.value);
                setKeyWordError(false);
              }}
              name="key_word"
              id="keyWordInp"
              type="text"
              placeholder="Keyword"
              className="bg-gray-50 border mb-5 border-gray-300 text-gray-900 text-sm rounded-lg focus:ring-blue-500 focus:border-blue-500 block w-full p-2.5 dark:bg-gray-600 dark:border-gray-500 dark:placeholder-gray-400 dark:text-white"
            />
            <ToggleButton
              text={"Case sensitive"}
              value={caseSensitiveChk}
              toggle={() => setCaseSensitiveChk(!caseSensitiveChk)}
            />
          </div>
        ) : null}
        <button
          type="button"
          onClick={() => {
            if (edditingMonitor) {
              editHttpMonitor(lastCHangedMonitorId);
            } else {
              addHttpMonitor();
            }
          }}
          disabled={isSaving || passwordError || urlError || keyWordError || loginError}
          className={` ${isSaving || passwordError || urlError || keyWordError || loginError
            ? "disabled"
            : null
            } mr-2 text-white bg-blue-700 hover:bg-blue-800 focus:ring-4 focus:outline-none focus:ring-blue-300 font-medium rounded-lg text-sm px-5 py-2.5 text-center dark:bg-blue-600 dark:hover:bg-blue-700 dark:focus:ring-blue-800 disabled:hover:bg-gray-500 disabled:hover:dark:bg-gray-500 disabled:dark:bg-gray-500 disabled:bg-gray-500`}
        >
          {isSaving ? (
            <span className="flex items-center gap-2">
              <Spinner size="sm" />
              {edditingMonitor ? "Saving..." : "Submitting..."}
            </span>
          ) : edditingMonitor ? (
            "Save"
          ) : (
            "Submit"
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            setMonitorIsVisible(false);
            setEdditingMonitor(false);
          }}
          className="text-gray-500 bg-white hover:bg-gray-100 focus:ring-4 focus:outline-none focus:ring-gray-200 rounded-lg border border-gray-200 text-sm font-medium px-5 py-2.5 hover:text-gray-900 focus:z-10 dark:bg-gray-700 dark:text-gray-300 dark:border-gray-500 dark:hover:text-white dark:hover:bg-gray-600 dark:focus:ring-gray-600"
        >
          Close
        </button>
        <div className="my-4 border-b-2 border-gray-200 dark:border-gray-700"></div>
      </div>
      {edditingMonitor ? null : (
        <div className="flow-root overflow-auto mobile:truncate">
          <HttpMonitoringTable
            monitoringHttpData={monitoringHttpData}
            setMonitoringHttpData={setMonitoringHttpData}
            checkSslWarn={checkSslWarn}
            changeMonitorSetting={changeMonitorSetting}
            cookieExist={cookieExist}
            refreshData={fetchData}
          ></HttpMonitoringTable>
        </div>
      )}
      {editError ? (
        <div className="absolute bottom-0 right-0">
          <Toast
            className={
              " bg-red-100 text--500 dark:bg-red-800 dark:text-red-200"
            }
          >
            <div
              className={`inline-flex h-8 w-8 shrink-0 shadow-lg items-center justify-center rounded-lg bg-red-100 text--500 dark:bg-red-800 dark:text-red-200 z-50`}
            >
              <svg
                class="w-5 h-5"
                fill="none"
                stroke="currentColor"
                viewBox="0 0 24 24"
                xmlns="http://www.w3.org/2000/svg"
              >
                <path
                  stroke-linecap="round"
                  stroke-linejoin="round"
                  stroke-width="2"
                  d="M6 18L18 6M6 6l12 12"
                ></path>
              </svg>
            </div>
            <p className="ml-1"> Can`t save monitor</p>
            <div className="ml-3 text-sm font-normal"></div>
            <Toast.Toggle />
          </Toast>
        </div>
      ) : null}
    </div>
  );
};
{
}

export default HttpMonitor;
