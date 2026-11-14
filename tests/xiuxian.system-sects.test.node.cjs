'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');
const { data, items, stats } = require('../src/rules');
const { materialSlot } = require('../src/sect');

function session(t) {
  const directory = mkdtempSync(join(tmpdir(), 'xiuxian-system-sects-'));
  const databasePath = join(directory, 'game.sqlite');
  let now = Date.parse('2026-11-14T01:00:00Z');
  let random = 0;
  let game = createGame({ databasePath, now: () => now, random: () => random });
  let store = openStore(databasePath);
  t.after(() => { store.close(); game.close(); rmSync(directory, { recursive: true, force: true }); });
  return {
    run(text, userId = 'a', groupId = 'group', targetId) {
      return game.handleCommand({ text, userId, groupId, targetId, nickname: userId });
    },
    register(userId = 'a', groupId = 'group', realm = 1) {
      this.run('我要修仙', userId, groupId);
      this.patch(player => {
        player.realm = realm;
        player.exp = Math.max(100, data.realms[realm].exp);
        player.hp = stats(player).maxHp;
        player.mp = stats(player).maxMp;
      }, userId, groupId);
    },
    player(userId = 'a', groupId = 'group') { return game.getPlayer(groupId, userId); },
    patch(change, userId = 'a', groupId = 'group') {
      const player = game.getPlayer(groupId, userId);
      change(player);
      store.save(groupId, player);
    },
    world(groupId = 'group') { return store.getWorld(groupId); },
    patchWorld(change, groupId = 'group') {
      const world = store.getWorld(groupId);
      change(world);
      store.saveWorld(groupId, world);
    },
    systemSects(groupId = 'group') { return Object.values(this.world(groupId).sects).filter(sect => sect.system); },
    joinSystem(userId = 'a', groupId = 'group') {
      const shown = this.run('宗门列表', userId, groupId);
      const choice = shown.choices.find(option => option.command.startsWith('加入宗门 ')
        && this.world(groupId).sects[option.command.split(' ')[1]].system);
      assert.ok(choice);
      this.run(choice.command, userId, groupId);
      return this.world(groupId).sects[String(this.player(userId, groupId).sectId)];
    },
    advanceMinutes(minutes) { now += minutes * 60_000; },
    setRandom(value) { random = value; },
    reopen() {
      store.close(); game.close();
      game = createGame({ databasePath, now: () => now, random: () => random });
      store = openStore(databasePath);
    },
    getters(userId = 'a', groupId = 'group') {
      game.getPlayer(groupId, userId);
      game.getGuidance(groupId, userId);
      game.getChoiceState(groupId, userId);
      store.getWorld(groupId);
      store.list(groupId);
    },
    choiceState(userId = 'a', groupId = 'group') { return game.getChoiceState(groupId, userId); },
    rawState() {
      const db = new DatabaseSync(databasePath, { readOnly: true });
      try {
        return {
          players: db.prepare('SELECT group_id,user_id,state FROM players ORDER BY group_id,user_id').all(),
          worlds: db.prepare('SELECT group_id,state FROM worlds ORDER BY group_id').all()
        };
      } finally { db.close(); }
    },
    now() { return now; }
  };
}

function existingSect(s, id, name, ownerId) {
  return {
    id, name, ownerId, scale: 123_456, reserve: 234_567, materials: 345_678,
    techniques: ['9001'], skills: [], elixirRoomLevel: 0,
    createdAt: s.now() - 1_000, lastMaterialSlot: materialSlot(s.now()),
    lastMaintenanceDay: Math.floor((s.now() + 8 * 60 * 60_000) / (24 * 60 * 60_000))
  };
}

function creator(s, userId = 'a') {
  const realm = data.realms.findIndex(entry => entry.name === '元婴境圆满');
  s.patch(player => {
    player.realm = realm; player.exp = data.realms[realm].exp;
    player.hp = stats(player).maxHp; player.mp = stats(player).maxMp; player.money = 10_000_000;
  }, userId);
}

