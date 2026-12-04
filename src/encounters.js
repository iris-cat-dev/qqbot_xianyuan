'use strict';
const { randomUUID } = require('node:crypto');

const {
  data, items, GameError, MINUTE, integer, pick, dayKey, clampVitals,
  addExp, addItem, requirePlayer, requireIdle, requireHealthy, remaining,
  realmFamily, playerRank
} = require('./rules');
const { playerFighter, bossFighter, fight } = require('./combat');
const encounterData = require('../data/encounter-data.json');
const { recordJourney } = require('./journey');
const { grantRealmLoot, formatLoot } = require('./loot');
const { recognizesEncounters } = require('./input');
const { makeRiftReviewRequest, validateRiftReview } = require('./rift-review');
const { RIFT_STORY_IDS, LEGACY_RIFT_STORY_ID, riftStoryScene, riftSceneSuggestions, riftStoryEnding } = require('./rift-stories');
const { formatNumber, heading, section, joinSections } = require('./output');
const DAY = 24 * 60 * MINUTE;
const BEIJING_OFFSET = 8 * 60 * MINUTE;

const OUTCOME_SCORE = { success: 2, mixed: 1, failure: 0 };


function adventurePrompt(activity, adventure) {
  const scene = adventure.scene;
  return joinSections(
    `${heading('🌀', `${activity.rift.name}·第${adventure.round + 1}/${adventure.maxRounds}幕·${scene.title}`)}\n\n${scene.description}`,
    section('🎯', '行动', '点选当前动作、回复1～3或完整动作；也可“秘境行动 短句”自由行动（200字以内）。'),
    section('📍', '进度', `第${adventure.round + 1}/${adventure.maxRounds}幕，已累计${adventure.score}分。`),
    section('⚠️', '风险', `可能损失修为、气血或最多${formatNumber(1500000)}灵石，也可能遭遇战斗。`),
    section('🚪', '退出', '“秘境探索终止”退出，无奖励、群共享次数不返还。')
  );
}

function riftHelp(player, activity) {
  return joinSections(
    heading('🌀', '秘境帮助'),
    section('🎯', '行动', '三幕自由行动：点当前按钮、回复1～3或完整动作，也可“秘境行动 短句”（200字以内）。依眼前线索与实际能力判定，不保证成功。'),
    section('🎁', '结局 / 奖励', '成功2分、险过1分、失败0分；三幕后自动结算。\n- 至少5分：最终宝藏，原主奖另加药材×3及法器或防具×1（主奖已有装备不重复）；收入背包，不自动穿戴。\n- 3～4分：战斗；0～2分：损失结局。'),
    section('⚠️', '风险', `可能损失修为、气血或最多${formatNumber(1500000)}灵石，也可能遭遇战斗。`),
    section('🚪', '退出 / 归来', `${activity?.kind === 'rift' ? `进入${activity.rift.time}分钟后` : '达到“秘境查询”所示归来时间后'}可“秘境结算”改走原随机结算；行动未落定时“深入探索”续接原动作，不能提前结算。\n“秘境探索终止”退出，无奖励、群共享次数不返还；无个人每日次数限制。短途低风险可选“历练”。`)
  );
}

function prepareRiftScene(scene, random) {
  scene.choices ||= riftSceneSuggestions(scene);
  for (let index = scene.choices.length - 1; index > 0; index--) {
    const other = integer(0, index, random);
    [scene.choices[index], scene.choices[other]] = [scene.choices[other], scene.choices[index]];
  }
  return scene;
}

function riftChoice(text, player) {
  const adventure = player?.riftAdventure;
  if (player?.activity?.kind !== 'rift' || adventure?.status !== 'awaiting') return null;
  const choices = adventure.scene.choices;
  if (!choices) return null;
  if (/^[1-3]$/u.test(text)) return choices[Number(text) - 1] ?? null;
  return choices.includes(text) ? text : null;
}

function showRiftScene(ctx, activity, adventure) {
  if (!adventure.scene.choices) prepareRiftScene(adventure.scene, ctx.random);
  adventure.promptMessage = adventurePrompt(activity, adventure);
  ctx.choices = adventure.scene.choices.map((label, index) => ({
    label, command: `秘境行动 ${adventure.id} ${adventure.round} ${index + 1}`
  }));
  ctx.choices.push({ label: '秘境帮助', command: '秘境帮助' }, { label: '退出秘境', command: '秘境探索终止' });
  ctx.sceneImage = {
    kind: 'rift', adventureId: adventure.id, sceneId: adventure.scene.id, round: adventure.round,
    title: adventure.scene.title, description: adventure.scene.description
  };
  return adventure.promptMessage;
}

