'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');
const { data, items, stats } = require('../src/rules');

function session(t) {
  const directory = mkdtempSync(join(tmpdir(), 'xiuxian-expansion-'));
  const databasePath = join(directory, 'game.sqlite');
  let now = Date.parse('2026-11-13T01:00:00Z');
  let random = 0;
  const game = createGame({ databasePath, now: () => now, random: () => random });
  const store = openStore(databasePath);
  t.after(() => { store.close(); game.close(); rmSync(directory, { recursive: true, force: true }); });
  return {
    run(text, userId = 'a', targetId, groupId = 'group') {
      return game.handleCommand({ text, userId, targetId, groupId, nickname: userId });
    },
    register(userId = 'a') { return this.run('我要修仙', userId); },
    player(userId = 'a') { return game.getPlayer('group', userId); },
    patch(change, userId = 'a') {
      const player = game.getPlayer('group', userId);
      change(player);
      store.save('group', player);
    },
    world() { return store.getWorld('group'); },
    patchWorld(change) { const world = store.getWorld('group'); change(world); store.saveWorld('group', world); },
    advanceMinutes(minutes) { now += minutes * 60_000; },
    advanceSeconds(seconds) { now += seconds * 1_000; },
    setRandom(value) { random = value; },
    parse(text, userId = 'a') { return game.parseInput({ text, userId, groupId: 'group', nickname: userId }); },
  };
}

function seedMoney(s, amount, userId = 'a') {
  s.patch(player => { player.money = amount; }, userId);
}

test('旧存档惰性补齐新增玩家和世界字段', t => {
  const s = session(t);
  s.register();
  s.patch(player => {
    for (const key of ['bank', 'estate', 'alchemy', 'sectId', 'sectPosition', 'sectContribution', 'attackPractice', 'sectTask', 'lastSectTaskRefreshAt', 'lastStealAt', 'position', 'romance']) delete player[key];
    player.daily = { date: player.daily.date, refreshes: 0, pillUses: {} };
  });
  s.patchWorld(world => { for (const key of ['sects', 'nextSectId', 'auction', 'romance', 'romancePartners']) delete world[key]; });
  const player = s.player();
  assert.equal(player.bank, null);
  assert.equal(player.position, '新手村广场');
  assert.deepEqual(player.alchemy.records, {});
  assert.equal(player.daily.dualCultivations, 0);
  assert.deepEqual(player.romance.favor, {});
  assert.deepEqual(s.world().sects, {});
  assert.equal(s.world().nextSectId, 1);
  assert.equal(s.world().romance, null);
  assert.deepEqual(s.world().romancePartners, {});
});

test('灵庄按实际小时结息，存款上限错误不会留下部分结息', t => {
  const s = session(t);
  s.register();
  seedMoney(s, 1_000_000);
  s.run('灵庄存入 500000');
  s.advanceMinutes(60);
  s.run('灵庄结算');
  assert.equal(s.player().money, 501_000);
  const before = s.player();
  s.advanceMinutes(60);
  assert.match(s.run('灵庄存入 600000').message, /最多存1000000灵石/u);
  assert.deepEqual(s.player(), before);
  s.run('灵庄会员升级');
  assert.equal(s.player().bank.level, 2);
  assert.equal(s.player().money, 302_000);
});

test('洞天生产药材与灵石，炼丹配方原子消耗并按炉具产出', t => {
  const s = session(t);
  s.register();
  seedMoney(s, 2_000_000);
  s.run('洞天福地购买');
  s.advanceMinutes(60);
  assert.match(s.run('灵田收取').message, /收获\s*2\s*株药材/u);
  s.run('灵矿开垦');
  s.advanceMinutes(60);
  assert.match(s.run('灵矿收取').message, /收获\s*20,?000\s*灵石/u);
  s.patch(player => {
    player.inventory['3001'] = 3;
    player.inventory['3002'] = 4;
    player.inventory['4003'] = 1;
  });
  const result = s.run('配方 主药恒心草3 药引红绫草1 辅药红绫草3 丹炉陨铁炉');
  assert.match(result.message, /炼成洗髓丹×1/u);
  assert.equal(s.player().inventory['2000'], 1);
  assert.equal(s.player().inventory['3001'], undefined);
  assert.equal(s.player().inventory['3002'], undefined);
  assert.equal(s.player().alchemy.exp, 10);
  const settled = s.player();
  s.run('配方 主药恒心草3 药引红绫草1 辅药红绫草3 丹炉陨铁炉');
  assert.deepEqual(s.player(), settled);
});