test('空世界通过宗门操作一次生成常驻NPC宗门，不造玩家或自动入宗', t => {
  const s = session(t);
  s.register();
  assert.equal(s.world().systemSectsSeeded, false);
  assert.deepEqual(s.world().sects, {});
  const playersBefore = s.rawState().players.length;
  const shown = s.run('宗门列表');
  const seeded = s.systemSects();
  assert.equal(seeded.length, 3);
  assert.equal(new Set(seeded.map(sect => sect.systemKey)).size, 3);
  assert.equal(s.world().systemSectsSeeded, true);
  assert.equal(s.world().nextSectId, Math.max(...seeded.map(sect => sect.id)) + 1);
  assert.equal(s.player().sectId, null);
  assert.equal(s.rawState().players.length, playersBefore);
  for (const sect of seeded) {
    assert.equal(sect.ownerId, null);
    assert.ok(sect.ownerName);
    assert.ok(Number.isSafeInteger(sect.id));
    assert.ok(sect.id > 0);
    assert.equal(sect.minJoinRealm, 1);
    assert.equal(sect.scale, 1_500_000);
    assert.equal(sect.reserve, 200_000);
    assert.equal(sect.materials, 2_000_000);
    assert.equal(sect.elixirRoomLevel, 1);
    assert.ok(sect.techniques.every(id => items.get(id).kind === 'technique'));
    assert.ok(sect.skills.every(id => items.get(id).kind === 'skill'));
    assert.ok(shown.message.includes(sect.ownerName));
    assert.ok(shown.message.includes(data.realms[sect.minJoinRealm].name));
  }
  const before = s.world();
  for (let i = 0; i < 3; i++) s.run('宗门列表');
  assert.deepEqual(s.world(), before);
});

test('已有玩家宗门与贡献不变，系统复用正常计数且后续玩家创建继续递增', t => {
  const s = session(t);
  s.register('owner'); s.register('a');
  const old = existingSect(s, 7, '旧青云宗', 'owner');
  const other = existingSect(s, 11, '旧天衍宗', 'owner');
  s.patchWorld(world => {
    world.sects = { '7': old, '11': other };
    world.nextSectId = 42;
    delete world.systemSectsSeeded;
  });
  s.patch(player => { player.sectId = 7; player.sectPosition = 0; player.sectContribution = 876_543; }, 'owner');
  const playerBefore = s.player('owner');
  s.run('宗门列表');
  assert.deepEqual(s.world().sects['7'], old);
  assert.deepEqual(s.world().sects['11'], other);
  assert.deepEqual(s.player('owner'), playerBefore);
  assert.equal(s.world().nextSectId, 42 + s.systemSects().length);
  assert.equal(Object.keys(s.world().sects).length, 5);
  assert.ok(s.systemSects().every(sect => sect.id >= 42));
  assert.equal(new Set(Object.values(s.world().sects).map(sect => sect.id)).size, 5);
  creator(s);
  const nextId = s.world().nextSectId;
  s.run('创建宗门 新天机宗');
  assert.equal(s.player().sectId, nextId);
  assert.equal(s.world().nextSectId, nextId + 1);
  assert.equal(s.world().sects['7'].ownerId, 'owner');
});

for (const counter of [undefined, 1, 23]) {
  test(`旧存档计数${counter ?? '缺失'}只在宗门事务补齐到已有编号之后`, t => {
    const s = session(t);
    s.register();
    const old = existingSect(s, 23, '旧归元宗', 'old-owner');
    s.patchWorld(world => {
      world.sects = { '23': old };
      if (counter === undefined) delete world.nextSectId;
      else world.nextSectId = counter;
      delete world.systemSectsSeeded;
    });
    const raw = s.rawState();
    s.getters();
    assert.deepEqual(s.rawState(), raw);
    s.run('宗门列表');
    assert.deepEqual(s.world().sects['23'], old);
    assert.ok(s.systemSects().every(sect => sect.id > old.id));
    assert.equal(s.world().nextSectId, old.id + 1 + s.systemSects().length);
    const after = s.world();
    s.run('宗门列表');
    assert.deepEqual(s.world(), after);
  });
}

test('消费与捐献持久化，重新打开和重复查询不重置资源或重复seed', t => {
  const s = session(t);
  s.register();
  const sect = s.joinSystem();
  s.patch(player => { player.money = 100_000; });
  s.run('宗门捐献 30000');
  s.run(`学习宗门功法 ${sect.techniques[0]}`);
  const before = s.world();
  assert.equal(before.sects[String(sect.id)].materials, 1_400_000);
  assert.equal(before.sects[String(sect.id)].reserve, 230_000);
  s.reopen();
  assert.deepEqual(s.world(), before);
  s.run('宗门列表'); s.run('我的宗门');
  assert.deepEqual(s.world(), before);
  assert.equal(s.systemSects().length, 3);
  assert.equal(s.player().equipment.technique, sect.techniques[0]);
  assert.equal(s.player().sectPosition, 3);
});

test('本群惰性生成与资源及玩家身份按群隔离', t => {
  const s = session(t);
  s.register('a', 'first'); s.register('a', 'second');
  const first = s.joinSystem('a', 'first');
  assert.equal(s.world('second').systemSectsSeeded, false);
  assert.deepEqual(s.world('second').sects, {});
  const second = s.joinSystem('a', 'second');
  const secondBefore = s.world('second');
  s.patch(player => { player.money = 500_000; }, 'a', 'first');
  s.run('宗门捐献 300000', 'a', 'first');
  assert.equal(s.world('first').sects[String(first.id)].reserve, 500_000);
  assert.deepEqual(s.world('second'), secondBefore);
  assert.equal(s.player('a', 'first').sectPosition, 1);
  assert.equal(s.player('a', 'second').sectId, second.id);
  assert.equal(s.player('a', 'second').sectPosition, 4);
  assert.equal(s.player('a', 'second').sectContribution, 0);
});

