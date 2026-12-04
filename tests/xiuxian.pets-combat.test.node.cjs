'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');
const { stats } = require('../src/rules');
const { fight, playerFighter } = require('../src/combat');

const now = Date.parse('2026-11-15T00:00:00+08:00');
const steady = () => 0.5;

function session(t) {
  const directory = mkdtempSync(join(tmpdir(), 'qqbot-pet-combat-'));
  const databasePath = join(directory, 'game.sqlite');
  const game = createGame({ databasePath, now: () => now, random: steady });
  t.after(() => { game.close(); rmSync(directory, { recursive: true, force: true }); });
  const command = text => game.handleCommand({ groupId: 'group', userId: 'player', nickname: '修士', text });
  command('我要修仙');
  const player = () => game.getPlayer('group', 'player');
  const save = value => { const store = openStore(databasePath); try { store.save('group', value); } finally { store.close(); } };
  return { game, databasePath, command, player, save };
}

function combatPlayer(exp, pets) {
  return { name: '修士', realm: 0, exp, hp: exp, mp: Math.floor(exp / 2), attackBonus: 0,
    root: { speed: 1 }, equipment: { weapon: null, armor: null, technique: null, skill: null }, pets };
}

test('出战青灵狐改变真实战斗胜负，收藏中的灵宠不提供攻击', t => {
  const s = session(t);
  const opponent = combatPlayer(110);
  const baseline = fight(playerFighter(s.player()), playerFighter(opponent), steady);
  assert.equal(baseline.winner, 'defender');
  s.command('领养灵宠 青灵狐');
  assert.equal(s.player().money, 15000);
  assert.equal(stats(s.player()).attack, 10);
  assert.equal(fight(playerFighter(s.player()), playerFighter(opponent), steady).winner, 'defender');
  s.command('灵宠出战 青灵狐');
  assert.equal(stats(s.player()).attack, 11);
  const strengthened = fight(playerFighter(s.player()), playerFighter(opponent), steady);
  assert.equal(strengthened.winner, 'attacker');
  assert.equal(strengthened.attacker.hp, 1);
  s.command('喂养灵宠 青灵狐 1');
  assert.equal(stats(s.player()).attack, 12);
  s.command('灵宠休息');
  assert.equal(stats(s.player()).attack, 10);
});

test('玄甲龟与护具组合减伤进入战斗，休息移除宠物减伤', () => {
  const player = combatPlayer(1000, { activeId: 'xuanjia', owned: { xuanjia: { exp: 4500 } } });
  player.equipment.armor = '6001';
  assert.ok(Math.abs(stats(player).defense - 0.264) < 1e-12);
  const enemy = { ...playerFighter(combatPlayer(1000)), crit: 0 };
  const protectedResult = fight(enemy, playerFighter(player), steady);
  assert.equal(protectedResult.defender.hp, 260);
  player.pets.activeId = null;
  assert.equal(stats(player).defense, 0.08);
  const ordinaryResult = fight(enemy, playerFighter(player), steady);
  assert.equal(ordinaryResult.defender.hp, 80);
  assert.equal(player.hp, 1000);
});


test('缺少灵宠字段的旧存档只读兼容，保留资产与未结束历练', t => {
  const s = session(t);
  const old = s.player();
  delete old.pets;
  old.hp = 75;
  old.adventure = { id: 'legacy-pending', source: 'adventure', cultivationKind: null, status: 'awaiting', revision: 2,
    scene: { id: 'legacy-scene', title: '旧机缘', description: '旧线索', clues: ['旧线索'], choices: ['循线索观察'] },
    options: [], promptMessage: '等待行动', pendingAction: null, receipts: [] };
  s.save(old);
  const database = new DatabaseSync(s.databasePath, { readOnly: true });
  t.after(() => database.close());
  const raw = () => database.prepare('SELECT state FROM players WHERE group_id = ? AND user_id = ?').get('group', 'player').state;
  const before = raw();
  assert.deepEqual(s.player().pets, { activeId: null, owned: {} });
  assert.equal(stats(s.player()).attack, 10);
  assert.equal(s.game.getGuidance('group', 'player').pets.active, null);
  s.game.getChoiceState('group', 'player');
  assert.equal(raw(), before);
  s.command('我的灵宠');
  const migrated = s.player();
  assert.deepEqual(migrated.pets, { activeId: null, owned: {} });
  assert.equal(migrated.money, old.money);
  assert.equal(migrated.hp, old.hp);
  assert.deepEqual(migrated.adventure, old.adventure);
});
