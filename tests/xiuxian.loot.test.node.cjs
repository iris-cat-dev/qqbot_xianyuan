'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');
const { data, items, playerRank, stats, MINUTE } = require('../src/rules');
const { grantRealmLoot } = require('../src/loot');
const encounterData = require('../data/encounter-data.json');
const { RIFT_STORY_IDS, LEGACY_RIFT_STORY_ID, riftStoryScene, riftStoryEnding } = require('../src/rift-stories');

const SCENE = { title: '药谷灵雾', description: '一位采药弟子请你带他回谷口。左侧竹叶朝谷口浮动，右侧乱流会割伤皮肤。', clues: ['竹叶朝谷口浮动', '右侧乱流会割伤皮肤'], choices: ['沿竹叶方向引路', '向弟子问路', '冲进右侧乱流'] };
const actionDecision = (outcome = 'success') => ({ outcome, risk: 'safe', feedback: outcome === 'success' ? '你沿山路查看气流，带弟子回到谷口。' : outcome === 'mixed' ? '你辨明了谷口的方向，弟子仍需绕过前方乱流。' : '你没有找到通往谷口的路，弟子仍在原地。' });
const riftDecision = (outcome = 'success') => ({ outcome, reason: '行动借助可见地势化解眼前危机。', narrative: '你借石柱遮护，顺着平缓气流通过。' });

function roll(weights, key) {
  let sum = 0;
  const total = Object.values(weights).reduce((a, b) => a + b, 0);
  for (const [name, weight] of Object.entries(weights)) {
    if (name === key) return (sum + weight / 2) / total;
    sum += weight;
  }
  throw new Error(`缺少概率项：${key}`);
}

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'xiuxian-loot-'));
  const databasePath = join(directory, 'game.sqlite');
  let now = Date.parse('2026-11-14T01:00:00Z');
  let values = [];
  let fallback = 0;
  let calls = 0;
  const options = { databasePath, now: () => now, random: () => { calls++; return values.length ? values.shift() : fallback; } };
  let game = createGame(options);
  t.after(() => { game.close(); rmSync(directory, { recursive: true, force: true }); });
  function stored(action) {
    const store = openStore(databasePath);
    try { return action(store); } finally { store.close(); }
  }
  const s = {
    run(text, userId = 'a', groupId = 'group', answer = false) { return game.handleCommand({ text, userId, groupId, nickname: userId, answer }); },
    resolve(request, review, userId = 'a', groupId = 'group') {
      return game.resolveReview({ userId, groupId, kind: request.kind, requestId: request.requestId, revision: request.revision, review });
    },
    player(userId = 'a', groupId = 'group') { return game.getPlayer(groupId, userId); },
    patch(change, userId = 'a', groupId = 'group') {
      stored(store => { const player = store.get(groupId, userId); change(player); store.save(groupId, player); });
    },
    world() { return stored(store => store.getWorld('group')); },
    prepareRift(rank = 1) {
      stored(store => {
        const world = store.getWorld('group');
        world.rift = { name: rank === 5 ? '黑水湖' : '东玄域', rank, count: 30, time: 60 };
        world.riftGeneratedAt = Math.floor((now - 6 * 60 * MINUTE) / (24 * 60 * MINUTE)) * (24 * 60 * MINUTE) + 6 * 60 * MINUTE;
        world.bossGeneratedAt = Math.floor(now / (30 * MINUTE)) * (30 * MINUTE);
        store.saveWorld('group', world);
      });
    },
    realm(index) {
      s.patch(player => {
        player.realm = index; player.exp = data.realms[index].exp; player.trainingAt = now;
        const attributes = stats(player); player.hp = attributes.maxHp; player.mp = attributes.maxMp;
      });
    },
    open() { const request = s.run('历练').reviewRequest; assert.ok(request); return s.resolve(request, SCENE); },
    random(next = [], defaultValue = 0) { values = [...next]; fallback = defaultValue; calls = 0; },
    calls() { return calls; },
    reopen() { game.close(); game = createGame(options); },
    advance(amount) { now += amount; }
  };
  s.run('我要修仙');
  s.prepareRift();
  return s;
}

function nearestRank(kind, realm) {
  const rank = playerRank({ realm });
  const candidates = [...items.values()].filter(item => item.kind === kind && Number(item.rank) >= rank);
  return candidates.length ? Math.min(...candidates.map(item => Number(item.rank))) : null;
}

