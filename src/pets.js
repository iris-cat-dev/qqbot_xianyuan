'use strict';

const {
  GameError, requirePlayer, requireIdle, positiveInteger, safeMultiply, spend, stats, clampVitals
} = require('./rules');
const { recognizesPets } = require('./input');
const {
  PET_SPECIES, PET_MAX_LEVEL, PET_MAX_EXP, PET_FEED_COST, PET_FEED_EXP,
  petProgress, getPetSpecies, activePetBonuses
} = require('./pet-data');
const { formatNumber, heading, section, joinSections } = require('./output');

const CATALOG = Object.values(PET_SPECIES);
const EMPTY_PETS = Object.freeze({ activeId: null, owned: Object.freeze({}) });
const COMMANDS = [
  '灵宠', '灵宠帮助', '灵宠商店', '我的灵宠', '灵宠信息 名称/ID',
  '领养灵宠 名称/ID', '喂养灵宠 名称/ID [份数]', '灵宠出战 名称/ID', '灵宠休息'
];
const HELP = [
  '灵宠：青灵狐助攻、玄甲龟减伤、云翎鹤提升气血与真元上限。每种最多一只，同时只能一只出战；领养仅收入收藏，不自动出战。',
  `喂养每份${PET_FEED_COST}灵石，获得${PET_FEED_EXP}经验；1级起步，升下一级需当前等级×100经验，${PET_MAX_LEVEL}级封顶（总经验${PET_MAX_EXP}）。超过满级所需份数整笔拒绝，不截断、不扣款。`,
  '只有出战灵宠提供加成。出战、休息与喂养出战灵宠须先结束当前活动；领养和喂养未出战灵宠不受此限制。切换、休息、升级只会压低超出上限的气血与真元，不额外恢复。',
  `指令：${COMMANDS.join('；')}。`
].join('\n');

function petsOf(player) {
  return player?.pets ?? EMPTY_PETS;
}

function findSpecies(input) {
  const species = Object.hasOwn(PET_SPECIES, input) ? PET_SPECIES[input] : CATALOG.find(pet => pet.name === input);
  if (!species) throw new GameError('没有这个灵宠，请使用“灵宠商店”中的名称或ID。');
  return species;
}

function requireOwned(player, species) {
  const { owned } = petsOf(player);
  if (!Object.hasOwn(owned, species.id)) throw new GameError(`尚未领养${species.name}，请先发送“领养灵宠 ${species.id}”（${species.cost}灵石）。`);
  petProgress(owned[species.id].exp);
  return owned[species.id];
}

function percent(rate) {
  return `${Math.round(rate * 10000) / 100}%`;
}

function bonusText(species, level) {
  if (species.id === 'qingling') return `攻击提升${level * 5}%（向下取整，最低+${level}）`;
  if (species.id === 'xuanjia') return `灵宠减伤${level * 2}%（与护具按剩余伤害相乘叠加）`;
  return `气血与真元上限提升${level * 5}%`;
}

function progressText(pet) {
  const { level, progress, required } = petProgress(pet.exp);
  return `${level}级 · 总经验 ${formatNumber(pet.exp)} / ${formatNumber(PET_MAX_EXP)}\n${required === null ? '已满级' : `升级进度 ${formatNumber(progress)} / ${formatNumber(required)}`}`;
}

function attributeText(player) {
  const attributes = stats(player);
  return section('⚔️', '当前属性', `攻击 ${formatNumber(attributes.attack)} · 总减伤 ${percent(attributes.defense)}\n气血 ${formatNumber(player.hp)} / ${formatNumber(attributes.maxHp)} · 真元 ${formatNumber(player.mp)} / ${formatNumber(attributes.maxMp)}`);
}

function speciesChoices(player, species) {
  if (!player) return [];
  const pets = petsOf(player);
  if (!Object.hasOwn(pets.owned, species.id)) {
    return [{ label: `领养${species.name}·${species.cost}灵石`, command: `领养灵宠 ${species.id}` }];
  }
  const choices = [];
  if (petProgress(pets.owned[species.id].exp).level < PET_MAX_LEVEL && PET_MAX_EXP - pets.owned[species.id].exp >= PET_FEED_EXP) {
    choices.push({ label: `喂养${species.name}×1·${PET_FEED_COST}灵石`, command: `喂养灵宠 ${species.id} 1` });
  }
  choices.push(pets.activeId === species.id
    ? { label: `${species.name}休息`, command: '灵宠休息' }
    : { label: `${species.name}出战`, command: `灵宠出战 ${species.id}` });
  return choices;
}

