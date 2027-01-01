# Files

```text
index.html performance.html decentralization.html octranomics.html
octrifier.html circle-viewer.html
server.py                       # reference backend (every /api/* endpoint)
deploy/octra-dashboard.service  # systemd unit running server.py
docs/schemas.md                 # every JSON payload, field by field
docs/design-notes.md            # layout rationale, scoring detail, measurements
static/
  base.css header.css hero.css shared.css   # tokens, topbar, hero, shared rules
  style.css performance.css decentralization.css octranomics.css
  circle-viewer.css octrifier.css           # page-only rules
  common.js script.js                       # shared helpers, node page logic
  anim.js                                   # FLIP rows, tweened numbers, chart morphs
  circle_public_prelude.js                  # wallet client's bridge prelude (BSD-3-Clause)
  octrifier/                                # app.js, processor.mjs, GIF encode/decode
```

Every page links the same `header.css` and `hero.css`, so topbars and heroes are
pixel-identical; page-only rules live in that page's stylesheet, linked last.
There is no inline `<style>`.

`anim.js` layers over all pages without touching page code: it wraps the render
functions, snapshots the DOM and animates the difference — FLIP rows, tweened
numbers, bar widths, SVG morphs. It honours `prefers-reduced-motion`. Query
parameters only: `?anim=0` turns it off, `?demo=1` jitters the payload.
