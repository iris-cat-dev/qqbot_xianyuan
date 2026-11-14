'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');
const { DatabaseSync } = require('node:sqlite');
const { MINUTE, data, stats, trainingBoost, breakthroughRate } = require('../src/rules');

function session(t, change = () => {}) {
  const directory = mkdtempSync(join(tmpdir(), 'xiuxian-cultivation-'));
  const databasePath = join(directory, 'game.sqlite');
  let now = Date.parse('2026-11-14T01:00:00Z');
  const game = createGame({ databasePath, now: () => now, random: () => 0 });
  const binding = { groupId: 'group', userId: 'a', nickname: '行者' };
  const run = text => game.handleCommand({ ...binding, text });
  run('修仙');
  const store = openStore(databasePath);
  const player = store.get(binding.groupId, binding.userId);
  Object.assign(player, { realm: 1, exp: 1000, hp: 1000, mp: 500 });
  change(player);
  store.save(binding.groupId, player);
  store.close();
  t.after(() => { game.close(); rmSync(directory, { recursive: true, force: true }); });
  return {
    run,
    guidance: () => game.getGuidance(binding.groupId, binding.userId),
    rawState: () => {
      const db = new DatabaseSync(databasePath, { readOnly: true });
      try { return { players: db.prepare('SELECT group_id,user_id,state FROM players ORDER BY group_id,user_id').all(), worlds: db.prepare('SELECT group_id,state FROM worlds ORDER BY group_id').all() }; }
      finally { db.close(); }
    },
    player: () => game.getPlayer(binding.groupId, binding.userId),
    advance: minutes => { now += minutes * MINUTE; },
    resolve: (request, review) => game.resolveReview({ ...binding, kind: request.kind, requestId: request.requestId, revision: request.revision, review })
  };
}

function assets(player) {
  return { exp: player.exp, hp: player.hp, mp: player.mp, money: player.money, inventory: player.inventory };
}

test('修为已满仍可遇异象，放下不损资产、不占外出间隔，短时间不反复打扰', t => {
  const s = session(t, player => Object.assign(player, { exp: 3000, hp: 3000, mp: 1500 }));
  const before = assets(s.player());
  s.advance(11);
  const first = s.run('状态').reviewRequest;
  assert.equal(s.player().adventure.source, 'cultivation');
  assert.deepEqual(assets(s.player()), before);
  assert.equal(s.player().adventureReadyAt, null);
  s.run('继续修炼');
  assert.equal(s.player().adventure, null);
  assert.deepEqual(assets(s.player()), before);
  s.advance(11);
  assert.equal(s.run('状态').reviewRequest, undefined);
  assert.equal(s.player().adventure, null);
  s.advance(109);
  const second = s.run('状态').reviewRequest;
  assert.notEqual(second.requestId, first.requestId);
  assert.deepEqual(assets(s.player()), before);
});

test('异象等待行动时仍能正常突破与增长修为，不强制先完成剧情', t => {
  const s = session(t);
  s.advance(11);
  const request = s.run('状态').reviewRequest;
  s.resolve(request, { title: '灵台潮生', description: '灵台潮声初起，呼吸之间有一处尚未落定的回响。', clues: ['灵台潮声初起', '尚未落定的回响'], choices: ['随潮声吐纳', '察看回响来路', '强行截断灵息'] });
  const before = s.player();
  s.run('突破');
  assert.equal(s.player().realm, before.realm + 1);
  assert.equal(s.player().adventure.id, before.adventure.id);
  assert.equal(s.player().adventure.status, 'awaiting');
  const exp = s.player().exp;
  s.advance(1);
  s.run('状态');
  assert.ok(s.player().exp > exp);
  assert.equal(s.player().adventure.id, before.adventure.id);
});

test('新手先平稳入门，已有普通历练时修炼异象不会抢走其行动', t => {
  const s = session(t, player => Object.assign(player, { realm: 0, exp: 100, hp: 100, mp: 50 }));
  s.advance(11);
  assert.equal(s.run('状态').reviewRequest, undefined);
  assert.equal(s.player().adventure, null);
  s.run('突破');
  const adventure = s.run('历练').reviewRequest;
  s.advance(11);
  assert.equal(s.run('状态').reviewRequest, undefined);
  assert.equal(s.player().adventure.id, adventure.requestId);
  assert.equal(s.player().adventure.source, 'adventure');
  assert.equal(s.player().cultivationEventAt, null);
});

for (const mode of ['passive', 'closing', 'busy']) {
  test(`getGuidance ${mode}只读真实规则，不结算过期活动或写回旧存档`, t => {
    const s = session(t, player => {
      player.trainingAt = 1;
      player.hp = 1;
      player.equipment.technique = '9001';
      if (mode === 'closing') player.activity = { kind: 'closing', startedAt: 1, label: '闭关', finishCommand: '出关' };
      if (mode === 'busy') player.activity = { kind: 'mission', startedAt: 1, readyAt: 2, label: '悬赏', finishCommand: '悬赏令结算', task: { exp: 999, rate: 100, itemId: null } };
      player.daily.date = '2000-01-01';
    });
    const before = s.rawState();
    const player = s.player();
    const guidance = s.guidance();
    const attributes = stats(player);
    assert.equal(guidance.cultivation.mode, mode);
    assert.equal(guidance.cultivation.expCap, data.realms[player.realm + 1].exp * 1.5);
    assert.equal(guidance.cultivation.hpCap, attributes.maxHp);
    assert.equal(guidance.cultivation.expPerMinute, mode === 'busy' ? 0 : 30 * attributes.efficiency * trainingBoost(player));
    assert.equal(guidance.newcomerGift.claimed, player.giftClaims > 0);
    assert.equal(guidance.newcomerGift.automaticOnJoin, true);
    assert.equal(guidance.newcomerGift.firstGiftAmount, data.gifts[0].money);
    assert.equal(guidance.breakthrough.requiredExp, data.realms[player.realm + 1].exp);
    assert.equal(guidance.breakthrough.successRate, breakthroughRate(player));
    s.advance(120);
    s.guidance();
    assert.deepEqual(s.rawState(), before);
  });
}

test('getGuidance普通突破无旧冷却，大境界严格到期，最高境界无突破且无修为封顶', t => {
  const small = session(t, player => Object.assign(player, { realm: 2, exp: 3000, breakthroughAt: Date.parse('2026-11-14T01:00:00Z') }));
  assert.equal(small.guidance().breakthrough.ready, true);
  assert.equal(small.guidance().breakthrough.successRate, 100);
  assert.equal(small.guidance().breakthrough.cooldownUntil, null);
  const major = session(t, player => Object.assign(player, { realm: 3, exp: 6000, breakthroughAt: Date.parse('2026-11-14T01:00:00Z'), breakthroughBonus: 7, pillBonus: 4 }));
  assert.equal(major.guidance().breakthrough.ready, false);
  assert.equal(major.guidance().breakthrough.successRate, data.realms[3].rate + 11);
  assert.equal(major.guidance().breakthrough.cooldownUntil, Date.parse('2026-11-14T02:00:00Z'));
  major.advance(60);
  assert.equal(major.guidance().breakthrough.ready, true);
  assert.equal(major.guidance().breakthrough.cooldownUntil, null);
  const highest = session(t, player => { player.realm = data.realms.length - 1; });
  assert.equal(highest.guidance().breakthrough, null);
  assert.equal(highest.guidance().cultivation.expCap, null);
});
