// Before first paint: main set nativeTheme.themeSource from Settings, so the media query is the saved theme.
// Afterwards the listener follows Settings → Appearance and OS theme changes.
const media = matchMedia('(prefers-color-scheme: dark)')
document.documentElement.classList.toggle('dark', media.matches)
media.addEventListener('change', (e) =>
  document.documentElement.classList.toggle('dark', e.matches)
)
