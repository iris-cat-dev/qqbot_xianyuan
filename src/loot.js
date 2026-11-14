'use strict';

const { items, playerRank, pick, addItem } = require('./rules');

// main common/item_json.py 以数值rank判断：rank越小越高阶，物品rank≥玩家rank才适用。
// 此处收紧为能用的最近真实档，不沿用秘境增幅rank或0..30随机窗口。
function grantRealmLoot(ctx, kind, count) {
  const rank = playerRank(ctx.player);
  let nearest = Infinity;
  let pool = [];
  for (const item of items.values()) {
    if (item.kind !== kind || Number(item.rank) < rank || Number(item.rank) > nearest) continue;
    if (Number(item.rank) < nearest) {
      nearest = Number(item.rank);
      pool = [];
    }
    pool.push(item);
  }
  if (!pool.length) throw new Error(`物品目录缺少${kind}的适境档：rank${rank}`);
  const item = pick(pool, ctx.random);
  addItem(ctx.player, item.id, count);
  return { id: item.id, name: item.name, kind: item.kind, rank: Number(item.rank), count };
}

function formatLoot(itemGains) {
  if (!itemGains?.length) return '';
  return `获得${itemGains.map(item => `${item.name}[${item.id}]×${item.count}（${items.get(item.id).level}）`).join('、')}，已收入背包${itemGains.some(item => item.kind === 'weapon' || item.kind === 'armor') ? '；装备需自行使用' : ''}。`;
}


module.exports = { grantRealmLoot, formatLoot };
