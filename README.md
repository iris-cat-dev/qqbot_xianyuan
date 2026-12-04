# QQ 群修仙游戏引擎

一个使用 Node.js 和 SQLite 实现的群聊修仙游戏核心。项目不绑定具体 QQ Bot 框架：宿主只需把群消息转换为事件对象，再发送引擎返回的文本。

## 功能

- 自动修炼、无问答突破、境界与排行榜；建号自动领取首份礼包
- 自由行动历练、修炼异象、连续剧情、适境掉落与场景图元数据
- 背包、装备、装备分解（预览/确认）、功法、商店、坊市翻页与玩家交易
- 悬赏到期自动结算、三幕分支秘境（含建议动作）、邪魔、战斗与积分兑换
- 灵庄、洞天福地（每小时自动积攒，上限 6 小时）、库存炼丹推荐、系统宗门、仙商坊市与拍卖
- 灵宠系统（商店、领养、喂养、出战/休息与战斗属性加成）
- 地图移动、玩家互动（双修邀请确认/拒绝/取消、道号或尾号选人）、仙缘与交友会
- 按群隔离玩家、世界、宗门和市场数据；内置输出排版与数字格式化
- 可选宿主模型生成历练场景、判定历练与秘境行动；内置 `game.host` 宿主协议封装与 TypeScript 类型声明

群聊入门指令为 `修仙` → `状态` → `突破` / `历练`。`修仙帮助` 展示入门玩法，`修仙进阶帮助` 展开完整指令。小境界突破必成且无冷却，大境界突破按成功率结算并冷却 60 分钟；闭关、出关指令仍可结算默认修炼收益。

## 运行要求

- 支持 `node:sqlite` 的 Node.js 版本
- 当前代码已在 Node.js `v25.6.1` 验证
- 无第三方运行依赖

## 获取与验证

```bash
git clone --branch feature/qqbot-games --single-branch https://github.com/iris-cat-dev/qqbot_xianyuan.git
cd qqbot_xianyuan
npm test
```

## 接入机器人

`createGame` 接收 SQLite 文件路径，并返回游戏实例：

```js
const { createGame } = require('.');

const game = createGame({
  databasePath: './runtime/xiuxian.sqlite'
});

async function handleGroupMessage(message) {
  const result = await game.handleMessage({
    groupId: String(message.groupId),
    userId: String(message.userId),
    nickname: message.nickname,
    text: message.text,
    targetId: message.targetId === undefined ? undefined : String(message.targetId)
  });

  if (result.handled) {
    await message.reply(result.message);
  }
}

// 机器人退出时释放 SQLite 连接。
process.once('SIGTERM', () => game.close());
```

宿主需要负责 QQ 消息监听、@对象解析和消息发送。`targetId` 只在切磋、赠送、双修等需要目标玩家的指令中传入。若宿主支持按钮，可将返回的 `choices` 显示为操作按钮，点击时原样发送对应 `command`；文字指令同样可用。

### 事件字段

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `groupId` | 是 | 当前群的字符串 ID |
| `userId` | 是 | 当前用户的字符串 ID |
| `text` | 是 | 原始指令文本 |
| `nickname` | 否 | 玩家首次进入时使用的昵称 |
| `targetId` | 否 | @目标用户的字符串 ID |
| `answer` | 否 | 当前历练、修炼异象或秘境中的自由行动传 `true`；历练也可发送 `历练 行动短句`，秘境也可发送 `秘境行动 行动短句` |

已识别的常规游戏指令（如帮助、查询、背包、退出等）即使携带 `answer: true` 也会优先按对应指令执行；秘境中明确提交自由行动可使用 `秘境行动 短句`。

### 返回结果

```js
{
  handled: true,
  message: '返回给玩家的文本',
  choices: [{ label: '状态', command: '我的状态' }],
  sceneImage: undefined,
  reviewRequest: undefined,
  error: undefined
}
```

