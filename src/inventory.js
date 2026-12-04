'use strict';

const { randomUUID } = require('node:crypto');
const {
  data, items, GameError, positiveInteger, safeAdd, safeMultiply, MINUTE, stats, clampVitals,
  addItem, removeItem, findItem, parseItemCount, requirePlayer, spend, playerRank
} = require('./rules');
const { matchInventory } = require('./input');
const { getMerchantOffers } = require('./merchant-stock');
const { recordJourney } = require('./journey');
const { formatNumber, heading, section, joinSections } = require('./output');

const SLOT_NAMES = { weapon: '法器', armor: '防具', technique: '主功法', skill: '神通' };
const SLOT_ALIASES = {
  法器: 'weapon', 武器: 'weapon', 防具: 'armor', 护具: 'armor', 防具装备: 'armor',
  功法: 'technique', 主功法: 'technique', 神通: 'skill'
};
const PILL_EFFECTS = new Set(['hp', 'all', 'level_up_rate', 'level_up_big', 'atk_buff', 'level_up']);
const MARKET_HELP = '坊市上架 物品名/ID 整批总价 [数量]（默认1件，最低10000灵石，每人最多10单）；坊市查询 [全部] [页码]（支持发“下一页”“上一页”翻页）；坊市购买 挂单编号/名称/物品ID；坊市下架 挂单编号。整批购买；道友寄售扣10%税，仙商货款直接支付商家，货物售完不补。仙商法器、防具须达到对应境界才能购买。';
const MARKET_PAGE_SIZE = 6;
// 普通丹方的完整主药、性平药引与辅药，不按药材境界隐藏。
const BASIC_RECIPE_HERBS = new Set(['3900', '3901', '3001', '3002', '3037', '3038', '3073', '3074']);
const DISMANTLE_HELP = '装备分解 名称/ID [数量]：先预览，再发送“确认分解”或“取消分解”。仅分解背包中的法器、防具；已装备须先卸下，挂牌物品须先下架。返还同类同阶仙商最低单价的20%，确认后不可恢复；预览5分钟内有效。';
const DISMANTLE_PRICES = new Map();
for (const offer of getMerchantOffers()) {
  const item = items.get(offer.itemId);
  if (item.kind !== 'weapon' && item.kind !== 'armor') continue;
  const key = `${item.kind}:${item.rank}`;
  const price = offer.price / offer.count;
  DISMANTLE_PRICES.set(key, Math.min(DISMANTLE_PRICES.get(key) ?? Infinity, price));
}


function checkStock(player, item, count) {
  if ((player.inventory[item.id] ?? 0) < count) throw new GameError(`背包中的${item.name}不足，需要${count}件。`);
}

function dismantleGain(player, item, count) {
  if (item.kind !== 'weapon' && item.kind !== 'armor') throw new GameError('只能分解法器或防具；丹药、秘籍、药材与丹炉不能分解。');
  if (player.equipment[item.kind] === item.id) throw new GameError(`${item.name}正在装备，请先发送“卸下 ${item.id}”。`);
  checkStock(player, item, count);
  const price = DISMANTLE_PRICES.get(`${item.kind}:${item.rank}`);
  if (price === undefined) throw new Error(`装备缺少分解定价：${item.id}`);
  const gain = safeMultiply(Math.floor(price / 5), count, '分解返还');
  return gain;
}

function handleDismantle(ctx, action, input) {
  const { player, now } = ctx;
  if (action === '确认分解' || action === '取消分解') {
    const pending = player.pendingDismantle;
    if (!pending || (input && input !== pending.id)) throw new GameError('分解预览已失效，请重新发送“装备分解 名称/ID [数量]”。');
    const item = items.get(pending.itemId);
    if (action === '取消分解') {
      player.pendingDismantle = null;
      ctx.choices = [{ label: '装备分解', command: '装备分解' }, { label: '背包', command: '我的背包' }];
      return `已取消分解${item.name}×${pending.count}，未扣除装备或返还灵石。`;
    }
    if (now >= pending.expiresAt) throw new GameError('分解预览已超过5分钟，请重新预览后确认。');
    dismantleGain(player, item, pending.count);
    const money = safeAdd(player.money, pending.moneyGain, '灵石');
    removeItem(player, item.id, pending.count);
    player.money = money;
    player.pendingDismantle = null;
    const message = `已分解${item.name}×${pending.count}，返还${pending.moneyGain}灵石，余额${money}。装备已销毁，无法恢复。`;
    recordJourney(player, 'dismantle', now, { itemId: item.id, itemName: item.name, count: pending.count, moneyGain: pending.moneyGain, message });
    ctx.choices = [{ label: '继续分解', command: '装备分解' }, { label: '背包', command: '我的背包' }];
    return message;
  }
  if (!input) {
    const rows = [];
    ctx.choices = [];
    for (const [id, count] of Object.entries(player.inventory)) {
      const item = items.get(id);
      if ((item.kind !== 'weapon' && item.kind !== 'armor') || player.equipment[item.kind] === id) continue;
      const gain = dismantleGain(player, item, 1);
      rows.push(`${item.name} [${id}] ×${count} · 每件返还${gain}灵石`);
      ctx.choices.push({ label: `分解${item.name}`, command: `装备分解 ${id} 1` });
    }
    ctx.choices.push({ label: '背包', command: '我的背包' });
    return `可分解装备\n${rows.length ? rows.join('\n') : '暂无未装备的法器或防具。'}\n${DISMANTLE_HELP}`;
  }
  const { item, count } = parseUse(input);
  const moneyGain = dismantleGain(player, item, count);
  safeAdd(player.money, moneyGain, '灵石');
  const pending = { id: randomUUID(), itemId: item.id, count, moneyGain, expiresAt: now + 5 * MINUTE };
  player.pendingDismantle = pending;
  ctx.choices = [{ label: '确认分解', command: `确认分解 ${pending.id}` }, { label: '取消分解', command: `取消分解 ${pending.id}` }];
  return `分解预览：${item.name} [${item.id}] ×${count}\n返还${moneyGain}灵石；确认后装备永久销毁。尚未扣除装备或返还灵石。\n5分钟内发送“确认分解”执行，或“取消分解”放弃。`;
}

