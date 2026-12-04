'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');
const { data, items, playerRank } = require('../src/rules');
const { getMerchantOffers } = require('../src/merchant-stock');

const NOW = Date.parse('2026-11-14T08:00:00Z');
const MAX = Number.MAX_SAFE_INTEGER;
const BASIC_HERBS = ['3900', '3901', '3001', '3002', '3037', '3038', '3073', '3074'];

function session(t, register = true) {
  const directory = mkdtempSync(join(tmpdir(), 'xiuxian-merchants-'));
  const databasePath = join(directory, 'game.sqlite');
  let game = createGame({ databasePath, now: () => NOW, random: () => 0 });
  let store = openStore(databasePath);
  t.after(() => {
    store.close();
    game.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const s = {
    run(text, userId = 'buyer', groupId = 'group') {
      const result = game.handleCommand({ text, userId, groupId, nickname: userId });
      assert.equal(result.handled, true, text);
      return result;
    },
    register(userId = 'buyer', groupId = 'group') { s.run('我要修仙', userId, groupId); },
    player(userId = 'buyer', groupId = 'group') { return game.getPlayer(groupId, userId); },
    players(groupId = 'group') { return store.list(groupId); },
    world(groupId = 'group') { return store.getWorld(groupId); },
    raw(userId = 'buyer', groupId = 'group') { return game.getChoiceState(groupId, userId); },
    patch(change, userId = 'buyer', groupId = 'group') {
      const player = s.player(userId, groupId);
      change(player);
      store.save(groupId, player);
      return player;
    },
    patchWorld(change, groupId = 'group') {
      const world = s.world(groupId);
      change(world);
      store.saveWorld(groupId, world);
    },
    reach(rank, userId = 'buyer', groupId = 'group') {
      s.patch(player => {
        player.realm = data.realms.length - rank;
        player.exp = data.realms[player.realm].exp;
        player.hp = player.exp;
        player.mp = Math.floor(player.exp / 2);
      }, userId, groupId);
    },
    snapshot(groupId = 'group') {
      return { players: s.players(groupId), world: s.world(groupId) };
    },
    reject(text, pattern, userId = 'buyer', groupId = 'group') {
      const before = s.snapshot(groupId);
      const raw = s.raw(userId, groupId);
      const result = s.run(text, userId, groupId);
      assert.match(result.message, pattern);
      assert.deepEqual(s.snapshot(groupId), before, text);
      assert.equal(s.raw(userId, groupId), raw, text);
      return result;
    },
    reopen() {
      store.close();
      game.close();
      game = createGame({ databasePath, now: () => NOW, random: () => 0 });
      store = openStore(databasePath);
    }
  };
  if (register) s.register();
  return s;
}

function merchants(world) {
  return world.market.filter(listing => listing.source === 'merchant');
}

function rows(message) {
  return [...message.matchAll(/^(\d+)\. .*\[(\d+)\] ×(\d[\d,]*)\s*·\s*整批\s*(\d[\d,]*)\s*灵石\s*·\s*(仙商|道友寄售)·(.+)$/gmu)].map(match => ({
    id: Number(match[1]), itemId: match[2], count: Number(match[3].replaceAll(',', '')), price: Number(match[4].replaceAll(',', '')),
    source: match[5] === '仙商' ? 'merchant' : 'player'
  }));
}

function queryPages(s, all = false, userId = 'buyer', groupId = 'group') {
  const results = [];
  let command = all ? '坊市查询 全部' : '坊市查询';
  const visited = new Set();
  while (command) {
    assert.ok(!visited.has(command), '翻页按钮不能循环指向同一页');
    visited.add(command);
    const result = s.run(command, userId, groupId);
    results.push(result);
    command = result.choices.find(choice => choice.label === '下一页')?.command;
  }
  return { results, rows: results.flatMap(result => rows(result.message)) };
}

function assertSeed(world, firstId) {
  const offers = getMerchantOffers();
  const stock = merchants(world);
  assert.equal(world.merchantMarketSeeded, true);
  assert.deepEqual(stock.map(listing => ({
    key: listing.merchantKey, sellerName: listing.sellerName, itemId: listing.itemId,
    count: listing.count, price: listing.price, flavour: listing.flavour
  })), offers);
  assert.deepEqual(stock.map(listing => listing.id), offers.map((_, index) => firstId + index));
  assert.equal(new Set(world.market.map(listing => listing.id)).size, world.market.length);
  assert.ok(stock.every(listing => listing.sellerId === null && listing.createdAt === NOW));
  assert.equal(world.nextListingId, firstId + offers.length);
}

test('仙商目录只售真实可用材料、丹药、装备和丹炉，覆盖全部材料装备档位', () => {
  const offers = getMerchantOffers();
  assert.equal(new Set(offers.map(offer => offer.key)).size, offers.length);
  for (const offer of offers) {
    assert.ok(items.has(offer.itemId), offer.itemId);
    assert.ok(Number.isSafeInteger(offer.count) && offer.count > 0, offer.key);
    assert.ok(Number.isSafeInteger(offer.price) && offer.price > 0, offer.key);
  }
  for (const kind of ['herb', 'weapon', 'armor']) {
    const allRanks = new Set([...items.values()].filter(item => item.kind === kind).map(item => Number(item.rank)));
    const merchantRanks = new Set(offers.filter(offer => items.get(offer.itemId).kind === kind).map(offer => Number(items.get(offer.itemId).rank)));
    assert.deepEqual(merchantRanks, allRanks, kind);
  }
  for (const id of [...BASIC_HERBS, '4003', '7990', '6990', '1400', '2009']) {
    assert.ok(offers.some(offer => offer.itemId === id), id);
  }
  assert.ok(offers.every(offer => items.get(offer.itemId).kind !== 'supply'), '未定义使用效果的图卷和令牌不得误售');
});

test('空世界仅在正常坊市查询事务首次上货，不因注册、商店或只读getter写入', t => {
  const s = session(t, false);
  assert.equal(s.raw(), '[null,null]');
  assert.equal(s.world().merchantMarketSeeded, false);
  assert.equal(s.raw(), '[null,null]');
  s.reject('坊市', /我要修仙/u);
  s.register();
  assert.equal(s.world().merchantMarketSeeded, false);
  const player = s.player();
  const firstId = s.world().nextListingId;
  const before = s.raw();
  s.run('修仙商店');
  s.player();
  s.world();
  s.raw();
  assert.equal(s.raw(), before);
  const result = s.run('坊市');
  assert.match(result.message, /仙商/u);
  assert.ok(result.choices.some(choice => /^坊市购买 \d+$/u.test(choice.command)));
  assertSeed(s.world(), firstId);
  assert.deepEqual(s.player(), player);
  assert.deepEqual(s.players().map(value => value.userId), ['buyer']);
  const seeded = s.snapshot();
  s.run('坊市查询');
  s.run('坊市查询 全部');
  assert.deepEqual(s.snapshot(), seeded);
});

for (const staleCounter of [false, true]) {
  test(`旧世界保留玩家挂单与${staleCounter ? '落后' : '提前'}计数，仙商编号不覆盖原挂单`, t => {
    const s = session(t);
    s.register('seller');
    const legacy = { id: 81, sellerId: 'seller', sellerName: '道友甲', itemId: '1101', count: 3, price: 20_001, createdAt: NOW - 1000 };
    s.patchWorld(world => {
      delete world.merchantMarketSeeded;
      world.market = [legacy];
      world.nextListingId = staleCounter ? 5 : 120;
      world.customWorldField = { oldData: ['必须保留'] };
    });
    const raw = s.raw();
    assert.equal(JSON.parse(raw)[1].merchantMarketSeeded, undefined);
    assert.equal(s.world().merchantMarketSeeded, false);
    s.player();
    assert.equal(s.raw(), raw, '读取旧世界不能持久化默认字段或上货');
    const firstId = Math.max(s.world().nextListingId, legacy.id + 1);
    s.run('坊市查询');
    assert.deepEqual(s.world().market.find(listing => listing.id === legacy.id), legacy);
    assert.deepEqual(s.world().customWorldField, { oldData: ['必须保留'] });
    assertSeed(s.world(), firstId);
    const state = s.snapshot();
    s.reopen();
    s.run('坊市');
    assert.deepEqual(s.snapshot(), state);
  });
}

test('只读选择状态始终返回完整原始世界，购货删除后也不补货、不归一化原始字段', t => {
  const s = session(t);
  s.patchWorld(world => { delete world.merchantMarketSeeded; world.rawMarker = '旧世界'; });
  const legacyRaw = s.raw();
  s.world();
  s.player();
  assert.equal(s.raw(), legacyRaw);
  s.run('坊市查询');
  const listing = merchants(s.world()).find(row => items.get(row.itemId).kind === 'herb');
  s.patch(player => { player.money = listing.price; });
  s.run(`坊市购买 ${listing.id}`);
  const raw = s.raw();
  const parsed = JSON.parse(raw);
  assert.deepEqual(parsed[1], s.world());
  assert.equal(parsed[1].rawMarker, '旧世界');
  assert.ok(!parsed[1].market.some(row => row.id === listing.id));
  for (let i = 0; i < 3; i++) {
    s.player();
    s.world();
    assert.equal(s.raw(), raw);
  }
});

for (const kind of ['herb', 'pill', 'weapon', 'armor', 'furnace']) {
  test(`仙商${kind}按整批真实扣款入包，不创建卖家角色或改动另一道友余额`, t => {
    const s = session(t);
    s.register('other');
    s.run('坊市查询');
    const rank = playerRank(s.player());
    const listing = merchants(s.world()).find(row => {
      const item = items.get(row.itemId);
      return item.kind === kind && (!['weapon', 'armor'].includes(kind) || Number(item.rank) >= rank);
    });
    assert.ok(listing, kind);
    s.patch(player => { player.money = listing.price + 37; player.inventory = { [listing.itemId]: 2 }; });
    const before = s.snapshot();
    const other = s.player('other');
    const result = s.run(`坊市购买 ${listing.id}`);
    assert.match(result.message, /仙商.*已收入背包/u);
    assert.equal(s.player().money, 37);
    assert.deepEqual(s.player().inventory, { [listing.itemId]: 2 + listing.count });
    assert.deepEqual(s.player('other'), other);
    assert.deepEqual(s.players().map(player => player.userId).sort(), ['buyer', 'other']);
    assert.deepEqual(s.world().market, before.world.market.filter(row => row.id !== listing.id));
    assert.equal(s.world().nextListingId, before.world.nextListingId);
    assert.equal(s.world().merchantMarketSeeded, true);
    s.reject(`坊市购买 ${listing.id}`, /没有这个坊市编号/u);
    s.reject(`坊市下架 ${listing.id}`, /没有这个坊市编号/u);
  });
}

test('仙商钱不足、禁止下架、库存溢出与错误编号均保持钱物和货单不变', t => {
  const s = session(t);
  s.run('坊市查询');
  const listing = merchants(s.world()).find(row => items.get(row.itemId).kind === 'herb' && row.count > 1);
  s.patch(player => { player.money = listing.price - 1; player.inventory = {}; });
  s.reject(`坊市购买 ${listing.id}`, /灵石不足/u);
  s.reject(`坊市下架 ${listing.id}`, /仙商货物不能/u);
  s.reject(`坊市购买 ${s.world().nextListingId}`, /没有这个坊市编号/u);
  s.patch(player => { player.money = listing.price; player.inventory[listing.itemId] = MAX; });
  s.reject(`坊市购买 ${listing.id}`, /物品数量超出/u);
  s.patch(player => { player.inventory = {}; });
  s.run(`坊市购买 ${listing.id}`);
  assert.equal(s.player().money, 0);
  assert.equal(s.player().inventory[listing.itemId], listing.count);
});

test('非法查询及编号容量溢出在原事务回滚，不留下半批仙商或seed标记', t => {
  const s = session(t);
  for (const command of ['坊市查询 abc', '坊市查询 0', '坊市查询 -1', '坊市查询 全部 0', '坊市查询 99999']) {
    s.reject(command, /格式|正安全整数|当前共/u);
    assert.equal(s.world().merchantMarketSeeded, false);
  }
  s.patchWorld(world => { world.nextListingId = MAX; });
  s.reject('坊市查询', /坊市编号超出/u);
  assert.deepEqual(s.world().market, []);
  assert.equal(s.world().merchantMarketSeeded, false);
});

test('默认陈列适境货和完整普通药引，全部分页看跨档，购买按钮按真实编号而非位置', t => {
  const s = session(t);
  s.patch(player => { player.money = MAX; });
  const relevant = queryPages(s);
  const rank = playerRank(s.player());
  const world = s.world();
  for (const id of BASIC_HERBS) assert.ok(relevant.rows.some(row => row.itemId === id), id);
  assert.ok(relevant.rows.some(row => items.get(row.itemId).kind === 'weapon'));
  assert.ok(relevant.rows.some(row => items.get(row.itemId).kind === 'armor'));
  assert.ok(!relevant.rows.some(row => ['weapon', 'armor'].includes(items.get(row.itemId).kind) && Number(items.get(row.itemId).rank) < rank));
  const all = queryPages(s, true);
  assert.deepEqual(all.rows.map(row => row.id), world.market.map(row => row.id));
  for (const result of all.results) {
    assert.doesNotMatch(result.message, /\bnull\b|\brank\b|OpenID|buyer/u);
    const pageRows = rows(result.message);
    for (const choice of result.choices.filter(value => value.command.startsWith('坊市购买 '))) {
      const id = Number(choice.command.split(' ')[1]);
      const listing = world.market.find(row => row.id === id);
      assert.ok(pageRows.some(row => row.id === id), choice.command);
      const item = items.get(listing.itemId);
      assert.ok(!['weapon', 'armor'].includes(item.kind) || Number(item.rank) >= rank);
      assert.match(choice.label, new RegExp(`${listing.count}·${listing.price}灵石$`, 'u'));
    }
  }
  const buttons = relevant.results[0].choices.filter(choice => choice.command.startsWith('坊市购买 '));
  assert.ok(buttons.length >= 2);
  const firstId = Number(buttons[0].command.split(' ')[1]);
  const secondId = Number(buttons[1].command.split(' ')[1]);
  const first = world.market.find(row => row.id === firstId);
  const second = world.market.find(row => row.id === secondId);
  s.run(buttons[0].command);
  s.run(buttons[1].command);
  assert.equal(s.player().inventory[first.itemId], first.count);
  assert.equal(s.player().inventory[second.itemId], second.count);
  assert.equal(s.player().money, MAX - first.price - second.price);
  assert.ok(!s.world().market.some(row => row.id === firstId || row.id === secondId));
  s.reject(buttons[1].command, /没有这个坊市编号/u);
});

test('新手不能买仙商高阶法器防具，达到境界后可买，旧道友寄售仍可交易并照收10%税', t => {
  const s = session(t);
  s.register('seller');
  s.run('坊市查询');
  for (const kind of ['weapon', 'armor']) {
    s.reach(data.realms.length);
    const listing = merchants(s.world()).find(row => items.get(row.itemId).kind === kind && Number(items.get(row.itemId).rank) < playerRank(s.player()));
    assert.ok(listing);
    s.patch(player => { player.money = listing.price + 20_001; });
    s.reject(`坊市购买 ${listing.id}`, /须达到.*才能向仙商购买/u);
    s.patch(player => { player.inventory = { [listing.itemId]: 1 }; player.money = 100; }, 'seller');
    s.run(`坊市上架 ${listing.itemId} 20001`, 'seller');
    const playerListing = s.world().market.find(row => row.source !== 'merchant' && row.sellerId === 'seller');
    assert.equal(playerListing.source, undefined);
    s.run(`坊市购买 ${playerListing.id}`);
    assert.equal(s.player('seller').money, 100 + 20_001 - Math.floor(20_001 / 10));
    assert.equal(s.player().inventory[listing.itemId], 1);
    assert.equal(s.player().money, listing.price);
    assert.ok(s.world().market.some(row => row.id === listing.id));
    s.reach(Number(items.get(listing.itemId).rank));
    s.run(`坊市购买 ${listing.id}`);
    assert.equal(s.player().inventory[listing.itemId], 1 + listing.count);
    assert.equal(s.player().money, 0);
  }
  assert.deepEqual(s.players().map(player => player.userId).sort(), ['buyer', 'seller']);
});

test('全部仙商售罄后重复查询和重新打开都不补货，下一张玩家挂单继续旧计数', t => {
  const s = session(t);
  s.run('坊市查询');
  s.reach(1);
  const listings = merchants(s.world());
  const total = listings.reduce((sum, listing) => sum + listing.price, 0);
  assert.ok(Number.isSafeInteger(total));
  s.patch(player => { player.money = total; player.inventory = {}; });
  const nextId = s.world().nextListingId;
  const expectedInventory = {};
  for (const listing of listings) {
    expectedInventory[listing.itemId] = (expectedInventory[listing.itemId] ?? 0) + listing.count;
    s.run(`坊市购买 ${listing.id}`);
  }
  assert.equal(s.player().money, 0);
  assert.deepEqual(s.player().inventory, expectedInventory);
  assert.deepEqual(s.world().market, []);
  const soldOut = s.snapshot();
  s.run('坊市');
  s.run('坊市查询 全部');
  s.reopen();
  assert.equal(s.world().merchantMarketSeeded, true);
  assert.equal(s.world().nextListingId, nextId);
  s.run('坊市查询');
  assert.deepEqual(s.snapshot(), soldOut);
  const itemId = listings[0].itemId;
  s.run(`坊市上架 ${itemId} 10000`);
  const listing = s.world().market[0];
  assert.equal(listing.id, nextId);
  assert.equal(listing.source, undefined);
  s.run('坊市查询');
  assert.equal(merchants(s.world()).length, 0);
  s.reject(`坊市购买 ${listings[0].id}`, /没有这个坊市编号/u);
});

test('仙商货单、余额和玩家寄售均按群隔离，不存在跨群卖家转账或共享库存', t => {
  const s = session(t);
  s.register('buyer', 'other-group');
  s.register('seller');
  s.run('坊市查询');
  s.run('坊市查询', 'buyer', 'other-group');
  const listing = merchants(s.world()).find(row => items.get(row.itemId).kind === 'herb');
  const otherStock = merchants(s.world('other-group')).find(row => row.merchantKey === listing.merchantKey);
  assert.equal(listing.id, otherStock.id, '编号是群内编号，不能以编号合并两群货单');
  s.patch(player => { player.money = listing.price; player.inventory = {}; });
  const otherBefore = s.snapshot('other-group');
  s.run(`坊市购买 ${listing.id}`);
  assert.deepEqual(s.snapshot('other-group'), otherBefore);
  assert.ok(s.world('other-group').market.some(row => row.id === otherStock.id));
  s.patch(player => { player.inventory = { '1101': 2 }; player.money = 50; }, 'seller');
  s.run('坊市上架 1101 10000 2', 'seller');
  const playerListing = s.world().market.find(row => row.source !== 'merchant');
  s.patch(player => { player.money = 10_000; }, 'buyer', 'other-group');
  const groupBefore = s.snapshot();
  s.reject(`坊市购买 ${playerListing.id}`, /没有这个坊市编号/u, 'buyer', 'other-group');
  assert.deepEqual(s.snapshot(), groupBefore);
  s.patch(player => { player.money = 10_000; });
  s.run(`坊市购买 ${playerListing.id}`);
  assert.equal(s.player().money, 0);
  assert.equal(s.player().inventory['1101'], 2);
  assert.equal(s.player('seller').money, 9050);
  assert.equal(s.player('seller', 'other-group'), null);
  assert.deepEqual(s.players('other-group').map(player => player.userId), ['buyer']);
});
