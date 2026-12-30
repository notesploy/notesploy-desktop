// The web app's own colours for the pages the shell draws itself (data: pages and small windows),
// kept in one place so they cannot drift apart. Every such page sets class="dark" on <html>.

export const PAGE_THEME = `
  html { color-scheme: light; --bg: #fbfaff; --card: #ffffff; --fg: #17121f; --muted: #5b536a; --line: #d5cbe4; --field-line: #8a8199; --accent: #623cad; --accent-fg: #ffffff; --accent-hover: #533196; --hover: #eee8fb; --bad: #b42318; }
  html.dark { color-scheme: dark; --bg: #141019; --card: #231b2d; --fg: #f3edf9; --muted: #c5b8d2; --line: #423450; --field-line: #85749a; --accent: #b79af5; --accent-fg: #17121f; --accent-hover: #c8b1f8; --hover: #342747; --bad: #fda29b; }
`;

export const PAGE_FONT =
  "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
