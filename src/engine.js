'use strict';

const { openStore } = require('./store');
const { GameError, refreshDaily, MINUTE } = require('./rules');
const { handleProgression, settleTraining, getGuidance, progressionChoices } = require('./progression');
const { handleMission, settleDueMission } = require('./mission');
const { handleInventory } = require('./inventory');
const { handleEncounters, resolveRiftReview, riftChoice } = require('./encounters');
const { handleAdventure, canAnswerAdventure, adventureChoice, adventureChoices, adventureReceipt, resolveAdventureReview, offerCultivationEvent } = require('./adventure');
const { handleBank } = require('./bank');
const { handleEstate } = require('./estate');
const { handleAlchemy } = require('./alchemy');
const { handleSocial } = require('./social');
const { handleSect } = require('./sect');
const { handleAuction } = require('./auction');
const { handleMap } = require('./map');
const { handleRomance } = require('./romance');
const { handlePets } = require('./pets');
const { InvalidReviewError } = require('./review');
const { recognizesCommand } = require('./input');
const { formatOutput, section } = require('./output');
const { createHost } = require('./host');

const HELP = [
  '修仙：创建角色，首礼包到账并自动修炼。',
  '状态：结算修炼收益，查看成长和下一步。',
  '历练：看清剧情线索，选择具体行动；按钮或对应编号只是捷径，也可直接说出自由短句。',
  '突破：修为够即可提升，小境界无需答题或冷却。',
  '修炼异象：直接回应；“修炼事件”续接，“继续修炼”放下。',
  '进阶：背包、炼丹、灵宠、我的洞天福地；深入探索保留三幕自由行动。',
  '修仙进阶帮助：展开完整指令。'
].join('\n');
const ADVANCED_HELP = [
  '修仙进阶帮助',
  '入门：我要修仙、新手礼包领取、修仙签到、我的修仙信息；闭关、出关、突破、直接突破、渡厄突破。',
  '物品：我的背包、物品信息 名称/ID、修仙商店、购买/使用/服用/装备/穿戴/学习/卸下 名称或ID、功法修炼、我的功法；装备分解 名称/ID [数量]预览，确认分解/取消分解。',
  '历练：悬赏令、秘境查询/探索、邪魔查询/讨伐、我的积分/积分兑换 编号或名称；切磋 道号/@对象。',
  '交易：坊市查询 [全部] [页码]（支持发“下一页”“上一页”）、坊市上架、坊市购买 挂单编号/名称/ID、坊市下架；送灵石 道号/@对象 数量；赠送 道号/@对象 物品 数量。',
  '灵庄：灵庄帮助、灵庄存入/取出 数量、灵庄结算、灵庄信息、灵庄会员升级。',
  '洞天：洞天福地帮助/购买/改名、我的洞天福地、灵田开垦/收取、灵矿开垦/收取（每小时自动积攒，最多积攒6小时）。',
  '炼丹：炼丹帮助、炼丹、配方、我的炼丹信息、升级收取等级/丹药控火、炼丹考核开始/解答。',
  '宗门：宗门帮助（创建、加入、治理、职位变更支持长老/亲传/内门/外门或1～4、任务、秘籍、攻击修炼、丹房）。',
  '互动：偷灵石、打劫、双修（需对方发送“同意双修”确认，可“拒绝双修”“取消双修”“双修请求”“我的双修次数”）；支持道号、@或8位尾号选人；举行交友会、交友会查询、出价 数量。',
  '灵宠：灵宠/灵宠帮助、灵宠商店、我的灵宠、灵宠信息 名称/ID；领养灵宠 名称/ID、喂养灵宠 名称/ID [份数]、灵宠出战 名称/ID、灵宠休息。',
  '地图：地图、查看周围、向北走/向南走/向西走/向东走。',
  '仙缘：仙缘帮助、仙缘查询、仙缘任务接取/完成、我的仙缘、我的仙缘任务、表白 仙子名。',
  '排行：修仙排行榜、灵石排行榜、战力排行榜（玩家、宗门、坊市、拍卖均按本群隔离）。'
].join('\n');

function requireId(value, label) {
  if (typeof value !== 'string' || !value.trim()) throw new TypeError(`${label}必须是非空字符串ID。`);
}

function present(result, command, player) {
  const adventureDescription = player?.adventure?.scene?.description;
  const description = result.sceneImage?.description
    ?? (adventureDescription && result.message.includes(adventureDescription) ? adventureDescription : player?.riftAdventure?.scene?.description);
  result.message = formatOutput(result.message, command, description);
  return result;
}

