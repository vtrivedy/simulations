import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { resolve, join, basename } from 'node:path'
import { sample, compare } from './hud-probe.js'
const [source, outPath, evidence] = process.argv.slice(2)
if (!source || !outPath)
  throw Error('Use: hud-route-trial.js primary-summary.json run-directory [evidence.json]')
const primary = JSON.parse(readFileSync(resolve(source), 'utf8')),
  out = resolve(outPath)
mkdirSync(out, { recursive: true })
assert.equal(primary.design.seed, 113)
const design = {
  ...primary.design,
  comparison:
    'Follow-up on intermediate waypoint choices after the carrier correctly identified both planks in its note. Add exact local paths and movement times to all admitted go destinations, with no ranking. Reuse earlier stock and coordinate-only measurements from the declared four opening positions.',
  baselineRun: primary.run,
}
writeFileSync(join(out, 'design.json'), JSON.stringify(design, null, 2) + '\n')
const cases = design.cases,
  rows = []
for (let i = 0; i < cases.length; i += 2) {
  const outcomes = await Promise.allSettled(
    cases.slice(i, i + 2).map((c) => sample(out, c, true, true)),
  )
  const bad = outcomes.find((o) => o.status === 'rejected')
  if (bad) throw bad.reason
  rows.push(...outcomes.map((o) => o.value))
  writeFileSync(join(out, 'completed-cases.json'), JSON.stringify(rows, null, 2) + '\n')
}
const stock = primary.rows.filter((r) => !r.hud)
const score = compare([...stock, ...rows])
const report = {
  run: basename(out),
  design,
  result: {
    stock: score.stock,
    coordinates: primary.result.chart,
    coordinatesWithRoutes: score.chart,
  },
  rows,
}
const text = JSON.stringify(report, null, 2) + '\n'
writeFileSync(join(out, 'summary.json'), text)
if (evidence) writeFileSync(resolve(evidence), text)
console.log(JSON.stringify(report.result))
