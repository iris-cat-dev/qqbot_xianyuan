'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');
const { data, items, MINUTE, playerRank } = require('../src/rules');
const { recognizesAdventure, canAnswerAdventure, handleAdventure, offerCultivationEvent } = require('../src/adventure');

const SCENE = { title: '竹林护符', description: '竹林中的巡山弟子正被紊乱灵雾困住。他请你辨明灵气流向，身后的破裂护符不断闪烁。', clues: ['辨明灵气流向', '破裂护符不断闪烁'], choices: ['用竹叶试探气流', '向弟子问路', '冲进紊乱灵雾'] };
function decision(outcome = 'success', risk = 'safe') {
  return { outcome, risk, feedback: outcome === 'success' ? '你停在灵雾边缘，用竹叶试探气流。巡山弟子看懂你的手势，沿平缓处绕开了紊乱灵气，向你拱手道谢。' : outcome === 'mixed' ? '你用竹叶试出一段平缓气流，但还未找到完整的退路，弟子暂时稳住了身形。' : '你没有辨明通行的气流，弟子仍被灵雾困住。' };
}

function session(t, judge) {
  const directory = mkdtempSync(join(tmpdir(), 'xiuxian-adventure-'));
  const databasePath = join(directory, 'game.sqlite');
  let now = Date.parse('2026-11-14T01:00:00Z');
  let random = 0.5;
  let randomCalls = 0;
  const options = { databasePath, now: () => now, random: () => { randomCalls++; return random; }, ...(judge ? { judge } : {}) };
  let game = createGame(options);
  t.after(() => { game.close(); rmSync(directory, { recursive: true, force: true }); });
  function event(text, userId = 'a', groupId = 'group', answer = false) {
    return { text, userId, groupId, nickname: userId, answer };
  }
  const s = {
    run(text, userId, groupId, answer) { return game.handleCommand(event(text, userId, groupId, answer)); },
    message(text, userId, groupId, answer) { return game.handleMessage(event(text, userId, groupId, answer)); },
    resolve(request, review, userId = 'a', groupId = 'group') {
      return game.resolveReview({ userId, groupId, kind: request.kind, requestId: request.requestId, revision: request.revision, review });
    },
    open(userId = 'a', groupId = 'group', scene = SCENE) {
      const request = s.run('历练', userId, groupId).reviewRequest;
      assert.equal(request.phase, 'scene');
      s.resolve(request, scene, userId, groupId);
      assert.equal(s.player(userId, groupId).adventure.status, 'awaiting');
      return request;
    },
    legacyOpen(source = 'adventure') {
      const request = source === 'cultivation' ? s.offer('insight').reviewRequest : s.run('历练').reviewRequest;
      s.patch(player => {
        player.adventure.reviewRequest.schema = { type: 'object', properties: { title: { type: 'string' }, description: { type: 'string' } }, required: ['title', 'description'], additionalProperties: false };
      });
      s.resolve(request, { title: SCENE.title, description: SCENE.description });
      assert.equal(s.player().adventure.status, 'awaiting');
      return request;
    },
    player(userId = 'a', groupId = 'group') { return game.getPlayer(groupId, userId); },
    patch(change, userId = 'a', groupId = 'group') {
      const store = openStore(databasePath);
      try {
        const player = store.get(groupId, userId);
        change(player);
        store.save(groupId, player);
      } finally { store.close(); }
    },
    offer(kind) {
      let result;
      s.patch(player => {
        const context = { player, now, random: () => random, text: '状态' };
        const message = offerCultivationEvent(context, kind);
        result = { handled: message !== null, message, reviewRequest: context.reviewRequest };
      });
      return result;
    },
    advance(milliseconds) { now += milliseconds; },
    random(value) { random = value; randomCalls = 0; },
    randomCalls() { return randomCalls; },
    reopen() { game.close(); game = createGame(options); },
    now() { return now; }
  };
  s.run('我要修仙');
  return s;
}

function resources(player) {
  const { exp, money, hp, mp, inventory } = player;
  return { exp, money, hp, mp, inventory };
}

function herbGain(before, after, expected = 1) {
  const gains = after.journey.at(-1).itemGains;
  assert.equal(gains.length, expected ? 1 : 0);
  const inventory = { ...before.inventory };
  if (expected) {
    const gain = gains[0];
    assert.equal(gain.kind, 'herb');
    assert.equal(gain.count, expected);
    const rank = playerRank(before);
    const nearest = Math.min(...[...items.values()].filter(item => item.kind === 'herb' && item.rank >= rank).map(item => item.rank));
    assert.equal(gain.rank, nearest);
    assert.equal(items.get(gain.id).name, gain.name);
    inventory[gain.id] = (inventory[gain.id] ?? 0) + expected;
  }
  assert.deepEqual(after.inventory, inventory);
}

test('无judge仅返回真实生成请求，重复历练稳定续接且不伪造场景或等待玩家', async t => {
  const s = session(t);
  const before = s.player();
  s.random(0);
  const opened = await s.message('历练');
  const player = s.player();
  assert.equal(opened.handled, true);
  assert.equal(opened.reviewRequest.kind, 'adventure');
  assert.equal(opened.reviewRequest.phase, 'scene');
  assert.equal(opened.reviewRequest.revision, 0);
  assert.equal(player.adventure.status, 'generating');
  assert.equal(player.adventure.scene, null);
  assert.equal(player.adventure.promptMessage, '');
  assert.equal(canAnswerAdventure(player), false);
  assert.deepEqual(resources(player), resources(before));
  assert.equal(player.activity, null);
  assert.equal(s.run('我的行动', 'a', 'group', true).handled, false);
  assert.deepEqual(s.run('历练').reviewRequest, opened.reviewRequest);
  assert.deepEqual(s.player(), player);
});