test('查看洞天自动领取已积攒批次（每小时1批，上限6小时），保留余数且重复查看不重复奖励', t => {
  const s = session(t);
  s.register();
  seedMoney(s, 10_000_000);
  s.run('洞天福地购买');
  const afterBuy = s.player().money;
  s.run('灵田开垦');
  assert.equal(afterBuy - s.player().money, 100_000);
  s.run('灵矿开垦');
  s.run('灵矿开垦');
  s.patch(player => { player.inventory = {}; player.alchemy.collectionLevel = 1; });
  const waiting = s.run('我的洞天福地').message;
  assert.match(waiting, /灵田：2\/10块（每小时5株，最多积攒6小时），距下次积攒60分钟/u);
  assert.match(waiting, /灵矿：2\/6块（每小时40,000灵石，最多积攒6小时），距下次积攒60分钟/u);
  const before = s.player();
  // 推进10小时：最多积攒6小时（灵田5×6=30株，灵矿40000×6=240000灵石）
  s.advanceMinutes(600);
  const receipt = s.run('我的洞天福地').message;
  const harvested = s.player();
  assert.equal(harvested.money - before.money, 240_000);
  assert.equal(Object.values(harvested.inventory).reduce((sum, count) => sum + count, 0), 30);
  assert.match(receipt, /积攒6\/6小时/u);
  assert.match(receipt, /收获\s*30\s*株药材/u);
  assert.match(receipt, /收获\s*240,?000\s*灵石/u);
  s.run('我的洞天福地');
  s.run('灵田收取');
  s.run('灵矿收取');
  assert.deepEqual(s.player(), harvested);
  // 推进150分钟（2.5小时）：收取2小时批次并保留30分钟余数
  s.advanceMinutes(150);
  const partial = s.run('我的洞天福地').message;
  assert.equal(s.player().money, harvested.money + 80_000);
  assert.equal(Object.values(s.player().inventory).reduce((sum, count) => sum + count, 0), 40);
  assert.match(partial, /积攒2\/6小时/u);
  assert.match(partial, /距下次积攒30分钟/u);
});

test('炼丹编号和丹药名沿用展示组合，与手工配方消耗、炉具产量及经验完全一致', t => {
  const s = session(t);
  s.register('a'); s.register('b');
  for (const userId of ['a', 'b']) s.patch(player => {
    player.inventory = { '3001': 30, '3002': 30, '4002': 1, '1999': 1, '10000001': 1 };
    player.alchemy.fireLevel = 1;
  }, userId);
  const inventory = s.player().inventory;
  const preview = s.run('炼丹').message;
  s.run('炼丹', 'b');
  assert.deepEqual(s.player().inventory, inventory);
  const option = s.player().alchemy.recommendations[0];
  const recipe = `配方 主药${items.get(option.mainId).name}${option.mainCount} 药引${items.get(option.catalystId).name}${option.catalystCount} 辅药${items.get(option.auxiliaryId).name}${option.auxiliaryCount} 丹炉${items.get(option.furnaceId).name}`;
  const amount = 1 + items.get(option.furnaceId).buff + 1;
  assert.ok(preview.includes(recipe));
  assert.ok(preview.includes(`1. ${items.get(option.pillId).name}×${amount}`));
  assert.ok(preview.includes('库存30→'));
  assert.ok(preview.includes(items.get(option.mainId).level));
  assert.ok(preview.includes(`物品信息 ${option.pillId}`));
  assert.equal(s.run('炼丹 1').handled, true);
  s.run(recipe, 'b');
  assert.deepEqual(s.player().inventory, s.player('b').inventory);
  assert.deepEqual(s.player().alchemy, s.player('b').alchemy);
  assert.equal(s.player().inventory[option.pillId], amount);
  assert.equal(s.player().inventory[option.furnaceId], 1);
  assert.equal(s.player().inventory['1999'], 1);
  assert.equal(s.player().inventory['10000001'], 1);
  s.run(`炼丹 ${items.get(option.pillId).name}`);
  s.run(recipe, 'b');
  assert.deepEqual(s.player().inventory, s.player('b').inventory);
  assert.deepEqual(s.player().alchemy, s.player('b').alchemy);
  assert.equal(s.player().inventory[option.pillId], amount * 2);
});