function rememberAdventure(adventure, message) {
  adventure.lastMessage = message;
  return message;
}

function startRiftAdventure(ctx, activity) {
  const player = ctx.player;
  const excludeCount = Math.min(10, RIFT_STORY_IDS.length - 1);
  const recent = player.journey.filter(entry => entry.type === 'rift' && entry.storyId).map(entry => entry.storyId);
  const previous = player.riftAdventure?.storyId;
  if (previous && !recent.slice(-excludeCount).includes(previous)) recent.push(previous);
  const excluded = new Set(recent.slice(-excludeCount));
  const candidates = RIFT_STORY_IDS.filter(id => !excluded.has(id));
  const storyId = pick(candidates.length ? candidates : RIFT_STORY_IDS, ctx.random);
  const adventure = player.riftAdventure = {
    id: randomUUID(), revision: 0, round: 0, maxRounds: 3, storyId,
    status: 'awaiting', score: 0, scene: prepareRiftScene(riftStoryScene(storyId, 0, []), ctx.random), history: [],
    pendingAction: null, receipts: [], promptMessage: '', lastMessage: ''
  };
  return rememberAdventure(adventure, showRiftScene(ctx, activity, adventure));
}

function requestRiftReview(context, activity, adventure) {
  context.reviewRequest = makeRiftReviewRequest(activity, adventure, context.player);
  context.choices = [{ label: '续接', command: '深入探索' }, { label: '退出秘境', command: '秘境探索终止' }];
  return rememberAdventure(adventure, '此番行动尚未落定，发送“深入探索”续上。');
}

function handleRiftAnswer(context) {
  const { player, text } = context;
  const activity = player?.activity;
  const adventure = player?.riftAdventure;
  const explicit = /^秘境行动(?:\s|$)/u.test(text);
  const raw = (explicit ? text.replace(/^秘境行动\s*/u, '') : text).trim();
  const scoped = /^[0-9a-f]{8}-/u.test(raw);
  if (activity?.kind !== 'rift' || !adventure || !['awaiting', 'judging'].includes(adventure.status)) {
    return explicit ? '当前没有待行动的秘境，请发送“深入探索”进入。' : null;
  }
  let action;
  if (scoped) {
    const match = raw.match(/^([0-9a-f-]{36}) (0|[1-9]\d*) ([1-3])$/u);
    if (!match || adventure.status !== 'awaiting' || match[1] !== adventure.id || Number(match[2]) !== adventure.round) {
      return '这个动作已不属于你当前待行动的场景，发送“深入探索”查看当前一幕。';
    }
    action = adventure.scene.choices?.[Number(match[3]) - 1];
    if (!action) return '这个场景动作已失效，发送“深入探索”查看当前一幕。';
  } else {
    if (adventure.status === 'judging') return requestRiftReview(context, activity, adventure);
    action = riftChoice(raw, player) ?? raw;
    if (/^[+-]?\d+(?:\.\d+)?$/u.test(action)) return '请回复当前1～3号动作，或用短句描述你的行动。';
  }
  if (!action) return '请直接回复你在当前场景中的行动。';
  if (Array.from(action).length > 200) return '请用200字以内描述本轮行动，秘境进度和资源都未改变。';
  adventure.pendingAction = action;
  adventure.revision++;
  adventure.status = 'judging';
  return requestRiftReview(context, activity, adventure);
}

function settleRiftAdventure(ctx, activity, adventure, decision) {
  const snapshot = activity.rift;
  const before = { exp: ctx.player.exp, money: ctx.player.money, hp: ctx.player.hp, mp: ctx.player.mp };
  let event;
  let settlement;
  let itemGains = [];
  let lootMessage = '';
  if (adventure.score >= 5) {
    event = 'treasure';
    ({ message: settlement, itemGains, lootMessage } = riftTreasure(ctx, snapshot));
  } else if (adventure.score >= 3) {
    event = 'battle';
    settlement = riftBattle(ctx, snapshot);
  } else {
    event = 'loss';
    settlement = riftLoss(ctx);
  }
  ctx.player.activity = null;
  adventure.status = 'settled';
  adventure.pendingAction = null;
  adventure.itemGains = itemGains;
  const storyId = adventure.storyId ?? LEGACY_RIFT_STORY_ID;
  const ending = riftStoryEnding(storyId, adventure.score);
  adventure.storyId = storyId;
  adventure.endingId = ending.id;
  recordJourney(ctx.player, 'rift', ctx.now, {
    name: snapshot.name, storyId, endingId: ending.id, event: `agent_${event}`, score: adventure.score,
    expDelta: ctx.player.exp - before.exp, moneyDelta: ctx.player.money - before.money,
    hpDelta: ctx.player.hp - before.hp, mpDelta: ctx.player.mp - before.mp, itemGains, lootMessage
  });
  return joinSections(decision.narrative, `${heading('🌀', `${snapshot.name}·${ending.title}`)}\n\n${ending.description}`, settlement);
}