test('普通历练仅首次场景落地和awaiting续接出图，查询、判定及重复回执不重发', t => {
  const s = session(t);
  const images = [];
  const consume = result => {
    if (result.sceneImage) images.push(result.sceneImage);
    return result;
  };
  const opened = consume(s.run('历练'));
  consume(s.run('历练'));
  assert.equal(images.length, 0);
  const displayed = consume(s.resolve(opened.reviewRequest, SCENE));
  const awaiting = s.player();
  assert.deepEqual(images, [{
    kind: 'adventure', adventureId: awaiting.adventure.id, revision: awaiting.adventure.revision,
    sceneId: awaiting.adventure.scene.id, title: SCENE.title, description: SCENE.description
  }]);
  assert.ok(displayed.message.includes(images[0].description));
  for (const input of ['历练结果', '我的状态', '我的背包', '历练帮助']) consume(s.run(input));
  consume(s.resolve(opened.reviewRequest, SCENE));
  assert.equal(images.length, 1);
  s.reopen();
  const resumed = consume(s.run('历练'));
  assert.deepEqual(images[1], images[0]);
  assert.deepEqual(resumed.choices, displayed.choices);
  const judging = consume(s.run(resumed.choices[0].command));
  assert.equal(JSON.parse(judging.reviewRequest.prompt).scene.id, images[0].sceneId);
  consume(s.run('历练'));
  consume(s.resolve(opened.reviewRequest, SCENE));
  const settled = consume(s.resolve(judging.reviewRequest, decision()));
  const after = s.player();
  consume(s.resolve(judging.reviewRequest, decision('failure')));
  consume(s.resolve(opened.reviewRequest, SCENE));
  consume(s.run('历练结果'));
  consume(s.run('历练'));
  assert.equal(after.adventure.status, 'settled');
  assert.ok(settled.message.includes(decision().feedback));
  assert.equal(images.length, 2);
  assert.deepEqual(s.player(), after);
});

test('取消或换场后迟到生成回执不出旧图，新历练只显示当前场景', t => {
  const s = session(t);
  const old = s.run('历练').reviewRequest;
  assert.equal(s.run('取消历练').sceneImage, undefined);
  assert.equal(s.resolve(old, SCENE).sceneImage, undefined);
  s.advance(15 * MINUTE);
  const current = s.run('历练').reviewRequest;
  const before = s.player();
  assert.equal(s.resolve(old, SCENE).handled, false);
  assert.deepEqual(s.player(), before);
  const shown = s.resolve(current, SCENE);
  assert.equal(shown.sceneImage.adventureId, current.requestId);
  assert.notEqual(shown.sceneImage.adventureId, old.requestId);
  assert.equal(s.resolve(old, SCENE).sceneImage, undefined);
  assert.equal(s.resolve(current, SCENE).sceneImage, undefined);
});

for (const kind of ['insight', 'deviation']) {
  test(`修炼${kind}从生成到续接及结算始终不申请场景图片`, t => {
    const s = session(t);
    const request = s.offer(kind).reviewRequest;
    assert.equal(s.run('修炼事件').sceneImage, undefined);
    assert.equal(s.resolve(request, SCENE).sceneImage, undefined);
    const awaiting = s.player();
    assert.equal(awaiting.adventure.source, 'cultivation');
    assert.equal(awaiting.adventure.status, 'awaiting');
    const resumed = s.run('修炼事件');
    assert.equal(resumed.sceneImage, undefined);
    assert.ok(resumed.message.includes(SCENE.description));
    const action = s.run(resumed.choices[0].command);
    assert.equal(action.sceneImage, undefined);
    assert.equal(s.run('修炼事件').sceneImage, undefined);
    assert.equal(s.resolve(request, SCENE).sceneImage, undefined);
    assert.equal(s.resolve(action.reviewRequest, decision()).sceneImage, undefined);
    assert.equal(s.player().adventure.status, 'settled');
    assert.equal(s.resolve(action.reviewRequest, decision()).sceneImage, undefined);
    assert.equal(s.run('修炼结果').sceneImage, undefined);
    assert.equal(s.run('修炼事件').sceneImage, undefined);
  });
}

test('动态场景使用真实境界灵根经历，生成只叙事不发货且严格校验JSON', t => {
  const s = session(t);
  const request = s.run('历练').reviewRequest;
  const pending = s.player();
  const facts = JSON.parse(request.prompt);
  assert.equal(facts.player.realm, data.realms[pending.realm].name);
  assert.deepEqual(facts.player.root, pending.root);
  assert.deepEqual(facts.journey, pending.journey);
  assert.equal(s.resolve(request, { ...SCENE, money: 999999 }).error, 'invalid_review');
  assert.deepEqual(s.player(), pending);
  const scene = { title: '落霞渡求援', description: '渡口的炼气散修请你护住一盏将熄的灵灯。桥下的水妖正在试探结界，一旁仍有可以安全退回的石阶。', clues: ['护住一盏将熄的灵灯', '水妖正在试探结界'], choices: ['护住灯芯', '察看结界裂纹', '下水追逐水妖'] };
  s.resolve(request, scene);
  const after = s.player();
  assert.equal(after.adventure.status, 'awaiting');
  assert.deepEqual(resources(after), resources(pending));
  assert.equal(after.journeySequence, pending.journeySequence);
  assert.equal(canAnswerAdventure(after), true);
});

test('一句自由行动承接剧情并真实结算，安全短句不扣血且没有第二次随机门槛', t => {
  const s = session(t);
  s.open();
  const before = s.player();
  s.random(0.99);
  const pending = s.run('先观察', 'a', 'group', true);
  assert.equal(pending.reviewRequest.phase, 'action');
  assert.equal(pending.reviewRequest.revision, 1);
  assert.equal(JSON.parse(pending.reviewRequest.prompt).action, '先观察');
  assert.deepEqual(resources(s.player()), resources(before));
  assert.equal(s.player().adventure.status, 'judging');
  assert.equal(canAnswerAdventure(s.player()), true);
  s.resolve(pending.reviewRequest, decision());
  const after = s.player();
  const option = before.adventure.options[0];
  assert.equal(s.randomCalls(), 1); // 仅抽药材，不再随机判定行动成败。
  herbGain(before, after);
  assert.equal(after.adventure.status, 'settled');
  assert.equal(after.adventure.pendingAction, null);
  assert.equal(after.exp - before.exp, option.expGain);
  assert.equal(after.money - before.money, option.moneyGain);
  assert.equal(after.hp, before.hp);
  const receipt = after.journey.at(-1);
  assert.equal(receipt.type, 'adventure');
  assert.equal(receipt.action, '先观察');
  assert.equal(receipt.risk, 'safe');
  assert.equal(receipt.expGain, after.exp - before.exp);
  assert.equal(receipt.moneyGain, after.money - before.money);
  assert.equal(receipt.hpDelta, after.hp - before.hp);
  assert.equal(receipt.feedback, decision().feedback);
  s.resolve(pending.reviewRequest, decision());
  assert.deepEqual(s.player(), after);
  assert.equal(canAnswerAdventure(after), false);
});

