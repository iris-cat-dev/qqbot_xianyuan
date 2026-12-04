'use strict';

const {
  data, GameError, MINUTE, integer, dayKey, drawRoot, stats, clampVitals,
  addExp, addItem, removeItem, requirePlayer, spend, expCap,
  remaining, breakthroughRate, isMajorBreakthrough, trainingBoost
} = require('./rules');
const { recordJourney } = require('./journey');
const fairies = require('../data/fairies.json');
const { recognizesProgression } = require('./input');
const { petGuidance } = require('./pets');
const { getPetSpecies, petProgress } = require('./pet-data');
const { formatNumber, heading, section, joinSections } = require('./output');
const { activeIncomingDualRequest } = require('./social');

function createPlayer(userId, nickname, now, random) {
  const name = nickname?.trim() || userId;
  return {
    userId, name: Array.from(name).slice(0, 10).join(''),
    root: drawRoot(random), realm: 0, exp: 100, money: 0, hp: 100, mp: 50,
    equipment: { weapon: null, armor: null, technique: null, skill: null }, inventory: {},
    pendingDismantle: null,
    activity: null, breakthroughAt: null, breakthroughBonus: 0, pillBonus: 0,
    giftClaims: 0, giftAt: null, board: null,
    daily: { date: dayKey(now), refreshes: 0, pillUses: {}, sectTasks: 0, sectElixirClaimed: false, dualCultivations: 0 }, createdAt: now,
    attackBonus: 0, pillTotals: {}, bossPoints: 0, lastDuelAt: null,
    riftAdventure: null, adventure: null, adventureReadyAt: null, trainingAt: now,
    cultivationEventAt: null, storyThread: null,
    journey: [], journeySequence: 0,
    bank: null, estate: null,
    pets: { activeId: null, owned: {} },
    alchemy: { collectionLevel: 0, fireLevel: 0, exp: 0, records: {}, exam: { points: 0, current: null } },
    sectId: null, sectPosition: null, sectContribution: 0, attackPractice: 0,
    sectTask: null, lastSectTaskRefreshAt: null, lastStealAt: null, position: '新手村广场',
    romance: { favor: {}, completedSpecial: {}, task: null, completedDay: null, confessionDates: {}, partnerFairyId: null }
  };
}

function getGuidance(player, now) {
  if (!player) return null;
  const attributes = stats(player);
  const next = data.realms[player.realm + 1];
  const major = isMajorBreakthrough(player);
  const until = major && player.breakthroughAt !== null ? player.breakthroughAt + 60 * MINUTE : null;
  const cooldownUntil = until !== null && now < until ? until : null;
  const mode = player.activity?.kind === 'closing' ? 'closing' : player.activity ? 'busy' : 'passive';
  return {
    cultivation: {
      mode, expCap: expCap(player), hpCap: attributes.maxHp,
      expPerMinute: mode === 'busy' ? 0 : 30 * attributes.efficiency * trainingBoost(player)
    },
    newcomerGift: { claimed: player.giftClaims > 0, automaticOnJoin: true, firstGiftAmount: data.gifts[0].money },
    pets: petGuidance(player),
    breakthrough: next ? {
      nextRealm: next.name, requiredExp: next.exp, successRate: breakthroughRate(player), cooldownUntil,
      ready: player.exp >= next.exp && cooldownUntil === null && player.activity?.kind !== 'rift'
    } : null
  };
}

function progressionChoices(player, now, world = null) {
  if (!player) return [{ label: '踏入仙途', command: '我要修仙' }, { label: '修仙帮助', command: '修仙帮助' }];
  const choices = [];
  if (world && activeIncomingDualRequest(world, player.userId, now)) {
    choices.push({ label: '同意双修', command: '同意双修' }, { label: '拒绝双修', command: '拒绝双修' });
  }
  choices.push({ label: '状态', command: '我的状态' }, { label: '历练', command: '历练' });
  if (getGuidance(player, now).breakthrough?.ready) choices.push({ label: '突破', command: '突破' });
  choices.push({ label: '背包', command: '我的背包' }, { label: '灵宠', command: '灵宠' }, { label: '修仙帮助', command: '修仙帮助' });
  return choices;
}

