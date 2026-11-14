'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');
const { MINUTE, stats } = require('../src/rules');

function session(t) {
  const directory = mkdtempSync(join(tmpdir(), 'xiuxian-host-'));
  const databasePath = join(directory, 'game.sqlite');
  let now = Date.parse('2026-11-13T01:00:00Z');
  const game = createGame({ databasePath, now: () => now, random: () => 0.999999 });
  const event = text => ({ groupId: 'group', userId: 'player', nickname: '玩家', text });
  game.handleCommand(event('修仙'));
  const player = () => game.getPlayer('group', 'player');
  const seed = change => {
    const store = openStore(databasePath);
    try { const p = store.get('group', 'player'); change(p); store.save('group', p); }
    finally { store.close(); }
  };
  t.after(() => { game.close(); rmSync(directory, { recursive: true, force: true }); });
  return { game, event, player, seed, databasePath, now: () => now, advance: minutes => { now += minutes * MINUTE; } };
}

test('旧待评分存档恢复普通突破，不损钱包背包并持久化晋升', async t => {
  const s = session(t);
  s.seed(p => {
    p.exp = 1500; p.hp = 100; p.mp = 50; p.money = 1074;
    p.inventory['1999'] = 2;
    p.breakthroughTrial = { status: 'judging', receipts: [], fromRealm: 0 };
    p.insightReviews = [{ review: 'old' }];
    delete p.trainingAt;
  });
  const result = await s.game.handleMessage(s.event('突破'));
  assert.equal(result.reviewRequest, undefined);
  const p = s.player();
  assert.equal(p.realm, 1);
  assert.equal(p.exp, 1500);
  assert.equal(p.money, 1074);
  assert.equal(p.inventory['1999'], 2);
  assert.equal(p.hp, stats(p).maxHp);
  assert.equal(p.mp, stats(p).maxMp);
  assert.equal(Object.hasOwn(p, 'breakthroughTrial'), false);
  const rebuilt = createGame({ databasePath: s.databasePath, now: s.now });
  try { assert.equal(rebuilt.getPlayer('group', 'player').realm, 1); }
  finally { rebuilt.close(); }
});

test('旧闭关时间只结算一次，修为增长后按新上限疗伤', t => {
  const s = session(t);
  s.seed(p => {
    p.root.speed = 1; p.hp = 100; p.mp = 50;
    delete p.trainingAt;
    p.activity = { kind: 'closing', label: '闭关', startedAt: s.now() - 1353.96 * MINUTE, finishCommand: '出关' };
  });
  s.game.handleCommand(s.event('状态'));
  const p = s.player();
  assert.equal(p.exp, 1500);
  assert.equal(p.hp, 1500);
  assert.equal(p.mp, 750);
  assert.equal(p.activity, null);
  const again = s.game.handleCommand(s.event('状态'));
  assert.equal(again.handled, true);
  assert.deepEqual(s.player(), p);
});

test('碎片化查询与一次查询获得相同修炼收益，不重复领取或花灵石', t => {
  const s = session(t);
  s.seed(p => { p.root.speed = 1; });
  const startMoney = s.player().money;
  for (let i = 0; i < 20; i++) { s.advance(0.001); s.game.handleCommand(s.event('状态')); }
  assert.equal(s.player().exp, 102);
  assert.equal(s.player().money, startMoney);
  const p = s.player();
  s.game.handleCommand(s.event('状态'));
  assert.deepEqual(s.player(), p);
});

test('尚未结束的悬赏不与默认修炼重叠领取', t => {
  const s = session(t);
  s.seed(p => { p.activity = { kind: 'mission', label: '悬赏任务', startedAt: s.now(), readyAt: s.now() + 60 * MINUTE, finishCommand: '悬赏令结算', task: { minutes: 60 } }; });
  s.advance(1);
  s.game.handleCommand(s.event('状态'));
  assert.equal(s.player().exp, 100);
  assert.equal(s.player().activity.kind, 'mission');
});

test('不存在账号的模型回写不创建账号，也不修改其他玩家', t => {
  const s = session(t);
  const request = s.game.handleCommand(s.event('历练')).reviewRequest;
  const before = s.player();
  const result = s.game.resolveReview({ groupId: 'group', userId: 'missing-user',
    kind: request.kind, requestId: request.requestId, revision: request.revision,
    review: { title: '护送过溪', description: '弟子请你护送他过溪。左桥可通行，右桥会割伤手脚。',
      clues: ['左桥可通行', '右桥会割伤手脚'], choices: ['沿左桥护送', '向弟子问路', '踏上右桥'] } });
  assert.equal(result.handled, false);
  assert.equal(s.game.getPlayer('group', 'missing-user'), null);
  assert.deepEqual(s.player(), before);
});