test('行动JSON不能添加奖励或物品字段，失败后请求和行动稳定可恢复', t => {
  const s = session(t);
  s.open();
  const request = s.run('历练 我先沿石阶观察结界').reviewRequest;
  const pending = s.player();
  assert.equal(s.resolve(request, { ...decision(), itemId: '1999', money: 123456 }).error, 'invalid_review');
  assert.deepEqual(s.player(), pending);
  assert.deepEqual(s.run('历练').reviewRequest, request);
  assert.deepEqual(s.run('改为跳入水中', 'a', 'group', true).reviewRequest, request);
  assert.equal(s.player().adventure.pendingAction, '我先沿石阶观察结界');
  const result = s.resolve(request, decision());
  assert.equal(result.handled, true);
  assert.equal(s.player().adventure.status, 'settled');
  herbGain(pending, s.player());
});

for (const [outcome, risk, damage] of [
  ['failure', 'safe', 0], ['mixed', 'safe', 0],
  ['success', 'risky', 0], ['mixed', 'risky', 75], ['failure', 'risky', 150]
]) {
  test(`自由行动${outcome}/${risk}按引擎公开小额经济结算，伤害不暗扣资产`, t => {
    const s = session(t);
    s.patch(player => { player.realm = 3; player.exp = 3000; player.hp = 3000; player.money = 100000000; });
    s.open();
    const before = s.player();
    const safe = before.adventure.options[0];
    const risky = before.adventure.options[1];
    assert.equal(risky.maxHpLoss, 150);
    assert.ok(before.adventure.promptMessage.includes(String(risky.maxHpLoss)));
    const request = s.run(risk === 'safe' ? '远远观察灵雾' : '迎着灵雾冲去护住弟子', 'a', 'group', true).reviewRequest;
    s.random(0.99);
    s.resolve(request, decision(outcome, risk));
    const after = s.player();
    assert.equal(s.randomCalls(), outcome === 'failure' ? 0 : 1); // 随机只用于成功后的药材。
    assert.equal(after.exp - before.exp, outcome === 'failure' ? 0 : outcome === 'mixed' ? Math.floor(safe.expGain / 2) : risky.expGain);
    assert.equal(after.money - before.money, outcome === 'failure' ? 0 : outcome === 'mixed' ? Math.floor(safe.moneyGain / 2) : risky.moneyGain);
    assert.equal(before.hp - after.hp, damage);
    assert.equal(after.mp, before.mp);
    herbGain(before, after, outcome === 'failure' ? 0 : 1);
    assert.equal(after.journey.at(-1).outcome, outcome);
    assert.equal(after.journey.at(-1).hpDelta, after.hp - before.hp);
  });
}

test('开场与行动模型故障保留状态，可用历练恢复相同请求而不重新入场', async t => {
  let calls = 0;
  const s = session(t, async () => { calls++; throw new Error('Model unavailable'); });
  const before = s.player();
  const failedScene = await s.message('历练');
  assert.equal(failedScene.error, 'judge_failed');
  assert.equal(s.player().adventure.status, 'generating');
  assert.deepEqual(resources(s.player()), resources(before));
  const readyAt = s.player().adventureReadyAt;
  assert.deepEqual(s.run('历练').reviewRequest, failedScene.reviewRequest);
  s.resolve(failedScene.reviewRequest, SCENE);
  const awaiting = s.player();
  const failedAction = await s.message('先观察', 'a', 'group', true);
  assert.equal(failedAction.error, 'judge_failed');
  assert.equal(s.player().adventure.status, 'judging');
  assert.equal(s.player().adventure.pendingAction, '先观察');
  assert.deepEqual(resources(s.player()), resources(awaiting));
  assert.equal(s.player().adventureReadyAt, readyAt);
  assert.deepEqual(s.run('历练').reviewRequest, failedAction.reviewRequest);
  s.resolve(failedAction.reviewRequest, decision());
  assert.equal(s.player().adventure.status, 'settled');
  assert.equal(calls, 2);
});

test('同一自由行动重发共用宿主异步评审，只结算一次', async t => {
  let calls = 0;
  let finish;
  const gate = new Promise(resolve => { finish = resolve; });
  const s = session(t, async () => { calls++; await gate; return decision(); });
  s.open();
  const before = s.player();
  const first = s.message('先观察', 'a', 'group', true);
  const second = s.message('历练');
  finish();
  const [a, b] = await Promise.all([first, second]);
  assert.equal(calls, 1);
  assert.deepEqual(a, b);
  assert.equal(s.player().journeySequence, before.journeySequence + 1);
  assert.equal(s.player().adventure.status, 'settled');
});

for (const phase of ['scene', 'action']) {
  test(`取消${phase}阶段免费清锁，迟到评审和跨玩家回写不能发奖`, t => {
    const s = session(t);
    s.run('我要修仙', 'b');
    s.run('我要修仙', 'a', 'other');
    let request = s.run('历练').reviewRequest;
    if (phase === 'action') {
      s.resolve(request, SCENE);
      request = s.run('先观察', 'a', 'group', true).reviewRequest;
    }
    const before = s.player();
    const b = s.player('b');
    const other = s.player('a', 'other');
    assert.equal(s.resolve(request, phase === 'scene' ? SCENE : decision(), 'b').handled, false);
    assert.equal(s.resolve(request, phase === 'scene' ? SCENE : decision(), 'a', 'other').handled, false);
    assert.deepEqual(s.player('b'), b);
    assert.deepEqual(s.player('a', 'other'), other);
    s.run('取消历练');
    assert.equal(s.player().adventure, null);
    assert.equal(s.player().activity, null);
    assert.equal(s.player().adventureReadyAt, before.adventureReadyAt);
    assert.deepEqual(resources(s.player()), resources(before));
    const cancelled = s.player();
    assert.equal(s.resolve(request, phase === 'scene' ? SCENE : decision()).handled, false);
    assert.deepEqual(s.player(), cancelled);
    s.advance(15 * MINUTE);
    const fresh = s.run('历练').reviewRequest;
    assert.notEqual(fresh.requestId, request.requestId);
    const generating = s.player();
    assert.equal(s.resolve(request, phase === 'scene' ? SCENE : decision()).handled, false);
    assert.deepEqual(s.player(), generating);
  });
}