function assertGains(before, after, message, herbCount, gearCount) {
  const receipt = after.journey.at(-1);
  const gains = receipt.itemGains;
  assert.equal(gains.filter(gain => gain.kind === 'herb').reduce((sum, gain) => sum + gain.count, 0), herbCount);
  assert.equal(gains.filter(gain => ['weapon', 'armor'].includes(gain.kind)).reduce((sum, gain) => sum + gain.count, 0), gearCount);
  const inventory = { ...before.inventory };
  for (const gain of gains) {
    const item = items.get(gain.id);
    assert.ok(item);
    assert.equal(gain.name, item.name);
    assert.equal(gain.kind, item.kind);
    assert.equal(gain.rank, Number(item.rank));
    if (['herb', 'weapon', 'armor'].includes(item.kind)) assert.equal(gain.rank, nearestRank(item.kind, before.realm));
    inventory[gain.id] = (inventory[gain.id] ?? 0) + gain.count;
  }
  assert.deepEqual(after.inventory, inventory);
  assert.deepEqual(after.equipment, before.equipment);
}

test('全部56境界的药材法器防具只选能用最近数值rank，首尾目录诚实处理', () => {
  for (let realm = 0; realm < data.realms.length; realm++) {
    for (const kind of ['herb', 'weapon', 'armor']) {
      for (const value of [0, 0.999999]) {
        const player = { realm, inventory: {} };
        let calls = 0;
        const gain = grantRealmLoot({ player, random: () => { calls++; return value; } }, kind, 1);
        const nearest = nearestRank(kind, realm);
        assert.notEqual(nearest, null);
        assert.equal(gain.rank, nearest); assert.equal(calls, 1);
        assert.equal(player.inventory[gain.id], 1);
        assert.equal(items.get(gain.id).kind, kind);
        assert.ok(gain.rank >= playerRank(player));
        assert.ok(gain.rank - playerRank(player) <= (kind === 'herb' ? 5 : 2));
      }
    }
  }
  assert.equal(nearestRank('herb', 0), 56);
  assert.equal(nearestRank('weapon', 0), 56);
  assert.equal(nearestRank('armor', 0), 56);
  assert.equal(nearestRank('weapon', 3), 55);
  assert.equal(nearestRank('weapon', 4), 52);
  assert.equal(nearestRank('herb', 6), 55);
  assert.equal(nearestRank('herb', 7), 49);
  assert.equal(nearestRank('herb', 55), 1);
  assert.equal(nearestRank('weapon', 55), 1);
  assert.equal(nearestRank('armor', 55), 1);
});

test('全部境界真实按钮与自由行动取得最近药材，成事原收益险过半收益且重复不发', t => {
  const s = fixture(t);
  for (let realm = 0; realm < data.realms.length; realm++) {
    s.realm(realm);
    const opened = s.open();
    const before = s.player();
    s.random([], 0.999999);
    let result;
    let request;
    if (realm % 2 === 0) {
      request = s.run(opened.choices.find(choice => choice.label === SCENE.choices[0]).command).reviewRequest;
      assert.deepEqual(s.player().inventory, before.inventory);
      result = s.resolve(request, actionDecision());
    }
    else {
      request = s.run('我先沿谷口察看气流，再向弟子问路', 'a', 'group', true).reviewRequest;
      result = s.resolve(request, actionDecision('mixed'));
    }
    const after = s.player();
    assertGains(before, after, result.message, 1, 0);
    assert.equal(after.money - before.money, realm % 2 === 0 ? before.adventure.options[0].moneyGain : Math.floor(before.adventure.options[0].moneyGain / 2));
    assert.equal(after.hp, before.hp);
    assert.equal(after.mp, before.mp);
    assert.equal(s.calls(), 1);
    assert.deepEqual(after.adventure.itemGains, after.journey.at(-1).itemGains);
    assert.equal(s.resolve(request, actionDecision()).message, result.message);
    s.run('历练 1');
    assert.deepEqual(s.player(), after);
    s.run('历练结果');
    assert.deepEqual(s.player(), after);
    if (realm === 55) assert.equal(after.adventure.itemGains[0].rank, 1);
    s.advance(15 * MINUTE);
  }
});

