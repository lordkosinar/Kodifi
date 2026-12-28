"use strict";

// Chrome lets only a secure page reach the home network, after asking. Safari and
// every browser on iPhone do the opposite: only a plain http page may do it.
const isWebKit = /iPhone|iPad/.test(navigator.userAgent)
  || (/Safari\//.test(navigator.userAgent) && !/Chrom(e|ium)\//.test(navigator.userAgent));
const isWrongAddress = isWebKit ? location.protocol === "https:" : !isSecureContext;
const rightAddress = `${isWebKit ? "http" : "https"}://${location.host}${location.pathname}`;

// The mark says that a switch was already tried, so a browser that insists on its
// own choice does not send the page back and forth.
const SWITCHED = "#prepnute";
let isSwitching = false;
if (isWrongAddress && location.hash !== SWITCHED) {
  isSwitching = true;
  location.replace(rightAddress + SWITCHED);
} else if (!isWrongAddress && location.hash) {
  history.replaceState(history.state, "", location.pathname);
}

// iOS saves a page with a manifest to the Home Screen under https, so only other
// browsers get one.
if (!isWebKit) {
  const manifest = document.createElement("link");
  manifest.rel = "manifest";
  manifest.href = "manifest.webmanifest";
  document.head.append(manifest);
}