test('加入条件过滤原生choices，低境界仍能加入玩家宗门且不能冒用他人状态', t => {
  const s = session(t);
  s.register('owner'); s.register('a', 'group', 0); s.register('b');
  creator(s, 'owner');
  s.run('创建宗门 灵溪宗', 'owner');
  const playerSectId = s.player('owner').sectId;
  const shown = s.run('宗门列表');
  const joinChoices = shown.choices.filter(choice => choice.command.startsWith('加入宗门 '));
  assert.deepEqual(joinChoices.map(choice => Number(choice.command.split(' ')[1])), [playerSectId]);
  const system = s.systemSects()[0];
  const before = s.choiceState();
  assert.match(s.run(`加入宗门 ${system.id}`).message, /至少需要/u);
  assert.equal(s.choiceState(), before);
  s.run(joinChoices[0].command);
  assert.equal(s.player().sectId, playerSectId);
  assert.equal(s.player('b').sectId, null);
  const bound = s.run('宗门列表');
  assert.ok(bound.choices.every(choice => !choice.command.startsWith('加入宗门 ')));
  s.run(`加入宗门 ${system.id}`, 'b');
  assert.equal(s.player('b').sectId, system.id);
  assert.equal(s.player().sectId, playerSectId);
});

test('免费气血任务在三日达到亲传与资源资格，贡献消耗不降职，离宗清理个人状态', t => {
  const s = session(t);
  s.register();
  const sect = s.joinSystem();
  assert.equal(s.player().sectPosition, 4);
  const initial = s.choiceState();
  for (const command of ['升级攻击修炼', '宗门丹药领取', `学习宗门功法 ${sect.techniques[0]}`]) {
    assert.match(s.run(command).message, /外门弟子/u);
    assert.equal(s.choiceState(), initial);
  }
  let completed = 0;
  for (const count of [3, 3, 2]) {
    for (let i = 0; i < count; i++) {
      const taken = s.run('宗门任务接取');
      assert.ok(s.player().sectTask);
      assert.ok(taken.choices.every(choice => choice.command !== '宗门任务完成'));
      const waiting = s.player().sectTask;
      s.run('宗门任务完成');
      assert.deepEqual(s.player().sectTask, waiting);
      s.advanceMinutes(15);
      const ready = s.run('我的宗门任务');
      const finish = ready.choices.find(choice => choice.command === '宗门任务完成');
      assert.ok(finish);
      s.run(finish.command);
      completed++;
      assert.equal(s.player().sectContribution, completed * 14_000);
      assert.equal(s.player().sectTask, null);
    }
    if (completed === 3) {
      assert.equal(s.player().sectPosition, 3);
      const manuals = s.run('宗门功法查询');
      const learning = manuals.choices.find(choice => choice.command.startsWith('学习宗门功法 '));
      assert.ok(learning);
      s.run(learning.command);
      assert.equal(s.player().equipment.technique, sect.techniques[0]);
    }
    if (completed < 8) {
      const before = s.choiceState();
      assert.match(s.run('宗门任务接取').message, /今日已完成3次/u);
      assert.equal(s.choiceState(), before);
      s.advanceMinutes(24 * 60);
    }
  }
  assert.equal(s.player().sectPosition, 2);
  assert.equal(s.player().sectContribution, 112_000);
  const resources = s.run('我的宗门');
  const claim = resources.choices.find(choice => choice.command === '宗门丹药领取');
  const practice = resources.choices.find(choice => choice.command === '升级攻击修炼');
  assert.ok(claim); assert.ok(practice);
  const pills = s.player().inventory['1999'] ?? 0;
  s.run(claim.command);
  assert.equal(s.player().inventory['1999'], pills + 1);
  s.run(claim.command);
  assert.equal(s.player().inventory['1999'], pills + 1);
  s.run(practice.command);
  assert.equal(s.player().attackPractice, 1);
  assert.equal(s.player().sectContribution, 12_000);
  s.run('我的宗门');
  assert.equal(s.player().sectPosition, 2);
  s.run('宗门任务接取');
  assert.ok(s.player().sectTask);
  const worldBeforeExit = s.world();
  s.run('退出宗门');
  assert.equal(s.player().sectId, null);
  assert.equal(s.player().sectPosition, null);
  assert.equal(s.player().sectContribution, 0);
  assert.equal(s.player().sectTask, null);
  assert.deepEqual(s.world(), worldBeforeExit);
  assert.equal(s.player().attackPractice, 1);
});