for (const realm of [0, 1, 3, 4, 7, 28, 29, 30, 31, 32, 55]) {
  test(`境界${realm}三幕成功五分保底药材装备，原灵石与资源规则不变`, t => {
    const s = fixture(t);
    s.realm(realm);
    s.prepareRift(5);
    s.run('深入探索');
    const before = s.player();
    const count = s.world().rift.count;
    let finalRequest;
    let result;
    for (const outcome of ['success', 'mixed', 'success']) {
      finalRequest = s.run('借地势观察阵纹再沿安全边缘通行', 'a', 'group', true).reviewRequest;
      s.random([roll(encounterData.rift.treasureWeights, 'money'), 0, 0.999999, realm % 2 ? 0 : 0.999999, 0]);
      result = s.resolve(finalRequest, riftDecision(outcome));
    }
    const after = s.player();
    assert.equal(after.riftAdventure.score, 5);
    assert.equal(after.journey.at(-1).event, 'agent_treasure');
    assertGains(before, after, result.message, 3, 1);
    assert.equal(after.money - before.money, 600000);
    assert.equal(after.exp, before.exp); assert.equal(after.hp, before.hp); assert.equal(after.mp, before.mp);
    assert.equal(s.world().rift.count, count);
    assert.deepEqual(after.riftAdventure.itemGains, after.journey.at(-1).itemGains);
    s.random([], 0.999999);
    assert.deepEqual(s.resolve(finalRequest, riftDecision('failure')), result);
    s.run('秘境结算');
    assert.deepEqual(s.player(), after);
  });
}

for (const kind of ['weapon', 'armor']) {
  for (const realm of [0, 1, 3, 4, 28, 31, 55]) {
    test(`旧秘境境界${realm}/${kind}高层次不抬升掉落rank，主奖装备仅一件`, t => {
      const s = fixture(t);
      s.realm(realm); s.prepareRift(5); s.run('秘境探索');
      s.patch(player => { player.riftAdventure = null; }); // 旧存档仅含活动快照。
      s.advance(60 * MINUTE);
      const before = s.player();
      s.random([roll(encounterData.rift.eventWeights, 'treasure'), roll(encounterData.rift.treasureWeights, kind), 0.999999, 0]);
      const result = s.run('秘境结算');
      const after = s.player();
      assertGains(before, after, result.message, 3, 1);
      assert.equal(after.journey.at(-1).itemGains.find(gain => gain.kind === kind).rank, nearestRank(kind, realm));
      assert.equal(after.money, before.money); assert.equal(after.exp, before.exp); assert.equal(after.hp, before.hp); assert.equal(after.mp, before.mp);
      s.run('秘境结算'); assert.deepEqual(s.player(), after);
    });
  }
}

test('失败取消非法JSON及异玩家回写都不发药材，恢复同一行动仅发一次', t => {
  const s = fixture(t);
  s.run('我要修仙', 'b'); s.run('我要修仙', 'a', 'other');
  s.open();
  let before = s.player();
  s.random([], 0.65);
  const failedAction = s.run('历练 2').reviewRequest;
  s.resolve(failedAction, actionDecision('failure'));
  assert.deepEqual(s.player().inventory, before.inventory);
  assert.deepEqual(s.player().adventure.itemGains, []);
  assert.equal(s.calls(), 0);
  s.advance(15 * MINUTE); s.open();
  const request = s.run('先查看退路', 'a', 'group', true).reviewRequest;
  before = s.player();
  const b = s.player('b'); const other = s.player('a', 'other');
  s.random([], 0);
  assert.equal(s.resolve(request, { ...actionDecision(), itemId: '7093', count: 99 }).error, 'invalid_review');
  assert.deepEqual(s.player(), before); assert.equal(s.calls(), 0);
  assert.equal(s.resolve(request, actionDecision(), 'b').handled, false);
  assert.equal(s.resolve(request, actionDecision(), 'a', 'other').handled, false);
  assert.deepEqual(s.player('b'), b); assert.deepEqual(s.player('a', 'other'), other);
  assert.deepEqual(s.run('历练').reviewRequest, request);
  s.run('取消历练'); const cancelled = s.player();
  assert.deepEqual(cancelled.inventory, before.inventory);
  assert.equal(s.resolve(request, actionDecision()).handled, false);
  assert.deepEqual(s.player(), cancelled); assert.equal(s.calls(), 0);
  s.advance(15 * MINUTE); s.open();
  const retry = s.run('先查看退路', 'a', 'group', true).reviewRequest;
  const result = s.resolve(retry, actionDecision()); const settled = s.player();
  assert.equal(settled.journey.at(-1).itemGains.length, 1);
  assert.equal(s.resolve(retry, actionDecision()).message, result.message);
  assert.deepEqual(s.player(), settled);
});

