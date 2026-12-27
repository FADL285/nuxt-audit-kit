import { createHash } from 'node:crypto'
import type { CheckSummary, RunFile, SummaryFile } from '../results/files.js'
import type { Result } from '../results/result.js'
import { fixesFor, HEADLINES, MEANINGS, suggestionsFor } from './advice.js'
import { agentText } from './agent-text.js'
import { SCRIPT, STYLE } from './assets.js'
import { chart, PHASES } from './chart.js'
import { hostLimit, hostsOf } from './hosts.js'
import { Html, html } from './html.js'
import { metricFormat } from './metrics.js'
import { isNoisyLeak, type ReportWalk, walksOf, windowsOf } from './walks.js'

const ICONS: Record<Result, string> = { pass: '✓', warn: '!', fail: '✕', invalid: '?' }

/** The whole page. `folder` is where the run files are, for the paths it shows. */
export function reportPage(folder: string, run: RunFile, summary: SummaryFile): string {
  // Only this exact style and script may run, and nothing may be loaded.
  const policy = `default-src 'none'; style-src '${hash(STYLE)}'; script-src '${hash(SCRIPT)}'; base-uri 'none'; form-action 'none'`
  return html`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<meta name="viewport" content="width=device-width">
<title>${summary.app}: ${summary.result}</title>
<style>${new Html(STYLE)}</style>
</head>
<body>
<main>
<header>
${badge(summary.result)}
<h1>${summary.app}: ${HEADLINES[summary.result]}</h1>
<p class="soft">Measured ${when(run.startedAt)} with <code>${run.command}</code></p>
${
  summary.checks.length > 1 &&
  html`<ul class="checks">${summary.checks.map(
    ({ name, result }, i) => html`<li>${badge(result)} <a href="#check-${i}">${name}</a></li>`,
  )}</ul>`
}
</header>
${summary.checks.map((check, i) => checkSection(check, i, run))}
<section class="last">
<h2>For your agent</h2>
<p>Paste this to start an investigation.</p>
<p><button type="button" id="copy">Copy the text</button> <span id="copy-status" role="status"></span></p>
<pre id="agent-text" tabindex="0">${agentText(folder, run, summary)}</pre>
</section>
<section class="last">
<h2>About this run</h2>
<dl>
<dt>Target</dt><dd>${'url' in run.config.target ? run.config.target.url : run.config.target.output}</dd>
<dt>Config</dt><dd>${run.configFile}</dd>
<dt>Files</dt><dd><a href="summary.json">summary.json</a>, <a href="run.json">run.json</a></dd>
<dt>Versions</dt><dd>Kit ${run.versions.kit}, Node ${run.versions.node}</dd>
<dt>Machine</dt><dd>${run.machine.platform} ${run.machine.arch}, ${run.machine.cores} cores, ${Math.round(run.machine.memoryBytes / 1024 ** 3)} GiB of memory</dd>
</dl>
</section>
</main>
<script>${new Html(SCRIPT)}</script>
</body>
</html>
`.markup
}

