// Count possible meeting places in saved observations, without changing any orders.
import { readFileSync } from 'node:fs'
import { basename } from 'node:path'
import { gunzipSync } from 'node:zlib'

const cell = ({ x, z }) => x + ',' + z
const distance = (a, b) => Math.abs(a.x - b.x) + Math.abs(a.z - b.z)

function survey(turns) {
  const counts = { carrierDecisions: 0, handoff: 0, visibleReceiver: 0, lead: 0, leadOnly: 0, contestedLead: 0 }
  for (const { observations } of turns) {
    const active = observations.filter(o => !o.self.wait)
    const occupied = new Set(active.map(o => cell(o.self)))
    const destinations = new Map(active.map(o => [
      o.id, new Set(o.options.filter(c => c.op === 'go').map(cell)),
    ]))
    for (const carrier of active.filter(o => o.self.carrying !== null)) {
      counts.carrierDecisions++
      const handoff = carrier.options.some(c => c.op === 'pass')
      if (handoff) counts.handoff++
      const home = { x: carrier.home[0], z: carrier.home[1] }
      const inRange = carrier.tiles.filter(tile => {
        const d = distance(tile, carrier.self)
        return d >= 2 && d <= 4 && tile.kind !== 'void'
      })
      const visible = new Set(inRange.map(cell))
      if (carrier.players.some(p => p.team === carrier.team && p.carrying === null && visible.has(cell(p)))) {
        counts.visibleReceiver++
      }
      const allies = active.filter(o => o.team === carrier.team && o.self.carrying === null)
      const rivals = active.filter(o => o.team !== carrier.team)
      const meetings = inRange.filter(tile => {
        const key = cell(tile)
        return !occupied.has(key) && distance(tile, home) < distance(carrier.self, home)
          && allies.some(o => destinations.get(o.id).has(key))
      })
      if (!meetings.length) continue
      counts.lead++
      if (!handoff) counts.leadOnly++
      if (meetings.some(tile => rivals.some(o => destinations.get(o.id).has(cell(tile))))) counts.contestedLead++
    }
  }
  return counts
}

const files = process.argv.slice(2)
if (!files.length) throw Error('Pass one or more complete match.json.gz recordings')
for (const path of files) {
  const { turns } = JSON.parse(gunzipSync(readFileSync(path)))
  console.log(JSON.stringify({ match: basename(path), ...survey(turns) }))
}