test('秘境非法判定和终止不发物品，旧三幕回执仅返回当时消息不补奖', t => {
  const s = fixture(t);
  s.realm(1); s.run('深入探索');
  const pending = s.run('观察阵眼', 'a', 'group', true).reviewRequest;
  const before = s.player();
  s.random();
  assert.equal(s.resolve(pending, { ...riftDecision(), items: ['7093'] }).error, 'invalid_review');
  assert.deepEqual(s.player(), before); assert.equal(s.calls(), 0);
  s.run('秘境探索终止'); const cancelled = s.player();
  s.resolve(pending, riftDecision()); assert.deepEqual(s.player(), cancelled);
  s.run('深入探索');
  let request;
  for (let round = 0; round < 3; round++) {
    request = s.run('沿地势安全通过', 'a', 'group', true).reviewRequest;
    s.random([roll(encounterData.rift.treasureWeights, 'money'), 0]);
    s.resolve(request, riftDecision());
  }
  s.patch(player => {
    player.inventory = { ...before.inventory };
    delete player.riftAdventure.itemGains;
    player.riftAdventure.receipts.at(-1).message = '旧版秘境已获得灵石。';
    player.riftAdventure.lastMessage = '旧版秘境已获得灵石。';
    delete player.journey.at(-1).itemGains; delete player.journey.at(-1).lootMessage;
  });
  const old = s.player(); s.random();
  s.resolve(request, riftDecision());
  s.run('秘境结算'); assert.deepEqual(s.player(), old); assert.equal(s.calls(), 0);
});

test('旧历练回执读取与重放不补药材，结算时物品溢出整笔回滚且原请求可恢复', t => {
  const s = fixture(t);
  s.open(); const request = s.run('沿气流寻路', 'a', 'group', true).reviewRequest;
  s.patch(player => { for (const item of items.values()) if (item.kind === 'herb') player.inventory[item.id] = Number.MAX_SAFE_INTEGER; });
  const before = s.player();
  s.random(); const failed = s.resolve(request, actionDecision());
  assert.ok(failed.message.includes('超出安全整数范围'));
  assert.deepEqual(s.player(), before);
  s.patch(player => { for (const item of items.values()) if (item.kind === 'herb') delete player.inventory[item.id]; });
  assert.deepEqual(s.run('历练').reviewRequest, request);
  s.resolve(request, actionDecision());
  s.patch(player => {
    player.inventory = {}; delete player.adventure.itemGains;
    player.adventure.receipts.at(-1).message = '旧版历练已得修为灵石。';
    player.adventure.resultMessage = '旧版历练已得修为灵石。';
    delete player.journey.at(-1).itemGains; delete player.journey.at(-1).lootMessage;
  });
  const old = s.player(); s.random();
  s.resolve(request, actionDecision());
  s.run('历练结果'); assert.deepEqual(s.player(), old); assert.equal(s.calls(), 0);
});

test('临时SQLite真实流程：历练材料直接用于炼丹，秘境装备可使用且不自动替换', t => {
  const s = fixture(t);
  s.realm(1);
  for (let i = 0; i < 7; i++) {
    const opened = s.open();
    s.random([], i < 6 ? 0 : 1.5 / 9);
    const before = s.player();
    const request = s.run(opened.choices.find(choice => choice.label === SCENE.choices[0]).command).reviewRequest;
    assert.equal(request.phase, 'action');
    assert.deepEqual(s.player().inventory, before.inventory);
    const result = s.resolve(request, actionDecision());
    assert.equal(s.player().adventure.status, 'settled');
    assertGains(before, s.player(), result.message, 1, 0);
    s.advance(15 * MINUTE);
  }
  assert.equal(s.player().inventory['3001'], 6);
  assert.equal(s.player().inventory['3037'], 1);
  s.patch(player => { player.bossPoints = 100; });
  s.run('积分兑换 2'); assert.equal(s.player().inventory['4003'], 1);
  const beforeAlchemy = s.player();
  const preview = s.run('炼丹');
  assert.ok(preview.choices.length);
  assert.deepEqual(s.player().inventory, beforeAlchemy.inventory);
  const pill = s.player().alchemy.recommendations[0];
  const crafted = s.run(preview.choices[0].command);
  assert.ok(crafted.message.includes('炼成'));
  assert.ok(s.player().inventory[pill.pillId] > 0);
  assert.equal(s.player().inventory['4003'], 1);
  assert.equal(Object.entries(s.player().inventory).filter(([id]) => items.get(id).kind === 'herb').reduce((sum, [, count]) => sum + count, 0), 0);
  s.prepareRift(); s.run('深入探索');
  const equipment = s.player().equipment;
  for (let i = 0; i < 3; i++) {
    const request = s.run('借石柱遮护后通过', 'a', 'group', true).reviewRequest;
    s.random([roll(encounterData.rift.treasureWeights, 'weapon'), 0, 0]);
    s.resolve(request, riftDecision());
  }
  assert.deepEqual(s.player().equipment, equipment);
  const gain = s.player().riftAdventure.itemGains.find(item => item.kind === 'weapon');
  assert.equal(gain.id, '7001');
  const inventory = s.player().inventory;
  s.run(`使用 ${gain.id}`);
  assert.equal(s.player().equipment.weapon, gain.id);
  assert.deepEqual(s.player().inventory, inventory);
});

