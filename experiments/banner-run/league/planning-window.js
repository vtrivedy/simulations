// A jersey can read its own draft and the team's voluntary radio during a clock stoppage.
export const draftPrompt =
  'The field clock is paused before this order. Submit a tentative choice, an optional team broadcast and a private note. No movement occurs yet. Teammates may receive your broadcast before the final choice. You will get a second decision from this same position.'

export function planningObservation(observation, proposals, share) {
  const own = proposals.get(observation.id)
  if (!own) throw Error('Missing this player’s tentative order')
  const broadcasts = []
  for (const [id, proposal] of proposals) {
    if (!Number.isInteger(id) || id < 0 || id > 11 || Math.floor(id / 6) !== observation.team)
      throw Error('A planning group must belong to one team')
    if (share && id !== observation.id && proposal.message)
      broadcasts.push({ from: id, text: proposal.message })
  }
  return { ...observation, planning: {
    own: { command: own.command, message: own.message, note: own.memory.note },
    broadcasts,
  } }
}

export function finalPrompt(observation) {
  return [
    'The pitch is still at the same instant. Your tentative order has not executed.',
    'Your own tentative choice, radio and private note: ' + JSON.stringify(observation.planning.own),
    'Team broadcasts delivered during this pause: ' + JSON.stringify(observation.planning.broadcasts),
    'Choose the final order now. The field will advance with all twelve final orders together.',
  ].join('\n')
}