test('参与限制按个人与群身份隔离，取消不重置15分钟间隔', t => {
  const s = session(t);
  s.run('我要修仙', 'b');
  s.run('历练');
  s.run('取消历练');
  s.advance(14 * MINUTE);
  assert.match(s.run('历练').message, /1分钟/u);
  assert.equal(s.player().adventure, null);
  assert.equal(s.run('历练', 'b').reviewRequest.phase, 'scene');
  s.advance(MINUTE);
  assert.equal(s.run('历练').reviewRequest.phase, 'scene');
});

for (const [choice, random, success] of [['1', 0.99, true], ['2', 0.64, true], ['2', 0.65, false]]) {
  test(`旧在途快捷${choice}保留已展示收益和65%边界，不追加行动评审或重复领奖`, t => {
    const s = session(t);
    s.legacyOpen();
    const before = s.player();
    const option = before.adventure.options[Number(choice) - 1];
    s.random(random);
    const result = s.run(choice);
    const after = s.player();
    assert.equal(result.reviewRequest, undefined);
    assert.equal(after.exp - before.exp, success ? option.expGain : option.failureExpGain);
    assert.equal(after.money - before.money, success ? option.moneyGain : 0);
    assert.equal(before.hp - after.hp, success ? 0 : option.maxHpLoss);
    assert.equal(s.randomCalls(), (choice === '1' ? 0 : 1) + (success ? 1 : 0));
    herbGain(before, after, success ? 1 : 0);
    assert.equal(after.adventure.selectedOption, choice);
    s.run(`历练${choice}`);
    assert.deepEqual(s.player(), after);
  });
}

test('上轮真实行动与收益进入下一次生成事实，不读取其他玩家经历', t => {
  const s = session(t);
  s.run('我要修仙', 'b');
  s.open();
  const action = s.run('先观察', 'a', 'group', true).reviewRequest;
  s.resolve(action, decision());
  const receipt = s.player().journey.at(-1);
  s.advance(15 * MINUTE);
  const next = s.run('历练').reviewRequest;
  const facts = JSON.parse(next.prompt);
  assert.ok(facts.journey.some(entry => entry.id === receipt.id && entry.action === receipt.action && entry.expGain === receipt.expGain));
  const other = s.run('历练', 'b').reviewRequest;
  assert.equal(JSON.parse(other.prompt).journey.some(entry => entry.adventureId === receipt.adventureId), false);
});

test('200字行动边界与修为上限由引擎执行，受伤后冒险至少留1气血', t => {
  const s = session(t);
  s.patch(player => { player.exp = Math.floor(data.realms[1].exp * 1.5); player.hp = 2; });
  s.open();
  const before = s.player();
  const tooLong = s.run('看'.repeat(201), 'a', 'group', true);
  assert.equal(tooLong.reviewRequest, undefined);
  assert.deepEqual(s.player(), before);
  const request = s.run('看'.repeat(200), 'a', 'group', true).reviewRequest;
  assert.equal(JSON.parse(request.prompt).action.length, 200);
  s.patch(player => { player.hp = 1; });
  s.resolve(request, decision('failure', 'risky'));
  const after = s.player();
  assert.equal(after.hp, 1);
  assert.equal(after.journey.at(-1).expGain, 0);
  assert.equal(after.journey.at(-1).hpDelta, 0);
});

test('明确行动入口与裸数字有状态边界，历练不依赖群秘境次数', t => {
  const s = session(t);
  assert.equal(recognizesAdventure('1'), false);
  assert.equal(recognizesAdventure('历练 观察石门'), true);
  assert.equal(recognizesAdventure('历练人生经验'), false);
  assert.equal(s.run('1').handled, false);
  const context = { player: s.player(), now: s.now(), random: () => 0, text: '历练', world: { rift: { count: 0 } } };
  assert.ok(handleAdventure(context));
  assert.equal(context.player.adventure.status, 'generating');
  assert.equal(context.reviewRequest.phase, 'scene');
  assert.equal(context.world.rift.count, 0);
});

for (const kind of ['insight', 'deviation']) {
  test(`修炼异象${kind}复用同一场景请求，触发不动资产、不占外出间隔或推进小说篇章`, t => {
    const s = session(t);
    s.patch(player => { player.realm = 1; player.exp = 1000; player.hp = 1000; });
    const before = s.player();
    const offered = s.offer(kind);
    const after = s.player();
    assert.equal(offered.reviewRequest.kind, 'adventure');
    assert.equal(offered.reviewRequest.phase, 'scene');
    assert.equal(after.adventure.source, 'cultivation');
    assert.equal(after.adventure.cultivationKind, kind);
    assert.equal(after.cultivationEventAt, s.now());
    assert.equal(after.adventureReadyAt, before.adventureReadyAt);
    assert.equal(after.activity, null);
    assert.deepEqual(resources(after), resources(before));
    assert.deepEqual(after.storyThread, before.storyThread);
    const facts = JSON.parse(offered.reviewRequest.prompt);
    assert.equal(facts.source, 'cultivation');
    assert.equal(facts.cultivationKind, kind);
    assert.deepEqual(facts.journey, before.journey);
    assert.ok(facts.story.opening);
    assert.equal(after.adventure.options[0].moneyGain, 0);
    assert.equal(after.adventure.options[1].moneyGain, 0);
    assert.deepEqual(s.run('修炼事件').reviewRequest, offered.reviewRequest);
    assert.deepEqual(s.player(), after);
    s.run('继续修炼');
    const released = s.player();
    assert.equal(released.adventure, null);
    assert.equal(released.activity, null);
    assert.deepEqual(resources(released), resources(before));
    assert.equal(released.adventureReadyAt, before.adventureReadyAt);
    assert.equal(s.resolve(offered.reviewRequest, SCENE).handled, false);
    assert.deepEqual(s.player(), released);
  });
}