function navigation() {
  return [{ label: '我的灵宠', command: '我的灵宠' }, { label: '灵宠商店', command: '灵宠商店' }];
}

function catalogText(player) {
  const pets = petsOf(player);
  return CATALOG.map(species => {
    const pet = pets.owned[species.id];
    const state = pet ? `${pets.activeId === species.id ? '出战' : '收藏'}\n${progressText(pet)}` : '未领养';
    return `${heading('🦊', species.name)} [${species.id}]\n领养 ${formatNumber(species.cost)} 灵石 · ${state}\n${species.description}`;
  }).join('\n\n');
}

function overview(player) {
  const pets = petsOf(player);
  activePetBonuses(player);
  const rows = CATALOG.filter(species => Object.hasOwn(pets.owned, species.id)).map(species => {
    const pet = pets.owned[species.id];
    const active = pets.activeId === species.id;
    return `${heading('🦊', species.name)} [${species.id}] · ${active ? '出战' : '收藏'}\n${progressText(pet)}\n${active ? '当前生效' : '出战后生效'}：${bonusText(species, petProgress(pet.exp).level)}。`;
  });
  return joinSections(
    heading('🦊', `${player.name} · 灵宠`),
    rows.length ? rows.join('\n\n') : '尚未领养灵宠。发送“灵宠商店”查看价格。',
    pets.activeId === null ? '当前无灵宠出战。' : '',
    attributeText(player)
  );
}

function collectionChoices(player) {
  const pets = petsOf(player);
  const choices = CATALOG.filter(species => Object.hasOwn(pets.owned, species.id)).flatMap(species => [
    { label: `${species.name}详情`, command: `灵宠信息 ${species.id}` }, ...speciesChoices(player, species)
  ]);
  choices.push({ label: '灵宠商店', command: '灵宠商店' }, { label: '灵宠帮助', command: '灵宠帮助' });
  return choices;
}

function petGuidance(player) {
  const pets = petsOf(player);
  const bonuses = activePetBonuses(player);
  const species = pets.activeId == null ? null : getPetSpecies(pets.activeId);
  return {
    active: species ? { id: species.id, name: species.name, level: petProgress(pets.owned[species.id].exp).level, ...bonuses } : null,
    catalog: CATALOG.map(species => ({ ...species })),
    feedCost: PET_FEED_COST, feedExp: PET_FEED_EXP, maxLevel: PET_MAX_LEVEL, commands: [...COMMANDS]
  };
}