function resolveRiftReview(context, { requestId, revision, review }) {
  const player = context.player;
  const adventure = player?.riftAdventure;
  if (!adventure || adventure.id !== requestId) return null;
  const receipt = adventure.receipts.find(entry => entry.revision === revision);
  if (receipt) return receipt.message;
  if (adventure.revision !== revision) return null;
  if (adventure.status !== 'judging') return adventure.lastMessage;
  const activity = player.activity;
  if (activity?.kind !== 'rift') {
    adventure.status = 'cancelled';
    return rememberAdventure(adventure, '这段秘境之行已经结束，本轮未再生效。');
  }

  const decision = validateRiftReview(review);
  adventure.storyId ??= LEGACY_RIFT_STORY_ID;
  adventure.history.push({
    sceneId: adventure.scene.id, action: adventure.pendingAction,
    outcome: decision.outcome, reason: decision.reason, narrative: decision.narrative
  });
  adventure.score += OUTCOME_SCORE[decision.outcome];
  let message;
  if (adventure.history.length >= adventure.maxRounds) {
    message = settleRiftAdventure(context, activity, adventure, decision);
  } else {
    adventure.round++;
    adventure.status = 'awaiting';
    adventure.pendingAction = null;
    adventure.scene = prepareRiftScene(riftStoryScene(adventure.storyId, adventure.round, adventure.history), context.random);
    message = joinSections(decision.narrative, showRiftScene(context, activity, adventure));
  }
  rememberAdventure(adventure, message);
  adventure.receipts.push({ revision, message });
  adventure.receipts = adventure.receipts.slice(-8);
  return message;
}

function weighted(weights, random) {
  const entries = Object.entries(weights);
  let roll = integer(1, entries.reduce((sum, [, weight]) => sum + weight, 0), random);
  return entries.find(([, weight]) => (roll -= weight) <= 0)[0];
}

function riftBoundary(now) {
  // 最近一次已到达的北京时间14:00；新群在14:00前也可补生成昨日批次。
  return Math.floor((now + BEIJING_OFFSET - 14 * 60 * MINUTE) / DAY) * DAY
    + 14 * 60 * MINUTE - BEIJING_OFFSET;
}

function refreshRift(ctx) {
  const boundary = riftBoundary(ctx.now);
  if (ctx.world.riftGeneratedAt !== null && ctx.world.riftGeneratedAt >= boundary) return;
  const weights = {};
  for (const [name, rift] of Object.entries(encounterData.rifts)) weights[name] = rift.type_rate;
  const name = weighted(weights, ctx.random);
  ctx.world.rift = { name, ...encounterData.rifts[name] };
  ctx.world.riftGeneratedAt = boundary;
}

function middleRealm(realm) {
  if (realm === 0 || realm === data.realms.length - 1) return realm;
  return Math.floor((realm - 1) / 3) * 3 + 2;
}

function bossRealm(active, bosses, random) {
  const represented = player => bosses.some(boss => realmFamily({ realm: boss.realm }) === realmFamily(player));
  // 保留原保底：最低境界活跃者的实际小境界；其他玩家按大境界中期生成。
  if (!represented(active[0])) return active[0].realm;
  const uncovered = active.find(player => !represented(player));
  return middleRealm((uncovered ?? pick(active, random)).realm);
}

