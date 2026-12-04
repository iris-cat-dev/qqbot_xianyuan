'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');
const { data, MINUTE } = require('../src/rules');
const encounters = require('../data/encounter-data.json');
const { offerCultivationEvent } = require('../src/adventure');

const SCENE = {
  title: '竹林护符',
  description: '竹林中的巡山弟子正被紊乱灵雾困住。他请你辨明灵气流向，身后的破裂护符不断闪烁。',
  clues: ['辨明灵气流向', '破裂护符不断闪烁'],
  choices: ['用竹叶试探气流', '向弟子问路', '冲进紊乱灵雾'],
};
const DECISION = { outcome: 'success', risk: 'safe', feedback: '你停在灵雾边缘试探气流，弟子沿平缓处脱困，向你拱手道谢。' };
const RIFT_DECISION = { outcome: 'success', reason: '你依据可见地势谨慎试探并绕开危险。', narrative: '你沿石壁安全穿过灵雾，前路渐渐清晰。' };

function session(t) {
  const directory = mkdtempSync(join(tmpdir(), 'xiuxian-host-boundary-'));
  const databasePath = join(directory, 'game.sqlite');
  let now = Date.parse('2026-11-15T01:00:00Z');
  let randomCalls = 0;
  const options = { databasePath, now: () => now, random: () => { randomCalls++; return 0.5; } };
  let game = createGame(options);
  let store = openStore(databasePath);
  t.after(() => { store.close(); game.close(); rmSync(directory, { recursive: true, force: true }); });
  const s = {
    get game() { return game; },
    get host() { return game.host; },
    event(text, userId = 'a', extra = {}) { return { groupId: 'group', userId, nickname: '同名', scope: 'group', text, ...extra }; },
    register(userId = 'a', groupId = 'group') { return game.handleCommand({ groupId, userId, nickname: '同名', text: '我要修仙' }); },
    player(userId = 'a', groupId = 'group') { return game.getPlayer(groupId, userId); },
    patch(change, userId = 'a', groupId = 'group') { const player = s.player(userId, groupId); change(player); store.save(groupId, player); },
    patchWorld(change) { const world = store.getWorld('group'); change(world); store.saveWorld('group', world); },
    raw(userId = 'a', groupId = 'group') { return game.getChoiceState(groupId, userId, ['a', 'b', 'c', 'bot']); },
    advance(minutes) { now += minutes * MINUTE; },
    now() { return now; },
    randomCalls() { return randomCalls; },
    resolve(request, review, userId = 'a') {
      return s.host.resolveReview({ groupId: 'group', userId, kind: request.kind, requestId: request.requestId, revision: request.revision, review });
    },
    reopen() { store.close(); game.close(); game = createGame(options); store = openStore(databasePath); },
    async openAdventure() {
      const started = await s.host.handleMessage(s.event('历练'));
      return { started, displayed: s.resolve(started.reviewRequest, SCENE) };
    },
  };
  return s;
}

function assertGenericReview(request) {
  assert.deepEqual(Object.keys(request).sort(), ['announce', 'failureMessage', 'kind', 'label', 'prompt', 'requestId', 'revision', 'schema', 'system'].sort());
  assert.equal(typeof request.label, 'string');
  assert.equal(typeof request.failureMessage, 'string');
  assert.equal(typeof request.announce, 'boolean');
}

test('standalone factory stays functional and attaches the versioned engine-owned host', async t => {
  const s = session(t);
  assert.equal(s.register().handled, true);
  assert.equal(s.player().userId, 'a');
  assert.deepEqual(s.host.parseInput(s.event('/状态')), { text: '我的状态' });
  assert.equal(s.host.parseInput(s.event('今天吃什么')), null);
  const result = await s.host.handleMessage(s.event('我的状态'));
  assert.equal(result.handled, true);
  assert.equal(typeof s.host.feedback(result), 'string');
});

test('host close closes the original standalone store', () => {
  const game = createGame({ databasePath: ':memory:' });
  game.host.close();
  assert.throws(() => game.getPlayer('group', 'a'));
});