test('贡献晋升最高长老，NPC宗门越权治理始终拒绝并回滚', t => {
  const s = session(t);
  s.register(); s.register('b');
  const sect = s.joinSystem();
  s.run(`加入宗门 ${sect.id}`, 'b');
  s.patch(player => { player.money = 1_000_000; });
  s.run('宗门捐献 300000');
  assert.equal(s.player().sectPosition, 1);
  s.run('宗门捐献 500000');
  assert.equal(s.player().sectPosition, 1);
  assert.equal(s.world().sects[String(sect.id)].ownerId, null);
  const members = s.run('宗门成员查询');
  assert.ok(members.message.includes(sect.ownerName));
  for (const position of [1, 0]) {
    s.patch(player => { player.sectPosition = position; });
    for (const command of ['宗门职位变更 @b 2', '踢出宗门 @b', '宗主传位 @b', '宗门功法搜寻', '宗门神通搜寻', '宗门丹房建设']) {
      const before = s.rawState();
      assert.equal(s.run(command, 'a', 'group', 'b').handled, true);
      assert.deepEqual(s.rawState(), before);
      assert.equal(s.player('b').sectPosition, 4);
      assert.equal(s.world().sects[String(sect.id)].ownerId, null);
    }
  }
  s.patch(player => { player.sectPosition = 1; });
  s.run('退出宗门');
  assert.ok(s.world().sects[String(sect.id)].system);
  assert.equal(s.systemSects().length, 3);
});

test('玩家创建门槛、宗主和长老治理与传位规则保持可用', t => {
  const s = session(t);
  for (const userId of ['owner', 'elder', 'member', 'outsider']) s.register(userId);
  const before = s.choiceState('owner');
  assert.match(s.run('创建宗门 紫霄宗', 'owner').message, /元婴境圆满/u);
  assert.equal(s.choiceState('owner'), before);
  creator(s, 'owner');
  s.patch(player => { player.money = 3_999_999; }, 'owner');
  assert.match(s.run('创建宗门 紫霄宗', 'owner').message, /灵石不足/u);
  s.patch(player => { player.money = 10_000_000; }, 'owner');
  s.run('创建宗门 紫霄宗', 'owner');
  assert.equal(s.player('owner').money, 6_000_000);
  const sectId = s.player('owner').sectId;
  assert.equal(s.world().nextSectId, sectId + 1);
  assert.equal(s.world().sects[String(sectId)].system, false);
  for (const userId of ['elder', 'member']) s.run(`加入宗门 ${sectId}`, userId);
  s.run('宗门职位变更 @elder 1', 'owner', 'group', 'elder');
  assert.equal(s.player('elder').sectPosition, 1);
  s.run('宗门职位变更 @member 3', 'elder', 'group', 'member');
  assert.equal(s.player('member').sectPosition, 3);
  const playerBefore = s.player('owner');
  assert.match(s.run('踢出宗门 @owner', 'elder', 'group', 'owner').message, /不能踢出/u);
  assert.deepEqual(s.player('owner'), playerBefore);
  s.run('踢出宗门 @member', 'elder', 'group', 'member');
  assert.equal(s.player('member').sectId, null);
  s.patch(player => { player.money = 500_000; }, 'member');
  s.run(`加入宗门 ${sectId}`, 'member');
  s.run('宗门捐献 300000', 'member');
  assert.equal(s.player('member').sectPosition, 4);
  s.run('宗主传位 @elder', 'owner', 'group', 'elder');
  assert.equal(s.world().sects[String(sectId)].ownerId, 'elder');
  assert.equal(s.player('elder').sectPosition, 0);
  assert.equal(s.player('owner').sectPosition, 1);
  assert.match(s.run('退出宗门', 'elder').message, /宗主须先传位/u);
  s.run('退出宗门', 'owner');
  assert.equal(s.player('owner').sectId, null);
  assert.equal(s.world().sects[String(sectId)].ownerId, 'elder');
  assert.equal(s.player('outsider').sectId, null);
});

test('只读getter与旧世界规范化不seed、不推进时钟结算或写回存档', t => {
  const s = session(t);
  const empty = s.rawState();
  s.getters();
  assert.deepEqual(s.rawState(), empty);
  s.register();
  s.patchWorld(world => { delete world.systemSectsSeeded; });
  const old = s.rawState();
  s.advanceMinutes(24 * 60);
  s.getters();
  assert.deepEqual(s.rawState(), old);
  assert.equal(s.world().systemSectsSeeded, false);
  assert.deepEqual(s.world().sects, {});
  s.run('宗门列表');
  const seeded = s.rawState();
  s.advanceMinutes(24 * 60);
  s.getters();
  assert.deepEqual(s.rawState(), seeded);
  assert.equal(s.systemSects().length, 3);
});
