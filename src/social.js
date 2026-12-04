'use strict';

const { randomUUID } = require('node:crypto');
const {
  GameError, MINUTE, addExp, addItem, clampVitals, findItem, integer,
  positiveInteger, refreshDaily, removeItem, requireHealthy, requirePlayer,
  safeAdd, safeMultiply, spend
} = require('./rules');
const { playerFighter, fight } = require('./combat');
const { recognizesSocial } = require('./input');

const STEAL_PENALTY = 100_000;
const STEAL_COOLDOWN = 10 * MINUTE;
const DUAL_REQUEST_TTL = 10 * MINUTE;
const POSITION_EXP_CAPS = [20_000_000, 10_000_000, 7_000_000, 5_000_000, 3_000_000];
const FORBIDDEN_GIFTS = new Set(['pill', 'furnace', 'supply']);

function activeIncomingDualRequest(world, userId, now) {
  const request = world?.dualRequests?.[userId];
  if (!request || now >= request.expiresAt) return null;
  return request;
}

function activeOutgoingDualRequests(world, userId, now) {
  const requests = world?.dualRequests ?? {};
  return Object.values(requests).filter(request => request && request.fromId === userId && now < request.expiresAt);
}

function pruneDualRequests(world, now) {
  world.dualRequests ??= {};
  for (const [targetId, request] of Object.entries(world.dualRequests)) {
    if (!request || now >= request.expiresAt) delete world.dualRequests[targetId];
  }
}

function targetPlayer(ctx, action) {
  if (!ctx.targetId) throw new GameError(`${action}需要明确指定一位本群修士（可@对方或附道号）。`);
  if (ctx.targetId === ctx.userId) throw new GameError(`不能对自己${action}。`);
  const target = ctx.store.get(ctx.groupId, ctx.targetId);
  if (!target) throw new GameError('目标尚未在本群踏入仙途。');
  return target;
}

function gift(ctx) {
  const target = targetPlayer(ctx, '赠送');
  const match = ctx.text.match(/^赠送\s+(?:@\S+\s+|(\S+)\s+)?(\S+)\s+(\d+)$/u);
  const direct = ctx.text.match(/^赠送\s+(?:@\S+\s+)?(\S+)\s+(\d+)$/u);
  const directMatch = direct && (() => { try { findItem(direct[1]); return direct; } catch { return null; } })();
  const picked = directMatch ?? (match ? [match[0], match[2], match[3]] : null);
  if (!picked) throw new GameError('格式：赠送 @对象 物品名/ID 正整数数量。');
  const item = findItem(picked[1]);
  const count = positiveInteger(picked[2]);
  if (FORBIDDEN_GIFTS.has(item.kind)) throw new GameError(`${item.name}属于不可赠送的特殊物品；可通过坊市交易普通丹药。`);
  if ((ctx.player.inventory[item.id] ?? 0) < count) throw new GameError(`背包中的${item.name}不足，需要${count}件。`);
  const equipped = (item.kind === 'weapon' || item.kind === 'armor') && ctx.player.equipment[item.kind] === item.id;
  if (equipped && ctx.player.inventory[item.id] - count < 1) throw new GameError('正在装备的物品须保留1件，或先卸下。');
  const fee = safeMultiply(500, count, '寄送费用');
  spend(ctx.player, fee);
  addItem(target, item.id, count);
  removeItem(ctx.player, item.id, count);
  ctx.store.save(ctx.groupId, target);
  return `向${target.name}赠送${item.name}×${count}，支付驿站费${fee}灵石。`;
}

function steal(ctx) {
  const target = targetPlayer(ctx, '偷灵石');
  const readyAt = (ctx.player.lastStealAt ?? 0) + STEAL_COOLDOWN;
  if (ctx.now < readyAt) throw new GameError(`偷灵石冷却中，还需${Math.ceil((readyAt - ctx.now) / MINUTE)}分钟。`);
  if (ctx.player.money < STEAL_PENALTY) throw new GameError(`至少准备${STEAL_PENALTY}灵石赔款，盗门才肯出手。`);
  ctx.player.lastStealAt = ctx.now;
  if (integer(0, 100, ctx.random) <= 50) {
    const percent = integer(1, 20, ctx.random);
    const amount = Math.floor(target.money * percent / 100);
    target.money -= amount;
    ctx.player.money = safeAdd(ctx.player.money, amount, '灵石');
    ctx.store.save(ctx.groupId, target);
    return `盗门得手，从${target.name}处偷得${amount}灵石（其钱包的${percent}%）。`;
  }
  spend(ctx.player, STEAL_PENALTY);
  target.money = safeAdd(target.money, STEAL_PENALTY, '目标灵石');
  ctx.store.save(ctx.groupId, target);
  return `偷窃失手，向${target.name}赔偿${STEAL_PENALTY}灵石。`;
}

