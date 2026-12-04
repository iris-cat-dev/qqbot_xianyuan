'use strict';

const {
  items, GameError, MINUTE,
  requirePlayer, safeAdd, safeMultiply, spend
} = require('./rules');
const { recognizesEstate } = require('./input');
const { grantRealmLoot } = require('./loot');
const { formatNumber } = require('./output');

const HOUR = 60 * MINUTE;
const ESTATE_PRICE = 500_000;
const GARDEN_COSTS = [100_000, 200_000, 400_000, 800_000, 1_500_000, 2_500_000, 4_000_000, 6_000_000, 9_000_000];
const MINE_COSTS = [500_000, 1_000_000, 2_000_000, 4_000_000, 8_000_000, 16_000_000];
const GARDEN_INTERVAL = HOUR;
const MINE_INTERVAL = HOUR;
const MAX_ACCUMULATION_HOURS = 6;
const GARDEN_HERBS_PER_PLOT = 2;
const MINE_STONE_PER_PLOT = 20_000;
const HELP = `洞天福地：洞天福地购买（${formatNumber(ESTATE_PRICE)}灵石）、我的洞天福地、洞天福地改名 名字。\n灵田与灵矿均按每小时自动积攒一批，最多积攒${MAX_ACCUMULATION_HOURS}小时；查看“我的洞天福地”会自动收取已积攒的所有批次，也可单独发送“灵田收取”“灵矿收取”。\n灵田每块每小时产${GARDEN_HERBS_PER_PLOT}株适境药材（另加药材收取等级加成），开垦费用10万起；灵矿每块每小时产${formatNumber(MINE_STONE_PER_PLOT)}灵石，可开垦最多6块。`;

function requireEstate(player) {
  if (!player.estate) throw new GameError('尚无洞天福地，请先发送“洞天福地购买”。');
  return player.estate;
}

function readyBatches(at, now, interval) {
  return Math.min(MAX_ACCUMULATION_HOURS, Math.max(0, Math.floor((now - at) / interval)));
}

function remainingMinutes(at, now, interval) {
  const batches = readyBatches(at, now, interval);
  if (batches >= MAX_ACCUMULATION_HOURS) return 0;
  const nextAt = at + (batches + 1) * interval;
  return Math.max(1, Math.ceil((nextAt - now) / MINUTE));
}

function advanceClock(at, now, interval, batches) {
  return batches >= MAX_ACCUMULATION_HOURS ? now : at + batches * interval;
}

function gardenPerHour(player, estate) {
  return estate.gardenPlots * GARDEN_HERBS_PER_PLOT + player.alchemy.collectionLevel;
}

function harvestGarden(ctx, estate) {
  const batches = readyBatches(estate.gardenAt, ctx.now, GARDEN_INTERVAL);
  const perHour = gardenPerHour(ctx.player, estate);
  const count = safeMultiply(perHour, batches, '药材收获');
  const harvest = {};
  for (let i = 0; i < count; i++) {
    const { id } = grantRealmLoot(ctx, 'herb', 1);
    harvest[id] = (harvest[id] ?? 0) + 1;
  }
  estate.gardenAt = advanceClock(estate.gardenAt, ctx.now, GARDEN_INTERVAL, batches);
  return `灵田收取（积攒${batches}/${MAX_ACCUMULATION_HOURS}小时），收获${count}株药材：${Object.entries(harvest).map(([id, amount]) => `${items.get(id).name}×${amount}`).join('、')}。`;
}

function harvestMine(ctx, estate) {
  const batches = readyBatches(estate.mineAt, ctx.now, MINE_INTERVAL);
  const perHour = safeMultiply(estate.minePlots, MINE_STONE_PER_PLOT, '灵矿每小时产出');
  const amount = safeMultiply(perHour, batches, '灵矿收获');
  ctx.player.money = safeAdd(ctx.player.money, amount, '灵石');
  estate.mineAt = advanceClock(estate.mineAt, ctx.now, MINE_INTERVAL, batches);
  return `灵矿收取（积攒${batches}/${MAX_ACCUMULATION_HOURS}小时），收获${amount}灵石（${estate.minePlots}块×${MINE_STONE_PER_PLOT}×${batches}小时），当前钱包${ctx.player.money}。`;
}

