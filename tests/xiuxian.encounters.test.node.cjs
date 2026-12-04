'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');
const { data, items, stats, dayKey, MINUTE, playerRank } = require('../src/rules');
const encounters = require('../data/encounter-data.json');
const { offerCultivationEvent } = require('../src/adventure');
const { fight, playerFighter, bossFighter } = require('../src/combat');
const { RIFT_STORY_IDS } = require('../src/rift-stories');

const DAY = 24 * 60 * MINUTE;
const BOSS_INTERVAL = encounters.boss.intervalMinutes * MINUTE;

function boundary(now) { return Math.floor((now - 6 * 60 * MINUTE) / DAY) * DAY + 6 * 60 * MINUTE; }

function roll(weights, key) {
  let before = 0;
  const total = Object.values(weights).reduce((sum, weight) => sum + weight, 0);
  for (const [name, weight] of Object.entries(weights)) {
    if (name === key) return (before + weight / 2) / total;
    before += weight;
  }
  throw new Error(`Missing test distribution member: ${key}`);
}

// Fixtures retain the real registration state and alter only already-achievable player/world state.
// A separate connection observes committed state; rejected commands must roll back both records.
function session(t, start = '2026-11-13T01:00:00Z') {
  const directory = mkdtempSync(join(tmpdir(), 'xiuxian-encounters-'));
  const databasePath = join(directory, 'game.sqlite');
  let now = Date.parse(start);
  let values = [];
  let fallback = 0.5;
  const options = { databasePath, now: () => now, random: () => values.length ? values.shift() : fallback };
  let game = createGame(options);
  t.after(() => { game.close(); rmSync(directory, { recursive: true, force: true }); });
  function withStore(action) {
    const store = openStore(databasePath);
    try { return action(store); } finally { store.close(); }
  }
  const s = {
    run(text, userId = 'a', groupId = 'group', targetId) {
      return game.handleCommand({ text, userId, groupId, targetId, nickname: userId });
    },
    answer(text, userId = 'a', groupId = 'group') {
      return game.handleCommand({ text, userId, groupId, nickname: userId, answer: true });
    },
    resolve(request, review, userId = 'a', groupId = 'group') {
      return game.resolveReview({
        groupId, userId, kind: request.kind, requestId: request.requestId,
        revision: request.revision, review
      });
    },
    player(userId = 'a', groupId = 'group') { return game.getPlayer(groupId, userId); },
    world(groupId = 'group') { return withStore(store => store.getWorld(groupId)); },
    patchPlayer(change, userId = 'a', groupId = 'group') {
      return withStore(store => {
        const player = store.get(groupId, userId);
        change(player);
        store.save(groupId, player);
        return player;
      });
    },
    patchWorld(change, groupId = 'group') {
      return withStore(store => {
        const world = store.getWorld(groupId);
        change(world);
        store.saveWorld(groupId, world);
        return world;
      });
    },
    random(next, defaultValue = 0.5) { values = [...next]; fallback = defaultValue; },
    reopen() { game.close(); game = createGame(options); },
    advance(milliseconds) { now += milliseconds; },
    setTime(value) { now = Date.parse(value); },
    now() { return now; }
  };
  s.run('我要修仙');
  s.patchWorld(world => {
    world.rift = { name: '东玄域', ...encounters.rifts.东玄域 };
    world.riftGeneratedAt = boundary(now);
    world.bossGeneratedAt = Math.floor(now / BOSS_INTERVAL) * BOSS_INTERVAL;
  });
  return s;
}

function realm(s, index, userId = 'a', equipment = {}) {
  return s.patchPlayer(player => {
    player.realm = index;
    player.exp = data.realms[index].exp;
    player.equipment = { weapon: null, armor: null, technique: null, skill: null, ...equipment };
    for (const id of Object.values(equipment)) if (id) player.inventory[id] = 1;
    const attributes = stats(player);
    player.hp = attributes.maxHp;
    player.mp = attributes.maxMp;
  }, userId);
}

function boss(index, overrides = {}) {
  const exp = data.realms[index].exp;
  const maxHp = Math.floor(exp * encounters.boss.multipliers.hp);
  return {
    name: encounters.boss.names[0], realm: index, hp: maxHp, maxHp,
    mp: Math.floor(exp * encounters.boss.multipliers.mp),
    attack: Math.floor(exp * encounters.boss.multipliers.attack),
    money: Math.floor(exp * encounters.boss.multipliers.money), ...overrides
  };
}

function unchanged(s, action, userIds = ['a']) {
  const players = userIds.map(id => s.player(id));
  const world = s.world();
  action();
  assert.deepEqual(userIds.map(id => s.player(id)), players);
  assert.deepEqual(s.world(), world);
}

function enter(s) {
  const count = s.world().rift.count;
  s.run('秘境探索');
  const activity = s.player().activity;
  assert.equal(activity.kind, 'rift');
  assert.equal(s.world().rift.count, count - 1);
  s.advance(activity.rift.time * MINUTE);
  return activity.rift;
}

function settle(s, values) {
  enter(s);
  const before = s.player();
  s.random(values);
  const result = s.run('秘境结算');
  assert.equal(result.handled, true);
  assert.equal(s.player().activity, null);
  return { before, after: s.player(), result };
}
function riftResources(player) {
  const { realm, exp, money, hp, mp, inventory, equipment } = player;
  return { realm, exp, money, hp, mp, inventory, equipment };
}

function riftDecision(outcome = 'success', narrative = '你稳住身形，借地势化开了眼前危机。') {
  return { outcome, reason: '行动回应了当前场景的主要危险。', narrative };
}

function treasureLoot(before, after) {
  const gains = after.journey.at(-1).itemGains;
  const inventory = { ...before.inventory };
  assert.equal(gains.filter(item => item.kind === 'herb').length, 1);
  assert.equal(gains.find(item => item.kind === 'herb').count, 3);
  assert.equal(gains.filter(item => item.kind === 'weapon' || item.kind === 'armor').length, 1);
  for (const gain of gains) {
    const item = items.get(gain.id);
    assert.equal(item.name, gain.name);
    assert.equal(item.kind, gain.kind);
    assert.equal(Number(item.rank), gain.rank);
    inventory[gain.id] = (inventory[gain.id] ?? 0) + gain.count;
    if (['herb', 'weapon', 'armor'].includes(gain.kind)) {
      const rank = playerRank(before);
      const nearest = Math.min(...[...items.values()].filter(item => item.kind === gain.kind && item.rank >= rank).map(item => item.rank));
      assert.equal(gain.rank, nearest);
    }
  }
  assert.deepEqual(after.inventory, inventory);
  assert.deepEqual(after.equipment, before.equipment);
}


