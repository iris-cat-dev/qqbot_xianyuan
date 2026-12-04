'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { createGame } = require('../src/engine');
const { openStore } = require('../src/store');
const { data, MINUTE } = require('../src/rules');
const encounterData = require('../data/encounter-data.json');
const { RIFT_STORY_IDS } = require('../src/rift-stories');

function session(t) {
  const directory = mkdtempSync(join(tmpdir(), 'xiuxian-ux-fixes-'));
  const databasePath = join(directory, 'game.sqlite');
  let now = Date.parse('2026-11-20T01:00:00Z');
  const game = createGame({ databasePath, now: () => now, random: () => 0 });
  const store = openStore(databasePath);
  t.after(() => { store.close(); game.close(); rmSync(directory, { recursive: true, force: true }); });
  return {
    game,
    host: game.host,
    store,
    event(text, userId = 'a', extra = {}) {
      return { groupId: 'group', userId, nickname: extra.nickname ?? userId, scope: 'group', text, ...extra };
    },
    run(text, userId = 'a', targetId, nickname = userId) {
      return game.handleCommand({ groupId: 'group', userId, nickname, text, ...(targetId ? { targetId } : {}) });
    },
    register(userId = 'a', nickname = userId) {
      return game.handleCommand({ groupId: 'group', userId, nickname, text: '我要修仙' });
    },
    player(userId = 'a') { return game.getPlayer('group', userId); },
    patch(change, userId = 'a') {
      const player = game.getPlayer('group', userId);
      change(player);
      store.save('group', player);
      return player;
    },
    advance(minutes) { now += minutes * MINUTE; },
    raw(userId = 'a', targets = []) { return game.getChoiceState('group', userId, targets); }
  };
}

test('1&8. 宗主可通过职位名称、道号、8位尾号或选人按钮将弟子调入内门/亲传/长老', async t => {
  const s = session(t);
  const leaderId = 'AD40B163D0D31E447EDA2DF61D916EA5';
  const discipleId = '696D23A40FDB58347ED81ED79FC448DB';
  s.register(leaderId, 'mirror');
  s.register(discipleId, 'Cassandra');
  const realm = data.realms.findIndex(entry => entry.name === '元婴境圆满');
  s.patch(p => { p.realm = realm; p.exp = data.realms[realm].exp; p.money = 10_000_000; }, leaderId);
  s.run('创建宗门 合欢宗', leaderId);
  const sectId = s.player(leaderId).sectId;
  assert.match(s.run('加入宗门 合欢宗', discipleId).message, /加入合欢宗/u);
  assert.equal(s.player(discipleId).sectId, sectId);
  assert.equal(s.player(discipleId).sectPosition, 4);

  // QQ剥离@后仅剩“宗门职务变更 3” -> 只读弹出本宗下属选人按钮
  const before = s.raw(leaderId, [discipleId]);
  const picker = await s.host.handleMessage(s.event('宗门职务变更 3', leaderId, { targetIds: [] }));
  assert.equal(s.raw(leaderId, [discipleId]), before);
  assert.ok(picker.choices.some(c => c.command === `宗门职位变更 <@${discipleId}> 3`));

  // 点选人按钮（或直接按道号+中文职位名）完成晋升内门弟子
  const byName = await s.host.handleMessage(s.event('宗门任职 Cassandra 内门', leaderId, { targetIds: [] }));
  assert.match(byName.message, /Cassandra的职位变更为内门弟子/u);
  assert.equal(s.player(discipleId).sectPosition, 3);

  // 使用8位尾号+亲传弟子
  const byTail = await s.host.handleMessage(s.event('宗门职位变更 9FC448DB 亲传', leaderId, { targetIds: [] }));
  assert.match(byTail.message, /Cassandra的职位变更为亲传弟子/u);
  assert.equal(s.player(discipleId).sectPosition, 2);

  // 只指人未指职位 -> 弹出只读职位按钮
  const rankPicker = await s.host.handleMessage(s.event('宗门职位变更 @Cassandra', leaderId, { targetIds: [] }));
  assert.equal(s.player(discipleId).sectPosition, 2);
  assert.ok(rankPicker.choices.some(c => c.command === `宗门职位变更 <@${discipleId}> 1`));
  assert.ok(rankPicker.choices.some(c => c.command === `宗门职位变更 <@${discipleId}> 3`));

  // 宗门成员查询附带调职按钮，宗门功法查询展示效果
  const members = s.run('宗门成员查询', leaderId);
  assert.ok(members.choices.some(c => c.command === `宗门职位变更 <@${discipleId}>`));
  s.run('宗门捐献 2000000', leaderId);
  s.advance(120);
  s.run('宗门功法搜寻', leaderId);
  const manuals = s.run('宗门功法查询', leaderId);
  assert.match(manuals.message, /效果：气血\+/u);
});

