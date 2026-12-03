import test from 'node:test'
import assert from 'node:assert/strict'
import { gradeCarrier } from './carrier-opportunities.js'

test('a defensive opportunity requires an actionable difference at the best available return', () => {
  const run = {points:0,conceded:0,distanceHome:2,ownFlagHome:false}
  const stop = {...run,ownFlagHome:true}
  const grade = (outcomes, i=0) => gradeCarrier(outcomes.map(outcome=>({outcome})),i)
  assert.equal(grade([run,stop],1).taken,true)
  assert.equal(grade([run,stop]).taken,false)
  assert.equal(grade([stop,stop]).opportunity,false)
  assert.equal(grade([run,{...stop,distanceHome:3}]).opportunity,false)
  assert.equal(grade([run,{...stop,conceded:1}]).opportunity,false)
  assert.equal(grade([run,stop].map(o=>({...o,distanceHome:null}))).opportunity,false)
  assert.equal(grade([run,stop].map(o=>({...o,points:1,distanceHome:null})),1).taken,true)
  assert.equal(grade([run,stop,{...run,points:1,distanceHome:null}]).opportunity,false)
})