test('炼丹按钮携带已展示的完整组合，刷新推荐后不换料；缺料原子拒绝', t => {
  const s = session(t);
  s.register();
  s.patch(player => { player.inventory = { '3001': 30, '3002': 30, '4002': 1 }; player.alchemy.fireLevel = 1; });
  const shown = s.run('炼丹');
  const option = s.player().alchemy.recommendations[0];
  const choice = shown.choices[0];
  assert.ok(s.parse(choice.command));
  const consumption = new Map();
  for (const [id, count] of [[option.mainId, option.mainCount], [option.catalystId, option.catalystCount], [option.auxiliaryId, option.auxiliaryCount]]) consumption.set(id, (consumption.get(id) ?? 0) + count);
  s.patch(player => { player.alchemy.recommendations = []; });
  const before = s.player();
  s.run(choice.command);
  const after = s.player();
  for (const [id, count] of consumption) assert.equal(after.inventory[id], before.inventory[id] - count);
  assert.equal(after.inventory[option.pillId], 1 + items.get(option.furnaceId).buff + before.alchemy.fireLevel);
  assert.equal(after.inventory[option.furnaceId], before.inventory[option.furnaceId]);
  assert.equal(after.money, before.money);
  s.patch(player => { delete player.inventory[option.mainId]; });
  const missing = s.player();
  s.run(choice.command);
  assert.deepEqual(s.player(), missing);
});

test('商店按钮按真实售价购买已展示的一颗丹药，入门导航均能规范解析', t => {
  const s = session(t);
  const joined = s.register();
  for (const option of joined.choices) assert.ok(s.parse(option.command));
  for (const text of ['修仙帮助', '我的状态', '我的背包', '宗门列表']) {
    const result = s.run(text);
    for (const option of result.choices) assert.ok(s.parse(option.command));
  }
  s.patch(player => { player.money = 1_000_000; });
  const shop = s.run('修仙商店');
  const choice = shop.choices.find(option => /^购买 \d+ 1$/u.test(option.command));
  assert.ok(choice);
  assert.ok(s.parse(choice.command));
  const id = choice.command.split(' ')[1];
  const before = s.player();
  s.run(choice.command);
  assert.equal(s.player().money, before.money - items.get(id).price);
  assert.equal(s.player().inventory[id], (before.inventory[id] ?? 0) + 1);
});

test('炼丹一次列齐药材与丹炉缺口，库存变化后选编号不换料或暗用珍贵物品', t => {
  const s = session(t);
  s.register();
  s.patch(player => { player.inventory = {}; });
  let before = s.player();
  const missing = s.run('炼丹').message;
  assert.match(missing, /缺少药材/u);
  assert.match(missing, /缺少炼丹炉/u);
  assert.deepEqual(s.player(), before);
  const manualMissing = s.run('配方 主药恒心草3 药引红绫草1 辅药红绫草3 丹炉陨铁炉').message;
  assert.match(manualMissing, /恒心草需要3株/u);
  assert.match(manualMissing, /红绫草需要4株/u);
  assert.match(manualMissing, /炼丹炉陨铁炉需要1件/u);
  assert.deepEqual(s.player(), before);
  s.patch(player => { player.inventory = { '3001': 30, '3002': 30, '4003': 1 }; });
  s.run('炼丹');
  const shown = s.player().alchemy.recommendations;
  const option = shown[0];
  s.patch(player => {
    delete player.inventory[option.mainId];
    delete player.inventory[option.furnaceId];
    player.inventory['3106'] = 10;
    player.inventory['1999'] = 1;
  });
  before = s.player();
  const stale = s.run('炼丹 1').message;
  assert.ok(stale.includes(items.get(option.mainId).name));
  assert.ok(stale.includes(items.get(option.furnaceId).name));
  assert.deepEqual(s.player(), before);
  assert.deepEqual(s.player().alchemy.recommendations, shown);
});

test('受限推荐未命中仍保留真实手工丹方，不把搜索失败当作绝对无解', t => {
  const s = session(t);
  s.register();
  s.patch(player => { player.inventory = { '3001': 30, '4003': 1 }; });
  const before = s.player();
  assert.match(s.run('炼丹').message, /推荐搜索未找到/u);
  assert.deepEqual(s.player(), before);
  s.run('配方 主药恒心草3 药引恒心草1 辅药恒心草3 丹炉陨铁炉');
  assert.equal(s.player().inventory['3001'], 23);
  assert.equal(s.player().inventory['2000'], 1);
  assert.equal(s.player().inventory['4003'], 1);
});

