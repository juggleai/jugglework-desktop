export const genres = {
  puzzle: 'block-gem-clear blossom-bloom-match car-unblock-rush escape-parking-jam fruit-link-match gem-voyage-match3 goods-sort-master hexa-clear-puzzle joy-tile-connect mahjong-slide-pairs merge-to-ten number-link-2248 number-stack-drop ocean-fish-match one-stroke-dots pipe-twist-flow pixel-block-clear ring-stack-match ring-unlock-puzzle water-sort-puzzle yarn-sort-color',
  arcade: 'classic-hit-brick deluxe-arcade-pinball journey-brick-breaker king-brick-breaker pinball-rush space-pinball-neon thumb-pinball-pop whack-a-mole-2d',
  simulation: 'dream-kitchen-chef happy-village-life kitty-snack-shop master-chef-bistro sheep-farm-tycoon',
  sports: 'dual-hand-soccer hoop-dunk-master soccer-blitz-2d super-athlete-sprint',
  platformer: 'cliff-escape-jump color-up-hop corgi-dash-run happy-chick-jump sheep-run-dash snow-dash-runner tofu-princess-jump',
  board: 'chinese-chess-solo gomoku-ai-pro xiangqi-endgame-pro classic-sokoban-box',
  racing: 'drift-speed-circuit',
}
export const batch = new Map(Object.entries(genres).flatMap(([genre, names])=>names.split(' ').map(id=>[id,genre])))
