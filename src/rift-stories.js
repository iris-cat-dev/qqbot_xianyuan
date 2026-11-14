'use strict';
const assert = require('node:assert/strict');

const STORIES = [
  {
    id: 'bronze_city', title: '雾锁青铜城',
    opening: {
      title: '无名铜门',
      description: '雾中浮起一座倒悬的青铜古城。城铃每响一下，门前的影子就短一截。守门甲像抱着无字城印，低声问来者为谁而来；铜门上的六道锁纹却没有钥孔。'
    },
    branches: [
      {
        success: { title: '岁册显形', description: '铜门后的官署显出轮廓，案上岁册自行翻开，许多姓名却被抹去。无字城印与纸上空处隐隐呼应，侧殿还传来断续的报更声，似有人仍在守着百年前的一夜。' },
        mixed: { title: '借影入城', description: '门内只留下能容一人穿过的薄隙。照壁上的影子各持不同路引，伸手便会将来客的影子借走；空白路引随雾飘来，字迹却只在城铃将响未响时浮现。' },
        failure: { title: '失印沉井', description: '铜门隐入浓雾，脚下街巷忽然倒转。一枚残缺官印坠进枯井，井壁画着城门旧形；空中巡城灯火正一点点逼近，地砖间仍漏出可循的微光。' }
      },
      {
        success: { title: '城契中枢', description: '几条旧巷在钟楼下重合，古城的契印悬在断梁间。碑上写着“守城者亦为困城者”，城铃与碑文轮流明灭；藏门随之显现，门后却还有未散的百年回声。' },
        mixed: { title: '一夜两更', description: '钟楼同时报出两个时辰，城中灯影分成两列，各自指向不同的旧约。半张城契落在钟摆上，钟摆每动一次便少一行字，通往深处的阶梯正在缓缓收拢。' },
        failure: { title: '巡城禁令', description: '黑色铜符钉满街口，失序的城铃惊动了尘封禁令。钟楼下的藏门只剩一道亮缝，巡城灯火绕着它疾转；倒悬屋檐不断坠落，旧城正在把外来的气息往外推。' }
      }
    ],
    endings: {
      perfect: { title: '天钟复鸣', description: '天钟终于敲出完整的一声，空白岁册在钟鸣中显出旧名。灯影各归旧巷，青铜城那段被困住的长夜第一次有了天光。' },
      treasure: { title: '半卷城契', description: '残钟只敲出半记，散落城契中有一段旧约被照亮。古城仍藏着未说完的往事，藏门却在这一线天光里短暂开启。' },
      battle: { title: '夜禁重临', description: '铜符之间传来密集兵刃声，巡城禁令再次覆上钟楼。藏门退入雾中，城内的乱局随之涌到归途。' },
      loss: { title: '雾隐来路', description: '雾幕吞没了钟楼，破损城铃只剩越来越远的回声。旧城隐去名字，这一夜的城契与秘密仍留在倒悬街巷里。' }
    }
  },
  {
    id: 'broken_sword', title: '断剑归墟',
    opening: {
      title: '万剑无声',
      description: '天光落在一片断剑荒原上，剑尖全指向地下。中央石碑只刻半式剑诀，碑后的铁索却拴着一道没有兵刃的剑影。风过之处，断剑响起各不相同的旧主人姓名。'
    },
    branches: [
      {
        success: { title: '听剑长廊', description: '沉寂剑碑透出一线剑光，地下长廊随之显现。廊壁映着三代修士不同的出剑身法，尽头没有敌手，只有一柄裂刃横在鞘前，剑鸣中反复缺少最后一个音。' },
        mixed: { title: '残谱争鸣', description: '几段剑鸣互相牵制，碎裂剑谱在半空拼成又散开。铁索将两端断刃拉向不同方向，廊底有尚未断绝的灵脉，但每靠近一步，旧日交锋的回声就更清晰。' },
        failure: { title: '逆锋荒丘', description: '剑尖忽然倒转，荒原隆起层层逆锋。缺失的半式剑诀映在每片断刃上，却各有一处差错；铁索从地底拖来一块沉重剑鞘，远处的剑鸣正逐渐失控。' }
      },
      {
        success: { title: '无主剑池', description: '剑鸣汇入一口清澈剑池，池心的旧鞘不再指向任何主人。封着古藏的剑阵只剩一道未定锋意，池水同时映出护持与争夺两种旧事，等待来者写下新的回应。' },
        mixed: { title: '双锋悬桥', description: '剑池之上悬起两道锋芒，桥身恰在交错处，一侧照见剑诀，一侧照见剑主遗恨。古藏的封印已松，却不断被错拍的剑鸣重新牵紧。' },
        failure: { title: '旧战复起', description: '千柄断剑拼出昔日战场，旧鞘沉入池底，封藏石台被狂乱锋意包围。回声不再辨认来客，剑阵正在重演一场尚未结束的争斗。' }
      }
    ],
    endings: {
      perfect: { title: '归鞘不归主', description: '断刃的剑鸣终于补全，古鞘却没有再认旧主。荒原的锋意缓缓归池，一段以争夺开始的剑史在此留下新的终章。' },
      treasure: { title: '残锋留音', description: '剑鸣仍缺最后一拍，封藏石台却已从水下升起。风中留着半式剑诀的余音，归墟尚未平静，古藏只容这一瞬接近。' },
      battle: { title: '剑阵余战', description: '旧战的锋芒扫过悬桥，剑池在交锋声中裂成数道水纹。封藏石台再次沉降，残阵把尚未散尽的战意带到近前。' },
      loss: { title: '荒原封剑', description: '剑池沉入地下，荒丘上的断刃又一齐指向深处。半式剑诀在碑上黯去，只余铁索摇动，将这段未解的旧事重新封住。' }
    }
  },
  {
    id: 'tide_palace', title: '沉潮龙宫',
    opening: {
      title: '潮下迎客灯',
      description: '退潮后的石阶一直伸向海底，沉没龙宫的迎客灯却仍亮着。门前水影递来一张没有姓名的旧债契，宫内传出幼龙啼声；石阶每少一层海水，债契上的墨字就多一行。'
    },
    branches: [
      {
        success: { title: '水珀书殿', description: '迎客灯照开水珀书殿，旧债契的空白处浮出灾年赈济的记载。封着潮眼的珊瑚环与书页同频发亮，殿后一股暖流通向幼龙啼声传来的地方。' },
        mixed: { title: '倒潮回廊', description: '潮水被旧契拦住半边，回廊另一侧仍被海流倒灌。水珀书页散在鱼群间，珊瑚环缺了一角；灯火照得见前路，却照不清是谁在替百年前的债主收账。' },
        failure: { title: '沉船账窟', description: '石阶塌进一艘横卧的沉船，船腹挂满结晶债契。宫灯的光只从裂缝透下，旧账随潮水不停重写；一根连着宫门的锚链在船底绷得笔直。' }
      },
      {
        success: { title: '龙珠潮眼', description: '几道海流在龙珠潮眼前汇成清水，封藏的贝阙浮出海床。旧契最后一页写着“所欠者非金玉”，潮眼旁却留有一道与幼龙气息相合的空缺。' },
        mixed: { title: '贝阙半开', description: '贝阙只开一半，正潮与逆潮在门前相撞。被擦去的债主姓名短暂浮上龙珠，海水一旦回满便会将字迹冲散，宫灯也开始逐盏熄灭。' },
        failure: { title: '海账催还', description: '旧契化作黑色潮纹，封藏贝阙缩回海床。翻涌海流惊动了宫中守阵的气息，锚链在归路上紧绷，一场百年前的偿债风波正从深海追来。' }
      }
    ],
    endings: {
      perfect: { title: '潮平旧契', description: '龙珠照见旧契上真正的姓名，百年前的海账停止了重写。清潮漫过龙宫，迎客灯由幽蓝转为暖金，深处的啼声终于不再急促。' },
      treasure: { title: '贝阙一线', description: '海账尚有末页未明，贝阙却在交错潮汐中露出一道亮缝。宫灯只够照亮短暂的归途，龙宫的其余旧事仍沉在更深的海水里。' },
      battle: { title: '逆潮追灯', description: '宫灯沿回廊急速后退，旧契的黑色潮纹紧随其后。贝阙重新合拢，海中守阵的声息混着逆潮涌上归路。' },
      loss: { title: '再沉海账', description: '海水淹过最后一层石阶，龙宫的灯火在水下缩成细点。旧债契被潮纹卷回宫门，这段未解的海账又沉入下一次退潮之前。' }
    }
  },
  {
    id: 'ember_manor', title: '丹火遗府',
    opening: {
      title: '无烟古炉',
      description: '石府中摆着一座没有炉盖的古丹炉，炉内火焰结成小小人影。枯萎药园与炉火连着同一根地脉，丹童的旧影只问一句：“救这炉丹，还是救这片土？”炉边丹册有一页被烧成透明。'
    },
    branches: [
      {
        success: { title: '药园还青', description: '炉火与地脉间的争夺暂时止住，枯叶下面露出还未断绝的根系。透明丹页映出一种失传火候，药园深处却有一块不肯回暖的青石，石上刻着丹府最后的开炉日期。' },
        mixed: { title: '一脉两火', description: '地脉被分成冷热两股，药园的半边嫩芽与半边焦土相邻。古炉中一朵异火不断改变颜色，透明丹页时隐时现；冷热交界处藏着一条通往旧药库的窄缝。' },
        failure: { title: '焦土余根', description: '古炉的余焰散入地砖，药园表层只剩焦黑痕迹。几条药根却在石缝下发着微光，透明丹页的影子落进灰井，井底传来仍未熄灭的风火声。' }
      },
      {
        success: { title: '地火藏室', description: '地脉深处的藏室开启轮廓，古炉与药园在壁画中原是一体。炉心火种绕着封藏玉盒缓缓旋转，丹府最后的丹方只差一道尚未落定的火候。' },
        mixed: { title: '丹灰悬刻', description: '藏室的刻度停在冷热之间，旧丹方被烧成几片悬空丹灰。玉盒已经浮起，却仍牵着将断未断的地火脉，任何一处失衡都会让它再次沉入石中。' },
        failure: { title: '炉禁反涌', description: '压在地脉上的旧炉禁突然反涌，封藏玉盒被火网卷回深处。古府墙壁不断脱落，炉内留下的护府气息被惊醒，焦土下的风火声正向出口逼来。' }
      }
    ],
    endings: {
      perfect: { title: '一炉养山', description: '古炉与地脉终于同息，青石上封存的开炉日期不再跳动。遗府的火光照亮新芽，那道失传火候从此多了完整的注脚。' },
      treasure: { title: '丹灰余温', description: '地火仍有一缕紊乱，玉盒却已在灰烬间显露。透明丹页留下半行清晰批注，药园的新芽与古炉的余温都还在缓慢恢复。' },
      battle: { title: '护炉旧焰', description: '护府火焰越过焦土，失序炉禁在石廊中连成火网。玉盒退回地脉深处，古府最后的一轮护炉之势卷上归路。' },
      loss: { title: '火隐灰井', description: '余焰缩回灰井，透明丹页在风中散成细灰。药园与古炉重新沉寂，那道未完的火候仍埋在石府下面。' }
    }
  },
  {
    id: 'fallen_star', title: '星陨天台',
    opening: {
      title: '倒行星图',
      description: '孤峰上的天台悬着一幅倒行星图，地面每一块石砖都对应一颗已经陨落的星。巡天石像握着裂开的观星尺，尺影却指向空无一物的夜色；台心钟盘不停倒数一场早已发生的星雨。'
    },
    branches: [
      {
        success: { title: '失星归位', description: '倒行星图中有一颗失星重新显形，观星尺的断口与它遥遥相合。台下云海露出废弃观测台，几份残卷记录着同一场星雨，却把落星时间写成三个不同夜晚。' },
        mixed: { title: '双夜错盘', description: '星图停在两个夜晚之间，观星尺投出交叠的影子。钟盘放慢了倒数，却不肯归零；悬浮石砖下面藏着一条星砂轨迹，只在两道尺影重合时发亮。' },
        failure: { title: '盲星石阶', description: '星图隐去半边，云海翻到天台上方。碎裂观星尺的影子散成悬空石阶，钟盘仍在倒数；每一阶都留下不同的旧夜色，远处星雨的碎光正逐渐聚集。' }
      },
      {
        success: { title: '星核寂室', description: '观测台深处露出寂静星核，封藏石匣绕它缓慢运行。三个旧夜晚在壁上重叠，真正落下的那颗星却没有影子；钟盘最后一格指向石匣上的空缺。' },
        mixed: { title: '未落星雨', description: '星核与钟盘相隔一格，封藏石匣半明半暗。头顶聚集的星雨始终没有落下，星砂轨迹不断改写归路，残卷中的三种时辰还未完全吻合。' },
        failure: { title: '巡天失序', description: '星雨的旧影冲向天台，钟盘越过了本该停住的刻度。封藏石匣被碎光包围，巡天之阵重新启动，观星尺的残影正在云中追逐所有偏离轨迹的气息。' }
      }
    ],
    endings: {
      perfect: { title: '落星有期', description: '三个旧夜晚终于重合，倒行星图停回正确的时辰。星核的影子落在空缺石砖上，天台第一次记下那场星雨真正的日期。' },
      treasure: { title: '星隙暂明', description: '钟盘仍差一格，封藏石匣却在碎光之间显出轮廓。旧夜色留下可辨的星路，余下的时辰之谜还悬在天台云海上。' },
      battle: { title: '巡天余阵', description: '巡天旧阵横过云海，星雨的残影一路撞碎悬阶。石匣退回暗处，那场未落尽的星雨将失序的阵势带到近前。' },
      loss: { title: '星台失刻', description: '钟盘的刻字逐格熄灭，倒行星图又隐去半边。天台沉回云海，落星日期与封藏石匣都留在了错乱夜色之中。' }
    }
  },
  {
    id: 'paper_town', title: '槐阴纸镇',
    opening: {
      title: '无客迎灯',
      description: '一座纸扎小镇立在古槐根下，家家亮灯却没有脚步声。镇口提灯妇人影中夹着一页未送出的家书，纸人都向同一间空屋行礼；屋内摆着两盏灯，一盏照今夜，一盏照三十年前。'
    },
    branches: [
      {
        success: { title: '家书见字', description: '纸门后浮出家书的正文，笔迹像在等待一位从未归来的远行人。两盏灯的光照出不同镇街，古槐年轮里还压着寄信日期，空屋门槛上留有一只没有主人姓名的旧鞋。' },
        mixed: { title: '灯影借路', description: '今夜与旧年的镇街交错，家书只显出开头几字。纸人影子替来客铺出一段小路，路尽头的灯却会借走一个称呼；槐根下面隐约传来收信铃的轻响。' },
        failure: { title: '纸街夜闭', description: '纸门纷纷闭合，家书的字迹缩回灯影。风把镇街吹成一道狭窄折痕，槐根缠住旧日邮亭；空屋的两盏灯仍隔窗对望，纸铃声正在暗处聚成一片。' }
      },
      {
        success: { title: '邮亭双灯', description: '古槐下的邮亭同时亮起两盏灯，封藏木匣压着最后一封回信。今夜与旧年在亭口只隔一层薄纸，回信上的称呼仍空着，镇中灯火正等待这一段久悬的消息落定。' },
        mixed: { title: '未署回书', description: '回信只显出半页，木匣的锁纹与纸镇灯影互相牵扯。今夜的小路尚未断，旧年的风却已经吹进邮亭；收信铃每响一次，薄纸间的缝隙就窄一分。' },
        failure: { title: '夜巡纸铃', description: '纸铃穿过邮亭，未署名的回信卷回木匣。旧年街影压住了今夜归路，护镇的纸符纷纷立起，整座小镇正沿着槐根折向更深的长夜。' }
      }
    ],
    endings: {
      perfect: { title: '家书到夜', description: '收信铃终于响完一整声，两盏灯照出同一个安静夜晚。空白称呼在回书中显影，纸镇的灯火不再只为等候而亮。' },
      treasure: { title: '半封回书', description: '回书还缺最后一行，木匣却在两盏灯之间短暂开启。今夜归路留下温暖灯影，纸镇那段未完的牵念仍在槐叶间轻轻作响。' },
      battle: { title: '槐根夜巡', description: '护镇纸符越过邮亭，纸铃一路摇向今夜归路。木匣重新合拢，旧年积下的夜巡之势与槐风一同涌来。' },
      loss: { title: '灯归旧年', description: '今夜的灯先熄了一盏，纸镇沿槐根折回旧年。家书与回信都收进暗下的邮亭，收信铃留下未响完的半记。' }
    }
  }
];

const RIFT_STORY_IDS = STORIES.map(story => story.id);
const LEGACY_RIFT_STORY_ID = 'bronze_city';
const byId = new Map(STORIES.map(story => [story.id, story]));

function getRiftStory(storyId) {
  const story = byId.get(storyId);
  assert(story, `未知秘境故事：${storyId}`);
  return story;
}

function riftStoryScene(storyId, round, history) {
  const story = getRiftStory(storyId);
  if (round === 0) return { id: `${storyId}:opening`, ...story.opening };
  const outcome = history[round - 1].outcome;
  const scene = story.branches[round - 1][outcome];
  assert(scene, `秘境场景缺失：${storyId}/${round}/${outcome}`);
  return { id: `${storyId}:${round}:${outcome}`, ...scene };
}

function riftStoryEnding(storyId, score) {
  const story = getRiftStory(storyId);
  const kind = score >= 6 ? 'perfect' : score >= 5 ? 'treasure' : score >= 3 ? 'battle' : 'loss';
  return { id: `${storyId}:${kind}`, kind, ...story.endings[kind] };
}

module.exports = { RIFT_STORY_IDS, LEGACY_RIFT_STORY_ID, getRiftStory, riftStoryScene, riftStoryEnding };