function refreshBosses(ctx) {
  const config = encounterData.boss;
  const interval = config.intervalMinutes * MINUTE;
  const boundary = Math.floor(ctx.now / interval) * interval;
  const last = ctx.world.bossGeneratedAt;
  if (last !== null && last >= boundary) return;
  const periods = last === null ? 1 : Math.floor((boundary - last) / interval);
  ctx.world.bossGeneratedAt = boundary;
  const date = dayKey(ctx.now);
  const active = ctx.store.list(ctx.groupId).filter(player => player.signDate === date);
  active.sort((left, right) => left.realm - right.realm || left.exp - right.exp || left.userId.localeCompare(right.userId));
  if (active.length === 0) return;
  const count = Math.min(periods, config.limit - ctx.world.bosses.length);
  for (let i = 0; i < count; i++) {
    const realm = bossRealm(active, ctx.world.bosses, ctx.random);
    const exp = data.realms[realm].exp;
    const maxHp = Math.floor(exp * config.multipliers.hp);
    ctx.world.bosses.push({
      name: pick(config.names, ctx.random), realm, hp: maxHp, maxHp,
      mp: Math.floor(exp * config.multipliers.mp),
      attack: Math.floor(exp * config.multipliers.attack),
      money: Math.floor(exp * config.multipliers.money)
    });
  }
}

function itemDrop(kind, player, random) {
  // main缺失“功法概率设置.json”：保留与悬赏一致的0..6 rank差功法/神通筛选。
  const rank = playerRank(player);
  const candidates = [];
  for (const item of items.values()) {
    const difference = Number(item.rank) - rank;
    if (item.kind === kind && difference >= 0 && difference <= 6) candidates.push(item);
  }
  return candidates.length === 0 ? null : pick(candidates, random);
}

function grantMoney(player, amount) {
  player.money += amount;
  return `获得${amount}灵石。`;
}

function riftTreasure(ctx, snapshot) {
  const kind = weighted(encounterData.rift.treasureWeights, ctx.random);
  const labels = { technique: '功法', skill: '神通', weapon: '法器', armor: '防具' };
  const itemGains = [];
  let primary;
  if (kind === 'money') {
    const money = (snapshot.rank + integer(1, 10, ctx.random)) * encounterData.rift.moneyBase;
    primary = `搜寻秘境宝藏，${grantMoney(ctx.player, money)}`;
  } else if (kind === 'weapon' || kind === 'armor') {
    const equipment = grantRealmLoot(ctx, kind, 1);
    itemGains.push(equipment);
    primary = `搜寻秘境${labels[kind]}。`;
  } else {
    const item = itemDrop(kind, ctx.player, ctx.random);
    if (!item) primary = `搜寻${labels[kind]}，未寻得与你境界相宜之物。`;
    else if (integer(0, 100, ctx.random) > Math.min(100, 60 + 5 * snapshot.rank)) {
      primary = `争夺${labels[kind]}失败，${grantMoney(ctx.player, encounterData.rift.moneyBase / 2)}`;
    } else {
      addItem(ctx.player, item.id);
      itemGains.push({ id: item.id, name: item.name, kind: item.kind, rank: Number(item.rank), count: 1 });
      primary = '搜寻秘境宝藏。';
    }
  }
  itemGains.push(grantRealmLoot(ctx, 'herb', 3));
  if (!itemGains.some(item => item.kind === 'weapon' || item.kind === 'armor')) {
    itemGains.push(grantRealmLoot(ctx, pick(['weapon', 'armor'], ctx.random), 1));
  }
  const lootMessage = formatLoot(itemGains);
  return { message: `${primary}\n${lootMessage}`, itemGains, lootMessage };
}

function riftLoss(ctx) {
  const config = encounterData.rift;
  const player = ctx.player;
  const kind = weighted(config.lossWeights, ctx.random);
  const value = pick(config.lossValues[kind], ctx.random);
  let message;
  if (kind === 'exp') {
    const loss = Math.floor(player.exp * value);
    player.exp -= loss;
    player.hp = Math.max(1, player.hp - Math.floor(loss / 2));
    player.mp = Math.max(1, player.mp - loss);
    clampVitals(player);
    message = `遭遇秘境毒瘴，损失${loss}修为，气血真元随之受损。`;
  } else if (kind === 'hp') {
    const oldHp = player.hp;
    player.hp = Math.max(1, player.hp - Math.floor(player.exp / 2 * value));
    message = `遭遇秘境毒瘴，损失${oldHp - player.hp}气血。`;
  } else {
    // 修复旧代码把“灵石损失”误入掉血分支：按原表金额扣钱，不允许负余额。
    const loss = Math.min(player.money, value);
    player.money -= loss;
    message = `遭遇秘境劫掠，损失${loss}灵石。`;
  }
  return `${message}\n${grantMoney(player, config.moneyBase / 2)}`;
}

