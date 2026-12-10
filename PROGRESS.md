# Wave Post v1 progress

Milestones (SPEC.md is the contract):

- [x] (1) ui scaffold: package.json, host/types.ts, lib protocol/event/pow/labels modules
- [x] (1b) ui entry: index.html, main.ts, vite.config.ts, tsconfig.json, vitest.config.ts (build: index.html + app.js + index.css)
- [x] (2) tests: 61 vitest tests (spam, rss/atom/json/opml, badge verify, pow, labels/IP privacy, keys, graphemes, event verify, feeds)
- [x] (3) screens + styles: rail/center/right/footer, composer, first-run, settings, network, rss, modals (matches docs/mockup.png)
- [x] (4) web host + build + screenshot (docs/ui-screenshot.png: consent screen over the shell, relays by host name, no IPs). Root package.json runs ui typecheck/build/test plus cargo check when src-tauri exists.
- [ ] (5) src-tauri (Tauri 2 Linux)
- [ ] (6) .github/workflows/ci.yml

Next worker: start at the first unchecked box. `git log --oneline` shows what landed.

From milestone 5 on, Wave Expert (Claude) builds the rest in GitHub Actions: xBuildyTeam/wave-expert workflow "Wave Post build".