test('秘境低分损失结算不附送药材或装备，跨玩家回写与迟到重放不发奖', t => {
  const s = fixture(t);
  s.run('我要修仙', 'b'); s.run('我要修仙', 'a', 'other');
  s.realm(1); s.run('深入探索');
  const before = s.player();
  const b = s.player('b'); const other = s.player('a', 'other');
  let request;
  for (let i = 0; i < 3; i++) {
    request = s.run('直接冲入禁制', 'a', 'group', true).reviewRequest;
    const pending = s.player();
    assert.equal(s.resolve(request, riftDecision(), 'b').handled, false);
    assert.equal(s.resolve(request, riftDecision(), 'a', 'other').handled, false);
    assert.deepEqual(s.player(), pending);
    s.random([roll(encounterData.rift.lossWeights, 'hp'), 0]);
    s.resolve(request, riftDecision('failure'));
  }
  const after = s.player();
  assert.equal(after.riftAdventure.score, 0);
  assert.equal(after.journey.at(-1).event, 'agent_loss');
  assert.deepEqual(after.inventory, before.inventory);
  assert.deepEqual(after.riftAdventure.itemGains, []);
  assert.equal(after.money - before.money, 50000);
  assert.equal(after.exp, before.exp);
  assert.equal(before.hp - after.hp, Math.floor(before.exp / 2 * 0.3));
  assert.deepEqual(s.player('b'), b); assert.deepEqual(s.player('a', 'other'), other);
  s.random(); s.resolve(request, riftDecision());
  assert.deepEqual(s.player(), after); assert.equal(s.calls(), 0);
});

test('新增凡品与全部高阶材料由历练取得，真实丹方炼制后可服用，丹炉不消耗', t => {
  const tiers = [
    { rank: 56, herbs: ['3900', '3901'], pills: ['2300'] },
    { rank: 19, herbs: ['3910', '3911', '3912'], pills: ['2310', '2311', '2312'] },
    { rank: 13, herbs: ['3920', '3921', '3922'], pills: ['2320', '2321', '2322'] },
    { rank: 7, herbs: ['3930', '3931', '3932'], pills: ['2330', '2331', '2332'] },
    { rank: 1, herbs: ['3940', '3941', '3942'], pills: ['2340', '2341'] }
  ];
  for (const tier of tiers) {
    const s = fixture(t);
    const realm = 56 - tier.rank;
    s.realm(realm);
    s.patch(player => { player.bossPoints = 100; });
    s.run('积分兑换 2');
    const [main, catalyst, attackAuxiliary] = tier.herbs;
    for (const pillId of tier.pills) {
      const pill = items.get(pillId);
      const count = tier.rank === 56 ? 1 : pill.buff_type === 'level_up_rate' ? 3 : 2;
      const auxiliary = pill.buff_type === 'atk_buff' ? attackAuxiliary : pill.buff_type === 'level_up_rate' ? catalyst : main;
      const required = {};
      for (const [id, amount] of [[main, count], [catalyst, 1], [auxiliary, count]]) required[id] = (required[id] ?? 0) + amount;
      const pool = [...items.values()].filter(item => item.kind === 'herb' && item.rank === tier.rank);
      for (const [id, amount] of Object.entries(required)) {
        for (let i = 0; i < amount; i++) {
          s.realm(realm);
          s.open();
          s.random([], (pool.findIndex(item => item.id === id) + 0.5) / pool.length);
          s.resolve(s.run(SCENE.choices[0]).reviewRequest, actionDecision());
          assert.equal(s.player().journey.at(-1).itemGains[0].id, id);
          s.advance(15 * MINUTE);
        }
      }
      s.realm(realm);
      const preview = s.run('炼丹');
      assert.ok(preview.choices.length);
      const before = s.player();
      const command = `配方 主药${items.get(main).name}${count} 药引${items.get(catalyst).name}1 辅药${items.get(auxiliary).name}${count} 丹炉陨铁炉`;
      const made = s.run(command);
      assert.ok(made.message.includes(`炼成${pill.name}×1`));
      const after = s.player();
      assert.equal(after.inventory[pillId], 1);
      assert.equal(after.inventory['4003'], 1);
      assert.equal(after.money, before.money);
      assert.equal(after.alchemy.exp - before.alchemy.exp, pill.mix_exp);
      for (const [id, amount] of Object.entries(required)) assert.equal((before.inventory[id] ?? 0) - (after.inventory[id] ?? 0), amount);
      s.patch(player => { player.hp = Math.floor(stats(player).maxHp / 2); player.mp = Math.floor(stats(player).maxMp / 2); });
      const wounded = s.player();
      const used = s.run(`使用 ${pillId}`);
      assert.ok(used.message.includes(`服用${pill.name}`));
      const final = s.player();
      assert.equal(final.inventory[pillId], undefined);
      if (pill.buff_type === 'all') { assert.equal(final.hp, stats(final).maxHp); assert.equal(final.mp, stats(final).maxMp); }
      if (pill.buff_type === 'hp') assert.ok(final.hp > wounded.hp);
      if (pill.buff_type === 'atk_buff') assert.equal(final.attackBonus - wounded.attackBonus, pill.buff);
      if (pill.buff_type === 'level_up_rate') assert.equal(final.pillBonus - wounded.pillBonus, 10);
    }
  }
});