function writeBattleVitals(player, result) {
  player.hp = Math.max(1, result.attacker.hp);
  player.mp = result.attacker.mp;
  clampVitals(player);
}

function riftBattle(ctx, snapshot) {
  const config = encounterData.rift.boss;
  const exp = ctx.player.exp;
  const maxHp = Math.floor(exp * pick(config.hp, ctx.random));
  const boss = {
    name: pick(config.names, ctx.random), hp: maxHp, maxHp,
    mp: exp * config.mp, attack: Math.floor(exp * pick(config.attack, ctx.random))
  };
  const result = fight(playerFighter(ctx.player), bossFighter(boss), ctx.random);
  writeBattleVitals(ctx.player, result);
  let reward;
  if (result.winner === 'attacker') {
    const gain = addExp(ctx.player, Math.floor(exp * pick(config.expRewards, ctx.random)));
    // 保留原(riftRank+50-playerRank)倍率；修复低境界胜利奖励为负的缺陷。
    const money = Math.max(0, snapshot.rank + 50 - playerRank(ctx.player)) * config.moneyRewardBase;
    reward = `击败${boss.name}，获得${gain}修为，${grantMoney(ctx.player, money)}`;
  } else {
    reward = `${result.winner === null ? '久战未决，退出秘境' : `不敌${boss.name}，重伤逃遁`}，${grantMoney(ctx.player, encounterData.rift.moneyBase / 2)}`;
  }
  return `${result.report}\n${reward}\n当前气血${ctx.player.hp}、真元${ctx.player.mp}。`;
}

function settleRift(ctx) {
  const activity = ctx.player.activity;
  if (activity?.kind !== 'rift') throw new GameError('你没有正在探索的秘境，请先发送“秘境探索”。');
  const adventure = ctx.player.riftAdventure;
  if (adventure?.status === 'judging') throw new GameError('此番行动尚未落定，发送“深入探索”续上。');
  const until = activity.startedAt + activity.rift.time * MINUTE;
  if (ctx.now < until) throw new GameError(`${activity.rift.name}探索还需${remaining(until, ctx.now)}分钟；也可以直接回复当前场景行动。`);
  const snapshot = activity.rift;
  const before = { exp: ctx.player.exp, money: ctx.player.money, hp: ctx.player.hp, mp: ctx.player.mp };
  const event = weighted(encounterData.rift.eventWeights, ctx.random);
  let message;
  let itemGains = [];
  let lootMessage = '';
  let endingScore = event === 'treasure' ? 5 : 0;
  if (event === 'nothing') message = `未寻得奇遇，${grantMoney(ctx.player, encounterData.rift.moneyBase / 2)}`;
  else if (event === 'treasure') ({ message, itemGains, lootMessage } = riftTreasure(ctx, snapshot));
  else if (weighted(encounterData.rift.battleWeights, ctx.random) === 'boss') {
    endingScore = 3;
    message = riftBattle(ctx, snapshot);
  } else message = riftLoss(ctx);
  ctx.player.activity = null;
  const storyId = adventure?.storyId ?? LEGACY_RIFT_STORY_ID;
  const ending = riftStoryEnding(storyId, endingScore);
  recordJourney(ctx.player, 'rift', ctx.now, {
    name: snapshot.name, storyId, endingId: ending.id, event, expDelta: ctx.player.exp - before.exp,
    moneyDelta: ctx.player.money - before.money, hpDelta: ctx.player.hp - before.hp, mpDelta: ctx.player.mp - before.mp,
    itemGains, lootMessage
  });
  const result = `${snapshot.name}探索结算：\n【${ending.title}】${ending.description}\n${message}`;
  if (adventure && ['awaiting', 'judging'].includes(adventure.status)) {
    adventure.status = 'settled';
    adventure.pendingAction = null;
    adventure.itemGains = itemGains;
    adventure.storyId = storyId;
    adventure.endingId = ending.id;
    rememberAdventure(adventure, result);
  }
  return result;
}

function evilBossDefense(boss, random) {
  // 原版高境界邪魔承伤倍率为0.40..0.90；低阶及秘境妖兽无减伤。
  if (boss.realm === data.realms.length - 1 || playerRank({ realm: middleRealm(boss.realm) }) <= 19) {
    return 1 - integer(40, 90, random) / 100;
  }
  return 0;
}