function estateChoices(estate) {
  const choices = [
    { label: '我的洞天', command: '我的洞天福地' },
    { label: '灵田收取', command: '灵田收取' }
  ];
  if (estate.minePlots > 0) choices.push({ label: '灵矿收取', command: '灵矿收取' });
  if (estate.gardenPlots < 10) choices.push({ label: `开垦灵田`, command: '灵田开垦' });
  if (estate.minePlots < MINE_COSTS.length) choices.push({ label: `开垦灵矿`, command: '灵矿开垦' });
  choices.push({ label: '洞天帮助', command: '洞天福地帮助' }, { label: '状态', command: '我的状态' });
  return choices;
}

function normalizeEstateCommand(text) {
  if (text === '洞天福地' || text === '查看洞天福地') return '我的洞天福地';
  if (/^(?:收取灵田|收获灵田|收货灵田|收灵田)$/u.test(text)) return '灵田收取';
  if (/^(?:开垦灵田|购买灵田|扩建灵田|开发灵田)$/u.test(text)) return '灵田开垦';
  if (/^(?:收取灵矿|收获灵矿|收货灵矿|收灵矿)$/u.test(text)) return '灵矿收取';
  if (/^(?:开垦灵矿|开发灵矿|开采灵矿|购买灵矿|扩建灵矿|开发灵脉)$/u.test(text)) return '灵矿开垦';
  return text;
}

