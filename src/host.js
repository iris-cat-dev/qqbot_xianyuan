'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { findItem, positiveInteger } = require('./rules');
const { parsePositionToken, POSITIONS } = require('./sect');

const PROTOCOL_VERSION = 'qqbot-host-game-v6';
const PROTOCOL_PROMPT = readFileSync(join(__dirname, 'host-protocol.txt'), 'utf8');
const DISMANTLE_RULES = readFileSync(join(__dirname, 'host-dismantle-rules.txt'), 'utf8');
const DRAWING_RULES = readFileSync(join(__dirname, 'host-drawing-rules.txt'), 'utf8');
const REVIEW_RULES = readFileSync(join(__dirname, 'host-review-rules.txt'), 'utf8');
const TARGET_COMMAND = /^(打劫|切磋|赠送|送灵石|偷灵石|双修|宗门职位变更|踢出宗门|宗主传位)(?=\s|@|<@|$)/u;

function normalizeCommand(text) {
  return text.trim().replace(/^[/／]\s*/u, '')
    .replace(/^抢劫(?=\s|@|<@|$)/u, '打劫')
    .replace(/^(?:宗门职务变更|宗门任职)(?=\s|@|<@|$)/u, '宗门职位变更')
    .replace(/<@!?([^<>\s]+)>/gu, '@$1')
    .replace(/^(打劫|切磋|赠送|送灵石|偷灵石|双修|宗门职位变更|踢出宗门|宗主传位)(?=@)/u, '$1 ');
}

function visibleName(player) {
  const raw = (player?.name ?? '').trim();
  return raw.replace(/[\s\u3164\u200B-\u200D\uFEFF\u00A0]/gu, '') ? raw : '';
}

