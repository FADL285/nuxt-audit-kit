/** The page's style and script. They are inlined, so the page is one file that needs no network. */

export const STYLE = `
:root{color-scheme:light dark;--page:#f6f6f7;--card:#fff;--ink:#191919;--soft:#5c5c5c;--line:#dcdcde;--grid:#e7e7e7;--data:#257de0;--warm:#ececee;--confirm:#eaf2fc;--pass:#006c10;--warn:#fbb315;--fail:#c22b2c;--stripe:#e4e4e8;--focus:#1b64be}
@media(prefers-color-scheme:dark){:root{--page:#0f0f10;--card:#191919;--ink:#efefef;--soft:#a6a6a6;--line:#38383a;--grid:#303030;--data:#338ced;--warm:#262628;--confirm:#18263a;--pass:#53c556;--fail:#dc3c3d;--stripe:#2b2b2f;--focus:#6aabf1}}
*{box-sizing:border-box;min-width:0}
body{margin:0;background:var(--page);color:var(--ink);font:16px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;overflow-wrap:anywhere}
main{max-width:1120px;margin:auto;padding:32px 16px 64px}
h1{font-size:clamp(28px,5vw,42px);line-height:1.1;margin:12px 0 8px}
h2{font-size:24px;line-height:1.2;margin:0}
h3{font-size:18px;margin:32px 0 4px}
h4{font-size:15px;margin:0 0 8px}
p,ul{margin:0 0 12px;max-width:75ch}
ul{padding-left:20px}
li{margin-bottom:6px}
a{color:inherit;text-underline-offset:3px}
:focus-visible{outline:3px solid var(--focus);outline-offset:2px}
.soft{color:var(--soft)}
.badge{display:inline-flex;gap:8px;align-items:center;padding:3px 12px;border:2px solid;border-radius:6px;font-weight:700;font-size:15px;white-space:nowrap}
.badge.pass{border-color:var(--pass);color:var(--pass)}
.badge.warn{border-color:var(--warn);background:var(--warn);color:#191919}
.badge.fail{border-color:var(--fail);background:var(--fail);color:#fff}
.badge.invalid{border:2px dashed var(--ink);background:var(--card)}
.checks{list-style:none;padding:0;display:grid;gap:8px;margin-top:20px}
.checks li{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center;margin:0}
.check{background:var(--card);border:1px solid var(--line);border-radius:10px;margin-top:28px;overflow:hidden}
.top{padding:20px 24px;border-bottom:1px solid var(--line)}
.top div{display:flex;flex-wrap:wrap;gap:8px 14px;align-items:center;margin-bottom:10px}
.top p{margin:0}
.check.invalid{border:2px dashed var(--soft)}
.check.invalid .top{background:repeating-linear-gradient(135deg,var(--stripe) 0 10px,transparent 10px 20px)}
.check.invalid .top p{background:var(--card);padding:6px 10px;border-radius:6px;width:fit-content}
.body{padding:4px 24px 24px}
.charts{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,400px),1fr));gap:28px 32px;margin:16px 0}
figure{margin:0}
figcaption{font-size:14px;color:var(--soft)}
.chart{display:grid;grid-template-columns:78px minmax(0,1fr)}
svg{width:100%;display:block;overflow:visible}
svg text{font-size:12px;fill:var(--soft);font-variant-numeric:tabular-nums}
.band rect{fill:none}
.band.warm-up rect{fill:var(--warm)}
.band.confirmation rect{fill:var(--confirm)}
.grid{stroke:var(--grid)}
.limit line{stroke:var(--soft);stroke-width:1.5;stroke-dasharray:6 4}
.data{stroke:var(--data);stroke-width:2;stroke-linecap:round}
circle{fill:var(--data);stroke:var(--card);stroke-width:1}
circle.warm-up{fill:var(--card);stroke:var(--data);stroke-width:1.5}
svg text.missing{font-size:18px;font-weight:700;fill:var(--ink)}
.hit{fill:transparent}
.hit.on{fill:var(--ink);fill-opacity:.12}
.readout{grid-column:2;font-size:14px;margin:0 0 6px;min-height:22px}
details{margin:12px 0}
summary{cursor:pointer;font-weight:600;padding:6px 0;width:fit-content}
.scroll{overflow-x:auto}
table{border-collapse:collapse;font-size:14px;font-variant-numeric:tabular-nums;overflow-wrap:normal}
th,td{padding:5px 14px 5px 0;border-bottom:1px solid var(--line);text-align:right;white-space:nowrap}
th:first-child,td:first-child,.text{text-align:left}
pre{background:var(--card);border:1px solid var(--line);border-radius:8px;padding:14px;white-space:pre-wrap;font:13px/1.5 ui-monospace,Menlo,Consolas,monospace;max-height:360px;overflow:auto}
code{font:14px ui-monospace,Menlo,Consolas,monospace}
button{font:inherit;font-weight:600;padding:9px 18px;min-height:44px;border:0;border-radius:8px;background:var(--ink);color:var(--page);cursor:pointer}
.last{margin-top:40px}
dl{display:grid;grid-template-columns:max-content minmax(0,1fr);gap:4px 20px;margin:12px 0}
dt{color:var(--soft)}
dd{margin:0}
@media(max-width:520px){.top,.body{padding-left:16px;padding-right:16px}.chart{grid-template-columns:62px minmax(0,1fr)}svg text{font-size:11px}.band.warm-up text{transform:translateY(14px)}dl{grid-template-columns:1fr;gap:0}dd{margin-bottom:8px}}
`

export const SCRIPT = `
for (const plot of document.querySelectorAll('.plot')) {
  const hits = [...plot.querySelectorAll('.hit')]
  const readout = plot.parentElement.querySelector('.readout')
  let current = -1
  const show = (index) => {
    hits[current]?.classList.remove('on')
    current = index
    hits[current]?.classList.add('on')
    if (hits[current]) readout.textContent = hits[current].dataset.says
  }
  hits.forEach((hit, index) => hit.addEventListener('pointerenter', () => show(index)))
  plot.addEventListener('keydown', (event) => {
    const to = {
      ArrowLeft: Math.max(current - 1, 0),
      ArrowRight: Math.min(current + 1, hits.length - 1),
      Home: 0,
      End: hits.length - 1,
    }[event.key]
    if (to === undefined) return
    event.preventDefault()
    show(to)
  })
}
const text = document.querySelector('#agent-text')
const status = document.querySelector('#copy-status')
document.querySelector('#copy').addEventListener('click', async () => {
  let copied = false
  try {
    await navigator.clipboard.writeText(text.textContent)
    copied = true
  } catch {
    getSelection().selectAllChildren(text)
    copied = document.execCommand('copy')
  }
  status.textContent = copied ? 'Copied.' : 'The browser refused. Select the text and copy it.'
})
`
