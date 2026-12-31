import { batch } from './batch2.mjs'
import {snapshot,inspect,originalFiles,builtins} from './source.mjs'

const first='animal-tower-stack ball-laser-bounce balloon-pop-frenzy beach-soccer-pro blossom-garden-sim bottle-fill-puzzle bug-sprint-2d bus-queue-sort cargo-train-puzzle classic-sudoku-pro color-jump-arcade draw-maze-puzzle'.split(' ')
const hold=new Set('archero-bow-legend backpack-hero blumgi-rocket bullet-bros cut-the-rope-mini dreadhead-parkour drive-mad fire-water-duo flip-bros happy-glass-draw merge-plants-zombies mr-bullet plants-vs-zombies sand-tetris tetris-blast-boom tetris-classic-pro tetris-desktop-pro totoro-magic-tale zuma-marble-blast'.split(' '))

export function remaining(repo){
  const used=new Set([...first,...batch.keys(),...batch3.keys()])
  const selected=new Map(), skipped=[]
  for(const [id,raw] of snapshot(repo,'020b931b7f74a6dec20cd546a1f70a322748a5ca').games){
    if(used.has(id)||builtins.has(id)) continue
    const info=inspect(id,originalFiles(id,raw))
    const reasons=[...info.reasons]
    if(info.licenses.join()!=='MIT') reasons.push('license-review')
    if(!info.localCandidate) reasons.push('not-local')
    if(hold.has(id)) reasons.push('rights-review')
    if(reasons.length) skipped.push({id,reasons})
    else selected.set(id,info.game.genre)
  }
  return {selected,skipped,prefix:'game-templates/v1/batch4/'}
}

const third = {
  puzzle: 'arrow-shift bistro-match-pop bubble-ball-pop button-cut-200 candy-blocks chill-puzzle-300 cubic-sheep-match cute-critter-match3 daily-match-pop farm-match-harvest hammer-screw-jam kitty-block-jam knit-yarn-unravel mahjong-chill-sort mahjong-pairs memory-journey-card orb-pop-match3 paper-maze-klotski piggy-escape-jam pill-syringe-sort tile-stack water-pour-bottles wooden-puzzle-pack zen-tile-triple',
  casual: 'barehand-fish-catch catch-piggy chubby-bird-gym cyber-wooden-fish eagle-eye-spotter find-the-cow grab-a-baozi kitty-fishing-bay paper-cut-master sunny-flower-dance',
  simulation: 'diva-hair-salon five-star-clinic grandma-bay-tycoon life-restart-sim livestream-tycoon',
  arcade: 'endless-roll-ball fragile-glass-dash music-rhythm-beat stay-in-the-bowl',
  sports: 'air-hockey-2pg ping-pong-2pg pool-2pg',
  board: 'idiom-chain-pro idiom-tile-link poetry-flower-chain',
}
const batch3 = new Map(Object.entries(third).flatMap(([genre,list])=>list.split(' ').map(id=>[id,genre])))
export function selection(args) {
  const flags=args.filter(arg=>arg.startsWith('--batch'))
  if(!flags.length) return {prefix:'game-templates/v1/'}
  if(flags.length===1&&flags[0]==='--batch4') return remaining(args[2])
  const selected=new Map([['--batch2',batch],['--batch3',batch3]]).get(flags[0])
  if(!selected || flags.length!==1) throw Error('invalid batch')
  return {selected,prefix:`game-templates/v1/${flags[0].slice(2)}/`}
}