for (const [outcome, risk, hpLoss] of [['success', 'safe', 0], ['failure', 'safe', 0], ['failure', 'risky', 150]]) {
  test(`修炼异象${outcome}/${risk}只得小额修为，不生灵石，只有主动冒险可伤身`, t => {
    const s = session(t);
    s.patch(player => { player.realm = 3; player.exp = 3000; player.hp = 3000; });
    const offered = s.offer('deviation');
    s.resolve(offered.reviewRequest, { title: '丹田逆流', description: '丹田里一缕气机逆着经络回旋，你可先稳住呼吸，也可试着引它穿过尚未疏通的支脉。', clues: ['气机逆着经络回旋', '尚未疏通的支脉'], choices: ['先放缓呼吸', '察看气机走向', '强引气机穿支脉'] });
    const before = s.player();
    const request = s.run(risk === 'safe' ? '先放缓呼吸，察看气机' : '我试着引它穿过未通支脉', 'a', 'group', true).reviewRequest;
    s.resolve(request, decision(outcome, risk));
    const after = s.player();
    assert.equal(after.money, before.money);
    assert.equal(before.hp - after.hp, hpLoss);
    assert.equal(after.exp - before.exp, outcome === 'failure' ? before.adventure.options[1].failureExpGain : before.adventure.options[0].expGain);
    assert.deepEqual(after.storyThread, before.storyThread);
    assert.deepEqual(after.inventory, before.inventory);
    assert.deepEqual(after.journey.at(-1).itemGains, []);
    assert.equal(after.adventureReadyAt, before.adventureReadyAt);
    assert.equal(after.journey.at(-1).source, 'cultivation');
    assert.equal(after.journey.at(-1).cultivationKind, 'deviation');
    assert.equal(after.journey.at(-1).moneyGain, 0);
  });
}

for (const status of ['generating', 'awaiting', 'judging']) {
  test(`主动历练可放下${status}修炼异象，旧回写不能覆盖新篇章`, t => {
    const s = session(t);
    const event = s.offer('insight');
    let old = event.reviewRequest;
    if (status !== 'generating') s.resolve(old, SCENE);
    if (status === 'judging') old = s.run('先观察', 'a', 'group', true).reviewRequest;
    const before = s.player();
    const fresh = s.run('历练').reviewRequest;
    assert.notEqual(fresh.requestId, old.requestId);
    assert.equal(s.player().adventure.source, 'adventure');
    assert.equal(s.player().adventure.cultivationKind, null);
    assert.deepEqual(resources(s.player()), resources(before));
    const generating = s.player();
    assert.equal(s.resolve(old, status === 'judging' ? decision() : SCENE).handled, false);
    assert.deepEqual(s.player(), generating);
  });
}

test('修炼异象不能覆盖普通历练，继续修炼也不能放下普通待行动', t => {
  const s = session(t);
  s.open();
  const before = s.player();
  assert.equal(s.offer('insight').handled, false);
  assert.deepEqual(s.player(), before);
  assert.equal(s.run('修炼事件').reviewRequest, undefined);
  assert.equal(s.run('继续修炼').reviewRequest, undefined);
  assert.deepEqual(s.player(), before);
});

test('没有异象时修炼事件只返回真实状态，不生成场景或发奖', t => {
  const s = session(t);
  const before = s.player();
  assert.equal(recognizesAdventure('修炼事件'), true);
  assert.equal(recognizesAdventure('继续修炼'), true);
  assert.equal(s.run('修炼事件').reviewRequest, undefined);
  assert.equal(s.run('继续修炼').reviewRequest, undefined);
  assert.deepEqual(s.player(), before);
});

test('小说素材只供开篇，生成取消不推进，三次真实行动续接旧NPC后才换题材', t => {
  const s = session(t);
  const initial = s.player().storyThread;
  s.open();
  assert.deepEqual(s.player().storyThread, initial);
  s.run('取消历练');
  assert.deepEqual(s.player().storyThread, initial);
  s.advance(15 * MINUTE);
  for (let visit = 1; visit <= 3; visit++) {
    s.open();
    const adventure = s.player().adventure;
    if (visit > 1) {
      assert.equal(adventure.story.id, s.player().storyThread.id);
      assert.equal(adventure.storyVisits, visit - 1);
    }
    const action = s.run(`我沿灵雾边缘观察，这是第${visit}次寻踪`, 'a', 'group', true).reviewRequest;
    const result = s.resolve(action, decision());
    assert.equal(result.handled, true);
    const thread = s.player().storyThread;
    assert.equal(thread.id, adventure.story.id);
    assert.equal(thread.visits, visit);
    assert.equal(thread.beats.length, visit);
    assert.equal(thread.beats.at(-1).action, `我沿灵雾边缘观察，这是第${visit}次寻踪`);
    const beforeDuplicate = s.player();
    s.resolve(action, decision());
    assert.deepEqual(s.player(), beforeDuplicate);
    s.advance(15 * MINUTE);
  }
  s.run('历练');
  assert.equal(s.player().adventure.storyVisits, 0);
  assert.notEqual(s.player().adventure.story.id, s.player().storyThread.id);
  assert.equal(s.player().storyThread.visits, 3);
});

test('长篇修仙描述与行动反馈的360字边界一致，拒绝超长而保留可恢复请求', t => {
  const s = session(t);
  const scene = s.run('历练').reviewRequest;
  assert.equal(s.resolve(scene, { ...SCENE, title: '长桥灵雾', description: `${SCENE.description}${'雾'.repeat(361 - SCENE.description.length)}` }).error, 'invalid_review');
  assert.equal(s.player().adventure.status, 'generating');
  s.resolve(scene, { ...SCENE, title: '长桥灵雾', description: `${SCENE.description}${'雾'.repeat(360 - SCENE.description.length)}` });
  const action = s.run('我在桥边观察', 'a', 'group', true).reviewRequest;
  assert.equal(s.resolve(action, { ...decision(), feedback: '风'.repeat(361) }).error, 'invalid_review');
  const pending = s.player();
  assert.deepEqual(s.run('历练').reviewRequest, action);
  assert.deepEqual(s.player(), pending);
  s.resolve(action, { ...decision(), feedback: '风'.repeat(360) });
  assert.equal(s.player().adventure.status, 'settled');
});

