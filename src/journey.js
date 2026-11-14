'use strict';

// 只保留最近八次真实结算，不读取群聊、昵称或其他玩家档案。
function recordJourney(player, type, at, details) {
  player.journeySequence++;
  player.journey.push({ id: `journey-${player.journeySequence}`, type, at, ...details });
  if (player.journey.length > 8) player.journey.shift();
}


module.exports = { recordJourney };