test('切磋使用本群稳定身份，目标缺失、自身、跨群和非法ID拒绝且原子不变', t => {
  const s = session(t);
  s.run('我要修仙', 'b');
  s.run('我要修仙', 'outsider', 'other');
  for (const targetId of [undefined, 'a', 'missing', 'outsider']) {
    unchanged(s, () => s.run('切磋 @相同昵称', 'a', 'group', targetId), ['a', 'b']);
  }
  for (const targetId of ['', ' ', 17]) {
    unchanged(s, () => assert.throws(() => s.run('切磋', 'a', 'group', targetId), TypeError), ['a', 'b']);
  }
  assert.equal(s.player('outsider'), null);
  const absent = s.world('missing-group');
  s.run('切磋', 'new', 'missing-group', 'b');
  assert.equal(s.player('new', 'missing-group'), null);
  assert.deepEqual(s.world('missing-group'), absent);
});

test('切磋不写回双方战斗资源或奖励，冷却59999毫秒拒绝而60000毫秒允许', t => {
  const s = session(t);
  s.run('我要修仙', 'b');
  realm(s, 3, 'a', { skill: '8001' });
  realm(s, 3, 'b');
  const original = s.player();
  const target = s.player('b');
  s.run('切磋 @b', 'a', 'group', 'b');
  assert.deepEqual(s.player(), { ...original, lastDuelAt: s.now() });
  assert.deepEqual(s.player('b'), target);
  s.advance(MINUTE - 1);
  unchanged(s, () => s.run('切磋', 'a', 'group', 'b'), ['a', 'b']);
  s.advance(1);
  s.run('切磋', 'a', 'group', 'b');
  assert.equal(s.player().lastDuelAt, s.now());
  assert.deepEqual(s.player('b'), target);
});

test('14点前新群补昨日秘境，14点精确刷新且进行中的探索使用旧快照', t => {
  const s = session(t, '2026-11-13T05:59:59.999Z');
  s.patchWorld(world => { world.rift = null; world.riftGeneratedAt = null; });
  s.random([], 0);
  s.run('秘境查询');
  assert.equal(s.world().riftGeneratedAt, Date.parse('2026-11-12T06:00:00Z'));
  assert.equal(s.world().rift.name, '东玄域');
  const count = s.world().rift.count;
  s.run('秘境探索');
  const activity = s.player().activity;
  s.advance(1);
  s.random([], 0.999999);
  s.run('秘境查询');
  assert.equal(s.world().riftGeneratedAt, Date.parse('2026-11-13T06:00:00Z'));
  assert.equal(s.world().rift.name, '黑水湖');
  assert.equal(s.world().rift.count, encounters.rifts.黑水湖.count);
  assert.deepEqual(s.player().activity, activity);
  s.advance(activity.rift.time * MINUTE - 1);
  s.random([roll(encounters.rift.eventWeights, 'nothing')]);
  const before = s.player();
  s.run('秘境结算');
  assert.equal(s.player().money, before.money + 50000);
  assert.equal(s.player().activity, null);
  assert.equal(s.world().rift.count, encounters.rifts.黑水湖.count);
  assert.equal(count, encounters.rifts.东玄域.count);
});

test('秘境共享次数全群扣减，重复探索续接不扣次，未到期和耗尽拒绝；终止不返次不奖励', t => {
  const s = session(t);
  s.run('我要修仙', 'b');
  s.patchWorld(world => { world.rift.count = 1; });
  unchanged(s, () => s.run('秘境结算'));
  unchanged(s, () => s.run('秘境探索终止'));
  s.run('秘境探索');
  assert.equal(s.world().rift.count, 0);
  unchanged(s, () => s.run('秘境探索', 'b'), ['a', 'b']);
  s.advance(60 * MINUTE - 1);
  unchanged(s, () => s.run('秘境结算'));
  const before = riftResources(s.player());
  s.run('秘境探索终止');
  assert.deepEqual(riftResources(s.player()), before);
  assert.equal(s.player().activity, null);
  assert.equal(s.player().riftAdventure.status, 'cancelled');
  assert.equal(s.world().rift.count, 0);
  unchanged(s, () => s.run('秘境探索终止'));
  unchanged(s, () => s.run('秘境结算'));
});

test('无事事件只奖励固定灵石并只能结算一次；同一玩家可以再次进入', t => {
  const s = session(t);
  const { before, after } = settle(s, [roll(encounters.rift.eventWeights, 'nothing')]);
  assert.deepEqual(riftResources(after), { ...riftResources(before), money: before.money + 50000 });
  unchanged(s, () => s.run('秘境结算'));
  s.run('秘境探索');
  assert.equal(s.player().activity.kind, 'rift');
  assert.equal(s.world().rift.count, 28);
});

test('宝藏灵石使用进入时rank，随机金额两端均实际入账', t => {
  const s = session(t);
  for (const [random, extra] of [[0, 1], [0.999999, 10]]) {
    const snapshot = enter(s);
    const before = s.player();
    s.random([roll(encounters.rift.eventWeights, 'treasure'), roll(encounters.rift.treasureWeights, 'money'), random]);
    s.run('秘境结算');
    assert.equal(s.player().money - before.money, (snapshot.rank + extra) * 100000);
    treasureLoot(before, s.player());
    assert.equal(s.player().activity, null);
  }
});

for (const kind of ['technique', 'skill', 'weapon', 'armor']) {
  test(`秘境${kind}掉落真实合法物品，装备仅取可用最近rank档`, t => {
    const s = session(t);
    realm(s, 3);
    const { before, after } = settle(s, [
      roll(encounters.rift.eventWeights, 'treasure'), roll(encounters.rift.treasureWeights, kind), 0, 0
    ]);
    treasureLoot(before, after);
    const gain = after.journey.at(-1).itemGains.find(item => item.kind === kind);
    assert.ok(gain);
    assert.equal(gain.count, 1);
    if (kind === 'technique' || kind === 'skill') {
      assert.ok(gain.rank >= playerRank(before));
      assert.ok(gain.rank - playerRank(before) <= 6);
    }
    assert.equal(after.money, before.money);
    assert.equal(after.exp, before.exp);
  });
}

