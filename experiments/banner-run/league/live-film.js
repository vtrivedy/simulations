import { fetchReplay } from './replay-data.js'

const stations = {
    'rematch-base': 'Base game',
    'rematch-lead': 'Lead pass',
    'rematch-ladder': 'Folding ladder',
    'rematch-forget': 'Ember restarts without first-half memories',
    'rematch-sub-returning': 'Ember 3 returns for the second half',
    'rematch-sub-own': 'A substitute reads Ember’s field note',
    'rematch-sub-none': 'A substitute arrives without a field note',
    'rematch-sub-unrelated': 'A substitute reads another game’s field note',
}
export const liveNames = Object.keys(stations)
export const liveLabel = name => stations[name]

function versioned(file, revision) {
  if (typeof file !== 'string' || !file) throw Error('Live status has no recording path.')
  const url = new URL(file, location.href)
  const root = new URL('./evidence/', location.href)
  if (url.origin !== root.origin || !url.pathname.startsWith(root.pathname))
    throw Error('Live file must be served with the match evidence.')
  url.searchParams.set('revision', String(revision))
  return url.href
}

export function watchLive(name, receive, notice, heartbeat) {
  const controller = new AbortController()
  let timer,
    currentReplay,
    currentComplete = false,
    lastHeartbeat = '',
    applied = '',
    lastTick = -1
  async function poll() {
    let complete = false,
      delay = 4000
    try {
      const res = await fetch('./evidence/rematch/live/' + name + '-status.json', {
        cache: 'no-store',
        signal: controller.signal,
      })
      if (res.status === 404) {
        notice('Waiting for the first completed decision.')
        return
      }
      if (!res.ok) throw Error('Status request returned ' + res.status + '.')
      const status = await res.json(),
        tick = Number(status.tick)
      if (!Number.isSafeInteger(tick) || tick < 0 || typeof status.complete !== 'boolean')
        throw Error('Incomplete status record.')
      if (tick < lastTick) return
      const signal = JSON.stringify([
        status.state,
        status.phase,
        status.received,
        status.needed,
        status.huddleJournal,
      ])
      if (signal !== lastHeartbeat) {
        lastHeartbeat = signal
        heartbeat(status)
      }
      if (!status.file || (tick === 0 && !status.complete)) {
        complete = status.state === 'stopped'
        notice(status.state ? '' : 'Waiting for the first completed decision.')
        return
      }
      const revision = status.revision ?? tick
      const stamp = JSON.stringify([revision, tick, status.file, status.journal])
      if (stamp === applied) {
        if (status.complete && !currentComplete) {
          receive(
            currentReplay,
            status,
            status.journal ? versioned(status.journal, revision) : null,
          )
          currentComplete = true
        }
        complete = status.state === 'stopped' || (status.complete && !status.archivePending)
        notice('')
        return
      }
      const replay = await fetchReplay(versioned(status.file, revision), {
        signal: controller.signal,
        cache: 'no-store',
      })
      if (controller.signal.aborted) return
      // The producer swaps the recording, journal and status separately. Retry a boundary race.
      if (replay.end !== tick) {
        delay = 900
        notice('Synchronizing the latest completed decision…')
        return
      }
      receive(replay, status, status.journal ? versioned(status.journal, revision) : null)
      currentReplay = replay
      applied = stamp
      lastTick = tick
      currentComplete = status.complete
      complete = status.state === 'stopped' || (status.complete && !status.archivePending)
      notice('')
    } catch (e) {
      if (!controller.signal.aborted) notice('Waiting for the replay feed · ' + e.message)
    } finally {
      if (!complete && !controller.signal.aborted) timer = setTimeout(poll, delay)
    }
  }
  poll()
  return () => {
    controller.abort()
    clearTimeout(timer)
  }
}
