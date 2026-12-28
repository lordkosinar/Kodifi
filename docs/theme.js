"use strict";

// Loaded before the page is drawn, so that it never flashes in the other look.
const THEME_KEY = "kodifi.theme";
const systemIsDark = matchMedia("(prefers-color-scheme: dark)");

const chosenTheme = () => localStorage.getItem(THEME_KEY) ?? "system";

function applyTheme() {
  const chosen = chosenTheme();
  const theme = chosen === "system" ? (systemIsDark.matches ? "dark" : "light") : chosen;
  document.documentElement.dataset.theme = theme;
  document.querySelector("meta[name=theme-color]").content = theme === "dark" ? "#1b1a19" : "#ffffff";
}

systemIsDark.addEventListener("change", applyTheme);
applyTheme();
