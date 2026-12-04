'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');
const { stats, items } = require('../src/rules');
const { playerFighter, fight } = require('../src/combat');
const { petGuidance } = require('../src/pets');
const { petProgress, getPetSpecies, activePetBonuses } = require('../src/pet-data');

const NOW = Date.parse('2026-11-15T08:00:00Z');
const SPECIES = [
  { id: 'qingling', name: '青灵狐', cost: 5000 },
  { id: 'xuanjia', name: '玄甲龟', cost: 7000 },
  { id: 'yunling', name: '云翎鹤', cost: 6000 }
];
const THRESHOLDS = [0, 100, 300, 600, 1000, 1500, 2100, 2800, 3600, 4500];
const NO_BONUSES = { attackRate: 0, attackMin: 0, defenseRate: 0, hpRate: 0, mpRate: 0 };

function session(t, register = true) {
  const directory = mkdtempSync(join(tmpdir(), 'xiuxian-pets-'));
  const databasePath = join(directory, 'game.sqlite');
  const options = { databasePath, now: () => NOW, random: () => 0.5 };
  let game = createGame(options);
  let store = openStore(databasePath);
  t.after(() => { store.close(); game.close(); rmSync(directory, { recursive: true, force: true }); });
  const s = {
    run(text, userId = 'a', groupId = 'group') {
      const result = game.handleCommand({ text, userId, groupId, nickname: userId });
      assert.equal(result.handled, true, text);
      return result;
    },
    send(text, nickname = '青灵狐') { return game.handleCommand({ text, userId: 'a', groupId: 'group', nickname }); },
    answer(text) { return game.handleCommand({ text, userId: 'a', groupId: 'group', answer: true }); },
    resolve(request, review) {
      return game.resolveReview({ userId: 'a', groupId: 'group', kind: request.kind, requestId: request.requestId, revision: request.revision, review });
    },
    player(userId = 'a', groupId = 'group') { return game.getPlayer(groupId, userId); },
    guidance(userId = 'a', groupId = 'group') { return game.getGuidance(groupId, userId); },
    raw(userId = 'a', groupId = 'group') { return game.getChoiceState(groupId, userId); },
    snapshot(groupId = 'group') { return { players: store.list(groupId), world: store.getWorld(groupId) }; },
    patch(change, userId = 'a', groupId = 'group') {
      const player = s.player(userId, groupId);
      change(player);
      store.save(groupId, player);
    },
    register(userId = 'a', groupId = 'group') {
      s.run('我要修仙', userId, groupId);
      s.patch(player => Object.assign(player, { realm: 1, exp: 1000, hp: 1000, mp: 500, money: 200000, attackBonus: 10 }), userId, groupId);
    },
    reject(text, pattern, userId = 'a', groupId = 'group') {
      const before = s.snapshot(groupId);
      const raw = s.raw(userId, groupId);
      assert.match(s.run(text, userId, groupId).message, pattern);
      assert.deepEqual(s.snapshot(groupId), before, text);
      assert.equal(s.raw(userId, groupId), raw, text);
    },
    reopen() {
      store.close(); game.close();
      game = createGame(options);
      store = openStore(databasePath);
    }
  };
  if (register) s.register();
  return s;
}