for (const kind of ['technique', 'skill']) {
  test(`秘境${kind}空rank窗口不会凭空造物或扣钱`, t => {
    const s = session(t);
    const { before, after } = settle(s, [roll(encounters.rift.eventWeights, 'treasure'), roll(encounters.rift.treasureWeights, kind)]);
    treasureLoot(before, after);
    assert.equal(after.journey.at(-1).itemGains.some(item => item.kind === kind), false);
    assert.equal(after.money, before.money);
    assert.equal(after.exp, before.exp);
    assert.equal(after.hp, before.hp);
  });
}

for (const kind of ['technique', 'skill']) {
  test(`秘境${kind}争夺概率上界成功，超出上界失败只获得补偿`, t => {
    const s = session(t);
    realm(s, 3);
    const threshold = 65;
    const success = settle(s, [roll(encounters.rift.eventWeights, 'treasure'), roll(encounters.rift.treasureWeights, kind), 0, (threshold + 0.5) / 101]);
    treasureLoot(success.before, success.after);
    const gain = success.after.journey.at(-1).itemGains.find(item => item.kind === kind);
    assert.ok(gain);
    assert.equal(gain.count, 1);
    const { before, after } = settle(s, [roll(encounters.rift.eventWeights, 'treasure'), roll(encounters.rift.treasureWeights, kind), 0, (threshold + 1.5) / 101]);
    treasureLoot(before, after);
    assert.equal(after.journey.at(-1).itemGains.some(item => item.kind === kind), false);
    assert.equal(after.money, before.money + 50000);
    assert.equal(after.exp, before.exp);
  });
}

for (const kind of ['exp', 'hp', 'money']) {
  test(`秘境${kind}损失真正扣除对应资源而非错误扣血，并获得补偿`, t => {
    const s = session(t);
    realm(s, 3);
    s.patchPlayer(player => { player.money = 2000000; });
    const { before, after } = settle(s, [
      roll(encounters.rift.eventWeights, 'battle'), roll(encounters.rift.battleWeights, 'loss'),
      roll(encounters.rift.lossWeights, kind), 0
    ]);
    const expected = { ...riftResources(before), money: before.money + 50000 };
    if (kind === 'exp') { expected.exp -= 90; expected.hp = Math.min(expected.hp - 45, expected.exp); expected.mp -= 90; }
    if (kind === 'hp') expected.hp -= 450;
    if (kind === 'money') expected.money -= 500000;
    assert.deepEqual(riftResources(after), expected);
  });
}

test('秘境金钱损失不透支，气血真元损失最低保留1且最高损失值生效', t => {
  const s = session(t);
  realm(s, 3);
  s.patchPlayer(player => { player.money = 250; });
  const money = settle(s, [roll(encounters.rift.eventWeights, 'battle'), roll(encounters.rift.battleWeights, 'loss'), roll(encounters.rift.lossWeights, 'money'), 0.999999]);
  assert.equal(money.after.money, 50000);
  assert.equal(money.after.hp, money.before.hp);
  s.patchPlayer(player => { player.hp = 1; player.mp = 1; });
  const exp = settle(s, [roll(encounters.rift.eventWeights, 'battle'), roll(encounters.rift.battleWeights, 'loss'), roll(encounters.rift.lossWeights, 'exp'), 0.999999]);
  assert.equal(exp.after.exp, exp.before.exp - 150);
  assert.equal(exp.after.hp, 1);
  assert.equal(exp.after.mp, 1);
  const hp = settle(s, [roll(encounters.rift.eventWeights, 'battle'), roll(encounters.rift.battleWeights, 'loss'), roll(encounters.rift.lossWeights, 'hp'), 0.999999]);
  assert.equal(hp.after.hp, 1);
});

test('秘境妖兽胜利写回真实技能消耗并奖励修为灵石，低境界奖金不为负', t => {
  const s = session(t);
  realm(s, 33, 'a', { technique: '9801', weapon: '7093', armor: '6091', skill: '8907' });
  const { before, after } = settle(s, [
    roll(encounters.rift.eventWeights, 'battle'), roll(encounters.rift.battleWeights, 'boss'),
    0, 0, 0, 0.5, 0.5, 0.5, 0
  ]);
  assert.equal(after.exp, before.exp + Math.floor(before.exp * 0.01));
  assert.equal(after.hp, before.hp - Math.floor(before.hp * 0.1));
  assert.equal(after.mp, before.mp - Math.floor(before.exp * 0.4));
  assert.equal(after.money, before.money + (1 + 50 - playerRank(before)) * 200000);
  assert.deepEqual(after.inventory, before.inventory);
  const low = session(t);
  realm(low, 3, 'a', { technique: '9001', skill: '8001' });
  const won = settle(low, [roll(encounters.rift.eventWeights, 'battle'), roll(encounters.rift.battleWeights, 'boss'), 0, 0, 0]);
  assert.ok(won.after.exp > won.before.exp);
  assert.equal(won.after.money, won.before.money);
});

test('秘境战败最低保留1气血且无修为奖励，零攻击长战平局也正常退出', t => {
  const s = session(t);
  const lost = settle(s, [roll(encounters.rift.eventWeights, 'battle'), roll(encounters.rift.battleWeights, 'boss'), 0, 0, 0]);
  assert.equal(lost.after.hp, 1);
  assert.equal(lost.after.mp, lost.before.mp);
  assert.equal(lost.after.exp, lost.before.exp);
  assert.equal(lost.after.money, lost.before.money + 50000);
  const draw = session(t);
  draw.patchPlayer(player => { player.exp = 1; player.hp = 1; player.mp = 0; });
  const tied = settle(draw, [roll(encounters.rift.eventWeights, 'battle'), roll(encounters.rift.battleWeights, 'boss'), 0, 0, 0]);
  assert.deepEqual(riftResources(tied.after), { ...riftResources(tied.before), money: tied.before.money + 50000 });
});

test('邪魔没有当日签到活跃者不生成，同批次签到不追溯生成，下一30分钟才出现', t => {
  const s = session(t);
  s.patchWorld(world => { world.bossGeneratedAt = null; });
  s.run('邪魔查询');
  assert.deepEqual(s.world().bosses, []);
  assert.equal(s.world().bossGeneratedAt, s.now());
  s.run('修仙签到');
  s.run('邪魔查询');
  assert.deepEqual(s.world().bosses, []);
  s.advance(BOSS_INTERVAL - 1);
  s.run('邪魔查询');
  assert.equal(s.world().bosses.length, 0);
  s.advance(1);
  s.run('邪魔查询');
  const generated = s.world().bosses;
  assert.equal(generated.length, 1);
  assert.equal(generated[0].realm, 0);
  assert.equal(generated[0].maxHp, 5000);
  assert.equal(generated[0].money, 25);
});