function evilBossSnapshot(player, boss) {
  const snapshot = { ...boss };
  if (middleRealm(player.realm) > middleRealm(boss.realm)) {
    const exp = data.realms[player.realm].exp;
    snapshot.maxHp = Math.floor(exp * encounterData.boss.multipliers.hp);
    snapshot.hp = Math.max(1, Math.floor(boss.hp / boss.maxHp * snapshot.maxHp));
    snapshot.attack = Math.floor(exp * encounterData.boss.multipliers.attack);
  }
  return snapshot;
}

function evilBossChallenge(player, boss, snapshot) {
  return snapshot.maxHp === boss.maxHp && snapshot.attack === boss.attack ? ''
    : `你的境界高于此邪魔，本次按${data.realms[player.realm].name}迎战：气血${snapshot.hp}/${snapshot.maxHp}、攻击${snapshot.attack}；战后按原气血比例记入群内。`;
}

function fightEvilBoss(ctx, index) {
  const boss = ctx.world.bosses[index];
  if (!boss) throw new GameError('邪魔编号无效，请先发送“邪魔查询”。');
  requireHealthy(ctx.player);
  const player = ctx.player;
  const beforeHp = boss.hp;
  const playerHpBefore = player.hp;
  const battleBoss = evilBossSnapshot(player, boss);
  const scaling = evilBossChallenge(player, boss, battleBoss);
  const result = fight(playerFighter(player), bossFighter(battleBoss, evilBossDefense(boss, ctx.random)), ctx.random);
  writeBattleVitals(player, result);
  const killed = result.winner === 'attacker';
  const damage = result.attacker.damageDealt;
  const money = killed ? boss.money : Math.floor(boss.money * damage / battleBoss.hp);
  boss.money -= money;
  // 高阶玩家战后还原原Boss尺度；非击杀时至少留1HP，不把取整误当击杀。
  boss.hp = killed ? 0 : Math.max(1, Math.floor(result.defender.hp / battleBoss.maxHp * boss.maxHp));
  const bossHpLoss = beforeHp - boss.hp;
  const points = Math.max(2, Math.floor(damage / battleBoss.maxHp * (30 + 2 * boss.realm)));
  player.bossPoints += points;
  player.money += money;
  const gain = addExp(player, Math.floor(money / 4));
  let drop = '无';
  if (killed) {
    ctx.world.bosses.splice(index, 1);
    const id = pick(encounterData.boss.recoveryPills, ctx.random);
    addItem(player, id);
    drop = `${items.get(id).name}×1`;
  }
  const hpLoss = playerHpBefore - player.hp;
  recordJourney(player, 'boss', ctx.now, { name: boss.name, killed, damage, bossHpLoss, hpLoss, expGain: gain, moneyGain: money, hpRemaining: player.hp });
  return `${scaling ? `${scaling}\n` : ''}迎战${boss.name}：气血${battleBoss.hp}/${battleBoss.maxHp}、攻击${battleBoss.attack}。\n${result.report}\n${killed ? `击杀邪魔${boss.name}` : result.winner === null ? '久战平局，邪魔继续留在本群' : '不敌邪魔，重伤逃遁'}。\n对敌伤害${damage}${scaling ? `（本次挑战尺度），本体气血减少${bossHpLoss}` : ''}；邪魔气血${beforeHp}→${boss.hp}/${boss.maxHp}。自身损血${hpLoss}。\n获得${money}灵石、${gain}修为、${points}积分；物品：${drop}。\n当前气血${player.hp}、真元${player.mp}；个人积分${player.bossPoints}。`;
}

function duel(ctx) {
  if (typeof ctx.targetId !== 'string' || !ctx.targetId.trim()) throw new GameError('切磋需要明确@对象。');
  if (ctx.targetId === ctx.userId) throw new GameError('不能与自己切磋。');
  const target = ctx.store.get(ctx.groupId, ctx.targetId);
  if (!target) throw new GameError('切磋对象尚未在本群踏入仙途。');
  const until = ctx.player.lastDuelAt === null ? 0 : ctx.player.lastDuelAt + MINUTE;
  if (ctx.now < until) throw new GameError(`切磋冷却中，还需${Math.ceil((until - ctx.now) / 1000)}秒。`);
  const result = fight(playerFighter(ctx.player), playerFighter(target), ctx.random);
  ctx.player.lastDuelAt = ctx.now;
  return `切磋：${ctx.player.name}先手对阵${target.name}\n${result.report}\n切磋不写回气血真元、无奖励；发起者60秒后可再次切磋。`;
}