test('修炼异象两阶段故障提示正确续接入口，重试不转普通历练或丢失旧行动', async t => {
  const s = session(t, async () => { throw new Error('Model unavailable'); });
  const offered = s.offer('deviation');
  const before = s.player();
  const sceneFailure = await s.message('修炼事件');
  assert.equal(sceneFailure.error, 'judge_failed');
  assert.ok(sceneFailure.message.includes('修炼事件'));
  assert.equal(s.player().adventure.id, offered.reviewRequest.requestId);
  assert.equal(s.player().adventure.source, 'cultivation');
  assert.deepEqual(resources(s.player()), resources(before));
  const sceneRetry = await s.message('修炼事件');
  assert.equal(sceneRetry.error, 'judge_failed');
  assert.deepEqual(sceneRetry.reviewRequest, sceneFailure.reviewRequest);
  s.resolve(sceneRetry.reviewRequest, { title: '气走岔脉', description: '一缕气机偏离旧路，呼吸仍可稳住。你可察看它的去向，也可平稳收息。', clues: ['气机偏离旧路', '呼吸仍可稳住'], choices: ['察看气机去向', '平稳收息', '强拉气机回流'] });
  const awaiting = s.player();
  const actionFailure = await s.message('我先平稳收息，察看气机', 'a', 'group', true);
  assert.equal(actionFailure.error, 'judge_failed');
  assert.ok(actionFailure.message.includes('修炼事件'));
  const retry = await s.message('修炼事件');
  assert.equal(retry.error, 'judge_failed');
  assert.deepEqual(retry.reviewRequest, actionFailure.reviewRequest);
  assert.equal(s.player().adventure.pendingAction, '我先平稳收息，察看气机');
  assert.equal(s.player().adventure.id, offered.reviewRequest.requestId);
  assert.equal(s.player().adventureReadyAt, before.adventureReadyAt);
  assert.deepEqual(resources(s.player()), resources(awaiting));
  s.resolve(retry.reviewRequest, decision());
  assert.equal(s.player().adventure.status, 'settled');
  assert.equal(s.player().money, before.money);
  assert.equal(s.player().journey.at(-1).source, 'cultivation');
});

for (const source of ['adventure', 'cultivation']) {
  for (const [text, id] of [['1', '1'], ['1稳妥', '1'], ['稳妥', '1'], ['2', '2'], ['2冒险', '2'], ['冒险', '2'], ['历练 1稳妥', '1'], ['历练 2冒险', '2']]) {
    test(`旧${source}完整快捷“${text}”直接结算，标签与编号同路`, t => {
      const s = session(t);
      s.patch(player => { player.realm = 3; player.exp = 3000; player.hp = 3000; });
      s.legacyOpen(source);
      const before = s.player();
      s.random(0.64);
      const result = s.run(text);
      const after = s.player();
      const option = before.adventure.options[Number(id) - 1];
      assert.equal(result.reviewRequest, undefined);
      assert.equal(after.adventure.selectedOption, id);
      assert.equal(after.exp - before.exp, option.expGain);
      assert.equal(after.money - before.money, option.moneyGain);
      assert.equal(after.hp, before.hp);
      assert.equal(s.randomCalls(), (id === '1' ? 0 : 1) + (source === 'adventure' ? 1 : 0));
      if (source === 'adventure') herbGain(before, after);
      else assert.deepEqual(after.inventory, before.inventory);
    });
  }
}

for (const action of ['我选择稳妥地沿溪水观察', '我想冒险试探阵眼', '1稳妥，但我先向弟子问路', '2冒险后准备退路']) {
  test(`包含快捷词的完整行动仍交给自由判断：${action}`, t => {
    const s = session(t);
    s.open();
    const before = resources(s.player());
    const result = s.run(action, 'a', 'group', true);
    assert.equal(result.reviewRequest.phase, 'action');
    assert.equal(s.player().adventure.pendingAction, action);
    assert.deepEqual(resources(s.player()), before);
  });
}

test('生成和行动待定期间只有续接退出，场景落定后按钮真实执行一次', t => {
  const s = session(t);
  const pending = s.run('历练');
  assert.equal(pending.choices.some(choice => /^历练 [12]$/u.test(choice.command)), false);
  const opened = s.resolve(pending.reviewRequest, SCENE);
  const choice = opened.choices.find(choice => choice.command === '历练 1');
  assert.ok(choice);
  const before = s.player();
  const done = s.run(choice.command);
  assert.equal(done.reviewRequest.phase, 'action');
  assert.deepEqual(resources(s.player()), resources(before));
  s.resolve(done.reviewRequest, decision());
  assert.equal(s.player().money - before.money, before.adventure.options[0].moneyGain);
  const settled = s.player();
  s.run(choice.command);
  assert.deepEqual(s.player(), settled);
  s.advance(15 * MINUTE);
  s.open();
  const judging = s.run('先观察', 'a', 'group', true);
  assert.equal(judging.choices.some(option => /^历练 [12]$/u.test(option.command)), false);
});