test('邪魔补批次优先最低实际境界和未覆盖大境界中期，并能覆盖最高境界', t => {
  const s = session(t);
  s.run('我要修仙', 'b');
  s.run('我要修仙', 'c');
  for (const [id, index] of [['a', 1], ['b', 4], ['c', data.realms.length - 1]]) {
    realm(s, index, id);
    s.patchPlayer(player => { player.signDate = dayKey(s.now()); }, id);
  }
  s.advance(3 * BOSS_INTERVAL);
  s.run('邪魔查询');
  assert.deepEqual(s.world().bosses.map(value => value.realm), [1, 5, data.realms.length - 1]);
  const first = s.world().bosses[0];
  assert.equal(first.maxHp, data.realms[1].exp * 50);
  assert.equal(first.attack, data.realms[1].exp * 0.2);
  assert.equal(first.mp, data.realms[1].exp * 20);
  s.advance(BOSS_INTERVAL);
  s.random([], 0.999999);
  s.run('邪魔查询');
  assert.equal(s.world().bosses[3].realm, data.realms.length - 1);
});

test('补批次从已覆盖最低境界取中期，生成上限10并且未刷新批次不重复生成', t => {
  const s = session(t);
  realm(s, 1);
  s.patchPlayer(player => { player.signDate = dayKey(s.now()); });
  s.advance(20 * BOSS_INTERVAL);
  s.run('邪魔查询');
  assert.equal(s.world().bosses.length, 10);
  assert.deepEqual(s.world().bosses.map(value => value.realm), [1, ...Array(9).fill(2)]);
  const full = s.world();
  s.run('邪魔查询');
  assert.deepEqual(s.world(), full);
  s.advance(BOSS_INTERVAL);
  s.run('邪魔查询');
  assert.equal(s.world().bosses.length, 10);
  assert.equal(s.world().bossGeneratedAt, s.now());
  assert.deepEqual(s.world().bosses, full.bosses);
});

test('已覆盖江湖境也能补批次，昨日签到不计作今日活跃者', t => {
  const s = session(t);
  s.patchPlayer(player => { player.signDate = dayKey(s.now()); });
  s.advance(2 * BOSS_INTERVAL);
  s.run('邪魔查询');
  assert.deepEqual(s.world().bosses.map(value => value.realm), [0, 0]);
  s.setTime('2026-11-14T01:00:00Z');
  s.run('邪魔查询');
  assert.equal(s.world().bosses.length, 2);
});

test('邪魔无效格式、非法编号和重伤均不扣资源、不改Boss或积分', t => {
  const s = session(t);
  s.patchWorld(world => { world.bosses = [boss(0)]; });
  for (const text of ['讨伐邪魔', '讨伐邪魔x', '讨伐邪魔0', '讨伐邪魔-1', '讨伐邪魔1.5', '讨伐邪魔9007199254740992', '讨伐邪魔2']) {
    unchanged(s, () => s.run(text));
  }
  s.patchPlayer(player => { player.hp = player.exp / 10; });
  unchanged(s, () => s.run('讨伐邪魔 1'));
});

test('邪魔战败保留持续气血和剩余赏金，另一玩家继续真实扣血与按实际伤害分奖', t => {
  const s = session(t);
  s.run('我要修仙', 'b');
  realm(s, 3);
  realm(s, 3, 'b');
  s.patchWorld(world => { world.bosses = [boss(3)]; });
  const beforeA = s.player();
  const beforeB = s.player('b');
  s.run('讨伐邪魔1');
  const a = s.player();
  assert.equal(a.hp, 1);
  assert.equal(a.exp, 3001);
  assert.equal(a.money - beforeA.money, 7);
  assert.equal(a.bossPoints, 2);
  assert.deepEqual(a.inventory, beforeA.inventory);
  assert.equal(s.world().bosses[0].hp, 148500);
  assert.equal(s.world().bosses[0].money, 743);
  s.run('讨伐邪魔 1', 'b');
  assert.equal(s.world().bosses[0].hp, 147000);
  assert.equal(s.world().bosses[0].money, 736);
  assert.equal(s.player('b').money - beforeB.money, 7);
  assert.equal(s.player('b').bossPoints, 2);
  assert.equal(a.money - beforeA.money + s.player('b').money - beforeB.money + s.world().bosses[0].money, 750);
  s.patchPlayer(player => { player.hp = stats(player).maxHp; });
  s.patchWorld(world => { world.bosses[0].hp = 300; });
  const before = s.player();
  s.run('讨伐邪魔1');
  assert.equal(s.world().bosses.length, 0);
  assert.equal(s.player().money, before.money + 736);
  assert.equal(s.player().exp, before.exp + 184);
  assert.equal(s.player().hp, before.hp);
  assert.equal(s.player().bossPoints, before.bossPoints + 2);
  assert.equal(s.player().inventory['1105'], (before.inventory['1105'] ?? 0) + 1);
});

test('高境界讨伐临时按玩家境界缩放，战后还原原Boss尺度与剩余比例而不永久改攻击', t => {
  const s = session(t);
  realm(s, 4);
  const original = boss(1, { hp: 25000 });
  s.patchWorld(world => { world.bosses = [original]; });
  const before = s.player();
  s.run('讨伐邪魔1');
  assert.deepEqual(s.world().bosses[0], { ...original, hp: 24500, money: 245 });
  assert.equal(s.player().hp, 1);
  assert.equal(s.player().money, before.money + 5);
  assert.equal(s.player().exp, before.exp + 1);
  assert.equal(s.player().bossPoints, before.bossPoints + 2);
  s.patchPlayer(player => { player.hp = stats(player).maxHp; });
  s.patchWorld(world => { world.bosses[0].hp = 1; });
  const reward = s.player();
  s.run('讨伐邪魔1');
  assert.equal(s.world().bosses.length, 0);
  assert.equal(s.player().money, reward.money + 245);
  assert.equal(s.player().inventory['1105'], 1);
});

