import { readFile } from 'node:fs/promises';
import path from 'node:path';

// Match a mechanic, not a genre. The order within a family is the preferred
// starter order; the signed catalog remains authoritative for availability.
const mechanics = [
  [/拼块|摆放方块|放置方块|整[行列]消除|消行|polyomino|block placement/i, ['block-gem-clear','block-blast-master']],
  [/三消|交换.{0,6}消除|match[ -]?(?:3|three)/i, ['cute-critter-match3','gem-voyage-match3']],
  [/消灭星星|pop ?star/i, ['star-pop-together','candy-blocks']],
  [/方块消除|消除方块|相邻同色|同色方块|点消|same[ -]?game|same[ -]colou?r (?:blocks|groups)|tap.{0,12}clusters/i, ['candy-blocks','star-pop-together','pixel-block-clear']],
  [/数独|sudoku/i, ['classic-sudoku-pro']],
  [/五子棋|gomoku/i, ['gomoku-ai-pro']],
  [/象棋残局/, ['xiangqi-endgame-pro']],
  [/中国象棋|xiangqi|chinese chess/i, ['chinese-chess-solo']],
  [/打砖块|brick[ -]?breaker/i, ['arkanoid-blocks']],
  [/水排序|倒水分类|water sort/i, ['water-sort-puzzle','water-pour-bottles']],
  [/赛车|漂移竞速|car racing|drift racing/i, ['drift-speed-circuit']],
  [/推箱子|sokoban/i, ['classic-sokoban-box']],
  [/连连看|tile connect/i, ['joy-tile-connect']],
  [/打地鼠|whack.a.mole/i, ['whack-a-mole-2d']],
  [/扫雷|minesweeper/i, ['minesweeper']],
];
const blankRequest = /不(?:使用|用|要|套用).{0,3}模板|从零开始|空白工程|from scratch|without (?:a )?template/i;
const words = s => s.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [];

export function rankStarters(query, entries) {
  const q = query.toLowerCase().trim();
  if (!q || blankRequest.test(q)) return [];
  const families = mechanics.filter(([pattern]) => pattern.test(q));
  const preferred = families.flatMap(([, ids]) => ids);
  const tokens = [...new Set(words(q).filter(w => !['the','make','game','with','and','for','create','play','puzzle','arcade'].includes(w)))];
  const ranked = [];
  for (const entry of entries) {
    const title = entry.title.toLowerCase();
    const index = preferred.indexOf(entry.id);
    const exact = q === entry.id || q === title;
    const name = words(`${entry.id} ${title}`);
    const description = words(entry.description ?? '');
    const hits = tokens.filter(w => name.includes(w)).length;
    const details = tokens.filter(w => description.includes(w)).length;
    const score = exact ? 200 : index >= 0 ? 100 - index : Math.min(80, hits * 8 + details);
    if (score) ranked.push({entry,score,auto:exact || (index >= 0 && families.length === 1) ||
      (!families.length && hits >= 2 && hits === tokens.length)});
  }
  return ranked.sort((a,b) => b.score - a.score || a.entry.id.localeCompare(b.entry.id));
}

export function createStarterPicker(moduleRoot, templateCache) {
  async function catalog() {
    const manifest = JSON.parse(await readFile(path.join(moduleRoot,'templates','manifest.json'),'utf8'));
    const local = manifest.templates.map(({id,title,orientation,description})=>({id,title,orientation,description,genre:'arcade'}));
    try {
      const cache = templateCache();
      const cloud = await cache?.catalog() ?? [];
      return {cache,entries:[...local,...cloud.filter(t=>!local.some(l=>l.id===t.id))]};
    } catch { return {entries:local, unavailable:true}; }
  }
  return {
    async search(query,limit=5) {
      if (typeof query !== 'string' || !query.trim() || query.length>200 || !Number.isInteger(limit) || limit<1 || limit>20) throw Error('无效的模板查询');
      const {entries}=await catalog();
      return rankStarters(query,entries).slice(0,limit).map(({entry:{id,title,description,genre,orientation,version}})=>
        ({id,title,description,genre,orientation,version}));
    },
    async pick({brief,templateId,version}) {
      if (version!==undefined && (!templateId || templateId==='blank')) throw Error('模板版本无效');
      if (templateId==='blank' || (!templateId && blankRequest.test(brief))) return {};
      const {cache,entries,unavailable}=await catalog();
      const best=templateId ? null : rankStarters(brief,entries)[0];
      const entry=templateId ? entries.find(t=>t.id===templateId && t.version===version) : best?.auto ? best.entry : undefined;
      if (!entry) {
        if (templateId && !unavailable) throw Error('模板或版本不匹配，请重新搜索');
        return {fallbackReason:unavailable?'catalog-unavailable':'no-close-match'};
      }
      if (!entry.version) return {templateId:entry.id};
      try {
        const verified=await cache.resolve(entry.id,entry.version);
        if (verified.entry.sha256!==entry.sha256) throw Error('模板摘要变更');
        return {templateId:entry.id,verifiedTemplate:{entry:verified.entry,files:Array.from(verified.files,([name,data])=>({name,data}))}};
      } catch { return {fallbackReason:'verified-pack-unavailable'}; }
    },
  };
}
