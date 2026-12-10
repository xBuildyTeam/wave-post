# Wave Post v1 progress

Milestones (SPEC.md is the contract):

- [x] (1) ui scaffold: package.json, host/types.ts, lib protocol/event/pow/labels modules
- [x] (1b) ui entry: index.html, main.ts, vite.config.ts, tsconfig.json, vitest.config.ts (build: index.html + app.js + index.css)
- [x] (2) tests: 61 vitest tests (spam, rss/atom/json/opml, badge verify, pow, labels/IP privacy, keys, graphemes, event verify, feeds)
- [x] (3) screens + styles: rail/center/right/footer, composer, first-run, settings, network, rss, modals (matches docs/mockup.png)
- [ ] (4) web host + build + screenshot
- [ ] (5) src-tauri (Tauri 2 Linux)
- [ ] (6) .github/workflows/ci.yml

Next worker: start at the first unchecked box. `git log --oneline` shows what landed.