function checkSection(check: CheckSummary, index: number, run: RunFile): Html {
  const hosts = hostsOf(check)
  const fixes = fixesFor(check)
  const suggestions = suggestionsFor(check)
  const limits = [...check.limits, hostLimit(check)]
  return html`
<section class="check ${check.result}" id="check-${index}" aria-labelledby="name-${index}">
<div class="top"><div>${badge(check.result)}<h2 id="name-${index}">${check.name}</h2></div>
<p>${MEANINGS[check.result]}</p></div>
<div class="body">
<h3>Why</h3>
${list(check.reasons)}
${
  fixes.length > 0 &&
  html`<h3>${check.result === 'invalid' ? 'What to fix before running again' : 'To measure more next time'}</h3>${list(fixes)}
<p>Then run <code>nuxt-audit-kit ${check.name} ${quoted(run.configFile)}</code></p>`
}
${
  suggestions.length > 0 &&
  html`<h3>What to look at first</h3>
<p class="soft">These are possibilities, not proven causes.</p>${list(suggestions)}`
}
${walksOf(check).map((walk) => walkSection(walk))}
${
  hosts.blocked.length > 0 &&
  html`<h3>Blocked hosts</h3><p>The app tried to reach these, and the kit stopped it. Parts of the app may have behaved differently.</p>${list(hosts.blocked)}`
}
${
  hosts.used.length > 0 &&
  html`<h3>Remote hosts used</h3><p>Their answers can change, so a repeat run may differ.</p>${list(hosts.used)}`
}
${limits.length > 0 && html`<h3>What this check can't see</h3>${list(limits)}`}
<p class="soft">Took ${duration(check.durationMs)}.</p>
</div>
</section>`
}

function walkSection({ title, about, readings, judgement, skipped }: ReportWalk): Html {
  const metrics = [...new Set(readings.flatMap(({ values }) => Object.keys(values)))]
  const windows = windowsOf(judgement)
  return html`<h3>${title}${judgement?.result && html` ${badge(judgement.result)}`}</h3>
${about && html`<p class="soft">${about}</p>`}
${
  // A walk that broke has no metrics, and a chart explains its own.
  judgement && Object.keys(judgement.metrics).length === 0 && html`<p>${judgement.reason}</p>`
}
${skipped && html`<p>${skipped}</p>`}
${
  metrics.length > 0 &&
  html`<div class="charts">${metrics.map((metric) => {
    const format = metricFormat(metric)
    const judged = Object.entries(judgement?.metrics ?? {}).find(([name]) => name === metric)?.[1]
    return html`<figure><h4>${format.label}</h4>
${chart(`${format.label}, ${title.toLowerCase()}`, readings, metric, format, judged)}
${judged && html`<figcaption>${judged.reason}${isNoisyLeak(metric, judged) && ' The readings are noisy, but both windows grew by more than the noise can explain.'}</figcaption>`}</figure>`
  })}</div>
<p class="soft">Warm-up rounds aren't judged. Memory counts as growing when both the change across a window and its trend are above the threshold, which is higher for noisy readings. The scales don't start at zero.</p>
${windows.length > 0 && html`<details><summary>Numbers behind the result</summary>${windowTable(title, windows)}</details>`}
<details><summary>All readings</summary>${readingTable(title, readings, metrics)}</details>`
}`
}

function windowTable(title: string, windows: ReturnType<typeof windowsOf>): Html {
  return html`<div class="scroll" role="region" tabindex="0" aria-label="${title}: numbers behind the result"><table>
<thead><tr><th scope="col">Metric</th><th scope="col" class="text">Rounds</th><th scope="col">Growth</th><th scope="col">Trend</th><th scope="col">Threshold</th><th scope="col">Noise</th><th scope="col" class="text">Reading</th></tr></thead>
<tbody>${windows.map(({ metric, phase, window }) => {
    const { label, format } = metricFormat(metric)
    return html`<tr><th scope="row">${label}</th><td class="text">${PHASES[phase]}</td><td>${format(window.growth)}</td><td>${format(window.rise)}</td><td>${format(window.threshold)}</td><td>${format(window.noise)}</td><td class="text">${window.shape}</td></tr>`
  })}</tbody></table></div>`
}

function readingTable(title: string, readings: ReportWalk['readings'], metrics: string[]): Html {
  return html`<div class="scroll" role="region" tabindex="0" aria-label="${title}: all readings"><table>
<thead><tr><th scope="col">Round</th><th scope="col" class="text">Part</th>${metrics.map((metric) => html`<th scope="col">${metricFormat(metric).label}</th>`)}</tr></thead>
<tbody>${readings.map(
    ({ round, phase, values }) =>
      html`<tr><th scope="row">${round}</th><td class="text">${PHASES[phase]}</td>${metrics.map(
        (metric) => {
          const value = values[metric] ?? null
          return html`<td>${value === null ? 'missing' : metricFormat(metric).format(value)}</td>`
        },
      )}</tr>`,
  )}</tbody></table></div>`
}

function badge(result: Result): Html {
  return html`<span class="badge ${result}"><span aria-hidden="true">${ICONS[result]}</span>${result}</span>`
}

function list(items: readonly string[]): Html {
  return html`<ul>${items.map((item) => html`<li>${item}</li>`)}</ul>`
}

/** Safe to paste into a shell. */
function quoted(path: string): string {
  return /^[\w@%+=:,./-]+$/.test(path) ? path : `'${path.replaceAll("'", "'\\''")}'`
}

/** Says UTC, because the page can be opened on another machine. */
function when(iso: string): string {
  return iso.replace('T', ' ').replace(/:\d\d\.\d+Z$/, ' UTC')
}

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`
}

function hash(content: string): string {
  return `sha256-${createHash('sha256').update(content).digest('base64')}`
}