function handleEstate(ctx) {
  if (!recognizesEstate(ctx.text)) return null;
  const cmd = normalizeEstateCommand(ctx.text);
  if (cmd === '洞天福地帮助' || cmd === '灵田帮助' || cmd === '灵矿帮助') return HELP;
  requirePlayer(ctx.player);
  if (cmd === '洞天福地购买') {
    if (ctx.player.estate) throw new GameError('已经拥有洞天福地。');
    spend(ctx.player, ESTATE_PRICE);
    ctx.player.estate = { name: null, gardenPlots: 1, gardenAt: ctx.now, minePlots: 0, mineAt: ctx.now };
    ctx.choices = estateChoices(ctx.player.estate);
    return `消耗${ESTATE_PRICE}灵石购得洞天福地，初始拥有1块灵田。每小时自动积攒1批，最多积攒${MAX_ACCUMULATION_HOURS}小时；1小时后可“灵田收取”，也可继续开垦灵田和灵矿。`;
  }
  const estate = requireEstate(ctx.player);
  if (cmd === '我的洞天福地') {
    const receipts = [];
    if (readyBatches(estate.gardenAt, ctx.now, GARDEN_INTERVAL) > 0) receipts.push(harvestGarden(ctx, estate));
    if (estate.minePlots && readyBatches(estate.mineAt, ctx.now, MINE_INTERVAL) > 0) receipts.push(harvestMine(ctx, estate));
    const gardenWait = remainingMinutes(estate.gardenAt, ctx.now, GARDEN_INTERVAL);
    const mineWait = estate.minePlots ? remainingMinutes(estate.mineAt, ctx.now, MINE_INTERVAL) : null;
    const nextGardenCost = estate.gardenPlots < 10 ? `下块开垦需${formatNumber(GARDEN_COSTS[estate.gardenPlots - 1])}灵石` : '已满';
    const nextMineCost = estate.minePlots < MINE_COSTS.length ? `下块开垦需${formatNumber(MINE_COSTS[estate.minePlots])}灵石` : '已满';
    ctx.choices = estateChoices(estate);
    return `${receipts.length ? `已自动收取全部积攒产出（每小时1批，上限${MAX_ACCUMULATION_HOURS}小时）：\n${receipts.join('\n')}\n\n` : ''}${ctx.player.name}的洞天福地：${estate.name ?? '尚未命名'}\n💰 灵石余额：${formatNumber(ctx.player.money)}\n灵田：${estate.gardenPlots}/10块（每小时${gardenPerHour(ctx.player, estate)}株，最多积攒${MAX_ACCUMULATION_HOURS}小时），距下次积攒${gardenWait}分钟 · ${nextGardenCost}\n灵矿：${estate.minePlots}/6块（${estate.minePlots ? `每小时${formatNumber(estate.minePlots * MINE_STONE_PER_PLOT)}灵石，最多积攒${MAX_ACCUMULATION_HOURS}小时），距下次积攒${mineWait}分钟` : '尚未开垦）'} · ${nextMineCost}\n药材收取等级：${ctx.player.alchemy.collectionLevel}。`;
  }
  if (cmd.startsWith('洞天福地改名')) {
    const name = cmd.slice('洞天福地改名'.length).trim();
    if (!name || Array.from(name).length > 9) throw new GameError('洞天福地名字须为1～9个字符。');
    estate.name = name;
    ctx.choices = estateChoices(estate);
    return `洞天福地已改名为：${name}。`;
  }
  if (cmd === '灵田开垦') {
    if (estate.gardenPlots >= 10) throw new GameError('十块灵田已全部开垦。');
    const cost = GARDEN_COSTS[estate.gardenPlots - 1];
    spend(ctx.player, cost);
    estate.gardenPlots++;
    ctx.choices = estateChoices(estate);
    return `消耗${cost}灵石，开垦第${estate.gardenPlots}块灵田（当前每小时产出${gardenPerHour(ctx.player, estate)}株药材，最多积攒${MAX_ACCUMULATION_HOURS}小时）。`;
  }
  if (cmd === '灵田收取') {
    if (readyBatches(estate.gardenAt, ctx.now, GARDEN_INTERVAL) < 1) {
      throw new GameError(`灵田尚未满1小时，还需${remainingMinutes(estate.gardenAt, ctx.now, GARDEN_INTERVAL)}分钟积攒第一批（最多可积攒${MAX_ACCUMULATION_HOURS}小时）。`);
    }
    ctx.choices = estateChoices(estate);
    return harvestGarden(ctx, estate);
  }
  if (cmd === '灵矿开垦') {
    if (estate.minePlots >= MINE_COSTS.length) throw new GameError('六块灵矿已全部开垦。');
    const cost = MINE_COSTS[estate.minePlots];
    spend(ctx.player, cost);
    estate.minePlots++;
    if (estate.minePlots === 1) estate.mineAt = ctx.now;
    ctx.choices = estateChoices(estate);
    return `消耗${cost}灵石，开垦第${estate.minePlots}块灵矿（每小时产出${estate.minePlots * MINE_STONE_PER_PLOT}灵石，最多积攒${MAX_ACCUMULATION_HOURS}小时）；1小时后可收取。`;
  }
  if (estate.minePlots < 1) throw new GameError('尚未开垦灵矿，请先发送“灵矿开垦”。');
  if (readyBatches(estate.mineAt, ctx.now, MINE_INTERVAL) < 1) {
    throw new GameError(`灵矿尚未满1小时，还需${remainingMinutes(estate.mineAt, ctx.now, MINE_INTERVAL)}分钟积攒第一批（最多可积攒${MAX_ACCUMULATION_HOURS}小时）。`);
  }
  ctx.choices = estateChoices(estate);
  return harvestMine(ctx, estate);
}

module.exports = {
  handleEstate, ESTATE_PRICE, GARDEN_COSTS, MINE_COSTS,
  GARDEN_INTERVAL, MINE_INTERVAL, MAX_ACCUMULATION_HOURS, GARDEN_HERBS_PER_PLOT, MINE_STONE_PER_PLOT
};
