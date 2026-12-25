// the server has the same rules in apinext.js

// drops spaces around and fixes "https:/site.com" and "https:site.com"
export const normalizeUrl = (url) => (url || "").trim().replace(/^(https?):[\\/]*/i, "$1://");

export const isHttpUrl = (url) => {
  try {
    return /^https?:\/\//i.test(url) && !!new URL(url).hostname;
  } catch (e) {
    return false;
  }
};

// protocol, host and port
export const getOrigin = (url) => (isHttpUrl(normalizeUrl(url)) ? new URL(normalizeUrl(url)).origin : null);
