'use strict';

function formatNumber(value) {
  return String(value).replace(/\d+/u, digits => digits.replace(/\B(?=(\d{3})+(?!\d))/gu, ','));
}

function heading(icon, label) {
  const text = String(label).replace(/[\\*_\[\]<>`]/gu, '\\$&');
  return `${icon} **${text}**`;
}

function section(icon, label, body) {
  return `${heading(icon, label)}\n${body}`;
}

function joinSections(...sections) {
  return sections.filter(Boolean).join('\n\n');
}

const OUTPUT_FAMILIES = [
  [/^(?:历练|取消历练)/u, '🧭', '历练'],
  [/^(?:秘境|深入探索|继续秘境|深入秘境|退出秘境)/u, '🌀', '秘境'],
  [/^(?:修炼|继续修炼|闭关|出关|灵石出关)/u, '🧘', '修炼'],
  [/^(?:灵宠|我的灵宠|领养灵宠|喂养灵宠)/u, '🦊', '灵宠'],
  [/^(?:装备分解|分解|确认分解|取消分解)/u, '♻️', '装备分解'],
  [/^(?:宗门|我的宗门|创建宗门|加入宗门|退出宗门|踢出宗门|宗主传位|学习宗门|升级攻击修炼)/u, '⛩️', '宗门'],
  [/^(?:我的背包|背包|查看背包|物品|查询|使用|服用|吃|装备|穿戴|佩戴|学习|卸下|我的功法|功法)/u, '🎒', '背包与装备'],
  [/^(?:修仙商店|商店|购买|积分兑换|我的积分|积分查询)/u, '🛒', '商店'],
  [/^(?:坊市|下一页|上一页|赠送|送灵石)/u, '⚖️', '交易'],
  [/^(?:灵庄)/u, '🏦', '灵庄'],
  [/^(?:洞天|我的洞天|查看洞天|灵田|灵矿|收取灵[田矿]|收获灵[田矿]|收货灵[田矿]|收灵[田矿]|开垦灵[田矿]|购买灵[田矿]|扩建灵[田矿]|开发灵[田矿脉]|开采灵矿)/u, '🏡', '洞天福地'],
  [/^(?:炼丹|配方|我的炼丹|升级收取|升级丹药控火)/u, '🧪', '炼丹'],
  [/^(?:悬赏)/u, '📜', '悬赏'],
  [/^(?:突破|直接突破|渡厄突破|我的突破)/u, '⚡', '突破'],
  [/^(?:切磋|打劫|抢劫|邪魔|讨伐)/u, '⚔️', '战斗'],
  [/^(?:仙缘|我的仙缘|表白)/u, '🌸', '仙缘'],
  [/^(?:地图|查看周围|向[东西南北]走)/u, '🗺️', '地图'],
  [/^(?:交友会|举行交友会|出价|拍卖)/u, '🔨', '交友会'],
  [/^(?:双修|我的双修|同意双修|拒绝双修|取消双修|偷灵石)/u, '🤝', '互动'],
  [/^(?:.*排行榜)$/u, '🏆', '排行榜']
];
const NUMBER = '[+-]?(?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d+)?';
const FIELD_NUMBER = new RegExp(`((?:^|[\\s·，；。])(?:修为|灵石(?:余额)?|气血|真元|战力|攻击|总经验|经验|贡献|积分|售价|余额|收益|数量|存款|当前钱包|钱包|储备|资材|建设度)\\s*[:：]?\\s*)(${NUMBER})(?:\\s*/\\s*(${NUMBER}))?(?:\\s*(灵石|修为|气血|真元|经验|贡献|积分))?(?=$|[\\s·，；。%）)])`, 'gmu');
const UNIT_NUMBER = new RegExp(`((?:^|[\\s·，；。：（(])(?:消耗|获得|返还|整批|每颗|每份|每枚|每件|售价|价格|成本)\\s*)(${NUMBER})\\s*(灵石|修为|气血|真元|经验|贡献|积分)(?=$|[\\s·，；。！!）)])`, 'gmu');
const COUNT_NUMBER = new RegExp(`×(${NUMBER})(?=$|[\\s·，；。）)])`, 'gu');
// Names, IDs, quoted commands and existing Markdown remain literal. Only semantic
// quantity fields are grouped; never rewrite arbitrary numbers in prose or tokens.
const LITERAL = /(`[^`\n]*`|\*\*[^*\n]+\*\*|“[^”]*”|「[^」]*」|\[[^\]\n]*\]|https?:\/\/[^\s]+)/gu;
const DISPLAY_ROW = /^(?:\d+[.)]\s|.*\[[A-Za-z0-9_-]+\].*(?:×| · )|(?:修为|灵石|气血|真元|战力|攻击|总经验|经验|贡献|积分|售价|余额|收益|数量|存款|钱包|储备|资材|建设度|会员|个人贡献)\s*[:： ]|(?:消耗|获得|返还|已分解|已购买|已售出|已刷新|本次结息|签到成功|收获))/u;