function info(player, now, world = null) {
  const attributes = stats(player);
  const next = data.realms[player.realm + 1];
  const activity = player.activity;
  const encounter = player.adventure;
  const resume = encounter?.source === 'cultivation' ? '修炼事件' : '历练';
  const state = activity ? `${activity.label}（${activity.finishCommand}继续）`
    : encounter?.status === 'generating' ? `机缘将现（${resume}续接）`
      : encounter?.status === 'awaiting' ? `${encounter.scene?.title ?? '仙途遭遇'}，待你行动`
        : encounter?.status === 'judging' ? `此番行动尚未落定（${resume}续接）` : '自动修炼中';
  const partner = player.romance?.partnerFairyId
    ? fairies.find(fairy => fairy.id === player.romance.partnerFairyId) : null;
  const activePetId = player.pets?.activeId;
  const dualInvite = world ? activeIncomingDualRequest(world, player.userId, now) : null;
  const dualMinutes = dualInvite ? Math.max(1, Math.ceil((dualInvite.expiresAt - now) / MINUTE)) : 0;
  return joinSections(
    `${heading('🧙', `${player.name} · ${data.realms[player.realm].name}`)}\n灵根：${player.root.name}\n💰 灵石余额：${formatNumber(player.money)}${player.bank?.balance ? `（灵庄存款 ${formatNumber(player.bank.balance)}）` : ''}`,
    section('✨', '成长', [
      `修为 ${formatNumber(player.exp)}${next ? ` / ${formatNumber(next.exp)}` : '（最高境界）'}`,
      `战力 ${formatNumber(attributes.power)}`,
      `气血 ${formatNumber(player.hp)} / ${formatNumber(attributes.maxHp)} · 真元 ${formatNumber(player.mp)} / ${formatNumber(attributes.maxMp)}`
    ].join('\n')),
    ...(dualInvite ? [section('🤝', '双修邀请', `${dualInvite.fromName} 邀请你双修（约${dualMinutes}分钟后过期），发送“同意双修”或“拒绝双修”。`)] : []),
    ...(partner ? [`🌸 道侣：${partner.name}`] : []),
    ...(activePetId ? [`🦊 灵宠：${getPetSpecies(activePetId).name} · ${petProgress(player.pets.owned[activePetId].exp).level}级（出战）\n攻击 ${formatNumber(attributes.attack)} · 减伤 ${Math.round(attributes.defense * 10000) / 100}%`] : []),
    section('🧘', '当前状态', `${state}\n每分钟 ${formatNumber(Math.floor(30 * attributes.efficiency * trainingBoost(player)))} 修为`),
    section('➡️', '下一步', next && player.exp >= next.exp
      ? `突破 → ${next.name}（${probabilityText(player)}）`
      : '历练；查看背包或修仙帮助可展开进阶玩法。')
  );
}

function checkBreakthrough(player, now) {
  const next = data.realms[player.realm + 1];
  if (!next) throw new GameError('你已抵达天道之上，无须再突破。');
  if (player.exp < next.exp) throw new GameError(`修为不足，突破到${next.name}还需${next.exp - player.exp}修为。`);
  if (isMajorBreakthrough(player) && player.breakthroughAt !== null && now < player.breakthroughAt + 60 * MINUTE) {
    throw new GameError(`大境界突破冷却中，还需${remaining(player.breakthroughAt + 60 * MINUTE, now)}分钟；可先历练。`);
  }
  return next;
}

function probabilityText(player) {
  return `成功率${breakthroughRate(player)}%${isMajorBreakthrough(player) ? '，失败可能损修为；渡厄突破可用一枚渡厄丹保护' : '，无需答题或冷却'}`;
}

