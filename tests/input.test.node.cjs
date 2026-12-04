'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync, symlinkSync, writeFileSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { DatabaseSync } = require('node:sqlite');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');

function session(t) {
  const directory = mkdtempSync(join(tmpdir(), 'qqbot-game-input-'));
  const databasePath = join(directory, 'game.sqlite');
  let clockCalls = 0;
  let randomCalls = 0;
  const game = createGame({ databasePath,
    now: () => { clockCalls++; return Date.parse('2026-11-13T01:00:00Z'); },
    random: () => { randomCalls++; return 0; } });
  t.after(() => { game.close(); rmSync(directory, { recursive: true, force: true }); });
  const event = (text, extra = {}) => ({ groupId: 'group', userId: 'player', nickname: '同名', text, ...extra });
  const snapshot = () => {
    const database = new DatabaseSync(databasePath, { readOnly: true });
    try {
      return { players: database.prepare('SELECT * FROM players ORDER BY group_id, user_id').all(),
        worlds: database.prepare('SELECT * FROM worlds ORDER BY group_id').all() };
    } finally { database.close(); }
  };
  return { game, event, snapshot, calls: () => ({ clockCalls, randomCalls }) };
}

test('解析普通命令及未知文本不创建玩家、不刷新世界、不调用时钟或随机数', t => {
  const s = session(t);
  const before = s.snapshot();
  for (const text of ['我要修仙', '修仙签到', '/秘境查询', '使用 1101 0', '悬赏令接取4', '仙缘查询', '表白苏姗姗', '灵宠商店', '喂养灵宠 qingling 0']) {
    assert.ok(s.game.parseInput(s.event(text)));
  }
  for (const text of ['普通聊天', '今天吃什么', '使用电脑查资料', '查询天气', '购买建议有哪些', '切磋一下想法', '改名字好吗', '灵宠很可爱', '灵宠出战以后会怎样']) {
    assert.equal(s.game.parseInput(s.event(text)), null);
    assert.equal(s.game.handleCommand(s.event(text)).handled, false);
  }
  assert.deepEqual(s.game.parseInput(s.event(' /购买   1101  2 ')), { text: '购买 1101 2' });
  assert.deepEqual(s.game.parseInput(s.event(' ／我的状态 ')), { text: '我的状态' });
  assert.deepEqual(s.calls(), { clockCalls: 0, randomCalls: 0 });
  assert.deepEqual(s.snapshot(), before);
});

test('参数错误的明确游戏请求返回业务错误且不改变资产', t => {
  const s = session(t);
  s.game.handleCommand(s.event('我要修仙'));
  const before = s.snapshot();
  for (const text of ['悬赏令接取', '悬赏令接取4', '使用', '使用 1101 0', '装备 不存在', '物品信息不存在', '讨伐邪魔零', '积分兑换2']) {
    assert.ok(s.game.parseInput(s.event(text)), text);
    const result = s.game.handleCommand(s.event(text));
    assert.equal(result.handled, true, text);
    assert.ok(result.message, text);
    assert.deepEqual(s.snapshot(), before, text);
  }
});

test('非授权指令没有入口，也不能修改新玩家或世界', t => {
  const s = session(t);
  s.game.handleCommand(s.event('我要修仙'));
  const before = s.snapshot();
  for (const text of ['测试帮助', '测试加灵石 100000', '/测试设境界 20', '神秘力量 @玩家 100000', '群拍卖会开启', '仙缘生成']) {
    assert.equal(s.game.parseInput(s.event(text)), null);
    assert.equal(s.game.handleCommand(s.event(text)).handled, false);
  }
  assert.deepEqual(s.snapshot(), before);
});


test('数据库及已存在的SQLite辅助文件不能经符号链接切到另一份数据', t => {
  const directory = mkdtempSync(join(tmpdir(), 'qqbot-game-link-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const target = join(directory, 'protected');
  writeFileSync(target, '原数据');
  for (const suffix of ['', '-wal', '-shm']) {
    const databasePath = join(directory, `game${suffix || '-main'}.sqlite`);
    symlinkSync(target, `${databasePath}${suffix}`);
    assert.throws(() => createGame({ databasePath }), /符号链接/u);
    assert.equal(readFileSync(target, 'utf8'), '原数据');
  }
});

test('剧情选项编号及完整标签只在本玩家待行动状态解析，解析不写库或调用随机时钟', t => {
  for (const count of [3, 4]) {
    const s = session(t);
    s.game.handleCommand(s.event('我要修仙'));
    const request = s.game.handleCommand(s.event('历练')).reviewRequest;
    const scene = { title: '护送过溪', description: '弟子请你护送他过溪。左桥可通行，右桥会割伤手脚。', clues: ['左桥可通行', '右桥会割伤手脚'], choices: ['沿左桥护送', '向弟子问路', '踏上右桥', '察看桥缝'].slice(0, count) };
    s.game.resolveReview({ groupId: 'group', userId: 'player', kind: 'adventure', requestId: request.requestId, revision: request.revision, review: scene });
    const player = s.game.getPlayer('group', 'player');
    const before = s.snapshot();
    const calls = s.calls();
    for (let index = 0; index < count; index++) {
      for (const text of [String(index + 1), player.adventure.scene.choices[index]]) {
        assert.deepEqual(s.game.parseInput(s.event(text)), { text });
        assert.equal(s.game.parseInput(s.event(text, { userId: 'other' })), null);
      }
    }
    for (const text of ['稳妥', '冒险', '1稳妥', '2冒险', '5', ...(count === 3 ? ['4'] : [])]) assert.equal(s.game.parseInput(s.event(text)), null);
    assert.deepEqual(s.snapshot(), before);
    assert.deepEqual(s.calls(), calls);
  }
});