test('新增装备数值逐级增长且暴击减伤在有效边界，真实战斗属性采用相同定义', () => {
  const gear = [...items.values()].filter(item => ['weapon', 'armor'].includes(item.kind));
  for (const item of gear) {
    assert.ok(Number.isSafeInteger(Number(item.rank)));
    if (item.kind === 'weapon') { assert.ok(item.atk_buff >= 0 && item.atk_buff <= 0.8); assert.ok(item.crit_buff >= 0 && item.crit_buff < 1); }
    else assert.ok(item.def_buff > 0 && item.def_buff < 1);
    const player = { realm: 56 - item.rank, exp: 10000, root: { speed: 1 }, attackBonus: 0, equipment: { technique: null, skill: null, weapon: null, armor: null, [item.kind]: item.id } };
    const attributes = stats(player);
    if (item.kind === 'weapon') { assert.equal(attributes.attack, Math.floor(1000 * (1 + item.atk_buff))); assert.equal(attributes.crit, (Math.floor(item.crit_buff * 100) + 1) / 101); }
    else assert.equal(attributes.defense, item.def_buff);
  }
  for (let i = 0; i < 8; i++) {
    const item = items.get(String(7101 + i * 10));
    assert.equal(item.rank, 22 - i * 3);
    assert.equal(item.atk_buff, Number((0.52 + i * 0.04).toFixed(2)));
  }
  for (let i = 0; i < 9; i++) {
    const item = items.get(String(6101 + i * 10));
    assert.equal(item.rank, 25 - i * 3);
    assert.equal(item.def_buff, Number((0.28 + i * 0.02).toFixed(2)));
  }
  const collections = [data.herbs, data.pills, data.weapons, data.armor, data.techniques, data.skills, data.supplies, data.furnaces];
  const ids = collections.flatMap(collection => Object.keys(collection));
  assert.equal(new Set(ids).size, ids.length);
});

test('凡品与新增高阶灵田按每小时2株积攒收获最近适境材料，不回退最低档', t => {
  for (const rank of [56, 19, 13, 7, 1]) {
    const s = fixture(t);
    s.realm(56 - rank);
    s.patch(player => { player.money = 500000; });
    s.run('洞天福地购买');
    s.advance(4 * 60 * MINUTE);
    const before = s.player();
    s.random([], 0.999999);
    s.run('灵田收取');
    const after = s.player();
    const gains = Object.entries(after.inventory).filter(([id, count]) => count > (before.inventory[id] ?? 0));
    assert.equal(gains.length, 1);
    const [id, count] = gains[0];
    assert.equal(items.get(id).kind, 'herb'); assert.equal(items.get(id).rank, rank);
    assert.equal(count - (before.inventory[id] ?? 0), 8);
    assert.equal(s.calls(), 8);
    s.run('灵田收取'); assert.deepEqual(s.player(), after);
  }
});

test('秘境多次真实归来排除个人最近五篇故事，取消后新开也不重复上一开场', t => {
  const s = fixture(t);
  const completed = [];
  for (let visit = 0; visit < 12; visit++) {
    s.random([], 0);
    s.run('深入探索');
    const adventure = s.player().riftAdventure;
    assert.ok(RIFT_STORY_IDS.includes(adventure.storyId));
    assert.equal(completed.slice(-5).includes(adventure.storyId), false);
    for (let round = 0; round < 3; round++) {
      const request = s.run('谨慎查看可见的通路后再前行', 'a', 'group', true).reviewRequest;
      if (round === 2) s.random([roll(encounterData.rift.lossWeights, 'hp'), 0]);
      s.resolve(request, riftDecision('failure'));
    }
    assert.equal(s.player().journey.at(-1).storyId, adventure.storyId);
    assert.ok(s.player().journey.at(-1).endingId);
    completed.push(adventure.storyId);
  }
  assert.equal(new Set(completed.slice(0, 6)).size, 6);
  s.run('深入探索');
  const cancelledStory = s.player().riftAdventure.storyId;
  const oldJourney = s.player().journey;
  s.run('秘境探索终止');
  assert.deepEqual(s.player().journey, oldJourney);
  s.random([], 0); s.run('深入探索');
  assert.notEqual(s.player().riftAdventure.storyId, cancelledStory);
});