test('missing and multiple robbery targets stay read-only, isolate group saves and exclude actor/bots', async t => {
  const s = session(t);
  for (const id of ['a', 'b', 'c', 'bot']) s.register(id);
  s.register('outsider', 'elsewhere');
  s.patch(p => { p.activity = { kind: 'closing', label: '闭关', startedAt: s.now(), finishCommand: '出关' }; });
  s.advance(1440);
  const before = s.raw();
  const randomCalls = s.randomCalls();
  for (const targets of [[], ['b', 'c'], ['bot']]) {
    const event = s.event('/抢劫', 'a', { targetIds: targets, excludedTargetIds: ['bot'] });
    assert.deepEqual(s.host.parseInput(event), { text: '打劫' });
    const result = await s.host.handleMessage(event);
    assert.equal(result.handled, true);
    assert.deepEqual(result.choices.map(choice => choice.command).sort(), ['打劫 <@b>', '打劫 <@c>']);
    assert.equal(s.raw(), before);
    assert.equal(s.randomCalls(), randomCalls);
  }
  const modelMenu = await s.host.executeAction(s.event('打劫'), { type: 'game_action', command: '抢劫 <@b>' });
  assert.equal(modelMenu.choices.length, 3);
  assert.equal(s.raw(), before);
  const anotherGroup = await s.host.handleMessage(s.event('打劫', 'outsider', { groupId: 'elsewhere' }));
  assert.equal(anotherGroup.choices, undefined);
  assert.equal(s.raw(), before);
});

test('a unique normalized native mention executes once and model output cannot replace its trusted target', async t => {
  const s = session(t);
  for (const id of ['a', 'b', 'c']) s.register(id);
  const before = s.player('b');
  const c = s.player('c');
  const event = s.event('给那位修士十枚灵石', 'a', { targetIds: ['b', 'b'], targetId: 'c' });
  const result = await s.host.executeAction(event, { type: 'game_action', command: '送灵石 <@!c> 10', userId: 'c', targetId: 'c' });
  assert.equal(result.handled, true);
  assert.equal(s.player('b').money, before.money + 10);
  assert.deepEqual(s.player('c'), c);
  assert.deepEqual(s.host.parseInput(s.event('抢劫<@!b>', 'a', { targetIds: ['b'] })), { text: '打劫 @b' });
  const robbery = await s.host.handleMessage(s.event('抢劫<@!b>', 'a', { targetIds: ['b'] }));
  assert.equal(robbery.choices, undefined);
  assert.match(robbery.message, /打劫/u);
  const raw = s.raw();
  const ambiguous = await s.host.executeAction(s.event('送灵石', 'a', { targetIds: ['b', 'c'] }), { type: 'game_action', command: '送灵石 <@b> 10' });
  assert.equal(ambiguous.handled, true);
  assert.equal(s.raw(), raw);
  const privateInput = s.event('送灵石 <@b> 10', 'a', { scope: 'c2c', targetIds: ['b'] });
  await s.host.handleMessage(privateInput);
  assert.equal(s.raw(), raw);
});

test('choice snapshots retain complete raw player/world state and every offered target save', t => {
  const s = session(t);
  for (const id of ['a', 'b', 'c']) s.register(id);
  s.patch(p => { p.futureSaveField = { preserved: true }; }, 'b');
  const choices = [{ label: 'b', command: '打劫 <@!b>' }, { label: 'c', command: '赠送 <@c> 7001 1' }, { label: 'b again', command: '切磋 <@b>' }];
  const before = s.raw();
  const state = s.host.getChoiceState('group', 'a', choices);
  assert.equal(state, s.game.getChoiceState('group', 'a', ['b', 'c']));
  assert.equal(JSON.parse(state)[2].futureSaveField.preserved, true);
  assert.equal(s.host.getChoiceState('group', 'a', [{ label: 'native target', command: '改名 <@b>' }]),
    s.game.getChoiceState('group', 'a', ['b']));
  s.patch(p => { p.futureSaveField.preserved = false; }, 'b');
  assert.notEqual(s.host.getChoiceState('group', 'a', choices), state);
  assert.notEqual(s.raw(), before);
});

test('context and inspection use the original identity and never settle, expire, seed or generate', t => {
  const s = session(t);
  s.register('a'); s.register('b'); s.register('a', 'other');
  s.patch(p => {
    p.money = 123; p.pets = { activeId: null, owned: { qingling: { exp: 100 } } };
    p.pendingDismantle = { id: 'old-confirmation', itemId: '7001', count: 1, moneyGain: 800, expiresAt: s.now() - MINUTE };
    p.journey = [{ id: 'a-only', type: 'boss', damage: 1000, bossHpLoss: 5, hpLoss: 7 }];
  });
  s.patch(p => { p.money = 999999; p.journey = [{ id: 'b-only', type: 'gift' }]; }, 'b');
  s.advance(1440);
  const before = s.raw();
  const randomCalls = s.randomCalls();
  const event = s.event('聊聊天', 'a', { targetIds: ['b'] });
  const context = JSON.parse(s.host.context(event, [{ handled: true, message: 'a receipt' }]));
  assert.deepEqual(context.binding, { groupId: 'group', userId: 'a' });
  assert.equal(context.player.userId, 'a');
  assert.equal(context.player.money, 123);
  assert.equal(context.player.pendingDismantle.id, 'old-confirmation');
  assert.equal(context.guidance.cultivation.mode, 'passive');
  assert.equal(context.recentFacts[0].id, 'a-only');
  assert.equal(context.recentResults[0].message, 'a receipt');
  assert.equal(context.pendingAnswer, null);
  assert.equal(s.host.inspect(event).parsed, null);
  assert.deepEqual(s.host.inspect(event).player, s.player());
  const missing = JSON.parse(s.host.context(s.event('宗门列表', 'missing', { groupId: 'unseeded' })));
  assert.equal(missing.player, null);
  assert.equal(s.host.inspect(s.event('修仙', 'missing', { groupId: 'unseeded' })).player, null);
  assert.equal(s.game.getChoiceState('unseeded', 'missing'), '[null,null]');
  assert.equal(s.raw(), before);
  assert.equal(s.randomCalls(), randomCalls);
});

