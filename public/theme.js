// Apply the saved theme before the first paint.
const systemTheme = window.matchMedia("(prefers-color-scheme: dark)");
let preferredTheme;
try {
  preferredTheme = localStorage.getItem("theme");
} catch {
  // Storage can be disabled in private sessions.
}
function applyTheme() {
  document.documentElement.dataset.theme =
    preferredTheme || (systemTheme.matches ? "dark" : "light");
}
applyTheme();
