'use strict';

const PET_MAX_LEVEL = 10;
const PET_MAX_EXP = 4500;
const PET_FEED_COST = 500;
const PET_FEED_EXP = 100;

const PET_SPECIES = Object.freeze({
  qingling: Object.freeze({
    id: 'qingling', name: '青灵狐', cost: 5000,
    description: '出战时提升攻击，每级增加原装备与修炼后攻击的5%，最低增加该灵宠等级的攻击。'
  }),
  xuanjia: Object.freeze({
    id: 'xuanjia', name: '玄甲龟', cost: 7000,
    description: '出战时每级提供2%减伤，与护具减伤按剩余伤害相乘叠加。'
  }),
  yunling: Object.freeze({
    id: 'yunling', name: '云翎鹤', cost: 6000,
    description: '出战时每级提升5%气血与真元上限，出战、切换和升级不会额外恢复气血或真元。'
  })
});

function getPetSpecies(id) {
  if (!Object.hasOwn(PET_SPECIES, id)) throw new Error(`未知内部灵宠：${id}`);
  return PET_SPECIES[id];
}

function petProgress(exp) {
  if (!Number.isSafeInteger(exp) || exp < 0 || exp > PET_MAX_EXP) {
    throw new Error(`灵宠经验须为0～${PET_MAX_EXP}的安全整数。`);
  }
  let level = 1;
  let progress = exp;
  while (level < PET_MAX_LEVEL && progress >= level * PET_FEED_EXP) {
    progress -= level * PET_FEED_EXP;
    level++;
  }
  return { level, progress, required: level === PET_MAX_LEVEL ? null : level * PET_FEED_EXP };
}

function activePetBonuses(player) {
  const bonuses = { attackRate: 0, attackMin: 0, defenseRate: 0, hpRate: 0, mpRate: 0 };
  if (!player?.pets) return bonuses;
  const { activeId, owned } = player.pets;
  if (activeId == null) return bonuses;
  const species = getPetSpecies(activeId);
  if (!owned || !Object.hasOwn(owned, activeId)) throw new Error(`出战灵宠尚未拥有：${activeId}`);
  const { level } = petProgress(owned[activeId].exp);
  if (species.id === 'qingling') {
    bonuses.attackRate = level * 0.05;
    bonuses.attackMin = level;
  } else if (species.id === 'xuanjia') {
    bonuses.defenseRate = level * 0.02;
  } else {
    bonuses.hpRate = level * 0.05;
    bonuses.mpRate = level * 0.05;
  }
  return bonuses;
}

module.exports = {
  PET_SPECIES, PET_MAX_LEVEL, PET_MAX_EXP, PET_FEED_COST, PET_FEED_EXP,
  petProgress, getPetSpecies, activePetBonuses
};