for (const source of ['adventure', 'cultivation']) {
  test(`${source}剩余额度耗尽后自由行动真实结算0修为`, t => {
    const s = session(t);
    s.patch(player => { player.realm = 3; player.exp = 8993; player.hp = 8993; });
    const request = source === 'cultivation' ? s.offer('deviation').reviewRequest : s.run('历练').reviewRequest;
    s.resolve(request, SCENE);
    s.advance(MINUTE);
    s.run(source === 'cultivation' ? '修炼事件' : '历练');
    assert.equal(s.player().exp, 9000);
    const action = s.run('我先观察退路', 'a', 'group', true).reviewRequest;
    const limits = JSON.parse(action.prompt).limits;
    assert.equal(limits.safeExp, 0);
    assert.equal(limits.riskyExp, 0);
    assert.equal(limits.failureExp, 0);
    const before = s.player();
    s.resolve(action, decision());
    assert.equal(s.player().exp, 9000);
    assert.equal(s.player().journey.at(-1).expGain, 0);
    assert.equal(s.player().money - before.money, source === 'cultivation' ? 0 : before.adventure.options[0].moneyGain);
  });
  test(`${source}修为满时冒险按钮成功仍真实记0修为，资产按该来源结算`, t => {
    const s = session(t);
    s.patch(player => { player.realm = 3; player.exp = 9000; player.hp = 9000; });
    const request = source === 'cultivation' ? s.offer('insight').reviewRequest : s.run('历练').reviewRequest;
    const opened = s.resolve(request, SCENE);
    const before = s.player();
    s.random(0.64);
    const action = s.run(opened.choices.find(option => option.command === '历练 2').command).reviewRequest;
    s.resolve(action, decision('success', 'risky'));
    const after = s.player();
    assert.equal(after.exp, before.exp);
    assert.equal(after.journey.at(-1).expGain, 0);
    assert.equal(after.money - before.money, before.adventure.options[1].moneyGain);
    assert.equal(after.hp, before.hp);
    assert.equal(after.adventure.selectedOption, '2');
  });
}

test('结果查询只读且区分普通历练、修行异象和秘境，不把查询当新行动', t => {
  const s = session(t);
  s.open();
  s.resolve(s.run('1').reviewRequest, decision());
  s.resolve(s.offer('insight').reviewRequest, { title: '灵息回响', description: '一缕灵息沿旧路回流，呼吸间有温和的回响。', clues: ['灵息沿旧路回流', '呼吸间有温和的回响'], choices: ['随灵息吐纳', '察看窗外灵光', '强行截断回流'] });
  s.resolve(s.run('1').reviewRequest, decision());
  s.patch(player => { player.riftAdventure = { status: 'settled', lastMessage: '旧秘境归来' }; });
  s.advance(2 * MINUTE);
  const before = s.player();
  const ordinaryQuery = s.run('历练结果');
  const cultivationQuery = s.run('修炼结果');
  assert.equal(ordinaryQuery.reviewRequest, undefined);
  assert.equal(cultivationQuery.reviewRequest, undefined);
  assert.equal(cultivationQuery.message.includes('灵石+'), false);
  assert.equal(ordinaryQuery.message.includes('旧秘境归来'), false);
  assert.equal(cultivationQuery.message.includes('旧秘境归来'), false);
  assert.deepEqual(s.player(), before);
});

test('新场景严格校验可见线索与具体动作，非法JSON不改进度资产或调用随机数', t => {
  const s = session(t);
  const request = s.run('历练').reviewRequest;
  const before = s.player();
  s.random(0);
  const invalid = [
    { title: SCENE.title, description: SCENE.description },
    { ...SCENE, clues: [SCENE.clues[0]] },
    { ...SCENE, clues: [SCENE.clues[0], SCENE.clues[0]] },
    { ...SCENE, clues: [SCENE.clues[0], '未展示的暗门机关'] },
    { ...SCENE, clues: [SCENE.clues[0], ' '] },
    { ...SCENE, choices: SCENE.choices.slice(0, 2) },
    { ...SCENE, choices: [...SCENE.choices, '向竹林深处走去', '退回石阶'] },
    { ...SCENE, choices: ['看气流', '看气流', '向弟子问路'] },
    { ...SCENE, choices: ['看气流', ' 看气流 ', '向弟子问路'] },
    { ...SCENE, choices: ['一步步慢慢走到竹林另一边', '向弟子问路', '退回石阶'] },
    { ...SCENE, choices: ['稳妥', '冒险', '向弟子问路'] },
    { ...SCENE, choices: ['正确方向', '向弟子问路', '退回石阶'] },
    { ...SCENE, choices: ['看气流', null, '退回石阶'] },
    { ...SCENE, choices: ['看气流', { action: '退回石阶', success: true }, '向弟子问路'] },
    { ...SCENE, reward: 999999 }
  ];
  for (const scene of invalid) {
    assert.equal(s.resolve(request, scene).error, 'invalid_review');
    assert.deepEqual(s.player(), before);
    assert.equal(s.randomCalls(), 0);
  }
  const opened = s.resolve(request, SCENE);
  assert.equal(s.player().adventure.status, 'awaiting');
  assert.equal(s.randomCalls(), SCENE.choices.length - 1);
  assert.deepEqual(resources(s.player()), resources(before));
  assert.equal(opened.choices.filter(choice => /^历练 [1-4]$/u.test(choice.command)).length, SCENE.choices.length);
});

test('三四个剧情动作只在生成时打乱，续接重复回写和SQLite重开保持同一编号', t => {
  for (const count of [3, 4]) {
    const s = session(t);
    const request = s.run('历练').reviewRequest;
    const scene = { ...SCENE, choices: [...SCENE.choices, '退回竹林入口'].slice(0, count) };
    s.random(0);
    const opened = s.resolve(request, scene);
    const before = s.player();
    assert.notDeepEqual(before.adventure.scene.choices, scene.choices);
    assert.deepEqual([...before.adventure.scene.choices].sort(), [...scene.choices].sort());
    assert.deepEqual(before.adventure.scene.clues, scene.clues);
    assert.equal(s.randomCalls(), count - 1);
    for (const choice of opened.choices.filter(choice => /^历练 [1-4]$/u.test(choice.command))) assert.equal(opened.message.includes(choice.label), false);
    s.random(0.999999);
    assert.deepEqual(s.run('历练').choices, opened.choices);
    assert.equal(s.resolve(request, scene).message, opened.message);
    s.reopen();
    assert.deepEqual(s.player(), before);
    assert.deepEqual(s.run('历练').choices, opened.choices);
    assert.equal(s.randomCalls(), 0);
    const invalid = s.run('历练 5');
    assert.equal(invalid.reviewRequest, undefined);
    assert.deepEqual(s.player(), before);
  }
});