function settleTraining(player, now, useMoney = false) {
  const closing = player.activity?.kind === 'closing';
  player.trainingAt ??= closing ? player.activity.startedAt : now;
  if (player.activity && !closing) {
    player.trainingAt = now;
    return null;
  }
  if (closing) {
    player.trainingAt = Math.min(player.trainingAt, player.activity.startedAt);
    player.activity = null;
  }
  const rate = 30 * stats(player).efficiency * trainingBoost(player);
  const elapsed = Math.max(0, now - player.trainingAt);
  const base = Math.floor(elapsed / MINUTE * rate);
  if (base === 0) return null;
  const cost = useMoney ? Math.min(base, player.money) : 0;
  spend(player, cost);
  const oldHp = player.hp;
  const oldMp = player.mp;
  const gain = addExp(player, base + cost);
  const attributes = stats(player);
  const speed = data.realms[player.realm].speed;
  player.hp = Math.min(attributes.maxHp, player.hp + Math.floor((base + cost) * 20 * speed));
  player.mp = Math.min(attributes.maxMp, player.mp + Math.floor((base + cost) * 10 * speed));
  player.trainingAt += base / rate * MINUTE;
  const hpRecovered = player.hp - oldHp;
  const mpRecovered = player.mp - oldMp;
  if (gain === 0 && hpRecovered === 0 && mpRecovered === 0 && cost === 0) return null;
  recordJourney(player, 'closing', now, { minutes: Math.round(elapsed / MINUTE * 100) / 100,
    expGain: gain, hpRecovered, mpRecovered });
  return section('🧘', '修炼结算', `修为 +${formatNumber(gain)} · 气血 +${formatNumber(hpRecovered)} · 真元 +${formatNumber(mpRecovered)}${cost ? `\n消耗 ${formatNumber(cost)} 灵石` : ''}`);
}