test('2&7. 状态、背包、商店、坊市、洞天均显示灵石余额，且商店/坊市/积分显示道具效果', t => {
  const s = session(t);
  s.register('a', '墨渊');
  s.patch(p => { p.money = 173_456; });
  s.run('灵庄存入 50000');
  const status = s.run('我的状态');
  assert.match(status.message, /灵石余额[：:]?\s*123,456/u);
  assert.match(status.message, /灵庄存款\s*50,000/u);

  const bag = s.run('我的背包');
  assert.match(bag.message, /灵石余额[：:]?\s*123,456/u);

  const shop = s.run('修仙商店');
  assert.match(shop.message, /灵石余额[：:]?\s*123,456/u);
  assert.match(shop.message, /效果：.*起可用|无境界限制/u);
  // 全部开放丹药均进入按钮列表供分页，不截断到8个
  assert.ok(shop.choices.filter(c => c.command.startsWith('购买 ')).length > 8);

  const market = s.run('坊市查询');
  assert.match(market.message, /灵石余额[：:]?\s*123,456/u);
  assert.match(market.message, /效果：/u);

  const points = s.run('我的积分');
  assert.match(points.message, /渡厄突破时保护修为不损/u);
  assert.match(points.message, /炼丹每炉额外产出/u);
});

test('3. 灵田灵矿按1小时积攒上限6小时，降价增产并支持自然别名', t => {
  const s = session(t);
  s.register();
  s.patch(p => { p.money = 5_000_000; });
  s.run('洞天福地购买');
  assert.match(s.run('开垦灵田').message, /消耗\s*100,?000\s*灵石/u);
  assert.match(s.run('开发灵矿').message, /开垦第1块灵矿/u);
  s.advance(180);
  const garden = s.run('收灵田');
  assert.match(garden.message, /积攒3\/6小时/u);
  assert.match(garden.message, /收获\s*12\s*株药材/u);
  const mine = s.run('收获灵矿');
  assert.match(mine.message, /积攒3\/6小时/u);
  assert.match(mine.message, /收获\s*60,?000\s*灵石/u);
});

test('4. 秘境扩展至16座且故事扩展至16篇，保留东玄域首个与黑水湖末位契约', t => {
  const riftNames = Object.keys(encounterData.rifts);
  assert.equal(riftNames.length, 16);
  assert.equal(riftNames[0], '东玄域');
  assert.equal(riftNames.at(-1), '黑水湖');
  assert.equal(RIFT_STORY_IDS.length, 16);
  const s = session(t);
  s.register();
  assert.match(s.run('秘境查询').message, /共16座秘境轮替 \/ 16篇故事/u);
});

test('5&6. 自然动词、名称/ID操作物品、坊市按名购买与多单消歧、积分按名兑换及文本翻页', t => {
  const s = session(t);
  s.register('a', '道友甲');
  s.register('b', '道友乙');
  s.patch(p => {
    p.realm = 1;
    p.exp = 1000;
    p.money = 5_000_000;
    p.hp = 10;
    p.bossPoints = 200;
    p.inventory = { '1101': 3, '7001': 1, '9001': 1, '9002': 1 };
  }, 'a');

  // 自然动词直接执行，闲聊仍拒绝
  assert.equal(s.game.parseInput(s.event('吃什么')), null);
  assert.equal(s.game.parseInput(s.event('学习编程')), null);
  assert.match(s.run('服用生骨丹').message, /服用生骨丹×1/u);
  assert.match(s.run('穿戴 精铁符剑').message, /已装备法器：精铁符剑/u);
  assert.match(s.run('学习 9001').message, /已学会主功法/u);
  // 替换功法附确认按钮
  const replaceBook = s.run('使用 9002');
  assert.ok(replaceBook.choices.some(c => c.command === '功法修炼 9002'));
  // 物品信息直接附带装备/卸下/服药操作按钮
  const infoWeapon = s.run('物品信息 精铁符剑');
  assert.ok(infoWeapon.choices.some(c => c.command === '卸下 7001'));
  // 积分按名称兑换
  assert.match(s.run('积分兑换 渡厄丹').message, /兑换渡厄丹×1/u);
  // 坊市文本翻页
  const page1 = s.run('坊市查询');
  assert.match(page1.message, /（1\/\d+页/u);
  const page2 = s.run('下一页');
  assert.match(page2.message, /（2\/\d+页/u);
  const back1 = s.run('上一页');
  assert.match(back1.message, /（1\/\d+页/u);
  assert.match(s.run('坊市第2页').message, /（2\/\d+页/u);
  // 坊市按物品名称购买（唯一单直接购，多单返回只读消歧按钮）
  const beforeBuy = s.player('a').money;
  assert.match(s.run('坊市购买 精铁符剑').message, /购得编号\d+：精铁符剑/u);
  assert.ok(s.player('a').money < beforeBuy);
  // 挂两单同物品名触发消歧
  s.patch(p => { p.inventory['7001'] = 2; }, 'b');
  s.run('坊市上架 精铁符剑 12000 1', 'b');
  s.run('坊市上架 精铁符剑 15000 1', 'b');
  const beforeAmbiguous = s.player('a').money;
  const disambig = s.run('坊市购买 精铁符剑', 'a');
  assert.equal(s.player('a').money, beforeAmbiguous);
  assert.match(disambig.message, /有多单「精铁符剑」/u);
  assert.equal(disambig.choices.filter(c => c.command.startsWith('坊市购买 ')).length, 2);
});