test('highest realm context exposes no breakthrough and keeps dynamic pet/dismantle guidance', t => {
  const s = session(t);
  s.register();
  s.patch(p => { p.realm = data.realms.length - 1; p.exp = 9e9; p.inventory['7001'] = 1; });
  const context = JSON.parse(s.host.context(s.event('状态')));
  assert.equal(context.guidance.breakthrough, null);
  assert.equal(context.guidance.cultivation.expCap, null);
  assert.ok(context.guidance.pets.commands.includes('我的灵宠'));
  assert.ok(context.dismantleCommands.includes('确认分解'));
});

test('dismantle authorization requires a distinct original confirmation or the original bound button', async t => {
  const s = session(t);
  s.register(); s.register('b');
  s.patch(p => { p.inventory['7001'] = 2; });
  const preview = await s.host.handleMessage(s.event('装备分解 7001'));
  const pending = s.player().pendingDismantle;
  const before = s.raw();
  const unauthorized = [
    [s.event('装备分解 7001'), { type: 'game_action', command: `确认分解 ${pending.id}` }],
    [s.event('我想了解确认分解是什么意思'), { type: 'game_action', command: `确认分解 ${pending.id}` }],
    [s.event('确认分解'), { type: 'game_action', command: `确认分解 ${pending.id}`, continue: true }],
    [s.event(`确认分解 ${pending.id}`), { type: 'game_action', command: '确认分解 different' }],
    [s.event('确认分解'), { type: 'game_action', command: '确认分解 invented' }],
  ];
  for (const [event, action] of unauthorized) {
    assert.equal((await s.host.executeAction(event, action)).handled, false);
    assert.equal(s.raw(), before);
  }
  await s.host.handleMessage(s.event(preview.choices[0].command, 'b'));
  assert.equal(s.raw(), before);
  const confirmed = await s.host.executeAction(s.event('确认分解'), { type: 'game_action', command: `确认分解 ${pending.id}` });
  assert.equal(confirmed.handled, true);
  assert.equal(s.player().inventory['7001'], 1);
  assert.equal(s.player().pendingDismantle, null);
  const money = s.player().money;
  await s.host.handleMessage(s.event(preview.choices[0].command));
  assert.equal(s.player().money, money);
  const next = await s.host.handleMessage(s.event('装备分解 7001'));
  await s.host.handleMessage(s.event(next.choices[0].command));
  assert.equal(s.player().inventory['7001'], undefined);
  assert.ok(s.player().money > money);
});

test('ordinary scenes expose generic views and transition active to pending to obsolete', async t => {
  const s = session(t);
  s.register(); s.register('b');
  const { started, displayed } = await s.openAdventure();
  assertGenericReview(started.reviewRequest);
  assert.equal(started.reviewRequest.announce, true);
  const scene = displayed.sceneImage;
  assert.deepEqual(Object.keys(scene).sort(), ['description', 'image', 'progressMessage', 'sceneId', 'title', 'token'].sort());
  assert.equal(scene.image.width, 512); assert.equal(scene.image.height, 512);
  assert.equal(s.host.getSceneState('group', 'a', scene), 'active');
  assert.equal(s.host.getSceneState('group', 'b', scene), 'obsolete');
  assert.equal(s.host.getSceneState('elsewhere', 'a', scene), 'obsolete');
  assert.equal(s.host.getSceneState('group', 'a', { ...scene, description: 'changed' }), 'obsolete');
  s.reopen();
  assert.equal(s.host.getSceneState('group', 'a', scene), 'active');
  const original = '  我先观察\n灵雾，再问弟子路向  ';
  const pending = await s.host.executeAction(s.event(original), { type: 'game_answer', answer: original });
  assertGenericReview(pending.reviewRequest);
  assert.equal(pending.reviewRequest.announce, false);
  assert.equal(JSON.parse(pending.reviewRequest.prompt).action, original.trim());
  assert.equal(s.host.getSceneState('group', 'a', scene), 'pending');
  const snapshot = s.raw();
  const context = JSON.parse(s.host.context(s.event('继续')));
  assert.equal(context.pendingAnswer.status, 'judging');
  assert.equal(context.waitingModel.phase, 'action');
  assert.equal(context.waitingModel.retryCommand, '历练');
  assert.equal(s.raw(), snapshot);
  const invalid = s.resolve(pending.reviewRequest, { outcome: 'invented' });
  assert.equal(invalid.error, 'invalid_review');
  assert.equal(s.host.getSceneState('group', 'a', scene), 'pending');
  s.resolve(pending.reviewRequest, DECISION);
  assert.equal(s.host.getSceneState('group', 'a', scene), 'obsolete');
});