- `handled: false`：消息不是游戏指令，宿主可以继续交给其他插件。
- `choices`：可选的 `{ label, command }` 数组，用于展示当前操作；按钮或历练动作编号以本次返回内容为准。
- `sceneImage`：可选的场景绘图元数据，用于宿主在历练或秘境场景落地时按需渲染远景图。
- `reviewRequest`：需要宿主模型判定时返回的结构化请求。
- `error`：模型不可用或返回格式无效时的稳定错误代码。

## 模型判定

创建实例时可以传入异步 `judge(request)`。引擎会把结构化请求交给该函数；函数必须返回符合 `request.schema` 的 JavaScript 对象，引擎会在结算前校验结果。`request.kind` 为 `adventure`（普通历练或修炼异象）或 `rift`（深入秘境）；历练还区分 `phase: 'scene'` 场景生成和 `phase: 'action'` 行动判定。突破不再调用模型。

`judge` 未配置时，`handleMessage` 会直接返回 `reviewRequest`，等待宿主完成模型调用。宿主使用原事件的 `groupId`、`userId`，以及请求中的 `kind`、`requestId`、`revision` 和模型返回的 `review` 调用 `resolveReview`。模型调用失败或格式无效不会结算本轮收益或伤害，可按回复中的指令续接；重复回写不会重复领奖。

## API

| 方法 | 用途 |
| --- | --- |
| `parseInput(event)` | 校验事件并判断是否为游戏指令；返回 `{ text }` 或 `null`，不结算状态 |
| `handleCommand(event)` | 同步处理指令；需要模型时返回 `reviewRequest` |
| `handleMessage(event)` | 处理指令，并在配置 `judge` 时自动完成异步判定 |
| `resolveReview(event)` | 提交宿主完成的历练或秘境判定 |
| `getPlayer(groupId, userId)` | 读取玩家当前状态 |
| `getPlayers(groupId)` | 读取本群全部玩家 |
| `getGuidance(groupId, userId)` | 读取修炼模式、收益速率、首礼包及突破条件；未建号返回 `null` |
| `getChoiceState(groupId, userId, targetIds?)` | 返回玩家、本群世界及指定目标玩家的 JSON 状态字符串，供宿主判断操作状态变化 |
| `host` | 引擎自带的 `GameHost` 协议封装（`protocol`、`parseInput`、`handleMessage`、`executeAction`、`context`、`feedback`、`resolveReview`、`getChoiceState`、`getSceneState`、`inspect`、`close`） |
| `close()` | 关闭 SQLite 连接 |

## 项目结构

```text
.
├── src/         # 游戏引擎、玩法模块、TypeScript 类型声明与宿主协议规则
├── data/        # 境界、物品、地图、秘境等静态数据
├── tests/       # Node.js 行为测试
├── .gitignore   # 本地依赖、环境变量和数据库忽略规则
├── package.json # 包入口与测试命令
└── LICENSE      # MIT 许可证
```

## 数据与安全

- SQLite 数据库包含群和玩家状态，请按业务数据管理，不要提交到 Git。
- `.gitignore` 已排除 `.env`、SQLite 数据库、`node_modules` 和系统临时文件。
- 模型请求包含当前游戏事实与行动；群 ID、用户 ID、昵称不进入判定内容。`getChoiceState` 是宿主状态快照，不应作为模型提示发送。
- 数据库文件及其 WAL/SHM 文件不允许使用符号链接。
- 可沿用现有 SQLite 存档：新增玩家与世界字段（如 `pets`、`pendingDismantle`、`dualRequests`）按需补齐，旧闭关按开始时间结算一次；原有钱包、背包和群数据保留。旧突破问答状态退役，待回写的 `kind: 'breakthrough'` 请求不再接受。

## 测试

```bash
npm test
```

测试覆盖输入边界、自动修炼与突破、自由历练与模型判定、三幕秘境、适境掉落、灵宠与战斗加成、装备分解、洞天福地积攒、商人坊市、系统宗门、炼丹、宿主协议边界、存量存档、资产原子性和群数据隔离。

## 许可证

[MIT](LICENSE) © 2023 Iris