for (const index of [0, 40, data.realms.length - 1]) {
  test(`邪魔境界${index}正确使用低阶或高阶减伤和真实奖励尺度`, t => {
    const s = session(t);
    realm(s, index);
    const original = boss(index);
    s.patchWorld(world => { world.bosses = [original]; });
    const before = s.player();
    const rounds = Math.ceil(before.hp / original.attack);
    const raw = Math.floor(before.exp / 10);
    const damage = Math.floor(raw * (index === 0 ? 1 : 0.65)) * rounds;
    const money = Math.floor(original.money * damage / original.hp);
    s.run('讨伐邪魔1');
    assert.equal(s.world().bosses[0].hp, original.hp - damage);
    assert.equal(s.world().bosses[0].money, original.money - money);
    assert.equal(s.player().money, before.money + money);
    assert.equal(s.player().exp, before.exp + Math.floor(money / 4));
    assert.equal(s.player().hp, 1);
    assert.equal(s.player().bossPoints, Math.max(2, Math.floor(damage / original.maxHp * (30 + 2 * index))));
  });
}

test('完整高阶邪魔击杀奖励实际伤害积分、全部赏金、修为和真实丹药，可立即兑换商品1', t => {
  const s = session(t);
  realm(s, 40);
  s.patchPlayer(player => {
    player.pillTotals['2017'] = 250000;
    player.attackBonus = items.get('2017').buff * player.pillTotals['2017'];
  });
  const original = boss(40);
  s.patchWorld(world => { world.bosses = [original]; });
  const before = s.player();
  s.run('讨伐邪魔1');
  const killed = s.player();
  assert.equal(s.world().bosses.length, 0);
  assert.equal(killed.hp, before.hp);
  assert.equal(killed.mp, before.mp);
  assert.equal(killed.money, before.money + original.money);
  assert.equal(killed.exp, before.exp + Math.floor(original.money / 4));
  assert.equal(killed.bossPoints, 110);
  assert.equal(killed.inventory['1105'], 1);
  s.run('积分兑换1');
  assert.equal(s.player().bossPoints, 10);
  assert.equal(s.player().inventory['1999'], 1);
  assert.equal(s.player().inventory['1105'], 1);
  assert.equal(s.player().money, killed.money);
});

test('积分查询不消耗，唯一商品兑换精确余额且不足或其他商品原子拒绝', t => {
  const s = session(t);
  for (const text of ['我的积分', '积分查询', '积分兑换1', '积分兑换', '积分兑换2', '积分兑换x', '积分兑换1.0']) {
    unchanged(s, () => s.run(text));
  }
  s.patchPlayer(player => { player.bossPoints = 99; });
  unchanged(s, () => s.run('积分兑换1'));
  s.patchPlayer(player => { player.bossPoints = 200; });
  const before = s.player();
  s.run('积分兑换 1');
  assert.deepEqual(s.player(), { ...before, bossPoints: 100, inventory: { ...before.inventory, '1999': 1 } });
  s.run('积分兑换1');
  assert.equal(s.player().bossPoints, 0);
  assert.equal(s.player().inventory['1999'], 2);
  unchanged(s, () => s.run('积分兑换1'));
});

function assertBossDisplay(message, challenge) {
  const value = text => Number(text.replaceAll(',', ''));
  const vitals = [...message.matchAll(/气血\s*([\d,]+)\s*\/\s*([\d,]+)/gu)]
    .map(match => [value(match[1]), value(match[2])]);
  const attacks = [...message.matchAll(/攻击\s*([\d,]+)/gu)].map(match => value(match[1]));
  assert.ok(vitals.some(([hp, maxHp]) => hp === challenge.hp && maxHp === challenge.maxHp));
  assert.ok(attacks.includes(challenge.attack));
}

for (const [playerRealm, playerExp, bossRealm] of [[0, 1499, 0], [3, 8572, 0], [3, 8572, 4]]) {
  test(`玩家境界${playerRealm}对邪魔${bossRealm}的列表、原公式和三种伤害单位一致`, t => {
    const s = session(t);
    realm(s, playerRealm);
    s.patchPlayer(player => { player.exp = playerExp; player.hp = playerExp; player.mp = Math.floor(playerExp / 2); });
    const original = boss(bossRealm, { name: '衣以' });
    s.patchWorld(world => { world.bosses = [original]; });
    const challenge = playerRealm > bossRealm ? {
      ...original, hp: data.realms[playerRealm].exp * encounters.boss.multipliers.hp,
      maxHp: data.realms[playerRealm].exp * encounters.boss.multipliers.hp,
      attack: data.realms[playerRealm].exp * encounters.boss.multipliers.attack
    } : original;
    const before = s.player();
    const expected = fight(playerFighter(before), bossFighter(challenge), () => 0.5);
    const listing = s.run('邪魔查询');
    assertBossDisplay(listing.message, challenge);
    const result = s.run('讨伐邪魔 1');
    const after = s.player();
    const killed = expected.winner === 'attacker';
    const bossHp = killed ? 0 : Math.max(1, Math.floor(expected.defender.hp / challenge.maxHp * original.maxHp));
    const receipt = after.journey.at(-1);
    assert.equal(receipt.killed, killed);
    assert.equal(receipt.damage, expected.attacker.damageDealt);
    assert.equal(receipt.bossHpLoss, original.hp - bossHp);
    assert.equal(receipt.hpLoss, before.hp - Math.max(1, expected.attacker.hp));
    assert.equal(after.hp, Math.max(1, expected.attacker.hp));
    assert.equal(after.money - before.money, killed ? original.money : Math.floor(original.money * expected.attacker.damageDealt / challenge.hp));
    assert.equal(s.world().bosses.length, killed ? 0 : 1);
    if (!killed) {
      assert.equal(s.world().bosses[0].hp, bossHp);
      assert.equal(s.world().bosses[0].attack, original.attack);
    }
    assertBossDisplay(result.message, challenge);
  });
}