test('赠送、偷窃、双修和打劫均在同群跨玩家事务内结算', t => {
  const s = session(t);
  s.register('a'); s.register('b');
  s.patch(player => { player.money = 300_000; player.inventory['7001'] = 2; player.realm = 1; player.exp = data.realms[1].exp; player.hp = player.exp; player.mp = Math.floor(player.exp / 2); }, 'a');
  s.patch(player => { player.money = 100_000; player.exp = 500; player.hp = 500; player.mp = 250; }, 'b');
  s.run('赠送 @b 精铁符剑 1', 'a', 'b');
  assert.equal(s.player('a').inventory['7001'], 1);
  assert.equal(s.player('b').inventory['7001'], 1);
  assert.equal(s.player('a').money, 299_500);
  s.setRandom(0);
  s.run('偷灵石 @b', 'a', 'b');
  assert.equal(s.player('a').money, 300_500);
  assert.equal(s.player('b').money, 99_000);
  const totalExp = s.player('a').exp + s.player('b').exp;
  const invite = s.run('双修 @b', 'a', 'b');
  assert.match(invite.message, /发出双修邀请/u);
  assert.equal(s.player('a').exp + s.player('b').exp, totalExp);
  assert.equal(s.player('a').daily.dualCultivations, 0);
  assert.equal(s.player('b').daily.dualCultivations, 0);
  s.run('同意双修', 'b');
  assert.ok(s.player('a').exp + s.player('b').exp > totalExp);
  assert.equal(s.player('a').daily.dualCultivations, 1);
  assert.equal(s.player('b').daily.dualCultivations, 1);
  const totalMoney = s.player('a').money + s.player('b').money;
  s.run('打劫 @b', 'a', 'b');
  assert.equal(s.player('a').money + s.player('b').money, totalMoney);
  assert.ok(s.player('a').hp >= 1);
  assert.ok(s.player('b').hp >= 1);
});

test('宗门治理、定时资材、任务与攻击修炼形成完整循环', t => {
  const s = session(t);
  s.register('owner'); s.register('member');
  const realm = data.realms.findIndex(entry => entry.name === '元婴境圆满');
  s.patch(player => { player.realm = realm; player.exp = data.realms[realm].exp; player.hp = player.exp; player.mp = Math.floor(player.exp / 2); player.money = 10_000_000; }, 'owner');
  s.run('创建宗门 青云宗', 'owner');
  const sectId = s.player('owner').sectId;
  s.run(`加入宗门 ${sectId}`, 'member');
  s.run('宗门职位变更 @member 3', 'owner', 'member');
  assert.equal(s.player('member').sectPosition, 3);
  s.run('宗门捐献 5000000', 'owner');
  s.advanceMinutes(120);
  s.run('我的宗门', 'owner');
  assert.equal(s.world().sects[sectId].materials, 5_000_000);
  const attackBefore = stats(s.player('owner')).attack;
  s.run('升级攻击修炼', 'owner');
  assert.equal(s.player('owner').attackPractice, 1);
  assert.ok(stats(s.player('owner')).attack > attackBefore);
  assert.match(s.run('宗门功法搜寻', 'owner').message, /搜寻到/u);
  assert.equal(s.world().sects[sectId].techniques.length, 1);
  s.run('宗门任务接取', 'owner');
  s.advanceMinutes(15);
  assert.match(s.run('宗门任务完成', 'owner').message, /完成狩猎邪修/u);
  assert.equal(s.player('owner').daily.sectTasks, 1);
  assert.ok(s.player('owner').sectContribution > 0);
});

test('交友会竞价托管、落后退款并只向赢家发一次物品', t => {
  const s = session(t);
  s.register('a'); s.register('b');
  seedMoney(s, 500_000, 'a'); seedMoney(s, 500_000, 'b');
  s.setRandom(0);
  assert.match(s.run('举行交友会', 'a').message, /渡厄丹/u);
  s.run('出价 105000', 'a');
  assert.equal(s.player('a').money, 395_000);
  s.run('出价 110250', 'b');
  assert.equal(s.player('a').money, 500_000);
  assert.equal(s.player('b').money, 389_750);
  s.advanceSeconds(140);
  assert.match(s.run('交友会查询', 'b').message, /竞得渡厄丹/u);
  assert.equal(s.player('b').inventory['1999'], 1);
  assert.equal(s.world().auction, null);
  const winner = s.player('b');
  s.run('交友会查询', 'b');
  assert.deepEqual(s.player('b'), winner);
});

test('地图移动保存位置，断路不改变状态', t => {
  const s = session(t);
  s.register();
  assert.match(s.run('地图').message, /新手村广场/u);
  assert.match(s.run('向北走').message, /杂货铺/u);
  assert.equal(s.player().position, '杂货铺');
  const before = s.player();
  assert.match(s.run('向北走').message, /没有路/u);
  assert.deepEqual(s.player(), before);
});