function robbery(ctx) {
  const target = targetPlayer(ctx, '打劫');
  requireHealthy(ctx.player);
  requireHealthy(target);
  const result = fight(playerFighter(ctx.player), playerFighter(target), ctx.random);
  ctx.player.hp = Math.max(1, result.attacker.hp);
  ctx.player.mp = Math.max(0, result.attacker.mp);
  target.hp = Math.max(1, result.defender.hp);
  target.mp = Math.max(0, result.defender.mp);
  let settlement = '战至力竭仍未分胜负，没有资产与修为转移。';
  if (result.winner === 'attacker') {
    const money = Math.floor(target.money * 0.1);
    target.money -= money;
    ctx.player.money = safeAdd(ctx.player.money, money, '灵石');
    const requested = Math.floor(target.exp * 0.005);
    const gain = addExp(ctx.player, requested);
    const loss = Math.min(target.exp - 1, Math.floor(requested / 2));
    target.exp -= loss;
    settlement = `${ctx.player.name}获胜，夺得${money}灵石、增加${gain}修为；${target.name}损失${loss}修为。`;
  } else if (result.winner === 'defender') {
    const money = Math.floor(ctx.player.money * 0.1);
    ctx.player.money -= money;
    target.money = safeAdd(target.money, money, '目标灵石');
    const loss = Math.min(ctx.player.exp - 1, Math.floor(ctx.player.exp * 0.005));
    ctx.player.exp -= loss;
    const gain = addExp(target, Math.floor(loss / 2));
    settlement = `${target.name}反杀，夺得${money}灵石、增加${gain}修为；${ctx.player.name}损失${loss}修为。`;
  }
  clampVitals(ctx.player);
  clampVitals(target);
  ctx.store.save(ctx.groupId, target);
  return `打劫：${ctx.player.name}先手对阵${target.name}\n${result.report}\n${settlement}`;
}

function settleDualCultivation(ctx, initiator, partner) {
  refreshDaily(initiator, ctx.now);
  refreshDaily(partner, ctx.now);
  if (initiator.daily.dualCultivations >= 3) throw new GameError(`${initiator.name}今日双修次数已达3次。`);
  if (partner.daily.dualCultivations >= 3) throw new GameError(`${partner.name}今日双修次数已达3次。`);
  const base = Math.floor((initiator.exp + partner.exp) * 0.0055);
  const initiatorCap = POSITION_EXP_CAPS[initiator.sectPosition ?? 4];
  const partnerCap = POSITION_EXP_CAPS[partner.sectPosition ?? 4];
  const initiatorGain = addExp(initiator, Math.min(base, initiatorCap));
  const partnerGain = addExp(partner, Math.min(base, partnerCap));
  initiator.daily.dualCultivations++;
  partner.daily.dualCultivations++;
  const lucky = new Set([10, 13, 14, 52, 66]).has(integer(1, 100, ctx.random));
  if (lucky) {
    initiator.breakthroughBonus = safeAdd(initiator.breakthroughBonus, 2, '突破增益');
    partner.breakthroughBonus = safeAdd(partner.breakthroughBonus, 2, '目标突破增益');
  }
  const other = initiator.userId === ctx.userId ? partner : initiator;
  ctx.store.save(ctx.groupId, other);
  ctx.choices = [{ label: '状态', command: '我的状态' }, { label: '双修次数', command: '我的双修次数' }];
  return `${initiator.name}与${partner.name}双修共参大道，各获修为${initiatorGain}/${partnerGain}。${lucky ? '双方各增加2个百分点永久突破积累。' : ''}今日双方已用次数${initiator.daily.dualCultivations}/3、${partner.daily.dualCultivations}/3。`;
}

function dualCultivation(ctx) {
  const target = targetPlayer(ctx, '双修');
  refreshDaily(target, ctx.now);
  if (ctx.player.daily.dualCultivations >= 3) throw new GameError('你今日双修次数已达3次。');
  if (target.daily.dualCultivations >= 3) throw new GameError('对方今日双修次数已达3次。');
  const reverse = activeIncomingDualRequest(ctx.world, ctx.userId, ctx.now);
  if (reverse && reverse.fromId === target.userId) {
    pruneDualRequests(ctx.world, ctx.now);
    delete ctx.world.dualRequests[ctx.userId];
    return settleDualCultivation(ctx, target, ctx.player);
  }
  pruneDualRequests(ctx.world, ctx.now);
  ctx.world.dualRequests[target.userId] = {
    id: randomUUID(),
    fromId: ctx.userId,
    fromName: ctx.player.name,
    targetId: target.userId,
    targetName: target.name,
    createdAt: ctx.now,
    expiresAt: ctx.now + DUAL_REQUEST_TTL
  };
  ctx.choices = [
    { label: '取消双修', command: '取消双修' },
    { label: '双修请求', command: '双修请求' },
    { label: '双修次数', command: '我的双修次数' }
  ];
  return `已向${target.name}发出双修邀请（10分钟内有效，双方尚未结算修为或消耗次数）。\n请${target.name}发送“同意双修”确认，或发送“拒绝双修”婉拒（也可发送“双修请求”或“状态”点按钮回应）。`;
}