test('秘境三幕立即开放自由行动，严格判定且累计五分由引擎发放宝藏', t => {
  const s = session(t);
  const count = s.world().rift.count;
  const entered = s.run('深入探索');
  assert.match(entered.message, /第1\/3幕/u);
  assert.equal(s.world().rift.count, count - 1);
  assert.equal(s.player().riftAdventure.status, 'awaiting');
  assert.equal(s.player().activity.kind, 'rift');

  const resources = riftResources(s.player());
  const first = s.answer('贴着石壁观察符纹，再用碎石试探雾中脚步。');
  assert.equal(first.reviewRequest.kind, 'rift');
  assert.equal(JSON.parse(first.reviewRequest.prompt).action, '贴着石壁观察符纹，再用碎石试探雾中脚步。');
  assert.deepEqual(riftResources(s.player()), resources);
  assert.equal(s.player().riftAdventure.status, 'judging');

  const invalid = s.resolve(first.reviewRequest, { ...riftDecision(), money: 999999 });
  assert.equal(invalid.error, 'invalid_review');
  assert.deepEqual(riftResources(s.player()), resources);
  assert.equal(s.player().riftAdventure.status, 'judging');
  assert.match(s.resolve(first.reviewRequest, riftDecision()).message, /第2\/3幕/u);

  const second = s.answer('绕开拖痕，先切断残阵最暗的阵纹。');
  assert.match(s.resolve(second.reviewRequest, riftDecision()).message, /第3\/3幕/u);
  const third = s.answer('借崩裂石柱遮蔽，牵制灵影后触碰宝光。');
  s.random([roll(encounters.rift.treasureWeights, 'money'), 0]);
  const settled = s.resolve(third.reviewRequest, riftDecision('mixed'));
  assert.equal(s.player().activity, null);
  assert.equal(s.player().riftAdventure.status, 'settled');
  assert.equal(s.player().riftAdventure.score, 5);
  assert.equal(s.player().journey.at(-1).event, 'agent_treasure');
  assert.ok(s.player().money > resources.money);
  const after = s.player();
  assert.deepEqual(s.resolve(third.reviewRequest, riftDecision('mixed')), settled);
  assert.deepEqual(s.player(), after);
});

test('秘境连续失利走固定损失档，终止后迟到判定不能结算', t => {
  const s = session(t);
  s.run('秘境探索');
  for (let round = 0; round < 3; round++) {
    const request = s.answer(`第${round + 1}幕直接冲过去`).reviewRequest;
    if (round === 2) s.random([roll(encounters.rift.lossWeights, 'money'), 0]);
    s.resolve(request, riftDecision('failure', '你正面撞上禁制，被迫狼狈退开。'));
  }
  assert.equal(s.player().riftAdventure.score, 0);
  assert.equal(s.player().journey.at(-1).event, 'agent_loss');
  assert.equal(s.player().activity, null);

  s.run('秘境探索');
  const pending = s.answer('先观察').reviewRequest;
  const before = s.player();
  s.run('秘境探索终止');
  const cancelled = s.player();
  assert.notDeepEqual(cancelled, before);
  assert.match(s.resolve(pending, riftDecision()).message, /已终止/u);
  assert.deepEqual(s.player(), cancelled);
});

test('深入探索在待行动或判定失败后续接同一秘境，不重复扣次数且三幕仍可结算', t => {
  const s = session(t);
  s.run('深入探索');
  const count = s.world().rift.count;
  const first = s.player();
  assert.equal(s.run('深入探索').message, first.riftAdventure.promptMessage);
  assert.deepEqual(s.player(), first);
  assert.equal(s.world().rift.count, count);
  const request = s.answer('观察灵雾再沿石门边缘通行').reviewRequest;
  assert.equal(s.resolve(request, { outcome: 'unknown' }).error, 'invalid_review');
  const pending = s.player();
  const retry = s.run('深入探索').reviewRequest;
  assert.equal(retry.requestId, request.requestId);
  assert.equal(retry.revision, request.revision);
  assert.equal(JSON.parse(retry.prompt).action, JSON.parse(request.prompt).action);
  assert.deepEqual(s.player(), pending);
  assert.equal(s.world().rift.count, count);
  s.resolve(retry, riftDecision());
  s.resolve(s.answer('试探阵眼后沿石廊通过').reviewRequest, riftDecision());
  s.random([roll(encounters.rift.treasureWeights, 'money'), 0]);
  const final = s.resolve(s.answer('借石柱牵制灵影再取宝光').reviewRequest, riftDecision());
  assert.equal(final.handled, true);
  assert.equal(s.player().activity, null);
  assert.equal(s.player().riftAdventure.status, 'settled');
  assert.equal(s.player().journey.at(-1).type, 'rift');
});

test('轻历练与深入秘境互斥提示续玩，免费取消轻历练后可进入且不重扣旧入口', t => {
  const s = session(t);
  const request = s.run('历练').reviewRequest;
  s.resolve(request, { title: '竹林求援', description: '巡山弟子被灵雾困住，正招手请你辨明气流。', clues: ['巡山弟子被灵雾困住', '辨明气流'], choices: ['用竹叶试探气流', '向弟子问路', '冲入紊乱灵雾'] });
  const adventure = s.player().adventure;
  const count = s.world().rift.count;
  const reply = s.run('深入探索');
  assert.ok(reply.message.includes(adventure.promptMessage));
  assert.deepEqual(s.player().adventure, adventure);
  assert.equal(s.player().activity, null);
  assert.equal(s.world().rift.count, count);
  s.run('取消历练');
  s.run('深入探索');
  const before = s.player();
  s.run('历练');
  assert.deepEqual(s.player(), before);
  assert.equal(s.world().rift.count, count - 1);
});

for (const status of ['generating', 'awaiting', 'judging']) {
  test(`深入秘境免费放下${status}修炼异象，行动转交秘境且迟到异象不生效`, t => {
    const s = session(t);
    let request;
    s.patchPlayer(player => {
      const context = { player, now: s.now(), random: () => 0.5 };
      offerCultivationEvent(context, 'insight');
      request = context.reviewRequest;
    });
    if (status !== 'generating') s.resolve(request, { title: '丹田微雨', description: '丹田深处泛起微凉，窗外滴水似与吐纳相合。你可观察这缕气机，也可平稳收息。', clues: ['丹田深处泛起微凉', '窗外滴水似与吐纳相合'], choices: ['察看气机去向', '随滴水平稳吐纳', '强行截断气机'] });
    if (status === 'judging') request = s.answer('我先察看气机流向').reviewRequest;
    const before = s.player();
    const count = s.world().rift.count;
    s.run('深入探索');
    const entered = s.player();
    assert.equal(entered.adventure, null);
    assert.equal(entered.activity.kind, 'rift');
    assert.equal(entered.cultivationEventAt, before.cultivationEventAt);
    assert.equal(entered.adventureReadyAt, before.adventureReadyAt);
    assert.deepEqual(riftResources(entered), riftResources(before));
    assert.equal(s.world().rift.count, count - 1);
    assert.equal(s.answer('沿石门边缘察看符纹').reviewRequest.kind, 'rift');
    const pending = s.player();
    const late = status === 'judging'
      ? { outcome: 'success', risk: 'safe', feedback: '你观察气机流向，呼吸渐渐平稳，窗外滴水与吐纳重新合拍。' }
      : { title: '丹田微雨', description: '丹田里一缕清凉渐渐散开。', clues: ['丹田里一缕清凉', '清凉渐渐散开'], choices: ['察看气机', '平稳收息', '强行截断气机'] };
    assert.equal(s.resolve(request, late).handled, false);
    assert.deepEqual(s.player(), pending);
  });
}