function handlePets(ctx) {
  if (!recognizesPets(ctx.text)) return null;
  const { text, player } = ctx;
  if (text === '灵宠' || text === '灵宠帮助' || text === '灵宠商店') {
    if (!player) {
      ctx.choices = [{ label: '踏入仙途', command: '我要修仙' }, { label: '灵宠帮助', command: '灵宠帮助' }, { label: '灵宠商店', command: '灵宠商店' }];
      return `${text === '灵宠帮助' ? HELP : `灵宠商店\n${catalogText(null)}\n${HELP}`}\n先发送“我要修仙”创建角色，再明示领养；查看介绍不会领养或扣费。`;
    }
    if (text === '灵宠商店') {
      activePetBonuses(player);
      ctx.choices = CATALOG.flatMap(species => [
        { label: `${species.name}详情`, command: `灵宠信息 ${species.id}` },
        ...(Object.hasOwn(petsOf(player).owned, species.id) ? [] : speciesChoices(player, species))
      ]);
      ctx.choices.push({ label: '我的灵宠', command: '我的灵宠' }, { label: '灵宠帮助', command: '灵宠帮助' });
      return joinSections(heading('🦊', '灵宠商店'), catalogText(player), `每种最多一只；领养只入收藏，出战请另选。\n每份喂养 ${formatNumber(PET_FEED_COST)} 灵石，获得 ${formatNumber(PET_FEED_EXP)} 经验。`);
    }
    ctx.choices = collectionChoices(player);
    return text === '灵宠帮助' ? `${HELP}\n${overview(player)}` : `${overview(player)}\n每份喂养${PET_FEED_COST}灵石、${PET_FEED_EXP}经验；“灵宠帮助”查看完整指令。`;
  }
  requirePlayer(player);
  if (text === '我的灵宠') {
    ctx.choices = collectionChoices(player);
    return overview(player);
  }
  if (text === '灵宠休息') {
    requireIdle(player);
    const id = petsOf(player).activeId;
    if (id === null) throw new GameError('当前没有出战灵宠，无须休息。');
    const species = getPetSpecies(id);
    requireOwned(player, species);
    player.pets.activeId = null;
    clampVitals(player);
    ctx.choices = collectionChoices(player);
    return joinSections(`${species.name}已休息，灵宠加成已撤下。`, overview(player));
  }
  const match = text.match(/^(灵宠信息|领养灵宠|喂养灵宠|灵宠出战)(?:\s+(.*))?$/u);
  if (!match) throw new GameError(`指令格式：${COMMANDS.join('；')}。`);
  const [, command, argument = ''] = match;
  const parts = argument.trim().split(/\s+/u);
  const usage = `${command} 名称/ID${command === '喂养灵宠' ? ' [份数]' : ''}`;
  if (!argument.trim() || parts.length > (command === '喂养灵宠' ? 2 : 1)) throw new GameError(`格式：${usage}。`);
  const species = findSpecies(parts[0]);
  if (command === '灵宠信息') {
    activePetBonuses(player);
    const pet = petsOf(player).owned[species.id];
    ctx.choices = [...speciesChoices(player, species), ...navigation()];
    return joinSections(
      `${heading('🦊', `${species.name} · 详情`)} [${species.id}]\n领养 ${formatNumber(species.cost)} 灵石\n${species.description}`,
      pet ? `${petsOf(player).activeId === species.id ? '出战' : '收藏'} · ${progressText(pet)}\n${petsOf(player).activeId === species.id ? '当前生效' : '出战后生效'}：${bonusText(species, petProgress(pet.exp).level)}。` : '尚未领养；购买只收入收藏。',
      `每份喂养 ${formatNumber(PET_FEED_COST)} 灵石、${formatNumber(PET_FEED_EXP)} 经验，${PET_MAX_LEVEL}级封顶。`,
      attributeText(player)
    );
  }
  if (command === '领养灵宠') {
    if (Object.hasOwn(petsOf(player).owned, species.id)) throw new GameError(`已经领养${species.name}，每种灵宠最多一只。`);
    spend(player, species.cost);
    player.pets ??= { activeId: null, owned: {} };
    player.pets.owned[species.id] = { exp: 0 };
    ctx.choices = [...speciesChoices(player, species), ...navigation()];
    return section('🦊', `${species.name} · 领养`, `消耗 ${formatNumber(species.cost)} 灵石 · 1级 · 经验 0\n已收入收藏，尚未出战；发送“灵宠出战 ${species.id}”启用加成。\n灵石余额 ${formatNumber(player.money)}`);
  }
  const pet = requireOwned(player, species);
  if (command === '喂养灵宠') {
    const count = positiveInteger(parts[1] ?? '1', '份数');
    if (petsOf(player).activeId === species.id) requireIdle(player);
    const gain = safeMultiply(count, PET_FEED_EXP, '灵宠经验');
    if (gain > PET_MAX_EXP - pet.exp) throw new GameError(`${species.name}${pet.exp === PET_MAX_EXP ? '已经满级' : `最多还能喂养${Math.floor((PET_MAX_EXP - pet.exp) / PET_FEED_EXP)}份`}；本次超过满级所需份数，整笔拒绝，未扣灵石。`);
    const cost = safeMultiply(count, PET_FEED_COST, '喂养灵石');
    spend(player, cost);
    pet.exp += gain;
    if (petsOf(player).activeId === species.id) clampVitals(player);
    ctx.choices = [...speciesChoices(player, species), ...navigation()];
    return section('🦊', `${species.name} · 喂养 ×${formatNumber(count)}`, `消耗 ${formatNumber(cost)} 灵石 · 获得 ${formatNumber(gain)} 经验\n${progressText(pet)}\n灵石余额 ${formatNumber(player.money)}`);
  }
  requireIdle(player);
  if (petsOf(player).activeId === species.id) throw new GameError(`${species.name}已经出战。`);
  const previous = petsOf(player).activeId;
  player.pets.activeId = species.id;
  clampVitals(player);
  ctx.choices = [...speciesChoices(player, species), ...navigation()];
  return joinSections(`${previous === null ? '' : `${getPetSpecies(previous).name}已休息，`}${species.name}已出战，只有它的加成生效。`, overview(player));
}

module.exports = { handlePets, petGuidance };