function displayName(player) {
  return visibleName(player) || '无名修士';
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

function hasBoundedToken(text, token) {
  if (!text || !token) return false;
  return new RegExp(`(?:^|[\\s@<（(【\\[,，。！？!?:：])${escapeRegExp(token)}(?=$|[\\s>）)】\\],，。！？!?:：])`, 'iu').test(text);
}

function textMentionsPlayer(text, player) {
  if (!text || !player) return false;
  const lower = text.toLowerCase();
  if (player.userId.length >= 8 ? lower.includes(player.userId.toLowerCase()) : hasBoundedToken(text, player.userId)) return true;
  if (player.userId.length >= 8 && lower.includes(player.userId.slice(-8).toLowerCase())) return true;
  const name = visibleName(player);
  if (!name) return false;
  return Array.from(name).length >= 2 ? lower.includes(name.toLowerCase()) : hasBoundedToken(text, name);
}

function matchCandidateToken(rawToken, players) {
  const token = rawToken.trim().replace(/^<@!?([^<>\s]+)>$/u, '$1').replace(/^@/u, '').trim();
  if (!token) return [];
  const lower = token.toLowerCase();
  const byId = players.filter(player => player.userId === token);
  if (byId.length) return byId;
  if (/^[A-Za-z0-9_-]{8}$/u.test(token)) {
    const byTail = players.filter(player => player.userId.length >= 8 && player.userId.slice(-8).toLowerCase() === lower);
    if (byTail.length) return byTail;
  }
  const exactName = players.filter(player => visibleName(player) === token);
  if (exactName.length) return exactName;
  return players.filter(player => {
    const name = visibleName(player);
    return name && name.toLowerCase() === lower;
  });
}

function choiceTargetIds(choices) {
  const targets = new Set();
  for (const choice of choices) {
    for (const match of choice.command.matchAll(/<@!?([^<>\s]+)>|(?:^|\s)@([^<>\s]+)/gu)) {
      const id = match[1] ?? match[2];
      if (id !== 'all') targets.add(id);
    }
  }
  return [...targets];
}

function sceneToken(groupId, userId, scene) {
  return JSON.stringify([groupId, userId, scene.kind, scene.adventureId,
    scene.sceneId, scene.title, scene.description, scene.kind === 'rift' ? scene.round : scene.revision]);
}

function decorateReview(request) {
  const generating = request.kind === 'adventure' && request.phase === 'scene';
  const cultivation = request.kind === 'adventure' && request.source === 'cultivation';
  const pendingStatus = generating ? '这段修行尚未展开，本轮尚未结算' : '这段历程暂未续上，本轮尚未结算';
  const recovery = request.kind === 'rift'
    ? '此次入境次数已消耗，不会返还。重发当前行动或发送“深入探索”续上。'
    : cultivation ? '发送“修炼事件”续上，或发送“继续修炼”放下这段异象；修行照常继续。'
      : '外出间隔不会重置。重发当前行动或发送“历练”续上。';
  return {
    kind: request.kind, requestId: request.requestId, revision: request.revision,
    system: `${request.system}\n\n${REVIEW_RULES}`,
    prompt: request.prompt, schema: request.schema,
    label: request.kind === 'adventure' ? (generating ? '修仙场景生成' : '修仙行动推演') : '秘境行动判定',
    announce: generating,
    failureMessage: `${pendingStatus}，未扣本轮修为、灵石或气血。${recovery}`,
  };
}

function decorateResult(result, event) {
  const { sceneImage, reviewRequest, ...view } = result;
  if (reviewRequest) view.reviewRequest = decorateReview(reviewRequest);
  if (sceneImage) {
    const { sceneId, title, description } = sceneImage;
    view.sceneImage = {
      sceneId, title, description, token: sceneToken(event.groupId, event.userId, sceneImage),
      image: { system: DRAWING_RULES, prompt: `${JSON.stringify({ title, description })}\n\n${DRAWING_RULES}`, width: 512, height: 512 },
      progressMessage: '远景正在显现，题面稍后展开。',
    };
  }
  return view;
}

function gameContext(game, event, results = []) {
  const player = game.getPlayer(event.groupId, event.userId);
  const guidance = game.getGuidance?.(event.groupId, event.userId);
  const adventure = player?.adventure;
  const adventureCommand = adventure?.source === 'cultivation' ? '修炼事件' : '历练';
  const adventureCancel = adventure?.source === 'cultivation' ? '继续修炼' : '取消历练';
  const visibleOptions = adventure?.scene?.choices
    ? adventure.scene.choices.map((label, index) => ({ id: String(index + 1), label }))
    : adventure?.options.map(({ id, label }) => ({ id, label })) ?? [];
  const visibleAdventure = adventure ? {
    id: adventure.id, revision: adventure.revision, source: adventure.source,
    cultivationKind: adventure.cultivationKind, status: adventure.status, scene: adventure.scene,
    story: adventure.story, storyVisits: adventure.storyVisits, storyBeats: adventure.storyBeats,
    options: visibleOptions, promptMessage: adventure.promptMessage, lastMessage: adventure.lastMessage,
    pendingAction: adventure.pendingAction, selectedOption: adventure.selectedOption,
    resultMessage: adventure.resultMessage, itemGains: adventure.itemGains,
  } : null;
  const rift = player?.riftAdventure;
  const activeRift = player?.activity?.kind === 'rift' && rift && ['awaiting', 'judging'].includes(rift.status) ? rift : null;
  const pendingAnswer = adventure && (adventure.status === 'awaiting' || (adventure.status === 'judging' && adventure.pendingAction))
    ? { kind: 'adventure', source: adventure.source, cultivationKind: adventure.cultivationKind,
      status: adventure.status, scene: adventure.scene, options: visibleOptions,
      prompt: adventure.promptMessage, pendingAction: adventure.pendingAction }
    : activeRift ? { kind: 'rift', status: activeRift.status, question: activeRift.scene.description,
      prompt: activeRift.promptMessage, pendingAction: activeRift.pendingAction,
      options: activeRift.status === 'awaiting' ? activeRift.scene.choices?.map((label, index) => ({ id: String(index + 1), label })) ?? [] : [],
      previousAnswers: activeRift.history.map(entry => entry.action) } : null;
  const waitingModel = adventure && ['generating', 'judging'].includes(adventure.status)
    ? { kind: 'adventure', source: adventure.source, cultivationKind: adventure.cultivationKind,
      status: adventure.status, phase: adventure.status === 'generating' ? 'scene' : 'action', retryCommand: adventureCommand }
    : activeRift?.status === 'judging' ? { kind: 'rift', status: activeRift.status, phase: 'action', retryCommand: '深入探索' } : null;
  const recentResults = [
    ...results.map(result => ({ kind: 'host_result', handled: result.handled, message: result.message, error: result.error ?? null })),
    ...(adventure?.receipts.slice(-3).map(receipt => ({ kind: 'adventure', revision: receipt.revision, message: receipt.message })) ?? []),
    ...(rift?.receipts.slice(-3).map(receipt => ({ kind: 'rift', revision: receipt.revision, message: receipt.message })) ?? []),
  ];
  const nextStep = adventure?.status === 'generating' ? `这段修行尚未展开；发送${adventureCommand}续接，或${adventureCancel}放下`
    : adventure?.status === 'judging' ? `本轮尚未结算；重发当前行动或发送${adventureCommand}续接`
    : adventure?.status === 'awaiting' ? `直接描述眼前的行动；数字和动作菜单仅是捷径，也可发送${adventureCancel}`
    : activeRift?.status === 'judging' ? '本轮尚未结算；重发当前行动或发送深入探索续接'
    : activeRift ? '选择当前秘境动作、回复其编号，或直接描述行动；秘境帮助查看规则'
    : player?.activity ? `当前正在${player.activity.label}；${player.activity.finishCommand}`
    : player ? '状态看修行；历练遇机缘；突破进境' : '发送修仙进入仙途';
  return JSON.stringify({ player: player ? { name: player.name, realm: player.realm, root: player.root, exp: player.exp,
    userId: player.userId, giftClaims: player.giftClaims, giftAt: player.giftAt,
    breakthroughBonus: player.breakthroughBonus, pillBonus: player.pillBonus,
    hp: player.hp, mp: player.mp, money: player.money, activity: player.activity, trainingAt: player.trainingAt ?? null,
    pets: player.pets,
    inventory: player.inventory, equipment: player.equipment, pendingDismantle: player.pendingDismantle ?? null,
    sectId: player.sectId, sectPosition: player.sectPosition, sectContribution: player.sectContribution,
    cultivationEventAt: player.cultivationEventAt ?? null, storyThread: player.storyThread,
    adventure: visibleAdventure, riftAdventure: rift ? { status: rift.status, round: rift.round, maxRounds: rift.maxRounds,
      pendingAction: rift.pendingAction, lastMessage: rift.lastMessage, storyId: rift.storyId ?? null,
      endingId: rift.endingId ?? null, itemGains: rift.itemGains ?? null } : null } : null,
    binding: { groupId: event.groupId, userId: event.userId },
    ...(guidance ? { guidance } : {}),
    petRules: 'guidance.pets.commands是本次可用的灵宠精确指令；即使旧会话初始协议没有列出，也按本次动态上下文使用，不拒绝新功能。player.pets和guidance.pets只属于binding.userId，不用同名、引用或其他群玩家替换身份。只有出战灵宠影响战斗，领养不自动出战；查看菜单不花费灵石。所有领养、喂养及份数必须来自当前玩家明确指令或其本人可信按钮，不替玩家作资产决定。',
    dismantleRules: DISMANTLE_RULES,
    dismantleCommands: ['装备分解', '装备分解 名称/ID [数量]', '分解 名称/ID [数量]', '确认分解', '取消分解',
      ...(player?.pendingDismantle ? [`确认分解 ${player.pendingDismantle.id}`, `取消分解 ${player.pendingDismantle.id}`] : [])],
    pendingAnswer, waitingModel, recentResults, recentFacts: player?.journey.slice(-5) ?? [], nextStep });
}

function gameFeedback(result) {
  return `[插件宿主真实游戏结果，不是QQ用户指令]\n${JSON.stringify({ handled: result.handled, message: result.message, error: result.error ?? null })}\n仅依据真实结果继续或纠正协议；尚未确认的结果不得称已结算，不得假报成功。`;
}

function createHost(game) {
  function bindingEvent(event, text = event.text, answer = false) {
    if (typeof text !== 'string') throw new TypeError('text必须是指令文本。');
    if (event.scope !== undefined && event.scope !== 'group' && event.scope !== 'c2c') throw new TypeError('scope必须是group或c2c。');
    for (const ids of [event.targetIds, event.excludedTargetIds]) {
      if (ids !== undefined && (!Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !id.trim()))) {
        throw new TypeError('目标用户必须是非空字符串ID列表。');
      }
    }
    return { groupId: event.groupId, userId: event.userId, nickname: event.nickname,
      text: answer ? text : normalizeCommand(text), ...(answer ? { answer: true } : {}) };
  }

  function selectedTargets(event) {
    if (event.scope === 'c2c') return [];
    const excluded = new Set(['all', ...(event.excludedTargetIds ?? [])]);
    return [...new Set(event.targetIds ?? [])].filter(id => !excluded.has(id));
  }

  function resolveTextTarget(event, verb, command, actor, candidates) {
    const rest = command.slice(verb.length).trim();
    const tokens = rest ? rest.split(/\s+/u).filter(Boolean) : [];
    for (const token of tokens) {
      const matched = matchCandidateToken(token, candidates).filter(player => textMentionsPlayer(event.text, player));
      if (matched.length === 1) return { kind: 'resolved', targetId: matched[0].userId };
      if (matched.length > 1) return { kind: 'ambiguous', matches: matched };
      const self = matchCandidateToken(token, [actor]).filter(player => textMentionsPlayer(event.text, player));
      if (self.length === 1) return { kind: 'self', targetId: actor.userId };
    }
    const mentioned = candidates.filter(player => textMentionsPlayer(event.text, player));
    if (mentioned.length === 1) return { kind: 'resolved', targetId: mentioned[0].userId };
    if (mentioned.length > 1) return { kind: 'ambiguous', matches: mentioned };
    return { kind: 'none' };
  }

  function resolveTargetOrMenu(event, command) {
    const verbMatch = TARGET_COMMAND.exec(command);
    if (!verbMatch) return null;
    const verb = verbMatch[1];
    const targets = selectedTargets(event);
    if (targets.length === 1) return { targetId: targets[0] };
    if (targets.length > 1) {
      if (verb !== '打劫' || event.scope === 'c2c' || !game.getPlayer(event.groupId, event.userId)) {
        return { menu: { handled: true, message: '此次动作尚未执行，请明确@一位本群修士。' } };
      }
    }
    if (event.scope === 'c2c') return null;
    const actor = game.getPlayer(event.groupId, event.userId);
    if (!actor) return null;
    const excluded = new Set([event.userId, ...(event.excludedTargetIds ?? [])]);
    let candidates = game.getPlayers(event.groupId).filter(player => !excluded.has(player.userId));
    if (verb === '宗门职位变更' || verb === '踢出宗门') {
      if (actor.sectId === null || actor.sectPosition > 1) return null;
      candidates = candidates.filter(player => player.sectId === actor.sectId && player.sectPosition > actor.sectPosition);
    } else if (verb === '宗主传位') {
      if (actor.sectId === null || actor.sectPosition !== 0) return null;
      candidates = candidates.filter(player => player.sectId === actor.sectId);
    }
    const resolved = targets.length === 0 ? resolveTextTarget(event, verb, command, actor, candidates) : { kind: 'none' };
    if (resolved.kind === 'resolved' || resolved.kind === 'self') return { targetId: resolved.targetId };
    const list = resolved.kind === 'ambiguous' ? resolved.matches : candidates;
    if (!list.length) {
      if (verb === '宗门职位变更' || verb === '踢出宗门' || verb === '宗主传位') {
        return { menu: { handled: true, message: '本宗暂无可操作的其他成员（可发送“宗门成员查询”确认）。' } };
      }
      return { menu: { handled: true, message: `本群暂无其他已踏入仙途的修士。请让对方先发送“我要修仙”，再发起${verb}。` } };
    }
    const ambiguousHint = resolved.kind === 'ambiguous' ? '找到多位同名道友，请按身份尾号选择目标：\n' : '';
    if (verb === '宗门职位变更') {
      const rank = parsePositionToken(command);
      const choices = list.map((player, index) => ({
        label: `${index + 1}. ${displayName(player)}`,
        command: rank !== null ? `宗门职位变更 <@${player.userId}> ${rank}` : `宗门职位变更 <@${player.userId}>`,
      }));
      const entries = list.map((player, index) => `${choices[index].label}（${POSITIONS[player.sectPosition]} · 尾号 ${player.userId.slice(-8)}）`);
      return {
        menu: {
          handled: true,
          message: `${ambiguousHint}请选择要${rank !== null ? `变更为「${POSITIONS[rank]}」` : '变更职位'}的宗门成员：\n${entries.join('\n')}\n也可直接发送“宗门职位变更 道号 内门/亲传/长老/外门”。`,
          choices,
        },
      };
    }
    if (verb === '送灵石') {
      const amountText = command.slice('送灵石'.length).trim().match(/(?:^|[^\d.+-])(\d+)$/u)?.[1];
      let amount = null;
      if (amountText) {
        try { amount = positiveInteger(amountText, '数量'); } catch { return null; }
      }
      if (!amount) {
        return { menu: { handled: true, message: '送灵石需指明金额，请发送“送灵石 道号 数量”或“送灵石 数量”（再选目标修士）。' } };
      }
      const choices = list.map((player, index) => ({
        label: `${index + 1}. ${displayName(player)}`,
        command: `送灵石 <@${player.userId}> ${amount}`,
      }));
      const entries = list.map((player, index) => `${choices[index].label}（身份尾号 ${player.userId.slice(-8)}）`);
      return {
        menu: {
          handled: true,
          message: `${ambiguousHint}此次送灵石（${amount}灵石）尚未执行，请选择一位本群修士：\n${entries.join('\n')}`,
          choices,
        },
      };
    }
    if (verb === '赠送') {
      const parts = command.slice('赠送'.length).trim().split(/\s+/u).filter(Boolean);
      let item = null;
      let count = null;
      if (parts.length >= 2) {
        try {
          item = findItem(parts[parts.length - 2]);
          count = positiveInteger(parts[parts.length - 1], '数量');
        } catch {
          item = null;
          count = null;
        }
      }
      if (!item || !count) {
        return { menu: { handled: true, message: '格式：赠送 道号/@对象 物品名/ID 数量（或发送“赠送 物品名 数量”再选择目标修士）。' } };
      }
      const choices = list.map((player, index) => ({
        label: `${index + 1}. ${displayName(player)}`,
        command: `赠送 <@${player.userId}> ${item.id} ${count}`,
      }));
      const entries = list.map((player, index) => `${choices[index].label}（身份尾号 ${player.userId.slice(-8)}）`);
      return {
        menu: {
          handled: true,
          message: `${ambiguousHint}此次赠送（${item.name}×${count}）尚未执行，请选择一位本群修士：\n${entries.join('\n')}`,
          choices,
        },
      };
    }
    const choices = list.map((player, index) => ({
      label: `${index + 1}. ${displayName(player)}`,
      command: `${verb} <@${player.userId}>`,
    }));
    const entries = list.map((player, index) => `${choices[index].label}（身份尾号 ${player.userId.slice(-8)}）`);
    return {
      menu: {
        handled: true,
        message: `${ambiguousHint}此次${verb}尚未执行，请选择一位本群修士：\n${entries.join('\n')}`,
        choices,
      },
    };
  }

  async function handle(event, input, parsed) {
    const resolved = resolveTargetOrMenu(event, parsed.text);
    if (resolved?.menu) return resolved.menu;
    const targetId = resolved?.targetId;
    return decorateResult(await game.handleMessage({ ...input, text: parsed.text, ...(targetId ? { targetId } : {}) }), event);
  }

  const host = {
    protocol: Object.freeze({ version: PROTOCOL_VERSION, prompt: PROTOCOL_PROMPT }),
    parseInput(event) {
      const parsed = game.parseInput(bindingEvent(event));
      return parsed ? { text: parsed.text } : null;
    },
    async handleMessage(event) {
      const input = bindingEvent(event);
      const parsed = game.parseInput(input);
      if (!parsed) return { handled: false, message: '' };
      return handle(event, input, parsed);
    },
    async executeAction(event, action) {
      if (action.type !== 'game_action' && action.type !== 'game_answer') throw new TypeError('游戏动作类型无效。');
      const input = bindingEvent(event, action.type === 'game_action' ? action.command : action.answer, action.type === 'game_answer');
      const parsed = game.parseInput(input);
      if (!parsed) return { handled: false, message: action.type === 'game_answer'
        ? '眼下没有可续接的修仙场景，请先发送“历练”。' : '这次动作尚未执行，请重新说明你想做什么。' };
      if (parsed.text.startsWith('确认分解')) {
        const original = /^确认分解(?:\s+(\S+))?$/u.exec(host.parseInput(event)?.text ?? '');
        const confirmation = /^确认分解(?:\s+(\S+))?$/u.exec(parsed.text);
        const pendingId = game.getPlayer(event.groupId, event.userId)?.pendingDismantle?.id;
        if (!original || !confirmation || (action.type === 'game_action' && action.continue === true)
          || (original[1] ? confirmation[1] !== original[1] : confirmation[1] !== undefined && confirmation[1] !== pendingId)) {
          return { handled: false, message: '分解尚未确认，装备未销毁。请由本人另发“确认分解”或点击当前预览的确认按钮。' };
        }
      }
      return handle(event, input, parsed);
    },
    context(event, results = []) {
      bindingEvent(event);
      return gameContext(game, event, results);
    },
    feedback: gameFeedback,
    resolveReview(event) {
      return decorateResult(game.resolveReview(event), event);
    },
    getChoiceState(groupId, userId, choices = []) {
      return game.getChoiceState(groupId, userId, choiceTargetIds(choices));
    },
    getSceneState(groupId, userId, scene) {
      const player = game.getPlayer(groupId, userId);
      const rift = player?.riftAdventure;
      if (player?.activity?.kind === 'rift' && (rift?.status === 'awaiting' || rift?.status === 'judging')) {
        const current = { kind: 'rift', adventureId: rift.id, round: rift.round,
          sceneId: rift.scene.id, title: rift.scene.title, description: rift.scene.description };
        if (scene.sceneId === current.sceneId && scene.title === current.title && scene.description === current.description
          && scene.token === sceneToken(groupId, userId, current)) return rift.status === 'awaiting' ? 'active' : 'pending';
      }
      const adventure = player?.adventure;
      if (adventure?.source === 'adventure' && adventure.scene
        && (adventure.status === 'awaiting' || adventure.status === 'judging')) {
        const current = { kind: 'adventure', adventureId: adventure.id,
          revision: adventure.revision - (adventure.status === 'judging' ? 1 : 0),
          sceneId: adventure.scene.id, title: adventure.scene.title, description: adventure.scene.description };
        if (scene.sceneId === current.sceneId && scene.title === current.title && scene.description === current.description
          && scene.token === sceneToken(groupId, userId, current)) return adventure.status === 'awaiting' ? 'active' : 'pending';
      }
      return 'obsolete';
    },
    inspect(event) {
      return { parsed: host.parseInput(event), player: game.getPlayer(event.groupId, event.userId) };
    },
    close() { game.close(); },
  };
  return host;
}

module.exports = { createHost };