test('秘境次数不足时回滚放下异象，仍可续接原请求且资源无损', t => {
  const s = session(t);
  let request;
  s.patchPlayer(player => {
    const context = { player, now: s.now(), random: () => 0.5 };
    offerCultivationEvent(context, 'deviation');
    request = context.reviewRequest;
  });
  s.patchWorld(world => { world.rift.count = 0; });
  const before = s.player();
  s.run('秘境探索');
  assert.deepEqual(s.player(), before);
  assert.equal(s.player().activity, null);
  assert.deepEqual(s.run('修炼事件').reviewRequest, request);
});

function assertRiftDisplay(s, result) {
  const adventure = s.player().riftAdventure;
  assert.equal(adventure.status, 'awaiting');
  assert.deepEqual(result.sceneImage, {
    kind: 'rift', adventureId: adventure.id, sceneId: adventure.scene.id, round: adventure.round,
    title: adventure.scene.title, description: adventure.scene.description
  });
  assert.ok(result.message.includes(adventure.scene.title));
  assert.ok(result.message.includes(adventure.scene.description));
  assert.equal(new Set(adventure.scene.choices).size, 3);
  for (const choice of result.choices) {
    assert.ok(Array.from(choice.label).length <= 10);
    assert.doesNotMatch(choice.label, /正确|安全|收益|保证/u);
  }
}

test('所有真实故事及成败分支展示三行动，按钮、编号和完整标签送入同一判定', t => {
  const visited = new Set();
  for (let story = 0; story < RIFT_STORY_IDS.length; story++) {
    for (const outcome of ['success', 'mixed', 'failure']) {
      const s = session(t);
      s.random([(story + 0.5) / RIFT_STORY_IDS.length, 0.2, 0.8]);
      let display = s.run('深入探索');
      assert.equal(s.player().riftAdventure.storyId, RIFT_STORY_IDS[story]);
      for (let round = 0; round < 3; round++) {
        assertRiftDisplay(s, display);
        visited.add(display.sceneImage.sceneId);
        const index = (story + round) % 3;
        const shown = display.choices[index];
        const before = riftResources(s.player());
        const request = s.run(round === 0 ? shown.command : round === 1 ? String(index + 1) : shown.label).reviewRequest;
        assert.equal(request.kind, 'rift');
        const facts = JSON.parse(request.prompt);
        assert.equal(facts.action, shown.label);
        assert.equal(facts.scene.id, display.sceneImage.sceneId);
        assert.equal(facts.scene.description, display.sceneImage.description);
        assert.deepEqual(riftResources(s.player()), before);
        display = s.resolve(request, riftDecision(outcome));
        assert.equal(s.player().riftAdventure.history.at(-1).action, shown.label);
        if (round < 2) assert.deepEqual(riftResources(s.player()), before);
        else {
          assert.equal(s.player().riftAdventure.status, 'settled');
          assert.equal(s.player().riftAdventure.score, ({ success: 2, mixed: 1, failure: 0 })[outcome] * 3);
          assert.equal(display.sceneImage, undefined);
        }
      }
    }
  }
  assert.equal(visited.size, RIFT_STORY_IDS.length * 7);
});

test('场景动作只在新幕打乱一次，同题不同排列可执行，重开数据库与续接编号稳定', t => {
  const a = session(t);
  const b = session(t);
  a.random([0, 0, 0]); b.random([0, 0.999999, 0.999999]);
  const first = a.run('深入探索');
  const second = b.run('深入探索');
  assert.equal(first.sceneImage.sceneId, second.sceneImage.sceneId);
  const labels = first.choices.map(choice => choice.label);
  const otherLabels = second.choices.map(choice => choice.label);
  assert.notDeepEqual(labels, otherLabels);
  assert.deepEqual(new Set(labels), new Set(otherLabels));
  a.random([], 0.999999); a.reopen();
  assert.deepEqual(a.run('深入探索').choices, first.choices);
  const request = a.run('1').reviewRequest;
  assert.equal(JSON.parse(request.prompt).action, labels[0]);
  const alternate = b.run('1').reviewRequest;
  assert.equal(JSON.parse(alternate.prompt).action, otherLabels[0]);
  assert.notEqual(JSON.parse(request.prompt).action, JSON.parse(alternate.prompt).action);
});

test('每个展示动作的按钮与自由短句在三种判定下给出相同结算，不内置正确位置', t => {
  for (let index = 0; index < 3; index++) {
    for (const outcome of ['success', 'mixed', 'failure']) {
      const button = session(t);
      const free = session(t);
      const a = button.run('深入探索');
      const b = free.run('深入探索');
      assert.deepEqual(a.choices.map(choice => choice.label), b.choices.map(choice => choice.label));
      let first;
      for (let round = 0; round < 3; round++) {
        const display = round === 0 ? a : button.run('深入探索');
        const label = display.choices[index].label;
        const chosen = button.run(display.choices[index].command).reviewRequest;
        const written = free.run(`秘境行动 ${label}`).reviewRequest;
        assert.deepEqual(JSON.parse(chosen.prompt), JSON.parse(written.prompt));
        if (round === 0) first = chosen;
        button.random([], 0.5); free.random([], 0.5);
        const chosenResult = button.resolve(chosen, riftDecision(outcome));
        const freeResult = free.resolve(written, riftDecision(outcome));
        assert.equal(chosenResult.message, freeResult.message);
        assert.deepEqual(riftResources(button.player()), riftResources(free.player()));
        assert.equal(button.player().riftAdventure.score, free.player().riftAdventure.score);
        assert.deepEqual(button.player().riftAdventure.history, free.player().riftAdventure.history);
      }
      const settled = button.player();
      const replay = button.resolve(first, riftDecision('success'));
      assert.equal(replay.sceneImage, undefined);
      assert.equal(replay.choices, undefined);
      assert.deepEqual(button.player(), settled);
    }
  }
});