function pointGoodSummary(item) {
  if (item.kind === 'pill' && item.buff_type === 'level_up') return '渡厄突破时保护修为不损';
  if (item.kind === 'furnace') return `炼丹每炉额外产出${item.buff}枚，可重复使用`;
  return item.desc ?? '修仙道具';
}

function pointsMenu(player) {
  const rows = encounterData.pointShop.map((good, index) => {
    const item = items.get(good.id);
    return `${index + 1}. ${item.name} [${item.id}] ×1：${good.cost}积分 · ${pointGoodSummary(item)}`;
  });
  return `个人邪魔积分：${player.bossPoints}\n${rows.join('\n')}\n发送“积分兑换 编号/名称/物品ID”兑换（如“积分兑换 1”或“积分兑换 渡厄丹”）。`;
}

function handleEncounters(ctx) {
  if (ctx.answer === true || ctx.riftAction === true || /^秘境行动(?:\s|$)/u.test(ctx.text)) return handleRiftAnswer(ctx);
  if (!recognizesEncounters(ctx.text)) return null;
  requirePlayer(ctx.player);
  refreshRift(ctx);
  refreshBosses(ctx);
  const cmd = ctx.text === '邪魔列表' ? '邪魔查询'
    : (ctx.text === '继续秘境' || ctx.text === '深入秘境') ? '深入探索'
      : ctx.text === '退出秘境' ? '秘境探索终止' : ctx.text;
  if (cmd === '秘境帮助') return riftHelp(ctx.player, ctx.player.activity);
  if (cmd.startsWith('切磋')) return duel(ctx);
  if (cmd === '秘境查询') {
    const rift = ctx.world.rift;
    const activity = ctx.player.activity;
    const adventure = ctx.player.riftAdventure;
    const current = activity?.kind === 'rift'
      ? adventure && ['awaiting', 'judging'].includes(adventure.status)
        ? `\n正在探索${activity.rift.name}：已行${adventure.history.length}/${adventure.maxRounds}幕，${adventure.status === 'judging' ? '行动尚未落定，可发送“深入探索”续上' : '直接回复当前行动'}；${remaining(activity.startedAt + activity.rift.time * MINUTE, ctx.now)}分钟后仍可“秘境结算”。`
        : `\n正在探索${activity.rift.name}：${remaining(activity.startedAt + activity.rift.time * MINUTE, ctx.now)}分钟后可“秘境结算”。`
      : '';
    ctx.choices = activity?.kind === 'rift'
      ? [
          { label: '续接秘境', command: '深入探索' },
          ...(ctx.now >= activity.startedAt + activity.rift.time * MINUTE ? [{ label: '秘境结算', command: '秘境结算' }] : []),
          { label: '秘境帮助', command: '秘境帮助' },
          { label: '退出秘境', command: '秘境探索终止' }
        ]
      : [
          { label: '深入探索', command: '深入探索' },
          { label: '秘境帮助', command: '秘境帮助' },
          { label: '状态', command: '我的状态' }
        ];
    return `本群秘境：${rift.name}（秘境层次${rift.rank}，共${Object.keys(encounterData.rifts).length}座秘境轮替 / ${RIFT_STORY_IDS.length}篇故事）\n剩余${rift.count}次，归来需${rift.time}分钟；每日北京时间14:00再开。\n发送“深入探索”（或“秘境探索”）进入三幕冒险，“秘境帮助”查看风险与结算规则。${current}`;
  }
  if (cmd === '秘境探索' || cmd === '深入探索') {
    if (ctx.player.adventure?.source === 'cultivation' && ['generating', 'awaiting', 'judging'].includes(ctx.player.adventure.status)) {
      ctx.player.adventure = null;
    }
    const activity = ctx.player.activity;
    const adventure = ctx.player.riftAdventure;
    if (activity?.kind === 'rift') {
      if (adventure?.status === 'judging') return requestRiftReview(ctx, activity, adventure);
      if (adventure?.status === 'awaiting') return showRiftScene(ctx, activity, adventure);
      return `正在探索${activity.rift.name}，还需${remaining(activity.startedAt + activity.rift.time * MINUTE, ctx.now)}分钟；发送“秘境结算”领取。`;
    }
    if (['generating', 'awaiting', 'judging'].includes(ctx.player.adventure?.status)) {
      const current = ctx.player.adventure;
      return `这段机缘尚未走完，发送“历练”续接，或“取消历练”放下，再“深入探索”。\n${current.promptMessage || current.lastMessage}`;
    }
    requireIdle(ctx.player);
    const rift = ctx.world.rift;
    if (rift.count <= 0) throw new GameError('本群秘境共享次数已耗尽，等待下一次北京时间14:00刷新。');
    rift.count--;
    ctx.player.activity = {
      kind: 'rift', label: '秘境探索', startedAt: ctx.now, finishCommand: '秘境探索终止',
      rift: { name: rift.name, rank: rift.rank, time: rift.time }
    };
    const prompt = startRiftAdventure(ctx, ctx.player.activity);
    return joinSections(prompt, `本群共享剩余${rift.count}次；完整规则点“秘境帮助”。`);
  }
  if (cmd === '秘境结算') return settleRift(ctx);
  if (cmd === '秘境探索终止') {
    if (ctx.player.activity?.kind !== 'rift') throw new GameError('你没有正在探索的秘境。');
    const name = ctx.player.activity.rift.name;
    const adventure = ctx.player.riftAdventure;
    ctx.player.activity = null;
    if (adventure && ['awaiting', 'judging'].includes(adventure.status)) {
      adventure.status = 'cancelled';
      adventure.pendingAction = null;
      rememberAdventure(adventure, `已终止${name}探索，无奖励，群共享次数不返还。`);
    }
    return `已终止${name}探索，无奖励，群共享次数不返还。`;
  }
  if (cmd === '邪魔查询') {
    const bosses = ctx.world.bosses;
    const description = bosses.length ? bosses.map((boss, index) => {
      const snapshot = evilBossSnapshot(ctx.player, boss);
      const challenge = evilBossChallenge(ctx.player, boss, snapshot);
      return `${index + 1}. ${boss.name} · ${data.realms[boss.realm].name} · 气血${boss.hp}/${boss.maxHp} · 攻击${boss.attack} · 剩余灵石${boss.money}${challenge ? `\n   ${challenge}` : ''}`;
    }).join('\n') : '暂无邪魔；本群今日签到玩家活跃后，下一30分钟批次生成。';
    ctx.choices = bosses.slice(0, 8).map((boss, index) => ({ label: `讨伐${index + 1}·${boss.name}`, command: `讨伐邪魔 ${index + 1}` }));
    ctx.choices.push({ label: '积分商店', command: '我的积分' }, { label: '状态', command: '我的状态' });
    return `本群邪魔（${bosses.length}/${encounterData.boss.limit}）\n${description}\n每30分钟惰性生成，优先照顾签到活跃玩家境界；发送“讨伐邪魔1”讨伐。`;
  }
  if (cmd.startsWith('讨伐邪魔')) {
    const match = cmd.match(/^讨伐邪魔\s*(\d+)$/u);
    if (!match || !Number.isSafeInteger(Number(match[1])) || Number(match[1]) < 1) throw new GameError('格式：讨伐邪魔1（或“讨伐邪魔 1”）。');
    return fightEvilBoss(ctx, Number(match[1]) - 1);
  }
  if (cmd === '我的积分' || cmd === '积分查询') {
    ctx.choices = encounterData.pointShop.map((good, index) => ({ label: `${items.get(good.id).name}×1·${good.cost}积分`, command: `积分兑换 ${index + 1}` }));
    return pointsMenu(ctx.player);
  }
  const arg = cmd.slice('积分兑换'.length).trim();
  let good = null;
  if (/^\d+$/u.test(arg)) {
    const num = Number(arg);
    if (Number.isSafeInteger(num) && num >= 1 && num <= encounterData.pointShop.length) {
      good = encounterData.pointShop[num - 1];
    } else {
      good = encounterData.pointShop.find(entry => entry.id === arg) ?? null;
    }
  } else if (arg) {
    good = encounterData.pointShop.find(entry => items.get(entry.id).name === arg) ?? null;
  }
  if (!good) throw new GameError(`商品无效，请发送“我的积分”查看1～${encounterData.pointShop.length}号商品（支持序号、名称或物品ID）。`);
  if (ctx.player.bossPoints < good.cost) throw new GameError(`积分不足，兑换${items.get(good.id).name}需${good.cost}积分，当前${ctx.player.bossPoints}。`);
  ctx.player.bossPoints -= good.cost;
  addItem(ctx.player, good.id);
  return `消耗${good.cost}积分，兑换${items.get(good.id).name}×1，剩余${ctx.player.bossPoints}积分。`;
}

module.exports = { handleEncounters, resolveRiftReview, riftChoice };