test('同一主题成功险过失败实际进入不同二三幕，重开DB与重复回写保持真实分支', t => {
  const branches = [];
  for (const outcome of ['success', 'mixed', 'failure']) {
    const s = fixture(t);
    s.random([], 0); s.run('深入探索');
    const storyId = s.player().riftAdventure.storyId;
    const before = s.player();
    const first = s.run('先查看可见的危险再行动', 'a', 'group', true).reviewRequest;
    s.random();
    s.resolve(first, riftDecision(outcome));
    const secondScene = s.player().riftAdventure.scene;
    const expectedSecond = riftStoryScene(storyId, 1, s.player().riftAdventure.history);
    assert.deepEqual({ ...secondScene, choices: undefined }, { ...expectedSecond, choices: undefined });
    assert.deepEqual(new Set(secondScene.choices), new Set(expectedSecond.choices));
    assert.deepEqual(s.player().inventory, before.inventory);
    assert.equal(s.player().money, before.money); assert.equal(s.calls(), 2);
    const second = s.run('沿上一幕已查明的路径继续试探', 'a', 'group', true).reviewRequest;
    const facts = JSON.parse(second.prompt);
    assert.equal(facts.story.id, storyId);
    assert.equal(facts.history[0].outcome, outcome);
    assert.equal(facts.history[0].narrative, riftDecision(outcome).narrative);
    assert.equal(facts.history[0].action, '先查看可见的危险再行动');
    const pending = s.player(); s.reopen();
    assert.deepEqual(s.player(), pending);
    const retry = s.run('深入探索').reviewRequest;
    assert.deepEqual(retry, second);
    s.resolve(retry, riftDecision(outcome));
    const after = s.player();
    const expectedThird = riftStoryScene(storyId, 2, after.riftAdventure.history);
    assert.deepEqual({ ...after.riftAdventure.scene, choices: undefined }, { ...expectedThird, choices: undefined });
    assert.deepEqual(new Set(after.riftAdventure.scene.choices), new Set(expectedThird.choices));
    assert.equal(after.riftAdventure.storyId, storyId);
    assert.deepEqual(after.inventory, before.inventory); assert.equal(after.money, before.money);
    s.resolve(first, riftDecision('success'));
    assert.deepEqual(s.player(), after);
    branches.push({ second: secondScene.id, third: after.riftAdventure.scene.id });
  }
  assert.equal(new Set(branches.map(branch => branch.second)).size, 3);
  assert.equal(new Set(branches.map(branch => branch.third)).size, 3);
});

test('四类秘境结局真实区分分数，最终评审得对应素材且奖惩仅最终一次生效', t => {
  const endings = new Map();
  for (const [outcomes, expectedKind] of [
    [['success', 'success', 'success'], 'perfect'],
    [['success', 'success', 'mixed'], 'treasure'],
    [['success', 'mixed', 'mixed'], 'battle'],
    [['mixed', 'mixed', 'mixed'], 'battle'],
    [['mixed', 'mixed', 'failure'], 'loss'],
    [['failure', 'failure', 'failure'], 'loss']
  ]) {
    const s = fixture(t);
    s.realm(1); s.random([], 0); s.run('深入探索');
    const before = s.player();
    let request;
    let result;
    for (let round = 0; round < 3; round++) {
      request = s.run('回应当前地势与同伴请求后继续前行', 'a', 'group', true).reviewRequest;
      const pending = s.player();
      const facts = JSON.parse(request.prompt);
      if (round < 2) {
        assert.equal(facts.endingOptions, null);
        assert.equal(pending.money, before.money); assert.equal(pending.exp, before.exp);
        assert.deepEqual(pending.inventory, before.inventory);
      } else {
        assert.deepEqual(Object.keys(facts.endingOptions), ['success', 'mixed', 'failure']);
        for (const [outcome, score] of [['success', 2], ['mixed', 1], ['failure', 0]]) {
          assert.deepEqual(facts.endingOptions[outcome], riftStoryEnding(pending.riftAdventure.storyId, pending.riftAdventure.score + score));
        }
        s.random(expectedKind === 'perfect' || expectedKind === 'treasure'
          ? [roll(encounterData.rift.treasureWeights, 'money'), 0, 0, 0, 0]
          : [roll(encounterData.rift.lossWeights, 'hp'), 0]);
      }
      result = s.resolve(request, riftDecision(outcomes[round]));
    }
    const after = s.player();
    const ending = riftStoryEnding(after.riftAdventure.storyId, after.riftAdventure.score);
    assert.equal(ending.kind, expectedKind);
    assert.equal(after.riftAdventure.endingId, ending.id);
    assert.equal(after.journey.at(-1).endingId, ending.id);
    assert.equal(after.journey.at(-1).storyId, after.riftAdventure.storyId);
    assert.ok(result.message.includes(ending.title)); assert.ok(result.message.includes(ending.description));
    if (['perfect', 'treasure'].includes(expectedKind)) {
      assertGains(before, after, result.message, 3, 1);
      assert.equal(after.money - before.money, 200000);
    } else assert.deepEqual(after.inventory, before.inventory);
    const count = s.world().rift.count;
    s.random(); assert.deepEqual(s.resolve(request, riftDecision('failure')), result);
    assert.deepEqual(s.player(), after); assert.equal(s.world().rift.count, count); assert.equal(s.calls(), 0);
    endings.set(expectedKind, ending.id);
  }
  assert.equal(new Set(endings.values()).size, 4);
});

