'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');
const { data, GameError } = require('../src/rules');
const { handleMission, settleDueMission } = require('../src/mission');

function session(t) {
  const directory = mkdtempSync(join(tmpdir(), 'xiuxian-mission-'));
  const databasePath = join(directory, 'game.sqlite');
  let now = Date.parse('2026-11-14T01:00:00Z');
  let random = 0;
  const game = createGame({ databasePath, now: () => now, random: () => random });
  t.after(() => { game.close(); rmSync(directory, { recursive: true, force: true }); });
  const s = {
    run(text) { return game.handleCommand({ text, userId: 'a', groupId: 'group', nickname: 'a' }); },
    player() { return game.getPlayer('group', 'a'); },
    patch(change) {
      const store = openStore(databasePath);
      try {
        const player = store.get('group', 'a');
        change(player);
        store.save('group', player);
      } finally { store.close(); }
    },
    setTime(value) { now = value; },
    random(value) { random = value; },
    now() { return now; }
  };
  s.run('我要修仙');
  return s;
}

function accept(s) {
  s.run('悬赏令');
  const entry = s.player().board.entries[0];
  s.run('悬赏令接取1');
  assert.deepEqual(s.player().activity.task, entry);
  return s.player().activity;
}

test('settleDueMission到期边界只领取一次，未到期不清锁不扣资源不掷骰', t => {
  const s = session(t);
  const activity = accept(s);
  const player = s.player();
  const before = structuredClone(player);
  let rolls = 0;
  const context = { player, now: activity.readyAt - 1, random: () => { rolls++; return 0; } };
  assert.equal(settleDueMission(context), null);
  assert.deepEqual(player, before);
  assert.equal(rolls, 0);
  assert.throws(() => handleMission({ ...context, text: '悬赏令结算' }), GameError);
  assert.deepEqual(player, before);
  context.now++;
  const message = settleDueMission(context);
  assert.ok(message);
  assert.equal(player.activity, null);
  assert.equal(rolls, 1);
  assert.equal(player.exp - before.exp, activity.task.exp * 2);
  assert.equal(player.money, before.money);
  if (activity.task.itemId !== null) {
    assert.equal(player.inventory[activity.task.itemId], (before.inventory[activity.task.itemId] ?? 0) + 1);
  }
  const receipt = player.journey.at(-1);
  assert.equal(receipt.type, 'mission');
  assert.equal(receipt.bigSuccess, true);
  assert.equal(receipt.expGain, player.exp - before.exp);
  const settled = structuredClone(player);
  assert.equal(settleDueMission(context), null);
  assert.deepEqual(player, settled);
  assert.equal(rolls, 1);
});

test('普通行动先自动领取到期悬赏并释放活动锁，随后可正常历练', t => {
  const s = session(t);
  const activity = accept(s);
  const before = s.player();
  s.setTime(activity.readyAt);
  const result = s.run('历练');
  const after = s.player();
  assert.equal(result.handled, true);
  assert.equal(after.activity, null);
  assert.equal(after.adventure.status, 'generating');
  const receipts = after.journey.filter(entry => entry.type === 'mission');
  assert.equal(receipts.length, 1);
  assert.equal(receipts[0].name, activity.task.name);
  assert.equal(receipts[0].bigSuccess, true);
  assert.ok(result.message.includes(`获得${receipts[0].expGain}修为`));
  assert.equal(result.reviewRequest.kind, 'adventure');
  assert.equal(result.reviewRequest.phase, 'scene');
  assert.equal(after.money, before.money);
  if (activity.task.itemId !== null) {
    assert.equal(after.inventory[activity.task.itemId], (before.inventory[activity.task.itemId] ?? 0) + 1);
  }
  s.run('历练');
  assert.deepEqual(s.player(), after);
});

for (const text of ['悬赏令结算', '悬赏令终止', '悬赏令放弃']) {
  test(`到期${text}领取真实奖励，不扣放弃费用且不留0分钟锁`, t => {
    const s = session(t);
    const activity = accept(s);
    const money = s.player().money;
    s.setTime(activity.readyAt);
    const result = s.run(text);
    assert.equal(result.handled, true);
    assert.equal(s.player().activity, null);
    assert.equal(s.player().money, money);
    assert.equal(s.player().journey.filter(entry => entry.type === 'mission').length, 1);
    const settled = s.player();
    s.run('悬赏令结算');
    assert.deepEqual(s.player(), settled);
  });
}

test('未到期显式放弃仍按原任务经济收费，失败结算仍得原基础修为', t => {
  const s = session(t);
  s.patch(player => { player.money = Math.max(player.money, data.missionConfig.give_up_cost); });
  accept(s);
  const money = s.player().money;
  s.run('悬赏令终止');
  assert.equal(s.player().money, money - data.missionConfig.give_up_cost);
  assert.equal(s.player().activity, null);
  s.patch(player => { player.realm = 3; player.exp = 1000; player.hp = 1000; player.board = null; });
  s.random(0.999999);
  const hard = accept(s);
  const player = s.player();
  assert.ok(hard.task.rate < 100);
  const before = structuredClone(player);
  assert.ok(settleDueMission({ player, now: hard.readyAt, random: () => 0.999999 }));
  assert.equal(player.activity, null);
  assert.equal(player.exp - before.exp, hard.task.exp);
  assert.equal(player.money, before.money);
  assert.deepEqual(player.inventory, before.inventory);
  assert.equal(player.journey.at(-1).success, false);
  assert.equal(player.journey.at(-1).bigSuccess, false);
});

test('悬赏真实列表按钮按展示编号接取，忙碌或修为满时不提供假接取', t => {
  const s = session(t);
  const board = s.run('悬赏令');
  const tasks = s.player().board.entries;
  const choice = board.choices.find(option => option.command === '悬赏令接取 2');
  assert.ok(choice);
  const money = s.player().money;
  s.run(choice.command);
  assert.deepEqual(s.player().activity.task, tasks[1]);
  assert.equal(s.player().money, money);
  assert.equal(s.run('悬赏令').choices.some(option => option.command.startsWith('悬赏令接取')), false);
  s.patch(player => { player.activity = null; player.exp = data.realms[player.realm + 1].exp * 1.5; });
  assert.equal(s.run('悬赏令').choices.some(option => option.command.startsWith('悬赏令接取')), false);
});
