/* ============================================================================
 * 天梨翻翻看 — 规则引擎 + AI（JS 移植版）
 * 移植自 tl_flip_chess.py / tl_ai.py，规则逻辑保持一比一对应。
 *
 * 三条核心不变量（与 Python 版一致）：
 *   1. 定色阶段 (phase='SETUP') 只生成 reveal，禁止 move
 *   2. 地雷/军旗 生成 0 个 move，但参与被翻/被炸/被工兵、炸弹扫雷/被扛旗
 *   3. 扛旗前置：目标为已翻明敌旗 且 已清对方 3 雷
 *   4. 未翻开的棋子不可被碰/吃：任何子都只能「翻」暗子，不能走子踩暗子
 * ==========================================================================*/
(function (global) {
'use strict';

/* ─────────────── 常量 ─────────────── */
const RANK_VALUE = { '司令':9,'军长':8,'师长':7,'旅长':6,'团长':5,'营长':4,'连长':3,'排长':2,'工兵':1 };
const BOMB = '炸弹', MINE = '地雷', FLAG = '军旗', ENGINEER = '工兵';
const IMMOVABLE = new Set([MINE, FLAG]);

const PIECE_SETUP = [
  ['司令',1],['军长',1],['师长',2],['旅长',2],['团长',2],
  ['营长',2],['连长',3],['排长',3],['工兵',3],
  [BOMB,2],[MINE,3],[FLAG,1],
];
const PIECE_MAX = {}; PIECE_SETUP.forEach(([r,n]) => PIECE_MAX[r] = n);
// 图例顺序：司军师旅团营连排兵炸雷旗
const RANK_ORDER = ['司令','军长','师长','旅长','团长','营长','连长','排长','工兵',BOMB,MINE,FLAG];
// 全名表（2 字）：与 RANK_ORDER 对应
const SHORT = {
  '司令':'司令','军长':'军长','师长':'师长','旅长':'旅长','团长':'团长','营长':'营长',
  '连长':'连长','排长':'排长','工兵':'工兵', [BOMB]:'炸弹', [MINE]:'地雷', [FLAG]:'军旗',
};
const SIDE_CN = { R:'红', B:'蓝' };

/* ─────────────── 随机数（可播种） ─────────────── */
function mulberry32(a) {
  return function () {
    a |= 0; a = a + 0x6D2B79F5 | 0;
    let t = Math.imul(a ^ a >>> 15, 1 | a);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function shuffle(arr, rng) {
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    const t = arr[i]; arr[i] = arr[j]; arr[j] = t;
  }
  return arr;
}

/* ─────────────── 棋子 ─────────────── */
const P = (side, rank) => ({ side, rank });
const isBomb     = p => !!p && p.rank === BOMB;
const isMine     = p => !!p && p.rank === MINE;
const isFlag     = p => !!p && p.rank === FLAG;
const isEngineer = p => !!p && p.rank === ENGINEER;
const isMovable  = p => !!p && !IMMOVABLE.has(p.rank);
function pieceValue(p) {
  if (!p) return 0;
  if (p.rank in RANK_VALUE) return RANK_VALUE[p.rank];
  if (p.rank === BOMB) return -1;
  return 0;
}
/* AI 用的子力价值表（和 tl_ai.py MOVE_ORDER_VALUE 一致） */
const MOVE_ORDER_VALUE = {
  '司令':12,'军长':11,'师长':10,'旅长':9,'团长':8,'营长':7,
  '连长':6,'排长':5,'工兵':4,[BOMB]:6,[MINE]:1,[FLAG]:0,
};
const mval = p => p ? (MOVE_ORDER_VALUE[p.rank] || 0) : 0;

/* 10-21「稀缺资源溢价」——修补 MOVE_ORDER_VALUE 被当作子力价值用的偏差。
 *   mval 的设计目的是**大小链排序**（谁吃谁），不是估值：
 *     炸弹 6 = 连长 6、排长 5 > 工兵 4
 *   于是 evaluate 里「用小子兑掉敌方炸弹」只值 +1、甚至负值，
 *   而 _scoreCombat 按 MATERIAL_VALUE（炸弹220 vs 排长80）明明算它是 +70 的好棋。
 *   ⇒ 搜索越深，行为越被 evaluate 主导，玩家看到的「小子不去碰炸弹」（棋感 ③）
 *     就是这么来的。这里只补**差额**（保持 mval 主序不变）：
 *     炸弹 +1（唯一能吃司令的棋子，稀缺）／工兵 +1（排雷唯一手段）／
 *     排长·连长 −1（纯炮灰，留在场上没收益，拿去兑炸弹才回本）。
 *   ⚠ 炸弹**不能给到 +3**：给高了会把「炸弹兑司令」的净值压下来 —— 我损失的是
 *   炸弹，它越贵这桩交易越不划算，实测会把既有的「炸司令 > 调站位」断言翻面。 */
const SCARCE_VALUE = { [BOMB]: 1, '工兵': 1, '排长': -1, '连长': -1 };
const scarceVal = rk => SCARCE_VALUE[rk] || 0;

/* 「真实子力价值」表（和 tl_ai.py MATERIAL_VALUE 一致）。
 *   与 MOVE_ORDER_VALUE（走子序值，只用于大小链比较）区分开：
 *   算"兑子划不划算"必须用这个 —— MOVE_ORDER_VALUE 里司令12/炸弹6 相差仅 2 倍，
 *   而实际子力是 900 vs 220，差 4 倍多，用它算兑换会严重高估炸弹的价值。 */
const MATERIAL_VALUE = {
  '司令':900,'军长':700,'师长':500,'旅长':350,'团长':250,'营长':180,
  '连长':120,'排长':80,'工兵':110,[BOMB]:220,[MINE]:150,[FLAG]:0,
};
const matval = p => p ? (MATERIAL_VALUE[p.rank] || 0) : 0;

/* AI 用的「兵种信息价值」表（和 tl_ai.py INFO_WEIGHT 一致）
 *   翻出某兵种的内在信息价值：
 *     - 司令 9.0 / 炸弹 9.0：决定胜负的关键子，越早探明越好
 *     - 军旗 10.0：扛旗的目标，翻出 = 知道进攻方向（最高）
 *     - 工兵 8.5：扫雷唯一手段，必须保留/知晓位置
 *     - 地雷 7.5：封锁敌方工兵的钥匙
 *     - 排长 2.0：信息价值最低（小炮灰）              */
const INFO_WEIGHT = {
  '司令':9.0,'军长':8.0,'师长':6.5,'旅长':5.5,'团长':4.5,'营长':3.5,
  '连长':2.5,'排长':2.0,'工兵':8.5,[BOMB]:9.0,[MINE]:7.5,[FLAG]:10.0,
};

/* ─────────────── 棋盘 ─────────────── */
const K = (x, y) => x + ',' + y;
const unK = k => { const i = k.indexOf(','); return [+k.slice(0, i), +k.slice(i + 1)]; };

function makeBoard(layout) {
  const cells = new Set(layout.cells.map(c => K(c[0], c[1])));
  const campCells = new Set(layout.camp_cells.map(c => K(c[0], c[1])));
  const roads = new Map(), rails = new Map();
  for (const c of cells) { roads.set(c, new Set()); rails.set(c, new Set()); }
  for (const [a, b] of layout.roads) {
    const ka = K(a[0], a[1]), kb = K(b[0], b[1]);
    if (!roads.has(ka) || !roads.has(kb)) continue;
    roads.get(ka).add(kb); roads.get(kb).add(ka);
  }
  // 铁路：原始 layout.rails 保留供渲染画线；Board 内 rails 邻接表在行营处切断 —— 行营不出边也不进边
  //   防止工兵从外围绕过行营到对侧（铁路网是图，cut vertex 不够，必须物理割断）
  //   视觉上铁路线在行营 cell 边缘仍然显示（用 layout.rails 渲染）。
  for (const [a, b] of layout.rails) {
    const ka = K(a[0], a[1]), kb = K(b[0], b[1]);
    if (!rails.has(ka) || !rails.has(kb)) continue;
    if (campCells.has(ka) || campCells.has(kb)) continue;   // 行营处铁路不连
    rails.get(ka).add(kb); rails.get(kb).add(ka);
  }
  // 行营斜路（手游截图规则）：行营与周围 8 格互相连通，含 4 条斜线。
  // 斜线只存在于「行营 ↔ 其邻格」之间，两个普通格之间不能斜走。
  for (const c of campCells) {
    const [x, y] = unK(c);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      if (!dx && !dy) continue;
      const nb = K(x + dx, y + dy);
      if (!cells.has(nb)) continue;
      roads.get(c).add(nb); roads.get(nb).add(c);
    }
  }
  // 原始 layout.rails 供渲染用（行营处的边在 board.rails 已被切断，但视觉上要画出来）
  const rawRails = new Set();
  for (const [a, b] of layout.rails) {
    const ka = K(a[0], a[1]), kb = K(b[0], b[1]);
    if (!cells.has(ka) || !cells.has(kb)) continue;
    rawRails.add(ka < kb ? ka + '|' + kb : kb + '|' + ka);
  }
  return {
    cells, roads, rails, rawRails,
    redCells:  new Set(layout.red_cells.map(c => K(c[0], c[1]))),
    blueCells: new Set(layout.blue_cells.map(c => K(c[0], c[1]))),
    campCells,
  };
}
const isCamp = (b, c) => b.campCells.has(c);
const isRail = (b, c) => { const s = b.rails.get(c); return !!s && s.size > 0; };

/* ─── board 级派生缓存（10-21 P2-2 / P2-3）──────────────────────────────
 * cloneState 共享同一个 board（`board: st.board`），所以挂在 board 上的缓存
 * 能被整棵搜索树复用 —— 每局只算一次，而不是每个节点一次。 */
/** cell → 整数下标（配 cells[] 数组），给 BFS 的整数化实现用 */
function boardIndex(b) {
  let idx = b.__idx;
  if (!idx) {
    const cells = [...b.cells];
    const map = new Map();
    for (let i = 0; i < cells.length; i++) map.set(cells[i], i);
    idx = b.__idx = { cells, map, n: cells.length };
  }
  return idx;
}
/** cell → 半径 2 内的所有 cell（曼哈顿距离 ≤2，最多 13 格），给暗格密度用 */
function radius2Table(b) {
  let t = b.__nb2;
  if (!t) {
    const cells = [...b.cells];
    const pts = cells.map(unK);
    t = new Map();
    for (let i = 0; i < cells.length; i++) {
      const [x, y] = pts[i], list = [];
      for (let j = 0; j < cells.length; j++) {
        const [dx, dy] = pts[j];
        if (Math.abs(dx - x) + Math.abs(dy - y) <= 2) list.push(cells[j]);
      }
      t.set(cells[i], list);
    }
    b.__nb2 = t;
  }
  return t;
}

/* ─────────────── 状态 ─────────────── */
function newState(layout, drawLimit) {
  const board = makeBoard(layout);
  const st = {
    board,
    currentSide: 'R',
    phase: 'SETUP',
    lastFlippedSide: null,
    /* 24 轮定色：按「座位」记录各自上一次探出的颜色。
     *   同一方连续两次探出同色 ⇒ 该方执该色；不同人之间连出同色不定色。 */
    setupOwnLast: { R: null, B: null },
    setupColor: null,
    setupFlipped: new Set(),
    peekLog: [],
    cellPiece: new Map(),
    cellRevealed: new Map(),
    turnRevealed: false,
    turnMoved: false,
    redMinesCleared: 0,
    blueMinesCleared: 0,
    noCaptureStreak: 0,
    drawReason: null,   // 'agree' | 'fifty' | 'repeat' | 'chase' | 'strength'
    chase: null,        // 连续追杀同一敌子: {side, uid, count}
    rep: {},            // 重复走子计数: "side|a>b"(两格排序) -> 次数
    /* 阵亡流水 [side, rank]。这是 **Belief 配额的合法性根基**：
     * 信念配额 = 编制 − 已观测，而「已观测」必须包含"已翻明但已被吃掉"的子。
     * 只扫 cellPiece 会漏掉它们 —— 司令翻明后被吃，盘上看不见了，
     * 但"红方司令已阵亡"是**公开信息**（战斗双方必然都是明子，见 combat 注释）。 */
    dead: [],
    draw: false,
    winner: null,
    winReason: null,      // 'flag' | 'strength' | 'nomove' | 'draw'
    history: [],
    DRAW_STREAK_LIMIT: (drawLimit === undefined ? 50 : drawLimit),   // 翻翻棋规则：累计 50 步无吃子判和
    msg: '',
    lastMove: null,   // {src,dst,kind}
  };
  for (const c of board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  return st;
}

/* ─────────────── 初始随机铺子（行营空 · 全盘混排） ─────────────── */
function initialSetup(st, rng) {
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.setupFlipped.clear(); st.peekLog = [];
  st.phase = 'SETUP'; st.lastFlippedSide = null;
  st.setupOwnLast = { R: null, B: null }; st.setupColor = null;
  st.currentSide = 'R';
  st.redMinesCleared = st.blueMinesCleared = 0;
  st.noCaptureStreak = 0; st.draw = false; st.winner = null; st.winReason = null; st.history = [];
  st.drawReason = null; st.chase = null; st.rep = {};
  st.turnRevealed = st.turnMoved = false;
  st.lastMove = null;
  if (st.dead) st.dead.length = 0; else st.dead = [];   // 重开一局，陈年阵亡记录别留着

  const piecesFor = side => {
    const arr = [];
    for (const [rk, n] of PIECE_SETUP) for (let i = 0; i < n; i++) arr.push(P(side, rk));
    return arr;
  };
  // 混排：双方 50 子打乱，铺满全盘所有非行营格
  const spots = shuffle([...st.board.cells].filter(c => !isCamp(st.board, c)), rng);
  const pieces = shuffle([...piecesFor('R'), ...piecesFor('B')], rng);
  if (spots.length !== 50 || pieces.length !== 50) {
    throw new Error('混排需要 50 个非行营格/50 子，实为 ' + spots.length + '/' + pieces.length);
  }
  for (let i = 0; i < 50; i++) st.cellPiece.set(spots[i], pieces[i]);
}

/* ─────────────── 合法动作生成 ─────────────── */
function legalActions(st, side) {
  if (st.winner) return [];

  // 坑 1：定色阶段只生成 reveal（可翻任意暗子）
  if (st.phase === 'SETUP') {
    const out = [];
    for (const c of st.board.cells) {
      if (st.cellPiece.get(c) && !st.cellRevealed.get(c) && !st.setupFlipped.has(c)) {
        out.push({ kind: 'reveal', target: c });
      }
    }
    return out;
  }

  const out = [];
  // (a) 翻一张未翻格
  for (const c of st.board.cells) {
    if (!st.cellPiece.get(c)) continue;
    if (!st.cellRevealed.get(c)) out.push({ kind: 'reveal', target: c });
  }
  // (b) 走子：遍历「己方所有明子」——注意不限半场。
  //     棋子走进对方半场后仍然可以继续走（真实军棋没有"半场锁死"）。
  for (const src of st.board.cells) {
    const p = st.cellPiece.get(src);
    if (!p || p.side !== side) continue;
    if (!st.cellRevealed.get(src)) continue;
    if (!isMovable(p)) continue;          // 坑 2：地雷/军旗 0 move
    movesFrom(st, side, src, p, out);
  }
  return out;
}

function movesFrom(st, side, src, piece, out) {
  const tmp = [];
  // 公路：上下左右 1 格（行营另有斜线，见 makeBoard）
  for (const dst of st.board.roads.get(src)) tryStep(st, side, src, dst, piece, tmp);
  // 铁路：快行线。「行营内棋子只能走 1 步」由「行营不落在铁路上」天然保证，此处再判一次兜底
  if (isRail(st.board, src) && !isCamp(st.board, src)) {
    if (isEngineer(piece)) railSearchEngineer(st, side, src, piece, tmp);
    else railSearchStraight(st, side, src, piece, tmp);
  }
  // 同一起点同一个终点只保留一条（公路与铁路可能同时到达同一格）
  const seen = new Set();
  for (const a of tmp) {
    if (seen.has(a.dst)) continue;
    seen.add(a.dst);
    out.push(a);
  }
}

/* 普通棋子（司令…排长、炸弹）：铁路上只能「沿起点选定的那条直线」直行任意多格，
 * 不能直角拐弯、也不能掉头。中间碰到棋子（明/暗）或行营即被挡住，无法越过。
 * 所有生成的 action 都写成 orig -> 终点（一次铁路移动 = 一步）。 */
function railSearchStraight(st, side, orig, piece, out) {
  const [ox, oy] = unK(orig);
  for (const n1 of st.board.rails.get(orig)) {
    const [nx, ny] = unK(n1);
    const dx = nx - ox, dy = ny - oy;             // 选定方向（横或竖）
    tryStep(st, side, orig, n1, piece, out);
    if (railStop(st, n1)) continue;               // 第一格就被挡 → 只到这一格
    let cx = nx, cy = ny;
    for (;;) {
      const nxt = K(cx + dx, cy + dy);
      const nb = st.board.rails.get(K(cx, cy));
      if (!nb || !nb.has(nxt)) break;             // 这条直线铁路到头
      tryStep(st, side, orig, nxt, piece, out);
      if (railStop(st, nxt)) break;               // 撞到子/行营 → 停
      cx += dx; cy += dy;
    }
  }
}

/* 工兵：铁路上无阻挡时可走任意远，且**可以拐弯绕行**（沿连通铁路网 DFS 遍历）。 */
function railSearchEngineer(st, side, orig, piece, out) {
  const seen = new Set([orig]);                   // 全局去重：每个终点只生成一次
  const stack = [orig];
  while (stack.length) {
    const cur = stack.pop();
    for (const nxt of st.board.rails.get(cur)) {
      if (seen.has(nxt)) continue;
      seen.add(nxt);
      tryStep(st, side, orig, nxt, piece, out);
      if (railStop(st, nxt)) continue;            // 可到达，但不能穿过
      stack.push(nxt);
    }
  }
}
/* 铁路传播终止：该格有子（明/暗）或为行营 —— 暗格是原子动作，不能穿过 */
function railStop(st, pos) {
  return isCamp(st.board, pos) || st.cellPiece.get(pos) != null;
}

/* ── 主动进攻限制（用户规则）──
 * 1) 只有工兵/炸弹能扫雷：非工兵、非炸弹不许主动走进已明地雷
 * 2) 不能主动碰对方大子：非炸弹攻击方价值必须 ≥ 已明防守方价值
 * 3) 任何子都不能碰未翻开的棋子（暗子）—— 见 tryStep / doMove 主线拦截，
 *    暗子只能靠「翻」的动作揭示，不能靠走子碰吃 */
function canHit(atk, tgt) {
  if (isMine(tgt)) return isEngineer(atk) || isBomb(atk);  // 只有工兵/炸弹才能扫雷
  if (isBomb(atk)) return true;                   // 炸弹可主动碰任何已明子（战术换子）
  return pieceValue(atk) >= pieceValue(tgt);       // 不主动进攻强于己方的明子
}

function tryStep(st, side, src, dst, piece, out) {
  if (st.cellRevealed.get(dst)) {
    const tgt = st.cellPiece.get(dst);
    if (tgt && tgt.side === side) return;                       // 撞自己
    if (isCamp(st.board, dst) && tgt) return;                   // 行营保护
    if (tgt && tgt.side !== side && !isFlag(tgt) && !canHit(piece, tgt)) return;  // 小子不碰明大子 / 非工兵不碰雷
    if (tgt && isFlag(tgt) && tgt.side !== side) {              // 坑 3
      // 扛旗前置 = 已清「对方」3 雷。redMinesCleared 记的是红方雷被清数，
      // 蓝旗归蓝雷守 → 红方要查 blueMinesCleared
      const cleared = side === 'R' ? st.blueMinesCleared : st.redMinesCleared;
      if (cleared !== 3) return;
    }
    out.push({ kind: 'move', src, dst });
  } else {
    if (st.cellPiece.get(dst)) return;                          // 任何子都不能碰未翻开的棋子
    out.push({ kind: 'move', src, dst });                       // 走进暗空格（无子）
  }
}

/* ─────────────── 动作执行 ─────────────── */
function applyAction(st, side, action) {
  if (action.kind === 'reveal') return doReveal(st, action);
  return doMove(st, side, action);
}

function doReveal(st, action) {
  const pos = action.target;
  if (st.cellRevealed.get(pos)) return { ok: false, msg: '已翻明' };
  const piece = st.cellPiece.get(pos);
  if (!piece) return { ok: false, msg: '空格不可翻' };

  if (st.phase === 'SETUP') {
    if (st.setupFlipped.has(pos)) return { ok: false, msg: '该格已探过' };
    const s = piece.side;
    // 探过的子永久翻明：定色瞬间的明子分布就是双方的初始信息库，
    // 不允许"翻开后又扣回背面"造成位置错乱感
    st.cellRevealed.set(pos, true);
    st.setupFlipped.add(pos);
    st.peekLog.push([pos, s, piece.rank]);
    if (st.peekLog.length > 8) st.peekLog = st.peekLog.slice(-8);
    st.lastFlippedSide = s;

    /* 24 轮：定色必须是「同一方连续两次探出同色」，不是跨方连出同色。
     *   例：玩家翻红→AI 翻红 不定色；玩家再翻蓝、AI 再翻蓝 ⇒ AI 执蓝。
     *   只有某座位自己上一枚探出的颜色 == 本枚，才锁定该色并进入 PLAY。 */
    const actor = st.currentSide;
    if (!st.setupOwnLast) st.setupOwnLast = { R: null, B: null };
    if (st.setupOwnLast[actor] === s) {
      st.phase = 'PLAY';
      st.setupColor = s;
      st.setupOwnLast = { R: null, B: null };
      st.setupFlipped.clear();
    } else {
      st.setupOwnLast[actor] = s;
    }
    st.turnRevealed = true;
    st.history.push(action);
    return { ok: true, msg: '探色' };
  }

  st.cellRevealed.set(pos, true);
  // 这一手是翻子不是走子：若我方此前在追某个目标，追猎链在此中断
  if (st.chase && st.chase.side === st.currentSide) st.chase = null;
  // 和棋处理（12-31 修复）：翻子也是「无吃子」进度，旧版这里把它清零导致
  //   双方可以靠反复翻子/走子永远拖到终局也不判和。
  st.noCaptureStreak += 1;
  checkDraw(st);
  st.turnRevealed = true;
  st.history.push(action);
  return { ok: true, msg: 'reveal' };
}

function doMove(st, side, action) {
  const src = action.src, dst = action.dst;
  const attacker = st.cellPiece.get(src);
  if (!attacker || attacker.side !== side || !isMovable(attacker))
    return { ok: false, msg: '非法起点 / 子不可移动' };
  if (!st.cellRevealed.get(src)) return { ok: false, msg: '暗子不能走' };
  if (src === dst) return { ok: false, msg: '原地踏步' };

  if (st.cellRevealed.get(dst)) {
    const tgt = st.cellPiece.get(dst);
    if (tgt && tgt.side === side) return { ok: false, msg: '不能撞自己' };
    if (isCamp(st.board, dst) && tgt) return { ok: false, msg: '行营受保护' };
    if (!tgt) return plainMove(st, side, src, dst, action);
    if (isFlag(tgt) && tgt.side !== side) {
      // 同 tryStep：查的是「对方」雷被清数
      const cleared = side === 'R' ? st.blueMinesCleared : st.redMinesCleared;
      if (cleared !== 3) return { ok: false, msg: '未清完对方地雷，不能扛旗' };
      /* ⚠ 10-21 修：这里原本**没有 recordDead**。被扛掉的旗既离开棋盘、
       * 又不进 st.dead ⇒ 编制恒等式 `dead + 存活 ≡ 50` 永久少 1，
       * hiddenPool 的 derived 比真实暗格多一枚「永远不存在的旗」⇒ 自洽检查失败。
       * 症状在搜索里表现为：残局的信念池系统性虚增，所有摊销期望都被污染。
       * （这是第八轮加了不变量 B + hiddenPool 报警之后才抖出来的。） */
      recordDead(st, tgt);
      st.cellPiece.set(dst, attacker);
      st.cellPiece.set(src, null);
      st.winner = side;
      st.winReason = 'flag';
      st.history.push(action);
      st.lastMove = { src, dst, kind: 'move' };
      return { ok: true, msg: '扛旗胜' };
    }
    // 兜底：不能主动碰强于己方的明子 / 非工兵、非炸弹不碰雷（与 tryStep 同一规则）
    if (!canHit(attacker, tgt)) {
      if (isMine(tgt)) return { ok: false, msg: '只有工兵或炸弹才能扫雷' };
      return { ok: false, msg: '不能主动进攻强于己方的棋子' };
    }
    return resolveCombat(st, side, src, dst);
  }

  if (!st.cellPiece.get(dst)) return plainMove(st, side, src, dst, action);
  return { ok: false, msg: '没翻开的棋子不能碰' };
}

function plainMove(st, side, src, dst, action) {
  st.cellPiece.set(dst, st.cellPiece.get(src));
  st.cellPiece.set(src, null);
  st.cellRevealed.set(dst, true);       // 走进去后该格为明
  st.turnMoved = true;
  st.history.push(action);
  st.lastMove = { src, dst, kind: 'move' };
  st.noCaptureStreak += 1;
  checkDraw(st);
  notePlainMove(st, side, src, dst);    // 重复走子 / 追杀同一子 判和（翻翻棋规则）
  return { ok: true, msg: 'move' };
}

function resolveCombat(st, side, src, dst) {
  const a = st.cellPiece.get(src);
  const d = st.cellPiece.get(dst);
  if (!a || !d) return { ok: false, msg: '非法战斗' };

  const outcome = combat(a, d);
  // ⚠ 参加战斗的两枚必然都是明子：本规则下"未翻明的子不可被碰"，
  //   攻击暗格时会先把它翻明再判定（见 attackHidden）。因此记入 dead 是公开事件，
  //   不构成开图。
  if (outcome === 'A') {
    st.cellPiece.set(dst, a);
    st.cellPiece.set(src, null);
    recordDead(st, d);
    if (isMine(d)) onMineCleared(st, side);
  } else if (outcome === 'D') {
    st.cellPiece.set(src, null);
    recordDead(st, a);
  } else { // X
    st.cellPiece.set(src, null);
    st.cellPiece.set(dst, null);
    recordDead(st, a);
    recordDead(st, d);
    if (isMine(d)) onMineCleared(st, side);
  }
  st.turnMoved = true;
  st.history.push({ kind: 'move', src, dst });
  st.lastMove = { src, dst, kind: 'move' };
  if (d) { st.noCaptureStreak = 0; st.chase = null; st.rep = {}; }
  else { st.noCaptureStreak += 1; checkDraw(st); }
  return { ok: true, msg: outcome };
}

function recordDead(st, p) {
  if (!p) return;
  // 兜底：手构造的测试局面可能没有这个字段
  if (!st.dead) st.dead = [];
  st.dead.push([p.side, p.rank]);
}

function checkDraw(st) {
  const lim = st.DRAW_STREAK_LIMIT;
  if (lim !== null && lim !== undefined && st.noCaptureStreak >= lim) {
    st.draw = true; st.winReason = 'draw'; st.drawReason = 'fifty';
  }
}

/* ─────────────── 和棋规则（翻翻棋） ───────────────
 * ① 累计 DRAW_STREAK_LIMIT（默认 50）步双方互相不吃子 → 和棋；
 * ② 同一方在同一对格子之间重复走子（往返，不分方向）超过 REPEAT_LIMIT(5) 次 → 和棋；
 * ③ 同一方连续追杀同一枚敌子超过 CHASE_LIMIT(5) 步 → 和棋；
 * ④ 双方同意和棋（agreeDraw）。吃子会清空 ②③ 的计数。 */
const REPEAT_LIMIT = 5;
const CHASE_LIMIT = 5;
let PIECE_UID = 0;
function pieceUid(q) {
  // 棋子对象在 cloneState（Map 浅拷贝）间共享引用，uid 一旦挂上就稳定；
  // 存档/读档后 uid 丢失只会让追猎计数从头开始，无副作用。
  if (q._uid === undefined) q._uid = ++PIECE_UID;
  return q._uid;
}
function notePlainMove(st, side, src, dst) {
  if (st.winner || st.draw) return;
  // ② 重复走子：同一方在 A↔B 两格之间往返
  if (!st.rep) st.rep = {};
  const key = side + '|' + (src < dst ? src + '>' + dst : dst + '>' + src);
  st.rep[key] = (st.rep[key] || 0) + 1;
  if (st.rep[key] > REPEAT_LIMIT) {
    st.draw = true; st.winReason = 'draw'; st.drawReason = 'repeat'; return;
  }
  // ③ 追杀同一敌子：走完后我方能攻击到的敌明可动子
  const p = st.cellPiece.get(dst);
  if (!p || !isMovable(p)) { if (st.chase && st.chase.side === side) st.chase = null; return; }
  const tmp = [];
  movesFrom(st, side, dst, p, tmp);
  let bestUid = 0, bestVal = -1;
  for (const a of tmp) {
    const q = st.cellPiece.get(a.dst);
    if (!q || q.side === side || !st.cellRevealed.get(a.dst)) continue;
    if (!isMovable(q)) continue;                  // 军旗 / 地雷不可动，不算追杀
    const uid = pieceUid(q);
    // 上一手追的目标仍可攻击 → 继续追它；否则取价值最高的可猎目标
    const v = (st.chase && st.chase.side === side && st.chase.uid === uid) ? 1e9 : pieceValue(q);
    if (v > bestVal) { bestVal = v; bestUid = uid; }
  }
  if (!bestUid) {
    if (st.chase && st.chase.side === side) st.chase = null;
    return;
  }
  if (st.chase && st.chase.side === side && st.chase.uid === bestUid) st.chase.count += 1;
  else st.chase = { side, uid: bestUid, count: 1 };
  if (st.chase.count > CHASE_LIMIT) {
    st.draw = true; st.winReason = 'draw'; st.drawReason = 'chase';
  }
}
/* 双方同意和棋（提和/应和） */
function agreeDraw(st) {
  if (!st || st.winner || st.draw) return false;
  st.draw = true; st.winReason = 'draw'; st.drawReason = 'agree';
  return true;
}

/* A=攻胜 / D=防胜 / X=双亡 */
function combat(a, d) {
  if (isBomb(a) || isBomb(d)) return 'X';
  if (isMine(d)) return isEngineer(a) ? 'A' : 'D';
  const av = pieceValue(a), dv = pieceValue(d);
  if (av > dv) return 'A';
  if (av < dv) return 'D';
  return 'X';
}

function onMineCleared(st, side) {
  if (side === 'R') st.blueMinesCleared += 1;
  else st.redMinesCleared += 1;
}

/* ─────────────── 回合切换 / 判负 ─────────────── */
/* 残局死局裁决：双方都无工兵且无炸弹 → 谁都清不动对方旗区的雷，扛旗之路彻底封死。
 * 若此时双方旗区的 3 雷都还在（任一方旗门已开则仍可用走子扛旗决胜），
 * 按「子力总和」直接判胜，子和相等判和。避免无意义的空走把局面拖到判和线。 */
/* 17 轮核心修复：旧实现遍历 cellPiece 直接读**暗子** rank 算排雷能力与子力总和，
 *   与第 4/11 轮建立的不变量（hiddenPool / _modalPiece / _softTargets /
 *   _winningStructure 全用公开信息）正面冲突。搜索每步调它 600+ 次，等于给 AI
 *   开了「暗子里还有没有工兵/炸弹、暗子总子力谁高」的天眼；真人端也会凭暗子身份
 *   宣布胜负，双方无从解释。
 *
 *   公开信息下的**等价**推导（不读任何暗子身份，真实对局结论与旧版逐局一致）：
 *     - 双方工兵 3 + 炸弹 2 = 5 枚/方，共 10 枚排雷/炸雷资源；
 *     - 若明子与 st.dead 尚未观测齐这 10 枚，暗格中必至少还剩一枚 ⇒ 至少一方
 *       仍能排雷 ⇒ **绝不裁决**（也无需知道它属于谁，不偷看）；
 *     - 10 枚全部已观测 ⇒ 双方确定都失去排雷能力，此时「明子真实子力 +
 *       hiddenPool 暗子期望子力」全为公开量，而 hiddenPool 的暗子 multiset
 *       在真实对局中恒等于实际暗子 multiset ⇒ 裁决精确且零开图。 */
function checkStrengthWin(st) {
  if (st.winner || st.draw) return;
  /* ═══ 29 轮：一方可动子全灭 ⇒ 立即判负（winReason='annihilated'）═══
   *   判据纯公开信息：明子中可动子计数 + hiddenPool 推得该方剩余暗子数
   *   （编制 − 已明存活 − 阵亡，绝不读暗格真身）。
   *   此前只要对方还有明工兵/炸弹（rClear/bClear），下方 653 行直接 return，
   *   「子被吃完」的对局会被翻子动作拖着永不裁决；用户明确：
   *   一方子被吃完、或轮到走无棋可走（nomove，endOfTurn 已有），都是输。
   *   暗子未翻尽时不判负——翻出己方可动子还能复活，信息不完整不下结论。 */
  let rAlive = 0, bAlive = 0;
  for (const [c, p] of st.cellPiece) {
    if (p && st.cellRevealed.get(c) && isMovable(p)) {
      if (p.side === 'R') rAlive++; else bAlive++;
    }
  }
  if (rAlive === 0 || bAlive === 0) {
    const pool = hiddenPool(st);
    let rDark = 0, bDark = 0;
    for (const rk of RANK_ORDER) { rDark += pool.R[rk] || 0; bDark += pool.B[rk] || 0; }
    if (rAlive === 0 && rDark === 0) { st.winner = 'B'; st.winReason = 'annihilated'; return; }
    if (bAlive === 0 && bDark === 0) { st.winner = 'R'; st.winReason = 'annihilated'; return; }
  }
  if (st.blueMinesCleared >= 3 || st.redMinesCleared >= 3) return;   // 旗门已开 → 可扛旗决胜
  let rSum = 0, bSum = 0, rClear = false, bClear = false, dark = 0, revClear = 0;
  for (const [c, p] of st.cellPiece) {
    if (!p) continue;
    if (!st.cellRevealed.get(c)) { dark++; continue; }
    if (p.rank === ENGINEER || p.rank === BOMB) {
      revClear++;
      if (p.side === 'R') rClear = true; else bClear = true;
    }
    const v = pieceValue(p);
    if (p.side === 'R') rSum += v; else bSum += v;
  }
  if ((!rClear || !bClear) && dark > 0) {
    let deadClear = 0;
    for (const [S, rk] of (st.dead || [])) if (rk === ENGINEER || rk === BOMB) deadClear++;
    // 10 枚排雷/炸雷资源尚有未观察者 ⇒ 暗格中必还有 ⇒ 不能裁决
    if (deadClear + revClear < 10) return;
    // 10 枚全部已观测 ⇒ 暗格中绝无工兵/炸弹；暗子子力按公开池的期望计
    const pool = hiddenPool(st);
    for (const rk of RANK_ORDER) {
      const v = pieceValue(P('R', rk));
      rSum += (pool.R[rk] || 0) * v;
      bSum += (pool.B[rk] || 0) * v;
    }
  }
  if (rClear || bClear) return;
  if (rSum > bSum) { st.winner = 'R'; st.winReason = 'strength'; }
  else if (bSum > rSum) { st.winner = 'B'; st.winReason = 'strength'; }
  else { st.draw = true; st.winReason = 'draw'; }
}
const checkSearchStrengthWin = checkStrengthWin;   // 兼容别名（搜索与规则现已同源）

function endOfTurn(st) {
  if (st.winner || st.draw) return true;
  checkStrengthWin(st);
  if (st.winner || st.draw) return true;
  st.turnRevealed = false;
  st.turnMoved = false;
  const nxt = st.currentSide === 'R' ? 'B' : 'R';
  st.currentSide = nxt;
  const legal = legalActions(st, nxt);
  if (!legal.length) { st.winner = nxt === 'R' ? 'B' : 'R'; st.winReason = 'nomove'; return true; }
  return !!st.winner;
}

/* 搜索专用轻量回合切换：省略「无子可动判负」的全量走法生成（该分支在搜索中极罕见），
 * 只做子力死局裁决 + 换边 —— 每个模拟节点省下一次 O(全盘) 的 legalActions。 */
function endOfTurnLight(st) {
  if (st.winner || st.draw) return;
  checkStrengthWin(st);
  if (st.winner || st.draw) return;
  st.turnRevealed = false;
  st.turnMoved = false;
  st.currentSide = st.currentSide === 'R' ? 'B' : 'R';
}

/* 只看「吃子」类着法：走进已翻明的敌方子（含扛旗/排雷/换子）。
 * 与 legalActions 不同，不扫描翻格，专供静态搜索，成本更低。 */
function captureMoves(st, side) {
  const out = [];
  for (const src of st.board.cells) {
    const p = st.cellPiece.get(src);
    if (!p || p.side !== side || !st.cellRevealed.get(src) || !isMovable(p)) continue;
    const tmp = [];
    movesFrom(st, side, src, p, tmp);
    for (const a of tmp) {
      const tgt = st.cellPiece.get(a.dst);
      if (tgt && tgt.side !== side) out.push(a);
    }
  }
  return out;
}

/* ─────────────── 棋子存量统计（UI 存量条用） ─────────────── */
/* 返回每个兵种一行：total 固定编制、alive 仍在盘上、revealed 其中已翻明。
 * 已阵亡 = total - alive（存量条上画成暗格）。 */
function pieceInventory(st, side) {
  const alive = {}, revealed = {};
  for (const rk of RANK_ORDER) { alive[rk] = 0; revealed[rk] = 0; }
  for (const [c, p] of st.cellPiece) {
    if (!p || p.side !== side) continue;
    alive[p.rank] = (alive[p.rank] || 0) + 1;
    if (st.cellRevealed.get(c)) revealed[p.rank] = (revealed[p.rank] || 0) + 1;
  }
  return RANK_ORDER.map(rk => ({
    rank: rk, total: PIECE_MAX[rk],
    alive: alive[rk] || 0, revealed: revealed[rk] || 0,
  }));
}

/* ─────────────── 信念池（α-β 搜索的信念期望基础） ─────────────── */
/* 每方「仍在盘上且未翻明」的子按兵种计数。
 * 这是公开可推信息：编制 − 已明存活 − 公开阵亡（所有战斗/翻开都是公开事件），
 * 按真子聚合得到的正是这组数，不偷看任何具体格的身份。 */
/** 自洽失败是否已报过警（只报一次，避免搜索里刷屏） */
let _poolWarned = false;

function hiddenPool(st) {
  /* ⚠ 10-16 第四轮 P0-1/P0-2：旧实现是「遍历暗格，读它的 p.side / p.rank 计数」。
   *   这在方法上就是开图 —— AI 直接看见每个暗子的真实身份归属。
   *   正确写法是纯粹的公开信息推导：
   *
   *       剩余未观测[色][兵种] = 编制[兵种] − 已翻明存活 − 公开阵亡
   *
   *   三者分别是：开局公布、（眼睛看得到的）明子、记在 st.dead 里的战斗流水。
   *   数学上它与"暗格真实 multiset"恒等（每枚子必落且仅落于
   *   「明 / 暗 / 阵亡」三者之一），所以这条路径不损失任何精度。
   *
   *   st.dead 这一项是必须的：明子被吃掉后离开棋盘，若只扫 cellPiece，
   *   "已观测"会凭空减少，配额错误回归 —— 红司令开局翻明后被吃掉，
   *   remaining[RED]['司令'] 又变回 1，evaluate 会把一个不存在的司令算进未来。
   */
  const observed = { R: {}, B: {} };
  let nHiddenCells = 0;
  for (const [c, p] of st.cellPiece) {
    if (!p) continue;
    if (st.cellRevealed.get(c)) {
      // 已翻明 ⇒ 身份公开，读它不作弊
      observed[p.side][p.rank] = (observed[p.side][p.rank] || 0) + 1;
    } else {
      // 只读「这一格是暗的」，不读它是谁的、是什么 → 纯公开
      nHiddenCells += 1;
    }
  }
  for (const [S, rk] of (st.dead || [])) {
    observed[S][rk] = (observed[S][rk] || 0) + 1;
  }

  const derived = { R: {}, B: {} };
  let total = 0;
  for (const S of ['R', 'B']) {
    for (const rk of RANK_ORDER) {
      const v = Math.max(0, (PIECE_MAX[rk] || 0) - (observed[S][rk] || 0));
      if (v > 0) derived[S][rk] = v;
      total += v;
    }
  }
  /* ═══ 10-21 P1：自洽失败的处理方式改了 ═══════════════════════════════════
   * 旧实现在这里遍历暗格读 p.side / p.rank —— 那就是开图，
   * 和第四轮在 _softTargets 里修掉的是同一类 bug，而且更隐蔽：
   * 一旦触发，_revealExpected 的期望展开、所有基于信念池的评分
   * 全部建立在开图数据上，搜索安静地做出作弊决策，外部完全看不出来。
   *
   * 现在的行为（三选一，都不读暗子身份）：
   *   - strict 模式（HIDDEN_POOL_STRICT=1，测试专用）→ 直接 throw，让测试红
   *   - total > 暗格数 ⇒ 编制多了 ⇒ 按 RANK_ORDER 截断到暗格数
   *     典型场景：单测手工摆的残局（盘上只有 5 个子），保留信息量最大的部分
   *   - total < 暗格数 ⇒ 编制不够填 ⇒ 按现有比例补齐到暗格数
   *     多出来的份额归给「尚无任何公开线索」的兵种，均匀分布
   */
  if (total !== nHiddenCells && !_poolWarned) {
    _poolWarned = true;
    console.error('[tl_engine] hiddenPool 自洽失败（雅量该知道的总数对不上暗格数）→',
      { derivedTotal: total, nHiddenCells, dead: (st.dead || []).length });
  }
  if (total === nHiddenCells) {          // 局面自洽（真实对局必然如此）
    const pool = { R: derived.R, B: derived.B, nR: 0, nB: 0 };
    for (const v of Object.values(derived.R)) pool.nR += v;
    for (const v of Object.values(derived.B)) pool.nB += v;
    pool.exact = true;
    return pool;
  }
  if (W.HIDDEN_POOL_STRICT) {
    throw new Error(`hiddenPool 不自洽：derived=${total} ≠ 暗格数=${nHiddenCells}` +
      `（请检查局面是否手工拼错 / st.dead 是否漏记）`);
  }
  return _degradedPool(derived, total, nHiddenCells);
}

/** 自洽失败时的安全降级：**绝不读暗子的 side/rank**，只做数量上的再分配。 */
function _degradedPool(derived, total, nHiddenCells) {
  const pool = { R: {}, B: {}, nR: 0, nB: 0, exact: false };
  if (total > nHiddenCells) {
    // 编制多于暗格 ⇒ 名额超售，按兵种优先序从前往后发，发完为止
    let quota = nHiddenCells;
    for (const S of ['R', 'B']) {
      for (const rk of RANK_ORDER) {
        const v = derived[S][rk] || 0;
        if (!v || quota <= 0) continue;
        const take = Math.min(v, quota);
        pool[S][rk] = take;
        if (S === 'R') pool.nR += take; else pool.nB += take;
        quota -= take;
      }
    }
    return pool;
  }
  // 编制不够填 ⇒ 说明这些暗格里有公开信息无法解释的份额，按现有比例补齐
  const gap = nHiddenCells - total;
  for (const S of ['R', 'B']) {
    for (const rk of RANK_ORDER) {
      const v = derived[S][rk] || 0;
      if (!v) continue;
      pool[S][rk] = v;
      if (S === 'R') pool.nR += v; else pool.nB += v;
    }
  }
  // 无法解释的那部分摊到两色所有兵种上，保持"不知道"而不是"猜中了"
  const share = gap / (2 * RANK_ORDER.length);
  for (const S of ['R', 'B']) {
    for (const rk of RANK_ORDER) {
      pool[S][rk] = (pool[S][rk] || 0) + share;
      if (S === 'R') pool.nR += share; else pool.nB += share;
    }
  }
  return pool;
}

/* ─────────────── Belief 类（和 tl_ai.py Belief 一致） ─────────────── */
/* 在 hiddenPool 上加概率查询接口，给翻格评分用「按格信息价值」——
 *   只用公开可推的池子数据（编制 − 已明存活），不偷看任何具体格的身份。
 * 用法：const bel = makeBelief(st); bel.infoValue('R') bel.mineProb(opp) bel.threatExpectation(opp)
 * 注：每次状态变化都需重算（一次 hiddenPool O(N)，开销可忽略）。可选 cachedPool 复用上层预算内的池 ── */
function makeBelief(st, cachedPool) {
  const pool = cachedPool || hiddenPool(st);
  function hiddenCount(S) { return pool['n' + S] || 0; }
  function total(S) { return hiddenCount(S); }
  function prob(S, rk) {                                      // 该颜色暗格里"是某兵种"的概率
    const n = total(S);
    return n > 0 ? ((pool[S][rk] || 0) / n) : 0;
  }
  return {
    pool,
    hiddenCount,
    prob,
    mineProb:  S => prob(S, MINE),
    flagProb:  S => prob(S, FLAG),
    bombProb:  S => prob(S, BOMB),
    engProb:   S => prob(S, ENGINEER),
    /* 翻出"该颜色任一暗子"的期望信息收益（Σ P·INFO_WEIGHT）── */
    infoValue(S) {
      let v = 0;
      for (const rk in pool[S]) {
        if (pool[S][rk] > 0) v += prob(S, rk) * (INFO_WEIGHT[rk] || 0);
      }
      return v;
    },
    /* 对方暗格里"高威胁兵种"（地雷/军旗/炸弹/工兵）的期望权重 ── */
    threatExpectation(S) {
      return prob(S, MINE)    * (INFO_WEIGHT[MINE]    || 0)
           + prob(S, FLAG)    * (INFO_WEIGHT[FLAG]    || 0)
           + prob(S, BOMB)    * (INFO_WEIGHT[BOMB]    || 0)
           + prob(S, ENGINEER)* (INFO_WEIGHT[ENGINEER]|| 0);
    },
  };
}

/* ─────────────── 21 轮：暗子身份概率推算 & 炸弹公开状态 ───────────────
 * 本变体 50 子打乱铺满全部非行营格，**没有任何位置先验**：对任意单个暗格，
 * 它是某兵种的概率严格等于「该兵种剩余未翻明枚数 / 该方暗格总数」。
 * 因此残局只剩几张暗子时，剩余身份集合会自然收敛到近乎确定（例如只剩 2 张、
 * 池里 1 炸弹 + 1 地雷 ⇒ 这 2 格必是炸弹与地雷，但仍无法定位到哪一格）。
 * 唯一信息源是公开账本 hiddenPool = 编制 − 已翻明存活 − 公开阵亡，绝不读暗子身份。 */
function hiddenBelief(st) {
  const pool = hiddenPool(st);
  const perSide = {};
  for (const S of ['R', 'B']) {
    const n = pool['n' + S] || 0;
    const list = RANK_ORDER.filter(rk => (pool[S][rk] || 0) > 0)
      .map(rk => ({ rank: rk, count: pool[S][rk], prob: n > 0 ? pool[S][rk] / n : 0 }))
      .sort((a, b) => b.prob - a.prob || b.count - a.count);
    perSide[S] = { n, list, top: list[0] || null, exact: !!pool.exact };
  }
  return { exact: !!pool.exact, perSide, pool };
}

/** 某方炸弹的公开状态（hidden = 尚未翻出的炸弹；wiped = 明+暗皆无）。 */
function bombStatus(st, side, cachedPool) {
  const pool = cachedPool || hiddenPool(st);
  const hidden = pool[side][BOMB] || 0;
  let visible = 0;
  for (const [c, p] of st.cellPiece) {
    if (p && p.side === side && isBomb(p) && st.cellRevealed.get(c)) visible++;
  }
  return { hidden, visible, live: hidden + visible, allKnown: hidden === 0, wiped: hidden + visible === 0 };
}

/* ─────────────── 布局：5 列 x 12 行（经典翻翻棋盘），与 tl_flip_chess.py 完全一致 ─────────────── */
function demoLayout() {
  const cells = [], reds = [], blues = [], camps = [];
  for (let x = 0; x < 5; x++) for (let y = 0; y < 12; y++) cells.push([x, y]);
  for (let x = 0; x < 5; x++) for (let y = 0; y < 6; y++) reds.push([x, y]);
  for (let x = 0; x < 5; x++) for (let y = 6; y < 12; y++) blues.push([x, y]);
  [[1,2],[2,3],[1,4],[3,2],[3,4],[1,7],[1,9],[2,8],[3,7],[3,9]]
    .forEach(c => camps.push(c));
  const roads = [], rails = [];
  // 公路（慢行线）：全盘正交相邻；行营的 8 邻斜路在 makeBoard 里补
  //   用户规则补充：中腹两侧 (1,5)↔(1,6)、(3,5)↔(3,6) 不放公路，跨中线只能走中腹短铁路 (2,5)↔(2,6) 或绕 (1,5)→(2,5)→(2,6)→(3,6)
  for (let x = 0; x < 4; x++) for (let y = 0; y < 12; y++) roads.push([[x, y], [x + 1, y]]);
  for (let x = 0; x < 5; x++) for (let y = 0; y < 11; y++) {
    if ((x === 1 || x === 3) && y === 5) continue;        // 用户规则：(1,5)↔(1,6)、(3,5)↔(3,6) 不该有公路（仅中线 x=2 通）
    roads.push([[x, y], [x, y + 1]]);
  }
  // 铁路（快行线）：横 4 条（每方「前线」+「底线」：y=1,5,6,10）
  //   ＋ 纵 2 条（左锋线 x=0 / 右锋线 x=4）。
  //   「行 0↔1」「行 10↔11」「第 3 列（x=2）」全部是**公路**（默认正交相邻，不加快行线）。
  //   四角竖向段也是公路：(0,0)-(0,1)、(4,0)-(4,1)、(0,10)-(0,11)、(4,10)-(4,11)
  //   —— 首末行（旗雷区）整体只有慢行公路，外锋线铁路只覆盖 y=1..10。
  for (const k of [1, 5, 6, 10]) for (let x = 0; x < 4; x++) rails.push([[x, k], [x + 1, k]]);
  rails.push([[2, 5], [2, 6]]);                                // 用户规则：中腹短铁路
  for (let y = 1; y < 10; y++) {
    rails.push([[0, y], [0, y + 1]]);
    rails.push([[4, y], [4, y + 1]]);
  }
  return { cells, red_cells: reds, blue_cells: blues, camp_cells: camps, roads, rails };
}

/* ─────────────── AI：分层加权的启发式 + 2 层前瞻（移植并强化自 tl_ai.py） ─────────────── */
/* 状态浅拷贝（棋盘对象共享只读）：供 AI 前瞻模拟用，不污染真实局面 */
function cloneState(st) {
  return {
    board: st.board,
    currentSide: st.currentSide,
    phase: st.phase,
    lastFlippedSide: st.lastFlippedSide,
    setupOwnLast: st.setupOwnLast ? { R: st.setupOwnLast.R, B: st.setupOwnLast.B } : { R: null, B: null },
    setupColor: st.setupColor || null,
    setupFlipped: new Set(st.setupFlipped),
    // ⚠ peekLog 必须新数组（10-21 P0）：doReveal 的 SETUP 分支会 st.peekLog.push()，
    //   兄弟子树共用同一引用会把 A 分支的定色流水混进 B 分支的信念里。
    //   目前 peekLog 只喂 UI 的定色历史，尚不参与评分 —— 纯属排雷，不是救火。
    peekLog: st.peekLog.slice(),
    cellPiece: new Map(st.cellPiece),
    cellRevealed: new Map(st.cellRevealed),
    turnRevealed: st.turnRevealed,
    turnMoved: st.turnMoved,
    redMinesCleared: st.redMinesCleared,
    blueMinesCleared: st.blueMinesCleared,
    noCaptureStreak: st.noCaptureStreak,
    drawReason: st.drawReason || null,
    // ⚠ 引用类型一律新建：搜索分支会各自改 chase / rep，共用会让兄弟子树互相污染
    chase: st.chase ? { side: st.chase.side, uid: st.chase.uid, count: st.chase.count } : null,
    rep: st.rep ? Object.assign({}, st.rep) : {},
    // ⚠ 必须新数组：`dead` 会被搜索分支各自追加，共用同一个引用会让
    //   兄弟子树互相污染（A 分支里阵亡的子，回到 B 分支还留在名单里）。
    dead: st.dead ? st.dead.slice() : [],
    draw: st.draw,
    winner: st.winner,
    winReason: st.winReason,
    history: [],
    DRAW_STREAK_LIMIT: st.DRAW_STREAK_LIMIT,
    msg: st.msg,
    lastMove: st.lastMove,
    /* 该状态所用的「一致世界」（cell → piece）。真实状态没有这个字段（null）；
     * 搜索基态与所有克隆共享同一副牌 —— 见 _applyWorld / _conditionWorld。 */
    __w: st.__w || null,
  };
}

const W = {
  FLAG_CAPTURE: 1_000_000,
  MINE_BY_ENGINEER: 800,
  MINE_BY_BOMB: 520,        // 炸弹扫雷：工兵已耗尽时的满额值（见 MINE_BY_BOMB_LIVE）
  MINE_BY_BOMB_LIVE: 100,   // 我方还有排雷能力时的炸雷分：必须 < 兑师长(140)，否则抢走炸弹
  BOMB_MINE_HOLD_PEN: 120,  // 31 轮：敌司令/军长还在（公开账本未见阵亡）时炸雷硬罚——
                            //   炸弹与雷同归于尽后对大子的威慑就没了，雷留给工兵挖
  ROOT_BOMB_MINE_HOLD_PEN: 120, // 根层硬罚（不经 inst clamp，同 ROOT_BOMB_WASTE_PEN 口径）
  EVAL_SCARCITY_K: 1.0,     // 稀缺资源溢价系数（0=关闭，用于 A/B）
  /* ── 10-21 第九轮：暗子期望子力用哪张表（A/B 开关）─────────────────────────
   * 评审建议「暗池期望应该用 MATERIAL_VALUE（真子力）而不是 MOVE_ORDER_VALUE（排序值）」。
   * 方向对一半：**两张表的绝对量级差 39.6 倍**（开局每边暗池 MOVE 口径 151 /
   * MATERIAL 口径 5980），直接换表会把评估里最大的一项顶到 ~6000，而其它项
   * （清雷 55/颗、旗暴露 180、工兵资源 14）都还是几十的量级 ⇒ 整份评估被暗池绑架。
   * 所以这里只换**形状**（相对权重），用 HIDDEN_MAT_K 把总量拉回原量级：
   *     K = 151 / 5980 = 0.02525
   * 归一化后各兵种的变化（MOVE → MATERIAL×K）：
   *     司令 12→22.7  军长 11→17.7  师长 10→12.6  旅长 9→8.8
   *     团长 8→6.3    营长 7→4.6    连长 6→3.0    排长 5→2.0
   *     工兵 4→2.8    地雷 1→3.8    炸弹 6→5.6
   * ⚠ 注意这是**反直觉**的：换表之后炸弹(6→5.6)和工兵(4→2.8)反而**变便宜**了，
   *   真正变贵的是司令/军长/地雷。评审里「AI 会低估翻出炸弹的价值、换表后会更渴望
   *   翻炸弹」的推论是反的 —— MOVE_ORDER 已经是"扁平"表（炸弹 6 ≈ 连长 6），
   *   MATERIAL 相对司令反而更集中。要不要换，交给 A/B，别靠想。 */
  HIDDEN_MATERIAL: 1,        // 0=MOVE_ORDER_VALUE（旧） 1=MATERIAL_VALUE×EVAL_MAT_K（现：明/暗统一真实子力）
  HIDDEN_MAT_K: 0.02525,     // 归一化系数：让换表后开局暗池总量与换表前一致
  /* 真实子力归一化系数（与 HIDDEN_MAT_K 同值）——明子与暗池必须同口径。
   * 16 轮核心修复：旧 evaluate 用 MOVE_ORDER_VALUE 当子力，那是**大小链排序值**，
   * 炸弹 6 ≈ 连长 6、司令 12 只是炸弹的两倍 ⇒ 「司令主动撞炸弹」在叶子上被算成
   * 净赚 +5，「炸弹炸军长」只值 +4，而驻守行营的大子静态分却高达 39~77。
   * 实战审计（2 局 160 步）出现连续 12 步不吃贴脸团长、连续 9 步不炸贴脸军长。
   * 改用 MATERIAL_VALUE × K 后全盘子力总量仍 ≈151（与其余评估项同量级），而
   * 交换定价正确：炸司令 +17.1、军长吃团长 +11.4、司令撞炸弹 −17.1。 */
  EVAL_MAT_K: 0.02525,
  MINE_GATE_OPEN: 600,      // 这一颗清完 = 对方 3 雷全清，旗门大开（工兵/炸弹共用）
  // ⚠ 10-18：BOMB_TRADE / BOMB_TRADE_K 原先在 W 里**定义过两次**（这里 150/8，
  //   下面又 220/9），对象字面量后者覆盖前者 —— 是个静默的配置陷阱。
  //   已删除这里的重复定义，只保留下面那一份（值见下方注释）。
  EAT_WIN: 120,
  EAT_WIN_K: 12,
  EAT_LOSE_PENALTY: -400,
  REVEAL_BASE: 45,
  REVEAL_POS_K: 0,           // 翻格位置价值总开关（0=关；1=按下述两个权重启用）
  REVEAL_POS_CENTER: 3,      //   中腹梯度：距中心(2,5.5)每近 1 格加 3，最多 +18
  REVEAL_POS_NEAR: 8,        //   每个「已翻明」的邻格 +8
  REVEAL_NEAR: 38,
  APPROACH_K: 34,
  /* 炸弹追杀已明敌大子（司令/军长/师长）：旧实现只有工兵有 _approachBonus，
   * 炸弹除「贴脸正好能碰」外无走位导向，且 CAMP_LEAVE=55 把它钉在行营里 ⇒
   * 实战中炸弹长期不进入可炸司令的位置。标定：定向推进 5/6（K=20/40/80 同分），
   * A/B 自对拍 7-6-5 噪声内；实战 160 步内炸司令 0→2 次。默认 20。 */
  BOMB_HUNT_K: 20,
  MOVE_FORWARD: 30,
  MOVE_GUARD: 18,
  HIDDEN_STEP: 70,
  RANDOM_JITTER: 12,
  /* 用户打法总结出的策略权重 */
  /* ── 10-21 重构：CAMP_ENTER/CAMP_MID_BONUS **大幅降权**，CAMP_LEAVE 反向提高 ──
   *   用户反馈⑤⑥："经常在不同的相邻行营间跑来跑去" / "轻易离开行营"。
   *   这不是玄学，是纯算术：旧值下两步循环 A营→平地→B营 的净收益
   *       −CAMP_LEAVE(25) + CAMP_ENTER(55) + mval×1.5(≤18) + CAMP_MID_BONUS(34)
   *     = +48（进中营时 +82）⇒ **换营地永远赚**，AI 于是永不停歇地挪窝。
   *   实测 4 局 585 步：进营 97 次、出营 91 次 —— 几乎 1:1，正是这条在驱动。
   *
   *   根治办法不是调数，是**换计数口径**：占营的价值改由静态评估 EVAL_CAMP /
   *   EVAL_CAMP_CENTER（**状态量**，穿梭前后差≈0 → 净 0）承担，动作分只留一点点
   *   "引导浅层搜索发现这个位置"的余量。这样"换营地"自动变成净亏。
   *   （与 10-15 的教训同源：把动作分当持久价值注入 = 同一件事算两遍。）
   *   自检：新值下 −55 + (20 + 12×1.0 + 22) = −1 ≤ 0 ✓ test_engine.js 锁死。 */
  CAMP_ENTER: 0,        // 一步进空营：归零 —— 见上方注释（价值全交给静态 EVAL_CAMP）
  CAMP_LEAVE: 40,       // 离营暴露惩罚 —— 必须 > 两步基线 2×(MOVE_FORWARD×0.5)=30
  RAIL_EXPOSE: 6,       // 大子站铁路直线的小惩罚（只破平局，不弃铁路机动）
  SETUP_CENTER: 24,     // 定色优先翻中腹（含营旁），建立信息优势
  /* ── 上一轮加强（保留）── */
  RAIL_BONUS: 14,       // 普通子走铁路终点的偏好：快行线机动加分（残局不避铁路）
  FLAG_APPROACH_K: 5,   // 接近对方已明军旗的评分（扛旗路径）
  EV_K: 18,              // 暗子攻击期望值 → 分 的换算
  HIDDEN_FLAG_GAIN: 30,  // 吃到暗旗（引擎不判胜，仅占格+锁死对方扛旗路）
  REPEAT_PENALTY: 55,    // 重复走同一来路 / 原路折返的惩罚（防抖动）
  HUNGER_PUSH: 120,      // 饥饿状态（连续空走→判和线）下吃子的额外推动力
  /* ── α-β + 信念期望（中等强度核心）── */
  AB_DEPTH_DARK: 12,     // 暗子 ≥ 此数 → 搜索深度 2；更少（残局分支小）→ 深度 3
  AB_ROOT_K: 12,         // 根层展开候选数
  /* 13 轮：**首层必须保证能搜完**。实测（280ms 预算，5 个中局局面）有 1/5 的步数
   *   连最浅一层都被预算截断 → `ranked` 为空 → 掉进 `return acts[0]`，等于按着法
   *   生成顺序随机走子（40~80ms 预算下 100% 如此，自博弈 8 局全部零吃子和棋）。
   *   首层只用更窄的候选集（战斗桶全留 + 每桶 top），把"至少有一层完整结果"这件事
   *   变成硬保证；深层迭代仍用 AB_ROOT_K 的全宽度。 */
  AB_ROOT_K_FIRST: 7,    // 迭代深化**第一层**的根候选数（只影响极低预算时的兜底质量）
  /* 01-01 第 18 轮：**深层根窄化**（实测证否 → 默认关闭，保留开关与数据）。
   *   动机：实测（AB_TIME_MS=280，seed1）中局每步 depth2 只花 20~100ms，depth3 要
   *   >260ms（根候选 ~20 × 内部 15 叉）⇒ 38/40 步的 depth3 整层被截断丢弃，
   *   每步 ~200ms 白烧（_tmp/probe_depth.js）。
   *   做法：d≥3 层只重搜上一层 base 分 top-K 的候选（标准 ID 窄化）。
   *   ⚠ 实测 `_ab13.js 2 900 --feat AB_ROOT_K_LATER=8:0`（4 局）：0 胜 3 负 1 和（净 −3）。
   *     窄化漏掉了「浅层排后、深层更优」的候选；砍根候选换深度不划算，别再试。
   *     （想省根层成本请用 PVS：空窗口验证失败再全窗口重搜，保证一个候选都不丢。）
   *   AB_ROOT_K_LATER=0 关闭。 */
  AB_ROOT_K_LATER: 0,    // d≥AB_ROOT_K_LATER_DEPTH 层根候选数（按上一层 base 分取 top）
  AB_ROOT_K_LATER_DEPTH: 3,
  /* 层自适应翻子样本数（默认关，未做强度 A/B）：深层把根层翻子期望的样本从
   *   REVEAL_SAMPLES(3)+TAIL(4) 降到 1+1。实测（280ms，seed1，40 步）22/40 步能到
   *   depth3（现状 0/40），但精度换深度的棋力收益未验证 ⇒ 默认 0 不动。 */
  REVEAL_ROOT_DEEP_DEPTH: 0,   // 0=关；=3 表示 d≥3 层根翻子用 REVEAL_SAMPLES_DEEP
  REVEAL_SAMPLES_DEEP: 1,
  REVEAL_TAIL_REPS_DEEP: 1,
  AB_TOP_K: 8,           // 内部节点展开候选数（最浅层 +4 多看几个）
  AB_REVEAL_K: 2,        // 每节点最多保留的翻格候选数（其余剪掉）
  /* ── 杀手着法 / 历史启发：**实测无效，已撤除**（11-03 第十三轮）────────
   *   动机：本引擎没有置换表、没有 killer、没有历史信息，内部节点只靠 _scoreRaw
   *   排一次序就砍到 top-K ⇒ 同一深度上"上次刚剪过枝的安静着法"在别的节点里
   *   又要重搜。理论上 killer 应该能救回这部分。
   *   实测（10 个中局局面，killer 命中 428 次/步，说明它确实在起作用）：
   *     节点数 605 → 605（**零变化**），单步耗时 552 → 1287ms（+133%）。
   *   即：**排序更好了，但一个节点也没少**。原因是这个搜索本来就只有 3 层深、
   *   每节点候选被 cap 砍到 12 个，剪枝收益空间极小；而 killer 要按字符串 key
   *   扫一遍 acts 列表，纯开销。详见「第十三轮搜索结构审计.md」。
   *   ⚠ 换更细的着法编码（整数 key）能省掉字符串开销，但节点数为零变化说明
   *     瓶颈根本不在这里 —— 别再往这个方向投时间。 */
  REVEAL_MIN: 52,        // 信息分低于此的翻格在内部节点直接剪掉（剔除无意义翻角）
  /* 34 轮：2200 → 4200。800ms 时间预算下 2200 节点先于时间触顶 ⇒ 静态降级
   *   太早、depth4 没节点可用；翻倍让「多推理几步」真的落到树上。
   *   棋力是否净赚由 _ab13 --feat AB_NODE_CAP=4200:900 定夺。 */
  AB_NODE_CAP: 4200,     // 单步节点预算：超出 → 静态评估降级
  /* 单步时间预算（交互 2s 落子延迟）。19 轮 280 → 340：
   *   PVS + REVEAL_NODE_DEPTH=3 之后绝大多数步 100~160ms 就完成 depth 3，剩下 ~10%
   *   的重局面（分支特别多 / 多个翻子候选与最优几乎并列、PVS 反复重搜）在 280ms
   *   内差一口气被截断退回 depth 2。实测（`_tmp/probe_depth4.js 3 30`，温度 0）：
   *     AB_TIME_MS=280 → depth3 75/90、截断 8~9
   *     AB_TIME_MS=340 → depth3 82/83 个对局步、截断 1，avgMs 152（仍 < 0.2s）
   *   340ms 仍远低于 2s 交互延迟，且只有重局面才会真的用满。
   * 34 轮（用户要求「多推理几步」）：340 → 800。340ms 时中局 depth3 已基本收满
   *   （82/83），深度再往上要靠节点预算配合；交互落子上限 2s，800ms 仍无感。
   *   ⚠ 本键唯一定义在此，勿在上方重复定义——W 重名键后者覆盖前者不报错。 */
  AB_TIME_MS: 800,       // 单步时间预算（交互 2s 落子延迟）
  /* ⚠ 时间止损粒度：上面 ID_TIME_MUL 那种"要不要加深"可以用粗粒度，
   *   但**硬止损必须细** —— 每个 α-β 节点的成本差异极大，查钟间隔 64 个节点时
   *   实测能把 280ms 预算跑成 2.1s。10-21 收紧到每 16 节点查一次（& 15）。 */
  /* ── 迭代深化（本轮加强：中盘搜更深，少走 2~3 步后的漏着）── */
  AB_DEPTH_MIN: 2,        // 迭代深化的**目标**起始深度（第一层完整结果至少要到这里才有意义）
  /* 13 轮：在 AB_DEPTH_MIN 之前先跑一层**深度 1**。
   *   动机（实测）：一个深度 2 的根候选成本 ≈ 3 次信念采样 × 深度 1 子树 ≈ 20~40ms，
   *   7 个候选就是 150~280ms ⇒ 150ms 预算下 **5/5 步连第一层都跑不完**，只能掉进
   *   静态兜底（低预算自博弈因此全程不接触、360 步零吃子和棋）。
   *   深度 1 的根候选只展开静态搜索（_quiesce），~0.3ms/个 ⇒ 这一层是**廉价且必然
   *   完成**的，用它当兜底比"静态动作分排序"强一个档：它是真搜过 1 层 + 吃子延伸。 */
  AB_DEPTH_START: 1,      // 迭代深化真正的最浅一层（0 = 关掉这层，行为同 12 轮）
  AB_DEPTH_MIDMAX: 3,     // 中盘（暗子多）最大深度：2→3 轮迭代
  AB_DEPTH_ENDMAX: 4,     // 残局（暗子少、分支小）最大深度：可到 4
  AB_ID_STOP: 0.55,       // 节点数安全上限（不再是主要判据，见 choose 里的注释）
  /* 10-21 第八轮 P2-1 的**实验开关**，默认关闭（0）：
   *   原提案是"迭代深化按时间外推决定是否加深"（本层 T ⇒ 下一层约 2T，不够就停），
   *   理由是节点数不能反映节点成本（含 _candidates 全排序 + _revealExpected 的节点
   *   比普通<｜hy_place▁holder▁no▁813｜>贵一个量级）。
   *   ⚠ 但 `_iddepth.js` 实测（3 局 × 30 手，AB_TIME_MS=280 交互预算）：
   *       旧判据 平均深度 3.00，342ms/手，超预算 1.5 倍 19/80
   *       新判据 平均深度 2.76，314ms/手，超预算 1.5 倍 25/80
   *    ⇒ 时间外推换来的是**更守时但更浅**，并没有更多局数更少的情况。
   *   在这个预算下"多花 30ms 换到深度 3"显然划算（交互落子延迟上限是 2s），
   *   所以默认沿用旧的纯节点判据，这里只保留开关和实测数据，避免下次重跑。
   *   若将来把 AB_TIME_MS 放大到秒级（离线自博弈/答案ypi），再重测这一个开关。 */
  AB_ID_TIME_MUL: 0,
  QS_MAX: 2,             // 静态搜索（吃子延伸）最大层数：消除地平线效应（贪吃得子/漏防被吃）
  QS_BRANCH: 4,          // 静态搜索每节点最多展开的吃子数（高分优先）
  /* ⚠ 16 轮实测：把 900 放开到 4000 并让 QS 超时置 _aborted，单步耗时
   * 325 → 437ms（超预算 56%），深度 1 层频繁作废退化为静态兜底，实战漏吃
   * 反而 3 → 25。QS 的独立节点上限在这里实际承担了时间闸门，保持 900，
   * 且预算耗尽时只降级静态评估、不标记整层作废（与 _ab 不同）。 */
  QS_NODE_CAP: 900,
  EVAL_MINE_K: 55,       // 每清一颗对方雷的进度分
  EVAL_MINE_OPEN: 420,   // 清第 3 颗雷 = 旗门大开
  /* ⚠ 10-21 修复：这里原本还写着 EVAL_ENGINEER: 26 / EVAL_BOMB: 14，
   *   与下面「残局资源」段的同名键重复 —— JS 对象字面量后者覆盖前者，
   *   改上面那两个值完全不生效（调参踩坑源）。已删除，唯一定义见下方。
   *   新增键前务必跑 `node _dupw.js`（W 重复键扫描）。 */
  EVAL_FLAG_KNOWN: 180,   // 军旗已暴露（对方知道往哪冲 / 我知道对方旗坐标）
  EVAL_ENG_DASH: 5,       // 明工兵逼近敌方已明旗（双向计分）
  /* 37 轮（用户「继续改进 AI」）：14 → 5。16 轮 26→14 仍不够——量纲探针（_tmp/probe37.js）
   *   坐实结构偏差：师长 _hval=12.6 < 营 14（军长坐营 14×1.2=16.8 比杀一个师长还值钱；
   *   军长出营一格损失 23.8 > 军长自身子力 17.7 ⇒ 搜索深层里军长永远不愿出营；
   *   军长吃师长后 eval 反降 36）。抢营导向由动作层 ROOT_CAMP_* 承担（不受此影响），
   *   eval 层的营位分只该是「落脚点」价值，不能盖过歼敌——「营是保险箱，歼敌才是赢棋之本」。
   *   全部零和项，压缩不破坏零和；A/B --feat 定夺。 */
  EVAL_CAMP: 5,           // 行营占领（随暗子数衰减）
                          //   ⚠ 16 轮：26 → 14。10-21 曾把 14 抬到 26 来承担占营价值；
                          //   但旧估值口径下大子占营静态分 26×1.5=39（中营 77），
                          //   高于吃一枚团长/旅长 ⇒ AI 死守行营、贴脸不吃子。
                          //   16 轮换成真实子力口径 + ROOT_TACTIC_BIAS 后回落到 14：
                          //   「仍愿进营，但不惜牺牲吃子」（_param_scan.js 五档扫描）。
  EVAL_RAIL_EXPOSE: 3,   // 大子站铁路直线的暴露罚（37 轮 7 → 3，同 EVAL_CAMP 口径：
                          //   铁路暴露是「下一步可能被炸」的折扣，不是「禁止上铁路」——
                          //   铁路机动本身是快行线优势，罚重了军长不敢走主线）
  DRAW_AHEAD: -70,        // 和棋叶子：我子力领先 → 负值（主动避和）
  DRAW_BEHIND: 35,        // 和棋叶子：我落后 → 小正值（和棋可接受）
  /* ── 定色期（轻量 expectimax）── */
  SETUP_MY_FLAG: -520,   // 翻出我方军旗：对方拿到旗坐标（符号即语义，勿再取负）
  SETUP_OPP_FLAG: 380,    // 翻出对方军旗：我拿到旗坐标
  /* 上面那个 -520 曾被额外取了一次负 ⇒ 翻出己方军旗算成 +520（详见 _setupIdentityValue）。
   *   =1 为修正后的符号；=0 复现旧行为（仅供 A/B 量化这个 bug 的代价）。 */
  FIX_MY_FLAG_SIGN: 1,
  SETUP_MINE_INFO: 45,   // 翻出对方地雷（信息价值，对己方雷为负）
  SETUP_EXPOSE_K: 0.9,    // 我方大子被翻开的暴露系数
  SETUP_TARGET_K: 2.2,    // 对方大子被翻开的靶子信息系数
  /* ── 用户八条战术技巧（本轮）── */
  SETUP_CORNER_PEN: 26,   // 定色不翻角：孤立无援，翻出大子也走不快
  SETUP_MIDCAMP_BONUS: 14,// 中营上方/侧翼优先（开局主动权）
  SETUP_INFO_K: 6,        // 邻格已有翻明子 → 信息密度（一翻带一片）
  SETUP_SPREAD_K: 5,      // 翻点与上一手拉开距离（防同区被针对性围剿）
  SETUP_NEAR_K: 8,        // 追同色时翻相邻点（开局连色主动权）
  REVEAL_EV_K: 1.0,       // 翻格身份期望 → 分（信念池：我方暴露/对方靶子/信息价值）
  /* 10-27 用户第十二轮 review #5 + `_probe_dec.js #5` 实测（8 局 ×400 步按暗子数分桶）：
   *        暗>24：p50 −3.3  p90 9.3  max 15.7  >60 占 0%
   *        暗13~24：p50 2  p90 25  max 32.8  >60 占 0%
   *        暗6~12：p50 4.5  p90 54.5  max 72.8  >60 占 8.5%
   *        暗<=5：p50 1.2  p90 7  max **99.1**  >60 占 4.2%
   *    ⇒ 开局/中局 EV 天然很小（≤33），**永远碰不到护栏**；只有残局偶发冲到 99，
   *     而 REVEAL_BASE 才 45、吃子典型 ±50 ⇒ 那一帧里 EV 一票压过全部动作。
   *   取 60（≈ 底分 45 + 信息密度上限 20）作为护栏，只砍残局里最极端的一成瞬间。 */
  REVEAL_EV_CAP: 60,      // 翻格身份期望上限（残局池缩小→EV 常数爆炸的护栏；9999=不截断）
  REVEAL_FIND_ENG: 60,    // 我工兵全灭且敌雷未清 → 翻出我方工兵的额外价值
  ENDGAME_REVEAL: 16,     // 残局能翻尽量翻（暗子往往决定胜负）
  CAMP_MID_BONUS: 0,    // 中营占位：同样归零，交给静态 EVAL_CAMP_CENTER(=38)
  CAMP_MINE_NEAR: 18,    // 雷旁行营（封正面 + 封工兵绕路）
  CAMP_FLAG_NEAR: 14,     // 旗侧行营提前占（占旗→行营→铁路三角保护）
  BIG_EDGE_PEN: 8,       // 三角布阵：大子别贴边线（大子中场、小子占边）
  OVERKILL_PEN: 46,      // 不盲目贪吃：大子吃小子暴露行踪（司令吃工兵最亏）
  CAMP_JITTER_PEN: 38,   // 营↔空营**一步直达**互跳惩罚
  EVAL_CAMP_CENTER: 8,   // 静态评估：中营 (2,3)(2,8) 占领额外加分（比四角行营控制力强）
                         //   ⚠ 16 轮：38 → 20，与 EVAL_CAMP 同比回落（见上文）。
                         //   37 轮：20 → 8，同 EVAL_CAMP 37 轮口径（中营额外价值保留，
                         //   但不能盖过歼敌——中营价值大头在动作层 ROOT_CENTER_CAMP_*）。
  /* 12-29 用户棋感：营是稀缺资源，要「抢到手 + 障碍对方进营」。
   *   旧 _scorePlainMove 把「中营→能堵敌进营的普通营」一刀切判成「弃中营」−58，
   *   连根候选都进不去（第 15 步蓝团长 (2,8) 不进 (1,7) 堵红营长 (1,6)）。
   *   实测静态封锁分会把「占营堵大子」抬过免费吃子/炸司令（160 步漏吃 6→25、漏炸 0→17），
   *   因此只保留动作层抢营分 + 根层关键堵营偏置；均只读对方已翻明可动子（公开信息）。 */
  EVAL_CAMP_BLOCK: 0,    // 静态阻营分归零：静态层不得压过吃子/炸大子（实测依据见上）
  CAMP_BLOCK_BONUS: 0,   // 动作阻营加分归零：加分同样会抬高占营优先级、挤掉免费吃子
  CAMP_BLOCK_MIN_VAL: 180, // 只有「营长及以上」明子进营才算真实抢营威胁（放宽到连长会挤掉免费吃子）
  ROOT_CAMP_BLOCK_BIAS: 60, // 根层战术偏置：占住敌明子「唯一进营口」= 永久剥夺对方一个营（与吃子偏置同口径）
  ROOT_CAMP_BLOCK_SOFT: 20, // 任意进营口偏置（×campFactor）: 01-01 用户反馈「抢营阻进 > 探信息」——
                            //   排长(3,8)→(3,7) 抢营并堵红军长，必须压过无关翻格；量级低于吃子偏置 40
  /* 12-29 用户多轮棋感：尽快安全占营（上下半区都要有）/ 不在敌大子旁盲翻 /
   *   不拿旅长硬吃工兵给敌师长白吃 / 优先清敌工兵炸弹 / 安全吃子不丢营。
   *   静态项保持零和且量级低于吃子，动作/根层项只在明确战术收益时触发。 */
  CAMP_SAFE_ENTER: 0,       // 动作层归零：避免破坏「营→平地→另一营两步净亏」契约，改走根层偏置
  CAMP_THREAT_ENTER: 0,     // 同上：进营避险放根层，避免影响炸弹射程免疫契约
  ROOT_CAMP_ENTER_BIAS: 30, // 根层：营外一步进空营（明子入营不可被吃），×campFactor——
                            //   12-30 用户棋感：开局亮出的子应尽快把营抢到手（10 太小，
                            //   实测第 3 步「排长进边营 101.9」会输给边缘翻子 103.7）
  /* 45 轮用户反馈（第15步截图）：蓝团长(2,5)抢进(3,4)，把旅长(4,5)唯一能进的行营堵死。
   *   营位要让贤：己方更值钱的已明子只有这一个空营可进时（不在营里、邻接该营、
   *   没有别的相邻空营），小字辈先占 = 罚（除非小字辈自己正受威胁要进营保命）。 */
  ROOT_CAMP_YIELD_PEN: 40,
  /* 20 轮（用户截图 第 39 步）：**开局抢营 + 雷/旗旁营 + 营位交接**。
   *   用户指出：红旅长 (3,2) 应去占 (1,2) 边营（紧邻蓝军旗 (1,1)），把让出的 (3,2)
   *   交给旁边 (4,2) 的师长；并要特别占据对方地雷/军旗旁边的营。
   *   旧代码四条叠加把这类着法彻底压死：
   *     ① CAMP_MINE_NEAR / CAMP_FLAG_NEAR 只对「营外→营」生效；
   *     ② 营→营空营必吃 CAMP_JITTER_PEN=38；
   *     ③ campMoves 候选桶排除普通营→营换位；
   *     ④ 根层 ROOT_CAMP_ENTER_BIAS 也只认「营外→营」。
   *   修复：新增「目标营战略价值」（紧邻已翻明敌旗/敌雷）与「让营交接」（旧营旁有
   *   更大己方明子可接手），同时作用于根层偏置、动作分豁免与候选桶。
   *   全部只读公开信息（已翻明敌雷/敌旗/己方明子），换边严格对称。 */
  ROOT_CAMP_FLAG_BIAS: 26,   // 目标营紧邻敌明军旗（旗门前的营 = 扛旗桥头堡）
  ROOT_CAMP_MINE_BIAS: 16,   // 目标营紧邻敌明地雷（封正面 + 封工兵绕路），最多计 2 颗
  ROOT_CAMP_HANDOFF: 22,     // 营→营：让出的旧营旁有更大己方明子可接手（营位升级）
  ROOT_CAMP_SWITCH_BIAS: 18, // 营→营且有战略价值/交接时的基础加分
  ROOT_CAMP_BIG_FIT: 14,     // 团长及以上去占/逼近雷旗旁营（大子镇守桥头堡，能出击）
  ROOT_CAMP_OPENING: 18,     // 开局（暗子多、campFactor≈1）抢空营/营位升级的额外优先级
  ROOT_CAMP_MID_ABANDON: 1.5,// 弃中营（2,3/2,8）去非中营的根层扣回倍数（×EVAL_CAMP_CENTER）
  /* ── 24 轮：中营 (2,3)/(2,8) 是全场控制力最强的营，绝不能为「让营升级」丢掉 ──
   *   用户截图：蓝旅长坐中营 (2,8) 被建议挪去 (3,9)，下一手红连长立即抢进中营。
   *   旧逻辑把「旧营旁有更大己方明子」当成交接成立，却没算对手下一手抢先；
   *   且抢营升级加分(≈140) 远超弃中营扣回(30) ⇒ 中营必丢。
   *   ⇒ 只在三类明确合算目的（挪炸弹炸大子 / 吃敌明工兵 / 小子碰敌明炸弹，
   *     另加安全净赚吃子）才放行离中营；其余一律硬罚并禁止抢营加分。 */
  ROOT_CENTER_CAMP_HOLD_PEN: 175, // 根层：非合算离中营硬罚（压过全部抢营升级加分）
  CENTER_CAMP_LEAVE_PEN: 155,     // 动作分：同上（_scorePlainMove 尺度）
  /* 34 轮：160 → 280（用户棋理「千方百计消灭对方棋子，但又要安全」）。
   *   触发条件本身就是安全定义（吃后存活 + 无敌明子一步反吃 + 净收益为正），
   *   加大封顶只是让这类「落袋收益」在排序里压得更实。
   *   _ab13 --feat 280:160（4 局）净 0 无劣化 → 采纳。 */
  /* 36 轮（用户棋理「千方百计消灭对方棋子，但又要安全」）：落袋计价取代旧
   *   ROOT_SAFE_CAPTURE_BIAS=280 的「阶差小头」封顶。旧口径 gain=EAT_WIN+阶差×K，
   *   「白得一个师长」的大头没入账——军长在营斜吃红师长（截图第 17 步）竟输给
   *   「拿信息」翻子（根层 base 94.7 vs 113.8）。探针另证：吃师长后 eval 反降 36
   *   （_hval 量纲师长只有 12.6，营位/半区均衡/暴露罚倒挂）⇒ 落袋必须在根层用
   *   动作分量纲补足。落袋 = matval(dfn)×K，封顶 CAP 防扛旗级重复计价；
   *   仍受三重安全闸：survives（攻方存活）+ risk=0（无敌明子一步反吃）+ 非炸弹非工兵。
   *   A/B：--feat ROOT_EAT_LOOT_K=0.7:0 定夺。 */
  ROOT_EAT_LOOT_K: 0.7,           // 安全吃已明敌子的落袋系数（×matval(dfn)）
  ROOT_EAT_LOOT_CAP: 650,         // 落袋封顶（司令 630 满额，防与搜索值重复计价）
  /* 35 轮棋理分级（用户「开局多抢营的同时消灭能消灭的棋子」）：开局阶段（暗 ≥36）
   *   安全吃子封顶与抢营加分 ×此系数；中残局=1（交给 campFactor 衰减）。
   *   棋力是否净赚由 _ab13 --feat ROOT_OPENING_BOOST=1.2:1 定夺。 */
  ROOT_OPENING_BOOST: 1.2,
  ROOT_UPGRADE_MARCH_MAX_VAL: 900,// 27 轮：司令(900)不参与「营位升级第一步」行军加分
  /* ── 28 轮用户棋感三连 ─────────────────────────────────────────────
   *   ①「蓝方更重要的抢中营，也就是旅长进入中营」—— 中营控制力最强，
   *     进空营时中营要比边营多一份定向加分，别让雷/旗侧营把中营压下去。
   *   ②「红方炸弹不抢营不赶快保护自己不合理」—— 已明炸弹在营外，敌明子
   *     1~2 步可及（对方拿小子换炸弹稳赚）⇒ 邻近空营立刻抢进去自保
   *     （行营内不可被吃；炸弹还是唯一猎司令武器，必须保住）。
   *   ③「红方当然是小排长去主动碰蓝方炸弹合算」—— 小子主动拆明炸弹：
   *     净赚子力 220−80=140，还拔掉对方猎司令武器（canHit 对炸弹恒真，
   *     combat='X' 双亡）。工兵除外：排雷钥匙比炸弹值钱，不许拿去换。 */
  /* 28 轮补充（用户最优策略表述）：中营的「进场时机」——
   *   「开局阶段，团长这边的上方行营一个都没被占据，团长可以安全的先进边营，
   *     然后去翻它边上进不了营的棋……等对方有进入中营的威胁后，
   *     翻出来的团长再进中营不迟」。
   *   ⇒ 中营加分按威胁分级：敌明子一步可达 = 立刻抢进（全额）；两步可达 =
   *     次级威胁（半额，第 1 张截图师长(2,6)→(2,8) 两步属此类）；无威胁 =
   *     缓占罚 —— 大子先进边营当翻子据点，别浪费步数占没人在抢的中营。 */
  ROOT_CENTER_CAMP_ENTER_BIAS: 6,    // 进空中营基础定向分（×cf）
  ROOT_CENTER_CAMP_URGENT_BIAS: 70,  // 敌明子一步可达中营：立刻抢进
  ROOT_CENTER_CAMP_URGENT2_BIAS: 48, // 敌明子两步可达：次级威胁（半额）
  ROOT_CENTER_CAMP_DEFER_PEN: 25,    // 无威胁进中营：缓占罚（×cf，残局 campFactor 自动衰减）
  ROOT_BOMB_SEEK_CAMP: 110,        // 根层：已明炸弹在营外且敌明子 1~2 步可及 ⇒ 进邻近空营自保
  BOMB_SEEK_CAMP_ACT: 60,          // 动作分：同项半强度（_scorePlainMove 口径）
  ROOT_SAC_BOMB_BIAS: 50,          // 根层：小子主动碰明炸弹（拆弹）基础加分
  ROOT_SAC_BOMB_K: 0.3,            // 根层：拆弹净赚子力 ×0.3（排长拆弹 +42）
  ROOT_CAMP_ESCAPE_BIAS: 22,// 根层：原地会被敌明子吃 → 进营避险
  /* ── 21 轮：未入营大子旁的翻子风险 / 敌炸弹清零后司令主动出击 ─────────────
   *   用户反馈：「对方炸弹未全部翻出时，去翻没入营的司令/军长边上的棋要小心，可能
   *   翻出炸弹；对方炸弹都翻出来了，特别是都没了，司令就该主动出击」。
   *   两条都只用公开信息：敌暗池炸弹数 = 编制(2) − 敌方已明炸弹 − 敌方炸弹阵亡。
   *   · ROOT_BIG_EXPOSED_BOMB_PEN：翻子目标邻接己方未入营已明司令/军长，且敌暗池
   *     仍有炸弹 ⇒ 按「敌暗格中炸弹占比」缩放扣分（残局收敛时风险自动放大）；
   *   · ROOT_MARSHAL_SORTIE / ALLDEAD：敌暗炸弹 = 0 ⇒ 已明司令/军长主动逼近/吃子
   *     加分，敌明炸弹也全灭时再加倍；同时豁免大子「离营逛街」罚。 */
  ROOT_BIG_EXPOSED_BOMB_PEN: 48,  // 根层：未入营大子旁翻格撞暗炸弹的风险罚基准
  REVEAL_BIG_EXPOSED_PEN: 26,     // 动作分/排序：同项半强度（让候选排序与标签如实反映）
  ROOT_MARSHAL_SORTIE: 22,        // 敌暗炸弹=0：已明司令/军长主动压迫加分
  ROOT_MARSHAL_SORTIE_ALLDEAD: 34,// 敌方炸弹全灭（明+暗=0）时的追加出击加分
  ROOT_CAPTURE_RECAP_PEN: 80, // 根层：吃子后会被敌明子一步反吃的风险罚
  ROOT_KILL_ENG_BIAS: 24,   // 根层：安全吃掉敌方工兵（唯一排雷资源）
  /* 33 轮用户棋感：「团长不吃工兵的情况——小子换工兵非常划算，旅长以下都合算；
   *   有时不吃人家工兵一移走你还是会被对方大子吃，不如赶快吃掉工兵或主动对炸弹」
   *   ⇒ 吃明工兵即使被反吃也放行：反吃罚按攻子 ≤ROOT_ENG_TRADE_MAX_VAL 打折 */
  ROOT_ENG_TRADE_MAX_VAL: 350,  // 攻子 ≤旅长：吃工兵被反吃也合算的子力上限
  /* 33 轮用户棋感：「工兵是非常宝贵的资产而且这个工兵占据了对方地雷旁边的黄金位置」
   *   ⇒ 工兵坐敌明雷旁营（封扫雷与绕行的黄金位）无目标出营额外罚 */
  ROOT_ENG_GOLD_LEAVE_PEN: 110, // 根层：工兵离「敌明雷旁行营」出营（非挖雷/非进营目标）
  ENG_GOLD_LEAVE_PEN: 55,       // 动作层同项半强度
  /* 33 轮用户棋感：「军长面临被司令吃掉的风险，不该被动，应主动出击/对掉」
   *   ⇒ 已明大子被敌明更大子一步可吃时，移动到不受同一威胁的位置给解围加分 */
  ROOT_BIG_THREAT_BREAK_BIAS: 90,
  /* 33 轮用户棋感：「一方认为完全没有取胜的希望，也可以主动认输」 */
  /* eval 尺度标定：「R 剩排长+团长+12 弱暗子 vs B 全编制」实测 -163.7 ——
   *   后盘（≥40 步）暗子已收敛，波动远小于中盘，-150 已是结构性绝望 */
  RESIGN_EVAL_MARGIN: 150,      // 静态评估落后超过此值
  RESIGN_MIN_MOVES: 40,         // 且已过后盘步数门槛，才判「无望」认输
  /* 40 轮（复盘第 99 步）：eval ≤ -150 可能只是「军旗暴露/旗区压力」等结构分，
   *   红方尚有司令/军长 + 3 雷时 AI 就主动认输，与「完全没有取胜希望」不符。
   *   附加硬闸：已明大子（≥500）仍在 或 已明可动子力 > 450 ⇒ 有反扑/守雷本钱，不认输。 */
  RESIGN_MAX_ALIVE_POWER: 450,
  ROOT_ENG_TRADE_RELIEF: 0.25,  // 反吃罚减免系数（连长吃工兵被司令反吃 = 白赚）
  /* 33 轮用户棋感：「占营起码要4个以上才有胜率，开局别为了吃子丢营；
   *   蓝方已占五个，空营还有3个，要保证营地要有4个要紧——吃了旅长蓝方炸弹会占营地」
   *   ⇒ 己方已明占营 < 目标数时，从营出到非营格且旧营会被敌占 ⇒ 硬罚（吃子也不例外） */
  CAMP_MIN_HOLD_TARGET: 4,      // 己方应保有的行营数底线
  ROOT_CAMP_MIN_HOLD_PEN: 160,  // 根层：跌破底线丢营硬罚（不经 clamp）
  CAMP_MIN_HOLD_PEN: 80,        // 动作层同项半强度
  ROOT_PROBE_TARGET: 12,    // 根层：翻邻近敌工兵/炸弹的暗格（找小子去碰）
  ROOT_REVEAL_DANGER_K: 0.06, // 根层：邻敌明大子翻子的额外规避（A/B 降低漏炸/漏吃）
  ROOT_REVEAL_DANGER_CAP: 28,
  CAMP_HALF_BALANCE: 5,    // 静态：上下半区各占至少一个营的均衡分（零和）
                           //   37 轮 16 → 5：均衡是「偏好」不是「价值」，一个均衡分
                           //   不该接近半个师长（12.6）的子力账。
  REVEAL_DANGER_K: 0.05,    // 翻格：邻敌明子可吃翻出己方子的期望损失系数（×真实子力）
  REVEAL_DANGER_CAP: 22,    // 单格危险罚上限（A/B 标定：0.10/44 会把免费吃子挤掉，0.05/22 最稳）
  /* 01-01 用户棋感（两连问）：
   *   ①「有很多地方可以翻，尽量不要选在对方大子（师长）吃掉你的路径上的位置翻棋」——
   *     翻格要看**对手的吃子路径**：敌大子一步（含铁路直行）或两步（先逼近、再吃）能到的
   *     格子不能翻（翻出己方子就是白送）。旧翻格分只看「邻接」敌子，漏了铁路直行与两步路径。
   *   ②「红方工兵/炸弹刚翻出来，要尽可能消灭」—— 敌明工兵（唯一排雷钥匙）/炸弹旁翻格要加码围猎。
   *   ③「这里红方营长应该移动下来吃蓝方连长和工兵，要多想几步」—— 静态评估补「悬子」项：
   *     明子被敌明子一步可吃 = 即将丢子，短视搜索才会愿意先逼近再吃、也会躲开被吃路线。 */
  REVEAL_THREAT_K: 0.35,    // 根层翻格：_revealThreat 期望被吃损失系数
  REVEAL_THREAT_CAP: 85,    // 单格被吃风险罚上限
  REVEAL_THREAT2_DISCOUNT: 0.6, // 两步路径（先逼近再吃）的威胁折扣（一步即到 = 1.0）
  REVEAL_HUNT_ENG: 20,      // 翻格：紧邻敌方已明工兵（唯一排雷资源）
  REVEAL_HUNT_BOMB: 16,     // 翻格：紧邻敌方已明炸弹
  ROOT_HUNT_ENG: 24,        // 根层：紧邻敌明工兵的翻格额外偏置
  ROOT_HUNT_BOMB: 18,       // 根层：紧邻敌明炸弹的翻格额外偏置
  EVAL_HANGING_K: 0.5,      // 静态零和：悬子（己方明子被敌明子一步可吃）子力损失系数
  /* 39 轮：工兵被吃三处计价漏算修复。
   *   ①悬子账：工兵 _hval=3.78（EVAL_ENGINEER 资源项却值 14~28），被团长吃只罚 1.89、
   *     被炸弹碰因 out='X' 取 max(0,3.78−6.56)=0 ⇒ 完全漏算。补稀缺溢价（与 EVAL_ENGINEER
   *     同量纲、按 victim 剩余雷数加权、攻方为工兵时对称扣回保持零和）。
   *   ②避险/落袋：matval(工兵)=110 远低于「唯一排雷钥匙」的战略价值（挖雷被吃罚 650），
   *     ⇒ FLEE/ENTER 缩放与吃敌工兵落袋统一用 ENG_STRATEGIC_VALUE（动作分量纲）。 */
  HANG_ENG_SCARCE: 22,      // 悬子账中工兵的稀缺溢价（×1~2 剩余雷数权重）
  HANG_THREAT2_K: 0.12,     // 叶子悬子罚补「2 步滑威胁」折扣（与 REVEAL_THREAT2_DISCOUNT 同口径）
  ENG_STRATEGIC_VALUE: 300, // 工兵战略价值（动作分量纲；FLEE/ENTER 与吃敌工兵落袋共用；低于军长 700 保持层级）
  /* 39 轮：炸弹换已明敌司令/军长（净赚子力 680/480）此前根层只有 ROOT_BOMB_KILL_TOP_BIAS=50
   *   + 经 INSTANT_CLAMP 压扁的即时分，竟被「工兵受威胁进营」压过 ⇒ 补净收益落袋。 */
  ROOT_BOMB_KILL_LOOT_K: 0.7,
  /* 39 轮（截图第 26 步）：军长已在营外，红司令+两枚明炸弹在附近却横移 (0,5)→(1,5)
   *   拿 ROOT_MARSHAL_SORTIE=22 的无意义「出击」分。修法：出击分只给**从行营出发**
   *   （21 轮本意：别窝在营里）；营外行动交给「进营梯度」与威胁圈避险。 */
  ROOT_BIG_CAMP_SEEK: 18,   // 营外已明大子在敌明大子/炸弹附近 → 向最近空行营靠拢一步
  /* 40 轮：FLEE 只在已落 2 步威胁圈时触发；炸弹「就在附近」尚未滑到时，军长进空营
   *   零激励被翻子信息分压过（复盘第 37 步）。补一步进空营导向，与 FLEE 排他防双算。 */
  ROOT_BIG_BOMB_CAMP_BIAS: 110,
  /* 40 轮（复盘第 33 步）：已明工兵暴露在营外、一步入不了营也要向最近空行营靠拢；
   *   坐敌明雷旁黄金位不动（33 轮棋理豁免）。 */
  ROOT_ENG_CAMP_SEEK: 32,
  /* 41 轮（复盘第 22 步）：蓝工兵被红同级工兵贴身可吃，进空营保住唯一排雷钥匙
   *   却压不过「排长吃逃不掉的红工兵」的落袋分。暴露工兵一步进空营按战略价值半额计价，
   *   与 FLEE 排他防双算；同时「目标无安全退路」的可延后吃子按系数折现（不急，下一步吃来得及）。 */
  ROOT_ENG_CAMP_SAVE: 180,
  ROOT_DELAYED_LOOT_K: 0.45,
  /* 46 轮（用户第37步截图「团长有机会吃工兵就得去吃」）：一步封死敌子退路、下一步必吃
   *   （_trapNextLoot）—— 按落袋 × 0.45 折现（同延后吃子系数）。搜索叶子只按 _hval 计子力
   *   （工兵≈3.8 分）看不见 300 战略价值，所以「封死→下步吃」必须在根层记账。
   *   例：蓝团长(3,1)→(4,1) 封死红工兵(4,2) 唯一退路，下一步必吃；旧版该步仅 +4.9，
   *   输给翻子 130 分。 */
  ROOT_TRAP_NEXT_K: 0.45,
  HUNT_APPROACH_K: 14,      // 走子：逼近敌明工兵/炸弹（下一步可吃）的位差奖励
  /* 12-30 用户棋感（第 2 次修正，推翻上午口径）：开局要尽快抢营 ——
   *   邻近空营的暗格是「抢营跳板」：翻出己方棋下一手就能进营，给正向鼓励；
   *   已被对方翻明占据的行营旁翻子才两头不讨好（进不了营还挨着敌营），保留固定罚。 */
  /* 28 轮用户棋感④（翻案 12-30 的「抢营跳板」）：
   *   「翻子 1,3 有风险，如果是对方的棋，人家就占了中营了」—— 翻完就轮到对手，
   *   邻接空营翻出敌子 = 对方下一手直接进营（尤其中营）。旧「抢营跳板」加分
   *   其实是「送营赌博」：抢营靠走子（进营 bias 已齐），不靠赌翻子 ⇒ 加分废弃，
   *   改按「翻出敌子概率 × Σ营值」计罚。优先翻己方已占行营旁的暗格 ——
   *   翻出敌子没营可逃、还挨着我方营子（下一手就能出击），翻出己子就近团聚。 */
  REVEAL_EMPTY_CAMP_PEN: 0.5,       // 翻格：邻接空营的送营风险罚（×Σ营值×P(敌)×cf）
  /* 37 轮：送营罚的营值基准与 EVAL_CAMP 解耦（CAMP_RISK_UNIT 12/16 = 16 轮口径）。
   *   37 轮把 eval 层营位分 14→5 后若仍用 EVAL_CAMP 计营值，「翻子别送营」罚
   *   会同步缩水 2.8 倍（测试实测 8 → 4.4）——但送营导向是用户明确棋理
   *   （「中营边上翻棋风险大」），不该跟着叶子评估的量纲压缩走。 */
  CAMP_RISK_UNIT: 12,               // 送营风险罚：边营营值基准（独立于 EVAL_CAMP）
  CAMP_RISK_UNIT_CENTER: 16,        // 送营风险罚：中营营值基准
  ROOT_REVEAL_EMPTY_CAMP_PEN: 0.35, // 根层同项（与 ROOT_REVEAL_DANGER_K 同口径）
  REVEAL_CAMP_PROBE: 0,             // （28 轮废弃）旧抢营跳板加分——方向与用户棋感相反
  ROOT_REVEAL_CAMP_PROBE: 0,
  REVEAL_OCC_CAMP_PEN: 8,       // 翻格：邻近「对方已翻明占据」行营的固定罚（×campFactor）
  ROOT_REVEAL_OCC_CAMP_PEN: 6,
  // 01-01 用户棋感：己方已占行营（尤其中营+边营都在手）旁翻子 = 找可吃的目标：
  //   营内明子不可被吃，翻开邻格若出敌子下一手就能从营里安全出击。只认己方已明营子。
  REVEAL_OWN_CAMP_ADJ: 12,      // 翻格动作分：每个邻接己方已明营子 +12（上限 2 个）——28 轮 6→12
  ROOT_REVEAL_OWN_CAMP_ADJ: 14, // 根层：同上 × campFactor —— 28 轮 8→14
  /* 12-30 用户棋感：军长/司令是决定胜负的高管 —— 有机会就要炸掉；
   *   司令吃军长只有在「周围没有已明敌炸弹」时才安全，安全才吃。
   *   （旧口径 ROOT_CAPTURE_RECAP_PEN 对炸弹恒罚 80 —— isBomb(piece) 恒真 ⇒
   *    risk>0，但炸弹×任何子是双亡、被吃子已不存在根本没有反吃 —— 这是
   *    「炸弹不炸司令」反复复发的真正根因，本轮一并修掉。） */
  ROOT_BOMB_KILL_TOP_BIAS: 50,  // 根层：炸弹炸掉已明敌军长/司令（≥700）
  ROOT_CMD_EAT_BIAS: 30,        // 根层：司令安全（无已明敌炸弹可报复）吃军长
  BOMB_IDLE_LEAVE_PEN: 40,      // 动作：炸弹没有 ≥师长 明目标却离营的额外罚（守营等目标）
  /* 12-31 用户棋感：放在司令/军长这种大子边上的棋太危险 —— 可能被吃、被炸。
   *   只罚「把子落到非营格且敌明大子/炸弹下一手就能吃掉或炸掉它」，按己方子力
   *   加权（丢司令比丢连长痛得多），并覆盖炸弹沿铁路的远射程；进营受保护豁免。 */
  ROOT_BIG_ADJ_PEN_K: 0.35,     // 根层：落进敌明大子/炸弹杀伤范围的子力损失系数
  ROOT_BIG_ADJ_PEN_CAP: 140,    // 单步暴露罚上限（避免大子被钉死不敢动）
  /* 12-31 用户反馈：军长/司令「毫无意义地出营」与「吃子后被炸弹炸」。
   *   ① 大子离营无战果（走到空格、非营格）额外重罚，搜索层的离营噪声压不住时根层兜底；
   *   ② 吃子后会被反吃按「损失子力 × 系数」计价（旧版一刀切 −80，
   *      军长 700 换一个团长 250 再被炸仍算赚）；反吃风险覆盖铁路直线射程；
   *   ③ 大子被敌明炸弹瞄准时优先逃进空营（进营不可被吃）。 */
  BIG_CAMP_LEAVE_PEN: 90,       // 动作：≥师长 离营且无战果的额外罚（×max(0.6,campFactor)）
  ROOT_BIG_IDLE_LEAVE_PEN: 70,  // 根层：大子离营走到空格且非营格的罚
  ROOT_CAPTURE_RECAP_K: 0.65,   // 根层：吃子后被反吃按子力损失计价系数
  ROOT_BIG_ESCAPE_BIAS: 40,     // 根层：大子正被敌明炸弹/大子瞄准，一步进空营避险
  /* 38 轮（用户：「军长已经有被炸的风险，工兵也不安全，都应该考虑进营」）：
   *   _recaptureRisk 只判一步/同直线远射——敌威胁源隔着行营拐弯（铁路滑 2 步）就漏账；
   *   翻子有 _revealThreat 两步计价而走子没有，威胁圈里的避险动作被翻子信息分压过。
   *   _threatCover 用公开信息（敌已明子 + 空格阻挡）算 2 步滑可达覆盖圈，
   *   受威胁大子/工兵进空营 → FLEE 加分；从安全格走进威胁圈 → ENTER 罚。 */
  ROOT_THREAT_FLEE_BIAS: 190,   // 根层：已明大子/工兵处于敌威胁圈 → 移入空行营避险
  ROOT_THREAT_ENTER_PEN: 140,   // 根层：原本安全的已明大子/工兵走进敌威胁圈（司令躲炸弹同源棋理）
  /* 46 轮（用户第73步截图「蓝连长这样一定还是被吃没意义」）：已在威胁圈、挪一步仍在
   *   威胁圈（送死摆子）→ 罚。连长被敌旅长沿铁路直线瞄准，沿铁路怎么挪都被同一线吃掉
   *   （x 射线：自己原来那格挡着对方射线，挪开才暴露 —— 见 `_slideThreatThrough`）；
   *   这一手等于白送，不如把步数用在翻子/排雷上。 */
  ROOT_DOOMED_SHUFFLE_PEN: 90,
  ENG_RAIL_BONUS: 12,           // 动作：工兵上铁路机动（铁路网可拐弯，拆雷/扛旗更快）
  APPROACH_LAST_MINE_MUL: 4,    // 敌雷只剩 ≤1 颗（旗门将开）时工兵排雷推进梯度放大倍数
  /* ── 16 轮：残局收官根层引导（第十五轮遗留：工兵看得见敌雷却 400 步不挖）──
   *   已证无效的两条路：① 全局评估坡度 EVAL_MINE_MARCH=15（反而少清 2 雷，第十二轮）；
   *   ② 门控评估坡度 MINE_ENDGAME_K=60/120（清雷 39→28，第十五轮）。
   *   共同问题：评估坡度进到根候选时，要穿过深度 2~3 的搜索，叶子噪声 ~50 分 ⇒ 被抹平。
   *   这里改成**根层直接偏置**（同 ROOT_CAMP_BLOCK_BIAS 机制）：根候选分数 +B，
   *   不依赖搜索"看见" 4~6 步的排雷路径。
   *   门控（只在残局生效，避免开局把工兵拽向雷区）：
   *     ① 我已清 ≥2 颗敌雷（旗门将开，再清 1 颗就能扛旗） 或
   *     ② 对手已无工兵/炸弹（排雷是唯一胜路）。
   *   ⚠ 16 轮实测（`_tmp/probe_march16.js`：4 局同 seed、nodeCap 300、各 400 plies）：
   *       M=0  → 胜 2 和 2、清雷合计 8、平均 137 步
   *       M=20 → 胜 2 和 2、清雷合计 8、平均 134 步
   *     没有可辨差异 ⇒ 默认 0（关闭）。「工兵看得见雷不挖」的另一半原因见
   *     `_simulate` 注释：`_revealExpected` 之前被引用比较 bug 整体打回单样本，
   *     修掉后搜索深度才真正覆盖到翻子分支。 */
  ROOT_MINE_MARCH_BIAS: 0,        // 根层：工兵向最近「已翻明敌雷」靠近一步的加分（0=关闭）
  ROOT_MINE_MARCH_OPEN_BIAS: 24,  // 附加：已清 ≥2 颗敌雷（旗门将开）时再加
  /* ── 19 轮：根层 PVS（principal variation search）───────────────────────────
   *   目标：不砍根候选宽度（18 轮已证伪 AB_ROOT_K_LATER），用「空窗口验证 + 失败才
   *   全窗口重搜」省节点，把中局稳定推进到 depth 3。
   *   · 候选先按上一层 base 分降序（迭代深化的标准用法），首候选全窗口拿精确值；
   *   · 其余候选以 (best - extra, best - extra + 1) 空窗口搜对手节点：差棋对手第一手
   *     反驳就 ≤ 阈值被剪掉；超过阈值才用 (阈值, +∞) 重搜取精确值；
   *   · 翻子（机会节点）用 _revealExpectedPVS：样本先以 (阈值, +∞) 搜，fail-low 样本
   *     返回的是**上界** ⇒ 加权上界 ≤ 阈值 可安全判负；上界 > 阈值 时把 fail-low 样本
   *     全窗口重搜再算精确期望。
   *   结果：失败候选的 base 记为上界（≤ 当前最优），_explainPlay 的 gap 略偏保守。
   *   开关：ROOT_PVS=0 完全回退旧行为（全窗口搜全部候选）。 */
  ROOT_PVS: 1,             // 1=根层启用 PVS
  ROOT_PVS_DEPTH: 2,       // 从 depth ≥ 此值开始用（depth 1 只展开 _quiesce，本来就便宜）
  /* ── 19 轮：预测 → 决策 ──────────────────────────────────────────────────
   *   18 轮把「对手最强回应」做成了思路面板展示（_forecastReply）；这一轮让它进入
   *   根层评分：对每个根候选，模拟落子后的局面，用 _forecastCap 找对手一步能吃我方
   *   哪枚明子（对手收益 > 0 才算），按被吃子子的真实子力（_hval，evaluate 量纲）
   *   折成根层扣分。封顶 ROOT_PREDICT_PEN_CAP 防止单步绑架评估。
   *   默认值由多局 A/B（_ab13.js --feat ROOT_PREDICT_PEN_K=…:0）决定 —— 见下方实测注释。 */
  ROOT_PREDICT_PEN_K: 0,     // 0=关闭；1=按被吃子子力全额扣（A/B 结论见轮次报告）
  ROOT_PREDICT_PEN_CAP: 30,  // 单候选扣分上限（evaluate 量纲；≈ 司令 22.7 的 1.3 倍）
  /* ── 23 轮：把暗子身份概率分布（hiddenBelief，纯公开账本）直接接入下一步规划 ──
   *   不在提示区单列概率表；而是由 _beliefPlan 算出每个根候选的概率期望分，
   *   经 ROOT_BELIEF_PLAN_K 并入 _rootExtra，真实改变选点。两条新信息：
   *   ① 翻格：按双方暗子兵种概率算情报期望，身份收敛（残局只剩几张）时放大；
   *   ② 走子：大子落点邻接暗格按「敌暗炸弹概率 × 收敛度」折成暴露期望罚。 */
  ROOT_BELIEF_PLAN_K: 1,          // 概率规划期望并入根层候选分的系数
  BELIEF_PLAN_CERT_K: 1.2,        // 收敛增益：maxProb 越高（暗子越少），概率指向越明确
  BELIEF_PLAN_REVEAL_K: 3,        // 翻格情报期望 → 根层分（INFO_WEIGHT 量纲 2~10）
  BELIEF_PLAN_BOMB_EXPOSE_K: 0.03,// 大子邻暗格炸弹暴露期望 → 根层分（matval 量纲）
  ROOT_ENG_IDLE_LEAVE_PEN: 55,  // 根层：工兵无真实目标（已明敌雷/旗门已开）却离开行营的罚
  ROOT_CAMP_IDLE_LEAVE_PEN: 60, // 根层：任何子「无明确目标就离营到非营空地」的罚（×1，仅大子另用 BIG）
                                //   ⚠ 必须 > 中级难度抖动上限 26，否则排长/连长离营会被 jitter 翻上来
  REVEAL_PROBE_TARGET: 14,  // 翻格：邻近已明敌工兵/炸弹（找小子去吃，亏了也不可惜）
  CAPTURE_RECAPTURE_K: 0.65,// 吃子后敌明子一步反吃的损失系数（×被反吃子真实子力）
  CAPTURE_LEAVE_CAMP: 18,   // 从行营出击吃子（非工兵/炸弹）的离营机会成本
  KILL_ENGINEER_BONUS: 55,  // 吃掉敌方工兵（唯一排雷资源）的额外奖励
  /* 10-18 第五轮 P1：炸弹交换改为**纯子力差**（MATERIAL_VALUE 口径），基准归零。
   *   旧式 `220 + _val(dfn)*9` 不对称 —— 只看对方死了什么，不看我方死了什么，
   *   于是「我的司令撞上对方炸弹」拿到 +274 的正分，实际是拿 900 换 220，血亏。
   *   K=0.5 ⇒ 炸弹(220) 兑 团长(250)=+15 / 兑 营长(180)=-20 / 兑 司令(900)=+340。 */
  BOMB_TRADE: 0,         // 对称化后不再需要偏置
  BOMB_TRADE_K: 0.5,     // 按 MATERIAL_VALUE 差值加权
  /* 22 轮：用户截图「行营里的炸弹去炸排长」——根因是评估尺度失配：
   *   EVAL_MAT_K=0.02525 下炸弹仅值 6.5、排长 1.0，炸弹换排长在叶子只亏 5.5 分，
   *   动作分 −70 又经 INSTANT_CLAMP×0.01 缩成 −0.7，抢营/吃子的搜索值轻松盖过它。
   *   ⇒ 动作分 + 根层硬罚双重锁死：炸弹只换 ≥师长(500)、炸雷或拆敌炸弹；
   *     门槛取 500 是为了不破坏「有排雷能力时炸雷(100) < 兑师长(140)」的既有契约。 */
  BOMB_WASTE_PEN: 150,        // 动作分：炸弹主动换 <师长(500) 且非炸弹/雷/旗的目标
  ROOT_BOMB_WASTE_PEN: 120,   // 根层硬罚（不经 inst clamp，压过搜索评估尺度）
  BOMB_CAMP_WASTE_PEN: 45,    // 行营里的炸弹出营换小子的额外罚（守住安全位与威慑）
  /* 10-28 用户棋感：团长贴着明炸弹不主动碰 = 愚蠢。旧口径下 团长×炸弹
   *   = 0 + (220−250)×0.5 = **−15**，引擎把「拆掉全场最危险的子」当亏本买卖；
   *   而炸弹能跟任何子同归于尽，司令/军长时刻被它盯着 —— 用小子拆弹
   *   是标准好棋。BOMB_KILL_BONUS 只给**非炸弹**攻击方（拿炸弹换炸弹
   *   还要赔上自己的追杀资源，不额外奖励），且**只给亏得起的小子**：
   *   matval(atk) ≤ matval(炸弹)+BOMB_KILL_MAX_LOSS 才算拆弹，
   *   否则司令(900)/军长(700)撞炸弹也领奖 ⇒ 把送子美化成战术。 */
  BOMB_KILL_BONUS: 80,
  BOMB_KILL_MAX_LOSS: 200,
  /* 12-29 用户棋感：工兵是全盘唯一排雷资源、极其稀缺宝贵，建议「工兵扫雷」却把它
   *   送进已明敌炸弹的一步射程 = 下一手被同归于尽换掉，排雷能力直接归零。
   *   动作分上给明确负分压住逼近雷区的 +34 导向；行营（明子不可吃）与主动拆弹
   *   （吃炸弹本体、双方同归于尽）不适用。 */
  ENG_BOMB_DANGER: 130,
  /* 32 轮用户棋感：工兵挖雷后若会被敌明子一步吃掉，这颗雷就别急着挖——
   *   雷永远在那儿等着，工兵（全盘唯一排雷资源）没了就再也没机会。
   *   旗门将开（cleared+1≥3，最后一雷）不罚——最后一挖哪怕换也要换。 */
  ENG_MINE_RISK_PEN: 620,        // 动作分：挖雷落点被敌明子一步可吃 ⇒ 从 MINE_BY_ENGINEER 里扣
  ROOT_ENG_MINE_RISK_PEN: 650,  // 根层硬罚（不经 INSTANT_CLAMP，同 ROOT_BOMB_WASTE_PEN 口径）
  /* ⚠ 10-21 置 0（用户反馈⑦「太爱翻子」）：这条给**所有** reveal 加了一个平坦加分，
   *   最高 12×3 = 36 分，**直接加在 α-β 的根值上**。而实测同局面下 moves 的动作分
   *   本来就比 reveal 平均高 28.1 分 —— 36 > 28 ⇒ 这条足以把整条排序翻过来。
   *   更根本的问题是**重复计数**：信息价值已经由 expectimax 展开（_revealExpected）
   *   计入了根值，再叠一层平坦奖励 = 同一件事算两遍（和 10-15「动作分注入叶子」同源）。
   *   谁想加回这类偏好，请先跑 `node _behavior.js` 看「有更要紧动作时仍翻子」的次数。 */
  PROBE_PUSH: 0,         // 对方连续只走子不翻 → 我加强翻子探测（已停用，见注释）
  /* 反排雷 / 保雷（用户技巧七：残局先保雷）—— 只认已翻明的雷（暗雷不可碰，无"雷区"可谈） */
  EVAL_MINE_THREAT: 2.5, // 已明敌雷离我明工兵越近，叶子评估越高（双向零和）；旧的 30 分×底线距离是幻影雷区
  MINE_DEFENSE_K: 30,    // 用「能吃掉它」的子拦截该工兵 → 走位加分（走根候选，防被剪掉）
  /* ── 「动作分注入叶子」实验位（10-16 头对头实测：16 局净 −4，未见收益）──
   *    原方案：_evaluate(tieAction=true) 里把 _scoreRaw best 走子分 × 系数折进叶子。
   *    实测结论：**无效**。原因是双重计数 —— α-β 本身会在下一层把这手走出去，
   *    叶子再加一次等于同一个动作算两遍；且每次叶子多调几次 _scoreRaw，节点速率下降，
   *    搜索变浅，收益相抵。Python 端那 8 条是**动作分**，正确落点是走法排序/根候选
   *    （JS 已在 _candidates 用 _scoreRaw 排序实现），不是叶子评估。
   *    真正缺的是**局面级结构特征** → 见下面 EVAL_CONTACT / EVAL_FLAG_PRESS。
   *    保留管道（传 true 仍生效），默认 0 关闭。                                    */
  EVAL_ACTION_TIE: 0,
  /* ── 局面级结构特征（这才是"评估函数太弱"的解药）──
   *    旧 _evaluate 只建模「子力 + 雷 + 营控 + 旗暴露」，缺两项能让双方不接触、各自转圈
   *    → 判和收场 / 相邻行营互跳。补回： */
  EVAL_CONTACT: 6,       // 接触压迫：我能一脚打到「吃得过的」敌明子的子数差。反僵局核心项
                         //   10-16 A/B 标定：6 → 9:5 净+4；14 → 净−3（太猛，逼容忍 AI 送菜）
  EVAL_FLAG_PRESS: 2.2,  // 旗区压力：敌旗已明时我方全体可动子向旗集结的程度（不止工兵）
  /* ── 排雷行军梯度（10-23 第十轮：给搜索一条通向「已明敌雷」的坡）──
   *   症状：某方还剩工兵、也看得见最后一颗敌雷，就是不去挖，拖到 turn-cap 和棋。
   *   根因链条（诊断脚本 `_diag_end.js` 量化）：
   *     ① `_approachBonus`(+34/步) 是**动作分**，只在 _scoreRaw 里生效；
   *        动作分进叶子的通道是根层 clamp(±150)×EVAL_ACTION_TIE(0.01) ⇒ 最多 ±1.5 分。
   *     ② `evaluate` 里唯一沾边的 EVAL_MINE_THREAT 量的是 `9-|ey-己方底线|`
   *        = 「深度越靠近敌方 nominal 半场越高」。而本变体 INITIAL_SETUP 把双方 50 子
   *        **打乱铺满全部非行营格**，雷随机散落、根本没有"雷区"这回事 ⇒
   *        它奖励的是"站得靠前"，不是"离那颗雷近"。
   *     ③ 于是 α-β 在深度 3 上看到的所有叶子对这个距离差几乎无差别 → 随机游走。
   *   解药必须是**局面状态量**（不会被搜一遍重复计数）：按真实图上距离给坡。 */
  /* 10-27 用户第十二轮 review #7 建议默认开。**配对对照实测后维持关闭**
   *   （`_probe_march.js`，同一批残局快照、只改这一个 K、各跑 60 plies 比"新增清雷数"）：
   *        K=0  → 合计新增清雷 **12**
   *        K=15 → 合计新增清雷 **10**
   *   方向是**反的**。梯度本身没带来收官改进，只有额外开销。
   *   ⚠ 别再凭"这会给 evaluate 带来新信息"就放行 —— 新信息必须兑换成新行为才有用，
   *     这里它们没兑换。真要修"AI 残局不收官"，下一步该查的链路是
   *     `_scoreCombat(MINE_BY_ENGINEER)` → `_candidates` 有没有把排雷手裁掉，而不是加距离梯度。 */
  EVAL_MINE_MARCH: 0,     // 我方每个明工兵：每近一步(+1)，到 MINE_MARCH_RANGE 为止（0=关闭）
  MINE_MARCH_RANGE: 9,    // 梯度作用半径：超出这个距离不再加分（防止开局就被拉扯）
  /* ── 残局收官梯度（第十五轮）：**对手（或己方）已无排雷能力**时的强化坡 ──
   *   确定性复现：`node _scan_end.js 4 400 1e9 300` seed=3 —— 蓝明工兵(1,2)、
   *   红方只剩 师长+军旗+3 雷（无工兵无炸弹），蓝方向红雷走 400 步一颗没挖。
   *   原因：全局坡度 K×距离(≤135) 低于叶子噪声，走两步被拽回；但把 K 全局放大
   *   又会把开局工兵拽向雷区（第十二轮实测 K=15 反而少清 2 雷）。
   *   ⇒ 门控：当对手已无工兵/炸弹（or 敌雷只剩 ≤1 颗，旗门将开）时，排雷是
   *     唯一胜路，此时才把坡度放大到能压过噪声的量级。对手同理（零和对称）。 */
  MINE_ENDGAME_K: 0,      // 残局坡度（0=关闭；量级参考：噪声 ~50 分 ⇒ 需要 ≥50/步）
  MINE_ENDGAME_OPEN: 1,   // 敌雷剩余 ≤ 此值 也走强化坡（旗门即将打开）
  /* ── 决策架构修正（10-16 第二轮，与 Python tl_ai.py 同源）── */
  CAND_COMBAT_K: 6,      // 候选桶一：战斗动作（吃/挖雷/换弹/扛旗）上限
  CAND_REVEAL_K: 4,      // 候选桶二：翻子保留数
  CAND_MOVE_K: 5,        // 候选桶三：走子（含防守回撤、工兵调度）保留数
  CAND_CAMP_K: 2,        // 候选桶四：进空营（一步进保险箱）额外保护名额
  /* 46 轮：进空营候选排序的「大子优先」权重（仅候选排序，不进任何局面估值）。
   *   CAMP_ENTER 归零后营外→营的动作分只剩基础位差，稀疏局面里会被「排长追工兵」
   *   之类噪声挤出候选（实测 炸司令夹具里 司令(2,5)→空营(3,4) 15.0 输给 工兵→营 21.0，
   *   导致 α-β 漏掉对手最佳应手）。营位有限，先让大子进营（同 45 轮营位让贤）。 */
  CAND_CAMP_MVAL_K: 3,
  /* 11-05 第十一轮 review #1：上面三个配额曾经是**虚标**的。
   *   `cap` 原来写成 `K + CAND_REVEAL_K`，而 pooled 是按 combats→reveals→moves 顺序拼的
   *   ⇒ 截断永远落在 moves 尾部。实测（`_probe_cap.js`，30 个中局局面）：
   *        根层 K=12（cap 16）：13.3% 的局面走子被砍，受损时平均少 2.25 个
   *        内部 K=8 （cap 12）：**70%** 的局面走子被砍，平均少留 1.90 个
   *   内部节点占了搜索节点的绝大多数，所以这是"中局视野窄"的直接原因，不是理论风险。
   *   10-27 用户第十二轮 review #1 决定默认开启，依据是**代价实测**（`_probe_dec.js #1`，
   *   24 个中局局面）：完成深度 3.88→3.88（零损失）、耗时 3056→3138ms（+2.7%）、
   *   节点 1957→1996（+2%）。也就是说这一处**不是**"精度换深度"的零和交易 ——
   *   第六轮那 6 项净 0 是因为它们真的拿深度换了精度，而这里 quota 是被 cap 白白吞掉，
   *   放开它不占用其它任何资源。
   *   强度侧：24 局 A/B 12-9-3 净 +3、去和 57.1%、CI[36.5%,75.5%] ⇒ 趋势为正但**不显著**，
   *   所以本改动按"修复配置语义"落地，不宣称提升棋力。  */
  CAND_CAP_WITH_MOVE: 1,
  /* 「拼掉对方最后一个可动子 = 直接赢」的动作分。旧代码里这是个裸数字 50000。
   *   注意它**不是**终局分：比 FLAG_CAPTURE(1e6) 和 WIN_STRUCT(2e5) 都小，
   *   但远大于任何正常评估项，落在这一档是刻意的（强烈倾向但不当成胜利）。 */
  COMBAT_LAST_MAN: 50000,
  /* 触发上面这条奖励所允许的**暗子数上限**（3 = 期望 ≤1 但桌上还有几个暗子时仍敢判赢）。
   *   999 = 第十一轮 review 之前的旧行为。
   *   10-27 用户第十二轮 review #3 建议改成 3。**实测后不改**（`_probe_dec.js #3`，
   *   6 局 ×300 步随机对弈）：出现同级拼子的局面 **607** 个，其中 `opMovEst <= 1`
   *   触发 **0** 次 —— 连门槛都没摸到，谈何放宽收紧。
   *   原因是数学性的：能走到这个分支说明存在一个「可吃的敌方明子」⇒ visible ≥ 1；
   *   而 est = visible + hidden·X/T ≤ 1 要求 hidden·X/T = 0，即对方池里可动兵种配额 X 已归零
   *   （只剩雷/旗）。此时对方确实再无可动之子，判赢不冤。
   *   ⇒ 3 和 999 都是 no-op。保持旧值，避免再有人花一轮去 A/B 一个不可能触发的分支。 */
  COMBAT_LAST_MAN_HIDDEN: 999,
  /* 10-26 第十一轮 review #4：翻子期望展开里，"残差代表"用矩匹配挑选（0=取第 k+1 名）。
   *   开局信念池严格均匀 ⇒ 六成概率压在一个 20 路并列里随便挑的人头上。详见 _revealSamples。
   * 10-27 用户第十二轮 review #4 决定默认开启，依据 `_probe_tail.js`（803 个局面，K=3）：
   *     残差质量均值 0.603（六成概率压在"代表"一人头上）
   *     尾部并列度 64.3% / 尾部身份分跨度 236.7
   *     当前挑法的加权误差 9.16 → 矩匹配后 3.36（**−63.3%**）
   *   开局信念池严格均匀 ⇒ 不用矩匹配就等于在 20 路并列里随便挑。代价只有 O(尾部长度)。 */
  REVEAL_TAIL_MOMENT: 1,
  EVAL_ENGINEER: 14,     // 残局资源：工兵（唯一能拆雷）—— 按「对方剩余雷数」零和加权
  EVAL_BOMB: 2,          // 残局资源：炸弹。必须压在「炸弹换敌大子」的子力收益之下，
                         //   否则 AI 会抱着炸弹站着不动，放过贴脸兑司令的机会（见 test 28）
  BOMB_FLAG_HOLD: 0.5,   // 炸弹冲旗欲望打对折（留住一次性资源）
  BIG_GUARD_HOME: 60,    // 大子回己方已明旗 2 格内：守家
  BIG_LEAVE_HOME: -30,   // 大子远离己方旗区
  INSTANT_CLAMP: 300,    // 根层即时分上限：扛旗(1e6)/挖雷(800) 一律压到此值
  /* 0.01 时吃子/炸司令的战术分最多折算 ±1.5 分，完全压不过行营/位置的静态差 ⇒
   * 深度 1~2 的搜索里「白吃团长」「炸军长」会输给翻子或走闲棋（实测漏吃 25/160 步）。
   * 0.06 下：炸司令(+340)→+18、吃团长(+148)→+8.9，而普通走子(~15)只 +0.9；
   * 真正的送子/亏本交换仍由叶子真实子力差否决（如司令撞炸弹 −17.1）。 */
  INSTANT_K: 0.06,
  HIDDEN_POOL_STRICT: 0, // =1 时 hiddenPool 自洽失败直接 throw（测试专用，默认降级）
  /* 10-21 棋感 ⑦「太爱翻子」的压舱石，默认 0=关闭，用 A/B 决定去留。
   *   实测（_rd7b）：AI 选翻子时，备选战斗动作的搜索分只低 9~15 —— 而 evaluate 里
   *   `EVAL_MINE_THREAT` 一项就能带来 ±6 的样本间抖动（换个采样口径就翻号：_rd7c 采
   *   25 局得翻子 +5.14，_rd7d 采 20 局得 −6.08）。也就是说**这十几分差距是噪声级别**，
   *   AI 在"吃子"和"随便翻一张"之间基本随机抖动 ⇒ 玩家看到的就是"其他更重要的动作
   *   居然没有翻子优先级高"。
   *   给**有强制后果**的动作（吃子/挖雷/换弹/扛旗）加一个根层偏置：
   *   量级必须 > 噪声(≈6) 但 << 真实差距(几十~几百) ⇒ 只在两者难分时起作用。 */
  /*   A/B：24 局净 +3（11胜8负5和）= 噪声级别 —— **不能声称它让 AI 变强了**。
   *   16 轮校准到 40 并加 inst>0 门槛：翻子期望多代表分摊后稳定在 ~+25 区间，
   *   12 分压不住 ⇒ 实战漏吃 25/160 步；40 分（仅正收益吃子）降到 3/160 步，
   *   同时「司令撞炸弹」被门槛挡住、白送子仍为 0。 */
  ROOT_TACTIC_BIAS: 40,
  /* ── 一致世界抽样（13 轮，对照"信念池众数"）────────────────────────────
   *   实测：`_modalPiece` 猜中暗格真实身份的比率 **9.7%**（372 个暗格样本，中局）。
   *   也就是说搜索内部每翻一次暗子，90% 的情况下整个子树都建立在错误世界上 ——
   *   而且**错得系统化**（永远假设是「排长/连长」这种最常见的兵种），
   *   于是"对手暗格里会不会是司令"这类风险在深度 ≥2 上根本不存在。
   *   规则层已确认「任何子都不能碰未翻开的棋子」（tryStep），所以风险不在"踩雷"，
   *   而在**搜索对暗子世界的建模**。这里改成「一次 choose 抽一副完整牌」：
   *   按信念池配额洗牌后铺到全部暗格，整棵树共用这一副 ⇒ 一致（不是每节点重抽），
   *   成本 = 一次洗牌（~25 格）。配合 ROOT_WORLDS>1 就是多世界平均/分位。 */
  WORLD_SAMPLE: 1,       // 1=内部节点翻暗子用一致世界抽样；0=旧行为（信念池众数，9.7% 命中）
  ROOT_WORLDS: 1,        // 根层采样世界数：1=单世界（预算不变）；>=2 多世界（成本 ×N）
                         //   01-01：翻子不再读世界身份（_simulate 用信念池众数）后，
                         //   单世界已稳定（24/24 抢营、24/24 堵营，depth2 全保），无需多世界
  ROOT_ROBUST_Q: 0.25,   // 多世界聚合分位：>0 取分位（保守/风控）；=0 取概率均值
  REVEAL_SAMPLES: 3,     // 顶层翻子期望展开：概率最高的兵种枚举数
  /* 16 轮核心修复：旧实现把整个尾部（开局高达 87.5% 概率质量）**全压在单一
   * 「矩匹配代表」上**。而 _evaluate 对军旗/工兵/雷的项是非线性的，一个身份代表
   * 一整段尾部 ⇒ 翻子期望随这个随机身份剧烈抖动（实测同一局面不同翻点相差 27 分，
   * 压过进营/吃子，造成"该进营不进营、该吃子不吃子"）。
   * 改为取尾部 4 个代表按各自真实概率比例分摊 rest：总概率仍精确为 1，单点权重
   * 从 0.875 降到 ≤0.3，成本仅比旧版多 3 次叶子展开（远低于全枚举 12 种）。 */
  REVEAL_TAIL_REPS: 4,
  PROBE_DENSITY_K: 6,    // 无明敌雷时，按「暗格密度」挑几个敌方暗格当工兵探路目标。
                         //   0 = 关闭（回到旧行为）；第三轮 review 第 3 条
  /* ── 第三轮 review（10-16）：搜索视野 + 残局结构 ── */
  /* 19 轮：2 → 3。原因：depth 3 的根搜索里，内部节点最多只剩 depth 2；把内部翻子期望
   *   展开的触发深度提到 3 后，depth-3 中局不再做「内部节点 2 样本期望展开」这个最贵
   *   的乘法（实测 single step: _revealExpected 51 次/387ms 嵌套、占 d3 层大半）⇒
   *   280ms 预算下 depth 3 稳定完成：3 seeds×30 步 depth3 17→80/90，avgMs 250→129。
   *   A/B（`_ab13.js 4 900 --feat REVEAL_NODE_DEPTH=3:2`，8 局，PVS 两侧皆开）：
   *     5 胜 2 负 1 和，net +3，去和胜率 71.4%（CI[35.9%, 91.8%]，样本不足但点估计为正）。
   *   代价：中局内部节点的翻子候选退回单样本众数近似（与 depth<2 时的旧行为一致）。 */
  REVEAL_NODE_DEPTH: 3,  // 内部节点做翻子期望展开所需的最小剩余深度
  REVEAL_NODE_K: 2,      // 内部节点抽样子数（顶层用 REVEAL_SAMPLES）
  REVEAL_NODE_SHARE: 0.5,// 节点预算用掉过半后停止内部展开（宁可深一层，不要宽一分）
  // 残局必胜结构：全部做成「term(我) - term(敌)」⇒ 换边严格取负（零和）
  //   ⚠ 量级刻意**低于** FLAG_CAPTURE(1e6)：这些结构除第 ① 条外都不是强制的，
  //   对手还能拦截 / 吃掉我的工兵。假 +1e9 会让 AI 一头扎进死路且无法回头，
  //   而一个"压得住小便宜"的有界分同样能纠正绕路行为，代价可控得多。
  /* 10-27 用户第十二轮 review #6 建议从 200000 降到 10000。**不改**，理由见触发门槛：
   *     `oMov === 0 && oHid === 0 && (blockedS <= 0 || 己方有明工兵)`
   *   oHid 取自**信念池配额**（不是开图），oHid=0 意味着对手连一个未观测名额都没有；
   *   oMov=0 意味着对手连一个可动明子都没有。两条同时成立时，对手唯一合法的棋只有
   *   "翻我的暗格"，而翻出来的若是对手自己的子 ⇒ 与 oHid=0 矛盾，故不可能。
   *   ⇒ 门槛成立的那一刻就是**真必胜**（只剩走完流程），给接近胜利的分是对的。
   *   用户担心的"为了制造瘫痪而走极端"在数学上无法发生：AI 造不出 oHid=0，
   *   那要靠对手自己的名额耗尽。降档只会让"准胜利"掉到和常规材料项可比的范围，
   *   反而可能让 AI 在必胜局面里为了一个小便宜绕路。 */
  WIN_STRUCT: 200000,    // ① 对手彻底瘫痪：无明暗可用之子（真正强制）
  WIN_STRUCT_STEP: 60,   //    还要隔着几颗雷才够得到旗门，每颗扣一点（偏好快的转换）
  FLAG_RUSH: 220,        // ② 旗门已开 + 敌旗已明时，明工兵逼近敌旗每近一步
  MINE_MONOPOLY: 120,    // ③ 排雷垄断：对手再也不可能有工兵 × 还挡着他的我方雷数
  /* ── 42 轮：集中式动作特征权重表（教练型可解释策略）────────────────────
   *   12 维公开信息特征，每维归一化到约 [-1,1]，权重单位统一为「分」，
   *   由离线决策级标定产生（_fit_feat.js），在线只做一次线性点积，零额外搜索开销。
   *   FEAT_ON=0 时特征分不参与决策（42 轮行为等价收敛；43 轮标定后置 1）。 */
  FEAT_ON: 0,
  FEAT_SHOW: 1,          // 教练面板按标定权重展示 Top-3 特征贡献（不改变决策）
  FEAT_REPLACE: 0,       // 1=特征分取代旧根层偏置；0=叠加（标定/对拍开关）
  /* 44 轮：残局多世界采样 —— 暗格 ≤10 时信息接近全明，单副抽样世界容易系统性
   *   赌错暗子身份；按公开信念池抽 N 副一致世界分别搜再聚合，节点预算按份摊分。 */
  END_MULTIWORLD_DARK: 10,
  END_MULTIWORLD_N: 3,
    /* 43 轮离线决策级标定（_fit_feat.js 4 局 3390 样本，留出集 R²=0.62）：
     *   对 40 轮手工根层偏置的 12 维线性压缩，单位=分×100；仅用于教练讲解，
     *   FEAT_ON=0 ⇒ 不参与决策，避免线性近似损失 38% 非线性信息。 */
    FEAT: {
    loot: 3, recap: 3, engKey: 0, camp: 2,
    threat: 1, bomb: 1, flag: 1, info: 0,
    tempo: 0, predict: 0, belief: 1, opening: 0,
  },
};
const FEAT_CN = {
  loot: '落袋', recap: '反吃风险', engKey: '工兵钥匙', camp: '营位',
  threat: '威胁圈', bomb: '炸弹纪律', flag: '旗门推进', info: '信息',
  tempo: '节奏', predict: '对手反击', belief: '暗子期望', opening: '阶段',
};

/* 营价值系数：开局/中盘（暗子多）全力抢营；残局（盘面已明）营无意义，求战。
 * 防止"残局全员蹲营 + 场上子被双向目标拉扯打转"的死局。 */
function campFactor(st) {
  /* ⚠ 10-21：旧实现在暗子 <8 时返回 **0** —— 也就是**残局占营的价值整体归零**，
   *   连同 `EVAL_CAMP_CENTER`（中营）一起失效。这是用户棋感 ②「中营不占据」的一半原因。
   *   原意写在 Python 端 `_camp_factor` 的 docstring 里：**防止残局全员蹲营拖节奏**。
   *   但那条顾虑主要针对的是「大子为了躲惩罚而不上铁路」—— 见 railFactor，
   *   它保留原来的归零语义即可，不必把行营的防御价值一起赔进去。 */
  let dark = 0;
  for (const [c, p] of st.cellPiece) if (p && !st.cellRevealed.get(c)) dark++;
  if (dark >= 15) return 1;
  if (dark >= 8) return 0.7;
  return 0.45;                       // 残局：行营的防御价值并不消失
}
/* 「大子站铁路」的惩罚 Scaling：保留原始的**残局归零**语义。
 *   这样做会让残局大子自由穿行铁路 —— 正是 Python 端那条注释想要的求战倾向，
 *   同时也不会连带惩罚"占营"，两件事被拆开了。 */
function railFactor(st) {
  let dark = 0;
  for (const [c, p] of st.cellPiece) if (p && !st.cellRevealed.get(c)) dark++;
  if (dark >= 15) return 1;
  if (dark >= 8) return 0.5;
  return 0;
}

class HeuristicAI {
  constructor(side, rng, temperature) {
    this.side = side;
    this.rng = rng || Math.random;
    this.temperature = (temperature === undefined ? W.RANDOM_JITTER : temperature);
    this._recent = [];          // 我最近几步 move 的 (src>dst)，用于防重复走子
    this._nodes = 0;            // α-β 主搜索节点计数（预算控制）
    this._qnodes = 0;           // 静态搜索节点计数（独立预算，不挤占主搜索）
    this._deadline = Infinity;  // α-β 时间预算
    this._aborted = false;      // 本层是否被时间/节点预算截断（分数不可比）
    this._rootK = 0;            // >0 时覆盖根层候选数（首层窄化用）
    this._world = null;        // 当前一致的暗子世界（cell -> piece），每次 choose/每世界重建
    this.lastChoice = null;     // 上一次决策的可解释结构（蓝方逐步理由）
    this._poolNow = null;      // 当前候选评分用的信念池缓存（同一状态内复用）
    this._poolNowSt = null;
    this._predCache = null;    // 19 轮：根层「预测→决策」扣分缓存（一次 choose 内按动作 key 复用）
    this._ivMax = 0;            // 翻格信息价值缓存（按 state 引用，避免每候选重建 Belief）
    this._ivSt = null;
    this._beliefNow = null;     // 23 轮：hiddenBelief 单槽缓存（按 state 引用）
    this._beliefNowSt = null;
  }

  /* ═══════════ 主入口：定色期 expectimax / 对局期 α-β（中等强度）═══════════ */
  choose(st) {
    if (st.winner || st.draw) return null;
    /* ═══ 缓存生命周期 = 一次 choose（10-28 修）══════════════════════════
     *   `_poolNow` 按 state **引用**缓存。但真实对局的 st 是同一个对象被就地改写
     *   （applyAction 改 cellPiece / cellRevealed / dead），引用永远相等。
     *   旧代码只在深搜路径**末尾**清缓存 ⇒ `_setupChoose`（定色期）和提前 return
     *   的路径不清：SETUP 结束后进入 PLAY，池还停在 rev=0 的 50 枚，而盘上只剩
     *   48 个暗格 ⇒ `_makeWorld` deck 50 ≠ 48 返回 null → `_simulate` 退回
     *   `_modalPiece` 众数 → 往盘里塞出第 4 个排长（超过编制）→ hiddenPool 自洽
     *   失败 → 整棵搜索树用降级池（实测 143 次建世界有 38 次为空）。
     *   ⇒ 入口一律清，生命周期严格限制在一次 choose 内。 */
    this._poolNow = null; this._poolNowSt = null;
    this._beliefNow = null; this._beliefNowSt = null;
    this._covCache = null;                  // 39 轮：真实对局 st 就地改写，威胁圈缓存必须随 choose 失效
    this._ivSt = null;
    this._world = null;
    this._predCache = null;
    this._nodeCap = null; this._qnodeCap = null;
    const side = st.currentSide;
    const acts = legalActions(st, side);
    if (!acts.length) return null;

    /* ── 定色期：REVEAL 当机会节点，按翻出红/蓝概率算期望（轻量 expectimax）── */
    if (st.phase === 'SETUP') return this._setupChoose(st, acts);

    /* ── 对局期：迭代深化 α-β（深度 2→4）+ 静态搜索（吃子延伸），叶子信念期望 ──
     *   迭代深化：先浅层拿一个可用着法，预算富余就加深重搜（浅层结果用来排根候选，
     *   让深层的内部 α-β 剪得更狠）。保留「最后一个完整迭代」的结果 → 时间是硬上界。── */
    this._nodes = 0;
    this._qnodes = 0;
    this._deadline = Date.now() + W.AB_TIME_MS;
    let dark = 0;
    for (const [c, p] of st.cellPiece) if (p && !st.cellRevealed.get(c)) dark++;
    const depthBase = dark >= W.AB_DEPTH_DARK ? W.AB_DEPTH_MIN : W.AB_DEPTH_MIN + 1;
    const depthMax  = dark >= W.AB_DEPTH_DARK ? W.AB_DEPTH_MIDMAX : W.AB_DEPTH_ENDMAX;

    // 判和线前饥饿系数：接近判和时把吃子欲望拉满（防双方谨慎到和棋）
    const hunger = Math.min(1, st.noCaptureStreak / 45);
    // 用户技巧八：对方长时间只走子不翻子 → 在调整布局，我加强翻子探测
    let oppQuiet = 0;
    for (let i = st.history.length - 1; i >= 0; i -= 2) {   // 对手最近的动作
      const h = st.history[i];
      if (h && h.kind === 'move') oppQuiet++; else break;
    }
    const probe = oppQuiet >= 3 ? W.PROBE_PUSH * Math.min(3, oppQuiet - 2) : 0;

    let ranked = null, depthDone = 0, pv = null, prevRanked = null;
    let abortedLayers = 0;                              // 被预算截断丢弃的层数（诊断）
    const tStartID = Date.now();
    let layerMs = [], layerNodes = 0;
    /* 一步一副牌：世界在**整次迭代深化之前**抽好，所有层共用。
     *   若改成"每层重抽"，第 2 层的 PV 到了第 3 层是在另一个世界上被重估的 ——
     *   名次可以整体翻转，迭代深化的意义就没了（第十二轮"分数不可比"的同款错误）。
     *   跨步之间自然会换世界，那就是我们要的"多世界再采样"。 */
    const NW = (dark > 0 && dark <= W.END_MULTIWORLD_DARK)
      ? Math.max(1, W.END_MULTIWORLD_N | 0) : Math.max(1, W.ROOT_WORLDS | 0);
    /* 多世界按份摊分节点预算，总搜索量不随世界数膨胀 */
    this._nodeCap = NW > 1 ? Math.max(80, Math.round(W.AB_NODE_CAP / NW)) : null;
    this._qnodeCap = NW > 1 ? Math.max(40, Math.round(W.QS_NODE_CAP / NW)) : null;
    let base = st;                                         // 搜索基态（含一致世界）
    this._world = this._makeWorld(st);
    if (this._world) base = this._applyWorld(st, this._world);   // NW>1 时候选生成也用一致世界
    const dStart = Math.min(W.AB_DEPTH_START || depthBase, depthBase);
    for (let d = dStart; d <= depthMax; d++) {
      const tLayer = Date.now();
      this._rootK = (d === dStart) ? W.AB_ROOT_K_FIRST : 0;   // 首层窄化：保证至少一层能搜完
      let cands;
      if (W.AB_ROOT_K_LATER > 0 && d >= W.AB_ROOT_K_LATER_DEPTH && prevRanked && prevRanked.length) {
        /* 深层窄化：只重搜上一层排名靠前的候选（按 base 分，不含温度噪声）。
         * 仍在 base 上重新跑 _candidates 太贵也没必要——直接复用上层的动作对象。 */
        cands = prevRanked.slice().sort((x, y) => y.base - x.base)
          .slice(0, W.AB_ROOT_K_LATER).map(x => x.a);
        if (pv && !cands.some(a => a === pv || (a.kind === pv.kind && a.src === pv.src
            && a.dst === pv.dst && a.target === pv.target))) cands.unshift(pv);
      } else {
        cands = this._candidates(base, side, d, true, pv);
      }
      this._rootK = 0;
      if (!cands.length) break;
      /* 19 轮 PVS：根候选按上一层 base 分降序 —— 好候选先搜，差候选才享受空窗口剪枝。
       *   上一层没出现的候选（新进池的）排最后，仍会被空窗口验证；若确实更强会
       *   在 fail-high 后全窗口重搜取精确值，不丢候选。 */
      if (W.ROOT_PVS && prevRanked && prevRanked.length) {
        const bm = new Map();
        for (const x of prevRanked) bm.set(this._actKey(x.a), x.base);
        cands = cands.slice().sort((x, y) =>
          (bm.has(this._actKey(y)) ? bm.get(this._actKey(y)) : -1e18)
          - (bm.has(this._actKey(x)) ? bm.get(this._actKey(x)) : -1e18));
      }
      this._aborted = false;                              // 每层重新计：本层是否被预算截断
      const r = (NW === 1)
        ? this._rootRank(base, side, d, cands, hunger, probe)
        : this._rootRankWorlds(st, side, d, cands, hunger, probe, NW);
      if (!r || !r.length) break;
      /* 本层被预算截断 ⇒ 分数不可比 ⇒ **整层丢弃**，保留上一层的完整结果。
       * （旧实现无条件采纳，于是"最后一层"经常是半截数据决定的着法 ——
       *   这是最伤的一类 bug：它不一定变弱，但会让深搜白做、且结果不可解释。） */
      if (this._aborted) {
        abortedLayers++;
        /* 13 轮 A/B 结论（18 局，净 −2，去和胜率 42.9%，CI[21%, 67%]）：
         *   曾经在这里「采纳队首候选」（标准 ID 做法：本层虽被截断，但队首是全窗口
         *   搜过的，比上一层好就采纳）。**实测没有收益、点估计偏负** —— 原因和 12 轮
         *   那条注释一致：截断层的分数混了"真值"和"半路静态值"，队首那一条也不能
         *   幸免（它的子树同样被截断，只是截得更深）。
         *   ⇒ 保持「整层丢弃」。真正必须修的是**丢弃之后不能掉进 acts[0]**
         *     （见下面 _staticBest 与 AB_ROOT_K_FIRST）。 */
        break;
      }
      ranked = r; prevRanked = r; depthDone = d;
      /* 19 轮：PVS 下候选带着「上界/精确」标记（exact）。下一层的 PV 只能取**精确值**
       *   最高的那个（上界候选可能虚高，不能当 PV 排到根首）。关闭 PVS 时行为同旧版。 */
      if (W.ROOT_PVS && r.some(x => x.exact)) {
        let bi = -1, bv = -1e18;
        for (const x of r) if (x.exact && x.base > bv) { bv = x.base; bi = r.indexOf(x); }
        pv = r[bi].a;
      } else {
        pv = r[0].a;                                      // 本层最优 → 下一层排在根首
      }
      layerMs.push(Date.now() - tLayer);
      layerNodes = this._nodes;
      /* ── 何时停止加深（10-21 第八轮 P2-1）───────────────────────────────
       * 旧判据是「节点数 > AB_NODE_CAP × AB_ID_STOP(0.55)」→ 2200 的预算里
       * 只用到 1210 就放弃加深。但节点成本差异极大：一个 _ab 节点内含
       * _candidates（_scoreRaw 全排序）+ _revealExpected（克隆+多次估值），
       * 开局的走私节点比残局贵一个量级 ⇒ 用"节点个数"这种粗略代理来判断
       * "还能不能更深"，会在最需要深度的开局阶段提前退出。
       *
       * 迭代深化的标准做法是**按时间外推**：搜索树节点数随深度近似指数增长，
       * 若本层用了 T 毫秒，下一层大致要 branching×T（保守取 AB_ID_TIME_MUL 倍）。
       * 剩余预算不够 ⇒ 现在就停，避免出现"搜到一半被判定力性截断"的废层。
       * 节点数仍然保留，作为防止时间预算失效时的硬化安全上限。
       * （mul 的默认取值与实测数据见 W.AB_ID_TIME_MUL 的注释 —— 别凭直觉改。） */
      const remainMs = this._deadline - Date.now();
      const lastMs = layerMs[layerMs.length - 1];
      const outOfNode = this._nodes > W.AB_NODE_CAP * W.AB_ID_STOP;
      const outOfTime = W.AB_ID_TIME_MUL > 0 && remainMs < lastMs * W.AB_ID_TIME_MUL;
      if (outOfNode || outOfTime) break;
    }
    if (ranked) this.lastID = { depth: depthDone, abortedLayers, layerMs, nodes: layerNodes,
                                totalMs: Date.now() - tStartID };
    if (!ranked || !ranked.length) return this._staticBest(base, side, acts);
    ranked.sort((x, y) => y.s - x.s);
    const best = ranked[0].a;
    this.lastChoice = this._explainPlay(st, ranked, depthDone);       // 蓝方逐步理由
    /* 23 轮：把本步用到的概率规划依据附在决策上（UI 只显示一句依据，不单列概率表） */
    {
      const bp = this._beliefPlan(st, side, best, this._belief(st));
      if (bp.why) this.lastChoice.plan = bp;
    }
    /* 35 轮：教练型输出 —— 阶段 + 棋理归类挂在决策上，建议面板照此讲解 */
    this.lastChoice.teach = this.explainAction(st, side, best);
    /* 18 轮：对最佳着法做「对手最强回应」预测（只读公开信息，仅用于思路面板）。 */
    {
      const st2f = this._simulate(st, side, best);
      if (st2f) {
        const pr = this._forecastReply(st2f);
        if (pr) this.lastChoice.predict = pr;
      }
    }
    if (best.kind === 'move') {
      this._recent.push(best.src + '>' + best.dst);
      if (this._recent.length > 4) this._recent.shift();
    }
    this._poolNow = null; this._poolNowSt = null;   // 真实状态即将被落子改变，弃缓存
    this._ivSt = null;                              // 翻格 infoValue 缓存同步失效
    this._world = null;                             // 世界是一次性的：残留在下一步会污染搜索
    return best;
  }

  /* 根节点一层：对每个候选做全窗口搜索（分数可横向比较，用于解释面板的 gap） */
  /* ── 翻子的**期望展开**（10-16 第二轮 P2，对应 Python _reveal_expected）──
   *   翻子是机会节点，不是确定转移。旧实现在模拟时把该格换成「信念池众数」，
   *   于是"翻不翻"这个判断被单一假设决定 —— 开局「先翻牌再走棋」阶段，
   *   AI 的选择质量实际退回贪心。
   *   这里在**根层**枚举 Belief 里最可能的 REVEAL_SAMPLES 种身份，
   *   各自跑一次估值再按概率加权（内部节点仍用单样本近似，避免分支爆炸）。 */
  /* ── 机会节点的抽样身份列表（top-k + 尾部多代表）──
   *   取信念池里最可能的 k 种身份，剩下的尾部质量**不做重归一化**，
   *   而是由尾部 REVEAL_TAIL_REPS 个代表按真实概率比例分摊。
   *   旧写法把全部尾部质量压在单一代表身上（开局达 87.5%），见下方 16 轮说明。 */
  _revealSamples(st, k = W.REVEAL_SAMPLES, reps = W.REVEAL_TAIL_REPS) {
    const pool = this._pool(st);
    const tot0 = pool.nR + pool.nB;
    if (!tot0) return [];
    const items = [];
    for (const S of ['R', 'B']) {
      for (const rk in pool[S]) {
        const n = pool[S][rk];
        if (n > 0) items.push([S, rk, n / tot0]);
      }
    }
    if (!items.length) return [];
    items.sort((x, y) => y[2] - x[2]);
    const out = items.slice(0, k);
    const rest = 1 - out.reduce((s, x) => s + x[2], 0);
    if (rest > 1e-6 && items.length > out.length) {
      /* ── 10-26 第十一轮 review #4 的**真**问题（比review点出的那条严重）──
       *   items 已按概率降序 ⇒ items[k] 就是尾部最高概率者，review 建议的"尾部里取最
       *   大概那一位"与现状逐字相同。但顺着这条线量下去发现更难受的事实：
       *   **开局信念池严格均匀**（混排 50 子铺满非行营格，编制定额几乎都是 3 枚
       *   ⇒ 每个兵种 p=0.06）。实测 `_probe_tail.js`（803 个局面）：
       *       残差质量均值 0.603  —— 六成概率压在"代表"一个人身上
       *       尾部并列度均值 64.3% —— 有这么大比例的种类与最高概率打成平手
       *       尾部身份分跨度均值 189.8 —— 挑到谁 heads 差近两百分
       *   ⇒ 也就是review担心的"高估某个假设"从量级的角度是成立的，只是成因是**并列**，
       *     不是"取错了第 k+1 名"。具体挑到谁由对象键序决定，纯属噪声。
       *   修法：对尾部做**矩匹配** —— 取身份分最接近「尾部概率加权均值」的那一位当代表，
       *   使"用一个假设代表整段尾部"的加权误差最小。实测误差 10.81 → 4.85（-55%），
       *   而 `_setupIdentityValue` 是 O(1)，成本可以忽略。
       *   ⚠ 残局池不再均匀时（某一两种身份占压倒性概率），矩匹配自然回到"最可能的那一位"。 */
      const tail = items.slice(out.length);
      /* 16 轮修正：尾部**多代表按概率比例分摊**，不再单点承载全部 rest。
       * 矩匹配仍用于挑选「身份分覆盖尾部均值」的 reps 个代表，但每个代表拿到的
       * 权重 = 自身真实概率 × rest / Σ(代表真实概率) —— 既保总概率精确为 1，
       * 又把单点权重从 0.60~0.88 压到 ~0.2，消除翻子期望的随机尖峰。 */
      let picks;
      if (W.REVEAL_TAIL_MOMENT && tail.length > reps) {
        let mass = 0, acc = 0;
        for (const it of tail) {
          acc += it[2] * this._setupIdentityValue(st, null, it[0], it[1]);
          mass += it[2];
        }
        const target = mass > 1e-12 ? acc / mass : 0;
        picks = tail.slice().sort((a, b) =>
          Math.abs(this._setupIdentityValue(st, null, a[0], a[1]) - target) -
          Math.abs(this._setupIdentityValue(st, null, b[0], b[1]) - target))
          .slice(0, reps);
      } else {
        picks = tail.slice(0, reps);
      }
      const wsum = picks.reduce((s, x) => s + x[2], 0);
      const scale = wsum > 1e-12 ? rest / wsum : 0;
      for (const [S, rk, p] of picks) out.push([S, rk, p * scale]);
    }
    return out;
  }

  /* 构造「这一格 = hypo」的条件局面并完成翻明。
   *   返回：st2 成功；false = 本样本 applyAction 失败（跳过该样本）；
   *        null  = 不变量校验失败（调用方必须整手退回单样本路径）。
   *   ⚠ 不能顺手置 cellRevealed=true：doReveal 开头会拿「已翻明」把这次 reveal 判为非法
   *     —— 那样每种假设都失败，期望值恒为 null，整手翻子就从候选里消失了。
   *     翻明动作本身由 applyAction 完成。 */
  _revealHypoState(st, side, a, hypo) {
    /* 条件世界（整盘一致）：只把这一格换成 hypo 而其余暗格保留真值会让
     * 明子计数超出编制（排长 4>3），hiddenPool 直接降级。 */
    const cw = W.WORLD_SAMPLE ? this._conditionWorld(st, a.target, hypo) : null;
    const st2 = cw ? this._applyWorld(st, cw) : cloneState(st);
    if (!cw) st2.cellPiece.set(a.target, hypo);
    else st2.__w = cw;
    const r = applyAction(st2, side, a);
    if (!r.ok) return false;
    /* ── 不变量校验（第三轮 review 第 4 条）──
     *   这条路径依赖一个引擎语义：「reveal 只是把已存在的暗子翻明，不会随机生成」
     *   （身份在 initialSetup 时就固定在 cellPiece 里，reveal 只改 cellRevealed）。
     *   若将来引擎改成 reveal 时按 rng 生成身份，这里会**静默失效**：
     *   applyAction 照样成功，但假设被覆盖 ⇒ 期望展开退化成看运气。
     *   ⚠ 16 轮修复：旧代码比较对象引用（`!== hypo`）。`_conditionWorld` 的短路分支
     *   （世界已把 target 设成同身份）直接返回原 world —— 那枚棋子是**另一对象**，
     *   逐样本返回 null ⇒ 翻子期望整体失效并退回 `_simulate`（modal 替换）。
     *   这里改为比身份（side+rank）。 */
    const got = st2.cellPiece.get(a.target);
    if (!got || got.side !== hypo.side || got.rank !== hypo.rank) return null;
    if (!st2.cellRevealed.get(a.target)) return null;
    if (!st2.winner && !st2.draw) endOfTurnLight(st2);
    return st2;
  }

  _revealExpected(st, side, a, depth, k, alpha, beta, reps) {
    const lo = alpha === undefined ? -1e18 : alpha;
    const hi = beta  === undefined ?  1e18 : beta;
    const cands = this._revealSamples(st, k || W.REVEAL_SAMPLES, reps === undefined ? W.REVEAL_TAIL_REPS : reps);
    if (!cands.length) return null;
    let acc = 0, tot = 0;
    for (const [S, rk, p] of cands) {
      /* 机会节点每份样本都会跑一次完整子树：预算到点必须立刻止损，
       * 否则根层 3+4 个样本 × 深搜能把 280ms 硬预算拖到秒级。 */
      if (Date.now() > this._deadline) { this._aborted = true; break; }
      const st2 = this._revealHypoState(st, side, a, P(S, rk));
      if (st2 === false) continue;
      if (st2 === null) return null;
      /* 机会节点子树必须沿用父层 α-β 窗口：传 (-1e18,1e18) 会让每个样本
       * 内部完全失去剪枝（实测 280ms 预算下这一处吃掉大半节点，深度 2/3
       * 层频繁被截断作废）。根层调用仍不传窗口 → 全窗口保证候选可比。 */
      acc += p * this._terminal(st2, depth - 1, lo, hi);
      tot += p;
    }
    return tot > 0 ? acc / tot : null;
  }

  /* ── 19 轮：根层 PVS 专用的翻子期望 ─────────────────────────────────────
   *   候选的阈值是「本候选总分必须 > alphaWin（= alphaBest − extra）」。
   *   第一遍：每个样本以窗口 (alphaWin, +∞) 搜对手节点 —— 对手（min 节点）一找到
   *     值 ≤ alphaWin 的反驳即剪枝。fail-low 返回的是**期望值的上界**（fail-soft
   *     定理）；返回 > alphaWin 的样本在该窗口内是精确值。
   *   → 若所有样本上界的加权平均 ≤ alphaWin ⇒ 真期望 ≤ 该平均 ≤ 阈值，安全 fail-low，
   *     返回 { val, exact: false }（val 为上界）。
   *   → 若上界平均 > alphaWin ⇒ 把 fail-low 的样本逐一以全窗口 (-1e18, 1e18) 重搜，
   *     重算精确期望，返回 { val, exact: true }。
   *   返回 null = 期望展开不可用（空池/不变量失败/被截断）→ 调用方退回全窗口路径。 */
  _revealExpectedPVS(st, side, a, depth, alphaWin, k, reps) {
    const cands = this._revealSamples(st, k || W.REVEAL_SAMPLES, reps === undefined ? W.REVEAL_TAIL_REPS : reps);
    if (!cands.length) return null;
    const vs = new Array(cands.length).fill(0);
    const low = [];
    let acc = 0, tot = 0;
    for (let i = 0; i < cands.length; i++) {
      if (Date.now() > this._deadline) { this._aborted = true; return null; }
      const [S, rk, p] = cands[i];
      const st2 = this._revealHypoState(st, side, a, P(S, rk));
      if (st2 === false) continue;
      if (st2 === null) return null;
      const v = this._terminal(st2, depth - 1, alphaWin, 1e18);
      vs[i] = v; acc += p * v; tot += p;
      if (v <= alphaWin) low.push(i);
    }
    if (this._aborted || !(tot > 0)) return null;
    const val = acc / tot;
    if (val > alphaWin && low.length) {
      let acc2 = 0, tot2 = 0;
      for (let i = 0; i < cands.length; i++) {
        if (Date.now() > this._deadline) { this._aborted = true; return null; }
        const [S, rk, p] = cands[i];
        let v = vs[i];
        if (low.includes(i)) {
          const st2 = this._revealHypoState(st, side, a, P(S, rk));
          if (st2 === false) continue;
          if (st2 === null) return null;
          v = this._terminal(st2, depth - 1, -1e18, 1e18);
          if (this._aborted) return null;
        }
        acc2 += p * v; tot2 += p;
      }
      if (!(tot2 > 0)) return null;
      return { val: acc2 / tot2, exact: true };
    }
    return { val, exact: low.length === 0 };
  }

  /* ── 造一个「一致世界」：按信念池配额洗牌，铺到全部暗格 ──
   *   一致性是重点：整棵树（根候选 × 内部节点）共用这一副牌，
   *   否则同一局面的两个分支会用两套互相矛盾的暗子身份，剪枝就失效了。 */
  /* 把一副世界牌**整盘**铺到状态上（克隆后替换全部暗格）。
   *   ⚠ 只换被翻的那一格是不够的：其余暗格仍是真实身份，明子计数会撞穿编制
   *     （实测：red 出现第 4 个排长 → hiddenPool 自洽失败 → 整棵树用降级池）。 */
  _applyWorld(st, world) {
    const st2 = cloneState(st);
    for (const [c, p] of world) {
      if (!st2.cellPiece.get(c)) continue;              // 空格不铺
      if (st2.cellRevealed.get(c)) continue;            // 明子不动
      st2.cellPiece.set(c, p);
    }
    st2.__w = world;
    return st2;
  }

  /* 条件世界：已知 target 是 hypo ⇒ 保持其余暗格位置不变，只做一次最小置换。
   *   ⚠ 15 轮一致性修复：旧实现「从池子扣一枚再整副重洗」会让**每一个翻子候选
   *   都跑在一副全新的随机牌上**，而同一 choose 内走子候选用的是 this._world
   *   那副牌 —— 两者分数根本不可比，翻子候选彼此之间也在比噪声。
   *   当前世界 w 的 multiset 本就等于信念池配额，故只要把 target 与「另一张
   *   恰好是 hypo 的暗格」对调，就既满足 target=hypo 又严格守恒编制，且
   *   与走子分支共用同一副底牌（仅条件于这一格的观测）。 */
  _conditionWorld(st, target, hypo) {
    const w = st.__w || this._world;
    if (w) {
      const cur = w.get(target);
      if (cur && cur.side === hypo.side && cur.rank === hypo.rank) return w;
      let swapCell = null;
      for (const [c, p] of w) {
        if (c === target || !st.cellPiece.get(c) || st.cellRevealed.get(c)) continue;
        if (p.side === hypo.side && p.rank === hypo.rank) { swapCell = c; break; }
      }
      if (swapCell !== null && cur) {
        const nw = new Map(w);
        nw.set(target, hypo);
        nw.set(swapCell, cur);
        return nw;
      }
    }
    return this._conditionWorldFresh(st, target, hypo);
  }
  /* 无一致世界可用时的兜底：按信念池配额重新洗牌（SETUP / 手工合成局面） */
  _conditionWorldFresh(st, target, hypo) {
    const pool = this._pool(st);
    const deck = [];
    for (const S of ['R', 'B']) {
      const t = pool[S] || {};
      for (const rk in t) for (let i = 0; i < t[rk]; i++) deck.push(P(S, rk));
    }
    let idx = -1;
    for (let i = 0; i < deck.length; i++) {
      if (deck[i].side === hypo.side && deck[i].rank === hypo.rank) { idx = i; break; }
    }
    if (idx < 0) return null;
    deck.splice(idx, 1);
    const cells = [];
    for (const [c, p] of st.cellPiece) {
      if (p && !st.cellRevealed.get(c) && c !== target) cells.push(c);
    }
    if (deck.length !== cells.length) return null;
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      const t = deck[i]; deck[i] = deck[j]; deck[j] = t;
    }
    const m = new Map();
    m.set(target, hypo);
    for (let i = 0; i < cells.length; i++) m.set(cells[i], deck[i]);
    return m;
  }

  _makeWorld(st) {
    if (!W.WORLD_SAMPLE) return null;
    const pool = this._pool(st);
    const cells = [];
    for (const [c, p] of st.cellPiece) if (p && !st.cellRevealed.get(c)) cells.push(c);
    if (!cells.length) return null;
    const deck = [];
    for (const S of ['R', 'B']) {
      const t = pool[S] || {};
      for (const rk in t) for (let i = 0; i < t[rk]; i++) deck.push(P(S, rk));
    }
    if (deck.length !== cells.length) return null;   // 信念池不自洽 → 交给众数兜底
    for (let i = deck.length - 1; i > 0; i--) {
      const j = Math.floor(this.rng() * (i + 1));
      const t = deck[i]; deck[i] = deck[j]; deck[j] = t;
    }
    const m = new Map();
    for (let i = 0; i < cells.length; i++) m.set(cells[i], deck[i]);
    return m;
  }

  /* 多世界聚合：q>0 取分位（保守），q=0 取均值 */
  _aggValues(vals) {
    const n = vals.length;
    if (!n) return null;
    if (n === 1) return vals[0];
    const q = W.ROOT_ROBUST_Q;
    const sv = vals.slice().sort((x, y) => x - y);
    if (!(q > 0)) {
      let acc = 0;
      for (const v of sv) acc += v;
      return acc / n;
    }
    const i = Math.min(n - 1, Math.max(0, Math.round(q * (n - 1))));
    return sv[i];
  }

  /* 根层多世界：同一批候选在 N 个世界上各搜一遍，逐候选聚合分数。
   *   ⚠ 候选集与聚合口径必须一致 —— 第十二轮踩过"混用不可比分数"的坑。 */
  _rootRankWorlds(st, side, depth, cands, hunger, probe, n) {
    const per = new Map();
    for (let i = 0; i < n; i++) {
      this._world = this._makeWorld(st);
      this._predCache = null;                 // 19 轮：预测按世界重算（不同世界对手可吃子不同）
      /* 每个世界必须先整盘铺到状态上再搜：旧实现直接把原始 st 交给 _rootRank，
       * 走子候选的模拟分支读的是**真实暗子身份**（未抽样的那副牌），
       * 只有翻子用 this._world ⇒ 同一候选在不同世界间口径不一致、还漏真身份。 */
      const base = this._world ? this._applyWorld(st, this._world) : st;
      const r = this._rootRank(base, side, depth, cands, hunger, probe);
      if (this._aborted) return null;          // 本层被预算截断 → 整层作废（同单世界口径）
      for (const x of r) {
        const k = x.a.kind === 'reveal' ? 'r' + x.a.target : 'm' + x.a.src + '>' + x.a.dst;
        let e = per.get(k);
        if (!e) { e = { a: x.a, vals: [] }; per.set(k, e); }
        e.vals.push(x.base);
      }
    }
    const out = [];
    for (const e of per.values()) {
      const bs = this._aggValues(e.vals);
      out.push({ a: e.a, base: bs, s: bs + this.rng() * this.temperature });
    }
    return out;
  }

  /* 兜底选着：一层 α-β 都没搜完时的最后手段。
   *   `return acts[0]` 是**按着法生成顺序**取第一个（legalActions 先出移动、后出翻子），
   *   与局面好坏完全无关 —— 低预算下这就是"随机走子"，表现为双方全程不接触、
   *   360 步零吃子和棋（13 轮实测）。这里至少按静态动作分（战斗/排雷/扛旗/信息分）
   *   挑一个，代价是一次 _scoreRaw 全扫（实测 < 1ms）。 */
  _staticBest(st, side, acts) {
    this._pool(st);
    this._poolNowSt = st;
    const bel = this._belief(st);
    /* 32 轮：静态兜底同样给出候选对比（推算过程），别只丢一句结论 */
    const scored = [];
    let best = acts[0], bs = -Infinity, bp = null;
    for (const a of acts) {
      // 23 轮：预算截断兜底也必须把暗子概率期望算进去，且给出本步规划依据
      const p = this._beliefPlan(st, side, a, bel);
      const s = this._scoreRaw(st, a, side) + p.ev * W.ROOT_BELIEF_PLAN_K;
      scored.push({ a, s });
      if (s > bs) { bs = s; best = a; bp = p; }
    }
    scored.sort((x, y) => y.s - x.s);
    const others = scored.slice(1, 4).map(r => {
      const tag = this._actionTag(st, r.a);
      return {
        desc: r.a.kind === 'reveal' ? ('翻(' + r.a.target + ')') : (r.a.src + '>' + r.a.dst),
        label: (tag && tag.label) || '机动',
        gap: Math.round(scored[0].s - r.s),
      };
    });
    this.lastChoice = {
      phase: 'PLAY', side, depth: 0,
      desc: best.kind === 'reveal' ? ('翻(' + best.target + ')') : (best.src + '>' + best.dst),
      label: '静态最优', detail: '按子力、战术与暗子概率期望取最优',
      margin: others.length ? others[0].gap : null, alts: others,
    };
    if (bp && bp.why) this.lastChoice.plan = bp;
    this._poolNow = null; this._poolNowSt = null;
    this._beliefNow = null; this._beliefNowSt = null;
    return best;
  }

  _rootRank(st, side, depth, cands, hunger, probe) {
    const ranked = [];
    /* 16 轮：残局收官根层引导（见 W.ROOT_MINE_MARCH_BIAS 注释）。
     *   只读公开信息（已明敌雷 + 已清雷数 + 对手是否还有工兵/炸弹）。 */
    let march = null;
    if (W.ROOT_MINE_MARCH_BIAS > 0) {
      const clearedM = side === 'R' ? st.blueMinesCleared : st.redMinesCleared;
      const oppS = side === 'R' ? 'B' : 'R';
      if (clearedM >= 2 || !this._canClear(st, oppS)) {
        const tgts = [];
        for (const [c, p] of st.cellPiece) {
          if (p && p.side === oppS && isMine(p) && st.cellRevealed.get(c)) tgts.push(c);
        }
        if (tgts.length) {
          const h = this._bfsFromIdxMulti(st, tgts, true);
          const dist = {};
          for (const c of st.board.cells) { const d = this._bfsGet(h, c); if (d !== undefined) dist[c] = d; }
          march = { dist, bias: W.ROOT_MINE_MARCH_BIAS + (clearedM >= 2 ? W.ROOT_MINE_MARCH_OPEN_BIAS : 0) };
        }
      }
    }
    const ctx = { hunger, probe, march };
    /* ── 19 轮：根层 PVS ──────────────────────────────────────────────────
     *   候选已按上一轮 base 降序排好。首个候选全窗口搜（精确值）→ 得到阈值 alphaBest；
     *   其后候选先空窗口验证「能否超过 alphaBest」，能超过才全窗口重搜取精确值。  */
    const usePVS = !!W.ROOT_PVS && depth >= W.ROOT_PVS_DEPTH;
    let hasAlpha = false, alphaBest = -1e18;
    for (const a of cands) {
      /* 预算已在某个候选内部耗尽 ⇒ 后面的候选即便算出来也只是"静态值 vs 真值"
       * 的混合，横向比较毫无意义。直接停手，把"本层不完整"这个事实交给 choose。 */
      if (this._aborted || Date.now() > this._deadline) { this._aborted = true; break; }
      /* ① 与搜索无关的偏置总和（阈值偏移 extra 必须先于搜索知道） */
      const extra = this._rootExtra(st, side, a, ctx);
      /* ② 搜索 */
      let s, exact = true;
      const revealFull = () => {
        const ev = (W.REVEAL_ROOT_DEEP_DEPTH > 0 && depth >= W.REVEAL_ROOT_DEEP_DEPTH)
          ? this._revealExpected(st, side, a, depth, W.REVEAL_SAMPLES_DEEP, undefined, undefined, W.REVEAL_TAIL_REPS_DEEP)
          : this._revealExpected(st, side, a, depth);
        if (ev !== null) return ev;
        // 期望展开不可用（如信念池为空）→ 退回单样本路径，别把翻子候选丢掉
        const st2 = this._simulate(st, side, a);
        if (!st2) return null;
        return this._terminal(st2, depth - 1, -1e18, 1e18);
      };
      if (a.kind === 'reveal') {
        if (usePVS && hasAlpha) {
          const rv = this._revealExpectedPVS(st, side, a, depth, alphaBest - extra);
          if (rv) { s = rv.val; exact = rv.exact; }
          else { s = revealFull(); if (s === null) continue; }
        } else {
          s = revealFull();
          if (s === null) continue;
        }
      } else {
        const st2 = this._simulate(st, side, a);
        if (!st2) continue;
        if (usePVS && hasAlpha) {
          const aW = alphaBest - extra;
          s = this._terminal(st2, depth - 1, aW, aW + 1);
          if (s > aW) {
            s = this._terminal(st2, depth - 1, aW, 1e18);   // 空窗口 fail-high → 全窗口重搜
          } else {
            exact = false;                                  // fail-low：s 是上界
          }
        } else {
          s = this._terminal(st2, depth - 1, -1e18, 1e18);
        }
      }
      /* 搜索中途被预算截断：s 是「半截值」不可用 → 本层交给 choose 丢弃（_aborted） */
      if (this._aborted) break;
      let total = s + extra;
      if (exact) {
        if (!hasAlpha || total > alphaBest) alphaBest = total;
        hasAlpha = true;
      } else if (hasAlpha && total > alphaBest) {
        total = alphaBest;                 // fail-low 的上界不得越过已确证的最优
      }
      ranked.push({ a, base: total, exact, s: total + this.rng() * this.temperature });  // 难度抖动
    }
    return ranked;
  }

  /* 动作 key（候选去重 / PV 匹配 / 预测缓存共用） */
  _actKey(a) {
    return a.kind === 'reveal' ? 'r' + a.target : 'm' + a.src + '>' + a.dst;
  }

  /* 同一次评估内复用 hiddenBelief（纯公开账本：编制−已明存活−dead，不读暗格身份）。 */
  _belief(st) {
    if (this._beliefNowSt !== st) {
      this._beliefNow = hiddenBelief(st);
      this._beliefNowSt = st;
    }
    return this._beliefNow;
  }

  /* 23 轮：下一步规划的显式概率期望（用户要求「暗子概率不单列，用在规划计算中」）。
   *   返回 {ev, why}：ev 直接并入根层候选分；why 只写本步一句计算依据，不列概率清单。
   *   概率来源 hiddenBelief：逐格均匀无位置先验，残局暗子少时身份分布自然收敛。 */
  _beliefPlan(st, side, a, bel) {
    const opp = side === 'R' ? 'B' : 'R';
    const bs = bel.perSide[side], bo = bel.perSide[opp];
    const tot = bs.n + bo.n;
    if (!tot) return { ev: 0, why: '' };
    const pOpp = bo.n / tot;
    const cert = 1 + W.BELIEF_PLAN_CERT_K * (bo.top ? bo.top.prob : 0);
    const sumInfo = b => b.list.reduce((s, x) => s + x.prob * (INFO_WEIGHT[x.rank] || 0), 0);
    let ev = 0, why = '';
    if (a.kind === 'reveal') {
      // 翻出敌暗子的情报期望 − 翻出己方暗子的暴露代价；身份收敛时放大
      ev = (pOpp * sumInfo(bo) - (1 - pOpp) * sumInfo(bs) * 0.25)
           * cert * W.BELIEF_PLAN_REVEAL_K;
      if (bo.top && bo.top.prob >= 0.5) {
        why = '按暗子概率推算，敌方剩余 ' + bo.n + ' 张中「' + bo.top.rank + '」占 ' +
              Math.round(bo.top.prob * 100) + '%，本步翻格期望 ' + (ev >= 0 ? '+' : '') + ev.toFixed(1) + ' 分';
      }
    } else {
      // 大子落点邻接暗格：按敌暗炸弹概率 × 收敛度折成暴露期望罚（全新信息，不改明子交战）
      const atk = st.cellPiece.get(a.src);
      if (atk && matval(atk) >= 500 && !isCamp(st.board, a.dst)) {
        let darkNb = 0;
        for (const nb of st.board.roads.get(a.dst) || []) {
          const q = st.cellPiece.get(nb);
          if (q && !st.cellRevealed.get(nb) && !isCamp(st.board, nb)) darkNb++;
        }
        const bombRow = bo.list.find(x => x.rank === BOMB);
        const pBomb = (bombRow ? bombRow.prob : 0) * pOpp;
        if (darkNb && pBomb > 0) {
          ev = -Math.min(darkNb, 2) * pBomb * cert * matval(atk) * W.BELIEF_PLAN_BOMB_EXPOSE_K;
          if (ev < -3) why = '落点邻接 ' + darkNb + ' 个暗格，敌暗炸弹概率 ' +
            Math.round(pBomb * 100) + '% ⇒ 暴露期望 ' + ev.toFixed(1) + ' 分';
        }
      }
      /* 33 轮用户要求：建议分析要能看到暗子概率被用进计算——走子也给出敌方暗子账本
       *   概要（炸弹/地雷/工兵占比，吃子碰雷/炸弹的期望按此计价，只读公开账本） */
      if (!why && bo.n > 0) {
        const pb = x => { const r = bo.list.find(y => y.rank === x); return r ? r.prob : 0; };
        const pB = pb(BOMB) * pOpp, pM = pb(MINE) * pOpp, pE = pb('工兵') * pOpp;
        why = '暗子概率已入账：敌方剩 ' + bo.n + ' 张，炸弹 ' + Math.round(pB * 100)
          + '% · 地雷 ' + Math.round(pM * 100) + '% · 工兵 ' + Math.round(pE * 100)
          + '%，吃子/翻子的碰雷碰弹期望按此计价';
      }
    }
    return { ev, why };
  }

  /* ── 42 轮：12 维集中式动作特征（纯公开信息，归一化到约 [-1,1]）──────────
   *   把 40 轮散落在 _rootExtra 的手工棋理按语义归并，供离线决策级标定统一调权，
   *   并让教练面板能直接报出每个动作的特征贡献 Top-3。 */
  _actionFeatures(st, side, a, ctx) {
    const cl = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
    const F = { loot: 0, recap: 0, engKey: 0, camp: 0, threat: 0, bomb: 0,
                flag: 0, info: 0, tempo: 0, predict: 0, belief: 0, opening: 0 };
    const cf = campFactor(st);
    const phase = this._gamePhase(st);
    F.opening = phase === '开局' ? 1 : (phase === '残局' ? -1 : 0);
    const atk = a.kind === 'move' ? st.cellPiece.get(a.src) : null;
    const dfn = a.kind === 'move' ? st.cellPiece.get(a.dst) : null;
    const revDst = !!(dfn && st.cellRevealed.get(a.dst));
    const enemy = dfn && revDst && dfn.side !== side;
    const visibleBomb = this._bombRisk(st, side);

    if (a.kind === 'reveal') {
      const probe = ctx.probe || 0;
      F.info += cl(probe / 100, -1, 1);
      if (W.ROOT_BIG_EXPOSED_BOMB_PEN && visibleBomb.hidden > 0
          && this._exposedBigAdjacent(st, a.target, side)) F.info -= 0.8;
      if (W.ROOT_REVEAL_DANGER_K) {
        F.info -= cl(this._revealThreat(st, a.target, side)
                     * W.REVEAL_THREAT_K / 200, 0, 1);
      }
      for (const nb of st.board.roads.get(a.target) || []) {
        const q = st.cellPiece.get(nb);
        if (!q || q.side === side || !st.cellRevealed.get(nb) || !isMovable(q)) continue;
        if (isEngineer(q)) F.info += this._escapeCount(st, nb, q) <= 1 ? 0.6 : 0.4;
        else if (isBomb(q)) F.info += 0.6;
      }
      if (W.ROOT_REVEAL_EMPTY_CAMP_PEN || W.ROOT_REVEAL_OCC_CAMP_PEN) {
        const cr = this._campAdjacencyRisk(st, a.target, side);
        const pb = this._pool(st), totCR = pb.nR + pb.nB || 1;
        const pOpp = (side === 'R' ? pb.nB : pb.nR) / totCR;
        F.camp -= cl((W.ROOT_REVEAL_EMPTY_CAMP_PEN * cr.empty * pOpp
                      + W.ROOT_REVEAL_OCC_CAMP_PEN * cr.occ) / 100, 0, 1);
      }
    } else {
      if (ctx.hunger > 0 && dfn && dfn.side !== side) F.tempo += 1;
      const rk = a.src + '>' + a.dst;
      if (this._recent.includes(rk)) F.tempo -= 1;
      if (this._recent.slice(-2).includes(a.dst + '>' + a.src)) F.tempo -= 1;
    }

    if (a.kind === 'move' && atk) {
      const bombTrade = isBomb(atk) && enemy && !isMine(dfn) && !isFlag(dfn);
      const survives = enemy ? combat(atk, dfn) === 'A' : false;
      const risk = (enemy && !bombTrade && survives)
        ? this._recaptureRisk(st, a.dst, side, atk) : 0;
      const trapped = enemy && this._trappedTarget(st, side, a.dst, dfn);
      const lootK = trapped ? W.ROOT_DELAYED_LOOT_K : 1;
      const srcRisk = this._recaptureRisk(st, a.src, side, atk);
      const dstRisk = this._recaptureRisk(st, a.dst, side, atk);
      const cov = this._threatCover(st, side);
      const srcT = this._threatenedAt(st, cov, a.src, atk);
      const dstT = !isCamp(st.board, a.dst) && this._threatenedAt(st, cov, a.dst, atk);
      const srcCamp = isCamp(st.board, a.src), dstCamp = isCamp(st.board, a.dst);
      const leavingCenter = !!(this._isCenterCamp(a.src) && !this._isCenterCamp(a.dst));
      const centerOK = leavingCenter
        && this._centerExitAllowed(st, a, atk, dfn, side);
      const dstEmpty = !dfn;

      /* ① 落袋：安全净赚吃子按对方损失价值归一化 */
      if (enemy && !bombTrade && survives && !isMine(dfn) && !isFlag(dfn) && risk === 0) {
        const gain = this._scoreCombat(st, atk, dfn, side, a.src, a.dst);
        const dv = isEngineer(dfn) ? Math.max(matval(dfn), W.ENG_STRATEGIC_VALUE) : matval(dfn);
        const v = Math.min(Math.max(gain, W.ROOT_EAT_LOOT_K * dv), W.ROOT_EAT_LOOT_CAP);
        F.loot += cl(v / W.ROOT_EAT_LOOT_CAP, 0, 1) * lootK;
      }
      /* ② 反吃/送头：按最大可能子力损失归一化（行营免疫） */
      if (!dstCamp && (risk > 0 || (dstEmpty && dstRisk > 0))) {
        F.recap -= cl(Math.max(risk, dstRisk) / 700, 0, 1);
      }
      /* ③ 工兵钥匙 */
      if (isEngineer(atk)) {
        if (dstEmpty && dstCamp && !srcCamp && srcRisk > 0) F.engKey += 1;
        else if (dstEmpty && !srcCamp && !this._nearEnemyMine(st, a.src, side)
                 && (visibleBomb.visible > 0 || this._enemyBigThreat(st, side))) {
          const ec = [...st.board.campCells].filter(c => !st.cellPiece.get(c));
          const h = ec.length ? this._bfsFromIdxMulti(st, ec, true) : null;
          const d0 = h ? this._bfsGet(h, a.src) : undefined;
          const d1 = h ? this._bfsGet(h, a.dst) : undefined;
          if (d0 !== undefined && d1 !== undefined && d1 < d0) F.engKey += 0.5;
        }
        if (enemy && isEngineer(dfn) && risk === 0) F.engKey += 0.6;
        if (enemy && isMine(dfn) && !isCamp(st.board, a.dst)
            && srcRisk > 0 && !this._engBackupSafe(st, side, a.src)) F.engKey -= 0.8;
        if (srcCamp && !dstCamp && !dfn && this._nearEnemyMine(st, a.src, side)
            && !this._nearEnemyMine(st, a.dst, side)) F.engKey -= 0.5;
      }
      /* ④ 营位控制 */
      if (dstEmpty && dstCamp && !srcCamp && (!leavingCenter || centerOK)) {
        F.camp += cf;
        if (this._isCenterCamp(a.dst)) {
          const urg = this._campContested(st, a.dst, side);
          F.camp += urg === 1 ? 0.5 : (urg === 2 ? 0.25 : -0.3);
        }
      }
      if (leavingCenter && !centerOK) F.camp -= cf;
      if (srcCamp && !dstCamp && !this._campHandoff(st, a.src, side, atk)) {
        const hold = this._campHoldCount(st, side);
        const dfnEng = enemy && isEngineer(dfn);
        if (hold > 0 && hold < W.CAMP_MIN_HOLD_TARGET && !dfnEng
            && this._campWillBeStolen(st, a.src, side)) F.camp -= 1;
        if (!dfn && (!leavingCenter || centerOK)) {
          const ap = isEngineer(atk) ? this._approachBonus(st, a.src, a.dst, side) : 0;
          const hunt = isBomb(atk) ? this._bombHuntBonus(st, a.src, a.dst, side) : 0;
          const hap = this._huntApproach(st, a.src, a.dst, atk, side);
          const myCleared = side === 'R' ? st.blueMinesCleared : st.redMinesCleared;
          const flagPull = myCleared === 3
            && this._flagApproach(st, a.dst, side) > this._flagApproach(st, a.src, side);
          if (!(ap > 0) && !(hunt > 0) && !(hap > 0) && !flagPull
              && !(this._mineDefense(st, a.src, a.dst, atk, side) > 0)
              && !(this._campUpgradeStep(st, a, atk, side) > 0)) {
            const sortie = W.ROOT_MARSHAL_SORTIE && visibleBomb.hidden === 0
              && matval(atk) >= 700 && st.cellRevealed.get(a.src)
              && this._marshalSortie(st, a, side);
            if (!sortie) F.camp -= matval(atk) >= 500 ? 0.6 : 0.4;
          }
        }
      }
      if (srcCamp && dstCamp && this._campHandoff(st, a.src, side, atk)) F.camp += 0.3;
      /* ⑤ 威胁圈 */
      if (st.cellRevealed.get(a.src) && matval(atk) > 0 && dstEmpty) {
        if (srcT && dstCamp && !isEngineer(atk)) F.threat += 1;
        else if (!srcT && !dstCamp && dstT) F.threat -= 1;
        if (matval(atk) >= 700 && srcRisk > 0 && dstRisk === 0) F.threat += 0.7;
        if (matval(atk) >= 700 && visibleBomb.visible > 0 && !srcCamp
            && dstCamp && !srcT) F.threat += 0.6;
      }
      /* ⑥ 炸弹纪律 */
      if (isBomb(atk) || (enemy && isBomb(dfn))) {
        if (enemy && isBomb(dfn) && !isBomb(atk) && !isEngineer(atk)
            && matval(atk) < matval(dfn)) F.bomb += 0.8;
        if (bombTrade && matval(dfn) >= 700) F.bomb += 1;
        if (isBomb(atk) && enemy && !isBomb(dfn) && !isMine(dfn) && !isFlag(dfn)
            && matval(dfn) < 500) F.bomb -= 1;
        if (isBomb(atk) && enemy && isMine(dfn)
            && (side === 'R' ? st.blueMinesCleared : st.redMinesCleared) + 1 < 3
            && this._hasClearance(st, side) && this._enemyBigThreat(st, side)) F.bomb -= 1;
        if (isBomb(atk) && dstEmpty && dstCamp && st.cellRevealed.get(a.src)
            && srcRisk > 0) F.bomb += 0.5;
      }
      /* ⑦ 旗门/排雷推进 */
      if (isEngineer(atk) && ctx.march && dstEmpty) {
        const d0 = ctx.march.dist[a.src], d1 = ctx.march.dist[a.dst];
        if (d1 !== undefined && (d0 === undefined || d1 < d0)) F.flag += 0.6;
      }
      const myCleared = side === 'R' ? st.blueMinesCleared : st.redMinesCleared;
      if (myCleared === 3 && this._flagApproach(st, a.dst, side)
          > this._flagApproach(st, a.src, side)) F.flag += 0.8;
      if (W.ROOT_MARSHAL_SORTIE && st.cellRevealed.get(a.src)
          && matval(atk) >= 700 && this._marshalSortie(st, a, side)) {
        F.flag += visibleBomb.hidden === 0 ? (visibleBomb.wiped ? 1 : 0.6) : 0.3;
      }
    }
    F.predict = W.ROOT_PREDICT_PEN_K
      ? -cl(this._predictPenalty(st, side, a) / 300, 0, 1) : 0;
    F.belief = W.ROOT_BELIEF_PLAN_K
      ? cl(this._beliefPlan(st, side, a, this._belief(st)).ev
           * W.ROOT_BELIEF_PLAN_K / 100, -1, 1) : 0;
    return F;
  }

  /* 特征分 = 集中权重表 × 12 维特征（FEAT_ON=0 时零开销、零行为变化） */
  _featureScore(st, side, a, ctx) {
    if (!W.FEAT_ON) return 0;
    const F = this._actionFeatures(st, side, a, ctx);
    let s = 0;
    for (const k in W.FEAT) s += (W.FEAT[k] || 0) * (F[k] || 0);
    return s;
  }

  /* 根层与搜索无关的偏置总和（19 轮从 _rootRank 拆出：PVS 必须在搜索之前知道阈值偏移）。
   *   ⚠ 所有项只读公开信息、只依赖 st/a 与即时分 inst，与搜索值无关 —— 别在这里依赖 s。 */
  _rootExtra(st, side, a, ctx) {
    const hunger = ctx.hunger, probe = ctx.probe, march = ctx.march;
    let s = 0;
    if (a.kind === 'reveal') {
      if (probe) s += probe;                                       // 对方不翻 → 我多翻
      /* 21 轮：敌暗炸弹未翻尽时，翻「未入营已明司令/军长」邻格可能直接翻出炸弹
       *   ⇒ 对手下一手即可炸我大子。风险按敌暗格中炸弹占比放大（残局收敛自动变重）。 */
      if (W.ROOT_BIG_EXPOSED_BOMB_PEN) {
        const br = this._bombRisk(st, side);
        if (br.hidden > 0 && this._exposedBigAdjacent(st, a.target, side)) {
          s -= W.ROOT_BIG_EXPOSED_BOMB_PEN * Math.min(1, 0.35 + br.pBomb * 6);
        }
      }
      /* 01-01：翻格危险按「一步 + 两步路径、信念池期望损失」计价（_revealThreat） */
      if (W.ROOT_REVEAL_DANGER_K) {
        const loss = this._revealThreat(st, a.target, side);
        s -= Math.min(loss * W.REVEAL_THREAT_K, W.REVEAL_THREAT_CAP);
      }
      for (const nb of st.board.roads.get(a.target) || []) {
        const q = st.cellPiece.get(nb);
        if (!q || q.side === side || !st.cellPiece.get(nb) || !st.cellRevealed.get(nb) || !isMovable(q)) continue;
        if (isEngineer(q)) s += W.ROOT_HUNT_ENG + (this._escapeCount(st, nb, q) <= 1 ? 10 : 0);
        else if (isBomb(q)) s += W.ROOT_HUNT_BOMB;
      }
      if (W.ROOT_REVEAL_EMPTY_CAMP_PEN || W.ROOT_REVEAL_OCC_CAMP_PEN) {
        const cr = this._campAdjacencyRisk(st, a.target, side);
        /* 28 轮：空营旁翻子 = 送营赌博 —— 按「翻出敌子概率」加权（公开账本） */
        const pb = this._pool(st), totCR = pb.nR + pb.nB || 1;
        const pOpp = (side === 'R' ? pb.nB : pb.nR) / totCR;
        s -= W.ROOT_REVEAL_EMPTY_CAMP_PEN * cr.empty * pOpp
           + W.ROOT_REVEAL_OCC_CAMP_PEN * cr.occ;
      }
      if (W.ROOT_REVEAL_OWN_CAMP_ADJ) {
        let ownAdj = 0;
        for (const nb of st.board.roads.get(a.target) || []) {
          if (!isCamp(st.board, nb)) continue;
          const q = st.cellPiece.get(nb);
          if (q && q.side === side && st.cellRevealed.get(nb) && isMovable(q)) ownAdj++;
        }
        s += Math.min(ownAdj, 2) * W.ROOT_REVEAL_OWN_CAMP_ADJ * campFactor(st);
      }
    } else {
      if (hunger > 0) {
        const tgt = st.cellPiece.get(a.dst);
        if (tgt && tgt.side !== side) s += W.HUNGER_PUSH * hunger;   // 判和线前强推吃子
      }
      const rk = a.src + '>' + a.dst;
      if (this._recent.includes(rk)) s -= W.REPEAT_PENALTY;                       // 重复同一条来路
      if (this._recent.slice(-2).includes(a.dst + '>' + a.src)) s -= W.REPEAT_PENALTY; // 原路折返
    }
    /* 41 轮：已明敌子被我方封死（无安全空格可逃）⇒ 吃它不急，下一步仍来得及，
     *   按 ROOT_DELAYED_LOOT_K 折现本步落袋，给保工兵/抢要点让路。 */
    const capTgt = a.kind === 'move' ? st.cellPiece.get(a.dst) : null;
    const trapped = W.ROOT_DELAYED_LOOT_K < 1 && capTgt && capTgt.side !== side
      && st.cellRevealed.get(a.dst) && isMovable(capTgt)
      && this._trappedTarget(st, side, a.dst, capTgt);
    const lootK = trapped ? W.ROOT_DELAYED_LOOT_K : 1;
    /* 10-16 第二轮：**截断的**即时分，只用来打破并列、绝不压制搜索（±INSTANT_CLAMP×INSTANT_K）。 */
    const inst = this._scoreRaw(st, a, side);
    s += Math.max(-W.INSTANT_CLAMP, Math.min(W.INSTANT_CLAMP, inst)) * W.INSTANT_K
         * (trapped && inst > 0 ? lootK : 1);
    /* 35 轮棋理分级：开局阶段（暗 ≥36）安全吃子与抢营都加码——「开局多抢营的同时
     *   消灭尽可能能消灭的对方棋子」（用户棋理）；中残局回落原值，交给 campFactor 衰减。
     *   _gamePhase 是 O(暗格数) 的轻扫描，每候选一次可忽略。 */
    const phBoost = (W.ROOT_OPENING_BOOST > 1 && this._gamePhase(st) === '开局')
      ? W.ROOT_OPENING_BOOST : 1;
    /* ⑦压舱石：只对「净收益为正的主动吃子/炸大子」加（inst>0 门槛，见 W 注释） */
    if (W.ROOT_TACTIC_BIAS && a.kind === 'move' && inst > 0) {
      const tg = st.cellPiece.get(a.dst);
      if (tg && tg.side !== side && st.cellRevealed.get(a.dst)) s += W.ROOT_TACTIC_BIAS * lootK;
    }
    /* 12-29 用户棋感：占住敌明大子「唯一」的进营口 = 永久剥夺对方一个营 */
    if (W.ROOT_CAMP_BLOCK_BIAS && a.kind === 'move' && inst > 0
        && !st.cellPiece.get(a.dst) && isCamp(st.board, a.dst)) {
      // 营→营也允许：仅当让出的旧营下一手无人能进（_isCriticalCampBlock 内部判定）
      if (this._isCriticalCampBlock(st, a.dst, side, a.src)) s += W.ROOT_CAMP_BLOCK_BIAS;
      else if (W.ROOT_CAMP_BLOCK_SOFT && this._campBlockCount(st, a.dst, side) > 0) {
        s += W.ROOT_CAMP_BLOCK_SOFT * campFactor(st);   // 开局抢营优先，残局衰减
      }
    }
    if (a.kind === 'move') {
      const atk = st.cellPiece.get(a.src), dfn = st.cellPiece.get(a.dst);
      // 24 轮：中营是控制力最强的营；非合算离开直接硬罚并禁掉全部抢营正激励
      const leavingCenter = !!(atk && this._isCenterCamp(a.src) && !this._isCenterCamp(a.dst));
      const centerOK = leavingCenter && this._centerExitAllowed(st, a, atk, dfn, side);
      if (leavingCenter && !centerOK) s -= W.ROOT_CENTER_CAMP_HOLD_PEN * campFactor(st);
      /* 46 轮：一步封死敌子退路、下一步必吃（团长(3,1)→(4,1) 封死红工兵(4,2) 必吃） */
      if (!dfn && atk && W.ROOT_TRAP_NEXT_K) s += this._trapNextLoot(st, side, a, atk);
      /* 33 轮：营保有底线 —— 己方已明占营 < 目标数时，从营出到非营格且旧营会被敌占
       *   ⇒ 硬罚（吃子也不例外；吃敌明工兵例外：换工兵非常划算，营可以从别处抢回） */
      if (W.ROOT_CAMP_MIN_HOLD_PEN && atk && isCamp(st.board, a.src) && !isCamp(st.board, a.dst)
          && !this._campHandoff(st, a.src, side, atk)) {   // 大子接手 = 营没丢，不罚
        const hold = this._campHoldCount(st, side);
        if (hold > 0 && hold < W.CAMP_MIN_HOLD_TARGET) {
          const dfnEng = dfn && dfn.side !== side && st.cellRevealed.get(a.dst) && isEngineer(dfn);
          if (!dfnEng && this._campWillBeStolen(st, a.src, side)) s -= W.ROOT_CAMP_MIN_HOLD_PEN;
        }
      }
      if (!dfn && atk && isCamp(st.board, a.dst) && !isCamp(st.board, a.src)
          && (!leavingCenter || centerOK)) {
        s += W.ROOT_CAMP_ENTER_BIAS * campFactor(st);   // 开局抢营优先级高，残局随 campFactor 衰减
        /* 45 轮：营位让贤 —— 小字辈别抢掉更大己方明子唯一能进的空营（自身受威胁逃命除外） */
        if (W.ROOT_CAMP_YIELD_PEN && this._campYieldTo(st, a.dst, side, atk)
            && this._recaptureRisk(st, a.src, side, atk) <= 0
            && !this._threatenedAt(st, this._threatCover(st, side), a.src, atk)) {
          s -= W.ROOT_CAMP_YIELD_PEN;
        }
        const inDanger = this._recaptureRisk(st, a.src, side, atk) > 0;
        /* 28 轮：中营优先 —— 全场控制力最强，别让雷/旗侧营盖过去 */
        if (W.ROOT_CENTER_CAMP_ENTER_BIAS && this._isCenterCamp(a.dst)) {
          s += W.ROOT_CENTER_CAMP_ENTER_BIAS * campFactor(st);
          /* 28 轮：中营进场看威胁 —— 对方一步/两步能进 ⇒ 立刻抢；无人抢 ⇒ 先边营 */
          const urg = this._campContested(st, a.dst, side);
          if (urg === 1) s += W.ROOT_CENTER_CAMP_URGENT_BIAS * campFactor(st);
          else if (urg === 2) s += W.ROOT_CENTER_CAMP_URGENT2_BIAS * campFactor(st);
          else s -= W.ROOT_CENTER_CAMP_DEFER_PEN * campFactor(st);
        }
        /* 28 轮：已明炸弹在营外被敌明子 1~2 步可及 ⇒ 立刻进邻近空营自保 */
        if (W.ROOT_BOMB_SEEK_CAMP && isBomb(atk) && st.cellRevealed.get(a.src)
            && this._bombCampDanger(st, a.src, side)) {
          s += W.ROOT_BOMB_SEEK_CAMP * campFactor(st);
        }
        if (W.ROOT_CAMP_ESCAPE_BIAS && inDanger) {
          s += W.ROOT_CAMP_ESCAPE_BIAS;
        }
      }
      /* 20 轮：雷/旗旁营与营位交接（含营→营换位），开局抢营的核心导向 */
      if (!dfn && atk && isCamp(st.board, a.dst) && (!leavingCenter || centerOK)) {
        const cf = campFactor(st);
        const cs = this._campStrategic(st, a.dst, side);
        const hand = isCamp(st.board, a.src) && this._campHandoff(st, a.src, side, atk);
        if (cs.val > 0 || hand) {
          let up = W.ROOT_CAMP_OPENING + cs.val + (matval(atk) >= 250 ? W.ROOT_CAMP_BIG_FIT : 0)
                         + (isCamp(st.board, a.src) ? W.ROOT_CAMP_SWITCH_BIAS : 0)
                         + (hand ? W.ROOT_CAMP_HANDOFF : 0);
          /* 32 轮：营→营进中营同 28 轮口径 —— 中营没被对方抢的危险就不急着进，
           *   「扛旗桥头堡」价值等有威胁时再兑现（urg=1 加急分）；让营(hand)价值独立保留。 */
          if (this._isCenterCamp(a.dst)) {
            const urg2 = this._campContested(st, a.dst, side);
            if (urg2 === 0) up = hand ? W.ROOT_CAMP_HANDOFF : 0;
            else if (urg2 === 1) up += W.ROOT_CENTER_CAMP_URGENT_BIAS;
          }
          s += up * cf * phBoost;   // 35 轮：开局阶段抢营按 phBoost 加码
          // 弃中营（2,3/2,8）去非中营要按静态值扣回：中营控制力最强，别拿它换普通边营
          if (this._isCenterCamp(a.src) && !this._isCenterCamp(a.dst)) {
            s -= W.EVAL_CAMP_CENTER * W.ROOT_CAMP_MID_ABANDON * cf;
          }
        }
      }
      if (dfn && dfn.side !== side && st.cellRevealed.get(a.dst) && atk) {
        // 12-30 修根因：炸弹×任何可动子 = 双亡，被吃子已不存在，「反吃」无从谈起
        const bombTrade = isBomb(atk) && !isMine(dfn) && !isFlag(dfn);
        // 12-31：只有「攻方存活并占据落点」才谈得上被反吃（同归于尽/打输不罚）
        const survives = combat(atk, dfn) === 'A';
        const risk = (!bombTrade && survives) ? this._recaptureRisk(st, a.dst, side, atk) : 0;
        if (risk > 0) {
          // 33 轮：小子吃明工兵即使被反吃也净赚（工兵 110+排雷价值 ≫ 反吃损失，
          //   且工兵移走后这子照样可能被大子吃）⇒ 反吃罚打折并照给杀工兵分
          const engTrade = isEngineer(dfn) && matval(atk) <= W.ROOT_ENG_TRADE_MAX_VAL;
          if (engTrade) s += W.ROOT_KILL_ENG_BIAS * lootK;
          // 按实际损失子力计价：军长吃团长后会被敌炸弹/司令反吃 ⇒ 罚 700×0.65=455
          s -= Math.max(W.ROOT_CAPTURE_RECAP_PEN, risk * W.ROOT_CAPTURE_RECAP_K)
               * (engTrade ? W.ROOT_ENG_TRADE_RELIEF : 1);
        } else {
          if (isEngineer(dfn)) s += W.ROOT_KILL_ENG_BIAS * lootK;
          /* 27 轮用户原则：安全的净赚吃子优先于抢营占位——吃后无敌明子一步反吃
           *   即为落袋收益。36 轮：计价改为「落袋价值」（对方损失整个子力），
           *   与 _scoreCombat 阶差小头取大者；39 轮：工兵按 ENG_STRATEGIC_VALUE
           *   计价（唯一排雷钥匙，原仅 ROOT_KILL_ENG_BIAS=24 严重低估）。挖雷另算。 */
          if (!bombTrade && survives && !isMine(dfn) && W.ROOT_EAT_LOOT_K) {
            const gain = this._scoreCombat(st, atk, dfn, side, a.src, a.dst);
            const dfnVal = isEngineer(dfn) ? Math.max(matval(dfn), W.ENG_STRATEGIC_VALUE) : matval(dfn);
            const loot = W.ROOT_EAT_LOOT_K * dfnVal;
            if (gain > 0 || loot > 0) {
              s += Math.min(Math.max(gain, loot), W.ROOT_EAT_LOOT_CAP) * phBoost * lootK;
            }
          }
        }
        /* 28 轮：小子主动拆明炸弹 —— 净赚子力（炸弹220−排长80=140），还拔掉
         *   对方唯一猎司令武器；工兵除外（排雷钥匙比炸弹值钱，不许拿去换）。
         *   canHit 对炸弹恒真（pieceValue(炸弹)=−1），combat='X' 双亡，合法且合算。 */
        if (W.ROOT_SAC_BOMB_BIAS && isBomb(dfn) && !isBomb(atk) && !isEngineer(atk)
            && matval(atk) < matval(dfn)) {
          s += W.ROOT_SAC_BOMB_BIAS + (matval(dfn) - matval(atk)) * W.ROOT_SAC_BOMB_K;
        }
        // 军长/司令有机会就要炸掉；净收益落袋按子力差计价（39 轮：防止被大子/工兵避险压过）
        if (bombTrade && matval(dfn) >= 700) {
          s += W.ROOT_BOMB_KILL_TOP_BIAS + (matval(dfn) - matval(atk)) * W.ROOT_BOMB_KILL_LOOT_K;
        }
        else if (!bombTrade && !isBomb(dfn) && matval(atk) >= 900
                 && matval(dfn) >= 700 && matval(dfn) < matval(atk) && risk === 0) {
          s += W.ROOT_CMD_EAT_BIAS;
        }
      }
      // 22 轮：炸弹换 <军长 的小子（尤其从行营出来）= 硬罚（不经 inst clamp）
      if (W.ROOT_BOMB_WASTE_PEN && atk && isBomb(atk) && dfn
          && dfn.side !== side && st.cellRevealed.get(a.dst)
          && !isBomb(dfn) && !isMine(dfn) && !isFlag(dfn) && matval(dfn) < 500) {
        s -= W.ROOT_BOMB_WASTE_PEN + (isCamp(st.board, a.src) ? W.BOMB_CAMP_WASTE_PEN : 0);
      }
      // 31 轮：敌司令/军长还在（公开账本未见阵亡）时炸雷 = 浪费炸弹（不经 inst clamp）。
      //   旗门将开（cleared+1≥3）或我方已无工兵时不罚——那两种炸雷是对的。
      if (W.ROOT_BOMB_MINE_HOLD_PEN && atk && isBomb(atk) && dfn && isMine(dfn)
          && dfn.side !== side && st.cellRevealed.get(a.dst)
          && (side === 'R' ? st.blueMinesCleared : st.redMinesCleared) + 1 < 3
          && this._hasClearance(st, side) && this._enemyBigThreat(st, side)) {
        s -= W.ROOT_BOMB_MINE_HOLD_PEN;
      }
      /* 32 轮：工兵挖雷后会被敌明子一步吃掉 = 排雷钥匙白送（硬罚不经 clamp；
       *   动作层的 ENG_MINE_RISK_PEN 到根层会被 INSTANT_CLAMP 截掉一半以上）。
       *   行营落点免疫；旗门将开（最后一雷）不罚。 */
      if (W.ROOT_ENG_MINE_RISK_PEN && atk && isEngineer(atk) && dfn && isMine(dfn)
          && dfn.side !== side && st.cellRevealed.get(a.dst)
          && (side === 'R' ? st.blueMinesCleared : st.redMinesCleared) + 1 < 3
          && !isCamp(st.board, a.dst)
          && this._recaptureRisk(st, a.dst, side, atk) > 0) {
        /* 33 轮用户棋感：还有另一枚工兵已安全（进营/无威胁）时，这枚排雷被吃也值得；
         *   旗门将开（最后一雷）不罚——排雷后师长直接扛旗 */
        if (!this._engBackupSafe(st, side, a.src)) s -= W.ROOT_ENG_MINE_RISK_PEN;
      }
      // 12-31：把棋放到敌明司令/军长/炸弹一步可杀的位置 = 白送（进营免疫）
      if (W.ROOT_BIG_ADJ_PEN_K && atk && !dfn && !isCamp(st.board, a.dst)) {
        const risk = this._recaptureRisk(st, a.dst, side, atk);
        if (risk > 0) s -= Math.min(risk * W.ROOT_BIG_ADJ_PEN_K, W.ROOT_BIG_ADJ_PEN_CAP);
      }
      // 01-01 用户反馈：行营内不可被吃，离营到空地必须有明确目标
      if (W.ROOT_CAMP_IDLE_LEAVE_PEN && atk && !dfn
          && isCamp(st.board, a.src) && !isCamp(st.board, a.dst)
          && (!leavingCenter || centerOK)) {
        const ap = isEngineer(atk) ? this._approachBonus(st, a.src, a.dst, side) : 0;
        const hunt = isBomb(atk) ? this._bombHuntBonus(st, a.src, a.dst, side) : 0;
        const hap = this._huntApproach(st, a.src, a.dst, atk, side);   // 逼近敌明工兵/炸弹
        const myCleared = side === 'R' ? st.blueMinesCleared : st.redMinesCleared;
        // ⚠ _flagApproach 返回「−距离×K×gate」：越近越大（−15 > −25），别写反成 <
        const flagPull = myCleared === 3
          && this._flagApproach(st, a.dst, side) > this._flagApproach(st, a.src, side);
        const mdef = this._mineDefense(st, a.src, a.dst, atk, side);
        const upStep = this._campUpgradeStep(st, a, atk, side);   // 20 轮：抢雷/旗旁营 + 让营给大子
        if (upStep > 0) {
          s += (upStep + W.ROOT_CAMP_OPENING) * campFactor(st);
          if (this._isCenterCamp(a.src)) {
            s -= W.EVAL_CAMP_CENTER * W.ROOT_CAMP_MID_ABANDON * campFactor(st);
          }
        }
        if (!(ap > 0) && !(hunt > 0) && !(hap > 0) && !flagPull && !(mdef > 0) && !(upStep > 0)) {
          // 21 轮：敌方无暗炸弹时已明司令/军长主动出击，豁免「无目标离营」罚
          const sortie = W.ROOT_MARSHAL_SORTIE && this._bombRisk(st, side).hidden === 0
            && matval(atk) >= 700 && st.cellRevealed.get(a.src) && this._marshalSortie(st, a, side);
          if (sortie) { /* 主动出击不罚 */ }
          else if (matval(atk) >= 500) s -= W.ROOT_BIG_IDLE_LEAVE_PEN;
          else s -= (isEngineer(atk) ? W.ROOT_ENG_IDLE_LEAVE_PEN : W.ROOT_CAMP_IDLE_LEAVE_PEN);
        }
        /* 33 轮：工兵坐敌明雷旁营 = 黄金位（封锁扫雷与绕行路线），无目标别挪——
         *   挖雷（dfn）/进营/移往另一黄金位免罚 */
        if (isEngineer(atk) && W.ROOT_ENG_GOLD_LEAVE_PEN && !dfn
            && !isCamp(st.board, a.dst) && this._nearEnemyMine(st, a.src, side)
            && !this._nearEnemyMine(st, a.dst, side)) {
          s -= W.ROOT_ENG_GOLD_LEAVE_PEN;
        }
      }
      /* 21 轮：敌暗炸弹已全部翻出 ⇒ 司令/军长主动压迫，全灭时再加倍 */
      if (W.ROOT_MARSHAL_SORTIE && atk && st.cellRevealed.get(a.src) && matval(atk) >= 700
          && this._marshalSortie(st, a, side)) {
        const br = this._bombRisk(st, side);
        if (br.hidden === 0) s += W.ROOT_MARSHAL_SORTIE + (br.wiped ? W.ROOT_MARSHAL_SORTIE_ALLDEAD : 0);
      }
      // 12-31：大子正被敌明炸弹/更大子瞄准 → 一步进空营避险优先
      if (W.ROOT_BIG_ESCAPE_BIAS && atk && !dfn && matval(atk) >= 500
          && isCamp(st.board, a.dst) && !isCamp(st.board, a.src)) {
        if (this._recaptureRisk(st, a.src, side, atk) > 0) s += W.ROOT_BIG_ESCAPE_BIAS;
      }
      /* 38 轮：威胁圈避险/逆导向（_recaptureRisk 只判一步/同直线，漏拐弯 2 步滑）。
       *   受威胁（敌已明炸弹 2 步圈 / 更大子覆盖）→ 移入空行营加分；
       *   原安全 → 走进威胁圈罚（司令躲炸弹炸不到的地方）。 */
      if ((W.ROOT_THREAT_FLEE_BIAS || W.ROOT_THREAT_ENTER_PEN || W.ROOT_DOOMED_SHUFFLE_PEN)
          && atk && !dfn && st.cellRevealed.get(a.src) && matval(atk) > 0) {
        const cov = this._threatCover(st, side);
        const srcT = this._threatenedAt(st, cov, a.src, atk);
        /* 41 轮：工兵进空营保命（敌一步可吃，含同级对掉）本项已计价 ⇒ FLEE 排他 */
        const engSave = W.ROOT_ENG_CAMP_SAVE && isEngineer(atk) && !dfn
          && !isCamp(st.board, a.src) && isCamp(st.board, a.dst) && !st.cellPiece.get(a.dst)
          && this._recaptureRisk(st, a.src, side, atk) > 0;
        /* 避险/送头都按自身价值计价：军长躲弹 ≈ 封顶，工兵按 ENG_STRATEGIC_VALUE
         *   （唯一排雷钥匙，与挖雷反吃罚 650 同量纲）；仍不得压过 630 歼敌（38 轮教训）。 */
        const escVal = isEngineer(atk) ? Math.max(matval(atk), W.ENG_STRATEGIC_VALUE) : matval(atk);
        /* 46 轮：落点是否仍在威胁圈（含 x 射线：自己原来那格让开后才暴露的直线铁路被吃） */
        const dstT = !isCamp(st.board, a.dst)
          && (this._threatenedAt(st, cov, a.dst, atk)
              || this._slideThreatThrough(st, side, a.src, a.dst, atk));
        if (W.ROOT_THREAT_FLEE_BIAS && srcT && isCamp(st.board, a.dst) && !st.cellPiece.get(a.dst)
            && !engSave) {
          s += Math.min(W.ROOT_THREAT_FLEE_BIAS, escVal * 0.5);
        } else if (W.ROOT_THREAT_ENTER_PEN && !srcT && !isCamp(st.board, a.dst)
                   && dstT) {
          s -= Math.min(W.ROOT_THREAT_ENTER_PEN, escVal * 0.4);
        } else if (W.ROOT_DOOMED_SHUFFLE_PEN && srcT && !isCamp(st.board, a.dst) && dstT) {
          /* 46 轮（用户第73步截图）：已在威胁圈、挪一步还在威胁圈 = 送死摆子（蓝连长
           *   沿铁路怎么挪都被红旅长同一线吃掉）→ 白费一步，罚；把步数留给翻子/排雷。 */
          s -= Math.min(W.ROOT_DOOMED_SHUFFLE_PEN, escVal * 0.5);
        }
        /* 41 轮：已明工兵暴露在敌可吃范围（含同级工兵对掉），一步进空行营 = 保住
       *   唯一排雷钥匙；与 FLEE 排他（工兵进营已由本项计价），不重复叠加。 */
        if (engSave) s += W.ROOT_ENG_CAMP_SAVE;
      }
      /* 39 轮：营外已明大子在敌明大子/炸弹附近 → 向最近空行营靠拢一步给梯度。
       *   原 FLEE 只认「一步进空营」，两步进营路线在根层零激励，被无意义横移压过。 */
      if (W.ROOT_BIG_CAMP_SEEK && atk && !dfn && matval(atk) >= 700
          && st.cellRevealed.get(a.src) && !isCamp(st.board, a.src)
          && (this._bombRisk(st, side).visible > 0 || this._enemyBigThreat(st, side))) {
        const emptyCamps = [...st.board.campCells].filter(c => !st.cellPiece.get(c));
        if (emptyCamps.length) {
          const h = this._bfsFromIdxMulti(st, emptyCamps, true);
          const d0 = this._bfsGet(h, a.src), d1 = this._bfsGet(h, a.dst);
          if (d0 !== undefined && d1 !== undefined && d1 < d0) s += W.ROOT_BIG_CAMP_SEEK;
        }
      }
      /* 40 轮：营外军长/司令在敌明炸弹附近，一步进空行营——与 FLEE 排他防重复计价 */
      if (W.ROOT_BIG_BOMB_CAMP_BIAS && atk && !dfn && matval(atk) >= 700
          && st.cellRevealed.get(a.src) && !isCamp(st.board, a.src)
          && isCamp(st.board, a.dst) && !st.cellPiece.get(a.dst)
          && this._bombRisk(st, side).visible > 0
          && !this._threatenedAt(st, this._threatCover(st, side), a.src, atk)) {
        s += Math.min(W.ROOT_BIG_BOMB_CAMP_BIAS, matval(atk) * 0.15);
      }
      /* 40 轮：已明工兵暴露在营外 → 向最近空行营靠拢（哪怕一步入不了营） */
      if (W.ROOT_ENG_CAMP_SEEK && atk && isEngineer(atk) && !dfn
          && st.cellRevealed.get(a.src) && !isCamp(st.board, a.src)
          && !this._nearEnemyMine(st, a.src, side)
          && (this._bombRisk(st, side).visible > 0 || this._enemyBigThreat(st, side))) {
        const emptyCamps = [...st.board.campCells].filter(c => !st.cellPiece.get(c));
        if (emptyCamps.length) {
          const h = this._bfsFromIdxMulti(st, emptyCamps, true);
          const d0 = this._bfsGet(h, a.src), d1 = this._bfsGet(h, a.dst);
          if (d0 !== undefined && d1 !== undefined && d1 < d0) s += W.ROOT_ENG_CAMP_SEEK;
        }
      }
      /* 33 轮：已明大子被敌明更大子/炸弹一步可吃 → 主动解围（拉开/换位/先手对掉），
       *   落点不再被同一威胁覆盖即加分（被动等死 = 用户怒点「不应该这么被动」） */
      if (W.ROOT_BIG_THREAT_BREAK_BIAS && atk && matval(atk) >= 700 && st.cellRevealed.get(a.src)
          && this._recaptureRisk(st, a.src, side, atk) > 0
          && this._recaptureRisk(st, a.dst, side, atk) === 0) {
        s += W.ROOT_BIG_THREAT_BREAK_BIAS;
      }
      // 16 轮：工兵向最近已明敌雷靠近 → 根层直接加分（不依赖深度搜到 4~6 步的排雷路径）
      if (march && atk && isEngineer(atk) && !dfn) {
        const d0 = march.dist[a.src], d1 = march.dist[a.dst];
        if (d1 !== undefined && (d0 === undefined || d1 < d0)) s += march.bias;
      }
    }
    /* 19 轮：预测 → 决策。对手一步可吃我方子 ⇒ 按子力折损扣分（缓存于一次 choose 内） */
    if (W.ROOT_PREDICT_PEN_K) s -= this._predictPenalty(st, side, a);
    /* 23 轮：暗子概率分布直接并入下一步规划（不单列，真改候选分） */
    if (W.ROOT_BELIEF_PLAN_K) s += this._beliefPlan(st, side, a, this._belief(st)).ev * W.ROOT_BELIEF_PLAN_K;
    /* 42 轮：集中式特征分（FEAT_ON=0 时严格 0；FEAT_REPLACE=1 取代旧偏置） */
    if (W.FEAT_ON) {
      const fs = this._featureScore(st, side, a, ctx);
      if (W.FEAT_REPLACE) return fs;
      s += fs;
    }
    return s;
  }

  /* ── 终局/叶子判分：返回值恒为「我方(this.side)视角」── */
  _terminal(st, depth, alpha, beta) {
    const me = this.side;
    if (st.winner === me) return W.FLAG_CAPTURE;
    if (st.winner) return -W.FLAG_CAPTURE;
    if (st.draw) return this._drawValue(st);
    if (depth <= 0) return this._quiesce(st, alpha, beta, 0);   // 静态搜索：吃子延伸
    return this._ab(st, depth, alpha, beta);
  }

  /* ── 静态搜索（quiescence）：只展开「吃子」这类强制着法，避免地平线效应
   *    （否则浅层搜索会误判"贪吃一手看起来赚、下一手立刻被反吃"）。
   *    站立着法(stand-pat)允许：轮到谁走，谁可选择不吃。── */
  _quiesce(st, alpha, beta, q) {
    if (++this._qnodes > (this._qnodeCap || W.QS_NODE_CAP) ||
        ((this._qnodes & 15) === 0 && Date.now() > this._deadline)) {
      return this._evaluate(st, false);             // 独立预算耗尽 → 静态评估（不注入，避免 _evaluate 慢）
    }
    const me = this.side;
    if (st.winner === me) return W.FLAG_CAPTURE;
    if (st.winner) return -W.FLAG_CAPTURE;
    if (st.draw) return this._drawValue(st);
    // 静态搜索递归节点 → 纯静态（不注入；q=0 顶层调一次注入版见下方）
    const stand = (q === 0) ? this._evaluate(st, true) : this._evaluate(st, false);
    if (q >= W.QS_MAX) return stand;
    const side = st.currentSide;
    const caps = this._captures(st, side);
    if (!caps.length) return stand;                 // 无强制着法 → 静态评估
    const maxing = side === me;
    let best = stand;                               // 站立着法：可放弃吃子
    let n = 0;
    for (const a of caps) {
      if (++n > W.QS_BRANCH) break;                 // 只搜最高分的几个吃子
      const st2 = this._simulate(st, side, a);
      if (!st2) continue;
      const s = this._quiesce(st2, alpha, beta, q + 1);
      if (maxing) { if (s > best) best = s; if (best > alpha) alpha = best; }
      else { if (s < best) best = s; if (best < beta) beta = best; }
      if (alpha >= beta) break;                     // α-β 剪枝
    }
    return best;
  }

  /* ── 强制着法：走进「已翻明的敌方子」= 吃子/扛旗/排雷/换子（含炸弹、地雷）── */
  _captures(st, side) {
    const out = captureMoves(st, side);
    this._pool(st);
    this._poolNowSt = st;
    out.sort((x, y) => this._scoreRaw(st, y, side) - this._scoreRaw(st, x, side));   // 高分着法先搜
    return out;
  }

  /* ── α-β 内部节点（极小极大 + 剪枝）── */
  _ab(st, depth, alpha, beta) {
    if (++this._nodes > (this._nodeCap || W.AB_NODE_CAP) ||
        ((this._nodes & 15) === 0 && Date.now() > this._deadline)) {
      /* 11-03 第十三轮：**必须标记这一层已经废了**。
       * 旧实现只 return 静态评估，外层拿到的分值一半是真搜出来的、一半是
       * "半路截断的静态值"，两者不可比 ⇒ 这一层选出来的"最优着法"是假的，
       * 而 choose 又会用它覆盖掉上一层的正确结果。见 choose 里的断言。 */
      this._aborted = true;
      return this._evaluate(st, true);             // 预算耗尽 → 注入版静态评估（精准度优先）
    }
    const side = st.currentSide, me = this.side;
    const cands = this._candidates(st, side, depth, false);
    if (!cands.length) return side === me ? -W.FLAG_CAPTURE : W.FLAG_CAPTURE;  // 无子可动判负
    const maxing = side === me;
    let best = maxing ? -1e18 : 1e18;
    for (const a of cands) {
      let s;
      if (a.kind === 'reveal' && this._revealNodeOk(depth)) {
        /* 机会节点下沉（第三轮 review 第 1 条）：翻子不再是"随机确定性"的单样本。
         * 顶层早就做了期望展开，但内部节点仍走 _simulate 的「众数近似」，
         * 于是「先翻这一格好不好」这件事在深度 ≥1 上依然靠运气 ——
         * 开局前十步全是翻子，那段时间 AI 实际还在贪心，只是贪心分更精细了。
         * 期望为 null 时退回原来的单样本路径，绝不让翻子因展开失败而消失。 */
        const ev = this._revealExpected(st, side, a, depth, W.REVEAL_NODE_K, alpha, beta);
        s = ev !== null ? ev : this._singleStep(st, side, a, depth, alpha, beta);
      } else {
        s = this._singleStep(st, side, a, depth, alpha, beta);
      }
      if (s === null) continue;
      if (maxing) {
        if (s > best) best = s;
        if (best > alpha) alpha = best;
      } else {
        if (s < best) best = s;
        if (best < beta) beta = best;
      }
      if (alpha >= beta) break;                 // α-β 剪枝
    }
    return best;
  }

  /* 内部节点是否值得做期望展开：深度够 + 节点预算还富余。
   *   期望展开会把有效分支放大约 k+1 倍 —— 与其「宽一分」不如「深一层」，
   *   所以预算用掉 REVEAL_NODE_SHARE 之后就停。设为 0 即完全关闭（A/B 用）。 */
  _revealNodeOk(depth) {
    return depth >= W.REVEAL_NODE_DEPTH
            && W.REVEAL_NODE_SHARE > 0
            && this._nodes < W.AB_NODE_CAP * W.REVEAL_NODE_SHARE;
  }

  /* 一个着法的「模拟 → 换边 → 递归」单样本路径，返回 this.side 视角的值 */
  _singleStep(st, side, a, depth, alpha, beta) {
    const st2 = this._simulate(st, side, a);
    if (!st2) return null;
    return this._terminal(st2, depth - 1, alpha, beta);
  }

  /* ── 候选生成与排序：_scoreRaw 降序（吃子/扛旗/排雷/高信息翻格天然靠前），
   *    top-K 剪枝 + 翻格限额（每节点 ≤2）+ 内部节点剔除低信息翻格（不展开无意义翻角）
   *    pv：迭代深化上一层的根最优着法，提到候选首位（保证不被 top-K 截掉）── */
  _candidates(st, side, depth, root, pv) {
    const acts = legalActions(st, side);
    this._pool(st);
    this._poolNowSt = st;
    // 10-16：view 显式传 side。此处 side 是「本层轮到谁走」，α-β 递归到对手节点时
    //   它 ≠ this.side；少了这个参数，下面的朝向子项全部会按 AI 自己的颜色算。
    const K = root ? (this._rootK || W.AB_ROOT_K)
                   : (depth <= 1 ? W.AB_TOP_K + 4 : W.AB_TOP_K);
    /* 10-16 第二轮 P0：**分桶配额**取代单一 top-K。
     *   旧实现「全体动作按 _scoreRaw 排序取 top-K」的偏差是系统性的：
     *   _scoreRaw 的量级被吃子(120)/挖雷(800)/扛旗(1e6)主导，动作一多，
     *   前 K 名几乎全是战斗动作与高信息翻子 —— 「必要的防守回撤」「工兵绕路」
     *   「炸弹位移」连候选都进不去，而搜索越深这个偏差越被放大。
     *   改法：战斗全保留 + 翻子 top-4 + 走子 top-5 ≈ 10~12 个候选，
     *   分支略增，换来"防守动作也能被搜索验证"。 */
    const combats = [], reveals = [], moves = [];
    for (const a of acts) {
      if (a.kind === 'reveal') { reveals.push(a); continue; }
      const dfn = st.cellPiece.get(a.dst);
      if (dfn && st.cellRevealed.get(a.dst)) combats.push(a);
      else moves.push(a);                                   // 空格走子 + 踩暗格
    }
    const raw = a => this._scoreRaw(st, a, side);
    const top = (arr, k) => {
      const sc = arr.map(a => [raw(a), a]);
      sc.sort((x, y) => y[0] - x[0]);
      const o = [];
      for (let i = 0; i < k && i < sc.length; i++) o.push(sc[i][1]);
      return o;
    };
    const keyOf = a => a.kind === 'reveal' ? 'r' + a.target : 'm' + a.src + '>' + a.dst;
    /* 12-31 修复（退化/漏防）：进空营 = 一步进保险箱（营内明子不可被吃），属强制防守着法。
     *   旧版 moves 桶只看 top-5 分数，而「进营」的动作分（CAMP_ENTER=0）拼不过
     *   「上铁路」（RAIL_BONUS 14）⇒ 被系统性地挤出候选。实测军长局面里对手工兵
     *   宁愿在铁路上等死也不进旁边的空营，AI 于是把「抓死工兵」误算成 100% 必胜。
     *   这里给进空营的走法单独留 2 个名额（不占用 combat/reveal/move 配额）。 */
    /* 进空营（保险箱）与「关键堵营」的营→营换位都属强制防守着法，单独留名额；
     * 旧版只收营外→营，中营师长→边营堵敌的换位连候选都进不去。 */
    // 24 轮：非合算离中营不进普通走子/抢营候选（防对手一步抢进中营）
    const safeMoves = moves.filter(a => {
      const p = st.cellPiece.get(a.src);
      return !(p && this._isCenterCamp(a.src) && !this._isCenterCamp(a.dst)
        && !this._centerExitAllowed(st, a, p, st.cellPiece.get(a.dst), side));
    });
    const campMoves = safeMoves.filter(a => isCamp(st.board, a.dst)
      && (!isCamp(st.board, a.src) || this._isCriticalCampBlock(st, a.dst, side, a.src)
          || this._isCampUpgrade(st, a, side)));
    /* 46 轮：进空营候选排序加大子优先权（见 W.CAND_CAMP_MVAL_K） */
    const topCamp = (arr, k) => {
      const sc = arr.map(a => [raw(a) + mval(st.cellPiece.get(a.src)) * W.CAND_CAMP_MVAL_K, a]);
      sc.sort((x, y) => y[0] - x[0]);
      const o = [];
      for (let i = 0; i < k && i < sc.length; i++) o.push(sc[i][1]);
      return o;
    };
    const pooled = [];
    pooled.push(...top(combats, Math.max(K, W.CAND_COMBAT_K)));
    pooled.push(...top(reveals, W.CAND_REVEAL_K));
    pooled.push(...top(safeMoves, W.CAND_MOVE_K));
    pooled.push(...topCamp(campMoves, W.CAND_CAMP_K));

    const res = [], seen = new Set();
    if (pv) {
      const pk = keyOf(pv);
      for (const a of pooled) {
        if (keyOf(a) === pk) { res.push(a); seen.add(pk); break; }
      }
      if (!res.length) { res.push(pv); seen.add(pk); }   // PV 被本层分桶挤掉 → 强制补回
    }
    const cap = W.CAND_CAP_WITH_MOVE
      ? K + W.CAND_REVEAL_K + W.CAND_MOVE_K + W.CAND_CAMP_K   // 三桶+进营保护各有真实配额
      : K + W.CAND_REVEAL_K;
    for (const a of pooled) {
      if (res.length >= cap) break;
      const k = keyOf(a);
      if (seen.has(k)) continue;
      seen.add(k); res.push(a);
    }
    if (!res.length) for (const a of acts.slice(0, 5)) res.push(a);   // 兜底
    return res;
  }

  /* ── 搜索模拟：克隆 + 信念近似。
   *    翻格不逐格采样 —— 把该暗子替换为「最高概率 type」（信念池众数），
   *    后续 ply 在这个近似世界里展开；叶子对「剩余暗格」用信念池聚合算期望。── */
  _simulate(st, side, a) {
    const st2 = cloneState(st);
    if (a.kind === 'reveal') {
      /* 内部节点翻子模拟：用信念池众数（公开信息），**不再直接取抽样世界的身份**。
       *   旧实现若世界恰好把「敌旗」放在某格，搜索里的翻子就变成「开图找旗」，
       *   单世界下该格价值能凭空 ±180（用户第13步截图：翻(2,1) 靠这个伪高分
       *   压过排长进营）。 世界仅用于根层多世界平均与编制一致性检查。 */
      st2.cellPiece.set(a.target, this._modalPiece(st2));
      /* ⚠ 16 轮修复：`_modalPiece(st2)` 会经 `_pool(st2)` 缓存「翻前」的信念池；
       *   紧接着 `applyAction` 就地改写**同一个 st2**（翻明），该缓存立刻过期。
       *   旧代码没清 → 后续 _candidates/_evaluate 拿到的池仍是「未翻」口径（暗格
       *   数比池多 1 枚）→ hiddenPool 自洽失败 → 整棵子树降级到 _degradedPool。
       *   实测量化：1 局 189 步的确定性重放里在 ply 84 触发，R 师长 obs=3 > 上限 2。 */
      if (this._poolNowSt === st2) { this._poolNow = null; this._poolNowSt = null; }
    }
    const r = applyAction(st2, side, a);
    if (!r.ok) return null;
    if (!st2.winner && !st2.draw) endOfTurnLight(st2);   // 搜索用轻量换边
    /* 39 轮：st2 经 applyAction/endOfTurnLight 就地改写 ⇒ 同引用缓存一律失效 */
    if (this._covCache && this._covCache.st === st2) this._covCache = null;
    if (this._beliefNowSt === st2) { this._beliefNow = null; this._beliefNowSt = null; }
    return st2;
  }

  /* 信念池众数：全体暗子中数量最多的 (阵营, 兵种) = 单格最高概率 type。确定性 → α-β 稳定。 */
  /* ⚠ 10-21 第八轮：这条曾是**全局暗子身份的开图读取**。
   * 旧实现遍历所有暗格 cnt.set(p.side + '|' + p.rank, ...) 数真实分布，
   * 再把众数填到被翻开的那一格 —— 第四轮修 _softTargets / hiddenPool /
   * _winning_structure 时漏了这里，于是**每一个内部节点的 reveal 模拟**都在
   * 吃「场上还剩多少个真·司令/真·工兵」这种非公开统计。
   * 这不是具体到格子的开图，而是"暗êm子总账"级的开图，一样违规。
   *
   * 正确做法：**从信念池取众数**（编制 − 已观测 − 已阵亡，纯公开推导）。
   * 代价：分布会有偏差 —— 这正是必须付的代价，不作弊就不能用答案。
   * 顺带解决了 hiddenPool 自洽报警：违规替换会让某个 rank 的 observed
   * 超出编制上限，max(0,·) 一截断，恒等式就崩。 */
  _modalPiece(st) {
    const pool = this._pool(st);
    let bS = null, bRk = null, bc = 0;
    for (const S of ['R', 'B']) {
      const t = pool[S] || {};
      for (const rk in t) if (t[rk] > bc) { bc = t[rk]; bS = S; bRk = rk; }
    }
    if (!bS) return P('R', '工兵');
    return P(bS, bRk);
  }

  /* 暗池里单个兵种的期望价值（第九轮：可在两张表之间切换，见 W.HIDDEN_MATERIAL）。
   *   稀缺溢价 scarceVal 两张口径下都保留 —— 这样 A/B 隔离的是「表」这一个变量。 */
  _hval(rk) {
    const base = W.HIDDEN_MATERIAL
      ? (MATERIAL_VALUE[rk] || 0) * W.EVAL_MAT_K
      : (MOVE_ORDER_VALUE[rk] || 0);
    return base + scarceVal(rk) * W.EVAL_SCARCITY_K;
  }

  /* ── 叶子评估（信念期望）：明子子力 + 暗子池期望 + 排雷进度/能力
   *    + 旗暴露 + 工兵冲旗（双向）+ 行营/铁路位置项。只用公开可推信息。
   *    tieAction=true 时末尾注入 _scoreRaw best 走子分（让叶子反映"AI 在该局面想做什么"）；
   *    tieAction=false 时纯静态（α-β 递归用，避免 _scoreRaw 拉平搜索值域破坏剪枝）。── */
  _evaluate(st, tieAction) {
    const me = this.side, opp = me === 'R' ? 'B' : 'R';
    let s = 0, myFlag = null, oppFlag = null;
    let myEng = 0, opEng = 0, myBomb = 0, opBomb = 0;
    for (const [c, p] of st.cellPiece) {
      if (!p || !st.cellRevealed.get(c)) continue;
      const mine = p.side === me;
      /* 明子必须与暗池 _hval 同口径（真实子力 MATERIAL×K + 稀缺溢价）：
       * 否则「翻明」这一纯信息动作会凭空改变局面估值，且兑子定价错乱。 */
      const v = this._hval(p.rank);
      s += mine ? v : -v;
      if (isFlag(p)) { if (mine) myFlag = c; else oppFlag = c; }
      else if (isEngineer(p)) { if (mine) myEng++; else opEng++; }
      else if (isBomb(p)) { if (mine) myBomb++; else opBomb++; }
    }
    // 暗子期望子力 + 暗池里的工兵/炸弹（排雷能力按期望计）
    const pool = this._pool(st);
    for (const S of [me, opp]) {
      let h = 0;
      for (const rk in pool[S]) {
        h += this._hval(rk) * pool[S][rk];
        if (rk === ENGINEER) { if (S === me) myEng += pool[S][rk]; else opEng += pool[S][rk]; }
        if (rk === BOMB) { if (S === me) myBomb += pool[S][rk]; else opBomb += pool[S][rk]; }
      }
      s += S === me ? h : -h;
    }
    // 排雷进度：清对方第 3 颗雷 = 旗门大开
    const myClr = me === 'R' ? st.blueMinesCleared : st.redMinesCleared;
    const opClr = me === 'R' ? st.redMinesCleared : st.blueMinesCleared;
    s += myClr * W.EVAL_MINE_K + (myClr >= 3 ? W.EVAL_MINE_OPEN : 0);
    s -= opClr * W.EVAL_MINE_K + (opClr >= 3 ? W.EVAL_MINE_OPEN : 0);
    // 排雷能力（工兵/炸弹存活，明 + 暗池期望）
    //   ⚠ 10-16 第二轮：原来是 (myEng-opEng)*K 的**对称**形式，看不出残局的结构性劣势
    //   （工兵死光但对方还有雷没清 = 必输，对称式只显示"工兵数量差"）。
    //   改成按「对方还剩几颗雷」加权：term(我) = eng我·w(雷敌) - eng敌·w(雷我)，
    //   换边严格取负（零和）→ 既表达"敌方工兵威胁的是我的旗门"，又不破坏 α-β 的负极大约定。
    //   （不能直接给对手工兵乘 1.3：非对称权重会破坏零和，引入 tempo bias。）
    //   w = 1 + 剩余雷数/3 ⇒ 开局权重≈2、雷清零后≈1 —— 标定成与旧的 flat 26/14 同量级，
    //   否则会出现"炸弹舍不得用"：资源项一旦大于「炸弹换掉对方司令」的子力收益，
    //   AI 就会抱着炸弹站着不动，白白放过兑大子的机会。
    {
      const wMy  = 1 + (3 - (me === 'R' ? st.redMinesCleared  : st.blueMinesCleared)) / 3;
      const wOpp = 1 + (3 - (me === 'R' ? st.blueMinesCleared : st.redMinesCleared)) / 3;
      s += (myEng * wOpp - opEng * wMy) * W.EVAL_ENGINEER;
      s += (myBomb * wOpp - opBomb * wMy) * W.EVAL_BOMB;
    }
    // 旗暴露：对方知道我旗坐标 / 我知道对方旗坐标
    if (myFlag) s -= W.EVAL_FLAG_KNOWN;
    if (oppFlag) s += W.EVAL_FLAG_KNOWN;
  /* 反排雷威胁（双向、零和）：只认**已翻明**的地雷。
   *   本变体 50 子打乱铺满非行营格，地雷随机散落、没有"雷区"；未翻开的雷既看不见也
   *   碰不了（走法层禁止碰暗子），所以"敌工兵逼近我半场"毫无意义 —— 旧实现按
   *   `9-|ey-底线|` 给每颗明工兵打分，等于给工兵一个"往对方底线冲"的 240 分假激励
   *   （截图里的「工兵出营推进排雷」就是这么来的）。现在只在有明雷时，按最近工兵
   *   到该明雷的曼哈顿距离计压力：明敌雷离我工兵越近越有利，反之亦然。 */
  {
    const myEng = [], opEng = [], myMine = [], opMine = [];
    for (const [c, p] of st.cellPiece) {
      if (!p || !st.cellRevealed.get(c)) continue;
      if (isEngineer(p)) { if (p.side === me) myEng.push(c); else opEng.push(c); }
      else if (isMine(p)) { if (p.side === me) myMine.push(c); else opMine.push(c); }
    }
    const pressure = (mines, engs) => {
      if (!mines.length || !engs.length) return 0;
      let v = 0;
      for (const mc of mines) {
        const [mx, my] = unK(mc);
        let best = 99;
        for (const ec of engs) {
          const [ex, ey] = unK(ec);
          const d = Math.abs(mx - ex) + Math.abs(my - ey);
          if (d < best) best = d;
        }
        if (best < 6) v += 6 - best;
      }
      return v;
    };
    s += (pressure(opMine, myEng) - pressure(myMine, opEng)) * W.EVAL_MINE_THREAT;
  }
    // 工兵冲旗（双向）：任一明工兵逼近敌方已明旗 —— 同样要过雷门：3 雷未清时工兵
    //   冲到旗下也扛不动，按各自清雷进度 (cleared/3) 加权（与 _flagApproach 同口径）。
    if (myFlag || oppFlag) {
      const [fx1, fy1] = myFlag ? unK(myFlag) : [0, 0];
      const [fx2, fy2] = oppFlag ? unK(oppFlag) : [0, 0];
      const gMy = Math.min(1, myClr / 3), gOp = Math.min(1, opClr / 3);
      for (const [c, p] of st.cellPiece) {
        if (!p || !isEngineer(p) || !st.cellRevealed.get(c)) continue;
        const [ex, ey] = unK(c);
        if (p.side === me && oppFlag && gMy > 0) {
          s += Math.max(0, 12 - Math.abs(ex - fx2) - Math.abs(ey - fy2)) * W.EVAL_ENG_DASH * gMy;
        } else if (p.side !== me && myFlag && gOp > 0) {
          s -= Math.max(0, 12 - Math.abs(ex - fx1) - Math.abs(ey - fy1)) * W.EVAL_ENG_DASH * gOp;
        }
      }
    }
    /* ── 局面级结构特征（10-16：这才是"评估太弱"的真正缺口）──
     *    Python 的 _zone_bias / _flag_approach 表面是动作分，底层依赖的是**局面特征**：
     *      「我方棋子是否压在能打的对手旁边」「我方是否向已明敌旗集结」。
     *    这两项旧 _evaluate 完全没建模 → 双方各自躲营里转圈 → 判和 / 相邻行营互跳。
     *    与注入动作分的区别：这是**状态**量，不会被 α-β 走一遍后重复计数。
     *    开销 O(N×度数)：只扫 road 邻接，比逐子求 min 距离便宜一个量级。 */
    {
      let myContact = 0, opContact = 0, myPress = 0, opPress = 0;
      const tFx = oppFlag ? unK(oppFlag)[0] : 0, tFy = oppFlag ? unK(oppFlag)[1] : 0;
      const oFx = myFlag ? unK(myFlag)[0] : 0,   oFy = myFlag ? unK(myFlag)[1] : 0;
      for (const [c, p] of st.cellPiece) {
        if (!p || !st.cellRevealed.get(c) || !isMovable(p)) continue;
        const mine = p.side === me;
        const [px, py] = unK(c);
        if (oppFlag && mine) myPress += Math.max(0, 9 - Math.abs(px - tFx) - Math.abs(py - tFy));
        if (myFlag && !mine) opPress += Math.max(0, 9 - Math.abs(px - oFx) - Math.abs(py - oFy));
        for (const nb of st.board.roads.get(c)) {
          const q = st.cellPiece.get(nb);
          if (!q || q.side === p.side || !st.cellRevealed.get(nb)) continue;
          /* 01-01：行营内的明子**不可被吃** ⇒ 不能算「可吃接触」。
           *   旧版没判营，于是「把子挪到营边/营的斜邻格」就能白拿 EVAL_CONTACT(+6)：
           *   截图里的 旅长(3,5)→(1,5)/(2,5) 正是去贴 (1,4) 营里的红排长（根本吃不到）。 */
          if (isCamp(st.board, nb)) continue;
          if (this._beatable(p, q)) { if (mine) myContact++; else opContact++; break; }
        }
      }
      s += (myContact - opContact) * W.EVAL_CONTACT;
      /* ⚠ 10-16 第二轮：旗压必须先过「雷门」这道门槛。
       *   对方军旗只有在**清空它那 3 颗雷**之后才扛得动 —— 三雷未清时所有人往旗边挤
       *   等于白站队。旧实现无门槛，于是出现挑食级错招：
       *   「有免费的团长不吃，反而让旅长沿铁路去贴对方旗」（距离分 13 > 子力 8）。
       *   按各自的清雷进度 w = 已清/3 加权：一颗没清 → 0，清完 → 全额。
       *   两边各按自己的进度算 ⇒ 换边仍严格取负（零和不被破坏）。 */
      const myClr2 = me === 'R' ? st.blueMinesCleared : st.redMinesCleared;
      const opClr2 = me === 'R' ? st.redMinesCleared  : st.blueMinesCleared;
      s += (myPress * Math.min(1, myClr2 / 3) - opPress * Math.min(1, opClr2 / 3))
           * W.EVAL_FLAG_PRESS;
    }
    s += this._mineMarch(st, me, opp);
    // 残局必胜结构（第三轮 review 第 5 条，同源 Python tl_ai._winning_structure）
    s += this._winningStructure(st);
    // 行营占领 + 大子站铁路（随暗子数衰减）
    const cf = campFactor(st);
    if (cf > 0) {
      const rf = railFactor(st);
      const topCamp = { R: 0, B: 0 }, botCamp = { R: 0, B: 0 };
      for (const [c, p] of st.cellPiece) {
        if (!p || !st.cellRevealed.get(c)) continue;
        const w = p.side === me ? 1 : -1;
        if (isCamp(st.board, c)) {
          const [cx, cy] = unK(c);
          let campW = w * W.EVAL_CAMP * cf * (mval(p) >= 7 ? 1.2 : 1);
          if (cx === 2 && (cy === 3 || cy === 8)) campW += w * W.EVAL_CAMP_CENTER * cf;  // 中营 (2,3)(2,8) 控制力强
          s += campW;
          if (cy < 6) topCamp[p.side]++; else botCamp[p.side]++;
        }
        // 铁路惩罚单独用 railFactor（残局归零）：避免把"别蹲营"和"别占营"绑在一起
        else if (mval(p) >= 10 && isRail(st.board, c) && opBomb > 0.5) s -= w * W.EVAL_RAIL_EXPOSE * rf;
        // 用户技巧六：对方炸弹已全部现身 → 大子铁路横行无威胁，不再避铁路
      }
      // 上下半区都要有自己的棋子进营（营内不可被吃）：只给「双半区均占」的均衡分，零和
      const bal = (topCamp[me] > 0 && botCamp[me] > 0 ? 1 : 0)
                - (topCamp[opp] > 0 && botCamp[opp] > 0 ? 1 : 0);
      s += bal * W.CAMP_HALF_BALANCE * cf;
    }
    /* 动作启发式注入（10-15 实战发现：搜索在弱评估上展开 = 短视更深）：
     *    tieAction=true 时：取 best 走子的 _scoreRaw（cheap 1 次：candidates 已排好）
     *    让叶子理解"AI 在该局面下想做什么"——但只在根层/终止时启用，避免破坏 α-β 剪枝
     *    系数 EVAL_ACTION_TIE=0.02 → 典型 best 200 × 0.02 = 4 分，比旗暴露 180 小
     *    早期注：曾用 60 次 _scoreRaw 全调，破坏 α-β 剪枝让每步撞时间预算 */
    if (tieAction && W.EVAL_ACTION_TIE) {
      // 17 轮修：系数为 0 时整块都是零收益空转（实测 _evaluate(true) 2.6× 慢于
      // _evaluate(false)，而 _quiesce 每个 q=0 叶子与 _ab 预算耗尽都调注入版）。
      // 守卫前移，避免为乘以 0 去跑 legalActions + 全部 _scoreRaw。
      // 「我方在该局面下能做出的最好一手」折进叶子 —— 这正是 Python 端 _score_raw 的
      // 8 条策略（吃子/进营/冲旗/保雷/位置/翻牌 EV…）；接进叶子后搜索才是在"强评估"上
      // 展开，而不是在纯静态子力上短视加深。
      // 代价控制：只遍历 move（不重算 reveal 的 EV）+ 命中高分即早退（典型 3~8 次）。
      //   既有符号处理（sgn）又有视角处理（mo）—— 两个都不对都足以让搜索反向。
      const mo = st.currentSide;
      const sgn = mo === me ? 1 : -1;
      const _acts = legalActions(st, mo);
      let best = -Infinity;
      for (const a of _acts) {
        if (a.kind !== 'move') continue;
        const sc = this._scoreRaw(st, a, mo);       // 10-16：显式传视角
        if (sc > best) best = sc;
        if (best > 400) break;                                     // 已找到吃子/进营级 → 停
      }
      if (best > 1e5 || best < -1e5) best = 0;   // 扛旗/致命撞雷已被外层终局分支处理
      if (best > -Infinity) s += sgn * best * W.EVAL_ACTION_TIE;
    }
    /* 01-01 用户棋感「要多想几步」：静态补「悬子」—— 已明子被敌明子一步可吃
     *   （含铁路直行 / 工兵拐弯）就是下一步要丢的子。深度 1~2 的搜索靠它才能看见
     *   「先逼近、下一手吃」（红营长 (3,2)→(3,1) 瞄蓝连长 (3,0)），也才会躲开
     *   「翻出来的子正好在敌师长吃子路线」的格子。零和：换边取负。 */
    if (W.EVAL_HANGING_K) {
      s += (this._hangingValue(st, opp) - this._hangingValue(st, me)) * W.EVAL_HANGING_K;
    }
    return s;
  }

  /* ── 图上最短距离（同源 Python HeuristicAI._bfs_from）──
   *   直线（曼哈顿）距离会被雷阵/堵路的子误导：明明隔着两颗雷，曼哈顿只有 3 格，
   *   搜索就以为"两步到家"。这里按「盘上的子不可穿越」做一次 BFS，
   *   返回 Map(cell → 步数)。只在 flag/path 这种窄分支里调用，不怕那点开销。 */
  /* ⚠ 10-21 P2-3：这是在热路径上（_flagApproach / _winningStructure 的旗门冲刺）。
   *   棋盘固定 ≤60 格，却每次 new Map + new Array，BFS 全程用字符串 key 做哈希
   *   ⇒ 每个节点几十次哈希 + 两次分配。改成「整数下标 + 复用的 Int8Array」：
   *   距离数组用 stamp 标记避免每局清零，队列用预分配的 Int32Array 当环形缓冲。
   *   ⚠ 返回值不是 Map，是**句柄**：只能配 `_bfsGet(h, cell)` 用，且在下一次
   *   `_bfsFromIdx` 之后失效（缓冲被复用）。曾经留过一个转 Map 的兼容 wrapper，
   *   实测那样 0.82x（比优化前还慢）—— 省下的分配又还回去了。10-21 已删，别加回来。 */
  /** 查距离：cell 未可达返回 undefined。handle 只在下一次 BFS 之前有效。 */
  _bfsGet(h, cell) {
    const i = h.idx.map.get(cell);
    if (i === undefined || h.stamp[i] !== h.cur) return undefined;
    return h.dist[i];
  }
  /* ⚠ 11-05 第十一轮 review #8 —— 这里原本 `_bfsFromIdx` 与 `_bfsFromIdxMulti`
   *   **共用同一个 _bfsBuf**，连 `buf.h`（句柄对象）都是同一个。危害比"距离数组被覆盖"
   *   更隐蔽：h1 和 h2 是同一个对象实例，`_bfsGet(h1, c)` 在第二次 BFS 之后会静默读到
   *   第二次的结果（stamp 也变了，连"这格不可达"都判不出来）。
   *   现在按 slot 隔离：0=单源（_winningStructure / _flagApproach），1=多源（_mineMarch）。
   *   同一 slot 内部仍然是一次性的 ⇒ 调用点必须"算完立刻读完"。 */
  _bfsFromIdx(st, origin) {
    const idx = boardIndex(st.board), n = idx.n;
    const buf = this._bfsBuf(0, n);
    const dist = buf.dist, stamp = buf.stamp, pieceByIdx = buf.piece, cells = idx.cells;
    const curStamp = ++buf.cur;
    const oi = idx.map.get(origin);
    if (oi !== undefined) {
      const { q } = buf;
      let head = 0, tail = 0;
      q[tail++] = oi; dist[oi] = 0; stamp[oi] = curStamp;
      for (let i = 0; i < n; i++) pieceByIdx[i] = st.cellPiece.get(cells[i]) ? 1 : 0;
      while (head < tail) {
        const ci = q[head++];
        const d = dist[ci] + 1;
        for (const nb of st.board.roads.get(cells[ci])) {
          const ni = idx.map.get(nb);
          if (ni === undefined || stamp[ni] === curStamp) continue;
          if (pieceByIdx[ni]) continue;                 // 有子挡路 → 不可穿越
          stamp[ni] = curStamp; dist[ni] = d;
          q[tail++] = ni;
        }
      }
    }
    // handle 复用，热路径上连这一个对象也不必重新分配
    const h = buf.h || (buf.h = {});
    h.dist = dist; h.stamp = stamp; h.cur = curStamp; h.idx = idx;
    return h;
  }
  /* 多源版（第十轮给「排雷行军梯度」用）：一次 BFS 同时从多个目标扩散，
   *   取到任一个目标的最短步数。⚠ 与 _bfsFromIdx 共用缓冲区 ⇒ 句柄同样**一次性**，
   *   下一次任何 BFS 之后就失效，必须先把要读的值读完。 */
  _bfsFromIdxMulti(st, origins, noBlock) {
    const idx = boardIndex(st.board), n = idx.n;
    const buf = this._bfsBuf(1, n);      // slot 1 = 多源专用，与单源互不踩踏
    const dist = buf.dist, stamp = buf.stamp, pieceByIdx = buf.piece, cells = idx.cells;
    const curStamp = ++buf.cur;
    const { q } = buf;
    let head = 0, tail = 0;
    if (noBlock) pieceByIdx.fill(0);
    else for (let i = 0; i < n; i++) pieceByIdx[i] = st.cellPiece.get(cells[i]) ? 1 : 0;
    for (const o of origins) {
      const oi = idx.map.get(o);
      if (oi === undefined || stamp[oi] === curStamp) continue;
      stamp[oi] = curStamp; dist[oi] = 0; q[tail++] = oi;
    }
    while (head < tail) {
      const ci = q[head++];
      const d = dist[ci] + 1;
      for (const nb of st.board.roads.get(cells[ci])) {
        const ni = idx.map.get(nb);
        if (ni === undefined || stamp[ni] === curStamp) continue;
        if (pieceByIdx[ni]) continue;                 // 有子挡路 → 不可穿越
        stamp[ni] = curStamp; dist[ni] = d;
        q[tail++] = ni;
      }
    }
    const h = buf.h || (buf.h = {});
    h.dist = dist; h.stamp = stamp; h.cur = curStamp; h.idx = idx;
    return h;
  }
  /** slot 0 / 1 各自持有一份缓冲，避免两类 BFS 互相踩。 */
  _bfsBuf(slot, n) {
    const key = slot ? '_bfsBufB' : '_bfsBufA';
    let b = this[key];
    if (!b || b.dist.length < n) {
      b = this[key] = { dist: new Int8Array(n), stamp: new Int32Array(n),
                        piece: new Int8Array(n), q: new Int32Array(n * 2), cur: 0 };
    }
    return b;
  }

  /* 排雷行军梯度：term = Σ(我方明工兵 → 最近已明敌雷) max(0, R−dist)，敌我对称取负。
   *   ⚠ 天然门控 —— 目标集是「**已翻明**的敌雷」，开局一颗都看不见 ⇒ 零目标零开销。
   *   ⚠ 只读 cellRevealed ⇒ 不开图；工兵是我方明子，本来就知道。
   *   ⚠ 同一个 slot(1) 内的两次 BFS 仍共用缓冲，所以先读满 my 的之后再算 opp 的。
   *   ⚠ 距离用**纯机动**（noBlock=true，不把棋子当墙）：本变体的路障绝大多数是
   *     「还没翻开的暗子」—— 它会被翻明、被吃掉、或被自己人调走，是临时墙。
   *     按 P2-3 的 blocked BFS 算时，`_diag_end.js` 实测 87.5% 的机会手真实可达=∞
   *     ⇒ 这个坡在**最需要它的残局**恰好全面失灵。纯机动距离始终有限，梯度一直在。 */
  /* 某方是否还保有排雷/炸雷能力（公开信息：明子 + 信念池里的暗子名额） */
  _canClear(st, side) {
    for (const [c, p] of st.cellPiece) {
      if (!p || p.side !== side) continue;
      if (p.rank === ENGINEER || p.rank === BOMB) {
        if (st.cellRevealed.get(c)) return true;         // 明子直接算
      }
    }
    const pool = this._pool(st);
    const t = pool[side] || {};
    return ((t[ENGINEER] || 0) + (t[BOMB] || 0)) > 0;     // 暗子名额（纯公开推导）
  }

  _mineMarch(st, me, opp) {
    if (!(W.EVAL_MINE_MARCH > 0) && !(W.MINE_ENDGAME_K > 0)) return 0;
    const myEng = [], opEng = [], myTgt = [], opTgt = [];
    for (const [c, p] of st.cellPiece) {
      if (!p || !st.cellRevealed.get(c)) continue;
      if (isMine(p)) { (p.side === opp ? myTgt : opTgt).push(c); continue; }
      if (isEngineer(p)) { (p.side === me ? myEng : opEng).push(c); }
    }
    if (!myTgt.length && !opTgt.length) return 0;
    /* 门控：对手无排雷能力（或敌雷≤OPEN）⇒ 排雷是唯一胜路 ⇒ 用强化坡 */
    let myK = W.EVAL_MINE_MARCH, opK = W.EVAL_MINE_MARCH;
    if (W.MINE_ENDGAME_K > 0) {
      const oppClear = this._canClear(st, opp);
      const myOppMinesLeft = myTgt.length;            // 已翻明的敌雷（可被排的）
      if (!oppClear || myOppMinesLeft <= W.MINE_ENDGAME_OPEN) myK = W.MINE_ENDGAME_K;
      const meClear = this._canClear(st, me);
      const opMinesLeft = opTgt.length;
      if (!meClear || opMinesLeft <= W.MINE_ENDGAME_OPEN) opK = W.MINE_ENDGAME_K;
    }
    this._poolNowSt = st;                              // _canClear 里可能刚建过缓存
    let mySum = 0, opSum = 0;
    if (myEng.length && myTgt.length) {
      const h = this._bfsFromIdxMulti(st, myTgt, true);
      for (const c of myEng) {
        const d = this._bfsGet(h, c);
        if (d != null && d < W.MINE_MARCH_RANGE) mySum += W.MINE_MARCH_RANGE - d;
      }
    }
    if (opEng.length && opTgt.length) {
      const h = this._bfsFromIdxMulti(st, opTgt, true);
      for (const c of opEng) {
        const d = this._bfsGet(h, c);
        if (d != null && d < W.MINE_MARCH_RANGE) opSum += W.MINE_MARCH_RANGE - d;
      }
    }
    return mySum * myK - opSum * opK;
  }

  /* ── 残局「必胜结构」识别（第三轮 review 第 5 条，对应 Python tl_ai._winning_structure）──
   *   零和写法：`term(我方) - term(敌方)`，term(S) 只看公开信息、不看轮到谁走
   *   ⇒ evaluate(s,红) == -evaluate(s,蓝) 恒成立。
   *
   *   ⚠ 用户原案是「直接 return +1e9」。这里刻意**不返回终局分**：
   *   除了第 ① 条（对手一步都走不了）之外，②③ 都还能被对手拆掉 —— 吃掉我的工兵、
   *   抢占旗格、甚至同归于尽。α-β 会把叶子值沿极大极小往上传，
   *   一个**假 +1e9** 会让 AI 一头扎进一招即破的局面且完全没法回头；
   *   而一个"大到压倒小便宜"的有界分同样能纠正「为了多赚一个排长而绕路」。 */
  _winningStructure(st) {
    const me = this.side;
    const term = (S) => {
      const O = S === 'R' ? 'B' : 'R';
      // blocked(S)：还挡着 S 的「敌方雷」数 = 3 - (S 已挖掉的敌雷数)
      const clearedS = S === 'R' ? st.blueMinesCleared : st.redMinesCleared;
      const blockedS = 3 - clearedS;
      // myLeft(S)：还挡着对手的「我方雷」数
      const myLeft = 3 - (S === 'R' ? st.redMinesCleared : st.blueMinesCleared);
      // ⚠ 10-16 第四轮 P0-2：暗子数**只能从信念池取**。
      //   旧写法在这里用 `if (p.side === S) ... else oHid++` —— 而 `p.side`
      //   对**未翻明**的暗子一样成立，等于 AI 直接开图看每个暗子属于谁。
      //   混排开局下这是决定性的作弊信息。改用公开可推的 `pool.nR / pool.nB`。
      const pl = this._pool(st);
      const hid = (S === 'R' ? pl.nR : pl.nB);
      const oHid = (S === 'R' ? pl.nB : pl.nR);
      let mov = 0, oMov = 0, oEng = 0;
      const engCells = [];
      for (const [c, p] of st.cellPiece) {
        if (!p || !st.cellRevealed.get(c)) continue;   // 暗子一律跳过（上面的池已覆盖）
        if (p.side === S) {
          if (isMovable(p)) {
            mov++;
            if (isEngineer(p)) engCells.push(c);
          }
        } else {
          if (isMovable(p)) { oMov++; if (isEngineer(p)) oEng++; }
        }
      }
      let t = 0;
      // ① 对手彻底瘫痪：没有可动的明子，也没有暗子（连"翻一张"都做不到）
      if (oMov === 0 && oHid === 0 && (mov > 0 || hid > 0)) {
        if (blockedS <= 0 || engCells.length) {          // 还得打开得了旗门才算
          t += W.WIN_STRUCT - Math.max(0, blockedS) * W.WIN_STRUCT_STEP;
        }
      }
      // ② 旗门冲刺：3 雷已清 + 敌旗已明 + 我方还有明工兵 ⇒ 逼近程度直接折算
      if (blockedS <= 0 && engCells.length) {
        let flag = null;
        for (const [c, p] of st.cellPiece) {
          if (p && p.side === O && isFlag(p) && st.cellRevealed.get(c)) { flag = c; break; }
        }
        if (flag !== null) {
          const bfs = this._bfsFromIdx(st, flag);
          let d = 99;
          for (const c of engCells) { const v = this._bfsGet(bfs, c); if (v !== undefined && v < d) d = v; }
          if (d < 99) t += Math.max(0, 4 - Math.min(d, 4)) * W.FLAG_RUSH;
        }
      }
      // ③ 排雷垄断：对手**确定**不可能再有工兵 ⇒ 他的旗门永远打不开。
      //    「确定」的门槛很窄：必须对手已无暗子。Belief 池只记"没被观测到"的配额，
      //    阵亡不扣配额 —— 只要还有暗子就不能断言他没有工兵。（泛化的版本由
      //    上面的资源项 myEng·wOpp - opEng·wMy 负责，不必在这里重复计分。）
      //    以前阵亡不扣配额，所以门槛必须窄到"对手零暗子"才敢断言他没工兵；
      //    10-16 第四轮起 `st.dead` 让配额严格了（详见 hiddenPool 注释），
      //    这里顺带用 `pool[O][工兵] === 0` 做同一判断 —— 语义等价但直接得多。
      if (oHid === 0 && oEng === 0 && engCells.length && myLeft > 0) {
        t += myLeft * W.MINE_MONOPOLY;
      }
      return t;
    };
    return term(me) - term(me === 'R' ? 'B' : 'R');
  }

  /* ── 和棋判断（玩家提和 / 应和 / AI 主动提和）────────────────────────
   *   从 side 视角做一次静态评估（只读公开信息），返回：
   *     accept：对方提和时是否该接受（我落后或均势 → 接受；我明显占优 → 拒绝）
   *     offer ：我是否该主动提和（局面接近均势且已进入后盘 / 临近无吃子判和）
   *     score ：静态评估分（side 视角，正 = 我优）
   *     reason：给提示区 / 弹窗用的人话理由 */
  drawVerdict(st, side) {
    side = side || this.side;
    if (!st || st.winner || st.draw) return { accept: true, offer: false, score: 0, reason: '对局已结束' };
    const prev = this.side;
    this.side = side;
    this._poolNow = null; this._poolNowSt = null;
    this._beliefNow = null; this._beliefNowSt = null;
    let score = 0;
    try { score = this._evaluate(st, false); } catch (e) { score = 0; }
    this.side = prev;
    score = Math.round(score);
    const lim = st.DRAW_STREAK_LIMIT || 50;
    const near = st.noCaptureStreak >= Math.max(20, lim - 12);
    const accept = score <= 25;
    let reason;
    if (score >= 40) reason = '我评估领先 ' + score + ' 分，继续下更有利';
    else if (score <= -20) reason = '我评估落后 ' + (-score) + ' 分，和棋可以接受';
    else reason = '局面大致均势（评估 ' + score + ' 分）';
    if (near) reason += '，且已连续 ' + st.noCaptureStreak + ' 步无吃子';
    /* 33 轮用户规则：提和应在「自己大幅落后」且偏后期（局面明朗）才提出——
     *   均势时继续下更有赢头，领先方提和没有道理 */
    const offer = accept && score <= -60 && (near || (st.history || []).length >= 50);
    if (offer) reason = '我评估大幅落后 ' + (-score) + ' 分，取胜无望，提议和棋';
    return { accept, offer, score, reason };
  }
  shouldOfferDraw(st, side) { return this.drawVerdict(st, side).offer; }
  /* 33 轮用户规则：「一方认为完全没有取胜的希望，也可以主动认输」——
   *   静态评估大幅落后（公开信息）且已过后盘门槛才认，避免中盘波动误判 */
  aiResignCheck(st, side) {
    side = side || this.side;
    if (!st || st.winner || st.draw) return false;
    if ((st.history || []).length < W.RESIGN_MIN_MOVES) return false;
    const prev = this.side;
    this.side = side;
    this._poolNow = null; this._poolNowSt = null;
    let score = 0;
    try { score = this._evaluate(st, false); } catch (e) { score = 0; }
    this.side = prev;
    if (score > -W.RESIGN_EVAL_MARGIN) return false;
    /* 40 轮：旗暴露/旗压等结构分可把 eval 拉过 -150，但有已明大子或足够可动子力
     *   就仍有守雷/反杀本钱（复盘第 99 步：红方还有司令 + 3 雷，不该认输）。 */
    let power = 0, bigs = 0;
    for (const [c, q] of st.cellPiece) {
      if (!q || q.side !== side || !st.cellRevealed.get(c) || !isMovable(q)) continue;
      const v = matval(q);
      power += v;
      if (v >= 500) bigs++;
    }
    if (bigs > 0 || power > W.RESIGN_MAX_ALIVE_POWER) return false;
    return true;
  }

  /* 和棋叶子：领先方吃亏、落后方可接受 → 领先方会主动绕开和棋线 */
  _drawValue(st) {
    const d = this._quickMaterial(st);
    return d > 20 ? W.DRAW_AHEAD : (d < -20 ? W.DRAW_BEHIND : 0);
  }
  _quickMaterial(st) {
    const me = this.side;
    let d = 0;
    for (const [c, p] of st.cellPiece) {
      if (!p || !st.cellRevealed.get(c)) continue;
      d += (p.side === me ? 1 : -1) * this._hval(p.rank);
    }
    const pool = this._pool(st);
    for (const S of ['R', 'B']) {
      let h = 0;
      for (const rk in pool[S]) h += this._hval(rk) * pool[S][rk];
      d += S === me ? h : -h;
    }
    return d;
  }

  /* ═══════════ 定色期（轻量 expectimax）：REVEAL 是机会节点 ═══════════
   * 全盘混排 ⇒ 每个暗格的身份分布完全相同：P(红) = 池中红子占比，
   * P(红且为司令) = pool.R[司令]/total ⇒ 机会项对「翻哪格」是同一组概率。
   * 「连续同色 → 定色终结 → 终结者的对手先手」的概率也因此对所有翻点相同
   * （定色期只有翻格一种动作，不存在拖延定色的选择），它影响局面价值、
   * 不影响翻点排序 —— 真正区分翻点的是「身份×位置」期望项 + 信息密度启发：
   *   - 我的大子被翻开 = 暴露（铁路沿线/中腹更危险）
   *   - 对方大子被翻开 = 我拿到靶子坐标
   *   - 军旗被翻开 = 大项（对方知道往哪冲 / 我知道对方旗坐标）            */
  _setupChoose(st, acts) {
    const pool = this._pool(st);
    const tot = pool.nR + pool.nB;
    if (!tot) return acts[0];
    const ranked = [];
    for (const a of acts) {
      const c = a.target;
      let ev = this._setupCellHeur(st, c);
      for (const S of ['R', 'B']) {
        for (const rk in pool[S]) {
          ev += (pool[S][rk] / tot) * this._setupIdentityValue(st, c, S, rk);
        }
      }
      ranked.push({ a, base: ev, s: ev + this.rng() * (this.temperature || 4) });
    }
    ranked.sort((x, y) => y.s - x.s);
    this.lastChoice = this._explainSetup(st, ranked);   // 蓝方定色期理由
    return ranked[0].a;
  }
  /* 注：定色期 hiddenPool 每次现算（定色动作后状态即变，不缓存） */

  /* 定色期决策理由：为什么翻这一格 */
  _explainSetup(st, ranked) {
    const top = ranked[0];
    const [x, y] = unK(top.a.target);
    const byBase = [...ranked].sort((p, q2) => q2.base - p.base);
    const others = byBase.filter(r => r.a !== top.a).slice(0, 3)
      .map(r => { const [ax, ay] = unK(r.a.target); return { desc: '翻(' + ax + ',' + ay + ')', gap: Math.round(top.base - r.base) }; });
    const parts = [];
    let info = 0;
    for (const nb of st.board.roads.get(top.a.target)) { if (st.cellPiece.get(nb)) info += 4; if (isCamp(st.board, nb)) info += 4; }
    if (isRail(st.board, top.a.target)) info += 3;
    if (info >= 8) parts.push('邻域信息密度高');
    if (Math.abs(x - 2) + Math.abs(y - 5.5) < 3) parts.push('位于中腹');
    parts.push('按红/蓝翻出概率与暴露风险取期望最优');
    return {
      phase: 'SETUP', side: this.side, depth: 1,
      desc: '翻(' + x + ',' + y + ')', label: '探色翻格', detail: parts.join('，'),
      margin: others.length ? others[0].gap : null,
      alts: others, jitter: Math.round(this.temperature || 4),
    };
  }

  /* 某格翻出 (S, rk) 对我方的价值（机会节点的叶子项）。
   *   c=null 表示位置无关（对局期翻格 EV 复用：位置风险已由 info 项计） */
  _setupIdentityValue(st, c, S, rk) {
    const mine = S === this.side;
    if (rk === FLAG) {
      /* ── 🐞 10-26 第十一轮：这里原本是个**符号 bug**，而且藏了 11 轮没人发现 ──
       *   旧代码：`mine ? -W.SETUP_MY_FLAG : W.SETUP_OPP_FLAG`
       *   而 `SETUP_MY_FLAG: -520` 的注释写着"翻出我方军旗：对方拿到旗坐标"——
       *   常数**本身已经带着负号**，再取一次负 ⇒ 翻出我方军旗被算成 **+520**（天大的好事）。
       *   同一函数里地雷那行 `(mine ? -1 : 1) * SETUP_MINE_INFO`、以及 evaluate 里
       *   `myFlag ⇒ s -= EVAL_FLAG_KNOWN` 都是同一约定：「己方目标暴露 = 负」，
       *   所以这里就是漏改的一处不一致（典型的复制粘贴手滑）。
       *   后果：`_revealEV` 把"这格可能翻出我方军旗"当成正资产，
       *   翻格 EV 被系统性抬高 2×520/tot —— 开局约 +21 分，残局池缩小时上百。
       *   EV 对每格又是同一个常数 ⇒ 它不改"翻哪格"，只改"翻 vs 走"的取舍
       *   ⇒ 症状正是用户第七轮那条棋感⑦「太爱翻子」。
       *   `FIX_MY_FLAG_SIGN=0` 保留旧行为以便 A/B 复算这个 bug 到底值多少胜率。 */
      return W.FIX_MY_FLAG_SIGN
        ? (mine ? W.SETUP_MY_FLAG : W.SETUP_OPP_FLAG)
        : (mine ? -W.SETUP_MY_FLAG : W.SETUP_OPP_FLAG);
    }
    if (rk === MINE) return (mine ? -1 : 1) * W.SETUP_MINE_INFO;
    const v = MOVE_ORDER_VALUE[rk] || 0;
    if (mine) {
      let ex = W.SETUP_EXPOSE_K * v;               // 我的大子被翻开 = 暴露给炸弹/大子
      if (c && isRail(st.board, c)) ex *= 1.25;    // 铁路沿线机动暴露更危险
      if (c) {
        const [x, y] = unK(c);
        ex *= 1.2 - 0.07 * Math.abs(x - 2) - 0.02 * Math.abs(y - 5.5);   // 中腹暴露 > 角落
      } else {
        ex *= 1.0;                                 // 位置无关：平均暴露
      }
      return -ex;
    }
    return W.SETUP_TARGET_K * Math.sqrt(v);       // 对方大子被翻开 = 我拿到靶子坐标
  }

  /* 信息密度启发（用户技巧一：定色阶段）：
   *   - 前两手不翻角：角点孤立无援，翻出大子也走不快
   *   - 优先中营上方/侧翼：中腹营口是开局主动权
   *   - 邻格已有翻明子：一翻带出一片区域信息
   *   - 上手翻出小子 → 翻相邻点追同色；翻出异色 → 拉开距离翻，
   *     避免同一区域暗子密集被对方针对性围剿            */
  _setupCellHeur(st, c) {
    const [x, y] = unK(c);
    let s = W.SETUP_CENTER - (Math.abs(x - 2) + Math.abs(y - 5.5)) * 5;
    // 角点罚
    if ((x === 0 || x === 4) && (y === 0 || y === 11)) s -= W.SETUP_CORNER_PEN;
    for (const nb of st.board.roads.get(c)) {
      if (isCamp(st.board, nb)) {
        const [nx, ny] = unK(nb);
        s += (nx === 2 && (ny === 3 || ny === 8)) ? W.SETUP_MIDCAMP_BONUS : 10;  // 中营上方/侧翼加倍
      }
    }
    // 信息密度：邻格已有翻明子
    let nbRev = 0;
    for (const nb of st.board.roads.get(c)) if (st.cellRevealed.get(nb)) nbRev++;
    s += nbRev * W.SETUP_INFO_K;
    // 与上一手翻点的距离策略
    if (st.peekLog.length) {
      const lp = st.peekLog[st.peekLog.length - 1][0];
      const [lx, ly] = unK(lp);
      const d = Math.abs(x - lx) + Math.abs(y - ly);
      const lastPiece = st.peekLog[st.peekLog.length - 1];
      const lastIsSmall = ['工兵', '排长'].includes(lastPiece[2]);
      if (lastIsSmall && d <= 2) s += W.SETUP_NEAR_K;        // 上手小子 → 翻相邻追同色
      else if (!lastIsSmall && d >= 4) s += W.SETUP_SPREAD_K; // 上手异色/大子 → 拉开距离
      if (d >= 4 && nbRev === 0) s += 0;                      // （保持结构清晰）
    }
    return s;
  }

  /* ═══════════ 逐步理由（可解释性）：把 α-β 根搜索的结果翻成人话 ═══════════ */

  /* 动作文字：翻(2,5) / 司令(1,3)→(1,8) */
  _actionDesc(st, a) {
    if (a.kind === 'reveal') { const [x, y] = unK(a.target); return '翻(' + x + ',' + y + ')'; }
    const atk = st.cellPiece.get(a.src);
    const [sx, sy] = unK(a.src), [dx, dy] = unK(a.dst);
    const nm = atk ? SHORT[atk.rank] : '子';
    return nm + '(' + sx + ',' + sy + ')→(' + dx + ',' + dy + ')';
  }

  /* ── 35 轮：教练型输出 —— 阶段判定 + 棋理归类（人类可学习模仿）──────────
   *   只读公开信息（暗子身份绝不读：dfn 未翻只按「暗子」说话）。
   *   棋理名与权重注释里的条目一一对应，玩家照着学的抓手。 */
  _gamePhase(st) {
    let dark = 0;
    for (const [c, p] of st.cellPiece) if (p && !st.cellRevealed.get(c)) dark++;
    if (dark >= 36) return '开局';          // 大半编制未翻：定色/抢营/信息期
    if (dark >= W.AB_DEPTH_DARK) return '中局'; // 与搜索深度阈值同口径
    return '残局';
  }

  explainAction(st, side, a) {
    const phase = this._gamePhase(st);
    const ps = [];
    if (a.kind === 'reveal') {
      ps.push('翻子定色 · 拿信息');
      if (W.REVEAL_BIG_EXPOSED_PEN && this._exposedBigAdjacent(st, a.target, side)) {
        ps.push('避开大子旁翻棋（防暗炸弹）');
      }
      return { phase, principles: ps };
    }
    const atk = st.cellPiece.get(a.src);
    const dfn = st.cellPiece.get(a.dst);
    if (dfn && dfn.side !== side && st.cellRevealed.get(a.dst)) {
      const bombTrade = isBomb(atk) && !isMine(dfn) && !isFlag(dfn);
      const survives = combat(atk, dfn) === 'A';
      const risk = (!bombTrade && survives) ? this._recaptureRisk(st, a.dst, side, atk) : 0;
      if (isMine(dfn) && isEngineer(atk)) ps.push('工兵排雷（雷必须工兵挖）');
      else if (isMine(dfn) && isBomb(atk)) ps.push('炸雷推进旗门（无工兵/旗门将开时才对）');
      else if (bombTrade && matval(dfn) >= 700) ps.push('炸弹只换 ≥军长（司令/军长）');
      else if (isBomb(dfn) && !isBomb(atk) && !isEngineer(atk) && matval(atk) < matval(dfn)) ps.push('小子拆弹（净赚子力+拔威胁）');
      else if (isEngineer(dfn) && matval(atk) <= W.ROOT_ENG_TRADE_MAX_VAL) ps.push('小子换工兵（排雷钥匙最值钱）');
      else if (survives && risk === 0) ps.push(matval(dfn) >= 500
        ? '吃大子 · 安全落袋（对方损失整个子力，能吃就必须吃）'
        : '安全净赚吃子（吃后无敌子一步反吃才落袋）');
      else if (risk > 0) ps.push('吃子已按反吃风险计价（亏损大于收益就放弃）');
      else ps.push('同归于尽交换（按子力账划算才走）');
    } else if (dfn) {
      ps.push('吃暗子（身份未知，按信念池期望计价）');
    } else if (atk) {
      const srcCamp = isCamp(st.board, a.src), dstCamp = isCamp(st.board, a.dst);
      /* 38 轮：威胁圈棋理先讲——避险与躲炸弹压过普通占位话术 */
      const cov38 = this._threatCover(st, side);
      const srcT38 = this._threatenedAt(st, cov38, a.src, atk);
      const dstT38 = !isCamp(st.board, a.dst) && (this._threatenedAt(st, cov38, a.dst, atk)
        || this._slideThreatThrough(st, side, a.src, a.dst, atk));
      if (srcT38 && dstCamp && !st.cellPiece.get(a.dst)) {
        ps.push('受威胁 · 进营避险（行营里吃不着，炸弹/大子围过来先保命）');
      } else if (!srcT38 && dstCamp && !st.cellPiece.get(a.dst)
                 && matval(atk) >= 700 && this._bombRisk(st, side).visible > 0) {
        ps.push('明炸弹压境 · 大子抢先入营（炸弹还没滑到也先进营）');
      } else if (isEngineer(atk) && dstCamp && !srcCamp && !st.cellPiece.get(a.dst)
                 && this._recaptureRisk(st, a.src, side, atk) > 0) {
        ps.push('保住排雷钥匙 · 工兵抢进空营（同级对掉也亏，先保命再扫雷）');
      } else if (srcT38 && !dstT38) {
        ps.push('拉开威胁圈（脱离敌炸弹/大子射程再图后面）');
      } else if (srcT38 && dstT38) {
        ps.push('仍在威胁圈 · 挪了还是被吃（白费一步，不如把步数用在翻子/排雷）');
      } else if (!srcT38 && dstT38) {
        ps.push('把子送进敌威胁圈（已计价，通常不该走）');
      }
      if (dstCamp && !srcCamp) {
        const altY = this._campYieldAlt(st, a.src, a.dst, side, atk);
        if (this._isCenterCamp(a.dst)) {
          const urg = this._campContested(st, a.dst, side);
          ps.push(urg ? '抢中营（对方一步可达，迟一步就没）' : '占中营（全场控制力最强）');
        } else ps.push('抢行营（保底 4 个营 + 安全落脚点）');
        if (altY) ps.push('营位让贤（把' + altY.camp + '留给' + SHORT[altY.big.rank] + '进营，别堵死更值钱子的营位）');
      } else if (srcCamp && dstCamp) {
        if (this._campHandoff(st, a.src, side, atk)) ps.push('让营给大子（小让大，营没丢）');
        else if (this._campBlockCount(st, a.dst, side) > 0) ps.push('堵营阻进（剥夺对方落脚点）');
        else ps.push('营间换位');
      } else {
        const hunt = isBomb(atk) ? this._bombHuntBonus(st, a.src, a.dst, side) : 0;
        const hap = this._huntApproach(st, a.src, a.dst, atk, side);
        const trapNext = W.ROOT_TRAP_NEXT_K ? this._trapNextLoot(st, side, a, atk) : 0;
        if (trapNext > 0) ps.push('封死必吃（把逃不掉的敌子退路封死，下一步吃掉它）');
        else if (hunt > 0) ps.push('炸弹逼近敌大子（留作威慑，不轻炸）');
        else if (hap > 0) ps.push('逼近下一步吃得掉的目标');
        else if (isEngineer(atk) && this._nearEnemyMine(st, a.dst, side)) ps.push('工兵占雷旁黄金位');
        else if (isEngineer(atk) && !this._nearEnemyMine(st, a.src, side)
                 && (this._bombRisk(st, side).visible > 0 || this._enemyBigThreat(st, side))) {
          const ec = [...st.board.campCells].filter(c => !st.cellPiece.get(c));
          const h = ec.length ? this._bfsFromIdxMulti(st, ec, true) : null;
          const d0 = h ? this._bfsGet(h, a.src) : undefined;
          const d1 = h ? this._bfsGet(h, a.dst) : undefined;
          ps.push(d0 !== undefined && d1 !== undefined && d1 < d0
            ? '工兵暴露 · 向行营靠拢（一步入不了营也要缩距离）'
            : '工兵调度（保住唯一排雷钥匙）');
        }
        else if (this._isCenterCamp(a.src)) ps.push('从中营策应（不动则守最值钱的营）');
        else ps.push('占位机动（不白走）');
      }
      if (!isCamp(st.board, a.dst) && this._recaptureRisk(st, a.dst, side, atk) > 0) {
        ps.push('落点有被吃风险（已计价）');
      }
      if (W.ROOT_DELAYED_LOOT_K < 1 && (!dfn || dfn.side === side)
          && this._hasTrappedTarget(st, side)) {
        ps.push('可延后吃子（目标已封死跑不掉，下一步吃来得及，先保工兵/抢要点）');
      }
    }
    if (W.FEAT_SHOW) {
      const F = this._actionFeatures(st, side, a, { hunger: 0, probe: 0, march: null });
      const top = Object.keys(W.FEAT)
        .map(k => ({ k, v: (W.FEAT[k] || 0) * (F[k] || 0) }))
        .filter(x => Math.abs(x.v) > 0.5)
        .sort((x, y) => Math.abs(y.v) - Math.abs(x.v)).slice(0, 3);
      if (top.length) {
        ps.push('特征贡献（分）：' + top.map(x =>
          FEAT_CN[x.k] + (x.v > 0 ? '+' : '') + (x.v * 100).toFixed(0)).join(' / '));
      }
    }
    return { phase, principles: ps };
  }

  /* 动作战术标签 + 一句话理由（判断"这步在干什么"） */
  _actionTag(st, a, view) {
    const side = view || this.side;   // 18 轮：预测对手回应时需按对手视角打标签
    if (a.kind === 'reveal') {
      if (W.REVEAL_BIG_EXPOSED_PEN) {
        const br = this._bombRisk(st, side);
        if (br.hidden > 0 && this._exposedBigAdjacent(st, a.target, side)) {
          return { label: '大子旁慎翻',
            detail: '敌暗炸弹仍有 ' + br.hidden + ' 枚未翻，且此格贴着未入营的司令/军长，翻出炸弹即被反炸' +
              (br.pBomb >= 0.1 ? '（暗格是敌炸弹约 ' + Math.round(br.pBomb * 100) + '%）' : '') };
        }
      }
      return this._scoreReveal(st, a.target, side) >= W.REVEAL_MIN
        ? { label: '探信息', detail: '翻开信息量高的格（近邻有子·营口·铁路）' }
        : { label: '翻格', detail: '翻开一张暗子，探明其身份' };
    }
    const atk = st.cellPiece.get(a.src);
    const tgt = st.cellPiece.get(a.dst);
    const rev = st.cellRevealed.get(a.dst);
    if (atk && this._isCenterCamp(a.src) && !this._isCenterCamp(a.dst)
        && !this._centerExitAllowed(st, a, atk, (tgt && tgt.side !== side && rev) ? tgt : null, side)) {
      return { label: '弃中营',
        detail: '离开控制力最强的中营且无挪炸弹炸大子/吃工兵/小子碰炸弹/安全净赚等合算目的，对方下一步即可抢进' };
    }
    if (tgt && tgt.side !== side && rev) {
      if (isFlag(tgt)) return { label: '扛旗', detail: '对方 3 雷已清，直接扛旗取胜' };
      if (isMine(tgt)) return isBomb(atk)
        ? { label: '炸雷', detail: '炸弹与地雷同归于尽，推进旗门' }
        : { label: '排雷', detail: '工兵挖掉一颗地雷，推进旗门' };
      if (isBomb(atk) || isBomb(tgt)) {
        // 10-28：主动拿子碰掉敌方炸弹是拆威胁（评分已加 BOMB_KILL_BONUS），标签如实说
        if (isBomb(tgt) && !isBomb(atk)) return { label: '拆炸弹', detail: '用「' + SHORT[atk.rank] + '」换掉炸弹，拆除全场最大威胁' };
        if (isBomb(atk) && !isBomb(tgt) && matval(tgt) < 500) {
          return { label: '炸弹误用',
            detail: '炸弹是唯一能换司令/军长的战略子，不该拿去换「' + SHORT[tgt.rank] + '」' +
              (isCamp(st.board, a.src) ? '，更不该从安全的行营里出来' : '') };
        }
        return { label: '换子', detail: '「' + SHORT[atk.rank] + '」与「' + SHORT[tgt.rank] + '」同归于尽' };
      }
      const av = mval(atk), dv = mval(tgt);
      if (av > dv) return { label: '吃子', detail: '吃掉对方「' + SHORT[tgt.rank] + '」，净赚 +' + (av - dv) };
      return { label: '拼子', detail: '与同级「' + SHORT[tgt.rank] + '」相拼，消耗对方子力' };
    }
    if (isCamp(st.board, a.dst)) {
      if (!isCamp(st.board, a.src)) {
        // 12-29：从营外占住敌明子一步可进的营 = 抢营阻进
        const blk = this._campBlockCount(st, a.dst, side);
        if (blk > 0) {
          return this._isCriticalCampBlock(st, a.dst, side, a.src)
            ? { label: '关键堵营', detail: '占住对方明子唯一的进营口，永久阻断其进营（营是稀缺资源）' }
            : { label: '抢营阻进', detail: '占住行营并堵住对方明子进营通道（营是稀缺资源）' };
        }
      } else {
        // 营→营：若目标是关键堵营且让出的旧营下一手无人能进（中营也不会丢），
        //   就是有明确战术目的的换位，不再贴「弃中营/转营」。
        const blk2 = this._campBlockCount(st, a.dst, side);
        if (blk2 > 0 && this._isCriticalCampBlock(st, a.dst, side, a.src)) {
          return { label: '关键堵营', detail: '占住对方明子唯一的进营口，且让出的旧营下一手无人能进（不丢营）' };
        }
        if (this._isCampUpgrade(st, a, side)) {
          const cs = this._campStrategic(st, a.dst, side);
          const hand = this._campHandoff(st, a.src, side, atk);
          const why = (cs.flag ? '占据敌旗旁的行营（扛旗桥头堡）' : '')
            + (cs.mine ? (cs.flag ? '、' : '') + '封住敌雷旁的行营（阻断扫雷绕路）' : '')
            + (hand ? (cs.val ? '，并' : '') + '把旧营让给旁边更大的己方明子' : '');
          return { label: '抢营升级', detail: why };
        }
        const [scx2, scy2] = unK(a.src), [dcx2, dcy2] = unK(a.dst);
        const midSrc2 = scx2 === 2 && (scy2 === 3 || scy2 === 8);
        const midDst2 = dcx2 === 2 && (dcy2 === 3 || dcy2 === 8);
        // 让出的旧营下一手会被敌明子踏进（或本来就是中营）→ 纯弃营，不是抢营
        if (midSrc2 && !midDst2) return { label: '弃中营', detail: '离开价值最高的中营去普通营，一般不划算' };
        if (blk2 > 0) return { label: '抢营阻进', detail: '占住行营并堵住对方明子进营通道（营是稀缺资源）' };
        return { label: '转营', detail: '营间互跳，浪费步数' };
      }
      const cs3 = this._campStrategic(st, a.dst, side);
      if (cs3.flag) return { label: '占旗侧营', detail: '占据敌方军旗旁的行营，建立扛旗桥头堡（明子不可被吃）' };
      if (cs3.mine) return { label: '占雷侧营', detail: '占据敌方地雷旁的行营，封锁扫雷与绕行路线（明子不可被吃）' };
      const [dcx3, dcy3] = unK(a.dst);
      if (dcx3 === 2 && (dcy3 === 3 || dcy3 === 8)) return { label: '占中营', detail: '进入价值最高的中营，明子不可被吃（防御要点）' };
      const altY = this._campYieldAlt(st, a.src, a.dst, side, atk);
      return { label: '占营', detail: '进入行营，明子不可被吃（防御要点）'
        + (altY ? '；营位让贤：把' + altY.camp + '留给' + SHORT[altY.big.rank] + '进营' : '') };
    }
    if (isCamp(st.board, a.src) && !isCamp(st.board, a.dst) && this._campUpgradeStep(st, a, atk, side) > 0) {
      const hand = this._campHandoff(st, a.src, side, atk);
      return { label: '让营抢营', detail: (hand ? '腾出旧营给更大的己方明子接手，并' : '') +
        '向敌方雷/旗旁的行营推进' + (hand ? '（旧营已有大子可接手）' : '（让出旧营腾挪）') };
    }
    if (isEngineer(atk) && this._approachBonus(st, a.src, a.dst, side) > 0) return { label: '推进排雷', detail: '工兵逼近已翻明的敌雷，准备排雷' };
    /* 46 轮：一步封死敌子退路、下一步必吃（团长(3,1)→(4,1) 封死红工兵(4,2)） */
    if (!tgt && atk && W.ROOT_TRAP_NEXT_K && this._trapNextLoot(st, side, a, atk) > 0) {
      return { label: '封死必吃', detail: '封死对方逃不掉的子（无路可退），下一步吃掉它' };
    }
    /* 46 轮修：_flagApproach 返回 −距离×K×gate（越近越大：−5 > −10），旧版写 fb < fa
     *   把「走远」当成「逼近军旗」贴标签（用户截图里连长(1,1)→(0,1) 离敌旗更远却标
     *   逼近军旗）。正确条件是落点更近（fb > fa）。 */
    const fa = this._flagApproach(st, a.src, side), fb = this._flagApproach(st, a.dst, side);
    if (fa < 0 && fb > fa) return { label: '逼近军旗', detail: '缩短与对方军旗的距离（扛旗路径）' };
    if (W.ROOT_MARSHAL_SORTIE && atk && st.cellRevealed.get(a.src) && matval(atk) >= 700
        && this._marshalSortie(st, a, side)) {
      const br = this._bombRisk(st, side);
      if (br.hidden === 0) {
        return { label: SHORT[atk.rank] + '出击',
          detail: '敌方暗炸弹已清零（' + (br.wiped ? '炸弹全灭，无反炸威胁' : '明炸弹位置已明，可规避') +
            '），' + SHORT[atk.rank] + '主动压迫，不再窝在营里' };
      }
    }
    if (mval(atk) >= 10) return { label: '藏子', detail: '移动大子避开危险线路' };
    /* ⚠ 16 轮：用户反馈「所谓改善子力结构不知道有什么意义」——兜底不再写空话，
     *   按可解释的几何事实说清这步在干嘛（工兵调度 / 上铁路 / 靠近或拉开敌明子）。 */
    if (isEngineer(atk)) return { label: '工兵调度', detail: '调工兵绕行，寻找排雷或封堵路线' };
    if (isBomb(atk)) return { label: '炸弹机动', detail: '移动炸弹寻找更大目标（炸弹可换掉任何明子）' };
    if (isRail(st.board, a.dst) && !isRail(st.board, a.src)) return { label: '上铁路', detail: '占据铁路线，下回合可沿直线快速机动' };
    const nb = this._nearestEnemyRevealedDist(st, a.src, side);
    const na = this._nearestEnemyRevealedDist(st, a.dst, side);
    if (nb < 99) {
      if (na < nb) return { label: '靠近压迫', detail: '向最近的敌方明子靠近（' + nb + '→' + na + ' 格）' };
      if (na > nb) return { label: '拉开距离', detail: '远离敌方明子（' + nb + '→' + na + ' 格）' };
    }
    return { label: '机动', detail: '调整位置，等待战机' };
  }

  /* pos 到最近「敌方已翻明可动子」的曼哈顿距离（无则 99）—— 逐移动解释用 */
  _nearestEnemyRevealedDist(st, pos, side) {
    const [px, py] = unK(pos);
    let d = 99;
    for (const [c, q] of st.cellPiece) {
      if (!q || q.side === side || !st.cellRevealed.get(c) || !isMovable(q)) continue;
      const [qx, qy] = unK(c);
      const t = Math.abs(px - qx) + Math.abs(py - qy);
      if (t < d) d = t;
    }
    return d;
  }

  /* ── 对手最强回应预测（01-01 第 18 轮 · "推理/预测"）──────────────────
   *   给定「我刚走完」的局面 st（轮到 opp），预测对手下一手最可能/最赚的着法。
   *   口径：_scoreRaw 的动作分（纯公开信息：已翻明子 + 信念池期望）；吃子/扛旗原价，
   *   其余动作（走子/翻子）折半 —— 对手的「明显回应」通常是吃子。
   *   返回 { desc, label, gain }；无着法或已终局 → null。只用于解释面板，不改决策。 */
  /* 只找「对手一步能吃我方已翻明子」的动作里收益最高者（>0 才算威胁）。
   *   19 轮：预测→决策只关心这一项，单独拆出以省掉「遍历全部动作打分」的开销。 */
  _forecastCap(st) {
    if (!st || st.winner || st.draw) return null;
    const opp = st.currentSide;
    const acts = legalActions(st, opp);
    let best = null, bestV = -Infinity;
    for (const a of acts) {
      if (a.kind !== 'move') continue;
      const q = st.cellPiece.get(a.dst);
      if (!q || q.side === opp || !st.cellRevealed.get(a.dst)) continue;
      const v = this._scoreRaw(st, a, opp);
      if (v > bestV) { bestV = v; best = a; }
    }
    if (!best || bestV <= 0) return null;
    const tag = this._actionTag(st, best, opp);
    return { desc: this._actionDesc(st, best), label: tag.label, gain: Math.round(bestV),
             cap: true, a: best, gainRaw: bestV };
  }

  _forecastReply(st) {
    if (!st || st.winner || st.draw) return null;
    const opp = st.currentSide;
    /* 先分「吃子」与「其他」：吃子按收益分选最高（>0 才算威胁），
     *   没有吃子才退而求其次选对手 _scoreRaw 最高的动作（走子/翻子）。 */
    const cap = this._forecastCap(st);
    const acts = legalActions(st, opp);
    let bestAny = null, anyV = -Infinity;
    for (const a of acts) {
      if (a.kind === 'move') {
        const q = st.cellPiece.get(a.dst);
        if (q && q.side !== opp && st.cellRevealed.get(a.dst)) continue;   // 吃子已由 _forecastCap 处理
      }
      const v = this._scoreRaw(st, a, opp);
      if (v > anyV) { anyV = v; bestAny = a; }
    }
    if (cap) return { desc: cap.desc, label: cap.label, gain: cap.gain, cap: true };
    if (!bestAny) return null;
    const tag = this._actionTag(st, bestAny, opp);
    return { desc: this._actionDesc(st, bestAny), label: tag.label, gain: Math.round(anyV), cap: false };
  }

  /* ── 19 轮：预测 → 决策 ─────────────────────────────────────────────────
   *   给定根候选 a：先模拟到落子后的局面（_simulate），预测对手一步最赚的吃子回应
   *   （_forecastCap）；若对手能吃到我方一枚已翻明子（收益 > 0），按被吃子的真实子力
   *   （_hval，evaluate 量纲）折算扣分：pen = min(CAP, _hval(victim) × K)。
   *   只读公开信息（对方只能吃到我方**已翻明**子，身份都是公开的）。
   *   缓存：一次 choose 内按动作 key 复用（各深度层同一候选只算一次）。 */
  _predictPenalty(st, side, a) {
    const key = this._actKey(a);
    const cache = this._predCache || (this._predCache = new Map());
    if (cache.has(key)) return cache.get(key);
    let pen = 0;
    const st2 = this._simulate(st, side, a);
    if (st2 && !st2.winner && !st2.draw) {
      const cp = this._forecastCap(st2);
      if (cp && cp.a) {
        const victim = st2.cellPiece.get(cp.a.dst);
        if (victim) {
          /* 对手是赢下这一手才值得扣：损失按「我方子力 − 对方攻子」计价（打平/亏本交换不罚） */
          const out = combat(victim, st2.cellPiece.get(cp.a.src));
          const loss = out === 'A' ? 0 : Math.max(0, this._hval(victim.rank)
            - (out === 'X' ? this._hval(st2.cellPiece.get(cp.a.src).rank) : 0));
          pen = Math.min(W.ROOT_PREDICT_PEN_CAP || 1e9, loss * W.ROOT_PREDICT_PEN_K);
        }
      }
    }
    cache.set(key, pen);
    return pen;
  }

  /* 对局期决策理由：所选动作 + 战术标签 + 领先次优多少 + 备选 */
  _explainPlay(st, ranked, depth) {
    const top = ranked[0];
    const tag = this._actionTag(st, top.a);
    const byBase = [...ranked].sort((p, q2) => q2.base - p.base);
    const others = byBase.filter(r => r.a !== top.a).slice(0, 3).map(r => ({
      desc: this._actionDesc(st, r.a),
      label: this._actionTag(st, r.a).label,
      gap: Math.round(top.base - r.base),           // 所选 − 备选（base 分差）
    }));
    return {
      phase: 'PLAY', side: this.side, depth,
      desc: this._actionDesc(st, top.a),
      label: tag.label, detail: tag.detail,
      margin: others.length ? others[0].gap : null,
      alts: others, jitter: Math.round(this.temperature || 0),
      predict: null,        // 对手最强回应（choose 末尾用 _forecastReply 填充）
    };
  }

  /* 视角归一化（10-16 P0 修复 —— 与 Python tl_ai.py 同源 bug）：
   *    α-β 递归到**对手节点**时 st.currentSide 是对手，而 _scoreRaw 下面的朝向类子项
   *    （_flagApproach / _enemyMines / _approachBonus / _mineDefense / _revealEV）
   *    过去一律读 this.side。结果是：给对手排序时，评分在鼓励「对手的棋靠近对手自己的旗」
   *    ——方向完全反了，而且搜索越深误差放大越厉害。
   *    约定：所有朝向判断必须走这里，view 显式传入；缺省才回落到 st.currentSide。 */
  _vw(st, view) { return view || st.currentSide; }

  _score(st, a, view) {
    let base = this._scoreRaw(st, a, view);
    if (this.temperature) base += this.rng() * this.temperature;
    return base;
  }

  _scoreRaw(st, a, view) {
    const side = this._vw(st, view);
    if (a.kind === 'reveal') return this._scoreReveal(st, a.target, side);
    const atk = st.cellPiece.get(a.src);
    if (!atk) return -1e9;
    const dfn = st.cellPiece.get(a.dst);
    const revDst = st.cellRevealed.get(a.dst);

    let s;
    if (!dfn) s = this._scorePlainMove(st, a, side);         // 空格（明/暗）都是普通移动
    // 未翻开的棋子不可碰：必须先于扛旗判定，防止给「打暗旗」这个非法动作打 +1e6
    else if (!revDst) s = W.EAT_LOSE_PENALTY;
    else if (isFlag(dfn) && dfn.side !== side) {
      const cleared = side === 'R' ? st.blueMinesCleared : st.redMinesCleared;
      s = cleared === 3 ? W.FLAG_CAPTURE : -1e6;
    } else s = this._scoreCombat(st, atk, dfn, side, a.src, a.dst);
    // 工兵进明炸弹射程：复用合法走法口径（公路 1 格 + 铁路直进），行营免疫
    if (W.ENG_BOMB_DANGER && a.kind === 'move' && atk && isEngineer(atk)
        && !isCamp(st.board, a.dst) && this._bombReachHas(st, a.dst, side)) {
      s -= W.ENG_BOMB_DANGER;
    }
    return s;
  }

  /* 敌方「已翻明」炸弹下一手能否打到 cell（纯公开信息，不读暗子） */
  _bombReachHas(st, cell, view) {
    const opp = this._vw(st, view) === 'R' ? 'B' : 'R';
    for (const [c, p] of st.cellPiece) {
      if (!p || p.side !== opp || !isBomb(p) || !st.cellRevealed.get(c)) continue;
      if (c === cell) continue;     // 吃炸弹本体属主动拆弹，非「落进射程」
      const tmp = [];
      movesFrom(st, opp, c, p, tmp);
      for (const m of tmp) if (m.dst === cell) return true;
    }
    return false;
  }

  /* 21 轮：翻子目标是否贴着己方「未入营」的已明司令/军长（≥700）。
   *   营内明子不可被吃，故已入营大子无此风险；只读公开信息，换边严格对称。 */
  _exposedBigAdjacent(st, pos, view) {
    for (const nb of st.board.roads.get(pos) || []) {
      const q = st.cellPiece.get(nb);
      if (q && q.side === view && st.cellRevealed.get(nb) && isMovable(q)
          && matval(q) >= 700 && !isCamp(st.board, nb)) return true;
    }
    return false;
  }

  /* 21 轮：敌方炸弹公开状态 + 「任一暗格是敌炸弹」的概率（纯公开推导）。
   *   复用 this._pool(st) 单槽缓存；hidden=0 即「对方炸弹已全部翻出」。 */
  _bombRisk(st, view) {
    const opp = view === 'R' ? 'B' : 'R';
    const pool = this._pool(st);
    const bs = bombStatus(st, opp, pool);
    return {
      hidden: bs.hidden, visible: bs.visible, wiped: bs.wiped,
      pBomb: bs.hidden / ((pool.nR + pool.nB) || 1),
    };
  }

  /* 21 轮：已明司令/军长在「敌无暗炸弹」时的主动出击判定（吃明子 / 逼近敌明子）。 */
  _marshalSortie(st, a, side) {
    const atk = st.cellPiece.get(a.src);
    if (!atk || !st.cellRevealed.get(a.src) || !isMovable(atk) || matval(atk) < 700) return false;
    /* 39 轮：敌明炸弹仍在场上 ⇒ 不给「无炸弹压迫」出击分（用户第 26 步：
     *   红司令+两枚明炸弹在附近，军长横移拿 ROOT_MARSHAL_SORTIE=22 是无意义白走）。
     *   21 轮「敌炸弹全灭后主动出击」不受影响（visible=0 照旧给分）。 */
    if (this._bombRisk(st, side).visible > 0) return false;
    const tgt = st.cellPiece.get(a.dst);
    if (tgt && (isMine(tgt) || isFlag(tgt))) return false;
    if (tgt && tgt.side !== side && st.cellRevealed.get(a.dst)) return true;
    /* 33 轮用户纠错（「司令是该出击，但移动这一步没意义」）：逼近要形成实际压迫——
     *   新位置必须已进入对最近敌明子的短程压迫圈，否则只是从营里挪半步的白走 */
    const na = this._nearestEnemyRevealedDist(st, a.dst, side);
    return na < this._nearestEnemyRevealedDist(st, a.src, side) && na <= 3;
  }

  /* 目标营的「战略价值」：紧邻已翻明敌旗 / 敌雷（纯公开信息，换边对称）。
   *   旗门前的营是扛旗桥头堡；雷旁的营封住敌工兵绕路和正面推进（最多计 2 颗）。 */
  _campStrategic(st, campKey, view) {
    if (!isCamp(st.board, campKey)) return { flag: 0, mine: 0, val: 0 };
    const opp = view === 'R' ? 'B' : 'R';
    let flag = 0, mine = 0;
    for (const nb of st.board.roads.get(campKey) || []) {
      const q = st.cellPiece.get(nb);
      if (!q || q.side !== opp || !st.cellRevealed.get(nb)) continue;
      if (isFlag(q)) flag++;
      else if (isMine(q)) mine++;
    }
    mine = Math.min(mine, 2);
    return { flag, mine, val: flag * W.ROOT_CAMP_FLAG_BIAS + mine * W.ROOT_CAMP_MINE_BIAS };
  }

  /* 旧营下一手会被敌明子踏进（28 轮：无接手时弃营 = 白送给对方蹲）。
   *   只读已翻明敌子 = 纯公开信息，换边对称。 */
  _campLeaveUnsafe(st, srcKey, view) {
    const opp = view === 'R' ? 'B' : 'R';
    for (const nb of st.board.roads.get(srcKey) || []) {
      const q = st.cellPiece.get(nb);
      if (q && q.side === opp && isMovable(q) && st.cellRevealed.get(nb)) return true;
    }
    return false;
  }
  /* 33 轮：营保有底线 —— 只数「已明己方子」占据的行营（暗子身份非公开，绝不读真身） */
  _campHoldCount(st, side) {
    let n = 0;
    for (const c of st.board.campCells) {
      const q = st.cellPiece.get(c);
      if (q && q.side === side && st.cellRevealed.get(c)) n++;
    }
    return n;
  }
  /* 旧营空出后敌子可占：明敌子必占；暗格敌我未知 ⇒ 保守按可占算（绝不读暗子真身） */
  _campWillBeStolen(st, srcKey, side) {
    for (const nb of st.board.roads.get(srcKey) || []) {
      const q = st.cellPiece.get(nb);
      if (!q) continue;
      if (!st.cellRevealed.get(nb)) return true;
      if (q.side !== side && isMovable(q)) return true;
    }
    return false;
  }
  /* 敌方已明地雷是否在 cellKey 邻接（工兵黄金位判定，只读公开信息） */
  _nearEnemyMine(st, cellKey, side) {
    const opp = side === 'R' ? 'B' : 'R';
    for (const nb of st.board.roads.get(cellKey) || []) {
      const q = st.cellPiece.get(nb);
      if (q && q.side === opp && isMine(q) && st.cellRevealed.get(nb)) return true;
    }
    return false;
  }

  /* 45 轮：营位让贤判定 —— 空营 campKey 是否是某枚「更大的己方已明可动子」唯一
   *   能进的空营（它不在营里、邻接该营、没有其他相邻空营）。返回该更大子或 null。
   *   只读已翻明己方子，纯公开信息安全；换边对称。 */
  _campYieldTo(st, campKey, side, atk) {
    if (!isCamp(st.board, campKey) || !atk) return null;
    for (const nb of st.board.roads.get(campKey) || []) {
      const q = st.cellPiece.get(nb);
      if (!q || q.side !== side || !st.cellRevealed.get(nb) || !isMovable(q)) continue;
      if (matval(q) <= matval(atk) || isCamp(st.board, nb)) continue;
      let other = false;
      for (const nb2 of st.board.roads.get(nb) || []) {
        if (nb2 === campKey || !isCamp(st.board, nb2)) continue;
        if (!st.cellPiece.get(nb2)) { other = true; break; }
      }
      if (!other) return q;
    }
    return null;
  }

  _campYieldAlt(st, src, dst, side, atk) {
    if (!src || !atk) return null;
    for (const nb of st.board.roads.get(src) || []) {
      if (nb === dst || !isCamp(st.board, nb) || st.cellPiece.get(nb)) continue;
      const big = this._campYieldTo(st, nb, side, atk);
      if (big) return { camp: nb, big };
    }
    return null;
  }

  /* 营→营「让营交接」：旧营旁有更大的己方已翻明可动子可接手，且对手下一手抢不到旧营。
   *   24 轮补漏：我方走完这手就轮到对手；若对手已有明子一步能进旧营，
   *   己方大子根本来不及接手（截图蓝旅长让中营 (2,8)，红连长一步抢进）⇒ 交接不成立。 */
  _campHandoff(st, srcKey, view, atk) {
    if (!isCamp(st.board, srcKey) || !atk || !isMovable(atk)) return false;
    if (this._campLeaveUnsafe(st, srcKey, view)) return false;
    for (const nb of st.board.roads.get(srcKey) || []) {
      const q = st.cellPiece.get(nb);
      if (q && q.side === view && isMovable(q) && st.cellRevealed.get(nb)
          && matval(q) > matval(atk)) {
        /* 33 轮用户纠错（「连长出营让给谁？团长在中营啊」）：接手子已占行营时，
         *   只有旧营比它现位更值才成立——团长坐中营不会降级挪来接手边营；
         *   平级营换营同样无意义。接手子在普通格（本来就等进营）恒成立。 */
        if (isCamp(st.board, nb)
            && this._campStrategic(st, srcKey, view).val <= this._campStrategic(st, nb, view).val) continue;
        return true;
      }
    }
    return false;
  }

  /* 24 轮：离开中营 (2,3)/(2,8) 的合算目的（只读公开信息，换边对称）：
   *   ① 挪炸弹去边营/格，一步可炸敌明司令/军长（≥700），或炸弹直接吃之；
   *   ② 吃掉敌明工兵；
   *   ③ 用小子（<500）碰敌明炸弹；
   *   ④ 安全净赚吃子（combat='A'、无反吃、吃到的子价值 ≥ 攻击子）。
   *   其余离中营一律禁止抢营加分并硬罚，防对手连长一步抢走中营。 */
  _centerExitAllowed(st, a, atk, dfn, side) {
    if (!atk) return false;
    const opp = side === 'R' ? 'B' : 'R';
    if (dfn && dfn.side === opp && st.cellRevealed.get(a.dst)) {
      if (isEngineer(dfn)) return true;                                    // ②
      if (isBomb(atk) && matval(dfn) >= 700) return true;                 // ①
      if (!isBomb(atk) && matval(atk) < 500 && isBomb(dfn)) return true;  // ③
      if (combat(atk, dfn) === 'A'
          && this._recaptureRisk(st, a.dst, side, atk) === 0
          && this._hval(dfn.rank) >= this._hval(atk.rank)) return true;   // ④
      return false;
    }
    if (isBomb(atk)) {                                                    // ① 挪炸弹到能炸大子的格
      for (const nb of st.board.roads.get(a.dst) || []) {
        const q = st.cellPiece.get(nb);
        if (q && q.side === opp && st.cellRevealed.get(nb)
            && isMovable(q) && matval(q) >= 700) return true;
      }
    }
    // ⑤ 关键堵营：目标营是敌明大子唯一进营口，且让出的中营下一手无人能进 ⇒ 实际不丢中营
    if (!dfn && this._isCriticalCampBlock(st, a.dst, side, a.src)) return true;
    return false;
  }

  /* 中营 (2,3)/(2,8)：全场控制力最强的两个营，弃中营要按静态值扣回 */
  _isCenterCamp(key) {
    const [x, y] = unK(key);
    return x === 2 && (y === 3 || y === 8);
  }

  /* 从行营出发的「营位交接第一步」：让出的旧营有更大己方明子可接手，或本步
   *   沿公路靠近了「雷/旗旁空营」（如截图 旅长(3,2)→(2,2) 准备占旗侧营 (1,2)，
   *   同时把 (3,2) 让给师长(4,2)）。只读公开信息，换边对称。 */
  _campUpgradeStep(st, a, atk, view) {
    if (!atk || !isCamp(st.board, a.src)) return 0;
    const hand = this._campHandoff(st, a.src, view, atk);
    const camps = [];
    for (const [c, q] of st.cellPiece) {
      if (q || !isCamp(st.board, c) || c === a.src) continue;
      if (this._campStrategic(st, c, view).val > 0) camps.push(c);
    }
    let march = false;
    /* 27 轮用户反馈：司令（matval≥900）坐行营是最安全位，「向雷/旗旁营推进一步」
     *   对它毫无意义——只有小于司令的子才参与「营位升级第一步」的行军加分。 */
    if (camps.length && matval(atk) < W.ROOT_UPGRADE_MARCH_MAX_VAL) {
      const h = this._bfsFromIdxMulti(st, camps, true);
      const d0 = this._bfsGet(h, a.src), d1 = this._bfsGet(h, a.dst);
      /* 28 轮用户棋感：旗远暗子多时「向旗旁营推进一步」是空话——
       *   行军只在已贴近战略营（≤4 步收尾）或残局迷雾散开（暗子 ≤12）时才算数。
       * 45 轮（用户第19步截图）：旅长(3,4)→(2,5) 距雷旁营 (3,9) 还有 4 步，却按
       *   d1<=4 拿到抢营分 = 让出安全行营去空地逛街。出营行军必须「下一步就进营」
       *   （落点紧邻目标营，d1===1），否则意义为零。 */
      let dark = 0;
      for (const [c, p] of st.cellPiece) if (p && !st.cellRevealed.get(c)) dark++;
      march = d1 !== undefined && (d0 === undefined || d1 < d0)
        && (d1 === 1 || dark <= 12);
      /* 32 轮：march 目标是中营时同 28 轮口径 —— 没被抢的危险就不向中营行军，
       *   别让「营位升级第一步」旁路掉中营分级进场。 */
      if (march && this._isCenterCamp(a.dst) && this._campContested(st, a.dst, view) === 0) {
        march = false;
      }
    }
    /* 28 轮用户棋感：没有更大己方明子接手时，旧营会被敌明子一步踏进 ⇒
     *   「让营」= 白送（师长蹲进旧营等吃团长），march 加分一并取消。 */
    if (march && !hand && this._campLeaveUnsafe(st, a.src, view)) march = false;
    return (hand ? W.ROOT_CAMP_HANDOFF : 0)
      + (march ? W.ROOT_CAMP_SWITCH_BIAS + (matval(atk) >= 250 ? W.ROOT_CAMP_BIG_FIT : 0) : 0);
  }

  /* 营→营是否属于「有明确目的的营位升级」（供候选桶与动作分豁免共用） */
  _isCampUpgrade(st, a, view) {
    if (!a || a.kind !== 'move' || !isCamp(st.board, a.src) || !isCamp(st.board, a.dst)) return false;
    if (st.cellPiece.get(a.dst)) return false;
    return this._campStrategic(st, a.dst, view).val > 0
      || this._campHandoff(st, a.src, view, st.cellPiece.get(a.src));
  }

  /* 空营 campKey 若被 side 占据，能堵住几个「对方已翻明可动子一步进此营」的入口。
   * 进营只能走公路 / 行营斜路（铁路在行营处切断），board.roads 邻接即合法一步；
   * 只读已翻明敌子 = 纯公开信息，换边严格对称。 */
  _campBlockCount(st, campKey, side) {
    if (!isCamp(st.board, campKey)) return 0;
    const opp = side === 'R' ? 'B' : 'R';
    const nbs = st.board.roads.get(campKey);
    if (!nbs) return 0;
    let n = 0;
    for (const nb of nbs) {
      const p = st.cellPiece.get(nb);
      if (p && p.side === opp && isMovable(p) && !isBomb(p) && st.cellRevealed.get(nb)
          && matval(p) >= W.CAMP_BLOCK_MIN_VAL) n++;
    }
    return n;
  }

  /* 下一手对方是否有任何已翻明可动子能一步踏进 campKey（进营只走公路/行营斜路，邻接即合法）。
   *   只读公开明子，换边对称。用于判断营→营换位后让出的旧营会不会被立刻反占。 */
  _enemyCanEnterCamp(st, campKey, side) {
    const opp = side === 'R' ? 'B' : 'R';
    for (const nb of st.board.roads.get(campKey) || []) {
      const p = st.cellPiece.get(nb);
      if (p && p.side === opp && isMovable(p) && st.cellRevealed.get(nb)) return true;
    }
    return false;
  }

  /* campKey 是否为邻接敌明大子的「唯一空营」？
   * 是 ⇒ 占住它即可永久剥夺对方一次进营权（关键封锁），而非普通挡路。
   * ⚠ srcKey（本次走子的出发格）必须传入：若它本身是行营，走完后会**新腾出一个空营**。
   *   旧实现只看走子前的空营，把「红旅长离开中营 (2,8) 去 (1,7) 堵蓝司令」
   *   误判成永久封锁 —— 其实蓝司令下一手直接进刚让出的中营，两头皆输。 */
  _isCriticalCampBlock(st, campKey, side, srcKey) {
    const opp = side === 'R' ? 'B' : 'R';
    const nbs = st.board.roads.get(campKey);
    if (!nbs) return false;
    /* 营→营不是天然没赚：只要**让出的营下一手没人能进**，就等于用旧营换了新营、
     *   还额外剥夺对方一次进营（用户截图：中营师长→边营堵住刚翻出的蓝师长，
     *   中营无邻接敌子、下一手也进不来）。反之若敌子就在旧营旁，那才是拿一营换一营。 */
    if (srcKey && isCamp(st.board, srcKey) && this._enemyCanEnterCamp(st, srcKey, side)) return false;
    let found = false;
    for (const nb of nbs) {
      const p = st.cellPiece.get(nb);
      if (!p || p.side !== opp || !isMovable(p) || isBomb(p)
          || !st.cellRevealed.get(nb) || matval(p) < W.CAMP_BLOCK_MIN_VAL) continue;
      found = true;
      for (const alt of st.board.roads.get(nb) || []) {
        if (alt === campKey) continue;
        if (isCamp(st.board, alt) && !st.cellPiece.get(alt)) return false;
      }
    }
    return found;
  }

  /* 我方还有「排雷能力」吗？（明面工兵存活，或暗格里还有期望 ≥0.5 个工兵）
   *   用于给炸弹炸雷分级 —— 详见 _scoreCombat 里 MINE_BY_BOMB_LIVE 的注释。 */
  /* 33 轮：除 excludeKey 这枚外，我方还有没有「安全」的后备工兵——
   *   用户棋感「排雷后虽然会被吃掉，但因为还有一个工兵已安全进营，是值得的」：
   *   后备必须已明且（在营里 或 无敌明子反吃威胁）；暗工兵不知位置，不算安全后备 */
  _engBackupSafe(st, side, excludeKey) {
    for (const [c, q] of st.cellPiece) {
      if (q && q.side === side && isEngineer(q) && st.cellRevealed.get(c) && c !== excludeKey
          && (isCamp(st.board, c) || this._recaptureRisk(st, c, side, q) === 0)) return true;
    }
    return false;
  }
  _hasClearance(st, side) {
    for (const [c, q] of st.cellPiece) {
      if (q && q.side === side && isEngineer(q) && st.cellRevealed.get(c)) return true;
    }
    const pool = this._pool(st);
    return (pool[side] && pool[side][ENGINEER] || 0) >= 0.5;
  }

  /* 31 轮：敌司令/军长是否仍具威慑价值（纯公开信息，绝不读暗子）。
   *   编制里司令/军长各只有 1 枚：公开阵亡流水（st.dead）里记了就是没了；
   *   没记就是「明活或暗藏」——两种都值得炸弹留着牵制。 */
  _enemyBigThreat(st, side) {
    const opp = side === 'R' ? 'B' : 'R';
    const deadSet = new Set((st.dead || []).filter(d => d[0] === opp).map(d => d[1]));
    for (const rk of ['司令', '军长']) {
      if (!deadSet.has(rk)) return true;
    }
    return false;
  }

  /* 翻格评分（用户技巧三/六/七：中盘翻子 + 记子 + 残局）：
   *   - 信息量大的点：行营入口、铁路交汇、已有明子相邻
   *   - 不翻孤立无援的角点
   *   - 身份期望（信念池）：翻出我方大子=暴露、对方大子=靶子、对方雷=信息、
   *     我方工兵全灭时翻出工兵=排雷希望
   *   - 残局能翻尽量翻（暗子往往决定胜负）                    */
  /* ── 38 轮：威胁圈（公开信息）────────────────────────────
   * 敌已明可动子的攻击覆盖：一步邻接 ∪ 铁路直线滑 ∪ 滑一次转弯（2 步）。
   * 滑行路径上的任何棋子（含暗子）都挡路——只读公开信息，不碰暗子身份。
   * 覆盖值 Map<格, 威胁源子[]>；配对判定在 _threatenedAt（炸弹只威胁 ≥500 大子）。 */
  _railSlideSet(st, from) {
    if (!isRail(st.board, from)) return [];
    const out = [];
    const [fx, fy] = unK(from);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let cx = fx, cy = fy;
      for (;;) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || nx > 4 || ny < 0 || ny > 11) break;
        const nb = st.board.rails.get(K(cx, cy));
        const nk = K(nx, ny);
        if (!nb || !nb.has(nk)) break;
        out.push(nk);
        if (st.cellPiece.get(nk)) break;     // 任何棋子（含暗子）挡住后续滑行
        cx = nx; cy = ny;
      }
    }
    return out;
  }

  _threatCover(st, side) {
    if (this._covCache && this._covCache.st === st
        && this._covCache.bySide && this._covCache.bySide[side]) return this._covCache.bySide[side];
    const opp = side === 'R' ? 'B' : 'R';
    const cov = new Map(), step2 = new Map();
    const put = (m, pos, q) => {
      let arr = m.get(pos);
      if (!arr) { arr = []; m.set(pos, arr); }
      arr.push(q);
    };
    const add = (pos, q) => put(cov, pos, q);
    const add2 = (pos, q) => put(step2, pos, q);
    for (const [c, q] of st.cellPiece) {
      if (!q || q.side !== opp || !st.cellRevealed.get(c) || !isMovable(q)) continue;
      const one = st.board.roads.get(c) || new Set();
      for (const nb of one) add(nb, q);                               // ① 一步邻接
      const s1 = this._railSlideSet(st, c);
      for (const m of s1) {
        add(m, q);                                                     // ② 直线滑终点
        if (!one.has(m)) add2(m, q);                                   // 非一步可达 = 2 步威胁
        if (!st.cellPiece.get(m)) {                                    // ③ 2 步：拐弯续滑
          const [mx, my] = unK(m);
          for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            let cx = mx, cy = my;
            for (;;) {
              const nx = cx + dx, ny = cy + dy;
              if (nx < 0 || nx > 4 || ny < 0 || ny > 11) break;
              const nb2 = st.board.rails.get(K(cx, cy));
              const nk2 = K(nx, ny);
              if (!nb2 || !nb2.has(nk2)) break;
              add(nk2, q);
              if (!one.has(nk2)) add2(nk2, q);
              if (st.cellPiece.get(nk2)) break;
              cx = nx; cy = ny;
            }
          }
        }
      }
    }
    cov.step2 = step2;   // 39 轮：叶子悬子罚补「2 步滑威胁」（与根层 _threatCover 同源）
    if (!this._covCache || this._covCache.st !== st) this._covCache = { st, bySide: {} };
    this._covCache.bySide[side] = cov;
    return cov;
  }

  /* pos 上的 piece 是否处于敌威胁圈（行营免疫）。纯公开信息。 */
  _threatenedAt(st, cov, pos, piece) {
    if (isCamp(st.board, pos)) return false;
    const srcs = cov.get(pos);
    if (!srcs) return false;
    /* 炸弹不参与威胁圈导向：它是进攻性消耗品——先手炸司令绝对优先，
     *   被敌工兵对掉也不逃（逃=放弃战术）；反向「走进威胁圈」更是进攻本意。 */
    if (isBomb(piece)) return false;
    const myVal = pieceValue(piece);
    for (const q of srcs) {
      if (isBomb(q)) { if (matval(piece) >= 500 || isEngineer(piece)) return true; continue; }
      if (pieceValue(q) > myVal) return true;   // 敌大子吃我（工兵 pieceValue 最低 → 任何敌可动子都覆盖）
    }
    return false;
  }

  /* 41 轮：已明敌子是否「逃不掉」——无任何空格可逃出我方一步打击（纯公开信息，
   *   只按空格与已明子覆盖判定，绝不读暗格身份）。用于「可延后吃子折现」：
   *   目标既封死又安全可吃，这份战利品不会跑，当前一步不必抢。 */
  _trappedTarget(st, side, pos, piece) {
    if (!piece || !isMovable(piece) || !st.cellRevealed.get(pos)
        || isCamp(st.board, pos)) return false;
    const cov = this._threatCover(st, side);
    const reach = new Set();
    for (const c of st.board.roads.get(pos) || []) reach.add(c);
    if (!isCamp(st.board, pos)) {
      const stack = [pos], seen = new Set([pos]);
      while (stack.length) {
        const cur = stack.pop();
        for (const nxt of st.board.rails.get(cur) || []) {
          if (seen.has(nxt)) continue;
          seen.add(nxt);
          if (st.cellPiece.get(nxt)) continue;   // 被任意棋子挡住（不读明暗身份）
          reach.add(nxt);
          if (isRail(st.board, nxt) && !isCamp(st.board, nxt)) stack.push(nxt);
        }
      }
    }
    for (const c of reach) {
      if (st.cellPiece.get(c)) continue;
      if (!this._threatenedAt(st, cov, c, piece)
          && this._recaptureRisk(st, c, side, piece) === 0) return false;
    }
    return true;
  }

  _hasTrappedTarget(st, side) {
    for (const [c, p] of st.cellPiece) {
      if (!p || p.side === side || !st.cellRevealed.get(c)) continue;
      if (this._trappedTarget(st, side, c, p)) return true;
    }
    return false;
  }

  /* 46 轮：x 射线威胁 —— 棋子从 src 挪到 dst 后 src 空出来，敌方直线铁路滑行子
   *   能否穿过 src 打到 dst。_threatCover 是按**当前盘面**算的（src 上还站着这枚子，
   *   把自己的射线挡住了）⇒ 沿同一条铁路线挪一格看着「安全」，实际还是被同一枚敌子吃。
   *   例：蓝连长(1,1) 被红旅长(4,1) 沿 y=1 铁路瞄准，挪到 (0,1)/(2,1) 仍被吃。
   *   纯公开信息：只读已翻明敌子 + 空格。 */
  _slideThreatThrough(st, side, src, dst, piece) {
    if (!piece || isBomb(piece) || isCamp(st.board, dst)) return false;
    const [dx0, dy0] = unK(dst);
    const myVal = pieceValue(piece);
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let cx = dx0, cy = dy0;
      for (;;) {
        const nx = cx + dx, ny = cy + dy;
        if (nx < 0 || nx > 4 || ny < 0 || ny > 11) break;
        const nb = st.board.rails.get(K(cx, cy));
        const nk = K(nx, ny);
        if (!nb || !nb.has(nk)) break;                 // 这条直线铁路到头
        if (nk === src) { cx = nx; cy = ny; continue; } // 即将空出的格：射线穿过
        const q = st.cellPiece.get(nk);
        if (q) {
          if (st.cellRevealed.get(nk) && isMovable(q)) {
            if (isBomb(q)) { if (matval(piece) >= 500 || isEngineer(piece)) return true; }
            else if (pieceValue(q) > myVal) return true;
          }
          break;                                       // 任何棋子都挡住后续射线
        }
        cx = nx; cy = ny;
      }
    }
    return false;
  }

  /* 46 轮：「封死 → 下一步必吃」的落袋折现（用户第37步截图「团长有机会吃工兵就得去吃」）。
   *   仅对已翻明己方子走空位（!dfn）的走子调用。模拟走完这手后：
   *     ① 从落点出发一步能到的敌明子（movesFrom：含公路与铁路直线滑行）；
   *     ② 吃得到且活着（combat==='A'，不含地雷/军旗/炸弹拼子）；
   *     ③ 目标逃不掉：_trappedTarget（无任何空格可逃出我方一步打击）；
   *     ④ 起点本来吃不掉它 —— 只给「这一步新创造的威胁」记账，避免给原地守株待兔发钱。
   *   返回最大一份落袋 × ROOT_TRAP_NEXT_K（折现系数，同 ROOT_DELAYED_LOOT_K 口径）。
   *   纯公开信息；换边对称。 */
  _trapNextLoot(st, side, a, atk) {
    if (!(W.ROOT_TRAP_NEXT_K > 0) || !atk || !st.cellRevealed.get(a.src)) return 0;
    const from0 = new Set();
    const tmp0 = [];
    movesFrom(st, side, a.src, atk, tmp0);
    for (const m of tmp0) from0.add(m.dst);
    const covSave = this._covCache;
    const s2 = this._simulate(st, side, a);
    if (!s2 || s2.winner || s2.draw) { this._covCache = covSave; return 0; }
    let best = 0;
    const tmp = [];
    movesFrom(s2, side, a.dst, atk, tmp);
    for (const mv of tmp) {
      if (from0.has(mv.dst)) continue;                 // 起点就吃得到，不是这一步创造
      const e = s2.cellPiece.get(mv.dst);
      if (!e || e.side === side || !s2.cellRevealed.get(mv.dst) || !isMovable(e)) continue;
      if (isMine(e) || isFlag(e)) continue;
      if (combat(atk, e) !== 'A') continue;
      if (!this._trappedTarget(s2, side, mv.dst, e)) continue;
      const gain = this._scoreCombat(s2, atk, e, side, a.dst, mv.dst);
      const dv = isEngineer(e) ? Math.max(matval(e), W.ENG_STRATEGIC_VALUE) : matval(e);
      const v = Math.min(Math.max(gain, W.ROOT_EAT_LOOT_K * dv), W.ROOT_EAT_LOOT_CAP);
      if (v > best) best = v;
    }
    this._covCache = covSave;                          // 还原外层威胁圈缓存（别让 s2 的覆盖）
    return best * W.ROOT_TRAP_NEXT_K;
  }

  /* 某枚明子留在 pos 时，邻接的敌明可动子能否一步吃掉它（纯公开信息）。
   * 行营受保护 → 0；返回可能被反吃的最大真实子力。用于：进营避险、吃子反吃风险。 */
  _recaptureRisk(st, pos, side, piece) {
    if (!piece || isCamp(st.board, pos)) return 0;
    const opp = side === 'R' ? 'B' : 'R';
    const v = matval(piece);
    if (!(v > 0)) return 0;
    const pBomb = isBomb(piece), pVal = pieceValue(piece);
    const hit = q => q.side === opp && isMovable(q)
      && (pBomb || isBomb(q) || pieceValue(q) >= pVal);
    // ① 邻接一步（公路 / 行营斜线 / 铁路相邻格）— 无分配、最高频路径
    const rd = st.board.roads.get(pos);
    if (rd) {
      for (const c of rd) {
        const q = st.cellPiece.get(c);
        if (q && st.cellRevealed.get(c) && hit(q)) return v;
      }
    }
    const rl = st.board.rails.get(pos);
    if (rl) {
      for (const c of rl) {
        const q = st.cellPiece.get(c);
        if (q && st.cellRevealed.get(c) && hit(q)) return v;
      }
    }
    // ② 铁路直线远射程：只对「大子(≥师长)」检查，避免拖慢搜索高频路径。
    //    12-31 用户反馈：军长吃子后被远处红炸弹沿铁路炸掉 —— 军长 700 会覆盖。
    if (v < 500 || !isRail(st.board, pos)) return 0;
    const [px, py] = unK(pos);
    for (const [ox, oy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      let cx = px, cy = py;
      for (;;) {
        const nx = cx + ox, ny = cy + oy;
        if (nx < 0 || nx > 4 || ny < 0 || ny > 11) break;
        const nb = st.board.rails.get(K(cx, cy));
        const nk = K(nx, ny);
        if (!nb || !nb.has(nk)) break;
        const q = st.cellPiece.get(nk);
        if (q) {
          if (st.cellRevealed.get(nk) && hit(q)) return v;
          break;                 // 铁路上任何棋子都会挡住后续直行
        }
        if (isCamp(st.board, nk)) break;
        cx = nx; cy = ny;
      }
    }
    return 0;
  }

  /* 28 轮：已明炸弹的「自保威胁」判定（纯公开信息，换边对称）。
   *   炸弹对任何攻击者都是双亡，敌小子换炸弹稳赚 ⇒ 只要敌明子一步内贴身、
   *   或两步内可逼近（含抢先占进炸弹旁的空行营），炸弹就该立刻找营躲。
   *   只扫 2 步公路邻域，铁路远射程交给 _recaptureRisk。 */
  _bombCampDanger(st, srcKey, side) {
    const opp = side === 'R' ? 'B' : 'R';
    const threat = q => q && q.side === opp && isMovable(q) && !isFlag(q) && !isMine(q);
    const seen = new Set([srcKey]);
    const rd = st.board.roads.get(srcKey) || [];
    for (const nb of rd) {
      const q = st.cellPiece.get(nb);
      if (q && st.cellRevealed.get(nb) && threat(q)) return true;
      seen.add(nb);
    }
    for (const nb of rd) {
      if (st.cellPiece.get(nb)) continue;              // 有子挡路（无论敌我）
      for (const nb2 of st.board.roads.get(nb) || []) {
        if (seen.has(nb2)) continue;
        const q = st.cellPiece.get(nb2);
        if (q && st.cellRevealed.get(nb2) && threat(q)) return true;
      }
    }
    return false;
  }

  /* 28 轮：空营的「争夺威胁」分级（纯公开信息，换边对称）——
   *   1 = 敌明子一步可达（下一手就能进营）⇒ 必须现在抢；
   *   2 = 敌明子两步可达 ⇒ 次级威胁；
   *   0 = 无人能抢 ⇒ 缓占（大子先去边营做翻子据点）。
   *   进营只能走公路/行营斜路（铁路在行营处切断），只查 2 步公路邻域。 */
  _campContested(st, campKey, side) {
    const opp = side === 'R' ? 'B' : 'R';
    const rd = st.board.roads.get(campKey) || [];
    for (const nb of rd) {
      const q = st.cellPiece.get(nb);
      if (q && q.side === opp && isMovable(q) && st.cellRevealed.get(nb)
          && !isFlag(q) && !isMine(q)) return 1;
    }
    for (const nb of rd) {
      if (st.cellPiece.get(nb)) continue;        // 落了子（无论敌我）的格挡路，两步到不了
      for (const nb2 of st.board.roads.get(nb) || []) {
        if (nb2 === campKey) continue;
        const q = st.cellPiece.get(nb2);
        if (q && q.side === opp && isMovable(q) && st.cellRevealed.get(nb2)
            && !isFlag(q) && !isMine(q)) return 2;
      }
    }
    return 0;
  }

  /* 行营邻接的「营权」信号（12-30 用户棋感，纯公开信息，换边对称）：
   *   empty = Σ邻近空营值 × campFactor —— 空营旁翻子是抢营跳板（翻出己方棋直接进营）；
   *   occ   = 邻近「对方已翻明占据」的行营数 × campFactor —— 翻出的子两头不讨好。 */
  _campAdjacencyRisk(st, pos, me) {
    const opp = me === 'R' ? 'B' : 'R';
    let emptyW = 0, occN = 0;
    for (const nb of st.board.roads.get(pos)) {
      if (!isCamp(st.board, nb)) continue;
      const q = st.cellPiece.get(nb);
      if (!q) {
        const [cx] = unK(nb);
        emptyW += (cx === 2) ? W.CAMP_RISK_UNIT_CENTER : W.CAMP_RISK_UNIT;   // 中营 (2,3)(2,8) 权重更高
      } else if (st.cellRevealed.get(nb) && q.side === opp) occN++;
    }
    const cf = campFactor(st);
    return { empty: emptyW * cf, occ: occN * cf };
  }

  _scoreReveal(st, pos, view) {
    const me = this._vw(st, view);            // 「轮到谁走」= 谁在获得这份信息
    let s = W.REVEAL_BASE;
    if (isCamp(st.board, pos)) s -= 10;                    // 行营内暗子不急着翻
    let info = 0;
    for (const nb of st.board.roads.get(pos)) {
      if (st.cellPiece.get(nb)) info += 4;
      if (isCamp(st.board, nb)) info += 4;
    }
    if (isRail(st.board, pos)) info += 3;
    s += Math.min(info, 20);
    // 12-29 用户棋感：在敌大子旁边翻非常危险 —— 翻出己方子可能被邻接敌明大子吃掉；
    // 按信念池期望（公开信息）扣风险，反过来邻近已明敌工兵/炸弹则鼓励翻找小子去吃。
    if (W.REVEAL_DANGER_K || W.REVEAL_PROBE_TARGET) {
      const pool = this._pool(st), tot = pool.nR + pool.nB || 1;
      const opp = me === 'R' ? 'B' : 'R';
      let danger = 0, nearTarget = false;
      for (const nb of st.board.roads.get(pos)) {
        const q = st.cellPiece.get(nb);
        if (!q || !st.cellRevealed.get(nb) || !isMovable(q)) continue;
        if (q.side === opp) {
          let beatable = 0;
          for (const rk in pool[me]) {
            const n = pool[me][rk] || 0;
            if (!n) continue;
            if (rk === FLAG) continue;   // 翻明军旗是坐标暴露，不是被邻子直接吃（另由 _revealEV 计）
            if (rk === MINE) { if (isEngineer(q) || isBomb(q)) beatable += n; continue; }
            if (isBomb(q) || pieceValue(q) >= pieceValue({ rank: rk })) beatable += n;
          }
          danger += (beatable / tot) * matval(q);
          if (isEngineer(q) || isBomb(q)) nearTarget = true;
        }
      }
      if (W.REVEAL_DANGER_K) {
        s -= Math.min(danger * W.REVEAL_DANGER_K, W.REVEAL_DANGER_CAP);
      }
      if (nearTarget) s += W.REVEAL_PROBE_TARGET;
    }
    // 28 轮用户棋感④：空营旁翻子是「送营赌博」——翻出敌子对方下一手直接进营
    //   （尤其中营）；按翻出敌子概率加权计罚。旧抢营跳板加分已废弃（REVEAL_CAMP_PROBE=0）。
    if (W.REVEAL_EMPTY_CAMP_PEN || W.REVEAL_OCC_CAMP_PEN) {
      const cr = this._campAdjacencyRisk(st, pos, me);
      const pb = this._pool(st), totCR = pb.nR + pb.nB || 1;
      const pOpp = (me === 'R' ? pb.nB : pb.nR) / totCR;
      s -= W.REVEAL_EMPTY_CAMP_PEN * cr.empty * pOpp
         + W.REVEAL_OCC_CAMP_PEN * cr.occ;
    }
    // 01-01 用户棋感：己方已占行营（中营/边营）旁的暗格优先翻 —— 营内子安全，
    //   翻出敌子下一手就能从营里出击吃；只认己方已翻明营子（公开信息）。
    if (W.REVEAL_OWN_CAMP_ADJ) {
      let ownAdj = 0;
      for (const nb of st.board.roads.get(pos) || []) {
        if (!isCamp(st.board, nb)) continue;
        const q = st.cellPiece.get(nb);
        if (q && q.side === me && st.cellRevealed.get(nb) && isMovable(q)) ownAdj++;
      }
      s += Math.min(ownAdj, 2) * W.REVEAL_OWN_CAMP_ADJ * campFactor(st);
    }
    // 21 轮：未入营司令/军长旁慎翻 —— 对方暗炸弹未翻尽时可能翻出炸弹反炸大子
    if (W.REVEAL_BIG_EXPOSED_PEN) {
      const br = this._bombRisk(st, me);
      if (br.hidden > 0 && this._exposedBigAdjacent(st, pos, me)) {
        s -= W.REVEAL_BIG_EXPOSED_PEN * Math.min(1, 0.35 + br.pBomb * 6);
      }
    }
    // 孤立角点罚（翻出大子也走不快，翻出对方子白送位置）
    const [x, y] = unK(pos);
    if ((x === 0 || x === 4) && (y === 0 || y === 11)) s -= 14;
    /* ── 10-21 第九轮：翻格的「位置价值」（A/B 开关，默认关）────────────────
     * 评审指出 REVEAL_EV 对每格是常数，区分度只剩 info(≤20)/行营(−10)/角点(−14)。
     * 补两项：**中腹辐射**（翻出来的子能带动更多邻格）+ **贴已明子**（翻完立刻
     * 形成明/暗联动，有攻击目标）。权重取评审建议值（中心梯度 3 / 邻明子 8）。
     * ⚠ 上一轮「往暗子密集处翻」(PROBE_DENSITY_K) A/B 是 **5:5 净 0** —— 同类
     *   位置启发先别指望收益，这里做成开关就是为了能证否。 */
    if (W.REVEAL_POS_K) {
      const centerDist = Math.abs(x - 2) + Math.abs(y - 5.5);
      s += Math.max(0, 6 - centerDist) * W.REVEAL_POS_CENTER * W.REVEAL_POS_K;
      let nearRev = 0;
      for (const nb of st.board.roads.get(pos)) if (st.cellRevealed.get(nb)) nearRev++;
      s += nearRev * W.REVEAL_POS_NEAR * W.REVEAL_POS_K;
    }
    // 身份期望（信念池 EV，与定色期同款但含残局修正）
    //   ⚠ EV 用 c=null 计算 → 对「每个」翻格是同一个常数（不是本格信息量）。
    //   残局池缩小时该常数会爆炸（池=5 子时可达 +104），让翻格无脑压过吃子/进营。
    //   故按 REVEAL_EV_CAP 截断（默认 9999=不截断，仅在调优时收紧）。
    let evv = this._revealEV(st, me) * W.REVEAL_EV_K;
    if (evv > W.REVEAL_EV_CAP) evv = W.REVEAL_EV_CAP;
    else if (evv < -W.REVEAL_EV_CAP) evv = -W.REVEAL_EV_CAP;
    s += evv;
    // 注：Python Belief.info_value 思想相同（Σ P·INFO_WEIGHT），但 JS 已有 _revealEV 等价物。
    //   强行叠加会重复计算 + 让翻格评分膨胀 → 不引入。Belief 接口对外暴露（见 makeBelief 导出）。
    // 残局：能翻尽量翻
    if (this._poolNow ? (this._poolNow.nR + this._poolNow.nB) <= 8 : true) {
      let dark = 0;
      for (const [c, q] of st.cellPiece) if (q && !st.cellRevealed.get(c)) dark++;
      if (dark <= 8) s += W.ENDGAME_REVEAL;
    }
    // 01-01：敌明工兵/炸弹旁翻格 = 贴脸围猎（工兵是唯一排雷钥匙、炸弹专杀大子）
    if (W.REVEAL_HUNT_ENG || W.REVEAL_HUNT_BOMB) s += this._huntRevealBonus(st, pos, me);
    return s;
  }

  /* 翻格身份期望：对「这格会翻出什么」按信念池取期望（对任何格相同，
   *   但把「翻」和「走」放进同一评分体系比较时，这个期望就是翻的内在价值）。
   *   需要工兵救急时（我工兵全灭且敌雷未清），翻出我方工兵的期望加成。 */
  _revealEV(st, view) {
    const pool = this._pool(st);
    const tot = pool.nR + pool.nB;
    if (!tot) return 0;
    const me = this._vw(st, view);      // 「翻出我方工兵」的 me 必须是当前走子方
    let needEng = false;
    if (!(pool[me][ENGINEER] || 0)) {
      // 明场上我还有没有工兵
      let alive = 0;
      for (const [c, q] of st.cellPiece) {
        if (q && q.side === me && isEngineer(q) && st.cellRevealed.get(c)) alive++;
      }
      const myClr = me === 'R' ? st.blueMinesCleared : st.redMinesCleared;   // 我清了几颗敌雷
      needEng = alive === 0 && myClr < 3;
    }
    let ev = 0;
    for (const S of ['R', 'B']) {
      for (const rk in pool[S]) {
        let v = this._setupIdentityValue(st, null, S, rk);
        if (needEng && S === me && rk === ENGINEER) v += W.REVEAL_FIND_ENG;
        ev += (pool[S][rk] / tot) * v;
      }
    }
    return ev;
  }

  _scoreCombat(st, atk, dfn, view, src, dst) {
    // ⚠ 10-18：原来写死 `side = st.currentSide`，与 _scoreRaw 的 view 脱钩。
    //   _scoreRaw 允许显式传 view（搜索内部节点建模对手时），一旦传了，
    //   这里就会用错阵营去算「清的是谁的雷」。改为沿同一条 _vw 链路。
    const side = this._vw(st, view);
    if (dfn.side === side) return -1e5;
    if (isBomb(atk) || isBomb(dfn)) {
      if (isFlag(dfn)) return -1e6;
      // 炸弹扫雷：雷清掉（推进旗门），炸弹也没了
      if (isMine(dfn)) {
        const cleared = side === 'R' ? st.blueMinesCleared : st.redMinesCleared;
        const gate = cleared + 1 >= 3;
        /* 31 轮用户棋感：炸弹不用急着炸雷 —— 炸弹与雷同归于尽后，对敌司令/军长
         *   的威慑就没了。敌大子还在（公开账本未见阵亡）且我方仍有工兵排雷时，
         *   炸雷按「浪费炸弹」罚；只有 ①旗门将开 ②我方已无工兵（炸弹是唯一排雷
         *   手段）③敌司令/军长确认阵亡 才放行。 */
        if (!gate && this._hasClearance(st, side) && this._enemyBigThreat(st, side)) {
          return W.BOMB_TRADE + (matval(dfn) - matval(atk)) * W.BOMB_TRADE_K
            - W.BOMB_MINE_HOLD_PEN;
        }
        const v = this._hasClearance(st, side) ? W.MINE_BY_BOMB_LIVE : W.MINE_BY_BOMB;
        return v + (gate ? W.MINE_GATE_OPEN : 0);
      }
      // 22 轮：炸弹只配换 ≥师长(500)、炸雷或拆敌炸弹；换排长等小子是浪费
      //   全盘唯一能杀最高子的战略资源，坐行营时更要守住威慑位。
      if (isBomb(atk) && !isBomb(dfn) && matval(dfn) < 500) {
        const campPen = src && isCamp(st.board, src) ? W.BOMB_CAMP_WASTE_PEN : 0;
        return W.BOMB_TRADE + (matval(dfn) - matval(atk)) * W.BOMB_TRADE_K
          - W.BOMB_WASTE_PEN - campPen;
      }
      // 双亡 = 我损失 atk、对方损失 dfn。**净收益必须按子力差算**（双边都算）
      // 10-28：非炸弹方拆掉敌方炸弹额外 +BOMB_KILL_BONUS（见 W 里注释）——
      //   旧口径 团长×炸弹 = −15，AI 宁可蹲营也不拆弹。
      //   门槛：小子（≤炸弹+200）才领拆弹奖，司令/军长撞炸弹维持全额罚。
      const killBonus = (!isBomb(atk) && matval(atk) <= matval(dfn) + W.BOMB_KILL_MAX_LOSS)
        ? W.BOMB_KILL_BONUS : 0;
      return W.BOMB_TRADE + (matval(dfn) - matval(atk)) * W.BOMB_TRADE_K + killBonus;
    }
    // 新规则下非工兵/炸弹碰雷、小打大已不可达（canHit 在走法层就禁了），保留防御性评分
    if (isMine(dfn)) {
      if (!isEngineer(atk)) return W.EAT_LOSE_PENALTY;
      const cleared = side === 'R' ? st.blueMinesCleared : st.redMinesCleared;
      /* 32 轮：挖完这颗雷后工兵会被敌明子一步吃掉 ⇒ 排雷钥匙白送。
       *   雷可以等，工兵必须安全；行营落点免疫（明子不可吃）；旗门将开不罚。 */
      let v = W.MINE_BY_ENGINEER + (cleared + 1 >= 3 ? W.MINE_GATE_OPEN : 0);
      if (W.ENG_MINE_RISK_PEN && dst && !isCamp(st.board, dst)
          && cleared + 1 < 3
          && this._recaptureRisk(st, dst, side, atk) > 0) {
        v -= W.ENG_MINE_RISK_PEN;
      }
      return v;
    }
    const av = mval(atk), dv = mval(dfn);
    if (av > dv) {
      // 用户技巧四：不盲目贪吃 —— 大子吃小子暴露行踪，
      // 「团长吃工兵」这类交换多数不划算（司令吃工兵最亏）
      let s2 = W.EAT_WIN + (av - dv) * W.EAT_WIN_K;
      const over = av - dv;
      if (over >= 3) s2 -= W.OVERKILL_PEN * Math.min(1, (over - 2) / 6);
      // 12-29 用户棋感：旅长直吃工兵会被旁边敌方师长白吃 ⇒ 先翻附近暗子找小子去吃，
      // 就算被吃也不心疼。只按已翻明敌子算反吃风险，不读暗子。
      if (dst && W.CAPTURE_RECAPTURE_K) {
        s2 -= this._recaptureRisk(st, dst, side, atk) * W.CAPTURE_RECAPTURE_K;
      }
      // 吃掉敌方工兵 = 拆掉对方唯一排雷资源，优先清掉
      if (isEngineer(dfn)) s2 += W.KILL_ENGINEER_BONUS;
      // 从行营出击吃子 = 放弃安全位（清敌方工兵/炸弹值得出营，豁免）
      if (src && dst && W.CAPTURE_LEAVE_CAMP && isCamp(st.board, src)
          && !isCamp(st.board, dst) && !isEngineer(dfn) && !isBomb(dfn)) {
        s2 -= W.CAPTURE_LEAVE_CAMP * campFactor(st);
      }
      return s2;
    }
    if (av < dv) return W.EAT_LOSE_PENALTY + (av - dv) * 5;   // 防御性（正常不可达）
    // 同级 → 双亡。混排残局靠拼子耗光对方可动子取胜
    //   ⚠ 10-16 第二轮 P1：opMov 原来只数**已翻明**的可动子。残局桌上还剩四五个暗子时，
    //   其中很可能藏着工兵或普通机动子 —— AI 会误判"拼掉这个就赢了"，拿大子做亏本互换。
    //   改成「明可动子 + 暗格里可动兵种的期望数量」（Belief 池推导，不是开图）。
    /* 11-05 第十一轮 review #3：`opMovEst` 是**期望值**，隐藏 >= 0 个暗子时它 <=1
     *    并不代表对方真的只剩这一个可动子——暗格里可能还压着第二个。
     *    旧代码直接 return 5 万（等同胜利)，会让 AI 拿大子做"以为收官"的亏本互换。
     *    修法：暗子数超过门槛就不给这个终局级奖励，退回下面的常规拼子估值。
     *    门槛做成常量 ⇒ 可以 A/B「严格(0) vs 旧行为(999)」哪种更强。 */
    const [ , opHidden, opMovEst] = this._expectedMovableParts(st, side === 'R' ? 'B' : 'R');
    if (opMovEst <= 1 && opHidden <= W.COMBAT_LAST_MAN_HIDDEN) return W.COMBAT_LAST_MAN;
    // 两侧同口径，避免"我明明还有暗工兵，却因为明子少而不敢拼"的反向误判
    const myMovEst = this._expectedMovable(st, side);
    return -50 + (myMovEst - opMovEst) * 40;     // 子力占优时拼消耗划算
  }

  /* 信念池按「状态对象」单槽缓存。10-16 第二轮：新增的 _expectedMovable /
     _revealExpected 在每个候选评分里都要读池，逐次 hiddenPool(st) 是 O(格子数)
      —— 一局搜索会调用数万次，实测把整套测试拖慢数倍。同一状态内复用。
     失效靠 choose() 末尾显式清空（真实局面一旦落子，池必须重算）。 */
  _pool(st) {
    if (this._poolNow && this._poolNowSt === st) return this._poolNow;
    const p = hiddenPool(st);
    this._poolNow = p; this._poolNowSt = st;
    return p;
  }

  /* 可动子期望 = 已翻明可动子 + 暗格数 × (该方可动未观测数 / 双色未观测总数)。
   *   任一暗格「属于 side 且可动」的概率 = X/T，乘暗格总数即为期望个数。
   *   返回 [visible, hidden, est] —— hidden 对外暴露是为了让"拼掉就赢"的判定
   *   能区分「明牌没得救」和「期望上看起来没救」（第十一轮 review #3）。 */
  _expectedMovableParts(st, side) {
    let visible = 0, hidden = 0;
    for (const [c, p] of st.cellPiece) {
      if (!p) continue;
      if (st.cellRevealed.get(c)) { if (p.side === side && isMovable(p)) visible++; }
      else hidden++;
    }
    if (!hidden) return [visible, hidden, visible];
    const pool = this._pool(st);
    const T = pool.nR + pool.nB;
    if (!T || !hidden) return [visible, hidden, visible];
    let X = 0;
    for (const rk in pool[side]) {
      if (rk === MINE || rk === FLAG) continue;    // 雷 / 旗不可动
      X += pool[side][rk];
    }
    return [visible, hidden, visible + hidden * X / T];
  }
  _expectedMovable(st, side) {
    return this._expectedMovableParts(st, side)[2];
  }

  _movableCount(st, side) {
    let n = 0;
    for (const [c, p] of st.cellPiece) {
      // 只统计已翻明的可动子（避免偷看暗子身份 —— 地雷/军旗不可动 = 信息泄露）
      if (p && p.side === side && isMovable(p) && st.cellRevealed.get(c)) n++;
    }
    return n;
  }

  _scorePlainMove(st, a, view) {
    const me = this._vw(st, view);
    const atk = st.cellPiece.get(a.src);
    let score = W.MOVE_FORWARD * 0.5 + this._zoneBias(st, a.src, a.dst, atk, view);
    const srcCamp = atk ? isCamp(st.board, a.src) : false;
    const dstCamp = atk ? isCamp(st.board, a.dst) : false;
    // 10-28 用户棋感：工兵已坐在行营里、又挪去**另一个**行营 —— 这不是
    //   「推进排雷」，是原地打转。营→营不产生任何逼近/追杀导向，
    //   否则 _approachBonus(34)/_bombHuntBonus 会把 JITTER_PEN(38) 倒贴回来，
    //   出现「从中营溜达出去换个营还赚分」的怪棋。
    const campToCamp = srcCamp && dstCamp;
    if (atk && isEngineer(atk) && !campToCamp) score += this._approachBonus(st, a.src, a.dst, me);
    if (atk && isBomb(atk) && !campToCamp) score += this._bombHuntBonus(st, a.src, a.dst, me);
    // 01-01：逼近敌明工兵/炸弹（下一步吃得掉）的位差奖励 —— 多步围猎的走子梯度
    if (atk && !campToCamp) score += this._huntApproach(st, a.src, a.dst, atk, me);
    if (atk) {
      const cf = campFactor(st);
      // 24 轮：中营非合算离开 = 把控制力最强的营送给对手一步抢走，硬罚
      const dfn = st.cellPiece.get(a.dst);
      const leavingCenter = !!(this._isCenterCamp(a.src) && !this._isCenterCamp(a.dst));
      const centerOK = leavingCenter && this._centerExitAllowed(st, a, atk, dfn, me);
      if (leavingCenter && !centerOK) score -= W.CENTER_CAMP_LEAVE_PEN * cf;
      /* 33 轮：营保有底线（动作层半强度） */
      if (W.CAMP_MIN_HOLD_PEN && isCamp(st.board, a.src) && !isCamp(st.board, a.dst)
          && !this._campHandoff(st, a.src, me, atk)) {
        const hold = this._campHoldCount(st, me);
        if (hold > 0 && hold < W.CAMP_MIN_HOLD_TARGET) {
          const dfnEng = dfn && dfn.side !== me && st.cellRevealed.get(a.dst) && isEngineer(dfn);
          if (!dfnEng && this._campWillBeStolen(st, a.src, me)) score -= W.CAMP_MIN_HOLD_PEN;
        }
      }
      // 开局抢地：从营外一步进空营（营内明子不可吃）。
      // 只认"营外→营内"，营间互跳不加分，防止空营来回穿梭刷分导致僵局
      if (!srcCamp && dstCamp && !st.cellPiece.get(a.dst)) {
        // ⚠ CAMP_ENTER 归零后这里**不能再叠 mval(atk)**，否则大子进营又成 +12 的正反馈，
        //   两步穿梭重新变赚（10-21 实测 −40+69=+29 就是这样栽的）。雷旁/旗侧定向加分保留。
        score += (W.CAMP_ENTER + W.CAMP_SAFE_ENTER) * cf;
        // 用户技巧二：中营是防御核心，能一步进就尽快进
        const [cx, cy] = unK(a.dst);
        if (cx === 2 && (cy === 3 || cy === 8)) score += W.CAMP_MID_BONUS * cf;
        // 28 轮：中营定向加分（动作层半强度，与根层 ROOT_CENTER_CAMP_ENTER_BIAS 同向）
        if (W.ROOT_CENTER_CAMP_ENTER_BIAS && this._isCenterCamp(a.dst)) {
          score += W.ROOT_CENTER_CAMP_ENTER_BIAS * 0.5 * cf;
        }
        // 28 轮：已明炸弹进营自保（动作层半强度）
        if (W.BOMB_SEEK_CAMP_ACT && isBomb(atk) && st.cellRevealed.get(a.src)
            && this._bombCampDanger(st, a.src, me)) {
          score += W.BOMB_SEEK_CAMP_ACT * cf;
        }        // 雷旁行营：翻出地雷后占住两侧入口（近层小子封正面，远层封工兵绕路）
        // 旗侧行营：翻出军旗后提前占，形成"占旗→行营→铁路"三角保护
        for (const nb of st.board.roads.get(a.dst)) {
          const np = st.cellPiece.get(nb);
          if (np && st.cellRevealed.get(nb)) {
            if (isMine(np)) score += W.CAMP_MINE_NEAR * cf;
            else if (isFlag(np) && np.side !== me) score += W.CAMP_FLAG_NEAR * cf;
          }
        }
      }
      // 三角/一字布阵：大子放中场，小子占边线（大子贴边机动性差）
      if (cf > 0 && mval(atk) >= 8) {
        const [dx2] = unK(a.dst);
        if (dx2 === 0 || dx2 === 4) score -= W.BIG_EDGE_PEN * cf;
      }
      // 离营 = 放弃安全位。10-21：提高到 55（>最大进营收益 54），专治"相邻行营来回挪"。
      //   ⚠ 唯一豁免：工兵带着**真实的排雷推进价值**出营 —— 工兵是本局最关键的功能兵，
      //   关在营里等于自断旗路。其余情况（包括大子出营逛街）一律全额罚。
      if (srcCamp && !dstCamp) {
        let pen = W.CAMP_LEAVE * cf;
        const hunt = isBomb(atk) ? this._bombHuntBonus(st, a.src, a.dst, me) : 0;
        const hap = this._huntApproach(st, a.src, a.dst, atk, me);
        const upStep = (!leavingCenter || centerOK) ? this._campUpgradeStep(st, a, atk, me) : 0;
        if ((isEngineer(atk) && this._approachBonus(st, a.src, a.dst, me) > 0) || hunt > 0 || hap > 0 || upStep > 0) pen *= 0.35;
        // 12-30 用户棋感：炸弹是最稀缺的猎杀资源 —— 没有 ≥师长 明目标就离营（守营等目标
        //   比乱跑值钱），在 CAMP_LEAVE 之上再加 BOMB_IDLE_LEAVE_PEN。
        else if (isBomb(atk)) pen += W.BOMB_IDLE_LEAVE_PEN * cf;
        // 12-31 用户反馈：军长/司令/师长离营走到空格毫无意义（行营内不可被吃）；
        //   残局 campFactor 衰减后 CAMP_LEAVE 压不住，另加独立重罚。
        // 21 轮：敌暗炸弹全明 ⇒ 已明司令/军长主动出击，豁免「大子离营」重罚
        const sortie = W.ROOT_MARSHAL_SORTIE && matval(atk) >= 700 && st.cellRevealed.get(a.src)
          && this._bombRisk(st, me).hidden === 0 && this._marshalSortie(st, a, me);
        if (matval(atk) >= 500 && !sortie) pen += W.BIG_CAMP_LEAVE_PEN * Math.max(0.6, cf);
        score -= pen;
      }
      // 营↔营空挪：两个行营之间无意义互跳（已走到营里又被吸到隔壁空营，浪费步数）。
      //   10-28：弃**中营**去普通营要额外赔上 EVAL_CAMP_CENTER 的静态损失 ——
      //   中营是全场价值最高的行营（控制两条铁路走廊），坐稳别乱挪（用户棋感）。
      if (campToCamp && !st.cellPiece.get(a.dst)) {
        let jit = W.CAMP_JITTER_PEN;
        const [scx, scy] = unK(a.src), [dcx, dcy] = unK(a.dst);
        const midSrc = scx === 2 && (scy === 3 || scy === 8);
        const midDst = dcx === 2 && (dcy === 3 || dcy === 8);
        // 若目标营是敌明大子的一步进营口，这是有明确目的的「抢营阻进」而非无意义互跳：
        // 关键堵营（敌仅此一个进营口）全额豁免抖动与弃中营罚；普通阻营减半。
        // 不给正向加分，避免全局抬高占营优先级、挤掉免费吃子/炸大子。
        const blkSwitch = this._campBlockCount(st, a.dst, me);
        // 关键堵营（含「让出的旧营下一手无人能进」的营→营换位）全额豁免抖动与弃中营罚；
        // 普通阻营减半。旧版把营→营一律排除，导致中营师长→边营堵刚翻出的敌师长被罚 −58。
        const upgrade = (!leavingCenter || centerOK) && this._isCampUpgrade(st, a, me); // 20 轮：雷/旗旁营或给大子让营
        if ((!leavingCenter || centerOK) && (blkSwitch > 0 && this._isCriticalCampBlock(st, a.dst, me, a.src)) || upgrade) jit = 0;
        else {
          // 普通阻营减半只对「营外→营」成立；营→营若不是关键堵营/营位升级
          //   就是纯弃营，吃全额互跳 + 弃中营罚
          if (blkSwitch > 0 && !srcCamp) jit *= 0.5;
          if (midSrc && !midDst) jit += W.EVAL_CAMP_CENTER;
        }
        score -= jit * cf;
      }
      // 大子走位要"藏"：司令/军长/师长别站铁路直线（暴露给炸弹/远撞）。
      // 小权重只破平局，不弃铁路机动；残局（暗子少）威胁已明，不再避铁路
      if (mval(atk) >= 10 && isRail(st.board, a.dst)) score -= W.RAIL_EXPOSE * cf;
      // 普通子走铁路终点：快行线机动偏好（残局不避）
      if (!isEngineer(atk) && !isBomb(atk) && mval(atk) <= 8
          && isRail(st.board, a.dst) && !dstCamp) {
        score += W.RAIL_BONUS * Math.max(0.4, cf);
      }
      // 工兵上铁路：铁路网可拐弯直达雷区/旗区（翻翻棋核心技巧：工兵靠铁路机动）
      if (isEngineer(atk) && isRail(st.board, a.dst) && !dstCamp) {
        score += W.ENG_RAIL_BONUS * Math.max(0.4, cf);
      }
      // 接近对方已明军旗：扛旗路径（10-16：视角必须是走子方 me）
      score += this._flagApproach(st, a.dst, me);
      // 残局角色分流：工兵别去正面互砍，炸弹留着，大子守家（详见 _roleAdjust）
      score += this._roleAdjust(st, atk, a.dst, me);
      // 反排雷：敌方已明工兵逼近我方雷区 → 派「能吃掉它」的子去拦截（技巧七：残局先保雷）
      score += this._mineDefense(st, a.src, a.dst, atk, me);
    }
    return score;
  }

  /* ── 残局角色分流（10-16 第二轮 P2，对应 Python _role_adjust）──
   *   _flagApproach 对所有棋子一视同仁地加分 → 司令也往对方旗堆里冲、
   *   炸弹还没炸就先被吃掉、没人回来守自己的旗。按角色给不同偏好。
   *   注意：本函数返回值叠加在已有的 score += _flagApproach(...) 之上，
   *   因此「返回 -fa」= 精确抵消追旗项（不是反向推）。 */
  _roleAdjust(st, atk, dst, view) {
    if (!atk) return 0;
    const me = this._vw(st, view);
    const myLeft  = 3 - (me === 'R' ? st.redMinesCleared  : st.blueMinesCleared);
    const oppLeft = 3 - (me === 'R' ? st.blueMinesCleared : st.redMinesCleared);
    /* ⚠ 角色分流是**残局规则**，必须带门槛才会用：
     *   原方案无差别生效，而本函数会被 _candidates 在 α-β 的**内部节点**反复调用
     *   （对手建模也要用它排序）—— 中局就把它打开，等于给所有节点的走子偏好
     *   都掺了一份"守家偏见"，实测把「军长白吃团长」挤成了次选。
     *   门槛按用户原始定义：已有人开始清雷（任一方已清 ≥2）→ 残局。 */
    const myClr = 3 - myLeft, opClr = 3 - oppLeft;
    if (myClr < 2 && opClr < 2) return 0;
    const fa = this._flagApproach(st, dst, me);
    // ① 工兵：唯一能拆雷的兵种。对方雷没清完 → 该往雷区走（_approachBonus 管），
    //    不该被"追旗"牵着和对方大子正面互换；对方雷清完 → 恢复追旗（去扛旗）
    if (isEngineer(atk)) return oppLeft === 0 ? 0 : -fa;
    // ② 炸弹：一次性资源，别裸奔去扛旗（追旗欲望打对折）
    if (isBomb(atk)) return -fa * W.BOMB_FLAG_HOLD;
    // ③ 大子（司令/军长/师长）：我方旗已明且自家雷还在 → 旗门是唯一命门，守家
    if (mval(atk) >= 10 && myLeft > 0) {
      const myFlag = this._myFlagCell(st, me);
      if (!myFlag) return 0;                       // 旗未明，对手没有确切目标
      const [fxx, fyy] = unK(myFlag), [dx3, dy3] = unK(dst);
      const d = Math.abs(dx3 - fxx) + Math.abs(dy3 - fyy);
      if (d <= 2) return W.BIG_GUARD_HOME;          // 回到旗区，卡住对方工兵的路线
      if (d > 5) return W.BIG_LEAVE_HOME;           // 越跑越远，旗区空虚
    }
    return 0;
  }

  _myFlagCell(st, side) {
    for (const [c, p] of st.cellPiece) {
      if (p && p.side === side && isFlag(p) && st.cellRevealed.get(c)) return c;
    }
    return null;
  }

  /* 反排雷拦截：敌方已明工兵逼近我方**已翻明**地雷时，让「吃得到它」的子靠过去。
   *   暗雷碰不了；没有已明雷就没有可守的目标 ⇒ 0（旧版按底线距离判定，纯幻影）。 */
  _mineDefense(st, src, dst, atk, view) {
    if (!atk) return 0;
    if (isBomb(atk) || !isMovable(atk)) return 0;           // 炸弹换工兵是亏的，别去拦
    const me = this._vw(st, view);      // 防守的是「当前走子方」的明雷
    const myOwnCleared = me === 'R' ? st.redMinesCleared : st.blueMinesCleared;
    if (3 - myOwnCleared <= 0) return 0;                    // 我雷已清完，无需防
    const targets = [];
    for (const [c, p] of st.cellPiece) {
      if (p && p.side === me && isMine(p) && st.cellRevealed.get(c)) targets.push(c);
    }
    if (!targets.length) return 0;
    const [sx, sy] = unK(src), [dx, dy2] = unK(dst);
    let best = 0;
    for (const [c, p] of st.cellPiece) {
      if (!p || p.side === me || !st.cellRevealed.get(c)) continue;
      if (!isEngineer(p)) continue;                         // 只盯敌方「工兵」（炸弹靠近去拦反而是亏换）
      /* 01-01：躲在行营里的工兵吃不到，往它身边凑毫无意义（旧版按曼哈顿距离给 42~72 分，
       *   截图局面里 连长(0,5)→(2,5)「机动」就是这么被顶到第一的）。 */
      if (isCamp(st.board, c)) continue;
      if (!(mval(atk) > mval(p))) continue;                 // 必须真吃得掉（同级同归不算）
      const [ex, ey] = unK(c);
      let dMin = 99;
      for (const mc of targets) {
        const [mx, my] = unK(mc);
        const d = Math.abs(mx - ex) + Math.abs(my - ey);
        if (d < dMin) dMin = d;
      }
      if (dMin > 6) continue;                               // 离我的明雷太远，暂不紧张
      const dS = Math.abs(sx - ex) + Math.abs(sy - ey);
      const dD = Math.abs(dx - ex) + Math.abs(dy2 - ey);
      if (dD < dS) best = Math.max(best, (dS - dD) * W.MINE_DEFENSE_K + (6 - dMin) * 4);
    }
    return best;
  }

  _approachBonus(st, src, dst, view) {
    /* 只逼近**已翻明**的敌雷。未翻开的雷既看不见也碰不了（走法层禁止碰暗子），
     *   本变体又是 50 子全盘混排、没有固定"雷区" ⇒ 旧版在无明雷时拿「暗格密度」
     *   当软目标（_softTargets）纯属幻影，会把工兵从行营里拽出去往对面半场跑
     *   （用户截图：「工兵(3,9)→(3,10) 推进排雷」）。没有明雷 ⇒ 无排雷目标 ⇒ 0 分。 */
    const me = this._vw(st, view);
    const realMines = this._enemyMines(st, view);
    if (!realMines.length) return 0;
    const goals = realMines;
    const [sx, sy] = unK(src), [dx, dy] = unK(dst);
    const dsrc = Math.min(...goals.map(g => { const [gx,gy]=unK(g); return Math.abs(sx-gx)+Math.abs(sy-gy); }));
    const ddst = Math.min(...goals.map(g => { const [gx,gy]=unK(g); return Math.abs(dx-gx)+Math.abs(dy-gy); }));
    // 残局收官：敌雷只剩 ≤1 颗时旗门将开，放大工兵排雷距离梯度
    let gain = 1;
    const cleared = me === 'R' ? st.blueMinesCleared : st.redMinesCleared;
    if (3 - cleared <= 1) gain = W.APPROACH_LAST_MINE_MUL;
    if (ddst < dsrc) return (dsrc - ddst) * W.APPROACH_K * gain;
    if (ddst > dsrc) return -(ddst - dsrc) * W.APPROACH_K * 0.5 * gain;
    return 0;
  }

  /* 炸弹追杀导向：找敌方已明、可碰（不在行营内）的最高子力目标；
   * 只认 ≥ 团长（500）的目标，避免炸弹被小子的近距离分牵着乱跑。
   * 返回值叠加在 _scorePlainMove 上；与 _approachBonus 同口径（靠近全额、远离半额罚）。 */
  _bombHuntBonus(st, src, dst, view) {
    if (!(W.BOMB_HUNT_K > 0)) return 0;
    const me = this._vw(st, view);
    let best = null, bestVal = 0;
    for (const [c, p] of st.cellPiece) {
      if (!p || p.side === me || !st.cellRevealed.get(c)) continue;
      if (isMine(p) || isFlag(p) || isBomb(p) || isCamp(st.board, c)) continue;
      const v = matval(p);
      if (v > bestVal) { bestVal = v; best = c; }
    }
    if (!best || bestVal < 500) return 0;
    const [sx, sy] = unK(src), [dx, dy] = unK(dst), [tx, ty] = unK(best);
    const dsrc = Math.abs(sx - tx) + Math.abs(sy - ty);
    const ddst = Math.abs(dx - tx) + Math.abs(dy - ty);
    const scale = Math.min(1.5, bestVal / 900);
    if (ddst < dsrc) return (dsrc - ddst) * W.BOMB_HUNT_K * scale;
    if (ddst > dsrc) return -(ddst - dsrc) * W.BOMB_HUNT_K * 0.5 * scale;
    return 0;
  }

  _softTargets(st, me) {
    if (!(W.PROBE_DENSITY_K > 0)) return [];
    if (this._probeSt !== st) {
      /* ⚠ 10-21 P2-2：这里是双重循环 n×n，开局 50 个暗格 = 2500 次迭代，
       *   而且每次迭代都调 unK() 做字符串拆分 —— _softTargets 经 _approachBonus
       *   在**每个走子候选**上被调用，单次 _ab 就是几百次 ⇒ 这是 tier-1 热点。
       *   半径 2 的曼哈顿邻域最多 13 格，预计算邻接表后降到 O(n×13)，
       *   顺带把每个隐格 50 次 unK 变成零次。 */
      const nb2 = radius2Table(st.board);
      const hidden = new Set();
      for (const [c, p] of st.cellPiece) if (p && !st.cellRevealed.get(c)) hidden.add(c);
      const dens = new Map();
      for (const c of hidden) {
        let n = 0;
        for (const d of nb2.get(c)) if (hidden.has(d)) n++;
        dens.set(c, n);
      }
      this._probeSt = st;
      this._dens = dens;
    }
    // ⚠ 10-16 第四轮 P0-2：旧实现在这里筛 `p.side !== me`，而 p.side 对暗子一样成立
    //   = 直接开图看哪一格是敌方暗子。混排棋盘下密度与阵营没有必然关系，
    //   「这一格属于谁」本身就是非公开信息 ⇒ 对所有暗格按密度排序即可。
    const out = [];
    for (const [c, p] of st.cellPiece) {
      if (!p || st.cellRevealed.get(c)) continue;
      out.push(c);
    }
    out.sort((a, b) => (this._dens.get(b) || 0) - (this._dens.get(a) || 0));
    return out.slice(0, W.PROBE_DENSITY_K);
  }

  _enemyMines(st, view) {
    const me = this._vw(st, view);        // 10-16：必须是「当前走子方」，不是 this.side
    const out = [];
    for (const [c, p] of st.cellPiece) {
      if (p && p.side !== me && isMine(p) && st.cellRevealed.get(c)) out.push(c);
    }
    return out;
  }

  /* 找对方已明军旗，dst 越近分越高；未明则不评估（避免噪音）。
   *
   * ⚠ 10-20 第六轮 P1-2（与 Python tl_ai._flag_approach 同源）：**带雷门门槛**。
   *   旧实现只按曼哈顿距离线性给分，中局（对方 3 雷一颗未清）时任何一枚子往旗堆
   *   方向挪一格就拿追旗分 —— 可此时旗根本扛不动（扛旗硬前提：对方 3 雷全清）。
   *   结果中盘 AI 就把兵力堆到旗区边上，放弃了真正该做的探雷/吃子。
   *   门槛 `cleared / 3`：清完全部 3 雷 → 全额；一颗没清 → 0。 */
  _flagApproach(st, dst, view) {
    const me = this._vw(st, view);        // 10-16：同上
    for (const [c, p] of st.cellPiece) {
      if (p && p.side !== me && isFlag(p) && st.cellRevealed.get(c)) {
        const cleared = me === 'R' ? st.blueMinesCleared : st.redMinesCleared;
        // 46 轮（用户第73步截图）：「扛旗还早，雷都没扫」——一颗雷没清时追旗毫无意义
        //   （旧版保底 0.25 让中局所有子往旗堆挪一格都有分，AI 在中盘就朝敌旗贴）。
        //   改为 cleared/3：0→0（不扫雷就不追旗）、1→1/3、2→2/3、3→1.0。
        //   唯一例外「旗在营边上」由营位战略值（_campStrategic 旗旁营 / ROOT_CAMP_FLAG_BIAS）
        //   单独计价，与本项无关 —— 占住旗旁行营始终有意义。
        const gate = cleared / 3;                // 0→0, 1→1/3, 2→2/3, 3→1.0
        const [dx, dy] = unK(dst), [fx, fy] = unK(c);
        const d = Math.abs(dx - fx) + Math.abs(dy - fy);
        return -d * W.FLAG_APPROACH_K * gate;
      }
    }
    return 0;
  }

  // 混排棋盘无阵营半区 → 逼近最近的"打得过"的敌方明子，避免无接触僵局
  /* ⚠ 10-20 第六轮 P2-2：旧实现硬编码 `side = st.currentSide`，不走 `_vw` 链路。
   *   搜索在**内部节点**会用对手视角调 `_scoreMove`，那时 currentSide 是对手 ——
   *   "逼近敌人"算成了"敌人逼近敌人"，符号直接反了，给每个内部节点掺 tempo bias。 */
  _zoneBias(st, src, dst, atk, view) {
    const side = this._vw(st, view);
    const [sx, sy] = unK(src), [dx, dy] = unK(dst);
    let enemies = [];
    for (const [c, p] of st.cellPiece) {
      // 01-01：行营内的敌明子不可被吃，不能当「逼近目标」——否则会把子往敌营边白送一格
      if (p && p.side !== side && st.cellRevealed.get(c) && !isCamp(st.board, c)) enemies.push(c);
    }
    if (atk && enemies.length) {
      const beat = enemies.filter(c => this._beatable(atk, st.cellPiece.get(c)));
      if (beat.length) enemies = beat;
    }
    if (!enemies.length) return 0;
    const md = (k, x, y) => { const [ex, ey] = unK(k); return Math.abs(ex - x) + Math.abs(ey - y); };
    const dSrc = Math.min(...enemies.map(k => md(k, sx, sy)));
    const dDst = Math.min(...enemies.map(k => md(k, dx, dy)));
    if (dDst < dSrc) return 6;
    if (dDst > dSrc) return -3;
    return 0;
  }

  /* ── 一步可达（公路邻格 / 铁路直行 / 工兵铁路拐弯）──
   *   与 movesFrom 同规则：公路邻格直接可达；铁路需起点终点都在铁路上且起点不在行营；
   *   普通子只能沿同一方向直行（中间格必须为空且不是行营）；工兵沿连通铁路网 BFS 且可拐弯。
   *   `to` 可以是暗格（用于「翻出来之后会不会被吃」的预测）——不要求 to 为空。 */
  _reachOne(st, from, piece, to) {
    if (from === to) return false;
    const roads = st.board.roads.get(from);
    if (roads && roads.has(to)) return true;
    if (!isRail(st.board, from) || !isRail(st.board, to) || isCamp(st.board, from)) return false;
    const [fx, fy] = unK(from), [tx, ty] = unK(to);
    if (isEngineer(piece)) {
      const seen = new Set([from]), stack = [from];
      while (stack.length) {
        const cur = stack.pop();
        for (const nx of st.board.rails.get(cur) || []) {
          if (nx === to) return true;
          if (seen.has(nx)) continue;
          seen.add(nx);
          if (isCamp(st.board, nx) || st.cellPiece.get(nx)) continue;
          stack.push(nx);
        }
      }
      return false;
    }
    if (fx !== tx && fy !== ty) return false;
    const dx = Math.sign(tx - fx), dy = Math.sign(ty - fy);
    let cx = fx, cy = fy;
    for (;;) {
      const cur = K(cx, cy), nx = K(cx + dx, cy + dy);
      const nb = st.board.rails.get(cur);
      if (!nb || !nb.has(nx)) return false;
      if (nx === to) return true;
      if (isCamp(st.board, nx) || st.cellPiece.get(nx)) return false;
      cx += dx; cy += dy;
    }
  }

  /* 反向攻击点：所有「一步能走到 pos 吃子」的空格（公路邻格 + 铁路同线/工兵连通网）。 */
  _attackSources(st, pos, piece) {
    const out = [];
    for (const nb of st.board.roads.get(pos) || []) {
      if (nb !== pos) out.push(nb);
    }
    if (isRail(st.board, pos)) {
      const [px, py] = unK(pos);
      if (isEngineer(piece)) {
        const seen = new Set([pos]), stack = [pos];
        while (stack.length) {
          const cur = stack.pop();
          for (const nx of st.board.rails.get(cur) || []) {
            if (seen.has(nx)) continue;
            seen.add(nx);
            out.push(nx);
            if (isCamp(st.board, nx) || st.cellPiece.get(nx)) continue;
            stack.push(nx);
          }
        }
      } else {
        for (const d of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          let cx = px, cy = py;
          for (;;) {
            const cur = K(cx, cy), nx = K(cx + d[0], cy + d[1]);
            const nb = st.board.rails.get(cur);
            if (!nb || !nb.has(nx)) break;
            if (isCamp(st.board, nx) || st.cellPiece.get(nx)) break;
            out.push(nx);
            cx += d[0]; cy += d[1];
          }
        }
      }
    }
    return out;
  }

  /* 翻格被反吃的期望损失（公开信息 + 信念池）：
   *   ① 一步威胁：敌明可动子这一步就能吃 pos（含铁路直行/工兵拐弯）→ 翻出弱己方子即白送；
   *   ② 两步威胁：敌子先走到某个「一步能吃 pos」的空格（如红师长 (0,7)→(0,8)，下一手吃 (0,9)）。
   *      按信念池里会被压过的己方暗子占比 × 其子力 = 期望损失；两步威胁打 REVEAL_THREAT2_DISCOUNT 折。
   *   行营内的翻子不可被吃 → 0。 */
  _revealThreat(st, pos, me) {
    if (isCamp(st.board, pos)) return 0;
    const opp = me === 'R' ? 'B' : 'R';
    const pool = this._pool(st);
    const tot = pool.nR + pool.nB || 1;
    let direct = 0, indirect = 0;
    for (const [c, q] of st.cellPiece) {
      if (!q || q.side !== opp || !st.cellRevealed.get(c) || !isMovable(q) || c === pos) continue;
      let disc = 1;
      if (!this._reachOne(st, c, q, pos)) {
        disc = 0;
        for (const m of this._attackSources(st, pos, q)) {
          if (m === c || st.cellPiece.get(m)) continue;
          if (this._reachOne(st, c, q, m)) { disc = W.REVEAL_THREAT2_DISCOUNT; break; }
        }
        if (!disc) continue;
      }
      let loss = 0;
      for (const rk in pool[me]) {
        const n = pool[me][rk];
        if (!n || rk === FLAG) continue;
        const out = combat(q, P(me, rk));
        /* 39 轮：翻出工兵被吃也按 ENG_STRATEGIC_VALUE 计价（唯一排雷钥匙，
         *   原 matval=110 被炸弹同归时 max(0,110−220)=0 完全漏算）。 */
        const v = rk === ENGINEER ? Math.max(matval({ rank: rk }), W.ENG_STRATEGIC_VALUE) : matval({ rank: rk });
        let l = 0;
        if (out === 'A') l = v;
        else if (out === 'X') l = Math.max(0, v - matval(q));
        if (l > 0) loss += (n / tot) * l;
      }
      if (disc === 1) direct += loss;
      else indirect = Math.max(indirect, loss * disc);   // 同一格最多被吃一次
    }
    return direct + indirect;
  }

  /* 敌方明工兵/炸弹的「可逃格数」（空格且一步可达）—— 逃生口越少越值得贴脸围猎。 */
  _escapeCount(st, from, q) {
    const tmp = [];
    movesFrom(st, q.side, from, q, tmp);
    let n = 0;
    for (const a of tmp) if (!st.cellPiece.get(a.dst)) n++;
    return n;
  }

  /* 翻格围猎奖励：pos 邻接敌方已明工兵/炸弹。工兵（唯一排雷钥匙）> 炸弹（大子杀手）；
   *   目标逃生口 ≤1（被堵死）再加码。 */
  _huntRevealBonus(st, pos, me) {
    const opp = me === 'R' ? 'B' : 'R';
    let b = 0;
    for (const nb of st.board.roads.get(pos) || []) {
      const q = st.cellPiece.get(nb);
      if (!q || q.side !== opp || !st.cellRevealed.get(nb) || !isMovable(q)) continue;
      if (isEngineer(q)) b = Math.max(b, W.REVEAL_HUNT_ENG + (this._escapeCount(st, nb, q) <= 1 ? 8 : 0));
      else if (isBomb(q)) b = Math.max(b, W.REVEAL_HUNT_BOMB);
    }
    return b;
  }

  /* 走子围猎位差：dst 比 src 更接近敌方已明工兵/炸弹（曼哈顿），且子力能压过它 → 奖励。
   *   让搜索在「下一步就能吃敌工兵/炸弹」的逼近走法上有梯度（多步推理）。 */
  _huntApproach(st, src, dst, atk, view) {
    if (!(W.HUNT_APPROACH_K > 0)) return 0;
    if (!isMovable(atk)) return 0;
    const me = this._vw(st, view);
    const [sx, sy] = unK(src), [dx, dy] = unK(dst);
    let best = 0;
    for (const [c, q] of st.cellPiece) {
      if (!q || q.side === me || !st.cellRevealed.get(c) || !isMovable(q)) continue;
      if (!isEngineer(q) && !isBomb(q)) continue;
      if (isCamp(st.board, c)) continue;
      if (combat(atk, q) !== 'A') continue;          // 只有真打得过才去逼近
      const [tx, ty] = unK(c);
      const dsrc = Math.abs(sx - tx) + Math.abs(sy - ty);
      const ddst = Math.abs(dx - tx) + Math.abs(dy - ty);
      if (ddst < dsrc) best = Math.max(best, (dsrc - ddst) * (isEngineer(q) ? 1.2 : 1));
    }
    return best * W.HUNT_APPROACH_K;
  }

  /* 静态：victimSide 的「悬子」子力损失总和 —— 已翻明、可动、不在行营（营内不可被吃）、
   *   非军旗，且被对手某个已翻明可动子**一步**可吃/可换（含铁路直行/工兵拐弯）。
   *   这是「多想几步」的静态落点：逼近后敌人逃不掉/来不及救，评估层立刻看见。
   *   ⚠ 16 轮：旧版只认 combat==='A'（被单吃），漏掉「被炸/被换」——
   *   我方司令贴着敌明炸弹（X 同归于尽，损失 900−220=680）不算悬子 ⇒ 叶子里
   *   看不见这个威胁；对称地，我方炸弹能一步炸敌司令（敌损失 680）也不加分。
   *   现按 ·损失· 计价：A → 整枚子力；X → max(0, 被吃者 − 攻击者)（e 必须 canHit 资格）；D → 0。
   *   ⚠ 量纲修复（16 轮）：旧版直接返回 matval（司令 900）×K0.5 = 450 分，
   *   而 evaluate 的子力项是 _hval（司令 22.7 分）—— 悬子项是子力项的 20 倍，
   *   评估量纲失真（例：排长贴炸弹 +85 分收益 ≫ 真子力账 +4.3）。
   *   与明/暗子力同用 _hval ⇒ 司令悬着 = −11.4（半个司令），量级正确。 */
  _hangingValue(st, victimSide) {
    const revs = [];
    for (const [c, p] of st.cellPiece) {
      if (p && st.cellRevealed.get(c) && isMovable(p)) revs.push([c, p]);
    }
    /* 39 轮：工兵稀缺溢价（双方合计剩余雷数加权，严格对称 ⇒ 换边取负仍零和）。
     *   旧口径工兵 _hval 仅 3.78，被团长吃罚 1.89、被炸弹碰 out='X' 取
     *   max(0,3.78−6.56)=0 完全漏算；而 EVAL_ENGINEER 资源项值 14~28。 */
    const engExtra = W.HANG_ENG_SCARCE
      ? W.HANG_ENG_SCARCE * (1 + (6 - st.redMinesCleared - st.blueMinesCleared) / 6) : 0;
    let total = 0;
    for (const [c, p] of revs) {
      /* 炸弹豁免（与 _threatenedAt 同口径）：进攻性消耗品，先手炸大子/司令优先，
       *   不该因「被敌贴脸」在悬子账里鼓励炸弹躲藏。 */
      if (p.side !== victimSide || isCamp(st.board, c) || isFlag(p) || isBomb(p)) continue;
      const pv = this._hval(p.rank) + (isEngineer(p) ? engExtra : 0);
      let loss = 0;
      for (const [ec, e] of revs) {
        if (e.side === victimSide) continue;
        const out = combat(e, p);
        if (out === 'D') continue;
        if (out === 'X' && !canHit(e, p)) continue;    // 例：连长不能主动碰炸弹
        const ev = this._hval(e.rank) + (isEngineer(e) ? engExtra : 0);
        const l = out === 'A' ? pv : Math.max(0, pv - ev);
        if (l <= loss) continue;
        if (this._reachOne(st, ec, e, c)) loss = l;
      }
      total += loss;
    }
    /* 39 轮：补「2 步滑威胁」的叶子悬子罚（38 轮起根层 FLEE/ENTER 用 _threatCover，
     *   叶子悬子账仍只用 _reachOne 一步 ⇒ 深层搜索对隔行营拐弯压境的炸弹/大子无感）。 */
    if (W.HANG_THREAT2_K) {
      const s2 = this._threatCover(st, victimSide).step2;
      const k2 = W.HANG_THREAT2_K / (W.EVAL_HANGING_K || 1);
      for (const [c, srcs] of s2 || []) {
        const p = st.cellPiece.get(c);
        if (!p || p.side !== victimSide || isCamp(st.board, c) || isFlag(p) || isBomb(p)) continue;
        const pv = this._hval(p.rank) + (isEngineer(p) ? engExtra : 0);
        let l2 = 0;
        for (const e of srcs) {
          const out = combat(e, p);
          if (out === 'D' || (out === 'X' && !canHit(e, p))) continue;
          const ev = this._hval(e.rank) + (isEngineer(e) ? engExtra : 0);
          const l = out === 'A' ? pv : Math.max(0, pv - ev);
          if (l > l2) l2 = l;
        }
        total += l2 * k2;
      }
    }
    return total;
  }

  _beatable(atk, dfn) {
    if (isFlag(dfn)) return true;
    if (isMine(dfn)) return isEngineer(atk) || isBomb(atk);
    if (isBomb(atk)) return true;
    return mval(atk) > mval(dfn);
  }
}

/* ─────────────── 自博弈（用于回归测试） ─────────────── */
function playMatch(seed, turnsCap, drawLimit) {
  turnsCap = turnsCap || 800;
  drawLimit = (drawLimit === undefined ? 50 : drawLimit);
  const layout = demoLayout();
  const st = newState(layout, drawLimit);
  initialSetup(st, mulberry32(seed));
  const red  = new HeuristicAI('R', mulberry32(seed * 2 + 1));
  const blue = new HeuristicAI('B', mulberry32(seed * 2 + 2));
  let failStreak = 0;
  for (let i = 0; i < turnsCap; i++) {
    if (st.winner || st.draw) break;
    const who = st.currentSide === 'R' ? red : blue;
    const act = who.choose(st);
    if (!act) { st.winner = st.currentSide === 'R' ? 'B' : 'R'; break; }
    const r = applyAction(st, st.currentSide, act);
    if (!r.ok) {
      // 10-16 修复项八（JS 版）：legal_actions 生成的动作被 apply_action 拒绝 = 引擎规则不一致。
      //   原来直接判负会把这种 bug 伪装成一次正常输局。这里必须先留下可诊断的完整现场：
      //   Node/命令行下 console.error 会打到 stderr（benchmark 立刻可见），浏览器里进控制台。
      //   UI 场景下不抛异常（避免整页白屏），退化为判负，但错误信息足够定位。
      console.error('[tl_engine] 非法动作未被 legal_actions 过滤 →', {
        side: st.currentSide, act, reason: r.msg, failStreak: failStreak + 1,
      });
      if (++failStreak >= 5) { st.winner = st.currentSide === 'R' ? 'B' : 'R'; break; }
      continue;
    }
    failStreak = 0;
    if (!st.winner && !st.draw) endOfTurn(st);
  }
  return st;
}

/* ─────────────── 导出 ─────────────── */
const API = {
  RANK_VALUE, PIECE_SETUP, PIECE_MAX, RANK_ORDER, SHORT, SIDE_CN,
  BOMB, MINE, FLAG, ENGINEER,
  K, unK, mulberry32, shuffle,
  P, isBomb, isMine, isFlag, isEngineer, isMovable, pieceValue, mval, MATERIAL_VALUE,
  makeBoard, isCamp, isRail,
  newState, initialSetup, legalActions, applyAction, endOfTurn, combat, checkStrengthWin, checkSearchStrengthWin,
  agreeDraw, REPEAT_LIMIT, CHASE_LIMIT,
  demoLayout, HeuristicAI, W, playMatch, pieceInventory, cloneState, hiddenPool, makeBelief,
  hiddenBelief, bombStatus, INFO_WEIGHT,
};
if (typeof module !== 'undefined' && module.exports) module.exports = API;
else global.TL = API;

})(typeof window !== 'undefined' ? window : globalThis);