test('旧在途秘境缺storyId不改已展示场景或修订，后续沿旧主题分支而不追补回执', t => {
  const s = fixture(t);
  s.realm(1); s.run('深入探索');
  const first = s.run('沿石壁观察符纹', 'a', 'group', true).reviewRequest;
  s.resolve(first, riftDecision());
  s.patch(player => {
    delete player.riftAdventure.storyId;
    player.riftAdventure.scene = { id: 'ward', title: '残阵岔路', description: '前路被一座残缺禁阵截断，左侧石廊传来水声，阵眼忽明忽暗。' };
    player.riftAdventure.promptMessage = '旧版第2幕：残阵岔路，准备怎样通过？';
    player.riftAdventure.lastMessage = player.riftAdventure.promptMessage;
  });
  const old = s.player(); s.reopen();
  const resumed = s.run('深入探索');
  assert.ok(resumed.message.includes(old.riftAdventure.scene.description));
  const migrated = s.player();
  const { choices, ...oldScene } = migrated.riftAdventure.scene;
  assert.deepEqual(oldScene, old.riftAdventure.scene);
  assert.equal(choices.length, 3);
  assert.deepEqual(migrated.riftAdventure.history, old.riftAdventure.history);
  assert.equal(migrated.riftAdventure.revision, old.riftAdventure.revision);
  assert.deepEqual(migrated.inventory, old.inventory); assert.equal(migrated.money, old.money);
  s.resolve(first, riftDecision('failure'));
  assert.deepEqual(s.player(), migrated);
  const second = s.run('观察残阵最暗的阵纹后沿石廊通行', 'a', 'group', true).reviewRequest;
  assert.deepEqual(JSON.parse(second.prompt).scene, migrated.riftAdventure.scene);
  assert.equal(JSON.parse(second.prompt).story.id, LEGACY_RIFT_STORY_ID);
  assert.equal(second.revision, old.riftAdventure.revision + 1);
  s.resolve(second, riftDecision('mixed'));
  const advanced = s.player();
  assert.equal(advanced.riftAdventure.storyId, LEGACY_RIFT_STORY_ID);
  assert.deepEqual(advanced.riftAdventure.history[0], old.riftAdventure.history[0]);
  const expected = riftStoryScene(LEGACY_RIFT_STORY_ID, 2, advanced.riftAdventure.history);
  assert.deepEqual({ ...advanced.riftAdventure.scene, choices: undefined }, { ...expected, choices: undefined });
  assert.deepEqual(new Set(advanced.riftAdventure.scene.choices), new Set(expected.choices));
  assert.deepEqual(advanced.inventory, old.inventory); assert.equal(advanced.money, old.money);
  const third = s.run('借石柱遮护后护住同伴通过', 'a', 'group', true).reviewRequest;
  s.random([roll(encounterData.rift.treasureWeights, 'money'), 0]);
  const result = s.resolve(third, riftDecision());
  const after = s.player();
  assertGains(old, after, result.message, 3, 1);
  assert.equal(after.journey.at(-1).storyId, LEGACY_RIFT_STORY_ID);
  s.resolve(first, riftDecision()); assert.deepEqual(s.player(), after);
});