function commands(result) { return (result.choices ?? []).map(choice => choice.command); }
function vitals(player) { return { hp: player.hp, mp: player.mp }; }
function approx(actual, expected) { assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`); }

function adoptAll(s) { for (const species of SPECIES) s.run(`领养灵宠 ${species.id}`); }

function expectNoPaidFeed(result, id) {
  assert.ok(!commands(result).some(command => command.startsWith(`喂养灵宠 ${id}`)));
}

test('纯规则完整经验门槛、满级与内部不变量均确定', () => {
  for (let i = 0; i < THRESHOLDS.length; i++) {
    assert.deepEqual(petProgress(THRESHOLDS[i]), { level: i + 1, progress: 0, required: i === 9 ? null : (i + 1) * 100 });
    if (i > 0) assert.deepEqual(petProgress(THRESHOLDS[i] - 1), { level: i, progress: i * 100 - 1, required: i * 100 });
  }
  for (const exp of [-1, 0.5, NaN, Infinity, 4501, Number.MAX_SAFE_INTEGER + 1]) assert.throws(() => petProgress(exp), /灵宠经验/u);
  assert.deepEqual(activePetBonuses({}), NO_BONUSES);
  assert.deepEqual(activePetBonuses({ pets: { owned: { qingling: { exp: 100 } } } }), NO_BONUSES);
  assert.deepEqual(activePetBonuses({ pets: { activeId: null, owned: { qingling: { exp: 4500 } } } }), NO_BONUSES);
  assert.throws(() => getPetSpecies('unknown'), /未知内部灵宠/u);
  assert.throws(() => getPetSpecies('toString'), /未知内部灵宠/u);
  assert.throws(() => activePetBonuses({ pets: { activeId: 'qingling', owned: {} } }), /尚未拥有/u);
  assert.throws(() => activePetBonuses({ pets: { activeId: 'unknown', owned: { unknown: { exp: 0 } } } }), /未知内部灵宠/u);
  assert.throws(() => activePetBonuses({ pets: { activeId: 'qingling', owned: { qingling: { exp: 4501 } } } }), /灵宠经验/u);
});

test('未建角色可查看入口、帮助与商店，只有明确创建按钮且不领养', t => {
  const s = session(t, false);
  for (const text of ['灵宠', '灵宠帮助', '灵宠商店']) {
    const result = s.run(text);
    assert.ok(commands(result).includes('我要修仙'));
    assert.ok(!commands(result).some(command => /^(?:领养灵宠|喂养灵宠|灵宠出战)/u.test(command)));
    assert.equal(s.player(), null);
    assert.deepEqual(s.snapshot().players, []);
  }
  const shop = s.run('灵宠商店');
  s.reject('领养灵宠 青灵狐', /我要修仙/u);
  s.reject('喂养灵宠 qingling', /我要修仙/u);
  s.reject('灵宠出战 qingling', /我要修仙/u);
  s.reject('灵宠休息', /我要修仙/u);
  s.run(commands(shop).find(command => command === '我要修仙'));
  assert.deepEqual(s.player().pets, { activeId: null, owned: {} });
});

test('每种领养精确扣款、仅入收藏，菜单不提供重复购买，名称与ID均可用', t => {
  const s = session(t);
  const before = s.player();
  const baseline = stats(before);
  let money = before.money;
  for (const species of SPECIES) {
    const offer = s.run('灵宠商店').choices.find(choice => choice.command === `领养灵宠 ${species.id}`);
    const result = s.run(species.id === 'qingling' ? `领养灵宠 ${species.name}` : offer.command);
    money -= species.cost;
    assert.equal(s.player().money, money);
    assert.deepEqual(s.player().pets.owned[species.id], { exp: 0 });
    assert.equal(s.player().pets.activeId, null);
    assert.deepEqual(stats(s.player()), baseline);
    assert.deepEqual(vitals(s.player()), vitals(before));
    assert.ok(commands(result).includes(`灵宠出战 ${species.id}`));
    assert.ok(commands(result).includes(`喂养灵宠 ${species.id} 1`));
    assert.ok(!commands(s.run('灵宠商店')).includes(`领养灵宠 ${species.id}`));
    s.reject(`领养灵宠 ${species.id}`, /已经领养/u);
  }
  assert.deepEqual(Object.keys(s.player().pets.owned).sort(), SPECIES.map(species => species.id).sort());
  assert.equal(s.guidance().pets.active, null);
  for (const text of ['灵宠', '灵宠帮助', '我的灵宠', '灵宠信息 青灵狐']) {
    const result = s.run(text);
    assert.ok(commands(result).includes('灵宠出战 qingling'));
    assert.ok(commands(result).includes('喂养灵宠 qingling 1'));
  }
});

test('不足、未知、未拥有与格式错误全部保持资产和原始存档', t => {
  const s = session(t);
  s.patch(player => { player.money = 4999; player.daily.date = '2000-01-01'; player.trainingAt = 1; });
  s.reject('领养灵宠 qingling', /灵石不足.*5000.*4999/u);
  s.reject('领养灵宠 不存在', /没有这个灵宠/u);
  s.reject('领养灵宠 toString', /没有这个灵宠/u);
  s.reject('喂养灵宠 qingling 1', /尚未领养/u);
  s.reject('灵宠出战 青灵狐', /尚未领养/u);
  s.reject('灵宠休息', /没有出战/u);
  for (const command of ['领养灵宠', '灵宠信息', '灵宠出战', '喂养灵宠', '领养灵宠 qingling 2', '喂养灵宠 qingling 1 2']) s.reject(command, /格式/u);
});

test('显式游戏输入之外的名字、闲聊与额外玩法不会购买或消耗资产', t => {
  const s = session(t);
  const before = s.raw();
  for (const text of ['青灵狐', '我想养青灵狐', '领养一只青灵狐', '灵宠交易 qingling', '放生灵宠 qingling', '灵宠繁殖', '抽灵宠']) {
    assert.deepEqual(s.send(text), { handled: false, message: '' }, text);
    assert.equal(s.raw(), before, text);
  }
  s.run('/领养灵宠   青灵狐');
  assert.deepEqual(s.player().pets, { activeId: null, owned: { qingling: { exp: 0 } } });
  assert.equal(s.player().money, 195000);
});

test('逐份喂养跨越全部升级门槛，付费、总经验、进度与出战攻击一致', t => {
  const s = session(t);
  s.run('领养灵宠 qingling');
  s.run('灵宠出战 青灵狐');
  const initial = s.player();
  const baseAttack = Math.floor(initial.exp / 10) + initial.attackBonus;
  for (let count = 1; count <= 45; count++) {
    const result = s.run(count === 1 ? '喂养灵宠 青灵狐' : '喂养灵宠 qingling 1');
    const exp = count * 100;
    const level = THRESHOLDS.filter(threshold => threshold <= exp).length;
    const player = s.player();
    assert.equal(player.money, initial.money - count * 500);
    assert.equal(player.pets.owned.qingling.exp, exp);
    assert.equal(s.guidance().pets.active.level, level);
    assert.equal(stats(player).attack, baseAttack + Math.max(level, Math.floor(baseAttack * level * 0.05)));
    assert.deepEqual(vitals(player), vitals(initial));
  }
  expectNoPaidFeed(s.run('我的灵宠'), 'qingling');
  expectNoPaidFeed(s.run('灵宠信息 qingling'), 'qingling');
  s.reject('喂养灵宠 qingling 1', /已经满级/u);
});

test('批量喂养整笔扣款，超出满级需求拒绝且不截断，零余量不再出售', t => {
  const s = session(t);
  s.run('领养灵宠 yunling');
  const money = s.player().money;
  s.run('喂养灵宠 云翎鹤 44');
  assert.equal(s.player().pets.owned.yunling.exp, 4400);
  assert.equal(s.player().money, money - 22000);
  s.reject('喂养灵宠 yunling 2', /最多还能喂养1份.*整笔拒绝/u);
  const result = s.run('喂养灵宠 yunling 1');
  assert.equal(s.player().pets.owned.yunling.exp, 4500);
  assert.equal(s.player().money, money - 22500);
  expectNoPaidFeed(result, 'yunling');
  expectNoPaidFeed(s.run('灵宠信息 yunling'), 'yunling');
  s.reject('喂养灵宠 yunling 2', /已经满级/u);
  s.patch(player => { player.pets.owned.yunling.exp = 4450; });
  expectNoPaidFeed(s.run('灵宠信息 yunling'), 'yunling');
  s.reject('喂养灵宠 yunling 1', /最多还能喂养0份.*整笔拒绝/u);
});

test('喂养数量使用安全整数规则且不足余额不丢经验或修改其他宠', t => {
  const s = session(t);
  adoptAll(s);
  for (const count of ['0', '-1', '1.5', 'NaN', '9007199254740992', '90071992547410']) {
    s.reject(`喂养灵宠 qingling ${count}`, /正安全整数|安全整数范围/u);
  }
  s.patch(player => { player.money = 499; });
  s.reject('喂养灵宠 qingling 1', /灵石不足.*500.*499/u);
  assert.deepEqual(s.player().pets.owned, { qingling: { exp: 0 }, xuanjia: { exp: 0 }, yunling: { exp: 0 } });
});

test('收藏与出战隔离，攻击在装备与修炼后计算，龟与护具乘法叠加，切换仅一只生效', t => {
  const s = session(t);
  s.patch(player => {
    player.equipment = { weapon: '7001', armor: '6001', technique: '9001', skill: null };
    player.attackPractice = 2;
  });
  const before = s.player();
  const baseline = stats(before);
  adoptAll(s);
  s.run('喂养灵宠 qingling 3');
  s.run('喂养灵宠 xuanjia 1');
  s.run('喂养灵宠 yunling 6');
  assert.deepEqual(stats(s.player()), baseline);
  s.run('灵宠出战 qingling');
  assert.deepEqual(stats(s.player()), { ...baseline, attack: baseline.attack + Math.max(3, Math.floor(baseline.attack * 3 * 0.05)) });
  const foxStats = stats(s.player());
  s.run('喂养灵宠 yunling 4');
  assert.deepEqual(stats(s.player()), foxStats);
  const switchResult = s.run('灵宠出战 玄甲龟');
  assert.match(switchResult.message, /青灵狐已休息.*玄甲龟已出战/u);
  const turtle = stats(s.player());
  assert.equal(turtle.attack, baseline.attack);
  approx(turtle.defense, 1 - (1 - items.get('6001').def_buff) * (1 - 2 * 0.02));
  assert.equal(turtle.maxHp, baseline.maxHp);
  assert.equal(turtle.maxMp, baseline.maxMp);
  assert.equal(s.player().pets.activeId, 'xuanjia');
  const state = s.run('我的灵宠');
  assert.ok(!commands(state).includes('灵宠出战 xuanjia'));
  assert.ok(commands(state).includes('灵宠休息'));
  s.reject('灵宠出战 xuanjia', /已经出战/u);
  s.run('灵宠休息');
  assert.deepEqual(stats(s.player()), baseline);
  assert.deepEqual(vitals(s.player()), vitals(before));
  assert.equal(s.player().pets.activeId, null);
  assert.ok(!commands(s.run('我的灵宠')).includes('灵宠休息'));
});

test('青灵狐最低攻击增量在低攻击时真实生效', t => {
  const s = session(t);
  s.patch(player => Object.assign(player, { realm: 0, exp: 10, hp: 10, mp: 5, attackBonus: 0 }));
  s.run('领养灵宠 qingling');
  s.run('喂养灵宠 qingling 6');
  assert.equal(stats(s.player()).attack, 1);
  s.run('灵宠出战 qingling');
  assert.equal(s.guidance().pets.active.level, 4);
  assert.equal(stats(s.player()).attack, 5);
});

test('云翎鹤提高上限但出战与升级不回血，休息和切换裁剪超限数值', t => {
  const s = session(t);
  adoptAll(s);
  s.patch(player => { player.hp = 700; player.mp = 300; });
  const baseline = stats(s.player());
  const low = vitals(s.player());
  s.run('灵宠出战 yunling');
  assert.equal(stats(s.player()).maxHp, Math.floor(baseline.maxHp * 1.05));
  assert.equal(stats(s.player()).maxMp, Math.floor(baseline.maxMp * 1.05));
  assert.deepEqual(vitals(s.player()), low);
  s.run('喂养灵宠 yunling 3');
  assert.equal(stats(s.player()).maxHp, Math.floor(baseline.maxHp * 1.15));
  assert.equal(stats(s.player()).maxMp, Math.floor(baseline.maxMp * 1.15));
  assert.deepEqual(vitals(s.player()), low);
  s.patch(player => { player.hp = 1120; player.mp = 560; });
  s.run('灵宠休息');
  assert.deepEqual(vitals(s.player()), { hp: baseline.maxHp, mp: baseline.maxMp });
  s.run('灵宠出战 yunling');
  assert.deepEqual(vitals(s.player()), { hp: baseline.maxHp, mp: baseline.maxMp });
  s.patch(player => { player.hp = 1120; player.mp = 560; });
  s.run('灵宠出战 qingling');
  assert.deepEqual(vitals(s.player()), { hp: baseline.maxHp, mp: baseline.maxMp });
  assert.equal(stats(s.player()).maxHp, baseline.maxHp);
  assert.equal(stats(s.player()).maxMp, baseline.maxMp);
});

test('真实悬赏活动阻止出战、休息及喂养出战宠，仍可领养与喂养收藏宠', t => {
  const s = session(t);
  s.run('领养灵宠 qingling');
  s.run('灵宠出战 qingling');
  s.run('悬赏令');
  s.run('悬赏令接取1');
  const activity = s.player().activity;
  assert.equal(activity.kind, 'mission');
  s.run('领养灵宠 xuanjia');
  const beforeFeed = s.player();
  s.run('喂养灵宠 xuanjia 2');
  assert.equal(s.player().money, beforeFeed.money - 1000);
  assert.equal(s.player().pets.owned.xuanjia.exp, 200);
  assert.deepEqual(s.player().activity, activity);
  assert.equal(s.player().pets.activeId, 'qingling');
  s.reject('喂养灵宠 qingling 1', /当前正在.*悬赏/u);
  s.reject('灵宠出战 xuanjia', /当前正在.*悬赏/u);
  s.reject('灵宠休息', /当前正在.*悬赏/u);
});

for (const status of ['generating', 'awaiting', 'judging']) {
  test(`真实历练${status}阶段保持出战锁，仅收藏喂养和领养可进行`, t => {
    const s = session(t);
    s.run('领养灵宠 qingling');
    s.run('灵宠出战 qingling');
    const request = s.run('历练').reviewRequest;
    assert.equal(request.kind, 'adventure');
    if (status !== 'generating') {
      s.resolve(request, {
        title: '林中灵光', description: '林间灵光在石阶上跳动，枝头落下一枚青叶，道路一侧留着浅浅脚印。',
        clues: ['灵光在石阶上跳动', '浅浅脚印'], choices: ['观察灵光', '查看脚印', '沿路前行']
      });
    }
    if (status === 'judging') assert.equal(s.answer('查看脚印').reviewRequest.phase, 'action');
    assert.equal(s.player().adventure.status, status);
    const adventure = s.player().adventure;
    s.run('领养灵宠 yunling');
    s.run('喂养灵宠 yunling 1');
    assert.deepEqual(s.player().adventure, adventure);
    s.reject('喂养灵宠 qingling 1', /历练尚未收束/u);
    s.reject('灵宠出战 yunling', /历练尚未收束/u);
    s.reject('灵宠休息', /历练尚未收束/u);
  });
}

test('重伤无额外前提，零气血与真元在领养、出战、喂养和休息中不恢复', t => {
  const s = session(t);
  s.patch(player => { player.hp = 0; player.mp = 0; });
  s.run('领养灵宠 yunling');
  s.run('灵宠出战 yunling');
  s.run('喂养灵宠 yunling 3');
  s.run('灵宠休息');
  assert.deepEqual(vitals(s.player()), { hp: 0, mp: 0 });
  assert.equal(s.player().pets.owned.yunling.exp, 300);
  assert.equal(s.player().money, 192500);
});

test('同用户跨群独立拥有、经验和出战，其他用户隔离且重开仍持久化', t => {
  const s = session(t);
  s.register('a', 'other-group');
  s.register('b', 'group');
  s.run('领养灵宠 qingling');
  s.run('喂养灵宠 qingling 3');
  s.run('灵宠出战 qingling');
  const groupA = s.player();
  const otherUser = s.player('b');
  s.run('领养灵宠 xuanjia', 'a', 'other-group');
  s.run('喂养灵宠 xuanjia 1', 'a', 'other-group');
  s.run('灵宠出战 xuanjia', 'a', 'other-group');
  assert.deepEqual(s.player(), groupA);
  assert.deepEqual(s.player('b'), otherUser);
  const groupB = s.player('a', 'other-group');
  assert.deepEqual(groupA.pets, { activeId: 'qingling', owned: { qingling: { exp: 300 } } });
  assert.deepEqual(groupB.pets, { activeId: 'xuanjia', owned: { xuanjia: { exp: 100 } } });
  assert.deepEqual(otherUser.pets, { activeId: null, owned: {} });
  s.reopen();
  assert.deepEqual(s.player(), groupA);
  assert.deepEqual(s.player('a', 'other-group'), groupB);
  assert.deepEqual(s.player('b'), otherUser);
  assert.equal(s.guidance().pets.active.level, 3);
  assert.equal(s.guidance('a', 'other-group').pets.active.name, '玄甲龟');
  s.reject('喂养灵宠 qingling 1', /尚未领养/u, 'a', 'other-group');
});

test('旧存档只读默认空收藏，不自动领养、不收费、不改旧属性，首次保存与重开兼容', t => {
  const s = session(t);
  s.patch(player => { delete player.pets; });
  const raw = s.raw();
  const old = s.player();
  const baseline = stats(old);
  assert.deepEqual(old.pets, { activeId: null, owned: {} });
  assert.equal(s.guidance().pets.active, null);
  assert.equal(s.raw(), raw);
  s.reopen();
  assert.equal(s.raw(), raw);
  assert.deepEqual(stats(s.player()), baseline);
  s.run('我的灵宠');
  assert.deepEqual(s.player().pets, { activeId: null, owned: {} });
  assert.equal(s.player().money, old.money);
  assert.deepEqual(vitals(s.player()), vitals(old));
  s.reopen();
  assert.deepEqual(s.player().pets, { activeId: null, owned: {} });
  assert.deepEqual(stats(s.player()), baseline);
});

test('guidance固定形状反映真实出战等级与加成，只读不结算也不污染后续目录', t => {
  const s = session(t);
  s.run('领养灵宠 qingling');
  s.run('喂养灵宠 qingling 3');
  s.run('灵宠出战 qingling');
  s.patch(player => { player.trainingAt = 1; player.daily.date = '2000-01-01'; });
  const before = s.raw();
  const guidance = s.guidance().pets;
  assert.deepEqual(guidance.active, { id: 'qingling', name: '青灵狐', level: 3, attackRate: 3 * 0.05, attackMin: 3, defenseRate: 0, hpRate: 0, mpRate: 0 });
  guidance.catalog[0].cost = 1;
  guidance.commands.length = 0;
  assert.equal(s.guidance().pets.catalog[0].cost, 5000);
  assert.equal(s.guidance().pets.commands.length, 9);
  assert.equal(s.raw(), before);
  assert.equal(petGuidance(null).active, null);
  assert.equal(petGuidance(null).catalog.length, 3);
});

test('真实战斗消费者使用出战攻击和龟减伤，不修改原始存档', t => {
  const s = session(t);
  s.register('b');
  adoptAll(s);
  s.run('喂养灵宠 qingling 45');
  s.run('喂养灵宠 xuanjia 45');
  const attacker = playerFighter(s.player('b'));
  const baseline = playerFighter(s.player());
  const unprotected = fight(attacker, baseline, () => 0.5);
  s.run('灵宠出战 xuanjia');
  const turtle = playerFighter(s.player());
  approx(turtle.defense, 0.2);
  const protectedFight = fight(attacker, turtle, () => 0.5);
  assert.ok(protectedFight.defender.hp > unprotected.defender.hp);
  s.run('灵宠出战 qingling');
  const raw = s.raw();
  const fox = playerFighter(s.player());
  assert.equal(fox.attack, baseline.attack + Math.max(10, Math.floor(baseline.attack * 10 * 0.05)));
  assert.equal(fox.defense, baseline.defense);
  const foxFight = fight(fox, attacker, () => 0.5);
  assert.ok(foxFight.rounds < fight(baseline, attacker, () => 0.5).rounds);
  assert.equal(s.raw(), raw);
});