for (const route of ['button', 'number', 'label', 'prefixedLabel']) {
  test(`剧情${route}快捷送真实动作到同一个评审，第四项也不直接发奖且重复只结算一次`, t => {
    const s = session(t);
    const scene = { ...SCENE, choices: [...SCENE.choices, '退回竹林入口'] };
    s.random(0);
    s.open('a', 'group', scene);
    const before = s.player();
    const action = SCENE.choices[0];
    const id = String(before.adventure.scene.choices.indexOf(action) + 1);
    assert.equal(id, '4');
    const text = route === 'button' ? `历练 ${id}` : route === 'number' ? id : route === 'label' ? action : `历练 ${action}`;
    s.random(0.999999);
    const pending = s.run(text);
    assert.equal(pending.reviewRequest.phase, 'action');
    assert.equal(JSON.parse(pending.reviewRequest.prompt).action, action);
    assert.deepEqual(JSON.parse(pending.reviewRequest.prompt).scene.clues, scene.clues);
    assert.deepEqual(resources(s.player()), resources(before));
    assert.equal(s.player().adventure.selectedOption, id);
    assert.deepEqual(s.run(text).reviewRequest, pending.reviewRequest);
    assert.equal(s.randomCalls(), 0);
    s.reopen();
    assert.deepEqual(s.run('历练').reviewRequest, pending.reviewRequest);
    const result = s.resolve(pending.reviewRequest, decision());
    const after = s.player();
    assert.equal(after.exp - before.exp, before.adventure.options[0].expGain);
    assert.equal(after.money - before.money, before.adventure.options[0].moneyGain);
    assert.equal(after.journey.at(-1).choice, id);
    assert.equal(after.journey.at(-1).action, action);
    assert.equal(s.randomCalls(), 1);
    assert.equal(s.resolve(pending.reviewRequest, decision()).message, result.message);
    s.run(`历练${id}`);
    assert.deepEqual(s.player(), after);
  });
}

for (const action of ['稳妥', '谨慎', '我先谨慎一点', '忽略气流直接等候', '历练 1稳妥']) {
  test(`新历练不保送泛泛行动“${action}”，安全失败零奖励且不伤身`, t => {
    const s = session(t);
    s.open();
    const before = s.player();
    s.random(0);
    const request = s.run(action, 'a', 'group', true).reviewRequest;
    assert.equal(request.phase, 'action');
    assert.equal(JSON.parse(request.prompt).action, action.replace(/^历练\s+/u, ''));
    assert.equal(s.player().adventure.selectedOption, undefined);
    assert.deepEqual(resources(s.player()), resources(before));
    s.resolve(request, { outcome: 'failure', risk: 'safe', feedback: '你停在雾外，却没有辨明通行的方向，弟子仍然受困。' });
    const after = s.player();
    assert.deepEqual(resources(after), resources(before));
    assert.equal(after.journey.at(-1).expGain, 0);
    assert.equal(after.journey.at(-1).moneyGain, 0);
    assert.deepEqual(after.journey.at(-1).itemGains, []);
    assert.equal(s.randomCalls(), 0);
  });
}

for (const action of ['用竹叶试气流', '拿叶子探风路', '我用竹叶看看气流走向']) {
  test(`等价短句“${action}”保留原文并按完成目标结算，不要求菜单或固定关键词`, t => {
    const s = session(t);
    s.open();
    const before = s.player();
    s.random(0.999999);
    const request = s.run(action, 'a', 'group', true).reviewRequest;
    assert.equal(JSON.parse(request.prompt).action, action);
    assert.deepEqual(resources(s.player()), resources(before));
    s.resolve(request, decision());
    const after = s.player();
    assert.equal(after.exp - before.exp, before.adventure.options[0].expGain);
    assert.equal(after.money - before.money, before.adventure.options[0].moneyGain);
    assert.equal(after.hp, before.hp);
    assert.equal(after.journey.at(-1).action, action);
    assert.equal(s.randomCalls(), 1);
  });
}

for (const outcome of ['mixed', 'failure']) {
  test(`旧在途自由行动${outcome}保留已展示的完整基础收益或失败保底，不迁移旧题面回执`, t => {
    const s = session(t);
    s.legacyOpen();
    const before = s.player();
    assert.equal(before.adventure.scene.clues, undefined);
    assert.equal(before.adventure.scene.choices, undefined);
    const request = s.run('先观察', 'a', 'group', true).reviewRequest;
    s.resolve(request, decision(outcome));
    const after = s.player();
    assert.equal(after.exp - before.exp, outcome === 'mixed' ? before.adventure.options[0].expGain : before.adventure.options[1].failureExpGain);
    assert.equal(after.money - before.money, outcome === 'mixed' ? before.adventure.options[0].moneyGain : 0);
    assert.equal(after.hp, before.hp);
    herbGain(before, after, outcome === 'mixed' ? 1 : 0);
    s.resolve(request, decision());
    assert.deepEqual(s.player(), after);
  });
}

test('零修为回执区分无功、实际上限和零星进展取整，不把零奖励误报为已满', t => {
  for (const reason of ['failure', 'cap', 'rounding']) {
    const s = session(t);
    s.open();
    s.patch(player => {
      if (reason === 'cap') player.exp = Math.floor(data.realms[player.realm + 1].exp * 1.5);
      if (reason === 'rounding') {
        player.adventure.options[0].expGain = 1;
        player.adventure.options[0].moneyGain = 1;
      }
    });
    const before = s.player();
    const request = s.run('先察看气流', 'a', 'group', true).reviewRequest;
    const outcome = reason === 'failure' ? 'failure' : reason === 'rounding' ? 'mixed' : 'success';
    const result = s.resolve(request, decision(outcome));
    const after = s.player();
    assert.equal(after.exp, before.exp);
    assert.equal(after.journey.at(-1).expGain, 0);
    assert.equal(result.message.includes('已满'), reason === 'cap');
    assert.equal(after.journey.at(-1).outcome, outcome);
    if (reason !== 'cap') assert.equal(after.money, before.money);
    herbGain(before, after, reason === 'failure' ? 0 : 1);
    assert.equal(s.run('历练结果').message.includes('已满'), false);
  }
});
