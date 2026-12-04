'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');
const { items, MINUTE } = require('../src/rules');
const { getMerchantOffers } = require('../src/merchant-stock');

const MAX = Number.MAX_SAFE_INTEGER;
const EXPIRED = /失效|过期|超.*5分钟|重新.*预览/u;

function session(t, register = true) {
  const directory = mkdtempSync(join(tmpdir(), 'xiuxian-dismantle-'));
  const databasePath = join(directory, 'game.sqlite');
  let now = Date.parse('2026-11-15T01:00:00Z');
  let randomCalls = 0;
  const random = () => { randomCalls++; return 0; };
  let game = createGame({ databasePath, now: () => now, random });
  let store = openStore(databasePath);
  t.after(() => {
    store.close();
    game.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const s = {
    run(text, userId = 'a', targetId, groupId = 'group') {
      const result = game.handleCommand({ text, userId, groupId, nickname: userId, targetId });
      assert.equal(result.handled, true, text);
      return result;
    },
    register(userId = 'a', groupId = 'group') { s.run('我要修仙', userId, undefined, groupId); },
    player(userId = 'a', groupId = 'group') { return game.getPlayer(groupId, userId); },
    world(groupId = 'group') { return store.getWorld(groupId); },
    snapshot(groupId = 'group') { return { players: store.list(groupId), world: s.world(groupId) }; },
    raw(userId = 'a', groupId = 'group') {
      return game.getChoiceState(groupId, userId, store.list(groupId).map(player => player.userId).filter(id => id !== userId));
    },
    assets(groupId = 'group') {
      return {
        players: store.list(groupId).map(player => ({
          userId: player.userId, money: player.money, inventory: player.inventory,
          equipment: player.equipment, bank: player.bank,
          dismantles: player.journey.filter(entry => entry.type === 'dismantle')
        })),
        world: s.world(groupId)
      };
    },
    patch(change, userId = 'a', groupId = 'group') {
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
    reject(text, pattern, userId = 'a', groupId = 'group') {
      const before = s.snapshot(groupId);
      const raw = s.raw(userId, groupId);
      const result = s.run(text, userId, undefined, groupId);
      if (pattern) assert.match(result.message, pattern, text);
      assert.deepEqual(s.snapshot(groupId), before, text);
      assert.equal(s.raw(userId, groupId), raw, `${text}不能持久化部分结果`);
      return result;
    },
    advance(milliseconds) { now += milliseconds; },
    now() { return now; },
    randomCalls() { return randomCalls; },
    reopen() {
      store.close();
      game.close();
      game = createGame({ databasePath, now: () => now, random });
      store = openStore(databasePath);
    },
    failWorldWrites(enabled) {
      const database = new DatabaseSync(databasePath);
      try {
        database.exec(enabled
          ? "CREATE TRIGGER fail_dismantle_world BEFORE INSERT ON worlds BEGIN SELECT RAISE(ABORT, 'dismantle persistence failure'); END;"
          : 'DROP TRIGGER fail_dismantle_world;');
      } finally {
        database.close();
      }
    }
  };
  if (register) s.register();
  return s;
}

function preview(s, command, moneyGain, userId = 'a', groupId = 'group') {
  const before = s.assets(groupId);
  const result = s.run(command, userId, undefined, groupId);
  assert.deepEqual(s.assets(groupId), before, `${command}只能预览，不能销毁装备、给钱或写结算`);
  const pending = s.player(userId, groupId).pendingDismantle;
  assert.equal(pending.moneyGain, moneyGain, '预览报价须与真实返还相符');
  return { pending, result };
}

function settle(s, pending, command = `确认分解 ${pending.id}`, userId = 'a', groupId = 'group') {
  const before = s.player(userId, groupId);
  const world = s.world(groupId);
  const inventory = { ...before.inventory };
  inventory[pending.itemId] -= pending.count;
  if (inventory[pending.itemId] === 0) delete inventory[pending.itemId];
  const result = s.run(command, userId, undefined, groupId);
  const after = s.player(userId, groupId);
  assert.deepEqual(after.inventory, inventory, '仅销毁当前确认的背包数量');
  assert.equal(after.money, before.money + pending.moneyGain, '返还须与预览相同且只支付一次');
  assert.deepEqual(after.equipment, before.equipment, '不得自动穿脱或毁掉其他槽位');
  assert.deepEqual(s.world(groupId), world, '分解不得改变仙商或道友挂单');
  assert.equal(after.pendingDismantle, null);
  const receipt = after.journey.at(-1);
  assert.equal(receipt.type, 'dismantle');
  assert.equal(receipt.at, s.now());
  assert.equal(receipt.itemId, pending.itemId);
  assert.equal(receipt.itemName, items.get(pending.itemId).name);
  assert.equal(receipt.count, pending.count);
  assert.equal(receipt.moneyGain, after.money - before.money);
  return result;
}

function listings(s, userId = 'a', groupId = 'group') {
  return s.world(groupId).market.filter(listing => listing.source !== 'merchant' && listing.sellerId === userId);
}

test('法器与防具名称/ID预览不消耗资产，默认一件，确认真实返还并记录历程', t => {
  const s = session(t);
  s.patch(player => {
    player.inventory = { '7001': 2, '6001': 1, '1101': 3 };
    player.money = 123;
  });
  const randomCalls = s.randomCalls();
  const weapon = preview(s, '装备分解 精铁符剑', 800);
  const sequence = s.player().journeySequence;
  settle(s, weapon.pending, weapon.result.choices[0].command);
  assert.equal(s.player().journeySequence, sequence + 1);
  assert.equal(s.player().money, 923);
  assert.deepEqual(s.player().inventory, { '7001': 1, '6001': 1, '1101': 3 });
  const armor = preview(s, '分解 6001', 600);
  settle(s, armor.pending, '确认分解');
  assert.equal(s.player().money, 1523);
  assert.deepEqual(s.player().inventory, { '7001': 1, '1101': 3 });
  assert.equal(s.randomCalls(), randomCalls, '分解是确定结算，不抽奖');
  s.reject(`确认分解 ${weapon.pending.id}`, EXPIRED);
  s.reject(`确认分解 ${armor.pending.id}`, EXPIRED);
  s.reject('确认分解', EXPIRED);
});

test('批量一次只销毁指定装备的指定份数，桃木符剑按每件2400返还', t => {
  const s = session(t);
  s.patch(player => { player.inventory = { '7002': 5, '7001': 2, '6001': 2 }; player.money = 7; });
  const weapon = preview(s, '分解 桃木符剑 3', 7200);
  settle(s, weapon.pending);
  assert.deepEqual(s.player().inventory, { '7002': 2, '7001': 2, '6001': 2 });
  assert.equal(s.player().money, 7207);
  const armor = preview(s, '装备分解 修士道袍 2', 1200);
  settle(s, armor.pending);
  assert.deepEqual(s.player().inventory, { '7002': 2, '7001': 2 });
  assert.equal(s.player().money, 8407);
});

test('每个真实catalog法器/防具均可预览和结算，按同kind/rank仙商最低单件价的20%定价', t => {
  const s = session(t);
  const offers = getMerchantOffers();
  const equipment = [...items.values()].filter(item => item.kind === 'weapon' || item.kind === 'armor');
  s.patch(player => {
    player.inventory = Object.fromEntries(equipment.map(item => [item.id, 1]));
    player.money = 0;
  });
  let total = 0;
  for (const item of equipment) {
    const unitPrices = offers.filter(offer => {
      const sold = items.get(offer.itemId);
      return sold.kind === item.kind && Number(sold.rank) === Number(item.rank);
    }).map(offer => offer.price / offer.count);
    const gain = Math.floor(Math.min(...unitPrices) * 0.2);
    const quote = preview(s, `装备分解 ${item.id} 1`, gain);
    assert.ok(Number.isSafeInteger(quote.pending.moneyGain) && quote.pending.moneyGain > 0,
      `${item.name}[${item.id}] ${item.kind}/rank${item.rank}不能有未定价或无效返还`);
    settle(s, quote.pending);
    total += gain;
    assert.equal(s.player().money, total, `${item.name}的实际入账`);
  }
  assert.deepEqual(s.player().inventory, {});
  assert.equal(s.player().money, total);
});

test('空菜单和非法数量、非装备、未知物品、缺库存均无资产或预览副作用', t => {
  const s = session(t);
  s.patch(player => { player.inventory = {}; });
  const emptyBefore = s.snapshot();
  s.run('装备分解');
  assert.deepEqual(s.snapshot(), emptyBefore);
  s.patch(player => {
    player.inventory = { '7001': 3, '6001': 1, '1101': 3, '9001': 1, '8001': 1, '3900': 1, '4001': 1, '10000001': 1 };
  });
  const current = preview(s, '装备分解 7001', 800).pending;
  for (const count of ['0', '-0', '-1', '1.5', 'NaN', 'Infinity', '一', '1e2', '9007199254740992']) {
    s.reject(`装备分解 7001 ${count}`, /数量|整数|格式|没有这个物品/u);
  }
  for (const input of ['1101', '9001', '8001', '3900', '4001', '10000001', '不存在的装备', '1000000000', '7002', '7001 4', '7001 1 6001 1']) {
    s.reject(`装备分解 ${input}`, /法器|防具|物品|不足|格式/u);
  }
  assert.deepEqual(s.player().pendingDismantle, current, '非法新请求不能替换可用预览');
  settle(s, current);
  s.patch(player => { player.inventory = {}; });
  s.reject('装备分解 7001', /不足/u);
});

test('未注册玩家不能菜单、预览、确认或取消，不能凭他人确认ID获得资产', t => {
  const s = session(t, false);
  for (const command of ['装备分解', '装备分解 7001', '分解 6001 2', '确认分解', '取消分解']) {
    s.reject(command, /我要修仙/u);
  }
  s.register();
  s.patch(player => { player.inventory = { '7001': 1 }; });
  const pending = preview(s, '分解 7001', 800).pending;
  s.reject(`确认分解 ${pending.id}`, /我要修仙/u, 'unregistered');
  settle(s, pending);
});

test('法器防具当前装备同ID全部禁止分解，即使有多件也须显式卸下', t => {
  const s = session(t);
  s.patch(player => { player.inventory = { '7001': 3, '6001': 3 }; player.money = 0; });
  s.run('装备 7001');
  s.run('装备 6001');
  for (const id of ['7001', '6001']) {
    for (const count of [1, 2, 3]) s.reject(`装备分解 ${id} ${count}`, /装备|卸下/u);
  }
  s.run('卸下 法器');
  const weapon = preview(s, '装备分解 7001 3', 2400);
  settle(s, weapon.pending);
  assert.equal(s.player().equipment.armor, '6001');
  s.reject('分解 6001', /装备|卸下/u);
  s.run('卸下 防具');
  const armor = preview(s, '分解 6001 3', 1800);
  settle(s, armor.pending);
  assert.deepEqual(s.player().inventory, {});
  assert.equal(s.player().money, 4200);
});

for (const item of [{ id: '7001', gain: 800 }, { id: '6001', gain: 600 }]) {
  test(`${item.id}预览后穿戴同ID，即使剩多份也拦截确认且不销毁，卸下后才可确认`, t => {
    const s = session(t);
    s.patch(player => { player.inventory = { [item.id]: 3 }; player.money = 17; });
    const quote = preview(s, `装备分解 ${item.id} 2`, item.gain * 2);
    s.run(`装备 ${item.id}`);
    s.reject(quote.result.choices[0].command, /装备|卸下/u);
    assert.equal(s.player().inventory[item.id], 3);
    assert.equal(s.player().money, 17);
    s.run(`卸下 ${item.id}`);
    settle(s, quote.pending);
    assert.equal(s.player().inventory[item.id], 1);
    assert.equal(s.player().money, 17 + item.gain * 2);
  });
}

test('预览后上架造成背包不足，确认整批拒绝，不撤挂单、不部分销毁；下架补足后可确认', t => {
  const s = session(t);
  s.patch(player => { player.inventory = { '7001': 4 }; player.money = 25; });
  const quote = preview(s, '分解 7001 3', 2400);
  s.run('坊市上架 7001 10000 2');
  assert.equal(s.player().inventory['7001'], 2);
  const listing = listings(s)[0];
  s.reject(quote.result.choices[0].command, /不足/u);
  assert.deepEqual(listings(s), [listing]);
  assert.equal(s.player().money, 25);
  s.run(`坊市下架 ${listing.id}`);
  settle(s, quote.pending);
  assert.deepEqual(s.player().inventory, { '7001': 1 });
  assert.equal(s.player().money, 2425);
});

test('多份挂牌与背包分离，分解只扣背包，不动世界挂单，寄售报价不参与返还', t => {
  const s = session(t);
  s.register('b');
  s.patch(player => { player.inventory = { '7001': 7, '7002': 2, '6001': 1 }; player.money = 0; });
  s.patch(player => { player.inventory = { '7001': 2 }; }, 'b');
  s.run('坊市查询');
  s.run('坊市上架 7001 999999 2');
  s.run('坊市上架 7001 10000 1');
  s.run('坊市上架 7001 500000 2', 'b');
  assert.equal(s.player().inventory['7001'], 4);
  const world = s.world();
  const seller = s.player('b');
  s.reject('装备分解 7001 5', /不足/u);
  const quote = preview(s, '分解 7001 4', 3200);
  settle(s, quote.pending);
  assert.deepEqual(s.world(), world);
  assert.deepEqual(s.player('b'), seller);
  assert.deepEqual(s.player().inventory, { '7002': 2, '6001': 1 });
  assert.equal(s.player().money, 3200);
  s.reject('分解 7001', /不足/u);
  const first = listings(s)[0];
  s.run(`坊市下架 ${first.id}`);
  assert.equal(s.player().inventory['7001'], 2, '挂单仍可完整下架，不能已被分解');
  assert.equal(listings(s).length, 1);
});

test('预览后上架但背包仍够，按预览份数确认并完整保留已挂牌份数', t => {
  const s = session(t);
  s.patch(player => { player.inventory = { '6001': 5 }; player.money = 0; });
  const quote = preview(s, '装备分解 6001 2', 1200);
  s.run('坊市上架 6001 20000 2');
  const world = s.world();
  settle(s, quote.pending);
  assert.deepEqual(s.player().inventory, { '6001': 1 });
  assert.deepEqual(s.world(), world);
  assert.equal(listings(s)[0].count, 2);
});

test('安全整数数量边界可真实批量结算，乘积溢出原子拒绝', t => {
  const s = session(t);
  s.patch(player => { player.inventory = { '7001': MAX }; player.money = 0; });
  const limit = Math.floor(MAX / 800);
  s.reject(`装备分解 7001 ${MAX}`, /安全整数|超出/u);
  s.reject(`分解 7001 ${limit + 1}`, /安全整数|超出/u);
  s.reject('装备分解 7001 9007199254740992', /数量|整数/u);
  const quote = preview(s, `装备分解 7001 ${limit}`, limit * 800);
  settle(s, quote.pending);
  assert.equal(s.player().inventory['7001'], MAX - limit);
  assert.equal(s.player().money, limit * 800);
});

test('预览后真实转账增长余额引发溢出，确认不先毁装备或清预览；降低余额后可恰达上限', t => {
  const s = session(t);
  s.register('b');
  s.patch(player => { player.inventory = { '7001': 1 }; player.money = MAX - 800; });
  s.patch(player => { player.money = 1; }, 'b');
  const quote = preview(s, '分解 7001', 800);
  s.run('送灵石 1', 'b', 'a');
  assert.equal(s.player().money, MAX - 799);
  s.reject(quote.result.choices[0].command, /安全整数|超出/u);
  assert.deepEqual(s.player().pendingDismantle, quote.pending);
  assert.deepEqual(s.player().inventory, { '7001': 1 });
  s.run('送灵石 1', 'a', 'b');
  settle(s, quote.pending);
  assert.equal(s.player().money, MAX);
  assert.deepEqual(s.player().inventory, {});
  s.reject(`确认分解 ${quote.pending.id}`, EXPIRED);
});

test('余额已达上限时预览也原子拒绝，不提前扣件或返还', t => {
  const s = session(t);
  s.patch(player => { player.inventory = { '7001': 2 }; player.money = MAX; });
  s.reject('装备分解 7001', /安全整数|超出/u);
  assert.deepEqual(s.player().inventory, { '7001': 2 });
  assert.equal(s.player().money, MAX);
});

test('SQLite持久化在玩家写入后失败仍回滚全部结算，原确认ID可恢复且只付一次', t => {
  const s = session(t);
  s.patch(player => { player.inventory = { '7001': 2, '6001': 1 }; player.money = 31; });
  s.run('坊市上架 6001 10000');
  const quote = preview(s, '装备分解 7001 2', 1600);
  const before = s.snapshot();
  const raw = s.raw();
  s.failWorldWrites(true);
  try {
    assert.throws(() => s.run(quote.result.choices[0].command), /dismantle persistence failure/u);
    assert.deepEqual(s.snapshot(), before, '世界写失败必须回滚玩家钱、背包、确认状态和历程');
    assert.equal(s.raw(), raw, '失败事务不能留下任何部分持久化结果');
  } finally {
    s.failWorldWrites(false);
  }
  s.reopen();
  assert.deepEqual(s.snapshot(), before);
  settle(s, quote.pending);
  assert.equal(s.player().money, 1631);
  assert.equal(listings(s)[0].itemId, '6001');
  s.reject(`确认分解 ${quote.pending.id}`, EXPIRED);
});

test('新预览替换旧ID，旧确认/取消均失效，无ID只执行当前预览并拒绝重放', t => {
  const s = session(t);
  s.patch(player => { player.inventory = { '7001': 2, '6001': 2 }; player.money = 0; });
  const old = preview(s, '装备分解 7001', 800).pending;
  const current = preview(s, '分解 6001 2', 1200).pending;
  assert.notEqual(current.id, old.id, '替换不能沿用可重放旧确认ID');
  s.reject(`确认分解 ${old.id}`, EXPIRED);
  s.reject(`取消分解 ${old.id}`, EXPIRED);
  assert.deepEqual(s.player().pendingDismantle, current);
  settle(s, current, '确认分解');
  assert.deepEqual(s.player().inventory, { '7001': 2 });
  assert.equal(s.player().money, 1200);
  for (const command of ['确认分解', `确认分解 ${current.id}`, `确认分解 ${old.id}`, `取消分解 ${current.id}`]) {
    s.reject(command, EXPIRED);
  }
});

test('同一装备重预览也生成新ID并重置5分钟期限，旧按钮不能消耗新预览', t => {
  const s = session(t);
  s.patch(player => { player.inventory = { '7001': 3 }; player.money = 0; });
  const old = preview(s, '装备分解 7001', 800).pending;
  s.advance(4 * MINUTE);
  const current = preview(s, '装备分解 7001 2', 1600).pending;
  assert.notEqual(current.id, old.id);
  assert.equal(current.expiresAt - old.expiresAt, 4 * MINUTE);
  s.reject(`确认分解 ${old.id}`, EXPIRED);
  s.advance(2 * MINUTE);
  settle(s, current);
  assert.equal(s.player().inventory['7001'], 1);
  assert.equal(s.player().money, 1600);
});

for (const withId of [true, false]) {
  test(`取消分解${withId ? '指定ID' : '当前预览'}清空确认状态且不扣件不给钱，旧确认永远失效`, t => {
    const s = session(t);
    s.patch(player => { player.inventory = { '7001': 2 }; player.money = 33; });
    const quote = preview(s, '分解 7001 2', 1600);
    const assets = s.assets();
    s.run(withId ? quote.result.choices[1].command : '取消分解');
    assert.deepEqual(s.assets(), assets);
    assert.equal(s.player().pendingDismantle, null);
    s.reject(`确认分解 ${quote.pending.id}`, EXPIRED);
    s.reject('确认分解', EXPIRED);
    s.reject('取消分解', EXPIRED);
    const next = preview(s, '分解 7001', 800).pending;
    assert.notEqual(next.id, quote.pending.id);
    s.reject(`确认分解 ${quote.pending.id}`, EXPIRED);
    settle(s, next);
    assert.equal(s.player().money, 833);
    assert.equal(s.player().inventory['7001'], 1);
  });
}

for (const elapsed of [5 * MINUTE - 1, 5 * MINUTE, 5 * MINUTE + 1]) {
  test(`预览有效期边界${elapsed}毫秒，5分钟整即过期且失败不消耗任何资产`, t => {
    const s = session(t);
    s.patch(player => { player.inventory = { '7001': 1 }; player.money = 0; });
    const quote = preview(s, '分解 7001', 800);
    s.advance(elapsed);
    if (elapsed < 5 * MINUTE) {
      settle(s, quote.pending);
      assert.equal(s.player().money, 800);
    } else {
      const assets = s.assets();
      assert.match(s.run(quote.result.choices[0].command).message, EXPIRED);
      assert.deepEqual(s.assets(), assets);
      assert.match(s.run('确认分解').message, EXPIRED);
      assert.deepEqual(s.assets(), assets);
      const next = preview(s, '分解 7001', 800).pending;
      assert.notEqual(next.id, quote.pending.id);
      settle(s, next);
      assert.equal(s.player().money, 800);
    }
  });
}

test('确认和取消按群/用户隔离，同用户跨群以及同群其他用户不能使用他人的确认ID', t => {
  const s = session(t);
  s.register('b');
  s.register('a', 'other-group');
  s.patch(player => { player.inventory = { '7001': 2 }; player.money = 10; });
  s.patch(player => { player.inventory = { '6001': 1 }; player.money = 20; }, 'b');
  s.patch(player => { player.inventory = { '7002': 1 }; player.money = 30; }, 'a', 'other-group');
  const a = preview(s, '分解 7001 2', 1600).pending;
  const b = preview(s, '分解 6001', 600, 'b').pending;
  const other = preview(s, '分解 7002', 2400, 'a', 'other-group').pending;
  assert.equal(new Set([a.id, b.id, other.id]).size, 3);
  for (const action of ['确认分解', '取消分解']) {
    s.reject(`${action} ${a.id}`, EXPIRED, 'b');
    s.reject(`${action} ${a.id}`, EXPIRED, 'a', 'other-group');
    s.reject(`${action} ${b.id}`, EXPIRED);
    s.reject(`${action} ${other.id}`, EXPIRED);
  }
  const primary = s.player();
  const otherGroup = s.snapshot('other-group');
  settle(s, b, '确认分解', 'b');
  assert.deepEqual(s.player(), primary);
  assert.deepEqual(s.snapshot('other-group'), otherGroup);
  const primaryGroup = s.snapshot();
  settle(s, other, '确认分解', 'a', 'other-group');
  assert.deepEqual(s.snapshot(), primaryGroup);
  settle(s, a);
  assert.equal(s.player().money, 1610);
  assert.equal(s.player('b').money, 620);
  assert.equal(s.player('a', 'other-group').money, 2430);
  s.reject(`确认分解 ${a.id}`, EXPIRED, 'a', 'other-group');
});

test('关闭重开保留原预览、确认ID和期限，成功持久化清空，再次重开不能重复给钱', t => {
  const s = session(t);
  s.patch(player => { player.inventory = { '7001': 2 }; player.money = 44; });
  const quote = preview(s, '装备分解 7001 2', 1600);
  const raw = s.raw();
  s.advance(2 * MINUTE);
  s.reopen();
  assert.equal(s.raw(), raw);
  assert.deepEqual(s.player().pendingDismantle, quote.pending);
  settle(s, quote.pending, '确认分解');
  const settled = s.snapshot();
  const settledRaw = s.raw();
  s.reopen();
  assert.deepEqual(s.snapshot(), settled);
  assert.equal(s.raw(), settledRaw);
  assert.equal(s.player().money, 1644);
  assert.deepEqual(s.player().inventory, {});
  s.reject(quote.result.choices[0].command, EXPIRED);
  s.reject('确认分解', EXPIRED);
});

test('关闭重开不延长5分钟期限，原ID到期后无法结算', t => {
  const s = session(t);
  s.patch(player => { player.inventory = { '6001': 2 }; player.money = 9; });
  const quote = preview(s, '分解 6001 2', 1200);
  s.advance(5 * MINUTE);
  s.reopen();
  const assets = s.assets();
  assert.match(s.run(quote.result.choices[0].command).message, EXPIRED);
  assert.deepEqual(s.assets(), assets);
  assert.equal(s.player().money, 9);
  assert.deepEqual(s.player().inventory, { '6001': 2 });
});

test('旧档缺少预览字段可正常读入并完成新预览/取消/确认，不改旧资产或凭空给钱', t => {
  const s = session(t);
  s.patch(player => {
    delete player.pendingDismantle;
    player.inventory = { '7001': 2, '6001': 1 };
    player.money = 77;
    player.legacyMarker = { preserved: '旧存档' };
  });
  const legacyRaw = s.raw();
  s.reopen();
  const loaded = s.player();
  assert.deepEqual(loaded.inventory, { '7001': 2, '6001': 1 });
  assert.equal(loaded.money, 77);
  s.reject('确认分解', EXPIRED);
  s.reject('取消分解', EXPIRED);
  assert.equal(s.raw(), legacyRaw, '只读迁移与无预览拒绝不能重写旧存档');
  const cancelled = preview(s, '分解 6001', 600);
  const assets = s.assets();
  s.run(cancelled.result.choices[1].command);
  assert.deepEqual(s.assets(), assets);
  assert.equal(s.player().pendingDismantle, null);
  s.reopen();
  s.reject(`确认分解 ${cancelled.pending.id}`, EXPIRED);
  const quote = preview(s, '分解 7001 2', 1600);
  s.reopen();
  settle(s, quote.pending);
  assert.equal(s.player().money, 1677);
  assert.deepEqual(s.player().inventory, { '6001': 1 });
  assert.deepEqual(s.player().legacyMarker, { preserved: '旧存档' });
});