function acceptDual(ctx) {
  const request = activeIncomingDualRequest(ctx.world, ctx.userId, ctx.now);
  if (!request) throw new GameError('当前没有待回应的双修邀请；请等道友发起邀请后在10分钟内发送“同意双修”。');
  const arg = ctx.text.slice('同意双修'.length).trim().replace(/^@/u, '');
  if (arg && arg !== request.fromId && arg !== request.fromName && request.fromId.slice(-8) !== arg) {
    throw new GameError(`当前待回应的双修邀请来自${request.fromName}，若要接受请直接发送“同意双修”。`);
  }
  const initiator = ctx.store.get(ctx.groupId, request.fromId);
  if (!initiator) {
    pruneDualRequests(ctx.world, ctx.now);
    delete ctx.world.dualRequests[ctx.userId];
    throw new GameError('发起双修的道友存档已不存在，邀请已清除。');
  }
  const message = settleDualCultivation(ctx, initiator, ctx.player);
  pruneDualRequests(ctx.world, ctx.now);
  delete ctx.world.dualRequests[ctx.userId];
  return message;
}

function rejectDual(ctx) {
  const request = activeIncomingDualRequest(ctx.world, ctx.userId, ctx.now);
  if (!request) throw new GameError('当前没有待回应的双修邀请。');
  pruneDualRequests(ctx.world, ctx.now);
  delete ctx.world.dualRequests[ctx.userId];
  ctx.choices = [{ label: '双修次数', command: '我的双修次数' }, { label: '状态', command: '我的状态' }];
  return `已拒绝${request.fromName}的双修邀请，未消耗双方次数。`;
}

function cancelDual(ctx) {
  const outgoing = activeOutgoingDualRequests(ctx.world, ctx.userId, ctx.now);
  if (!outgoing.length) throw new GameError('你当前没有待对方回应的双修邀请。');
  pruneDualRequests(ctx.world, ctx.now);
  const names = [];
  for (const request of outgoing) {
    names.push(request.targetName);
    delete ctx.world.dualRequests[request.targetId];
  }
  ctx.choices = [{ label: '双修', command: '双修' }, { label: '状态', command: '我的状态' }];
  return `已取消向${names.join('、')}发出的双修邀请。`;
}

function dualStatus(ctx) {
  const incoming = activeIncomingDualRequest(ctx.world, ctx.userId, ctx.now);
  const outgoing = activeOutgoingDualRequests(ctx.world, ctx.userId, ctx.now);
  const lines = [`今日剩余双修次数：${Math.max(0, 3 - ctx.player.daily.dualCultivations)}次（已用${ctx.player.daily.dualCultivations}/3）。`];
  ctx.choices = [];
  if (incoming) {
    const minutes = Math.max(1, Math.ceil((incoming.expiresAt - ctx.now) / MINUTE));
    lines.push(`待你回应：${incoming.fromName}邀请你双修（约${minutes}分钟后过期），发送“同意双修”或“拒绝双修”。`);
    ctx.choices.push({ label: '同意双修', command: '同意双修' }, { label: '拒绝双修', command: '拒绝双修' });
  }
  if (outgoing.length) {
    lines.push(`已发出邀请：${outgoing.map(request => `${request.targetName}（约${Math.max(1, Math.ceil((request.expiresAt - ctx.now) / MINUTE))}分钟后过期）`).join('、')}。`);
    ctx.choices.push({ label: '取消双修', command: '取消双修' });
  }
  if (!incoming && !outgoing.length && ctx.text === '双修请求') {
    lines.push('当前没有待处理的双修邀请；发送“双修 @对象”或“双修”选择本群道友发起邀请。');
  }
  ctx.choices.push({ label: '发起双修', command: '双修' }, { label: '状态', command: '我的状态' });
  return lines.join('\n');
}

function handleSocial(ctx) {
  if (!recognizesSocial(ctx.text)) return null;
  requirePlayer(ctx.player);
  if (ctx.text === '我的双修次数' || ctx.text === '双修请求') return dualStatus(ctx);
  if (ctx.text.startsWith('同意双修')) return acceptDual(ctx);
  if (ctx.text.startsWith('拒绝双修')) return rejectDual(ctx);
  if (ctx.text === '取消双修') return cancelDual(ctx);
  if (ctx.text.startsWith('赠送')) return gift(ctx);
  if (ctx.text.startsWith('偷灵石')) return steal(ctx);
  if (ctx.text.startsWith('打劫')) return robbery(ctx);
  return dualCultivation(ctx);
}

module.exports = { handleSocial, activeIncomingDualRequest, DUAL_REQUEST_TTL };