test('8. 指向型指令按道号/尾号解析，重名弹出尾号选人，模型仍不能凭空伪造未提及目标', async t => {
  const s = session(t);
  s.register('user-aaaa1111', '青衫');
  s.register('user-bbbb2222', '素衣');
  s.register('user-cccc3333', '同道');
  s.register('user-dddd4444', '同道');
  s.patch(p => { p.money = 100_000; }, 'user-aaaa1111');

  // 送灵石无目标但有金额 -> 弹出只读选人按钮
  const before = s.raw('user-aaaa1111', ['user-bbbb2222']);
  const moneyPicker = await s.host.handleMessage(s.event('送灵石 5000', 'user-aaaa1111', { targetIds: [] }));
  assert.equal(s.raw('user-aaaa1111', ['user-bbbb2222']), before);
  assert.ok(moneyPicker.choices.some(c => c.command === '送灵石 <@user-bbbb2222> 5000'));

  // 按道号直接转账
  const byName = await s.host.handleMessage(s.event('送灵石 素衣 5000', 'user-aaaa1111', { targetIds: [] }));
  assert.match(byName.message, /赠送\s*5,?000\s*灵石/u);
  assert.equal(s.player('user-bbbb2222').money, 25_000);

  // 重名“同道”不乱猜，弹出两位同道及其8位尾号
  const dup = await s.host.handleMessage(s.event('切磋 同道', 'user-aaaa1111', { targetIds: [] }));
  assert.match(dup.message, /多位同名道友/u);
  assert.equal(dup.choices.length, 2);

  // 按8位尾号精准锁定
  const byTail = await s.host.handleMessage(s.event('切磋 cccc3333', 'user-aaaa1111', { targetIds: [] }));
  assert.match(byTail.message, /切磋/u);
  assert.equal(byTail.choices, undefined);

  // 模型在用户未提及任何人时伪造目标 -> 拦截并退回选人菜单
  const spoof = await s.host.executeAction(
    s.event('双修', 'user-aaaa1111', { targetIds: [] }),
    { type: 'game_action', command: '双修 <@user-bbbb2222>' }
  );
  assert.ok(spoof.choices.length === 3);
  assert.equal(s.store.getWorld('group').dualRequests['user-bbbb2222'], undefined);
});

test('9. 双修须经对方同意才结算，支持拒绝、取消、超时过期与双向邀请自动成交', async t => {
  const s = session(t);
  s.register('a', '甲');
  s.register('b', '乙');
  s.patch(p => { p.realm = 5; p.exp = 10_000; }, 'a');
  s.patch(p => { p.realm = 8; p.exp = 50_000; }, 'b'); // 对方修为更高，双方同意后同样可双修

  // 1) 发起邀请：不加修为、不扣次数
  const invite = await s.host.handleMessage(s.event('双修 乙', 'a', { targetIds: [] }));
  assert.match(invite.message, /发出双修邀请/u);
  assert.equal(s.player('a').exp, 10_000);
  assert.equal(s.player('b').exp, 50_000);
  assert.equal(s.player('a').daily.dualCultivations, 0);

  // 对方查看状态能看到邀请与同意/拒绝按钮
  const statusB = s.run('我的状态', 'b');
  assert.match(statusB.message, /双修邀请/u);
  assert.ok(statusB.choices.some(c => c.command === '同意双修'));
  assert.ok(statusB.choices.some(c => c.command === '拒绝双修'));

  // 2) 对方拒绝：不消耗次数，邀请清除
  assert.match(s.run('拒绝双修', 'b').message, /已拒绝甲的双修邀请/u);
  assert.equal(s.player('b').daily.dualCultivations, 0);

  // 3) 再次发起后主动取消
  s.run('双修 @b', 'a', 'b');
  assert.match(s.run('取消双修', 'a').message, /已取消向乙发出的双修邀请/u);

  // 4) 超时10分钟过期
  s.run('双修 @b', 'a', 'b');
  s.advance(11);
  assert.match(s.run('同意双修', 'b').message, /没有待回应的双修邀请/u);

  // 5) 正常同意：双方增加修为并扣1次
  s.run('双修 @b', 'a', 'b');
  const settled = s.run('同意双修', 'b');
  assert.match(settled.message, /双修共参大道/u);
  assert.ok(s.player('a').exp > 10_000);
  assert.ok(s.player('b').exp > 50_000);
  assert.equal(s.player('a').daily.dualCultivations, 1);
  assert.equal(s.player('b').daily.dualCultivations, 1);

  // 6) 双向邀请自动成交
  s.run('双修 @b', 'a', 'b');
  const mutual = s.run('双修 @a', 'b', 'a');
  assert.match(mutual.message, /双修共参大道/u);
  assert.equal(s.player('a').daily.dualCultivations, 2);
  assert.equal(s.player('b').daily.dualCultivations, 2);
});