function checkIncoming(player, item, count) {
  safeAdd(player.inventory[item.id] ?? 0, count, '物品数量');
}

// 完整ID优先；连写数量只接受物品名，避免把110110等数字猜成ID+数量。
function cleanItemToken(raw) {
  let value = raw.trim();
  const bracketed = value.match(/^\[(\d+)\](?:\s+(.*))?$/u);
  if (bracketed) value = bracketed[2] ? `${bracketed[1]} ${bracketed[2]}` : bracketed[1];
  else if (/^(?:#|编号\s*)\d+(?:\s|$)/u.test(value)) value = value.replace(/^(?:#|编号\s*)/u, '');
  value = value.replace(/\s*[×xX]\s*(\d+)$/u, ' $1');
  return value.trim();
}

function parseUse(input) {
  const value = cleanItemToken(input);
  if (items.has(value) || [...items.values()].some(item => item.name === value)) {
    return parseItemCount(value);
  }
  if (/\s/u.test(value)) return parseItemCount(value);
  const candidates = [...items.values()].filter(item => value.startsWith(item.name));
  candidates.sort((a, b) => b.name.length - a.name.length);
  for (const item of candidates) {
    const suffix = value.slice(item.name.length);
    if (/^\d+$/u.test(suffix)) return { item, count: positiveInteger(suffix, '数量') };
  }
  return parseItemCount(value);
}

function percent(value) {
  return Number((value * 100).toFixed(2));
}

function pillInfo(item, player) {
  const rank = Number(item.rank);
  const boundary = item['境界'] ?? item.level;
  switch (item.buff_type) {
    case 'level_up':
      return '不能普通服用；发送“渡厄突破”消耗1颗，突破失败不损失修为。无额外丹药境界前置。';
    case 'level_up_rate':
      return `每颗增加下一次突破判定阈值${item.buff}个百分点；可批量服用。要求丹药rank≥玩家rank且差≤18（丹药rank ${rank}，玩家rank ${playerRank(player)}）。`;
    case 'level_up_big':
      return `每颗增加下一次突破判定阈值${item.buff}个百分点；每次1颗，终身最多${item.all_num}颗。仅限${boundary}，必须rank相等（${rank}）。已服${player.pillTotals[item.id] ?? 0}颗。`;
    case 'hp': {
      const coefficient = Number(((0.016 * playerRank(player) + 0.104) * item.buff).toFixed(2));
      return `仅恢复气血，不恢复真元；每颗按round((0.016×玩家rank+0.104)×${item.buff},2)×最大气血计算，当前为${percent(coefficient)}%。可批量服用；要求丹药rank≥玩家rank（${boundary}起）。`;
    }
    case 'all':
      return `每次1颗，气血和真元恢复至当前功法计算的上限；要求丹药rank≥玩家rank（${boundary}起）。`;
    case 'atk_buff':
      return `每颗永久增加基础攻击${item.buff}点，再统一计算功法和武器加成。可批量服用；要求丹药rank≥玩家rank（${boundary}起）。`;
    default:
      return '该丹药没有本次可用的服药效果。';
  }
}

function pillSummary(item, player) {
  switch (item.buff_type) {
    case 'level_up': return '渡厄突破时消耗1颗，失败保护修为';
    case 'level_up_rate': return `下次突破阈值+${item.buff}个百分点/颗`;
    case 'level_up_big': return `下次突破阈值+${item.buff}个百分点；仅限${item['境界'] ?? item.level}，终身${item.all_num}颗`;
    case 'hp': {
      const coefficient = Number(((0.016 * playerRank(player) + 0.104) * item.buff).toFixed(2));
      return `恢复最大气血的${percent(coefficient)}%/颗，不回真元`;
    }
    case 'all': return '气血、真元全恢复，每次1颗';
    case 'atk_buff': return `永久基础攻击+${item.buff}/颗`;
    default: return '暂无可用服药效果';
  }
}

function bagDescription(item, player) {
  if (item.kind === 'pill') {
    const action = item.buff_type === 'level_up' ? '渡厄突破' : PILL_EFFECTS.has(item.buff_type) ? `使用 ${item.id}` : `物品信息 ${item.id}`;
    return `${pillSummary(item, player)}；${action}`;
  }
  if (item.kind === 'weapon') return `攻击+${percent(item.atk_buff)}%，会心阈值${Math.floor(item.crit_buff * 100)}；使用 ${item.id}（不消耗）`;
  if (item.kind === 'armor') return `减伤${percent(item.def_buff)}%；使用 ${item.id}（不消耗）`;
  if (item.kind === 'technique') return `气血+${percent(item.hpbuff)}%、真元+${percent(item.mpbuff)}%、攻击+${percent(item.atkbuff)}%、修炼+${percent(item.ratebuff)}%；使用 ${item.id}（学习1本；替换需明确选择）`;
  if (item.kind === 'skill') return `${skillEffect(item)}；使用 ${item.id}（学习1本；替换需明确选择）`;
  if (item.kind === 'herb') return item.level;
  if (item.kind === 'furnace') return `每炉额外产出${item.buff}枚，可重复使用；炼丹（不消耗炉具）`;
  return `暂无可用消耗效果，不能“使用”；物品信息 ${item.id}`;
}

function skillEffect(item) {
  let effect;
  switch (item.skill_type) {
    case 1:
      effect = `连击各段倍率：${item.atkvalue.join('、')}；休息${item.turncost}回合`;
      break;
    case 2:
      effect = `持续伤害：每回合${item.atkvalue}×攻击，持续${item.turncost}回合`;
      break;
    case 3:
      effect = `${item.bufftype === 1 ? '攻击增益' : '减伤增益'}：${percent(item.buffvalue)}%，持续${item.turncost}回合`;
      break;
    case 4:
      effect = `封印${item.turncost}回合；命中判定randint(0,100)≤${item.success}`;
      break;
    default:
      throw new Error(`未知神通类型：${item.id}`);
  }
  return effect;
}

function skillInfo(item) {
  const effect = skillEffect(item);
  return `${effect}；气血消耗为当前气血的${percent(item.hpcost)}%，真元消耗为修为的${percent(item.mpcost)}%；释放判定randint(0,100)≤${item.rate}。`;
}

function itemInfo(item, player) {
  const header = `${item.name} [${item.id}] · ${SLOT_NAMES[item.kind] ?? item.type ?? '物品'}`;
  let effect;
  if (item.kind === 'pill') effect = pillInfo(item, player);
  else if (item.kind === 'technique') {
    effect = `最大气血+${percent(item.hpbuff)}%，最大真元+${percent(item.mpbuff)}%，攻击加成+${percent(item.atkbuff)}%，修炼效率+${percent(item.ratebuff)}%。`;
  } else if (item.kind === 'skill') effect = skillInfo(item);
  else if (item.kind === 'weapon') {
    const crit = Math.min(101, Math.floor(item.crit_buff * 100) + 1) / 101 * 100;
    effect = `攻击加成+${percent(item.atk_buff)}%；会心判定randint(0,100)≤${Math.floor(item.crit_buff * 100)}，实际${crit.toFixed(2)}%。`;
  } else if (item.kind === 'armor') effect = `减伤率${percent(item.def_buff)}%。`;
  else if (item.kind === 'herb') effect = `药材；主药属性${item['主药'].type}/${item['主药'].power}，药引冷热${item['药引'].h_a_c.type * item['药引'].h_a_c.power}，辅药属性${item['辅药'].type}/${item['辅药'].power}。用于“炼丹”与“配方”。`;
  else if (item.kind === 'furnace') effect = `${item.desc}；炼丹额外产出${item.buff}枚。`;
  else effect = `${item.desc ?? '特殊物品'}\n本次秘境和悬赏不消耗此物品；不能用“使用”服用或装备。`;
  return `${header}${item.kind !== 'pill' && item.level ? ` · ${item.level}` : ''}\n${effect}`;
}

function equip(player, item, count) {
  if (item.kind !== 'weapon' && item.kind !== 'armor') throw new GameError('装备只接受法器或防具；功法和神通请发送“功法修炼 物品名/ID”。');
  if (count !== 1) throw new GameError('一次只能装备1件，装备不会消耗背包物品。');
  checkStock(player, item, 1);
  const previous = player.equipment[item.kind];
  if (previous === item.id) throw new GameError(`${item.name}已经装备。`);
  player.equipment[item.kind] = item.id;
  return `已装备${SLOT_NAMES[item.kind]}：${item.name}。${previous ? `原装备${items.get(previous).name}已自动卸下。` : ''}装备保留在背包，不消耗。`;
}

function learn(player, item, count) {
  if (item.kind !== 'technique' && item.kind !== 'skill') throw new GameError('功法修炼只接受主功法或神通。');
  if (count !== 1) throw new GameError('功法或神通每次学习1本。');
  checkStock(player, item, 1);
  const previous = player.equipment[item.kind];
  if (previous === item.id) throw new GameError(`已学会${item.name}，不能重复学习。`);
  removeItem(player, item.id, 1);
  player.equipment[item.kind] = item.id;
  clampVitals(player);
  return `已学会${SLOT_NAMES[item.kind]}：${item.name}，消耗1本。${previous ? `替换${items.get(previous).name}，旧技能不返还。` : ''}\n${itemInfo(item, player)}`;
}

function marketItemEffect(item, player) {
  if (item.kind === 'pill') return pillSummary(item, player);
  if (item.kind === 'weapon') return `攻击+${percent(item.atk_buff)}%，会心+${Math.floor(item.crit_buff * 100)}%`;
  if (item.kind === 'armor') return `减伤${percent(item.def_buff)}%`;
  if (item.kind === 'technique') return `气血+${percent(item.hpbuff)}%、真元+${percent(item.mpbuff)}%、攻击+${percent(item.atkbuff)}%、修炼+${percent(item.ratebuff)}%`;
  if (item.kind === 'skill') return skillEffect(item);
  if (item.kind === 'herb') return '炼丹药材';
  if (item.kind === 'furnace') return `每炉额外产出${item.buff}枚，可重复使用`;
  return item.desc ?? '修仙用品';
}

function shopItemCondition(item) {
  if (item.buff_type === 'level_up') return '无境界限制 · 渡厄突破用';
  if (item.buff_type === 'level_up_big') return `仅限${item['境界'] ?? item.level}`;
  return `${item['境界'] ?? item.level}起可用`;
}

function itemActionChoices(player, item) {
  const choices = [];
  const owned = (player.inventory[item.id] ?? 0) > 0;
  if (owned) {
    if (item.kind === 'weapon' || item.kind === 'armor') {
      if (player.equipment[item.kind] === item.id) {
        choices.push({ label: `卸下${item.name}`, command: `卸下 ${item.id}` });
      } else {
        choices.push({ label: `装备${item.name}`, command: `装备 ${item.id}` });
        choices.push({ label: '分解预览', command: `装备分解 ${item.id} 1` });
      }
    } else if (item.kind === 'pill') {
      if (item.buff_type === 'level_up') choices.push({ label: '渡厄突破', command: '渡厄突破' });
      else if (PILL_EFFECTS.has(item.buff_type)) choices.push({ label: `服用${item.name}`, command: `使用 ${item.id} 1` });
    } else if (item.kind === 'technique' || item.kind === 'skill') {
      if (player.equipment[item.kind] === item.id) {
        choices.push({ label: `卸下${item.name}`, command: `卸下 ${item.id}` });
      } else if (!player.equipment[item.kind]) {
        choices.push({ label: `学习${item.name}`, command: `使用 ${item.id}` });
      } else {
        choices.push({ label: `替换学习`, command: `功法修炼 ${item.id}` });
      }
    }
  }
  choices.push({ label: '背包', command: '我的背包' });
  return choices;
}

function useBook(ctx, item, count) {
  const { player } = ctx;
  if (count !== 1) throw new GameError('功法或神通每次学习1本。');
  checkStock(player, item, 1);
  const previous = player.equipment[item.kind];
  if (!previous || previous === item.id) return learn(player, item, count);
  ctx.choices = [
    { label: `确认学习${item.name}`, command: `功法修炼 ${item.id}` },
    { label: '背包', command: '我的背包' }
  ];
  return `${itemInfo(item, player)}\n当前${SLOT_NAMES[item.kind]}为${items.get(previous).name}。学习${item.name}将消耗1本，并替换当前${SLOT_NAMES[item.kind]}，旧技能不返还。尚未学习或扣除书籍；确定替换请点击按钮或发送“功法修炼 ${item.id}”。`;
}

function usePill(player, item, count) {
  if (item.buff_type === 'level_up') throw new GameError('渡厄丹不能普通服用，请发送“渡厄突破”，突破时消耗1颗以保护修为。');
  if (!PILL_EFFECTS.has(item.buff_type)) throw new GameError('此丹药没有本次可用的服药效果。');
  checkStock(player, item, count);
  const rank = Number(item.rank);
  const userRank = playerRank(player);
  if (item.buff_type === 'level_up_big') {
    if (rank !== userRank) throw new GameError(`${item.name}仅限${item['境界'] ?? item.level}服用，丹药与玩家rank必须相等。`);
    if (count !== 1) throw new GameError(`${item.name}每次只能服用1颗。`);
    if ((player.pillTotals[item.id] ?? 0) >= item.all_num) throw new GameError(`${item.name}已达到终身${item.all_num}颗的耐药上限。`);
  } else {
    if (rank < userRank) throw new GameError(`${item.name}至少需要${item['境界'] ?? item.level}，当前境界不足。`);
    if (item.buff_type === 'level_up_rate' && rank - userRank > 18) throw new GameError(`${item.name}已不适合当前境界，丹药rank与玩家rank之差不能超过18。`);
    if (item.buff_type === 'all' && count !== 1) throw new GameError('全恢复丹药每次只服用1颗。');
  }
  const dailyUses = safeAdd(player.daily.pillUses[item.id] ?? 0, count, '每日服药计数');
  const totalUses = safeAdd(player.pillTotals[item.id] ?? 0, count, '累计服药计数');
  let message;
  let hp = player.hp;
  let mp = player.mp;
  let pillBonus = player.pillBonus;
  let attackBonus = player.attackBonus;
  switch (item.buff_type) {
    case 'hp': {
      const { maxHp } = stats(player);
      if (hp >= maxHp) throw new GameError('气血已满；此丹药只恢复气血，不能恢复真元。');
      const coefficient = Number(((0.016 * userRank + 0.104) * item.buff).toFixed(2));
      hp = Math.min(maxHp, hp + Math.floor(coefficient * maxHp * count));
      message = `气血恢复${hp - player.hp}点（${hp}/${maxHp}），真元不变。`;
      break;
    }
    case 'all': {
      const { maxHp, maxMp } = stats(player);
      if (hp >= maxHp && mp >= maxMp) throw new GameError('气血和真元已满，无须服药。');
      hp = maxHp;
      mp = maxMp;
      message = `气血和真元已恢复至${maxHp}/${maxMp}。`;
      break;
    }
    case 'level_up_rate':
    case 'level_up_big':
      pillBonus = safeAdd(pillBonus, item.buff * count, '丹药突破增益');
      message = `下一次突破判定阈值增加${item.buff * count}个百分点。`;
      break;
    case 'atk_buff':
      attackBonus = safeAdd(attackBonus, item.buff * count, '永久攻击增益');
      message = `基础攻击永久增加${item.buff * count}点（再计算装备、功法加成）。`;
      break;
  }
  removeItem(player, item.id, count);
  player.hp = hp;
  player.mp = mp;
  player.pillBonus = pillBonus;
  player.attackBonus = attackBonus;
  player.daily.pillUses[item.id] = dailyUses;
  player.pillTotals[item.id] = totalUses;
  return `服用${item.name}×${count}，${message}今日已服此丹${dailyUses}颗。`;
}

function shopItems() {
  return [...items.values()].filter(item => item.kind === 'pill' &&
    Object.hasOwn(data.pills[item.id], 'price') && Number.isSafeInteger(item.price) && item.price > 0 &&
    data.pills[item.id].status === 1 && PILL_EFFECTS.has(item.buff_type));
}

function seedMerchantMarket(world, now) {
  if (world.merchantMarketSeeded) return;
  const offers = getMerchantOffers();
  const highestId = world.market.reduce((highest, listing) => Math.max(highest, listing.id), 0);
  const firstId = Math.max(world.nextListingId, safeAdd(highestId, 1, '坊市编号'));
  const nextId = safeAdd(firstId, offers.length, '坊市编号');
  const listings = offers.map((offer, index) => ({
    id: firstId + index, source: 'merchant', merchantKey: offer.key,
    sellerId: null, sellerName: offer.sellerName, itemId: offer.itemId,
    count: offer.count, price: offer.price, flavour: offer.flavour, createdAt: now
  }));
  world.market.push(...listings);
  world.nextListingId = nextId;
  world.merchantMarketSeeded = true;
}

function merchantEquipmentAllowed(player, item) {
  return !['weapon', 'armor'].includes(item.kind) || Number(item.rank) >= playerRank(player);
}

function relevantMarketListings(world, player) {
  const rank = playerRank(player);
  const nearest = new Map();
  for (const item of items.values()) {
    if (!['herb', 'weapon', 'armor'].includes(item.kind) || Number(item.rank) < rank) continue;
    nearest.set(item.kind, Math.min(nearest.get(item.kind) ?? Infinity, Number(item.rank)));
  }
  const players = [];
  const categories = new Map(['herb', 'pill', 'weapon', 'armor', 'supply', 'furnace'].map(kind => [kind, []]));
  for (const listing of world.market) {
    if (listing.source !== 'merchant') {
      players.push(listing);
      continue;
    }
    const item = items.get(listing.itemId);
    const itemRank = Number(item.rank);
    const relevant = item.kind === 'herb' ? itemRank === nearest.get('herb') || BASIC_RECIPE_HERBS.has(item.id)
      : item.kind === 'pill' ? item.buff_type === 'level_up' || itemRank >= rank && itemRank <= rank + 3
        : ['weapon', 'armor'].includes(item.kind) ? itemRank === nearest.get(item.kind) : true;
    if (relevant) categories.get(item.kind).push(listing);
  }
  // 各类交错陈列，入门药材、丹药、装备和用品不用翻遍同一商家的全部货物。
  const merchants = [];
  let index = 0;
  while ([...categories.values()].some(rows => index < rows.length)) {
    for (const rows of categories.values()) if (rows[index]) merchants.push(rows[index]);
    index++;
  }
  return [...players, ...merchants];
}

function queryMarket(ctx, input) {
  const match = input.trim().match(/^(?:(全部)\s*)?(\d+)?$/u);
  if (!match) throw new GameError('格式：坊市查询 [全部] [页码]，例如“坊市查询 全部 2”。');
  const all = Boolean(match[1]);
  const page = match[2] ? positiveInteger(match[2], '页码') : 1;
  seedMerchantMarket(ctx.world, ctx.now);
  const listings = all ? ctx.world.market : relevantMarketListings(ctx.world, ctx.player);
  const pages = Math.max(1, Math.ceil(listings.length / MARKET_PAGE_SIZE));
  if (page > pages) throw new GameError(`坊市当前共${pages}页，请重新查询。`);
  const visible = listings.slice((page - 1) * MARKET_PAGE_SIZE, page * MARKET_PAGE_SIZE);
  if (ctx.lastViews) ctx.lastViews.set(`${ctx.groupId}:${ctx.userId}`, { kind: 'market', all, page, pages });
  ctx.choices = [];
  const rows = visible.map(listing => {
    const item = items.get(listing.itemId);
    const merchant = listing.source === 'merchant';
    const allowed = !merchant || merchantEquipmentAllowed(ctx.player, item);
    const owner = !merchant && listing.sellerId === ctx.userId;
    if (owner) ctx.choices.push({ label: `下架${item.name}`, command: `坊市下架 ${listing.id}` });
    else if (allowed) ctx.choices.push({ label: `购${item.name}×${listing.count}·${listing.price}灵石`, command: `坊市购买 ${listing.id}` });
    const seller = `${merchant ? '仙商' : '道友寄售'}·${listing.sellerName}${owner ? '（我的挂单）' : ''}`;
    const effect = marketItemEffect(item, ctx.player);
    return `${listing.id}. ${item.name} [${item.id}] ×${listing.count} · 整批${listing.price}灵石 · ${seller}\n  效果：${effect} · ${item.level ?? item['境界'] ?? '坊市用品'}${allowed ? '' : '（境界未至，暂不可购）'}${merchant ? `；${listing.flavour}` : ''}`;
  });
  const command = targetPage => `坊市查询 ${all ? '全部 ' : ''}${targetPage}`;
  if (page > 1) ctx.choices.push({ label: '上一页', command: command(page - 1) });
  if (page < pages) ctx.choices.push({ label: '下一页', command: command(page + 1) });
  ctx.choices.push({ label: all ? '适境货物' : '查看全部货物', command: all ? '坊市查询' : '坊市查询 全部' });
  return `本群坊市·${all ? '全部货物' : '适境货物与普通配方药引'}（${page}/${pages}页，共${listings.length}单）\n💰 灵石余额：${formatNumber(ctx.player.money)}\n${rows.length ? rows.join('\n') : '暂无挂单。'}\n${MARKET_HELP}`;
}

function resolveMarketBuyIndex(ctx, rawInput) {
  const { world, userId } = ctx;
  let token = rawInput.trim().replace(/^(?:#|编号\s*)/u, '').trim();
  const bracketed = token.match(/^\[(\d+)\](?:\s+1)?$/u);
  if (bracketed) token = bracketed[1];
  else if (/\s+1$/u.test(token)) {
    const stripped = token.replace(/\s+1$/u, '').trim();
    if (/^\d+$/u.test(stripped) || [...items.values()].some(item => item.name === stripped)) token = stripped;
  }
  if (!token) throw new GameError('格式：坊市购买 挂单编号（也支持物品名称或物品ID）。');
  if (/^\d+$/u.test(token)) {
    const id = positiveInteger(token, '坊市编号');
    const exactIndex = world.market.findIndex(listing => listing.id === id);
    if (exactIndex >= 0) return { index: exactIndex };
    if (items.has(token)) {
      const item = items.get(token);
      const matches = world.market.filter(listing => listing.itemId === item.id && (listing.source === 'merchant' || listing.sellerId !== userId));
      if (matches.length === 1) return { index: world.market.indexOf(matches[0]) };
      if (matches.length > 1) return { disambiguate: { item, matches } };
      throw new GameError(`坊市当前没有“${item.name}” [${item.id}] 在售，请发送“坊市查询”查看。`);
    }
    throw new GameError('没有这个坊市编号，请发送“坊市查询”。');
  }
  const item = findItem(token);
  const matches = world.market.filter(listing => listing.itemId === item.id && (listing.source === 'merchant' || listing.sellerId !== userId));
  if (matches.length === 1) return { index: world.market.indexOf(matches[0]) };
  if (matches.length > 1) return { disambiguate: { item, matches } };
  throw new GameError(`坊市当前没有“${item.name}”在售，请发送“坊市查询”查看。`);
}

function handleMarket(ctx, action, input) {
  const { player, world, store, groupId, userId, now } = ctx;
  if (action === '查询' || !action) return queryMarket(ctx, input);
  if (action === '上架') {
    const match = input.trim().match(/^(\S+)\s+(\d+)(?:\s+(\d+))?$/u);
    if (!match) throw new GameError(MARKET_HELP);
    const item = findItem(cleanItemToken(match[1]));
    const price = positiveInteger(match[2], '整批总价');
    const count = match[3] ? positiveInteger(match[3], '数量') : 1;
    if (price < 10000) throw new GameError('坊市整批总价最低10000灵石。');
    if (world.market.filter(listing => listing.sellerId === userId).length >= 10) throw new GameError('每人最多同时上架10单，请先下架或等待售出。');
    checkStock(player, item, count);
    const equipped = (item.kind === 'weapon' || item.kind === 'armor') && player.equipment[item.kind] === item.id;
    if (equipped && player.inventory[item.id] - count < 1) throw new GameError('正在装备的物品须保留1件；只能寄售多余数量，或先卸下。');
    const id = world.nextListingId;
    const nextId = safeAdd(id, 1, '坊市编号');
    removeItem(player, item.id, count);
    world.market.push({ id, sellerId: userId, sellerName: player.name, itemId: item.id, count, price, createdAt: now });
    world.nextListingId = nextId;
    return `坊市上架成功，编号${id}：${item.name}×${count}，整批总价${price}灵石；售出税金${Math.floor(price / 10)}灵石。`;
  }
  if (action === '下架') {
    const cleaned = input.trim().replace(/^(?:#|编号\s*)/u, '');
    const id = positiveInteger(cleaned, '坊市编号');
    const index = world.market.findIndex(listing => listing.id === id);
    if (index < 0) throw new GameError('没有这个坊市编号，请发送“坊市查询”。');
    const listing = world.market[index];
    const item = items.get(listing.itemId);
    if (listing.source === 'merchant') throw new GameError('仙商货物不能由道友下架。');
    if (listing.sellerId !== userId) throw new GameError('只能下架自己的挂单。');
    checkIncoming(player, item, listing.count);
    addItem(player, item.id, listing.count);
    world.market.splice(index, 1);
    return `已下架编号${id}，${item.name}×${listing.count}返还背包。`;
  }
  const resolved = resolveMarketBuyIndex(ctx, input);
  if (resolved.disambiguate) {
    const { item, matches } = resolved.disambiguate;
    ctx.choices = matches.slice(0, 8).map(listing => ({
      label: `#${listing.id}·×${listing.count}·${listing.price}灵石`,
      command: `坊市购买 ${listing.id}`
    }));
    ctx.choices.push({ label: '坊市查询', command: '坊市查询' });
    const rows = matches.map(listing => {
      const seller = `${listing.source === 'merchant' ? '仙商' : '道友寄售'}·${listing.sellerName}`;
      return `编号${listing.id}：${item.name} [${item.id}] ×${listing.count} · 整批${listing.price}灵石 · ${seller}`;
    });
    return `坊市中有多单「${item.name}」，请点击按钮或发送“坊市购买 挂单编号”购买对应整批：\n${rows.join('\n')}`;
  }
  const index = resolved.index;
  const listing = world.market[index];
  const id = listing.id;
  const item = items.get(listing.itemId);
  if (listing.source === 'merchant') {
    if (!merchantEquipmentAllowed(player, item)) throw new GameError(`${item.name}须达到${item.level}才能向仙商购买。`);
    checkIncoming(player, item, listing.count);
    spend(player, listing.price);
    addItem(player, item.id, listing.count);
    world.market.splice(index, 1);
    ctx.choices = [{ label: '继续逛坊市', command: '坊市查询' }, { label: '我的背包', command: '我的背包' }];
    return `向仙商${listing.sellerName}购得编号${id}：${item.name}×${listing.count}，支付整批${listing.price}灵石，已收入背包。`;
  }
  if (listing.sellerId === userId) throw new GameError('不能购买自己的挂单，请使用“坊市下架 编号”。');
  const seller = store.get(groupId, listing.sellerId);
  if (!seller) throw new Error(`坊市卖家存档缺失：${listing.sellerId}`);
  checkIncoming(player, item, listing.count);
  const tax = Math.floor(listing.price / 10);
  const income = listing.price - tax;
  const sellerMoney = safeAdd(seller.money, income, '卖家灵石');
  spend(player, listing.price);
  addItem(player, item.id, listing.count);
  seller.money = sellerMoney;
  store.save(groupId, seller);
  world.market.splice(index, 1);
  return `购得编号${id}：${item.name}×${listing.count}，支付整批${listing.price}灵石；卖家获得${income}，税金${tax}。`;
}

function handleInventory(ctx) {
  const { text, player } = ctx;
  const inputMatch = matchInventory(text);
  if (!inputMatch) return null;
  if (text === '下一页' || text === '上一页') {
    requirePlayer(player);
    const view = ctx.lastViews?.get(`${ctx.groupId}:${ctx.userId}`);
    if (view?.kind === 'market') {
      const target = text === '下一页' ? view.page + 1 : view.page - 1;
      if (target < 1) throw new GameError('当前已是坊市第1页。');
      if (target > view.pages) throw new GameError(`当前已是坊市最后一页（第${view.page}/${view.pages}页）。`);
      return queryMarket(ctx, `${view.all ? '全部 ' : ''}${target}`);
    }
    throw new GameError('当前没有可翻页的列表；可发送“坊市查询”或“坊市查询 全部 2”查看坊市，按钮翻页请点最新消息上的“下一页”。');
  }
  if (/^(?:我的背包|背包|查看背包)$/u.test(text)) {
    requirePlayer(player);
    const groups = [
      ['丹药', ['pill']], ['装备', ['weapon', 'armor']], ['秘籍', ['technique', 'skill']],
      ['药材与丹炉', ['herb', 'furnace']], ['特殊物品', ['supply']]
    ];
    const inventory = Object.entries(player.inventory).filter(([, count]) => count > 0)
      .sort(([left], [right]) => Number(left) - Number(right));
    ctx.choices = inventory.map(([id]) => ({ label: items.get(id).name, command: `物品信息 ${id}` }));
    ctx.choices.push({ label: '装备分解', command: '装备分解' }, { label: '商店', command: '修仙商店' }, { label: '炼丹', command: '炼丹' }, { label: '状态', command: '我的状态' });
    const equippedSummary = ['weapon', 'armor', 'technique', 'skill']
      .map(slot => `${SLOT_NAMES[slot]}：${player.equipment[slot] ? items.get(player.equipment[slot]).name : '无'}`)
      .join(' · ');
    const sections = groups.flatMap(([name, kinds]) => {
      const rows = inventory.filter(([id]) => kinds.includes(items.get(id).kind)).map(([id, count]) => {
        const item = items.get(id);
        const equipped = (item.kind === 'weapon' || item.kind === 'armor') && player.equipment[item.kind] === id;
        return `${item.name} [${id}] ×${count}${equipped ? '（已装备1件）' : ''} · ${bagDescription(item, player)}`;
      });
      return rows.length ? [`【${name}】\n${rows.join('\n')}`] : [];
    });
    return joinSections(
      `${heading('🎒', `${player.name}的背包`)}\n💰 灵石余额：${formatNumber(player.money)}\n已装备：${equippedSummary}`,
      sections.length ? sections.join('\n') : '空空如也。',
      section('🛠️', '使用与交易', '点下方物品按钮可直接查看并服药/装备/学习/分解，无需记编号。\n支持直接发名称或ID：“使用/服用/穿戴/学习 名称或ID [数量]”、“装备 名称/ID”、“功法修炼 名称/ID”、“卸下 法器/防具/功法/神通”。\n“装备分解 名称/ID [数量]”先预览返还，再确认销毁；正在装备的物品须先卸下或保留1件。')
    );
  }
  if (text === '我的功法') {
    requirePlayer(player);
    return ['technique', 'skill'].map(slot => player.equipment[slot] ? itemInfo(items.get(player.equipment[slot]), player) : `${SLOT_NAMES[slot]}：无`).join('\n');
  }
  if (inputMatch.dismantle) {
    requirePlayer(player);
    return handleDismantle(ctx, inputMatch.dismantle[1], inputMatch.dismantle[2].trim());
  }
  const { query } = inputMatch;
  if (query) {
    requirePlayer(player);
    if (!query[1]) throw new GameError('格式：物品信息 物品名/ID，或 查询物品名。');
    const item = findItem(cleanItemToken(query[1]));
    ctx.choices = itemActionChoices(player, item);
    return itemInfo(item, player);
  }
  if (text === '商店' || text === '修仙商店') {
    requirePlayer(player);
    const stock = shopItems();
    ctx.choices = stock.map(item => ({ label: `${item.name}×1·${item.price}灵石`, command: `购买 ${item.id} 1` }));
    ctx.choices.push({ label: '背包', command: '我的背包' }, { label: '坊市', command: '坊市查询' });
    return joinSections(
      `${heading('🛒', '修仙商店 · 丹药')}\n💰 灵石余额：${formatNumber(player.money)}`,
      stock.map(item => `${item.id}. ${item.name} · 每颗${item.price}灵石\n  效果：${pillSummary(item, player)}（${shopItemCondition(item)}）`).join('\n'),
      section('🛍️', '购买与服用', '“购买 名称/ID [数量]”，例如“购买 生骨丹 2”或“购买1101 2”，也可直接点下方按钮购买。\n购买无额外境界限制；服药须满足对应境界条件。渡厄丹用于“渡厄突破”。')
    );
  }
  const { market } = inputMatch;
  if (market) {
    requirePlayer(player);
    if (market[4]) return queryMarket(ctx, `${market[3] ? '全部 ' : ''}${market[4]}`);
    return handleMarket(ctx, market[1], market[2] ?? '');
  }
  const { transfer } = inputMatch;
  if (transfer) {
    requirePlayer(player);
    const amountText = transfer[1].trim().match(/(?:^|[^\d.+-])(\d+)$/u)?.[1];
    if (!amountText) throw new GameError('格式：送灵石 @对象 正整数数量；目标由调用方传入targetId。');
    const amount = positiveInteger(amountText, '数量');
    if (!ctx.targetId) throw new GameError('请@目标修士，由调用方传入targetId；不支持按昵称转账。');
    if (ctx.targetId === ctx.userId) throw new GameError('不能给自己转账。');
    const target = ctx.store.get(ctx.groupId, ctx.targetId);
    if (!target) throw new GameError('目标尚未在本群注册修仙角色。');
    const targetMoney = safeAdd(target.money, amount, '目标灵石');
    spend(player, amount);
    target.money = targetMoney;
    ctx.store.save(ctx.groupId, target);
    return `已向${target.name}（${target.userId}）赠送${amount}灵石，当前余额${player.money}。`;
  }
  const { operation } = inputMatch;
  if (!operation) return null;
  requirePlayer(player);
  const [, rawAction, input] = operation;
  const action = (rawAction === '穿戴' || rawAction === '佩戴') ? '装备'
    : (rawAction === '服用' || rawAction === '吃' || rawAction === '学习') ? '使用'
      : rawAction;
  if (!input.trim()) throw new GameError(`格式：${action} 物品名/ID${action === '卸下' ? '（或槽名：法器/防具/功法/神通）' : ' [数量]'}`);
  if (action === '卸下') {
    const key = cleanItemToken(input);
    let slot = SLOT_ALIASES[key];
    if (!slot) {
      const item = findItem(key);
      if (!Object.hasOwn(SLOT_NAMES, item.kind)) throw new GameError('只有法器、防具、主功法和神通支持卸下。');
      slot = item.kind;
      if (player.equipment[slot] !== item.id) throw new GameError(`${item.name}未在当前槽位使用。`);
    }
    const id = player.equipment[slot];
    if (!id) throw new GameError(`${SLOT_NAMES[slot]}槽位为空。`);
    player.equipment[slot] = null;
    clampVitals(player);
    return `已卸下${items.get(id).name}。${slot === 'technique' || slot === 'skill' ? '已学习的功法/神通不会返还为书籍。' : '装备仍保留在背包。'}`;
  }
  const { item, count } = parseUse(input);
  if (action === '装备') return equip(player, item, count);
  if (action === '功法修炼') return learn(player, item, count);
  if (action === '购买') {
    if (!shopItems().some(stock => stock.id === item.id)) throw new GameError('商店不出售此物品，仅售有真实price/status的原版普通丹药。');
    const cost = item.price * count;
    if (!Number.isSafeInteger(cost)) throw new GameError('总价超出安全整数范围。');
    checkIncoming(player, item, count);
    spend(player, cost);
    addItem(player, item.id, count);
    return `购买${item.name}×${count}，花费${cost}灵石，余额${player.money}。`;
  }
  if (item.kind === 'weapon' || item.kind === 'armor') return equip(player, item, count);
  if (item.kind === 'pill') return usePill(player, item, count);
  if (item.kind === 'technique' || item.kind === 'skill') return useBook(ctx, item, count);
  throw new GameError('此物品不能服用或装备；本次秘境和悬赏不消耗藏宝图、悬赏令。');
}

module.exports = { handleInventory, pillSummary };