function family(command) {
  if (/帮助$/u.test(command)) return ['📖', command];
  const match = OUTPUT_FAMILIES.find(([pattern]) => pattern.test(command));
  return match ? [match[1], match[2]] : ['🌿', '仙途'];
}

function quantities(text) {
  return text.replace(FIELD_NUMBER, (_match, label, value, maximum, unit) =>
    `${label.trimEnd()} ${formatNumber(value)}${maximum === undefined ? '' : ` / ${formatNumber(maximum)}`}${unit ? ` ${unit}` : ''}`)
    .replace(UNIT_NUMBER, (_match, label, value, unit) => `${label.trimEnd()} ${formatNumber(value)} ${unit}`)
    .replace(COUNT_NUMBER, (_match, value) => `×${formatNumber(value)}`);
}

function formatLegacy(text, icon) {
  const lines = text.split('\n');
  let fence = false;
  return lines.map((line, index) => {
    if (/^```/u.test(line)) { fence = !fence; return line; }
    if (fence) return line;
    const titled = line.replace(/^【([^】\n]+)】$/u, (_match, label) => `${index > 0 && lines[index - 1] ? '\n' : ''}${heading(icon, label)}${lines[index + 1] ? '\n' : ''}`);
    if (!DISPLAY_ROW.test(line)) return titled;
    const itemRow = /^(?:\d+\.\s|\S.*\[[A-Za-z0-9_-]+\] ×)/u.test(line);
    let result = itemRow && index > 0 && lines[index - 1] && !/^【[^】]+】$/u.test(lines[index - 1]) ? '\n' : '';
    let start = 0;
    for (const literal of titled.matchAll(LITERAL)) {
      result += quantities(titled.slice(start, literal.index)) + literal[0];
      start = literal.index + literal[0].length;
    }
    return result + quantities(titled.slice(start));
  }).join('\n');
}

function formatOutput(message, command, description) {
  if (!message) return message;
  const [icon, label] = family(command);
  const at = description ? message.indexOf(description) : -1;
  let content = at < 0 ? formatLegacy(message, icon) : joinSections(
    formatLegacy(message.slice(0, at), icon).trimEnd(),
    description,
    formatLegacy(message.slice(at + description.length), icon).trimStart()
  );
  // Structured sections own their titles. Legacy outputs get one category heading.
  const titleArea = at < 0 ? content.split('\n', 1)[0] : formatLegacy(message.slice(0, at), icon);
  if (!/(?:^|\n)(?:[^\n]*\*\*[^*\n]+\*\*|#{1,2} )/u.test(titleArea)) {
    if (content === label || content.startsWith(`${label}\n`)) content = content.slice(label.length).trimStart();
    content = section(icon, label, content);
  }
  return content;
}

module.exports = { formatNumber, heading, section, joinSections, formatOutput };