test('ordinary scene tokens reject changed description, source, scene identity and extra revision advance', async t => {
  const s = session(t);
  s.register();
  const { displayed } = await s.openAdventure();
  const scene = displayed.sceneImage;
  const original = s.player().adventure;
  for (const change of [
    adventure => { adventure.scene.description += '新'; },
    adventure => { adventure.scene.title += '新'; },
    adventure => { adventure.scene.id += 'new'; },
    adventure => { adventure.id += 'new'; },
    adventure => { adventure.source = 'cultivation'; },
    adventure => { adventure.status = 'judging'; adventure.revision += 2; },
  ]) {
    s.patch(p => { p.adventure = structuredClone(original); change(p.adventure); });
    assert.equal(s.host.getSceneState('group', 'a', scene), 'obsolete');
  }
  s.patch(p => { p.adventure = original; });
  await s.host.handleMessage(s.event('取消历练'));
  assert.equal(s.host.getSceneState('group', 'a', scene), 'obsolete');
});

test('rift scene tokens preserve the same pending round but retire on next round and exit', async t => {
  const s = session(t);
  s.register();
  s.patchWorld(world => {
    world.rift = { name: '东玄域', ...encounters.rifts.东玄域 };
    const day = 24 * 60 * MINUTE;
    world.riftGeneratedAt = Math.floor((s.now() - 6 * 60 * MINUTE) / day) * day + 6 * 60 * MINUTE;
  });
  const opened = await s.host.handleMessage(s.event('深入探索'));
  const scene = opened.sceneImage;
  assert.equal(s.host.getSceneState('group', 'a', scene), 'active');
  const pending = await s.host.executeAction(s.event('沿石壁试探灵雾'), { type: 'game_answer', answer: '沿石壁试探灵雾' });
  assertGenericReview(pending.reviewRequest);
  assert.equal(pending.reviewRequest.announce, false);
  assert.equal(s.host.getSceneState('group', 'a', scene), 'pending');
  const before = s.raw();
  const context = JSON.parse(s.host.context(s.event('继续')));
  assert.equal(context.pendingAnswer.kind, 'rift');
  assert.equal(context.pendingAnswer.status, 'judging');
  assert.deepEqual(context.pendingAnswer.options, []);
  assert.equal(context.waitingModel.retryCommand, '深入探索');
  assert.equal(s.raw(), before);
  const next = s.resolve(pending.reviewRequest, RIFT_DECISION);
  assert.equal(s.host.getSceneState('group', 'a', scene), 'obsolete');
  assert.equal(s.host.getSceneState('group', 'a', next.sceneImage), 'active');
  await s.host.handleMessage(s.event('秘境探索终止'));
  assert.equal(s.host.getSceneState('group', 'a', next.sceneImage), 'obsolete');
});

for (const cultivationKind of ['insight', 'deviation']) {
  test(`cultivation ${cultivationKind} review views keep their own recovery and never draw ordinary scenes`, async t => {
    const s = session(t);
    s.register();
    s.patch(p => { p.realm = 1; });
    s.patch(p => { offerCultivationEvent({ player: p, now: s.now(), random: () => 0.5, text: '状态' }, cultivationKind); });
    const pending = await s.host.handleMessage(s.event('修炼事件'));
    assertGenericReview(pending.reviewRequest);
    assert.equal(pending.reviewRequest.announce, true);
    assert.match(pending.reviewRequest.failureMessage, /修炼事件/u);
    const before = s.raw();
    const context = JSON.parse(s.host.context(s.event('闲聊')));
    assert.equal(context.waitingModel.retryCommand, '修炼事件');
    assert.equal(context.pendingAnswer, null);
    assert.equal(s.raw(), before);
    const displayed = s.resolve(pending.reviewRequest, SCENE);
    assert.equal(displayed.sceneImage, undefined);
    const awaiting = JSON.parse(s.host.context(s.event('闲聊')));
    assert.equal(awaiting.pendingAnswer.source, 'cultivation');
    assert.equal(awaiting.pendingAnswer.cultivationKind, cultivationKind);
  });
}