function handleProgression(context) {
  const { text, userId, nickname, now, random, store, groupId } = context;
  let player = context.player;
  if (text === '我要修仙') {
    if (player) return info(player, now, context.world);
    player = context.player = createPlayer(userId, nickname, now, random);
    const gift = data.gifts[0];
    player.money += gift.money;
    for (const item of gift.items ?? []) addItem(player, String(item.id), item.count);
    player.giftClaims = 1;
    player.giftAt = now;
    return `${player.name}，仙途已开启！首份礼包已到账：${gift.money}灵石、藏宝图×3、悬赏令×3。\n已自动开始修炼。发送“历练”拿首次历练收益；“状态”看成长，“突破”提升境界。`;
  }
  if (!recognizesProgression(text)) return null;
  requirePlayer(player);

  if (text === '我的修仙信息' || text === '我的状态') return info(player, now, context.world);
  if (text === '我的突破概率') return probabilityText(player);

  if (text === '修仙签到') {
    const date = dayKey(now);
    if (player.signDate === date) throw new GameError('今日已经签到，明日北京时间00:00后再来。');
    const realmFactor = player.realm + 1;
    const money = realmFactor * integer(500, 1000, random);
    player.money += money;
    player.signDate = date;
    return `签到成功，按当前境界获得${money}灵石！当前灵石：${player.money}。`;
  }

  if (text === '新手礼包领取' || text === '领取新手礼包') {
    if (player.giftClaims >= data.gifts.length) throw new GameError('新手礼包已全部领取。');
    const wait = player.giftAt === null ? 0 : Math.floor((player.giftAt + 30 * player.giftClaims * MINUTE - now) / MINUTE);
    if (wait > 0) throw new GameError(`下一份新手礼包还需等待${wait}分钟。`);
    const gift = data.gifts[player.giftClaims];
    player.money += gift.money;
    for (const item of gift.items ?? []) addItem(player, String(item.id), item.count);
    player.giftClaims++;
    player.giftAt = now;
    const supplies = gift.items?.length ? '\n龙陵墓穴藏宝图×3、悬赏令×3已放入背包。' : '';
    return `领取第${player.giftClaims}份新手礼包，获得${gift.money}灵石。${supplies}${player.giftClaims < data.gifts.length ? '\n30分钟后可领取下一份。' : '\n新手礼包已全部领取。'}`;
  }

  if (text.startsWith('改名')) {
    const name = text.slice(2).trim();
    if (!name || Array.from(name).length > 10 || name === '伊小咪') throw new GameError('道号须为1～10个字符，且不能使用保留道号“伊小咪”。');
    player.name = name;
    return `您的道号已修改为：${name}。`;
  }

  if (text === '重入仙途') {
    spend(player, 200000);
    player.root = drawRoot(random);
    return `消耗200000灵石，重塑灵根：${player.root.name}（${player.root.type}，${player.root.speed}倍）。\n境界、修为和背包保持不变。`;
  }

  if (text === '闭关' || text === '出关' || text === '灵石出关') {
    const receipt = settleTraining(player, now, text === '灵石出关');
    return `${receipt ?? '当前没有新的修炼收益。'}\n已默认自动修炼，无须反复闭关、出关；发送“状态”或“突破”即可结算。`;
  }

  if (text === '取消突破' || text === '不用丹') return '普通突破已无需答题，没有等待中的突破；资源未消耗。';
  if (text === '用丹') return '要消耗一枚渡厄丹保护，请发送“渡厄突破”；普通突破发送“突破”。';


  if (text === '突破' || text === '直接突破' || text === '渡厄突破') {
    if (player.activity?.kind === 'rift') throw new GameError('正在深入秘境，发送“秘境查询”续接当前场景，或“秘境探索终止”退出。');
    const next = checkBreakthrough(player, now);
    const major = isMajorBreakthrough(player);
    const threshold = breakthroughRate(player);
    const protectedAttempt = text === '渡厄突破' && threshold < 100;
    if (protectedAttempt) removeItem(player, '1999');
    const success = threshold === 100 || random() < threshold / 100;
    const baseRate = data.realms[player.realm].rate;
    if (major) player.breakthroughAt = now;
    player.pillBonus = 0;
    let loss = 0;
    if (success) {
      player.realm++;
      player.breakthroughBonus = 0;
      const attributes = stats(player);
      player.hp = attributes.maxHp;
      player.mp = attributes.maxMp;
    } else {
      loss = protectedAttempt ? 0 : Math.floor(player.exp * integer(1, 10, random) / 100);
      player.exp -= loss;
      clampVitals(player);
      player.breakthroughBonus += Math.max(1, Math.floor(baseRate * 0.5));
    }
    recordJourney(player, 'breakthrough', now, { success, realm: player.realm, expLoss: loss,
      probability: threshold, protectedAttempt });
    return success
      ? `突破成功！已晋升${next.name}，修为${player.exp}，气血真元恢复。${major ? '\n下次大境界突破冷却60分钟，小境界不受影响。' : '\n小境界无需答题、没有冷却。'}\n下一步：历练或状态。`
      : `突破失败，${protectedAttempt ? '渡厄丹已消耗，修为无损失' : `修为-${loss}`}；当前修为${player.exp}。\n60分钟后可再突破，下次${probabilityText(player)}。`;
  }

  const all = store.list(groupId);
  const by = text === '灵石排行榜' ? 'money' : text === '战力排行榜' ? 'power' : 'realm';
  all.sort((a, b) => {
    const order = by === 'money' ? b.money - a.money : by === 'power' ? stats(b).power - stats(a).power : b.realm - a.realm || b.exp - a.exp;
    return order || a.userId.localeCompare(b.userId);
  });
  const title = by === 'money' ? '灵石排行榜' : by === 'power' ? '战力排行榜' : '修仙排行榜';
  return `${title}（本群）\n${all.slice(0, 10).map((entry, i) => `${i + 1}. ${entry.name} · ${data.realms[entry.realm].name} · ${by === 'money' ? `${entry.money}灵石` : by === 'power' ? `${stats(entry).power}战力` : `${entry.exp}修为`}`).join('\n')}`;
}

module.exports = { handleProgression, info, settleTraining, getGuidance, progressionChoices };