function createGame({ databasePath, now = Date.now, random = Math.random, judge }) {
  if (judge !== undefined && typeof judge !== 'function') throw new TypeError('judge必须是宿主模型判定函数。');
  const store = openStore(databasePath);
  const pendingReviews = new Map();
  const lastViews = new Map();
  const game = {
    parseInput(event) {
      requireId(event.groupId, '群');
      requireId(event.userId, '用户');
      if (typeof event.text !== 'string') throw new TypeError('text必须是指令文本。');
      if (event.nickname !== undefined && typeof event.nickname !== 'string') throw new TypeError('nickname必须是字符串。');
      if (event.targetId !== undefined) requireId(event.targetId, '目标用户');
      if (event.answer !== undefined && typeof event.answer !== 'boolean') throw new TypeError('answer必须是布尔值。');
      const text = event.text.trim().replace(/^[/／]\s*/u, '').replace(/\s+/gu, ' ');
      const normalized = text === '修仙' ? '我要修仙' : text === '状态' ? '我的状态' : text;
      const player = store.get(event.groupId, event.userId);
      if (/^秘境行动(?:\s|$)/u.test(normalized)) return { text: normalized, riftAction: true, ...(event.answer === true ? { answer: false } : {}) };
      if (recognizesCommand(normalized)) return { text: normalized, ...(event.answer === true ? { answer: false } : {}) };
      if (riftChoice(normalized, player)) return { text: normalized, riftAction: true, ...(event.answer === true ? { answer: false } : {}) };
      if (adventureChoice(normalized, player) && canAnswerAdventure(player)) return { text: normalized };
      if (event.answer === true) {
        const rift = player?.activity?.kind === 'rift' && ['awaiting', 'judging'].includes(player.riftAdventure?.status);
        return canAnswerAdventure(player) || rift ? { text: event.text.trim() } : null;
      }
      return null;
    },
    handleCommand(event) {
      const parsed = game.parseInput(event);
      if (!parsed) return { handled: false, message: '' };
      const { text } = parsed;
      if (text === '修仙帮助' || text === '修仙进阶帮助') {
        const player = store.get(event.groupId, event.userId);
        return present({ handled: true, message: text === '修仙帮助' ? HELP : ADVANCED_HELP,
          choices: progressionChoices(player, now(), store.getWorld(event.groupId)) }, text, player);
      }
      if (text === '历练结果' || text === '修炼结果') {
        const player = store.get(event.groupId, event.userId);
        return present({ handled: true, message: adventureReceipt(player, text === '修炼结果' ? 'cultivation' : 'adventure'),
          choices: [{ label: '状态', command: '我的状态' }, { label: text === '修炼结果' ? '修炼事件' : '历练', command: text === '修炼结果' ? '修炼事件' : '历练' }] }, text, player);
      }
      const timestamp = now();
      if (!Number.isFinite(timestamp)) throw new TypeError('游戏时钟必须返回有效毫秒时间戳。');
      try {
        return store.transaction(() => {
          const context = {
            ...event, ...parsed, riftAction: parsed.riftAction === true, now: timestamp, random, store, lastViews,
            player: store.get(event.groupId, event.userId),
            world: store.getWorld(event.groupId)
          };
          const receipts = [];
          let missionReceipt = null;
          let trainingMinutes = 0;
          if (context.player) {
            refreshDaily(context.player, timestamp);
            if (!context.player.activity || context.player.activity.kind === 'closing') {
              const startedAt = context.player.activity
                ? Math.min(context.player.trainingAt ?? context.player.activity.startedAt, context.player.activity.startedAt)
                : context.player.trainingAt ?? timestamp;
              trainingMinutes = Math.max(0, timestamp - startedAt) / MINUTE;
            }
            if (!['闭关', '出关', '灵石出关'].includes(text)) {
              const receipt = settleTraining(context.player, timestamp);
              if (receipt) receipts.push(receipt);
            }
            if (text !== '悬赏令结算') {
              missionReceipt = settleDueMission(context);
              if (missionReceipt) receipts.push(missionReceipt);
            }
          }
          let message = missionReceipt && ['悬赏令终止', '悬赏令放弃'].includes(text)
            ? '悬赏已到期，已自动领奖，没有扣除放弃费用。'
            : context.riftAction === true ? handleEncounters(context)
              : context.answer === true ? handleAdventure(context) ?? handleEncounters(context)
              : handleAdventure(context) ?? handleProgression(context) ?? handleMission(context) ?? handleInventory(context)
                ?? handleEncounters(context) ?? handleBank(context) ?? handleEstate(context)
                ?? handleAlchemy(context) ?? handlePets(context) ?? handleSocial(context) ?? handleRomance(context) ?? handleSect(context)
                ?? handleAuction(context) ?? handleMap(context);
          if (message === null) return { handled: false, message: '' };
          if (['我的状态', '我的修仙信息', '闭关', '出关', '灵石出关'].includes(text)
            && context.player?.realm >= 1 && trainingMinutes >= 10 && !context.player.activity
            && !context.reviewRequest && !['generating', 'awaiting', 'judging'].includes(context.player.adventure?.status)
            && timestamp >= (context.player.cultivationEventAt ?? -Infinity) + 120 * MINUTE && random() < 0.2) {
            const eventMessage = offerCultivationEvent(context, random() < 0.75 ? 'insight' : 'deviation');
            if (eventMessage) {
              message += `\n${eventMessage}`;
              context.choices = adventureChoices(context.player);
            }
          }
          if (!context.choices && ['我要修仙', '我的状态', '我的修仙信息', '闭关', '出关', '灵石出关', '突破', '直接突破', '渡厄突破'].includes(text)) {
            context.choices = progressionChoices(context.player, timestamp, context.world);
          }
          if (context.player) store.save(event.groupId, context.player);
          store.saveWorld(event.groupId, context.world);
          return present({ handled: true, message: [...receipts, message].join('\n\n'), ...(context.choices?.length ? { choices: context.choices } : {}), ...(context.reviewRequest ? { reviewRequest: context.reviewRequest } : {}), ...(context.sceneImage ? { sceneImage: context.sceneImage } : {}) }, text, context.player);
        });
      } catch (error) {
        if (error instanceof GameError) return present({ handled: true, message: section('⚠️', '未执行', error.message) }, text);
        throw error;
      }
    },
    resolveReview(event) {
      requireId(event.groupId, '群');
      requireId(event.userId, '用户');
      requireId(event.requestId, '判定请求');
      if (event.kind !== 'rift' && event.kind !== 'adventure') throw new TypeError('判定类型无效。');
      const timestamp = now();
      if (!Number.isFinite(timestamp)) throw new TypeError('游戏时钟必须返回有效毫秒时间戳。');
      try {
        return store.transaction(() => {
          const context = {
            ...event, now: timestamp, random, store,
            player: store.get(event.groupId, event.userId), world: store.getWorld(event.groupId)
          };
          const message = event.kind === 'adventure' ? resolveAdventureReview(context, event) : resolveRiftReview(context, event);
          if (message === null) return { handled: false, message: '' };
          store.save(event.groupId, context.player);
          store.saveWorld(event.groupId, context.world);
          return present({ handled: true, message, ...(event.kind === 'adventure' ? { choices: adventureChoices(context.player) } : context.choices?.length ? { choices: context.choices } : {}), ...(context.sceneImage ? { sceneImage: context.sceneImage } : {}) }, event.kind === 'rift' ? '深入探索' : '历练', context.player);
        });
      } catch (error) {
        if (error instanceof GameError) return present({ handled: true, message: section('⚠️', '未执行', error.message) }, event.kind === 'rift' ? '深入探索' : '历练');
        if (error instanceof InvalidReviewError) {
          const retry = event.kind === 'rift' ? '深入探索'
            : store.get(event.groupId, event.userId)?.adventure?.source === 'cultivation' ? '修炼事件' : '历练';
          return present({ handled: true, message: `这段历程暂未续上，本轮尚未结算。发送“${retry}”继续。`, error: 'invalid_review' }, retry);
        }
        throw error;
      }
    },
    async handleMessage(event) {
      const { groupId, userId } = event;
      const result = game.handleCommand(event);
      if (!result.reviewRequest || !judge) return result;
      const request = result.reviewRequest;
      const { kind, requestId, revision } = request;
      const key = JSON.stringify([groupId, userId, kind, requestId, revision]);
      if (pendingReviews.has(key)) return pendingReviews.get(key);
      // 模型网络调用发生在事务之外。重复消息共用判定，失败仍可恢复请求。
      const task = Promise.resolve().then(() => judge(request)).then(
        review => game.resolveReview({ groupId, userId, kind, requestId, revision, review }),
        () => present({ handled: true, message: `这段历程暂未续上，本轮尚未结算。发送“${kind === 'rift' ? '深入探索' : request.source === 'cultivation' ? '修炼事件' : '历练'}”继续。`, reviewRequest: request, error: 'judge_failed' }, kind === 'rift' ? '深入探索' : request.source === 'cultivation' ? '修炼事件' : '历练')
      ).finally(() => pendingReviews.delete(key));
      pendingReviews.set(key, task);
      return task;
    },
    getPlayer(groupId, userId) {
      requireId(groupId, '群');
      requireId(userId, '用户');
      return store.get(groupId, userId);
    },
    getPlayers(groupId) {
      requireId(groupId, '群');
      return store.list(groupId);
    },
    getGuidance(groupId, userId) {
      requireId(groupId, '群');
      requireId(userId, '用户');
      const timestamp = now();
      if (!Number.isFinite(timestamp)) throw new TypeError('游戏时钟必须返回有效毫秒时间戳。');
      return getGuidance(store.get(groupId, userId), timestamp);
    },
    getChoiceState(groupId, userId, targetIds = []) {
      requireId(groupId, '群');
      requireId(userId, '用户');
      for (const id of targetIds) requireId(id, '目标用户');
      return store.getChoiceState(groupId, userId, targetIds);
    },
    close() {
      store.close();
    }
  };
  game.host = createHost(game);
  return game;
}

module.exports = { createGame };