test('第四及非法编号不变成行动，普通聊天和其他玩法不抢秘境，judging只续接原动作', t => {
  const s = session(t);
  const display = s.run('深入探索');
  const before = s.player();
  for (const input of ['4', '0', '-1', '1.5', '99']) {
    assert.equal(s.run(input).handled, false);
    assert.equal(s.answer(input).reviewRequest, undefined);
    assert.equal(s.run(`秘境行动 ${input}`).reviewRequest, undefined);
    assert.deepEqual(s.player(), before);
  }
  for (const input of ['今天吃什么', '我在用电脑', '你看天气了吗']) assert.equal(s.run(input).handled, false);
  for (const input of ['状态', '我的背包', '秘境帮助', '秘境查询', '我的积分']) {
    const result = s.answer(input);
    assert.equal(result.handled, true);
    assert.equal(result.reviewRequest, undefined);
    assert.equal(result.sceneImage, undefined);
    assert.deepEqual(s.player().riftAdventure, before.riftAdventure);
  }
  const action = '先停步辨认门上锁纹，再向守门者问路';
  const request = s.run(`秘境行动 ${action}`).reviewRequest;
  assert.equal(JSON.parse(request.prompt).action, action);
  const pending = s.player();
  const retry = s.answer('改成强闯铜门');
  assert.deepEqual(retry.reviewRequest, request);
  assert.equal(retry.sceneImage, undefined);
  assert.ok(retry.choices.every(choice => !/^秘境行动/u.test(choice.command)));
  assert.equal(s.run(display.choices[0].command).reviewRequest, undefined);
  assert.deepEqual(s.player(), pending);
  const query = s.answer('我的背包');
  assert.equal(query.reviewRequest, undefined);
  assert.deepEqual(s.player(), pending);
});

test('场景按钮绑定玩家、群、冒险与幕数，旧按钮不能替新幕或重开冒险行动', t => {
  const s = session(t);
  s.run('我要修仙', 'b');
  const old = s.run('深入探索');
  s.run('深入探索', 'b');
  const owner = s.player();
  const other = s.player('b');
  assert.equal(s.run(old.choices[0].command, 'b').reviewRequest, undefined);
  assert.equal(s.run(old.choices[0].command, 'a', 'other-group').reviewRequest, undefined);
  assert.deepEqual(s.player(), owner);
  assert.deepEqual(s.player('b'), other);
  for (const command of [
    old.choices[0].command.replace(/1$/u, '4'),
    `秘境行动 ${old.sceneImage.adventureId} -1 1`,
    `秘境行动 ${old.sceneImage.adventureId} 0.5 1`,
    `秘境行动 ${old.sceneImage.adventureId} 0`
  ]) {
    assert.equal(s.run(command).reviewRequest, undefined);
    assert.deepEqual(s.player(), owner);
  }
  const request = s.run(old.choices[0].command).reviewRequest;
  s.resolve(request, riftDecision('mixed'));
  const next = s.player();
  assert.equal(s.run(old.choices[1].command).reviewRequest, undefined);
  assert.deepEqual(s.player(), next);
  s.run('秘境探索终止');
  const restarted = s.run('深入探索');
  assert.notEqual(restarted.sceneImage.adventureId, old.sceneImage.adventureId);
  const current = s.player();
  assert.equal(s.run(old.choices[2].command).reviewRequest, undefined);
  assert.deepEqual(s.player(), current);
});

test('旧在途题面只补建议，重开数据库保持编号、历史、计数与资产，judging保留原动作', t => {
  const s = session(t);
  s.run('深入探索');
  const first = s.answer('沿可见地势试探').reviewRequest;
  s.resolve(first, riftDecision('mixed'));
  s.patchPlayer(player => {
    player.riftAdventure.scene = { id: 'ward', title: '残阵岔路', description: '前路被残缺禁阵截断，左侧石廊传来水声，阵眼忽明忽暗。' };
    player.riftAdventure.promptMessage = '旧版题面';
  });
  const old = s.player();
  const count = s.world().rift.count;
  s.reopen();
  const resumed = s.run('深入探索');
  assertRiftDisplay(s, resumed);
  const migrated = s.player();
  const { choices, ...scene } = migrated.riftAdventure.scene;
  assert.deepEqual(scene, old.riftAdventure.scene);
  for (const key of ['id', 'revision', 'round', 'maxRounds', 'score', 'history', 'receipts', 'pendingAction']) {
    assert.deepEqual(migrated.riftAdventure[key], old.riftAdventure[key]);
  }
  assert.deepEqual(riftResources(migrated), riftResources(old));
  assert.equal(s.world().rift.count, count);
  s.reopen();
  assert.deepEqual(s.run('深入探索'), resumed);
  assert.deepEqual(s.player(), migrated);
  const request = s.run('2').reviewRequest;
  assert.equal(JSON.parse(request.prompt).action, choices[1]);
  assert.deepEqual(JSON.parse(request.prompt).scene, migrated.riftAdventure.scene);
  s.reopen();
  const pending = s.player();
  assert.deepEqual(s.run('深入探索').reviewRequest, request);
  assert.deepEqual(s.player(), pending);
});

test('场景保留帮助退出入口，元数据不随回执、查询或退出附带', t => {
  const s = session(t);
  const entered = s.run('深入探索');
  assertRiftDisplay(s, entered);
  assert.ok(entered.choices.some(choice => choice.command === '秘境帮助'));
  assert.ok(entered.choices.some(choice => choice.command === '秘境探索终止'));
  const resumed = s.run('深入探索');
  assertRiftDisplay(s, resumed);
  const help = s.run('秘境帮助');
  assert.equal(help.sceneImage, undefined);
  const request = s.run(entered.choices[0].command).reviewRequest;
  const next = s.resolve(request, riftDecision());
  assertRiftDisplay(s, next);
  const before = s.player();
  const repeated = s.resolve(request, riftDecision('failure'));
  assert.equal(repeated.message, next.message);
  assert.equal(repeated.sceneImage, undefined);
  assert.equal(repeated.choices, undefined);
  assert.deepEqual(s.player(), before);
  for (const input of ['秘境查询', '我的状态', '我的背包', '秘境帮助']) assert.equal(s.run(input).sceneImage, undefined);
  assert.equal(s.run('秘境探索终止').sceneImage, undefined);
});

test('自由文本按200字边界原样送判定，超长不推进秘境也不出场景图', t => {
  const s = session(t);
  s.run('深入探索');
  const before = s.player();
  const rejected = s.answer('察'.repeat(201));
  assert.equal(rejected.reviewRequest, undefined);
  assert.equal(rejected.sceneImage, undefined);
  assert.deepEqual(s.player(), before);
  const action = '察'.repeat(200);
  const accepted = s.answer(`  ${action}  `);
  assert.equal(JSON.parse(accepted.reviewRequest.prompt).action, action);
  assert.equal(s.player().riftAdventure.revision, before.riftAdventure.revision + 1);
});
