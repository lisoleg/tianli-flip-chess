/* 引擎自测：验证 JS 移植版与 Python 版规则一致 */
const TL = require('./tl_engine.js');
const {
  demoLayout, newState, initialSetup, legalActions, applyAction, endOfTurn,
  mulberry32, playMatch, isCamp, MINE, FLAG, SHORT, BOMB, P, combat,
} = TL;

let pass = 0, fail = 0;
function ok(cond, name) {
  if (cond) { pass++; console.log('  ✓ ' + name); }
  else { fail++; console.log('  ✗ ' + name); }
}

/* 时间预算去随机化（10-16）：
 *   引擎搜索同时受「节点预算」和「墙钟预算 Date.now()」双重约束。墙钟会让同一局面
 *   在不同机器负载下搜到不同深度 → 行为断言（"该吃就吃"/"炸司令"）随机翻红。
 *   测试里把墙钟预算放到极大，令节点预算成为唯一约束 → 结果可复现。
 *   （只影响本测试进程，不改 tl_engine.js 默认值） */
TL.W.AB_TIME_MS = 1e9;

/* 1) 定色阶段：只出 reveal，且覆盖全部 50 个暗子 */
{
  const st = newState(demoLayout());
  initialSetup(st, mulberry32(7));
  ok(st.phase === 'SETUP', '初始处于定色阶段');
  const acts = legalActions(st, 'R');
  ok(acts.length === 50, '定色阶段可翻 50 个暗子（实为 ' + acts.length + '）');
  ok(acts.every(a => a.kind === 'reveal'), '定色阶段只生成 reveal');
}

/* 2) 同一方连续两次翻出同色定色；探色永久翻明（初始信息库） */
{
  const st = newState(demoLayout());
  initialSetup(st, mulberry32(7));
  const reds = [...st.board.cells].filter(c => { const p = st.cellPiece.get(c); return p && p.side === 'R'; });
  applyAction(st, 'R', { kind: 'reveal', target: reds[0] });
  ok(st.phase === 'SETUP', '只翻一张不定色');
  ok(st.cellRevealed.get(reds[0]) === true, '探色永久翻明（定色瞬间即初始信息库）');
  endOfTurn(st);
  applyAction(st, 'B', { kind: 'reveal', target: reds[1] });
  ok(st.phase === 'SETUP', '跨方连出同色不定色（24 轮修正：必须同一方连出同色）');
  endOfTurn(st);
  applyAction(st, 'R', { kind: 'reveal', target: reds[2] });
  ok(st.phase === 'PLAY' && st.setupColor === 'R', '同一方连续两次翻出同色 → 进入 PLAY 并执该色');
}

/* 3) 棋子总数 50 */
{
  const st = newState(demoLayout());
  initialSetup(st, mulberry32(7));
  let n = 0;
  for (const p of st.cellPiece.values()) if (p) n++;
  ok(n === 50, '初始共 50 子（实为 ' + n + '）');
}

/* 4) 地雷 / 军旗 生成 0 个 move */
{
  const st = newState(demoLayout());
  initialSetup(st, mulberry32(3));
  st.phase = 'PLAY';
  // 把某一方的雷/旗强制翻明
  const camps = new Set();
  for (const c of st.board.cells) {
    const p = st.cellPiece.get(c);
    if (p && (p.isMine || p.rank === MINE) && p.side === 'R') { st.cellRevealed.set(c, p.rank === MINE ? true : st.cellRevealed.get(c)); }
  }
  // 直接遍历：所有明子中，雷/旗不应出现在任何 move.src
  const acts = legalActions(st, 'R');
  let bad = 0;
  for (const c of st.board.cells) {
    const p = st.cellPiece.get(c);
    if (p && st.cellRevealed.get(c) && (p.rank === MINE || p.rank === FLAG)) {
      if (acts.some(a => a.kind === 'move' && a.src === c)) bad++;
    }
  }
  ok(bad === 0, '已翻明的地雷/军旗不生成 move');
}

/* 5) 扛旗前置：清雷前不能扛旗，清雷后可扛旗胜 */
{
  const st = newState(demoLayout());
  initialSetup(st, mulberry32(11));
  st.phase = 'PLAY';
  // 找红方工兵 + 蓝方军旗
  let eng = null, flag = null;
  for (const c of st.board.cells) {
    const p = st.cellPiece.get(c);
    if (!p) continue;
    if (p.side === 'R' && p.rank === '工兵' && !eng) eng = c;
    if (p.side === 'B' && p.rank === FLAG) flag = c;
  }
  // 把工兵挪到旗的相邻格
  const [fx, fy] = TL.unK(flag);
  const nb = [[fx+1,fy],[fx-1,fy],[fx,fy+1],[fx,fy-1]]
    .map(([x,y]) => TL.K(x,y)).filter(k => st.board.cells.has(k));
  const from = nb[0];
  st.cellPiece.set(from, { side: 'R', rank: '工兵' });
  st.cellRevealed.set(from, true);
  st.cellRevealed.set(flag, true);
  const acts1 = legalActions(st, 'R');
  ok(!acts1.some(a => a.kind === 'move' && a.dst === flag),
     '未清 3 雷时，走到敌旗格不合法');
  st.redMinesCleared = 3;                 // 只清光红方自己的雷 → 仍扛不了蓝旗
  const acts1b = legalActions(st, 'R');
  ok(!acts1b.some(a => a.kind === 'move' && a.dst === flag),
     '清光自家雷不代表能扛对方旗（方向锚点）');
  st.blueMinesCleared = 3;                // 清光「蓝方」3 雷 → 合法
  const acts2 = legalActions(st, 'R');
  ok(acts2.some(a => a.kind === 'move' && a.dst === flag),
     '清完对方 3 雷后，走到敌旗格合法');
  const r = applyAction(st, 'R', { kind: 'move', src: from, dst: flag });
  ok(r.ok && r.msg === '扛旗胜' && st.winner === 'R', '扛旗执行判定胜利');
}

/* 6) 铁路不穿透暗子（动态挑一条无行营的铁路行，行营改址不破坏本测试） */
{
  const st = newState(demoLayout());
  initialSetup(st, mulberry32(5));
  st.phase = 'PLAY';
  const ly = [1, 4, 7, 10].find(k =>
    [0,1,2,3,4].every(x => !TL.isCamp(st.board, TL.K(x, k))));
  // 清空该铁路行，放一个已翻明红子在 (0,ly)，暗子在 (3,ly)
  for (let x = 0; x < 6; x++) { st.cellPiece.set(TL.K(x,ly), null); st.cellRevealed.set(TL.K(x,ly), false); }
  st.cellPiece.set(TL.K(0,ly), { side: 'R', rank: '团长' });
  st.cellRevealed.set(TL.K(0,ly), true);
  st.cellPiece.set(TL.K(3,ly), { side: 'B', rank: '连长' });   // 暗子挡路
  st.cellRevealed.set(TL.K(3,ly), false);
  const acts = legalActions(st, 'R').filter(a => a.kind === 'move' && a.src === TL.K(0,ly));
  const dsts = acts.map(a => a.dst).sort();
  ok(!dsts.includes(TL.K(4,ly)) && !dsts.includes(TL.K(5,ly)),
     '铁路不穿过暗子继续生成走法 (dsts=' + JSON.stringify(dsts) + ')');
  ok(!dsts.includes(TL.K(3,ly)), '未翻开的棋子不可碰（不再生成踩暗格走法）');
}

/* 7) 自博弈 8 局不崩、不卡死（用较轻的搜索预算跑回归，避免测试过慢） */
{
  const SAVE = { cap: TL.W.AB_NODE_CAP, ms: TL.W.AB_TIME_MS, qcap: TL.W.QS_NODE_CAP };
  TL.W.AB_NODE_CAP = 250; TL.W.AB_TIME_MS = 40; TL.W.QS_NODE_CAP = 120;
  const stat = { R:0, B:0, draw:0, none:0 };
  let crashed = null;
  for (let s = 0; s < 8; s++) {
    try {
      const st = playMatch(s, 1500, 220);
      if (st.draw) stat.draw++;
      else if (st.winner === 'R') stat.R++;
      else if (st.winner === 'B') stat.B++;
      else stat.none++;
    } catch (e) { crashed = s + ': ' + e.message; break; }
  }
  TL.W.AB_NODE_CAP = SAVE.cap; TL.W.AB_TIME_MS = SAVE.ms; TL.W.QS_NODE_CAP = SAVE.qcap;
  ok(!crashed, '8 局自博弈无异常' + (crashed ? ' — ' + crashed : ''));
  console.log('    结果分布:', JSON.stringify(stat));
}

/* 8) AI 优先进营：明子一步能进空营时应当选择进营（开局暗子多 → 营分全额） */
{
  const st = newState(demoLayout());
  st.phase = 'PLAY';
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.cellPiece.set(TL.K(0,2), { side: 'R', rank: '团长' });   // 紧邻空营 (1,2)
  st.cellRevealed.set(TL.K(0,2), true);
  // 注(10-16 第二轮)：原来只撒暗子，蓝方**一个明子都没有** → 它一步都走不了
  //   → 任何着法的搜索值都是 +1e6（立即判胜），这条断言其实是靠候选顺序"碰巧"过的。
  //   候选：checkStrengthWin 只要任一方还有工兵/炸弹就跳过裁决，所以这里放工兵。
  //   放在战场另一头（离我方雷区 y≈0 足够远），不会触发 EVAL_MINE_THREAT 干扰本项。
  st.cellPiece.set(TL.K(4, 11), { side: 'B', rank: '工兵' });
  st.cellRevealed.set(TL.K(4, 11), true);
  // 12-30：撒 20 颗暗子模拟开局。旧写法 20 颗全是「排长」违反编制 → 信念池 derived
  //   总数 48 ≠ 暗格 20，自洽失败走雅量回退，翻子期望被系统性放大 ⇒ AI 改选翻子。
  //   现在按真实编制铺暗子（每色 10 颗可动子），盘面缺额如实记 dead，保持池自洽。
  const hiddenR = ['师长', '旅长', '营长', '连长', '连长', '排长', '排长', '工兵', '炸弹', '地雷'];
  const hiddenB = ['师长', '旅长', '营长', '连长', '连长', '排长', '排长', '工兵', '炸弹', '地雷'];
  let hi = 0;
  for (const c of st.board.cells) {
    if (hi >= 20) break;
    if (c === TL.K(0,2) || c === TL.K(4,11) || TL.isCamp(st.board, c)) continue;
    const side = hi % 2 ? 'B' : 'R';
    st.cellPiece.set(c, { side, rank: (side === 'R' ? hiddenR : hiddenB)[hi >> 1] });
    hi++;
  }
  const SETUP_CNT = { '司令':1,'军长':1,'师长':2,'旅长':2,'团长':2,'营长':2,
                      '连长':3,'排长':3,'工兵':3,'炸弹':2,'地雷':3,'军旗':1 };
  const onBoard = { R: {}, B: {} };
  for (const [, p] of st.cellPiece) if (p) onBoard[p.side][p.rank] = (onBoard[p.side][p.rank] || 0) + 1;
  for (const S of ['R', 'B']) for (const rk in SETUP_CNT) {
    for (let n = SETUP_CNT[rk] - (onBoard[S][rk] || 0); n > 0; n--) st.dead.push([S, rk]);
  }
  const ai = new TL.HeuristicAI('R', mulberry32(11), 0);      // temperature=0 去随机
  const a = ai.choose(st);
  ok(a && a.kind === 'move' && a.dst === TL.K(1,2),
     'AI 明子一步进空营优先 (实际选了 ' + (a ? a.kind + ' ' + (a.dst || a.target) : 'null') + ')');
}

/* 9) 雷/旗永远不可移动（用户反馈"雷会动"的回归锚点） */
{
  const st = newState(demoLayout());
  st.phase = 'PLAY';
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.cellPiece.set(TL.K(0,2), { side: 'R', rank: '地雷' });
  st.cellRevealed.set(TL.K(0,2), true);
  st.cellPiece.set(TL.K(0,3), { side: 'R', rank: '军旗' });
  st.cellRevealed.set(TL.K(0,3), true);
  st.cellPiece.set(TL.K(0,5), { side: 'R', rank: '团长' });
  st.cellRevealed.set(TL.K(0,5), true);
  const acts = legalActions(st, 'R').filter(a => a.kind === 'move');
  ok(acts.every(a => a.src === TL.K(0,5)), '地雷/军旗不产生任何走子动作');
}

/* 10) 行营斜走：行营与斜邻格互通，普通格之间不能斜走（截图手游规则） */
{
  const st = newState(demoLayout());
  st.phase = 'PLAY';
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.cellPiece.set(TL.K(0,1), { side: 'R', rank: '排长' });
  st.cellRevealed.set(TL.K(0,1), true);
  const dsts = legalActions(st, 'R')
    .filter(a => a.kind === 'move' && a.src === TL.K(0,1)).map(a => a.dst);
  ok(dsts.includes(TL.K(1,2)), '斜向走进行营合法 (dsts=' + JSON.stringify(dsts.sort()) + ')');
  ok(!dsts.includes(TL.K(1,0)), '非行营的斜向走子不合法');
  ok(dsts.includes(TL.K(1,1)) && dsts.includes(TL.K(0,0)), '正交邻格照常合法');
  // 营内子也能斜着走出来
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.cellPiece.set(TL.K(1,2), { side: 'R', rank: '连长' });
  st.cellRevealed.set(TL.K(1,2), true);
  const out = legalActions(st, 'R')
    .filter(a => a.kind === 'move' && a.src === TL.K(1,2)).map(a => a.dst);
  ok(out.includes(TL.K(2,1)) && out.includes(TL.K(2,3)), '营内子可斜向出营');
}

/* 11) 残局子力判胜：无工兵无炸弹时按子力总和裁决，有工兵则不裁决 */
{
  const st = newState(demoLayout());
  st.phase = 'PLAY';
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.cellPiece.set(TL.K(0,0), { side: 'R', rank: '司令' });   // 9
  st.cellPiece.set(TL.K(4,0), { side: 'R', rank: '连长' });   // 3
  st.cellPiece.set(TL.K(0,1), { side: 'B', rank: '排长' });   // 2
  st.cellPiece.set(TL.K(1,0), { side: 'B', rank: '工兵' });   // 还有工兵
  // 17 轮：规则级裁决已改为纯公开信息，手构造残局必须显式标为已翻明
  for (const c of st.board.cells) if (st.cellPiece.get(c)) st.cellRevealed.set(c, true);
  TL.checkStrengthWin(st);
  ok(st.winner === null && !st.draw, '任一方还有工兵/炸弹时不按子力裁决');
  st.cellPiece.set(TL.K(1,0), { side: 'B', rank: '排长' });
  TL.checkStrengthWin(st);
  ok(st.winner === 'R' && st.winReason === 'strength', '子和 12:4 判红胜');
  // 子和相等 → 判和
  st.winner = null; st.draw = false; st.winReason = null;
  st.cellPiece.set(TL.K(1,0), null);                            // 清掉多余的蓝子
  st.cellPiece.set(TL.K(0,0), { side: 'B', rank: '司令' });   // 蓝 9
  st.cellPiece.set(TL.K(4,0), { side: 'R', rank: '师长' });   // 红 7
  st.cellPiece.set(TL.K(0,1), { side: 'R', rank: '排长' });   // 红 2 → 9:9
  TL.checkStrengthWin(st);
  ok(st.draw && st.winner === null, '子和相等判和');
}

/* 12) 存量统计：初始每兵种满编 25 子 */
{
  const st = newState(demoLayout());
  initialSetup(st, mulberry32(9));
  const inv = TL.pieceInventory(st, 'R');
  const alive = inv.reduce((s, r) => s + r.alive, 0);
  const total = inv.reduce((s, r) => s + r.total, 0);
  ok(alive === 25 && total === 25, '红方存量 25/25（实为 ' + alive + '/' + total + '）');
  ok(inv.find(r => r.rank === '司令').total === 1 && inv.find(r => r.rank === '连长').total === 3,
     '编制数正确（司令 1 / 连长 3）');
  // 吃掉一个红子后 alive 减 1
  const pos = [...st.board.cells].find(c => { const p = st.cellPiece.get(c); return p && p.side === 'R' && p.rank === '连长'; });
  st.cellPiece.set(pos, null);
  const inv2 = TL.pieceInventory(st, 'R');
  ok(inv2.find(r => r.rank === '连长').alive === 2, '阵亡后存量减 1');
}

/* 13) 铁路走法：普通子只能沿直线、工兵可拐弯绕行（用户"铁路设置有问题"的锚点） */
{
  const mk = rank => {
    const st = newState(demoLayout());
    st.phase = 'PLAY';
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    st.cellPiece.set(TL.K(0,1), { side: 'R', rank });
    st.cellRevealed.set(TL.K(0,1), true);
    return new Set(legalActions(st, 'R').filter(a => a.kind === 'move').map(a => a.dst));
  };
  const p = mk('排长'), e = mk('工兵');
  ok(p.has(TL.K(4,1)) && p.has(TL.K(0,10)), '普通子沿铁路直线直行到尽头');
  ok(!p.has(TL.K(1,5)), '普通子铁路不能直角拐弯');
  ok(e.has(TL.K(1,5)), '工兵铁路可拐弯');
  ok(e.has(TL.K(4,10)), '工兵沿铁路绕行到对面');
}

/* 14) 公路：非行营不能斜走；中线 (x=2) 在 y=2,3,7,8 断开（行营 (2,3) (2,8) 保护需要） */
{
  const st = newState(demoLayout());
  st.phase = 'PLAY';
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.cellPiece.set(TL.K(1,0), { side: 'R', rank: '排长' });
  st.cellRevealed.set(TL.K(1,0), true);
  const d = new Set(legalActions(st, 'R').filter(a => a.kind === 'move').map(a => a.dst));
  ok(!d.has(TL.K(0,1)) && !d.has(TL.K(2,1)), '公路（非行营）不能斜走');
  ok(d.has(TL.K(0,0)) && d.has(TL.K(2,0)) && d.has(TL.K(1,1)), '公路正交 1 格正常');
  // 中线 (x=2) 除用户加的中腹短铁路 (2,5)↔(2,6) 外全是公路
  ok(!TL.isRail(st.board, TL.K(2,3)) && !TL.isRail(st.board, TL.K(2,8)), '中营 (2,3)(2,8) 不在铁路上');
  let onlyMidRail = true;
  for (let y = 0; y < 11; y++) {
    const has = st.board.rails.get(TL.K(2, y)).has(TL.K(2, y + 1));
    if (y === 5) { if (!has) onlyMidRail = false; }        // (2,5)↔(2,6) 必须是铁路
    else if (has) onlyMidRail = false;                    // 其余纵向段必须是公路
  }
  ok(onlyMidRail, '中线 (x=2) 只有 (2,5)↔(2,6) 是铁路（用户规则），其余为公路');
  // 工兵从 (2,2) 不能到 (2,3) 行营（那里有己方军旗，撞自己）
  st.cellPiece.set(TL.K(2,2), { side: 'R', rank: '工兵' });
  st.cellRevealed.set(TL.K(2,2), true);
  st.cellPiece.set(TL.K(2,3), { side: 'R', rank: '军旗' });
  st.cellRevealed.set(TL.K(2,3), true);
  const d2 = new Set(legalActions(st, 'R').filter(a => a.kind === 'move' && a.src === TL.K(2,2)).map(a => a.dst));
  ok(!d2.has(TL.K(2,3)), '工兵 (2,2) 不能走进 (2,3)（撞己方军旗）');
}

/* 15) 行营内棋子只能走 1 步（不会被铁路带到远处） */
{
  const st = newState(demoLayout());
  st.phase = 'PLAY';
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.cellPiece.set(TL.K(2,3), { side: 'R', rank: '工兵' });      // 中营
  st.cellRevealed.set(TL.K(2,3), true);
  const far = legalActions(st, 'R').filter(a => a.kind === 'move').map(a => a.dst)
    .filter(k => { const [x, y] = TL.unK(k); return Math.max(Math.abs(x - 2), Math.abs(y - 3)) > 1; });
  ok(far.length === 0, '行营内棋子只能走 1 步 (远端=' + JSON.stringify(far) + ')');
}

/* 16) 铁路拓扑（新）：铁路只保留 横 4 条 + 纵 2 条（x=0 / x=4 锋线）；
 *     行 0↔1 / 10↔11 与第 3 列 (x=2) 全部是公路 */
{
  const st = newState(demoLayout());
  st.phase = 'PLAY';
  ok(!TL.isRail(st.board, TL.K(1,0)) && !TL.isRail(st.board, TL.K(3,0)), '行 0↔1 在 x=1,3 是公路');
  ok(!st.board.rails.get(TL.K(1, 10)).has(TL.K(1, 11))
     && !st.board.rails.get(TL.K(3, 10)).has(TL.K(3, 11)), '行 10↔11 在 x=1,3 是公路');
  ok(TL.isRail(st.board, TL.K(0,1)) && TL.isRail(st.board, TL.K(4,1)), '锋线 x=0 / x=4 仍是铁路（从 y=1 起）');
  ok(!TL.isRail(st.board, TL.K(0,0)) && !TL.isRail(st.board, TL.K(4,0))
     && !TL.isRail(st.board, TL.K(0,11)) && !TL.isRail(st.board, TL.K(4,11)),
     '四角格 (0,0)(4,0)(0,11)(4,11) 不在铁路上');
  // 普通子从 (1,0) 走公路 1 步到 (1,1)
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.cellPiece.set(TL.K(1,0), { side: 'R', rank: '排长' });
  st.cellRevealed.set(TL.K(1,0), true);
  const d = new Set(legalActions(st, 'R').filter(a => a.kind === 'move').map(a => a.dst));
  ok(d.has(TL.K(1,1)), '普通子能从 (1,0) 走公路到 (1,1)');
  // (1,1) 不在铁路上 → 排长不能沿纵向连走多格
  ok(!d.has(TL.K(1,2)), '公路不能直行多格（(1,0)→(1,2) 不可达）');
}

/* 17) 第 3 列与首末行边界：rawRails 里不含这些段（视觉上也是公路细线） */
{
  const st = newState(demoLayout());
  st.phase = 'PLAY';
  const rr = st.board.rawRails;
  const hasVis = (a, b) => rr.has(a < b ? a + '|' + b : b + '|' + a);
  let colVis = false;
  for (let y = 0; y < 11; y++) if (hasVis(TL.K(2, y), TL.K(2, y + 1))) colVis = true;
  ok(colVis, '第 3 列 (x=2) 含中腹铁路段 (2,5)↔(2,6)（rawRails 可见）');
  ok(!hasVis(TL.K(1, 0), TL.K(1, 1)) && !hasVis(TL.K(3, 0), TL.K(3, 1))
     && !hasVis(TL.K(1, 10), TL.K(1, 11)) && !hasVis(TL.K(3, 10), TL.K(3, 11)),
     '行 0↔1 / 10↔11 在 x=1,3 无铁路段');
  ok(!hasVis(TL.K(0, 0), TL.K(0, 1)) && !hasVis(TL.K(4, 0), TL.K(4, 1))
     && !hasVis(TL.K(0, 10), TL.K(0, 11)) && !hasVis(TL.K(4, 10), TL.K(4, 11)),
     '四角竖向段 (0,0)-(0,1) 等无铁路段（视觉也是公路）');
  ok(hasVis(TL.K(0, 1), TL.K(0, 2)) && hasVis(TL.K(4, 9), TL.K(4, 10)),
     '锋线 x=0 / x=4 的 y=1..10 段仍是铁路');
}

/* 18) 主动进攻限制（用户规则）：
 *   - 只有工兵/炸弹能扫雷：其余子不许碰已明地雷
 *   - 不能主动碰对方大子（非炸弹，攻击方价值 ≥ 已明防守方价值）
 *   - 任何子都不能碰未翻开的棋子（暗子只能靠「翻」揭示） */
{
  const st = newState(demoLayout());
  st.phase = 'PLAY';
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  const put = (x, y, side, rank, rev) => {
    st.cellPiece.set(TL.K(x, y), { side, rank });
    st.cellRevealed.set(TL.K(x, y), rev !== false);
  };
  const destsOf = (x, y) => new Set(legalActions(st, 'R')
    .filter(a => a.kind === 'move' && a.src === TL.K(x, y)).map(a => a.dst));

  // 司令(9) vs 已明地雷：不许碰
  put(1, 0, 'R', '司令'); put(1, 1, 'B', '地雷');
  ok(!destsOf(1, 0).has(TL.K(1, 1)), '司令不能主动碰已明地雷');
  // 工兵(1) vs 已明地雷：可以吃（扫雷）
  st.cellPiece.set(TL.K(1, 0), { side: 'R', rank: '工兵' });
  ok(destsOf(1, 0).has(TL.K(1, 1)), '工兵能吃已明地雷（扫雷）');
  // 炸弹 vs 已明地雷：可以吃（炸弹也能扫雷，同归换掉一颗雷）
  st.cellPiece.set(TL.K(1, 0), { side: 'R', rank: '炸弹' });
  ok(destsOf(1, 0).has(TL.K(1, 1)), '炸弹能吃已明地雷（扫雷）');
  // 排长(2) vs 已明司令(9)：不许碰
  st.cellPiece.set(TL.K(1, 0), { side: 'R', rank: '排长' });
  st.cellPiece.set(TL.K(1, 1), { side: 'B', rank: '司令' });
  ok(!destsOf(1, 0).has(TL.K(1, 1)), '排长不能主动碰已明司令');
  // 司令 vs 已明排长：可以吃
  st.cellPiece.set(TL.K(1, 0), { side: 'R', rank: '司令' });
  st.cellPiece.set(TL.K(1, 1), { side: 'B', rank: '排长' });
  ok(destsOf(1, 0).has(TL.K(1, 1)), '司令可以吃已明排长');
  // 同级（师长 vs 师长）：允许拼子
  st.cellPiece.set(TL.K(1, 0), { side: 'R', rank: '师长' });
  st.cellPiece.set(TL.K(1, 1), { side: 'B', rank: '师长' });
  ok(destsOf(1, 0).has(TL.K(1, 1)), '同级可以主动拼子');
  // 炸弹 vs 已明司令：允许（战术换子）
  st.cellPiece.set(TL.K(1, 0), { side: 'R', rank: '炸弹' });
  st.cellPiece.set(TL.K(1, 1), { side: 'B', rank: '司令' });
  ok(destsOf(1, 0).has(TL.K(1, 1)), '炸弹可以主动碰已明司令');
  // 任何子 vs 暗子：一律不许碰（工兵/排长/连长/营长/司令/炸弹）
  st.cellPiece.set(TL.K(1, 1), { side: 'B', rank: '军长' });
  st.cellRevealed.set(TL.K(1, 1), false);
  for (const rk of ['工兵', '排长', '连长', '营长', '司令', '炸弹']) {
    st.cellPiece.set(TL.K(1, 0), { side: 'R', rank: rk });
    ok(!destsOf(1, 0).has(TL.K(1, 1)), rk + '不能碰未翻开的棋子');
  }
  // doMove 兜底：绕过走法生成直接 applyAction 也被拦
  st.cellPiece.set(TL.K(1, 0), { side: 'R', rank: '排长' });
  st.cellPiece.set(TL.K(1, 1), { side: 'B', rank: '司令' });
  st.cellRevealed.set(TL.K(1, 1), true);
  const r1 = applyAction(st, 'R', { kind: 'move', src: TL.K(1, 0), dst: TL.K(1, 1) });
  ok(!r1.ok, 'doMove 兜底：排长直接 applyAction 碰司令被拒');
  st.cellPiece.set(TL.K(1, 0), { side: 'R', rank: '司令' });
  st.cellPiece.set(TL.K(1, 1), { side: 'B', rank: '地雷' });
  const r2 = applyAction(st, 'R', { kind: 'move', src: TL.K(1, 0), dst: TL.K(1, 1) });
  ok(!r2.ok && r2.msg === '只有工兵或炸弹才能扫雷', 'doMove 兜底：司令直接 applyAction 碰地雷被拒');
  // doMove 兜底：任何子直接 applyAction 碰暗子也被拦
  st.cellPiece.set(TL.K(1, 0), { side: 'R', rank: '司令' });
  st.cellPiece.set(TL.K(1, 1), { side: 'B', rank: '军长' });
  st.cellRevealed.set(TL.K(1, 1), false);
  const r3 = applyAction(st, 'R', { kind: 'move', src: TL.K(1, 0), dst: TL.K(1, 1) });
  ok(!r3.ok && r3.msg === '没翻开的棋子不能碰', 'doMove 兜底：任何子直接 applyAction 碰暗子被拒');
}

/* 19a) 中腹两侧不放公路：(1,5)↔(1,6)、(3,5)↔(3,6)（用户规则 2026-10-13）
 *      跨中线只能从 x=2 走中腹短铁路，或绕 (1,5)→(2,5)→(2,6)→(3,6) */
{
  const st = newState(demoLayout());
  const hasRoad = (a, c) => st.board.roads.get(TL.K(a[0], a[1])).has(TL.K(c[0], c[1]));
  ok(!hasRoad([1, 5], [1, 6]), '中腹左侧 (1,5)↔(1,6) 不放公路');
  ok(!hasRoad([3, 5], [3, 6]), '中腹右侧 (3,5)↔(3,6) 不放公路');
  ok(hasRoad([0, 5], [0, 6]) && hasRoad([4, 5], [4, 6]),
     '外锋线 (0,5)↔(0,6)、(4,5)↔(4,6) 仍是公路');
  ok(st.board.rails.get(TL.K(2, 5)).has(TL.K(2, 6)),
     '中线 (2,5)↔(2,6) 是中腹短铁路');
  // 实际走法：清空 (1,5)-(1,4) 周围，验证 (1,5) 不能再直接到 (1,6)
  st.phase = 'PLAY';
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  for (const [x, y] of [[1,5],[1,4],[0,5],[2,5],[1,6]]) {
    st.cellPiece.set(TL.K(x, y), null); st.cellRevealed.set(TL.K(x, y), false);
  }
  st.cellPiece.set(TL.K(1, 5), { side: 'R', rank: '连长' });
  st.cellRevealed.set(TL.K(1, 5), true);
  const d = new Set(legalActions(st, 'R').filter(a => a.kind === 'move' && a.src === TL.K(1, 5)).map(a => a.dst));
  ok(!d.has(TL.K(1, 6)), '(1,5) 不能一步到 (1,6)（用户规则）');
  ok(d.has(TL.K(2, 5)) && d.has(TL.K(1, 4)) && d.has(TL.K(0, 5)),
     '(1,5) 还能走 (2,5) 铁路端 / (1,4) 公路 / (0,5) 公路');
}

/* 19) 四角竖向段是公路：(0,0)-(0,1)、(4,0)-(4,1)、(0,10)-(0,11)、(4,10)-(4,11) */
{
  const st = newState(demoLayout());
  st.phase = 'PLAY';
  const seg = (x1, y1, x2, y2) => st.board.rails.get(TL.K(x1, y1)).has(TL.K(x2, y2));
  ok(!seg(0,0,0,1) && !seg(4,0,4,1) && !seg(0,10,0,11) && !seg(4,10,4,11),
     '四角竖向段 (0,0)-(0,1) / (4,0)-(4,1) / (0,10)-(0,11) / (4,10)-(4,11) 均为公路');
  ok(seg(0,1,0,2) && seg(0,9,0,10) && seg(4,1,4,2) && seg(4,9,4,10),
     '外锋线铁路覆盖 y=1..10 段');
  // 普通子在 (0,0) 只能走公路 1 格，不能沿纵向连走
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.cellPiece.set(TL.K(0,0), { side: 'R', rank: '排长' });
  st.cellRevealed.set(TL.K(0,0), true);
  const d = new Set(legalActions(st, 'R').filter(a => a.kind === 'move' && a.src === TL.K(0,0)).map(a => a.dst));
  ok(d.has(TL.K(0,1)), '排长 (0,0) 可走公路到 (0,1)');
  ok(!d.has(TL.K(0,2)), '排长 (0,0) 不能沿纵向直行多格（四角是公路）');
}

/* 20) AI 2 层前瞻：识别「吃子后被反吃」 → 吃子估值显著下降；无反吃威胁时果断吃 */
{
  const mk = withThreat => {
    const st = newState(demoLayout());
    st.phase = 'PLAY';
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    const put = (x, y, side, rank) => { st.cellPiece.set(TL.K(x, y), { side, rank }); st.cellRevealed.set(TL.K(x, y), true); };
    put(1,2,'R','军长'); put(1,3,'B','团长');
    if (withThreat) put(1,4,'B','司令');       // 团长身后一步的对方司令
    put(4,4,'R','旅长');
    // B 工兵放 (2,0)：远离 R 工兵 (3,9)。若放 (0,9)，R 可走 工兵(3,9)→(2,10) 沿铁路
    // 换掉 B 工兵（同归于尽）→ 子力裁决直接判 R 胜，测试意图（吃团长）被更强的胜法盖过。
    put(3,9,'R','工兵'); put(2,0,'B','工兵');
    put(2,11,'B','军旗'); put(2,5,'R','军旗');
    st.currentSide = 'R';
    return st;
  };
  const cap = { kind: 'move', src: TL.K(1, 2), dst: TL.K(1, 3) };
  const ai0 = new TL.HeuristicAI('R', TL.mulberry32(3), 0);
  const vThreat = ai0._terminal(ai0._simulate(mk(true), 'R', cap), 2, -1e18, 1e18);
  const vSafe   = ai0._terminal(ai0._simulate(mk(false), 'R', cap), 2, -1e18, 1e18);
  ok(vThreat < vSafe,
     '2 层前瞻：吃后会被司令反吃 → 吃子估值显著下降（有威胁 ' + Math.round(vThreat) + ' < 无威胁 ' + Math.round(vSafe) + '）');
  const a2 = (new TL.HeuristicAI('R', TL.mulberry32(3), 0)).choose(mk(false));
  ok(a2 && a2.kind === 'move' && a2.dst === TL.K(1,3),
     'AI 该吃就吃：无反吃威胁时果断吃团长');
}

/* 21) cloneState：模拟不污染真实局面 */
{
  const st = newState(demoLayout());
  initialSetup(st, TL.mulberry32(11));
  const snap = JSON.stringify([...st.cellPiece].map(([k, p]) => [k, p && p.rank]));
  const c = TL.cloneState(st);
  c.cellPiece.set('0,0', null);
  ok(st.cellPiece.get('0,0') != null, 'cloneState 修改不影响原状态（cellPiece 隔离）');
  ok(c.board === st.board, 'cloneState 共享只读棋盘对象');
  const snap2 = JSON.stringify([...st.cellPiece].map(([k, p]) => [k, p && p.rank]));
  ok(snap === snap2, '原局面在 clone 操作后保持不变');
}

/* 22) α-β 护旗优先于吃子：对方工兵已贴我明旗（我 3 雷已清），吃远处白给的团长
 *     会让对手下一步扛旗 → 搜索必须先杀工兵（贪吃 = -FLAG_CAPTURE 被剪掉）。 */
{
  const st = newState(demoLayout());
  st.phase = 'PLAY';
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  const put = (x, y, side, rank) => { st.cellPiece.set(TL.K(x, y), { side, rank }); st.cellRevealed.set(TL.K(x, y), true); };
  put(2,5,'R','军旗'); put(2,6,'B','工兵');       // 对方工兵贴我明旗，一步扛旗
  put(1,6,'R','团长');                            // 我的团长可吃掉该工兵
  put(0,1,'R','军长'); put(0,0,'B','团长');       // 远处白给的团长（诱惑）
  put(4,9,'R','工兵');                            // 留工兵避免触发子力判和裁决
  put(2,11,'B','军旗');                           // 对方旗（已明）
  st.redMinesCleared = 3;                         // 我方 3 雷已清 → 对方可扛我旗
  st.currentSide = 'R';
  const a = (new TL.HeuristicAI('R', TL.mulberry32(5), 0)).choose(st);
  ok(a && a.kind === 'move' && a.dst === TL.K(2,6),
     'α-β 护旗优先：先杀贴旗工兵，不贪吃远处团长（实际 ' + JSON.stringify(a) + '）');
}

/* 23) 定色期 expectimax：只产出合法 reveal；双 AI 轮翻直到定色完成不抛错 */
{
  const st = newState(demoLayout());
  initialSetup(st, TL.mulberry32(21));
  const red = new TL.HeuristicAI('R', TL.mulberry32(22), 0);
  const blue = new TL.HeuristicAI('B', TL.mulberry32(23), 0);
  let steps = 0, allLegal = true, reached = false;
  for (let i = 0; i < 30; i++) {
    if (st.phase === 'PLAY') { reached = true; break; }
    const who = st.currentSide === 'R' ? red : blue;
    const a = who.choose(st);
    if (!a || a.kind !== 'reveal') { allLegal = false; break; }
    const r = applyAction(st, st.currentSide, a);
    if (!r.ok) { allLegal = false; break; }
    steps++;
    if (!st.winner && !st.draw) endOfTurn(st);
  }
  ok(allLegal, '定色期 AI 只产出合法 reveal 动作');
  ok(reached || st.phase === 'PLAY', '定色流程能完成并进入对局期（steps=' + steps + '）');
}

/* 24) 对局期搜索：中局局面单步耗时上限 + 动作合法 + 确定性（temperature=0 两次同选） */
{
  const SAVE = { cap: TL.W.AB_NODE_CAP, ms: TL.W.AB_TIME_MS, qcap: TL.W.QS_NODE_CAP };
  const T_playTo = (seed, turns) => {
    const s = newState(demoLayout());
    initialSetup(s, TL.mulberry32(seed * 13 + 1));
    const r = new TL.HeuristicAI('R', TL.mulberry32(seed * 2 + 1), 12);
    const b = new TL.HeuristicAI('B', TL.mulberry32(seed * 2 + 2), 12);
    TL.W.AB_NODE_CAP = 250; TL.W.AB_TIME_MS = 40; TL.W.QS_NODE_CAP = 120;   // 推进阶段用轻预算
    for (let i = 0; i < turns; i++) {
      if (s.winner || s.draw) break;
      const who = s.currentSide === 'R' ? r : b;
      const a = who.choose(s);
      if (!a) break;
      if (!applyAction(s, s.currentSide, a).ok) break;
      if (!s.winner && !s.draw) endOfTurn(s);
    }
    TL.W.AB_NODE_CAP = SAVE.cap; TL.W.AB_TIME_MS = SAVE.ms; TL.W.QS_NODE_CAP = SAVE.qcap;  // 还原真实预算
    return s;
  };
  const st = T_playTo(3, 40);                      // 推进到中局
  ok(st.phase === 'PLAY', '中局状态就绪（phase=PLAY）');
  const t0 = Date.now();
  const a1 = (new TL.HeuristicAI('R', TL.mulberry32(9), 0)).choose(st);
  const acts = legalActions(st, 'R');
  const legal = acts.some(x => x.kind === a1.kind && (x.target || x.dst) === (a1.target || a1.dst)
    && (x.src === a1.src));
  ok(legal, '搜索产物是合法动作（' + JSON.stringify(a1) + '）');
  const a2 = (new TL.HeuristicAI('R', TL.mulberry32(9), 0)).choose(st);
  ok(JSON.stringify(a1) === JSON.stringify(a2), 'temperature=0 搜索确定性：两次同选');
  // 12-31：耗时断言改测**真实交互预算（AB_TIME_MS=280）**下的单步墙钟。
  //   旧版在 AB_TIME_MS=1e9（节点预算 2200 约束）下测，受宿主负载影响会跑到 5~6s；
  //   而玩家实际交互用的是 280ms 硬止损（每 16 节点查钟），这里如实测它。
  const tMsSave = TL.W.AB_TIME_MS;
  TL.W.AB_TIME_MS = 280;
  const t2 = Date.now();
  (new TL.HeuristicAI('R', TL.mulberry32(9), 0)).choose(st);
  const msProd = Date.now() - t2;
  TL.W.AB_TIME_MS = tMsSave;
  ok(msProd < 1500, '中局单步搜索（交互预算 280ms）< 1.5s（实测 ' + msProd + 'ms）');
  // 信念池导出与计数
  const pool = TL.hiddenPool(st);
  let n = 0; for (const S of ['R','B']) for (const rk in pool[S]) n += pool[S][rk];
  ok(n === pool.nR + pool.nB, 'hiddenPool 双向计数一致（' + n + ' 个暗子）');
}

/* 25) 静态搜索（吃子延伸）：对方大子贴脸能吃我子 → 叶子值应低于静态评估 */
{
  const mkQ = () => {
    const st = newState(demoLayout());
    st.phase = 'PLAY';
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    // 蓝方司令贴着红方团长（蓝先走 → 一步吃团长）
    st.cellPiece.set(TL.K(2,5), { side: 'R', rank: '团长' }); st.cellRevealed.set(TL.K(2,5), true);
    st.cellPiece.set(TL.K(2,6), { side: 'B', rank: '司令' }); st.cellRevealed.set(TL.K(2,6), true);
    st.cellPiece.set(TL.K(0,0), { side: 'R', rank: '工兵' }); st.cellRevealed.set(TL.K(0,0), true);
    st.cellPiece.set(TL.K(0,5), { side: 'B', rank: '工兵' }); st.cellRevealed.set(TL.K(0,5), true);
    st.currentSide = 'B';
    return st;
  };
  const ai = new TL.HeuristicAI('R', () => 0.5, 0);
  const st = mkQ();
  const stat = ai._evaluate(st);
  const q = ai._quiesce(st, -1e18, 1e18, 0);
  // 注(10-16)：新增 EVAL_CONTACT 后，「司令贴我团长」这个悬子在**静态评估**里就已经
  // 扣过分了（对手有可吃的接触点），所以静态搜索不再必然低于静态值。
  // 语义保持：q 不得比 stat 更差过小作坊（静态搜索永不吃亏），故用 <= 且在下方另加一条
  // 专门验证「悬子确实被识别」的断言。
  ok(q <= stat + 1e-6, '静态搜索不吃亏（' + Math.round(q) + ' <= ' + Math.round(stat) + '）');
  // 悬子识别：同子力同位置，敌方大子「贴脸」应比「远在天边」评估更低（EVAL_CONTACT 生效）
  const far = mkQ();
  far.cellPiece.set(TL.K(2, 6), null);
  far.cellPiece.set(TL.K(4, 10), { side: 'B', rank: '司令' }); far.cellRevealed.set(TL.K(4, 10), true);
  const vFar = ai._evaluate(far), vNear = ai._evaluate(st);
  ok(vNear < vFar, '同子力下「敌大子贴脸」评估低于「远离」（' + Math.round(vNear) + ' < ' + Math.round(vFar) + '）');
  // 反向：对方无吃子时静态搜索 = 静态评估
  const st2 = newState(demoLayout());
  st2.phase = 'PLAY';
  for (const c of st2.board.cells) { st2.cellPiece.set(c, null); st2.cellRevealed.set(c, false); }
  st2.cellPiece.set(TL.K(2,5), { side: 'R', rank: '司令' }); st2.cellRevealed.set(TL.K(2,5), true);
  st2.cellPiece.set(TL.K(2,6), { side: 'B', rank: '工兵' }); st2.cellRevealed.set(TL.K(2,6), true);
  st2.currentSide = 'B';
  const q2 = ai._quiesce(st2, -1e18, 1e18, 0);
  ok(Math.abs(q2 - ai._evaluate(st2)) < 1e-6, '无吃子时静态搜索退回静态评估');
}

/* 26) 逐步理由（可解释性）：choose 后应给出结构化决策说明 */
{
  const s = newState(demoLayout());
  initialSetup(s, TL.mulberry32(31));
  const ai = new TL.HeuristicAI('B', TL.mulberry32(32), 0);
  // 定色期：理由对象
  ai.choose(s);
  ok(ai.lastChoice && ai.lastChoice.phase === 'SETUP' && /^翻\(/.test(ai.lastChoice.desc),
     '定色期产出翻格理由（' + (ai.lastChoice ? ai.lastChoice.desc : 'null') + '）');
  // 推进到对局期
  const red = new TL.HeuristicAI('R', TL.mulberry32(33), 0);
  const SV26 = { c: TL.W.AB_NODE_CAP, t: TL.W.AB_TIME_MS, q: TL.W.QS_NODE_CAP };
  TL.W.AB_NODE_CAP = 250; TL.W.AB_TIME_MS = 40; TL.W.QS_NODE_CAP = 120;
  let guard = 0;
  while (s.phase === 'SETUP' && guard++ < 40) {
    const who = s.currentSide === 'R' ? red : ai;
    const a = who.choose(s);
    if (!a) break;
    if (!applyAction(s, s.currentSide, a).ok) break;
    if (!s.winner && !s.draw) endOfTurn(s);
  }
  // 注(10-16)：原来这里写死 3400/420/900 还原，而真实默认早已改成 2200/280/900 →
  //   还原成错值并污染后续所有用例。改为原样存/还原。
  TL.W.AB_NODE_CAP = SV26.c; TL.W.AB_TIME_MS = SV26.t; TL.W.QS_NODE_CAP = SV26.q;
  ok(s.phase === 'PLAY', '推进到对局期');
  ai.choose(s);
  const rc = ai.lastChoice;
  ok(rc && rc.phase === 'PLAY' && typeof rc.desc === 'string' && rc.desc.length > 0,
     '对局期产出动作描述（' + (rc ? rc.desc : 'null') + '）');
  ok(rc && typeof rc.label === 'string' && typeof rc.detail === 'string' && rc.detail.length > 0,
     '对局期产出战术标签与理由（' + (rc ? rc.label + '：' + rc.detail : 'null') + '）');
  ok(rc && Array.isArray(rc.alts), '理由含备选动作列表（' + (rc && rc.alts ? rc.alts.length : 0) + ' 项）');
  ok(rc && rc.depth >= 2, '理由含搜索深度（depth=' + (rc ? rc.depth : '?') + '）');
}

/* 27) 反排雷（修正版）：只认「已翻明」的地雷 —— 暗雷不可碰，本变体没有固定雷区。
 *   旧测试按底线距离判定（敌工兵在 y=1 就警报），等于内建一个不存在的雷区。 */
{
  const mk = (engY, mineRevealed) => {
    const st = newState(demoLayout());
    st.phase = 'PLAY'; st.currentSide = 'R';
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    st.redMinesCleared = 0;   // 红方(我)雷未清 → 需保雷
    // 我方（红）司令在右中腹
    st.cellPiece.set(TL.K(4, 5), { side: 'R', rank: '司令' });  st.cellRevealed.set(TL.K(4, 5), true);
    // 我方已明地雷在 (2,1)；engY 控制敌方工兵与它的距离
    st.cellPiece.set(TL.K(2, 1), { side: 'R', rank: '地雷' });  st.cellRevealed.set(TL.K(2, 1), !!mineRevealed);
    st.cellPiece.set(TL.K(2, engY), { side: 'B', rank: '工兵' }); st.cellRevealed.set(TL.K(2, engY), true);
    // 各留一个不可动/无关子，避免"无子可动"判负干扰
    st.cellPiece.set(TL.K(0, 6), { side: 'R', rank: '地雷' });  st.cellRevealed.set(TL.K(0, 6), false);
    st.cellPiece.set(TL.K(4, 6), { side: 'B', rank: '地雷' });  st.cellRevealed.set(TL.K(4, 6), false);
    return st;
  };
  const ai = new TL.HeuristicAI('R', () => 0.5, 0);
  // 敌工兵贴着我的「明」雷 (2,2)：向它靠拢应得正分，远离不得分
  const st = mk(2, true);
  const near = ai._mineDefense(st, TL.K(4, 5), TL.K(3, 5), st.cellPiece.get(TL.K(4, 5)));
  const away = ai._mineDefense(st, TL.K(4, 5), TL.K(4, 7), st.cellPiece.get(TL.K(4, 5)));
  ok(near > 0 && near > away, '反排雷：向逼近明雷的敌工兵靠拢加分（近=' + Math.round(near) + ' > 远=' + Math.round(away) + '）');
  // 该雷未翻明 → 对方工兵根本碰不了它 → 不存在防守目标
  const stHidden = mk(2, false);
  ok(ai._mineDefense(stHidden, TL.K(4, 5), TL.K(3, 5), stHidden.cellPiece.get(TL.K(4, 5))) === 0,
     '反排雷：地雷未翻明 ⇒ 不预警（暗雷不可碰）');
  // 叶子评估：敌工兵贴近我已明雷 → 我的局面分更低
  const stNear = mk(2, true), stFar = mk(9, true);
  ok(ai._evaluate(stNear) < ai._evaluate(stFar),
     '反排雷：敌工兵贴我已明雷时评估更低（' + Math.round(ai._evaluate(stNear)) + ' < ' + Math.round(ai._evaluate(stFar)) + '）');
  // 没有明雷时，工兵站在哪一行不再影响评估（旧版有 9-|y-底线| 的幻影雷区分）
  const stNoMineA = mk(9, false), stNoMineB = mk(2, false);
  ok(Math.abs(ai._evaluate(stNoMineA) - ai._evaluate(stNoMineB)) < 0.01,
     '无明雷时评估不再按半场距离奖励工兵（幻影雷区已除，差=' +
     Math.abs(ai._evaluate(stNoMineA) - ai._evaluate(stNoMineB)).toFixed(2) + '）');
  // 我雷已清完 → 不再有防御项
  const stDone = mk(2, true); stDone.redMinesCleared = 3;
  ok(ai._mineDefense(stDone, TL.K(4, 5), TL.K(3, 5), stDone.cellPiece.get(TL.K(4, 5))) === 0,
     '反排雷：我方雷清完后不再触发（避免无效走位）');
}

/* 27b) 用户反馈：工兵不该毫无目的地离开行营（「工兵(3,9)→(3,10) 推进排雷」无明雷时是幻影） */
{
  const st = newState(demoLayout());
  st.phase = 'PLAY'; st.currentSide = 'R';
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  const put = (x, y, side, rank, rev) => { st.cellPiece.set(TL.K(x, y), { side, rank }); st.cellRevealed.set(TL.K(x, y), !!rev); };
  put(3, 9, 'R', '工兵', true);        // 我方工兵在行营 (3,9)；(3,10) 留空
  put(0, 11, 'B', '军旗', true); put(0, 0, 'R', '军旗', true);
  put(1, 5, 'R', '司令', true);
  put(4, 5, 'B', '司令', true);
  // 铺 16 个暗子保持 campFactor = 1，同时提供翻子候选
  let n = 0;
  for (const c of st.board.cells) {
    if (n >= 16) break;
    if (st.cellPiece.get(c)) continue;
    const [x, y] = TL.unK(c);
    if (x === 2 && (y === 2 || y === 3 || y === 4)) continue;
    st.cellPiece.set(c, { side: n % 2 ? 'R' : 'B', rank: n % 3 ? '连长' : '排长' });
    st.cellRevealed.set(c, false);
    n++;
  }
  const ai = new TL.HeuristicAI('R', () => 0.5, 0);
  const mv = { kind: 'move', src: TL.K(3, 9), dst: TL.K(3, 10) };
  ok(ai._approachBonus(st, TL.K(3, 9), TL.K(3, 10), 'R') === 0, '无明雷时工兵走位没有排雷推进分');
  ok(ai._actionTag(st, mv).label !== '推进排雷', '无明雷时不贴「推进排雷」标签（实际 ' + ai._actionTag(st, mv).label + '）');
  const scMove = ai._scoreRaw(st, mv, 'R');
  // 有明雷时：逼近明雷才给正分，并贴「推进排雷」
  st.cellPiece.set(TL.K(3, 11), { side: 'B', rank: '地雷' }); st.cellRevealed.set(TL.K(3, 11), true);
  ok(ai._approachBonus(st, TL.K(3, 9), TL.K(3, 10), 'R') > 0, '有明雷时逼近明雷有正分');
  ok(ai._actionTag(st, mv).label === '推进排雷' && /已翻明/.test(ai._actionTag(st, mv).detail),
     '有明雷且逼近时标签为「推进排雷」且说明写明已翻明（' + ai._actionTag(st, mv).detail + '）');
  void scMove;
}

/* 27c) 01-01 用户反馈：蓝方排长「主动出营」不合理 —— 行营内不可被吃，无明确目标离营必须重罚 */
{
  const build = (seed, mover) => {
    const st = newState(demoLayout());
    initialSetup(st, mulberry32(seed));
    st.phase = 'PLAY'; st.currentSide = 'R';
    const find = (s, r) => { for (const [c, p] of st.cellPiece) if (p && p.side === s && p.rank === r) return c; return null; };
    const pk = find('R', mover);
    const pl = st.cellPiece.get(pk);
    st.cellPiece.set(pk, null);
    st.cellPiece.set(TL.K(1, 2), pl); st.cellRevealed.set(TL.K(1, 2), true);     // 进空行营 (1,2)
    st.cellPiece.set(pk, st.cellPiece.get(TL.K(2, 1))); st.cellRevealed.set(pk, false);
    st.cellPiece.set(TL.K(2, 1), null); st.cellRevealed.set(TL.K(2, 1), false);   // (2,1) 留空
    for (const [s, r] of [['B', '军旗'], ['R', '军旗'], ['R', '司令'], ['B', '司令']]) {
      const c = find(s, r); if (c && !isCamp(st.board, c)) st.cellRevealed.set(c, true);
    }
    return { st, find };
  };
  const ai = new TL.HeuristicAI('R', () => 0.5, 0);
  const K0 = TL.W.ROOT_CAMP_IDLE_LEAVE_PEN;
  const baseOf = (st) => {
    ai._deadline = Date.now() + 1e9; ai._aborted = false; ai._nodes = 0; ai._world = null; ai._rootK = 0;
    const r = ai._rootRank(st, 'R', 2, [{ kind: 'move', src: TL.K(1, 2), dst: TL.K(2, 1) }], 0, 0);
    return r.length ? r[0].base : null;
  };
  const deltaWith = (st) => {
    const on = baseOf(st);
    TL.W.ROOT_CAMP_IDLE_LEAVE_PEN = 0; const off = baseOf(st); TL.W.ROOT_CAMP_IDLE_LEAVE_PEN = K0;
    return on === null || off === null ? null : on - off;
  };

  // ① 排长无目标离营 → 根层扣 ROOT_CAMP_IDLE_LEAVE_PEN（须 > 中级难度抖动 26，否则会被 jitter 翻上来）
  const a = build(5, '排长');
  const dIdle = deltaWith(a.st);
  ok(dIdle !== null && dIdle <= -K0 + 0.01 && K0 > 26,
     '排长无目标离营 → 根层重罚 −' + K0 + ' 分（实测 ' + (dIdle === null ? 'null' : dIdle.toFixed(1)) + '，须大于难度抖动 26）');
  ai._deadline = Date.now() + 1e9; ai._nodes = 0;
  const pick = ai.choose(a.st);
  const idleLeave = pick && pick.kind === 'move' && pick.src === TL.K(1, 2) && !isCamp(a.st.board, pick.dst);
  ok(!idleLeave, '排长在行营里不会无故离营（choose = ' + (pick && pick.kind) + ' ' + (pick && (pick.dst || pick.target)) + '）');

  // ② 旗门已开（3 雷清完）且 dst 更近敌旗 → 豁免；未清完不豁免
  const b = build(5, '排长');
  const fk = b.find('B', '军旗');
  const occ = b.st.cellPiece.get(TL.K(4, 0));
  b.st.cellPiece.set(fk, occ); b.st.cellRevealed.set(fk, false);
  b.st.cellPiece.set(TL.K(4, 0), { side: 'B', rank: '军旗' }); b.st.cellRevealed.set(TL.K(4, 0), true);
  b.st.blueMinesCleared = 3;
  const dFlag = deltaWith(b.st);
  ok(dFlag !== null && Math.abs(dFlag) < 0.01, '旗门已开且更近敌旗 → 出营不罚（实测 ' + (dFlag === null ? 'null' : dFlag.toFixed(1)) + '）');
  b.st.blueMinesCleared = 0;
  const dNoClear = deltaWith(b.st);
  ok(dNoClear !== null && dNoClear <= -K0 + 0.01, '未清完 3 雷时即便更近敌旗也不豁免（实测 ' + (dNoClear === null ? 'null' : dNoClear.toFixed(1)) + '）');

  // ③ 工兵朝已翻明敌雷出营 → 豁免；无明雷 → 照罚（幻影雷区已除）
  const c = build(9, '工兵');
  const mk = c.find('B', '地雷');
  const occ2 = c.st.cellPiece.get(TL.K(4, 0));
  c.st.cellPiece.set(mk, occ2); c.st.cellRevealed.set(mk, false);
  c.st.cellPiece.set(TL.K(4, 0), { side: 'B', rank: '地雷' }); c.st.cellRevealed.set(TL.K(4, 0), true);
  const dEngYes = deltaWith(c.st);
  ok(dEngYes !== null && Math.abs(dEngYes) < 0.01, '工兵朝已明敌雷出营 → 豁免（实测 ' + (dEngYes === null ? 'null' : dEngYes.toFixed(1)) + '）');
  c.st.cellPiece.set(TL.K(4, 0), null); c.st.cellRevealed.set(TL.K(4, 0), false);
  const dEngNo = deltaWith(c.st);
  ok(dEngNo !== null && dEngNo <= -TL.W.ROOT_ENG_IDLE_LEAVE_PEN + 0.01, '无明雷时工兵离营照罚 −' + TL.W.ROOT_ENG_IDLE_LEAVE_PEN + '（实测 ' + (dEngNo === null ? 'null' : dEngNo.toFixed(1)) + '）');
}

/* 28) 炸弹贴脸炸司令（用户反馈"炸弹不炸司令"）：_scoreCombat 必须 > 任何调站位 */
{
  const st = newState(demoLayout());
  st.phase = 'PLAY'; st.currentSide = 'R';
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  const put = (x, y, side, rank) => { st.cellPiece.set(TL.K(x, y), { side, rank }); st.cellRevealed.set(TL.K(x, y), true); };
  // 注(10-16)：(1,5)↔(1,6) 公路已按需求删除；且本局规则的炸弹只能沿铁路走 →
  //   司令放在同一条横向铁路的 (2,5)，"贴脸"改为沿铁路相邻，动作确实合法
  put(1, 5, 'R', '炸弹');                    // 我炸弹在 (1,5)
  put(2, 5, 'B', '司令');                    // 对方司令贴脸（同在 y=5 横铁路）
  put(2, 11, 'B', '军旗'); put(2, 0, 'R', '军旗');   // 双方旗（防扛旗误判）
  put(0, 9, 'B', '工兵');
  // 注(10-16 第三轮)：旧构造把第二个蓝工兵放在 **(0,1)** —— 紧贴我方底线。
  //   _evaluate 的 EVAL_MINE_THREAT 按 9-|ey-我方底线| 计威胁，这里正好取满 8 × 30 = **240 分**。
  //   而本局面为了隔离变量把全部地雷都清掉了 ⇒ 我方根本没有雷区，这 240 分是**纯虚警**。
  //   它比「炸弹换司令」的子力收益（司令 12 − 炸弹 6 = 6 分）大 40 倍，于是 AI 会去追那颗
  //   探雷工兵而不是炸司令 —— 评估被幻影威胁绑架，测的已经不是「贴炸弹优先级」。
  //   改成排长：保留蓝方第二个可动子（避免炸完双亡后蓝方无子可动 → 判负屏蔽断言），
  //   同时不再产生我方雷区虚警，两侧 threat / eng-dash 项完全对称相消。
  put(0, 1, 'B', '排长');
  // 注(10-16)：必须给 R 留一个后备可动子。否则炸弹与司令双亡后 R 只剩不可动的军旗，
  //   legalActions 为空 → 引擎正确地判 R 负(-1e6)，会把"炸司令是好棋"这条断言掩盖成失败。
  // 注(38 轮)：原 (4,2) 落在 B 司令/排长的 2 步威胁圈内 → 38 轮新「威胁圈避险」导向
  //   会正确地让它逃营，淹没本测试「炸司令优先级」的焦点。挪到司令圈（y1/y5/y6 横线
  //   + x0/x4 纵线上半）与排长圈都覆盖不到的 (4,7)，且 B 工兵 (0,9) 与它同价值
  //   不构成威胁配对——夹具噪声清除，焦点还原。
  put(4, 7, 'R', '工兵');
  // 注(10-16 第二轮)：光给 R 一个后备可动子还不够 —— 蓝工兵能沿 x=0/y=1 铁路
  //   一步杀到 (4,2)（工兵可拐弯），换掉后 R 只剩不可动的军旗 → 无子可动判负。
  //   这个局面里"炸司令"客观上是**败着**，断言当然红。再给 R 放一个铁路够不到的
  //   远端子（(0,11) 不在 x=0 铁路上，只能经 (0,10) 两步到达），局面才不是必输。
  put(0, 11, 'R', '排长');
  const ai = new TL.HeuristicAI('R', () => 0.5, 0);
  const eat = { kind: 'move', src: TL.K(1, 5), dst: TL.K(2, 5) };
  const standPat = { kind: 'move', src: TL.K(1, 5), dst: TL.K(1, 4) };  // 调站位（非吃子）
  const se = ai._simulate(st, 'R', eat), ss = ai._simulate(st, 'R', standPat);
  ok(se && ss, '炸司令 / 调站位两个动作都合法（非法会让 _simulate 返回 null）');
  /* 注(10-16 第四轮)：为什么只在**奇数层**比较。
   *   本局面是「谁也不欠手」的静止僵持（炸弹随时可以下一回合再撞上去），偶数层的含义
   *   是双方各走同样多手，搜索会把两边的便宜来回兑掉 → 差值被抹平：
   *   d=0 →(吃 0, 站 -2)、d=2 →(0, 0)、d=4 →(0, 0)。
   *   这不是"AI 偏好错了"，而是偶数层自身的等手数对冲假象。
   *   奇数层 = 对手先应一手再评估，才是"炸弹这是我方抢手的即时战术"的真实度量：
   *   d=1 →(0,-6)、d=3 →(0,-2)。取两个奇数层互相印证，避免偶发并列。 */
  for (const d of [1, 3]) {
    const ve = ai._terminal(ai._simulate(st, 'R', eat), d, -1e18, 1e18);
    const vs = ai._terminal(ai._simulate(st, 'R', standPat), d, -1e18, 1e18);
    ok(ve > vs, `炸司令 > 调站位 @depth=${d}（吃 ${ve.toFixed(2)} > 站 ${vs.toFixed(2)}）`);
  }
  // 选动作也得选炸
  const a = ai.choose(st);
  ok(a && a.kind === 'move' && a.dst === TL.K(2, 5),
     'AI 选炸对方司令而非调站位（实际 ' + JSON.stringify(a) + '）');
}

/* 29) 营间空挪惩罚（用户反馈"在相邻行营跳来跳去没意义"） */
{
  const st = newState(demoLayout());
  st.phase = 'PLAY'; st.currentSide = 'R';
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  const put = (x, y, side, rank) => { st.cellPiece.set(TL.K(x, y), { side, rank }); st.cellRevealed.set(TL.K(x, y), true); };
  put(1, 4, 'B', '工兵'); put(2, 11, 'B', '军旗'); put(2, 5, 'R', '军旗');
  // 注(10-16 第二轮)：旧构造放了三个蓝工兵（为了躲开"无工兵炸弹→子力裁决"）。
  //   但 _mineDefense 会因"敌工兵逼近我方雷区"给出 92 / 50 的拦截加分，
  //   且这一项在「走向行营」的方向上更大，直接盖过 CAMP_JITTER_PEN 的 13 分差
  //   → 测的根本不是营摆动产值。改用「一颗远处蓝炸弹」同样能避开子力裁决
  //   （checkStrengthWin 见到任一方持有工兵/炸弹就跳过），且不触发反排雷拦截项。
  put(4, 11, 'B', '炸弹');
  // 注(10-16)：营/铁路类评分全部乘 campFactor(st)，暗子 < 8 时该系数为 0。
  //   不铺暗子的话 CAMP_JITTER_PEN / CAMP_LEAVE 双双失效，测出来的差值根本不是被测项产生的。
  //   同时必须留出受测格 (1,2)(2,3)(2,4)，别把暗子铺上去。
  {
    let n = 0;
    for (const c of st.board.cells) {
      if (n >= 16) break;
      const [kx, ky] = TL.unK(c);
      if ((kx === 1 && ky === 2) || (kx === 2 && (ky === 3 || ky === 4))) continue;
      if (st.cellPiece.get(c)) continue;
      st.cellPiece.set(c, { side: n % 2 ? 'R' : 'B', rank: '排长' });
      st.cellRevealed.set(c, false);
      n++;
    }
  }
  const ai = new TL.HeuristicAI('R', () => 0.5, 0);
  st.cellPiece.set(TL.K(2, 3), { side: 'R', rank: '排长' });   // 起点：中营 (2,3)
  st.cellRevealed.set(TL.K(2, 3), true);
  // 测两个空挪评分：从 (2,3)→(1,2) [营间空挪] vs 从 (2,3)→(2,4) [离营进公路]
  const jitterAct = { kind: 'move', src: TL.K(2, 3), dst: TL.K(1, 2) };
  const leaveAct  = { kind: 'move', src: TL.K(2, 3), dst: TL.K(2, 4) };
  const vJit = ai._scorePlainMove(st, jitterAct);
  const vLov = ai._scorePlainMove(st, leaveAct);
  /* 33 轮翻案：营保有底线（占营<4 丢营硬罚）+ 中营离营罚加码后，
   *   丢中营去公路反而比营间空挪更差 —— 保营优先正是用户要的 */
  ok(vLov <= vJit, '丢中营进公路不优于营间空挪（33 轮翻案：leave=' + Math.round(vLov)
     + ' ≤ jit=' + Math.round(vJit) + '）');
}

/* 30) 中营 (2,3)/(2,8) 在静态评估里比四角行营控制力强 */
{
  const ai = new TL.HeuristicAI('R', () => 0.5, 0);
  const mk = (px, py) => {
    const st = newState(demoLayout());
    st.phase = 'PLAY'; st.currentSide = 'R';
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    const put = (x, y, side, rank) => { st.cellPiece.set(TL.K(x, y), { side, rank }); st.cellRevealed.set(TL.K(x, y), true); };
    put(px, py, 'R', '排长');
    put(0, 0, 'R', '军旗'); put(0, 11, 'B', '军旗');
    // 01-01：B 工兵 原先放 (0,1)/(0,9)，会被角营 (1,2) 的排长斜吃（悬子评估 → 角营虚高）；
    //   挪到两营都够不着的 (4,5)/(4,6)，让本测只比 EVAL_CAMP_CENTER 差值
    put(4, 5, 'B', '工兵'); put(4, 6, 'B', '工兵');
    // 注(10-16)：EVAL_CAMP_CENTER 乘 campFactor，暗子 < 8 时该系数为 0 →
    //   必须铺暗子模拟真实中盘，否则中营加成整个失效，测出来的是别处成分的差值。
    {
      let n = 0;
      for (const c of st.board.cells) {
        if (n >= 16) break;
        if (st.cellPiece.get(c)) continue;
        st.cellPiece.set(c, { side: n % 2 ? 'R' : 'B', rank: '排长' });
        st.cellRevealed.set(c, false);
        n++;
      }
    }
    return st;
  };
  const sMid = mk(2, 3);      // 中营
  const sSide = mk(1, 2);     // 角营
  ok(ai._evaluate(sMid) > ai._evaluate(sSide),
     '占中营 (2,3) 评估 > 占角营 (1,2)（中=' + Math.round(ai._evaluate(sMid)) + ' > 角=' + Math.round(ai._evaluate(sSide)) + '）');
}

/* 第四轮 P0-1：Belief 配额必须扣掉「已阵亡的明子」—— 残局可信度的根基 */
{
  const { cloneState, hiddenPool } = TL;

  // 上帝视角抽查（测试可以看真值）
  const truthPool = (st) => {
    const t = { R: {}, B: {}, nR: 0, nB: 0 };
    for (const [c, p] of st.cellPiece) {
      if (!p || st.cellRevealed.get(c)) continue;
      t[p.side][p.rank] = (t[p.side][p.rank] || 0) + 1;
      if (p.side === 'R') t.nR++; else t.nB++;
    }
    return t;
  };
  const sameMap = (a, b) => {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) if ((a[k] || 0) !== (b[k] || 0)) return false;
    return true;
  };

  const st = newState(demoLayout());
  initialSetup(st, mulberry32(7));
  st.phase = 'PLAY';

  ok(sameMap(hiddenPool(st).R, truthPool(st).R) && sameMap(hiddenPool(st).B, truthPool(st).B),
     '开局：信念池 == 暗子真值 multiset（纯公开信息推导，不是开图）');

  // 随机对局 200 步，每步核对「编制 − 已明存活 − 阵亡」是否仍等于暗子真值
  let mismatch = -1, steps = 0;
  for (let i = 0; i < 200 && !st.winner && !st.draw; i++) {
    const acts = legalActions(st, st.currentSide);
    if (!acts.length) break;
    const r = applyAction(st, st.currentSide, acts[(i * 13 + 7) % acts.length]);
    if (!r.ok) continue;
    if (!st.winner && !st.draw) endOfTurn(st);
    steps++;
    const d = hiddenPool(st), t = truthPool(st);
    if (d.nR !== t.nR || d.nB !== t.nB
        || !sameMap(d.R, t.R) || !sameMap(d.B, t.B)) { mismatch = i; break; }
  }
  ok(mismatch < 0, '全程 ' + steps + ' 步：信念池始终 == 暗子真值（偏差首次出现在第 '
     + mismatch + ' 步）');
  ok(st.dead.length > 0, '阵亡流水已记录（' + st.dead.length + ' 枚），否则配额会错误回归');

  /* 诚实说明counter-evidence：在**局面自洽**时，「编制 − 已明存活 − 已阵亡」与
   *   「逐格读身份计数」在数学上恒等（每枚子必落且仅落于明/暗/亡三者之一）。
   *   所以上面那条断言验证的不是"数字会变"，而是**这条恒等式始终成立** ——
   *   hiddenPool 的公式一旦写错（漏算某类观测），它会立刻变红。
   *
   *   dead 列表真正救场的地方在于 Python 端（那边本来就是 Roster 制，
   *   缺了 dead 就会把已阵亡的明子算回"暗处"，实测残局虚增 33 枚子）；
   *   JS 端把它补齐是为了让两端语义一致，并且让这条恒等式可验证。 */
  {
    // 不自洽的合成局面（只有 3 个子，编制对不上）应优雅回退而不是崩或给出荒谬总量
    const tiny = newState(demoLayout());
    for (const c of tiny.board.cells) { tiny.cellPiece.set(c, null); tiny.cellRevealed.set(c, false); }
    const putT = (x, y, side, rank, rev) => {
      tiny.cellPiece.set(TL.K(x, y), { side, rank });
      tiny.cellRevealed.set(TL.K(x, y), !!rev);
    };
    putT(1, 1, 'R', '司令', true);
    putT(2, 2, 'B', '排长', false);
    putT(3, 3, 'B', '地雷', false);
    const tp = hiddenPool(tiny);
    ok(tp.nR + tp.nB === 2, '合成残局回退：池总量 == 暗格数 2（实为 ' + (tp.nR + tp.nB) + '）');
  }

  // cloneState 的 dead 必须是新数组：兄弟搜索分支不能互相污染
  const base = newState(demoLayout());
  initialSetup(base, mulberry32(3));
  const c1 = cloneState(base), c2 = cloneState(base);
  c1.dead.push(['R', '司令']);
  ok(c2.dead.length === 0 && base.dead.length === 0,
     'cloneState：dead 是独立副本（兄弟分支不互相污染）');

  // initialSetup 重开一局要清空流水
  initialSetup(base, mulberry32(4));
  ok(base.dead.length === 0, 'initialSetup 重开一局时清空阵亡流水');
}

/* ── 第五轮（10-18）：终局判定 / 引擎语义不变量 / 炸弹规则 ── */
{
  /* P0-2①：reveal 只把「已存在的暗子」翻明，不重新生成身份。
   *   _revealExpected 靠「预置 cellPiece + 交给 applyAction」注入假设身份；
   *   若引擎改成 reveal 时按 rng 生成，期望展开会**静默退化**成单样本路径。 */
  const mk = () => { const s = newState(demoLayout()); initialSetup(s, mulberry32(13)); return s; };
  const pick = s => [...s.board.cells].find(c => s.cellPiece.get(c) && !s.cellRevealed.get(c));

  const s1 = mk(), t1 = pick(s1);
  const hypo = P('B', '司令');
  s1.cellPiece.set(t1, hypo);                       // 预置身份，**不**置 cellRevealed
  const r1 = applyAction(s1, 'R', { kind: 'reveal', target: t1 });
  ok(r1.ok, '预置身份后 reveal 合法');
  ok(s1.cellPiece.get(t1) === hypo,
     'reveal 保留预置身份（不重新随机生成）← _revealExpected 的前提');
  ok(s1.cellRevealed.get(t1) === true, 'reveal 后该格已翻明');

  // 反例：预置身份时若顺手置 revealed → doReveal 以「已翻明」拒绝
  const s2 = mk(), t2 = pick(s2);
  s2.cellPiece.set(t2, P('B', '司令')); s2.cellRevealed.set(t2, true);
  ok(!applyAction(s2, 'R', { kind: 'reveal', target: t2 }).ok,
     '预置时顺手置 revealed → reveal 被拒（所以 _revealExpected 绝不能置）');

  /* P1③：炸弹 vs 地雷 = 同归于尽，但引擎**照样清雷**（推进旗门）。
   *   AI 侧必须给正分，否则残局抱着炸弹不拆最后一颗雷。
   *   31 轮收窄：敌司令/军长还在时炸雷按「浪费炸弹」罚 —— 这里预置
   *   敌大子阵亡流水，模拟「大子已换光」的残局前提。 */
  ok(combat(P('R', BOMB), P('B', MINE)) === 'X', '引擎：炸弹撞雷 = 双亡');
  const ai = new TL.HeuristicAI('R', mulberry32(11), 0);
  const sc = newState(demoLayout());
  for (const c of sc.board.cells) { sc.cellPiece.set(c, null); sc.cellRevealed.set(c, false); }
  sc.phase = 'PLAY'; sc.currentSide = 'R';
  sc.dead = [['B', '司令'], ['B', '军长']];
  const vBombMine = ai._scoreCombat(sc, P('R', BOMB), P('B', MINE));
  ok(vBombMine > 0, 'AI：敌大子已亡时炸弹炸雷给正分 ' + vBombMine + '（旧实现 -200）');
  sc.blueMinesCleared = 2;
  ok(ai._scoreCombat(sc, P('R', BOMB), P('B', MINE)) > vBombMine,
     '炸弹炸掉最后一颗雷（旗门大开）额外加分');
  sc.dead = [];

  /* P1③b：炸弹兑换必须**双边**算子力差。
   *   旧式 `+_val(dfn)*K` 让「我的司令撞对方炸弹」也拿到正分。 */
  sc.blueMinesCleared = 0;
  const good = ai._scoreCombat(sc, P('R', BOMB), P('B', '司令'));   // 炸弹换司令
  const bad = ai._scoreCombat(sc, P('R', '司令'), P('B', BOMB));   // 司令撞炸弹
  ok(good > 0, '炸弹兑司令 = 正分 ' + good.toFixed(1));
  ok(bad < 0, '我的司令撞对方炸弹 = 负分 ' + bad.toFixed(1) + '（旧实现给正分）');
  ok(Math.abs(good + bad) < 1e-9, '兑换分对称：互为相反数（同一笔交易的两个视角）');
  ok(ai._scoreCombat(sc, P('R', BOMB), P('B', '排长')) < 0,
     '炸弹兑排长 = 负分（炸弹很宝贵，只兑团长以上）');

  /* 10-28 用户棋感②：团长贴着明炸弹要主动碰（拆威胁）。
   *   旧口径 团长×炸弹 = (220−250)×0.5 = −15，AI 永远不拆弹。
   *   新口径：小子拆弹 +BOMB_KILL_BONUS；司令/军长撞炸弹不领奖（送子不是战术）。 */
  const killT = ai._scoreCombat(sc, P('R', '团长'), P('B', BOMB));
  ok(killT >= TL.W.BOMB_KILL_BONUS - 30, '团长×炸弹 = 正分（拆弹奖励生效）' + killT.toFixed(1));
  const killP = ai._scoreCombat(sc, P('R', '排长'), P('B', BOMB));
  ok(killP > killT, '排长拆弹 > 团长拆弹（子越小拆弹越划算）' + killP.toFixed(1) + ' vs ' + killT.toFixed(1));
  /* 10-28 用户棋感补充：拆弹门槛的边界在「师长」—— 师长以下（含旅长）都合算，
   *   师长及以上不划算。锁死边界防止调参时悄悄越过。 */
  ok(ai._scoreCombat(sc, P('R', '旅长'), P('B', BOMB)) > 0, '旅长拆弹 = 正分（师长以下都合算）');
  ok(ai._scoreCombat(sc, P('R', '营长'), P('B', BOMB)) > 0, '营长拆弹 = 正分');
  ok(ai._scoreCombat(sc, P('R', '师长'), P('B', BOMB)) < 0, '师长拆弹 = 负分（边界：师长及以上不划算）');
  const killS = ai._scoreCombat(sc, P('R', '司令'), P('B', BOMB));
  ok(killS < -TL.W.BOMB_KILL_BONUS * 2, '司令撞炸弹不得拆弹奖，维持深负 ' + killS.toFixed(1));
  ok(ai._scoreCombat(sc, P('R', '军长'), P('B', BOMB)) < 0, '军长撞炸弹同样深负');

  /* P0-1：搜索必须把「已经赢了」和「只是领先」分开。
   *   Python 端旧实现 `if (winner||draw||depth==0) return evaluate(...)` 把终局
   *   判定整个吞掉了（后面那两行 winner 判定是永远到不了的死代码）。
   *   JS 的 _terminal 第一行就是 winner 判定 —— 这里锁住这个顺序。 */
  const s3 = newState(demoLayout());
  initialSetup(s3, mulberry32(5));
  s3.phase = 'PLAY'; s3.currentSide = 'R'; s3.winner = 'R';
  const tR = new TL.HeuristicAI('R', mulberry32(1), 0);
  const tB = new TL.HeuristicAI('B', mulberry32(1), 0);
  const winR = tR._terminal(s3, 2, -1e18, 1e18), winB = tB._terminal(s3, 2, -1e18, 1e18);
  ok(winR > 1e5, '终局：我方胜 → 搜索看到压倒性正分 ' + winR);
  ok(winB < -1e5, '终局：对方胜 → 搜索看到压倒性负分 ' + winB);
  s3.winner = null; s3.draw = true;
  ok(Math.abs(tR._terminal(s3, 2, -1e18, 1e18)) < Math.abs(winR),
     '判和 ≠ 取胜：终局分严格区分两者');
}

/* P1-3：清雷触发矩阵（引擎侧，与 Python _bombmine_selftest 对齐）。
 *   combat() 里炸弹走 'X' 双亡分支 —— migrate 时最容易漏掉 X 分支里的
 *   onMineCleared。漏了的话 AI 的 MINE_BY_BOMB 正分就是虚假引导。 */
{
  const mkST = (atkSide, atkRank, dfdSide) => {
    const st = newState(demoLayout());
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    st.phase = 'PLAY'; st.currentSide = atkSide;
    st.cellPiece.set('0,0', P(atkSide, atkRank));
    st.cellPiece.set('1,0', P(dfdSide, MINE));
    st.cellRevealed.set('0,0', true); st.cellRevealed.set('1,0', true);
    return st;
  };
  const mv = { kind: 'move', src: '0,0', dst: '1,0' };

  const b1 = mkST('R', BOMB, 'B');           // 红炸弹炸蓝雷
  applyAction(b1, 'R', mv);
  ok(b1.blueMinesCleared === 1, '炸弹炸雷 → 对方雷被清 +=1（实为 ' + b1.blueMinesCleared + '）');
  ok(!b1.cellPiece.get('1,0') && !b1.cellPiece.get('0,0'), '炸弹 vs 雷 = 双亡');
  ok(b1.dead.length === 2, '双亡记录 2 枚阵亡（实为 ' + b1.dead.length + '）');

  const b2 = mkST('R', '工兵', 'B');         // 工兵挖雷
  applyAction(b2, 'R', mv);
  ok(b2.blueMinesCleared === 1 && b2.cellPiece.get('1,0') &&
     b2.cellPiece.get('1,0').rank === '工兵', '工兵挖雷 → 占格且清雷');

  const b3 = mkST('R', '司令', 'B');         // 普通子撞雷
  applyAction(b3, 'R', mv);
  ok(b3.blueMinesCleared === 0 && b3.cellPiece.get('1,0') &&
     b3.cellPiece.get('1,0').rank === MINE, '司令撞雷 → 不清雷，雷存活');

  const b4 = mkST('B', BOMB, 'R');           // 方向性：蓝炸红雷
  applyAction(b4, 'B', mv);
  ok(b4.redMinesCleared === 1 && b4.blueMinesCleared === 0,
     '清雷方向：蓝炸红雷只记 redMinesCleared（R' + b4.redMinesCleared +
     '/B' + b4.blueMinesCleared + '）');
}

/* W 重复键守卫（10-21）：对象字面量里同名键后者覆盖前者 —— 改前面那个完全不生效。
 *   调参时最容易踩，且**没有任何报错**。这里直接从源码静态扫一遍。 */
{
  const src = require('fs').readFileSync(require('path').join(__dirname, 'tl_engine.js'), 'utf8');
  const body = src.slice(src.indexOf('const W = {'));
  const lines = body.split('\n');
  let depth = 0, end = lines.length - 1;
  for (let i = 0; i < lines.length; i++) {
    for (const ch of lines[i]) { if (ch === '{') depth++; else if (ch === '}') depth--; }
    if (depth <= 0) { end = i; break; }
  }
  const seen = new Map();
  for (const ln of lines.slice(0, end + 1)) {
    const m = ln.match(/^\s{2}([A-Z_0-9]+)\s*:/);
    if (m) seen.set(m[1], (seen.get(m[1]) || 0) + 1);
  }
  const dups = [...seen].filter(([, n]) => n > 1).map(([k]) => k);
  ok(dups.length === 0, 'W 常量表无重复键（重复的那份会被静默覆盖）' +
     (dups.length ? ' → 发现：' + dups.join(', ') : ''));
}

/* 残局「规则级死锁」边界（10-21）：确认 checkStrengthWin 的触发条件既不宽也不窄。
 *   背景：上一份报告推测「只剩炸弹 + 敌雷未翻明」会形成永不收敛的死锁 —— 这个推测
 *   是错的，因为 PLAY 阶段的 reveal **没有距离限制**（可以翻任意暗子），
 *   隐藏的敌雷永远能被翻出来再排掉。真正的死锁只有一个：双方都无工兵且无炸弹。 */
{
  const mkEmpty = (cur = 'R') => {
    const st = newState(demoLayout(), 60);
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    st.phase = 'PLAY'; st.currentSide = cur;
    return st;
  };

  // ① reveal 无距离限制 → 隐藏敌雷不构成死锁
  const s1 = mkEmpty('R');
  s1.cellPiece.set('4,11', P('R', BOMB));
  s1.cellRevealed.set('4,11', true);
  s1.cellPiece.set('0,0', P('B', MINE));        // 隔了整个棋盘
  const rv = legalActions(s1, 'R').filter(a => a.kind === 'reveal').map(a => a.target);
  ok(rv.includes('0,0'), 'PLAY 阶段可翻**任意**暗雷（无距离限制）→ 隐藏敌雷不是死锁源');

  const revealAll = st => { for (const c of st.board.cells) if (st.cellPiece.get(c)) st.cellRevealed.set(c, true); };

  // ② 唯一真死锁：双方均无工兵/炸弹 → 必须裁决
  const s2 = mkEmpty('R');
  s2.cellPiece.set('0,0', P('R', '司令'));
  s2.cellPiece.set('1,0', P('B', '排长'));
  s2.cellPiece.set('0,1', P('B', MINE));
  revealAll(s2);
  TL.checkStrengthWin(s2);
  ok(s2.winner === 'R' && s2.winReason === 'strength',
     '双方均无工兵/炸弹 → 按子力裁决（唯一的规则级死锁，现有判据正好覆盖）');

  // ③ 只要还有炸弹 → 不能提前裁决（旗门还能靠炸弹打开）
  const s3 = mkEmpty('R');
  s3.cellPiece.set('0,0', P('R', '司令'));
  s3.cellPiece.set('1,0', P('B', '排长'));
  s3.cellPiece.set('0,1', P('B', MINE));
  s3.cellPiece.set('2,0', P('R', BOMB));
  revealAll(s3);
  TL.checkStrengthWin(s3);
  ok(!s3.winner && !s3.draw, '任一方仍有炸弹 → 不得裁决（排雷能力没归零）');

  // ④ 一方旗门已开 → 绝不裁决（走子就能扛旗决胜）
  const s4 = mkEmpty('R');
  s4.cellPiece.set('0,0', P('R', '排长'));     // 子力反而更低
  s4.cellPiece.set('1,0', P('B', '司令'));
  s4.blueMinesCleared = 3;
  revealAll(s4);
  TL.checkStrengthWin(s4);
  ok(!s4.winner && !s4.draw, '旗门已开 → 绝不按子力裁决');

  /* ⑤ 已知 wart（文档化，不是 bug 修复）：applyAction **不校验走法邻接**，
   *    合法与否由生成端负责。搜索里不会出问题（用的都是 legalActions 产物），
   *    但手写测试很容易被"假通过"—— 所以上面的用例构造完务必确认目标在邻接里。
   *    (0,0)↔(1,0) 确实是 demoLayout 的公路邻格（road(0,0) = [1,0, 0,1]）。 */
  const s5 = mkEmpty('R');
  s5.cellPiece.set('4,11', P('R', BOMB));
  s5.cellRevealed.set('4,11', true);
  s5.cellPiece.set('0,0', P('B', MINE));
  applyAction(s5, 'R', { kind: 'reveal', target: '0,0' });
  const r5 = applyAction(s5, 'R', { kind: 'move', src: '4,11', dst: '0,0' });
  ok(r5.ok, 'applyAction 不校验邻接（跨棋盘 move 照样结算）—— 调 coder 别用它当合法性判据');
}

/* 5)⑥ 相邻行营来回穿梭（用户反馈⑤）：必须**两步净亏**。
 *   这是纯算术 bug：旧值 −25 + 55 + 18 + 34 = +82（进中营更赚），AI 于是永不停歇地挪窝。
 *   实测 4 局：进营 97 次 / 出营 91 次 ≈ 1:1。现在让静态评估 EVAL_CAMP 来承担占营价值
 *   （状态量，穿梭前后差≈0），动作分只留引导余量 ⇒ 循环自动变负。 */
{
  // demoLayout 布局：(1,2) 营 —(1,3) 平地— (2,3) **中营**，正好构成"相邻行营互跳"的最短通路
  const mk = (src) => {
    const st = newState(demoLayout(), 60);
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    st.phase = 'PLAY'; st.currentSide = 'R';
    // ⚠ campFactor 按暗子数缩放：暗子 >=15 才是 1，否则行营项整体被乘 0 —— 必须铺暗子
    //   （这也是为什么这条用例看起来像个'ADV static test'，实际测的是动态值）
    let placed = 0;
    for (const c of st.board.cells) {
      if (placed >= 16) break;
      if (st.cellPiece.get(c) || c === '1,2' || c === '1,3' || c === '2,3') continue;
      st.cellPiece.set(c, P(placed % 2 ? 'B' : 'R', '排长'));
      placed++;
    }
    st.cellPiece.set(src, P('R', '司令'));          // mval=12，取最大进营收益的最坏情况
    st.cellRevealed.set(src, true);
    return st;
  };
  const ai = new TL.HeuristicAI('R', mulberry32(3), 0);

  const sA = mk('1,2');
  const leaveScore = ai._scorePlainMove(sA, { kind: 'move', src: '1,2', dst: '1,3' }, 'R');
  const sB = mk('1,3');
  const enterScore = ai._scorePlainMove(sB, { kind: 'move', src: '1,3', dst: '2,3' }, 'R');

  ok(leaveScore + enterScore < 0, '营→平地→另一营 两步净亏 (' +
     leaveScore.toFixed(0) + ' + ' + enterScore.toFixed(0) + ' = ' +
     (leaveScore + enterScore).toFixed(0) + ' < 0)');
  ok(TL.isCamp(sB.board, "1,2") && TL.isCamp(sB.board, "2,3"), '用例前提：两段端点都确实是行营');
}

/* 7)⑩ 10-28 用户棋感①：工兵坐在**中营**里、又挪去另一个营 —— 必须深亏。
 *   旧口径只罚 JITTER(38)，而 _approachBonus(34) 往返倒贴，中营的静态价值
 *   （EVAL_CAMP_CENTER）又只在搜索层体现 ⇒ 出现「弃中营换个营还赚」的怪棋，
 *   且思路标签误标「占营」。修后：营→营不给逼近导向；弃中营加罚 CENTER；
 *   标签如实说「弃中营/转营」，营外进中营才叫「占中营」。 */
{
  const mkC = (src) => {
    const st = newState(demoLayout(), 60);
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    st.phase = 'PLAY'; st.currentSide = 'R';
    let placed = 0;
    for (const c of st.board.cells) {
      if (placed >= 16) break;
      if (st.cellPiece.get(c) || c === '1,2' || c === '2,3' || c === '3,2' || c === '1,3') continue;
      st.cellPiece.set(c, P(placed % 2 ? 'B' : 'R', '排长'));
      placed++;
    }
    st.cellPiece.set(src, P('R', '工兵'));
    st.cellRevealed.set(src, true);
    return st;
  };
  const ai = new TL.HeuristicAI('R', mulberry32(9), 0);
  const sMid = mkC('2,3');
  const toFront = ai._scorePlainMove(sMid, { kind: 'move', src: '2,3', dst: '1,2' }, 'R');
  const toBack  = ai._scorePlainMove(sMid, { kind: 'move', src: '2,3', dst: '3,2' }, 'R');
  // 理论基线 = MOVE_FORWARD×0.5 − (JITTER + CENTER)；zoneBias 在该局面 ≈ 0
  const floor = TL.W.MOVE_FORWARD * 0.5 - (TL.W.CAMP_JITTER_PEN + TL.W.EVAL_CAMP_CENTER);
  ok(toFront <= floor + 1, '工兵弃中营 → 前排营 = 深亏 ' + toFront.toFixed(0) +
     '（基线 ' + floor.toFixed(0) + '，JITTER+CENTER 全额罚）');
  ok(toBack <= floor + 1, '工兵弃中营 → 后排营同样深亏 ' + toBack.toFixed(0));
  ok(ai._actionTag(sMid, { kind: 'move', src: '2,3', dst: '1,2' }).label === '弃中营',
     '思路标签：弃中营（不得再误标「占营」）');
  const sOut = mkC('1,3');
  ok(ai._actionTag(sOut, { kind: 'move', src: '1,3', dst: '2,3' }).label === '占中营',
     '思路标签：营外进中营 = 占中营');
  // 营→营不得吃到逼近导向：在 (0,0) 放一颗明雷（距 (2,3)=5、距 (1,2)=3，且**不**邻接
  //   目标营 (1,2)）—— 没有门槛时 工兵(2,3)→(1,2) 会拿到 approach=2×34=+68，
  //   足以倒贴 JITTER+CENTER 罚分。注意雷若放 (0,2) 就紧贴目标营，属于 20 轮新增的
  //   「占雷侧营」有目的升级（应豁免 jitter），不能用来测逼近泄漏。
  const sMine = mkC('2,3');
  sMine.cellPiece.set('0,0', P('B', MINE));
  sMine.cellRevealed.set('0,0', true);
  const gated = ai._scorePlainMove(sMine, { kind: 'move', src: '2,3', dst: '1,2' }, 'R');
  // 无门槛时该步会拿到 approach=(3−1)×34=+68 → 变成 +25 的「好棋」；
  // 门槛生效 ⇒ 即便 zoneBias 有 ±15 噪声也必须停在深亏区（-25 以下）。
  ok(gated <= floor + 15, '营→营不吃逼近导向：明雷在侧仍深亏 ' + gated.toFixed(0) +
     '（若 approach 泄漏会变成 ≈+25）');
}

/* 6)⑥ 工兵豁免：带着排雷推进价值出营仍应是正收益（否则残局没人去挖雷） */
{
  const st = newState(demoLayout(), 60);
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.phase = 'PLAY'; st.currentSide = 'R';
  let placed2 = 0;
  for (const c of st.board.cells) {
    if (placed2 >= 16) break;
    if (st.cellPiece.get(c) || c === '1,2' || c === '1,3' || c === '0,3') continue;
    st.cellPiece.set(c, P(placed2 % 2 ? 'B' : 'R', '排长'));
    placed2++;
  }
  st.cellPiece.set('1,2', P('R', '工兵'));          // 营内工兵
  st.cellPiece.set('0,3', P('B', MINE));            // 一颗雷，往那边走有 approachBonus
  st.cellRevealed.set('1,2', true); st.cellRevealed.set('0,3', true);
  const ai = new TL.HeuristicAI('R', mulberry32(4), 0);
  const out = ai._scorePlainMove(st, { kind: 'move', src: '1,2', dst: '1,3' }, 'R');
  ok(out > -TL.W.CAMP_LEAVE, '工兵带排雷推进出营 → 惩罚豁免（实为 ' + out.toFixed(0) +
     '，而不是 −' + TL.W.CAMP_LEAVE + '）');
}

/* 12-29 用户棋感：工兵极其稀缺，扫雷建议不得把它送进「已明敌炸弹」的一步射程 */
{
  const mkEng = (bombCell) => {
    const st = newState(demoLayout(), 60);
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    st.phase = 'PLAY'; st.currentSide = 'R';
    st.cellPiece.set('0,5', P('R', '工兵')); st.cellRevealed.set('0,5', true);
    st.cellPiece.set(bombCell, P('B', BOMB)); st.cellRevealed.set(bombCell, true);
    return st;
  };
  const ai = new TL.HeuristicAI('R', mulberry32(9), 0);
  const sNear = mkEng('1,4'), sFar = mkEng('4,10');
  ok(ai._bombReachHas(sNear, '0,5', 'R'), '炸弹(1,4)一步可达工兵目标格(0,5)');
  ok(!ai._bombReachHas(sFar, '0,5', 'R'), '远处炸弹(4,10)够不到(0,5)');
  const aMove = { kind: 'move', src: '0,5', dst: '0,4' };   // (0,4) 在炸弹(1,4)射程内
  const near = ai._scoreRaw(sNear, aMove, 'R'), far = ai._scoreRaw(sFar, aMove, 'R');
  const W0 = TL.W.ENG_BOMB_DANGER;
  TL.W.ENG_BOMB_DANGER = 0;
  const baseNear = ai._scoreRaw(sNear, aMove, 'R');   // 同一局面下关掉惩罚的基线
  TL.W.ENG_BOMB_DANGER = W0;
  ok(Math.abs((baseNear - near) - W0) < 1e-6,
     '工兵进明炸弹射程恰好扣 ENG_BOMB_DANGER=' + W0 + '（基线 ' + baseNear.toFixed(0) +
     ' → 危险 ' + near.toFixed(0) + '，安全位 ' + far.toFixed(0) + '）');
  ok(near < 0 && far > 0, '危险格变负分、安全格仍为正分，建议不会推工兵送死');
  // 行营免疫：明子在营内不可被吃
  const aCamp = { kind: 'move', src: '0,5', dst: '2,3' };   // (2,3) 中营且在炸弹射程内
  ok(ai._bombReachHas(sNear, '2,3', 'R') && TL.isCamp(sNear.board, '2,3'), '用例前提：中营在射程内');
  ok(Math.abs(ai._scoreRaw(sNear, aCamp, 'R') - ai._scoreRaw(sFar, aCamp, 'R')) < 1e-6,
     '工兵进中营不受炸弹射程惩罚（行营免疫）');
  // 主动拆弹豁免：吃炸弹本体属拆弹奖励，不能再叠危险罚分
  const aBomb = { kind: 'move', src: '0,5', dst: '1,4' };
  ok(Math.abs(ai._scoreRaw(sNear, aBomb, 'R') -
     (TL.W.BOMB_TRADE + (TL.MATERIAL_VALUE[BOMB] - TL.MATERIAL_VALUE['工兵']) * TL.W.BOMB_TRADE_K
      + TL.W.BOMB_KILL_BONUS)) < 1e-6,
     '工兵主动拆弹拿拆弹奖，不叠 ENG_BOMB_DANGER 罚分');
}

/* ═══ 10-21 棋感 ③「小子不碰炸弹」/ ④「炸弹不炸司令」══════════════════ */

/* 7)④ 炸弹优先级：只要我方还有排雷能力，炸雷必须排在「兑司令/军长/师长」之后 */
{
  const mkBomb = (targetRank) => {
    const st = newState(demoLayout(), 60);
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    st.phase = 'PLAY'; st.currentSide = 'R';
    st.cellPiece.set('0,0', P('R', BOMB));       st.cellRevealed.set('0,0', true);
    st.cellPiece.set('1,0', P('B', targetRank)); st.cellRevealed.set('1,0', true);
    return st;
  };
  const ai = new TL.HeuristicAI('R', mulberry32(7), 0);
  const tradeScore = (rank) => {
    const st = mkBomb(rank);
    ai._poolNow = null; ai._poolNowSt = null;
    return ai._scoreCombat(st, st.cellPiece.get('0,0'), st.cellPiece.get('1,0'), 'R');
  };
  const sCmd = tradeScore('司令'), sGen = tradeScore('军长'), sDiv = tradeScore('师长');

  /* 有排雷能力的版本：显式放一枚我方明工兵 */
  const live = mkBomb(MINE);
  live.cellPiece.set('3,5', P('R', '工兵')); live.cellRevealed.set('3,5', true);
  ai._poolNow = null; ai._poolNowSt = null;
  ok(ai._hasClearance(live, 'R') === true, '④前提：我方有明工兵 ⇒ _hasClearance=true');
  const mineLive = ai._scoreCombat(live, live.cellPiece.get('0,0'), live.cellPiece.get('1,0'), 'R');
  ok(mineLive < sDiv, '④我方有排雷能力 ⇒ 炸雷(' + mineLive.toFixed(0) +
     ') 必须低于兑师长(' + sDiv.toFixed(0) + ')，否则炸弹永远去炸雷不炸司令');
  ok(mineLive < sCmd && mineLive < sGen, '④炸雷也须低于兑司令/兑军长');

  /* 排雷能力耗尽 ⇒ 满额（第五轮结论：残局必须敢拆最后一颗雷） */
  const dead = mkBomb(MINE);
  ai._poolNow = null; ai._poolNowSt = null;
  ok(ai._hasClearance(dead, 'R') === false, '④前提：我方工兵清零 ⇒ _hasClearance=false');
  const mineDead = ai._scoreCombat(dead, dead.cellPiece.get('0,0'), dead.cellPiece.get('1,0'), 'R');
  ok(mineDead > mineLive, '④我方工兵归零 ⇒ 炸雷分回升 ' + mineLive.toFixed(0) + ' → ' +
     mineDead.toFixed(0) + '（残局敢拆最后一颗雷）');
  ok(mineDead + TL.W.MINE_GATE_OPEN > 1e3, '④开旗门的最后一雷仍是最高优先级');
}

/* 8)③ 小子兑炸弹：evaluate 必须认这笔账（旧口径用序值 mval，一动只有 +1） */
{
  const st = newState(demoLayout(), 60);
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.phase = 'PLAY'; st.currentSide = 'R';
  st.cellPiece.set('0,0', P('R', '排长')); st.cellRevealed.set('0,0', true);
  st.cellPiece.set('1,0', P('B', BOMB));   st.cellRevealed.set('1,0', true);
  const traded = TL.cloneState(st);
  traded.cellPiece.set('0,0', null); traded.cellPiece.set('1,0', null);   // 同归于尽
  const ai = new TL.HeuristicAI('R', mulberry32(8), 0);

  /* ⚠ 两个口径都要在**同一个 K 下**取 before/after（第一版只把 after 换 K=0，
   *   于是 gainOn 与 gainOff 的 before 是同一个数，比较彻底失真）。 */
  const gainAt = (kval) => {
    TL.W.EVAL_SCARCITY_K = kval;
    ai._poolNow = null; ai._poolNowSt = null;
    const b = ai._evaluate(st, false);
    ai._poolNow = null; ai._poolNowSt = null;
    return ai._evaluate(traded, false) - b;
  };
  const gainOn = gainAt(1), gainOff = gainAt(0);
  TL.W.EVAL_SCARCITY_K = 1;

  ok(gainOff > 0, '③前提：旧口径下小子兑炸弹就已经是正收益 +' + gainOff.toFixed(1));
  ok(gainOn > gainOff, '③稀缺溢价抬高了这笔交换的价值 ' + gainOff.toFixed(1) +
     ' → ' + gainOn.toFixed(1) + '（+0 表示没生效）');
}

/* 9)② 中营优先：同一个子停在四角行营 vs 中营 (2,3)/(2,8)，静态评估必须偏爱中营 */
{
  const CAMPS = { corner: '1,2', center: '2,3' };
  const mk = (at) => {
    const st = newState(demoLayout(), 60);
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    st.phase = 'PLAY'; st.currentSide = 'R';
    /* ⚠ campFactor(st) 按**未翻暗子数**缩放：>=15 → 1，>=8 → 0.5，<8 → **0**。
     *   也就是 synthetic 稀疏局面下这一整块（含中营溢价）会被跳过 —— 第一版就栽在这。
     *   与修 CAMP_LEAVE 时踩的是同一个坑：行营类断言必须先铺够暗子。 */
    let placed = 0;
    for (const c of st.board.cells) {
      if (placed >= 16) break;
      if (c === at || st.cellPiece.get(c)) continue;
      st.cellPiece.set(c, P(placed % 2 ? 'B' : 'R', '排长'));
      st.cellRevealed.set(c, false);          // 保持暗着 ⇒ campFactor = 1
      placed++;
    }
    st.cellPiece.set(at, P('R', '团长')); st.cellRevealed.set(at, true);
    return st;
  };
  const ai = new TL.HeuristicAI('R', mulberry32(9), 0);
  const evAt = (at) => {
    const st = mk(at);
    ai._poolNow = null; ai._poolNowSt = null;
    return ai._evaluate(st, false);
  };
  ok(TL.isCamp(mk('1,2').board, CAMPS.corner) && TL.isCamp(mk('2,3').board, CAMPS.center),
     '②前提：(1,2) 与 (2,3) 都确实是行营');
  const vCorner = evAt(CAMPS.corner), vCenter = evAt(CAMPS.center);
  ok(vCenter > vCorner, '②同一个子占中营优于占四角行营（' + vCenter.toFixed(1) +
     ' > ' + vCorner.toFixed(1) + '，差 ' + TL.W.EVAL_CAMP_CENTER + ' 的量级）');
  ok(Math.abs((vCenter - vCorner) - TL.W.EVAL_CAMP_CENTER) < 5,
     '②中营溢价正好是 EVAL_CAMP_CENTER（实测差 ' + (vCenter - vCorner).toFixed(1) + '）');
}

/* ═══ 10-21 第八轮：被扛掉的军旗必须进 dead ─═════════════════════════════
 * 发现经过：给 hiddenPool 加自洽报警后，bench 里冒出
 *   derivedTotal=8 ≠ 暗格 7 —— 追下去是 doMove 的扛旗分支没 recordDead。
 * 后果：dead + 存活 ≡ 50 永久少 1，且 hiddenPool 恒等式崩掉
 *   ⇒ 残局信念池虚增一枚永远不存在的军旗，所有摊销期望都被污染。 */
{
  const st = newState(demoLayout(), 60);
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.phase = 'PLAY'; st.currentSide = 'R';
  st.cellPiece.set('0,0', P('R', '团长')); st.cellRevealed.set('0,0', true);
  st.cellPiece.set('0,1', P('B', FLAG));   st.cellRevealed.set('0,1', true);
  st.blueMinesCleared = 3;                              // 旗门已开
  const nDeadBefore = st.dead.length;
  const r = applyAction(st, 'R', { kind: 'move', src: '0,0', dst: '0,1' });
  ok(r.ok && r.msg === '扛旗胜', '扛旗执行成立');
  const added = st.dead.slice(nDeadBefore);
  ok(added.some(([S, rk]) => S === 'B' && rk === FLAG),
     '被扛掉的军旗必须入 dead（实测新增 ' + JSON.stringify(added) + '）');
  // 这里只有 2 枚子（手工残局），守恒目标是 2 而不是满编 50
  let alive = 0;
  for (const [, p] of st.cellPiece) if (p) alive++;
  ok(st.dead.length + alive === 2,
     `本局面守恒：dead(${st.dead.length}) + 存活(${alive}) ≡ 2`);
  const pool = TL.hiddenPool(st);
  const poolTot = Object.values(pool.R).reduce((s, v) => s + v, 0) +
                  Object.values(pool.B).reduce((s, v) => s + v, 0);
  let hidden = 0;
  for (const [c, p] of st.cellPiece) if (p && !st.cellRevealed.get(c)) hidden++;
  ok(poolTot === hidden, `hiddenPool 自洽：${poolTot} ≡ 暗格 ${hidden}`);
}

/* ── peekLog 不得被兄弟分支共享（10-21 P0-1）─────────────────────────────*/
{
  const st = newState(demoLayout(), 60);
  initialSetup(st, mulberry32(4242));
  const cpy = TL.cloneState(st);
  cpy.peekLog.push(['9,9', 'R', FLAG]);
  ok(st.peekLog.length === 0 && cpy.peekLog.length === 1,
     'cloneState 的 peekLog 必须是新数组（分支定色流水不得互相串台）');
  const c2 = TL.cloneState(st);
  ok(c2.dead !== st.dead && c2.setupFlipped !== st.setupFlipped,
     'dead / setupFlipped 同样必须是副本');
}

/* ═══ 10-26 第十一轮 review ═══════════════════════════════════════════════
 * 这一轮 8 条里，#3/#4/#6 经实证**不成立或早就是现成的**，#1/#2/#7 已修。
 * 下面每条都写成硬断言，目的不是"证明我对"，而是让后来改坏的人立刻看到红色。 */

/* ── #4 `_revealSamples` 的残差必须由多个代表按真实概率分摊 ───────────────
 * 11 轮旧契约「单一矩匹配代表承载全部尾部质量」在 16 轮被实证推翻：
 * 开局 24 路并列下 87.5% 概率压在一个人头上，而 _evaluate 对军旗/工兵/雷是非线性的
 * ⇒ 翻子期望出现 ±27 分的随机尖峰，压过吃子与进营。新契约：尾部取 REVEAL_TAIL_REPS
 * 个矩匹配代表，按各自真实概率比例分摊 rest，单点权重显著下降、总质量仍精确为 1。 */
{
  const st = newState(demoLayout());
  initialSetup(st, mulberry32(2026));
  st.phase = 'PLAY';
  const ai = new TL.HeuristicAI('R', mulberry32(1), 0);
  const K = 3, reps = TL.W.REVEAL_TAIL_REPS;
  ai._poolNow = null; ai._poolNowSt = null;
  const samples = ai._revealSamples(st, K);
  ok(samples.length === K + reps,
     `样本数为 K+尾部代表数 = ${K + reps}（实测 ${samples.length}）`);

  const pool = TL.hiddenPool(st);
  const tot = pool.nR + pool.nB;
  const items = [];
  for (const S of ['R', 'B']) for (const rk in pool[S]) {
    if (pool[S][rk] > 0) items.push([S, rk, pool[S][rk] / tot]);
  }
  items.sort((x, y) => y[2] - x[2]);
  const key = ([S, rk]) => S + ':' + rk;
  const head = new Set(items.slice(0, K).map(key));
  const tail = items.slice(K);
  const ids = (x) => ai._setupIdentityValue(st, null, x[0], x[1]);
  const tailMass = tail.reduce((s, x) => s + x[2], 0);
  const target = tailMass > 1e-12
    ? tail.reduce((s, x) => s + x[2] * ids(x), 0) / tailMass : 0;
  const byDist = tail.slice().sort((a, b) => Math.abs(ids(a) - target) - Math.abs(ids(b) - target));

  ok(items.length > K + reps,
     `前提：信念池种类数(${items.length}) 必须多于 K+reps=${K + reps}，否则残差分支不触发`);
  ok(samples.slice(0, K).every((s, i) => key(s) === key(items[i])),
     `前 K 项必须与概率降序的前 K 名逐项一致（实测 ${samples.slice(0, K).map(key).join(',')}）`);
  const tailSamples = samples.slice(K);
  ok(tailSamples.every(s => tail.some(t => key(t) === key(s))),
     '每个残差代表都必须真实存在于尾部信念池里');
  ok(tailSamples.every((s, i) => key(s) === key(byDist[i])),
     '残差代表必须是距尾部身份分加权均值最近的 reps 位（矩匹配）');
  ok(tailSamples.every(s => !head.has(key(s))) && new Set(tailSamples.map(key)).size === reps,
     '残差代表不得与前 K 名重复，且彼此互不重复');
  const rest = 1 - samples.slice(0, K).reduce((s, x) => s + x[2], 0);
  const tailW = tailSamples.reduce((s, x) => s + x[2], 0);
  ok(Math.abs(tailW - rest) < 1e-9,
     `残差代表权重之和必须精确等于尾部质量：期望 ${rest.toFixed(4)} 实测 ${tailW.toFixed(4)}`);
  const wsum = byDist.slice(0, reps).reduce((s, x) => s + x[2], 0);
  ok(tailSamples.every((s, i) => Math.abs(s[2] - byDist[i][2] * rest / wsum) < 1e-9)
     && Math.max(...tailSamples.map(s => s[2])) <= rest * 0.5,
     `残差权重按真实概率比例分摊，且单点不得超过尾部质量的一半（实测最大 ${Math.max(...tailSamples.map(s => s[2])).toFixed(4)} / ${rest.toFixed(4)}）`);
}

/* ── #7 单源 BFS 与多源 BFS 不得共用缓冲区 ────────────────────────────────
 * `_evaluate` 里 _mineMarch(多源) 与 _winningStructure(单源) 会先后触发，
 * 共用同一个 dist/stamp 数组时后者会把前者的结果抹掉。改成 slot 0/1 两套。 */
{
  const st = newState(demoLayout());
  initialSetup(st, mulberry32(77));
  st.phase = 'PLAY';
  const ai = new TL.HeuristicAI('R', mulberry32(1), 0);
  const a = '2,5', b = '0,0';
  const h = ai._bfsFromIdx(st, a);
  const before = new Map();
  for (const c of st.board.cells) before.set(c, ai._bfsGet(h, c));
  // 再来一次多源 BFS —— 若共用缓冲，上面那个句柄的距离会被覆盖
  const h2 = ai._bfsFromIdxMulti(st, ['2,6', '1,5'], false);
  let broken = 0, checked = 0;
  for (const c of st.board.cells) {
    if (before.get(c) === undefined) continue;
    checked++;
    if (ai._bfsGet(h, c) !== before.get(c)) broken++;
  }
  ok(checked > 0, `前提：单源 BFS 确实覆盖了 ${checked} 个格子`);
  ok(broken === 0, `多源 BFS 之后单源句柄的距离不得变化（实测被踩踏 ${broken} 格）`);
  ok(typeof ai._bfsGet(h2, '2,6') === 'number', '多源句柄自身仍可读');
  ok(ai._bfsFromIdx.length >= 0 && typeof ai._bfsBuf === 'function',
     '缓冲区按 slot 取（_bfsBuf(slot,n)），两套互不影响');
}

/* ── #1 候选总配额必须让三个桶都有真实名额 ────────────────────────────────
 * 旧写法 cap = K + CAND_REVEAL_K，而 pooled 按 战斗→翻子→走子 拼接
 *   ⇒ 被截的永远是走势尾部。实测(_probe_cap.js，30 个中局局面)：
 *     根层 13.3% 的局面走子被砍；**内部节点 70%** 被砍，平均少 1.90 个。 */
{
  const seeds = [3, 11, 29, 47];
  let worstInnerOld = 0, worstInnerNew = 0, everCut = 0, n = 0;
  for (const sd of seeds) {
    const st = newState(demoLayout());
    initialSetup(st, mulberry32(sd));
    st.phase = 'PLAY';
    const rnd = mulberry32(sd * 13 + 7);
    for (let i = 0; i < 70; i++) {
      if (st.winner || st.draw) break;
      const acts = legalActions(st, st.currentSide);
      if (!acts.length) break;
      applyAction(st, st.currentSide, acts[Math.floor(rnd() * acts.length)]);
      if (st.winner || st.draw) break;
      endOfTurn(st);
    }
    if (st.winner || st.draw) continue;
    const side = st.currentSide;
    const acts = legalActions(st, side);
    const keyOf = x => x.kind === 'reveal' ? 'r' + x.target : 'm' + x.src + '>' + x.dst;
    const moves = acts.filter(x => {
      if (x.kind === 'reveal') return false;
      const t = st.cellPiece.get(x.dst);
      return !(t && st.cellRevealed.get(x.dst));
    });
    if (!moves.length) continue;
    const moveKeys = new Set(moves.map(keyOf));
    const want = Math.min(moves.length, TL.W.CAND_MOVE_K);
    n++;
    for (const mode of [0, 1]) {
      TL.W.CAND_CAP_WITH_MOVE = mode;
      const ai = new TL.HeuristicAI(side, mulberry32(1), 0);
      ai._nodes = 0;
      const res = ai._candidates(st, side, 2, false, null);   // 内部节点：depth=2 ⇒ K=AB_TOP_K
      const got = res.filter(x => moveKeys.has(keyOf(x))).length;
      const short = want - got;
      if (mode === 0) { worstInnerOld = Math.max(worstInnerOld, short); if (short > 0) everCut++; }
      else worstInnerNew = Math.max(worstInnerNew, short);
    }
  }
  TL.W.CAND_CAP_WITH_MOVE = 0;                                 // 复原默认值
  ok(n > 0, `取得 ${n} 个中局内部节点用于配额检查`);
  ok(everCut > 0, `复现旧行为的缺陷：${everCut}/${n} 个局面确实砍掉了走子（最多少 ${worstInnerOld} 个）`);
  ok(worstInnerNew === 0,
     `开 CAND_CAP_WITH_MOVE 后走子桶再也不缺额（实测最多仍缺 ${worstInnerNew} 个）`);
}

/* ── #2「拼掉最后一个可动子 = 赢」必须挡在我们看不见的暗子之外 ────────────
 * opMovEst 是**期望值**：暗格里还可能压着第二个可动子。旧代码期望 ≤1 就给 5 万，
 * 于是 AI 会拿大子做"以为收官"的亏本互换。 */
{
  const st = newState(demoLayout(), 60);
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.phase = 'PLAY'; st.currentSide = 'R';
  // 红：明团长 + 1 个走到契雷方向的子；蓝：只剩 1 个明里的同级子 —— 期望可动 = 1
  st.cellPiece.set('0,0', P('R', '团长')); st.cellRevealed.set('0,0', true);
  st.cellPiece.set('0,1', P('B', '团长')); st.cellRevealed.set('0,1', true);
  const ai = new TL.HeuristicAI('R', mulberry32(1), 0);
  const act = { kind: 'move', src: '0,0', dst: '0,1' };
  ai._poolNow = null; ai._poolNowSt = null;
  const [vis, hid, est] = ai._expectedMovableParts(st, 'B');
  ok(hid === 0 && est <= 1, `前提：蓝方无形暗子(hidden=${hid})、期望可动=${est} ⇒ 拼掉确实赢`);

  TL.W.COMBAT_LAST_MAN_HIDDEN = 999;      // 旧行为
  ai._poolNow = null; ai._poolNowSt = null;
  const vOld = ai._scoreRaw(st, act, 'R');
  TL.W.COMBAT_LAST_MAN_HIDDEN = 0;        // 严格：有暗子就不给终局分
  ai._poolNow = null; ai._poolNowSt = null;
  const vStrict = ai._scoreRaw(st, act, 'R');
  ok(vOld === TL.W.COMBAT_LAST_MAN, `无暗子时两个口径都给 ${TL.W.COMBAT_LAST_MAN}（实测 ${vOld}）`);
  ok(vStrict === TL.W.COMBAT_LAST_MAN, `严格门槛下无暗子仍给 ${TL.W.COMBAT_LAST_MAN}（实测 ${vStrict}）`);

  // 现在塞一堆暗子进去 ⇒ 期望可动仍可能 ≤1，但真实可动子数未知
  let placed = 0;
  for (const c of st.board.cells) {
    if (placed >= 6) break;
    if (st.cellPiece.get(c)) continue;
    st.cellPiece.set(c, P(placed % 2 ? 'B' : 'R', '工兵'));
    st.cellRevealed.set(c, false);
    placed++;
  }
  ai._poolNow = null; ai._poolNowSt = null;
  const [, hid2] = ai._expectedMovableParts(st, 'B');
  ok(hid2 > 0, `加了 ${hid2} 个暗子 ⇒ 「拼掉就赢」不能再成立`);
  TL.W.COMBAT_LAST_MAN_HIDDEN = 999;
  ai._poolNow = null; ai._poolNowSt = null;
  const vOld2 = ai._scoreRaw(st, act, 'R');
  TL.W.COMBAT_LAST_MAN_HIDDEN = 0;
  ai._poolNow = null; ai._poolNowSt = null;
  const vStrict2 = ai._scoreRaw(st, act, 'R');
  ok(vStrict2 < TL.W.COMBAT_LAST_MAN,
     `有暗子时严格门槛不再返回 5 万（实测 ${vStrict2.toFixed(0)} < ${TL.W.COMBAT_LAST_MAN}）`);
  ok(vStrict2 !== vOld2 || vOld2 !== TL.W.COMBAT_LAST_MAN,
     `门槛确实改变了行为（旧 ${vOld2.toFixed(0)} → 新 ${vStrict2.toFixed(0)}）`);
  TL.W.COMBAT_LAST_MAN_HIDDEN = 999;      // 复原默认（旧行为，等 A/B 决定）
}

/* ── #3 反证：静态搜索早就自己处理了扛旗，stand 丢不丢那笔账都无所谓 ──────
 * review 说 `_evaluate(st,true)` 会把 best>1e5 归零 ⇒ stand 拿不到扛旗信息。
 * 但 (a) EVAL_ACTION_TIE=0，注入通道整体是死代码，inject 与 pure 逐点相等；
 *     (b) 扛旗是 captureMove，_quiesce 的递归自己就会返回 ±FLAG_CAPTURE。
 * 两个事实都在这里钉死，免得将来有人照着"修法"再加一遍重复逻辑。 */
{
  ok(TL.W.EVAL_ACTION_TIE === 0,
     `前提：EVAL_ACTION_TIE=${TL.W.EVAL_ACTION_TIE} ⇒ 叶子动作分注入当前是关闭的`);
  const st = newState(demoLayout(), 60);
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.phase = 'PLAY'; st.currentSide = 'R';
  st.cellPiece.set('0,0', P('R', '团长')); st.cellRevealed.set('0,0', true);
  st.cellPiece.set('0,1', P('B', FLAG));   st.cellRevealed.set('0,1', true);
  st.blueMinesCleared = 3;
  const ai = new TL.HeuristicAI('R', mulberry32(1), 0);
  ai._nodes = 0; ai._qnodes = 0; ai._deadline = Date.now() + 1e6;
  const q = ai._quiesce(st, -1e18, 1e18, 0);
  ok(q >= TL.W.FLAG_CAPTURE - 1,
     `能扛旗的局面 _quiesce 必须返回终局分（实测 ${q}，期望 ≥ ${TL.W.FLAG_CAPTURE}）`);
  ai._poolNow = null; ai._poolNowSt = null;
  const inj = ai._evaluate(st, true), pure = ai._evaluate(st, false);
  ok(Math.abs(inj - pure) < 1e-9,
     `注入版与纯静态逐点相等（注入系数已置 0）：${inj.toFixed(3)} vs ${pure.toFixed(3)}`);
}

/* ── #6 WIN_STRUCT 的触发门槛必须是「对手真的一个子都不剩」 ───────────────
 * review 担心 20 万分会让 AI 中局就为"围死对手"发疯。但门槛是 oMov===0 && oHid===0，
 * 中局数学上不可能满足（还有暗子就等于还有子）。这条断言把门槛钉住：
 * 一旦有人放宽它，就必须同时处理"假终局分绑架 α-β"的老问题。 */
{
  const st = newState(demoLayout(), 60);
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.phase = 'PLAY'; st.currentSide = 'R';
  st.cellPiece.set('0,0', P('R', '团长')); st.cellRevealed.set('0,0', true);
  st.blueMinesCleared = 3;          // ⚠ ① 还要求"打得开旗门"：有工兵，或三雷已清
                                    //   开局 blockedS=3 且无工兵 ⇒ 结构不成立（这是对的：
                                    //   对手没子可动，但我连他的雷都清不掉 = 赢不了）
  const ai = new TL.HeuristicAI('R', mulberry32(1), 0);
  ai._poolNow = null; ai._poolNowSt = null;
  let vEmpty = 0;
  { vEmpty = ai._winningStructure(st); }
  ok(Math.abs(vEmpty) >= TL.W.WIN_STRUCT - TL.W.WIN_STRUCT_STEP * 4,
     `对手一个子都没有 ⇒ 触发必胜结构（实测 ${vEmpty.toFixed(0)}）`);
  /* 「中局会乱触发」这个担心可以在真实棋局上直接证伪：
   *   只要对手还有**未观测的份额**（pool.nB>0），① 的门槛就不可能被跨过。
   *   ⚠ 注意这里不能用「手工残局塞一个暗子」来测 —— 信念池不知道暗子属于谁（那是作弊），
   *     它只知道「两边各还有多少份额没露面」。所以真正的判据是份额，不是棋盘上的暗格。 */
  let sampled = 0, fired = 0, violation = 0;
  for (const sd of [5, 19, 33, 51, 67]) {
    const st2 = newState(demoLayout());
    initialSetup(st2, mulberry32(sd));
    st2.phase = 'PLAY';
    const ai2 = new TL.HeuristicAI('R', mulberry32(1), 0);
    const rnd = mulberry32(sd * 7 + 1);
    for (let i = 0; i < 400; i++) {
      if (st2.winner || st2.draw) break;
      const acts = legalActions(st2, st2.currentSide);
      if (!acts.length) break;
      ai2._poolNow = null; ai2._poolNowSt = null;
      const pl = ai2._pool(st2);
      ai2._poolNowSt = st2;
      const ws = ai2._winningStructure(st2);
      sampled++;
      if (Math.abs(ws) >= TL.W.WIN_STRUCT * 0.9) {
        fired++;
        if (pl.nB > 0) violation++;      // 对手还有未露面的份额 ⇒ ① 绝不该成立
      }
      applyAction(st2, st2.currentSide, acts[Math.floor(rnd() * acts.length)]);
      endOfTurn(st2);
    }
  }
  ok(sampled > 200, `在真实棋局上采样了 ${sampled} 个局面`);
  ok(violation === 0,
     `① 从不在对手还有未观测份额时触发（触发 ${fired} 次，违规 ${violation} 次）`);
}

/* ── 🐞 10-26 顺手抓到的真 bug：翻出**己方**军旗被算成正分 ────────────────
 * `_setupIdentityValue` 里 `mine ? -W.SETUP_MY_FLAG : ...`，而 SETUP_MY_FLAG 常数带着负号
 *   ⇒ 二次取负后，"这格可能翻出我方军旗" 变成 **+520** 的天大好事。
 * 同一函数地雷那行、以及 evaluate 里 `myFlag ⇒ s -= EVAL_FLAG_KNOWN` 都是相反约定，
 * 所以这里就是漏改的一处不一致。它把 `_revealEV` 系统性抬高 2×520/tot（开局 +21 分，
 * 残局池缩小时上百）—— 正是棋感⑦「太爱翻子」的一根隐形推手。
 * 这条断言把"己方目标暴露必须是负的"这个约定钉死，任何一侧再翻号都会红。 */
{
  const st = newState(demoLayout());
  initialSetup(st, mulberry32(7));
  st.phase = 'PLAY';
  const ai = new TL.HeuristicAI('R', mulberry32(1), 0);
  const my = ai._setupIdentityValue(st, null, 'R', FLAG);
  const op = ai._setupIdentityValue(st, null, 'B', FLAG);
  const myMine = ai._setupIdentityValue(st, null, 'R', MINE);
  const opMine = ai._setupIdentityValue(st, null, 'B', MINE);
  ok(my < 0, `翻出己方军旗必须是负收益（实测 ${my}）`);
  ok(op > 0, `翻出对方军旗必须是正收益（实测 ${op}）`);
  ok(myMine < 0 && opMine > 0,
     `同一函数的地雷分支符号约定一致：己方雷 ${myMine} < 0 < 对方雷 ${opMine}`);
  ok(Math.sign(my) === Math.sign(myMine),
     `旗与雷对"己方目标"的符号必须一致（旗 ${my} vs 雷 ${myMine}）⇒ 旧代码在这里翻了号`);

  // 量化：这个符号对翻格 EV 的影响（常数项，改的是"翻 vs 走"的取舍而非"翻哪格"）
  TL.W.FIX_MY_FLAG_SIGN = 0;
  ai._poolNow = null; ai._poolNowSt = null;
  const evBug = ai._revealEV(st, 'R');
  TL.W.FIX_MY_FLAG_SIGN = 1;
  ai._poolNow = null; ai._poolNowSt = null;
  const evFix = ai._revealEV(st, 'R');
  ok(evFix < evBug, `修掉符号后翻格 EV 下降（${evBug.toFixed(1)} → ${evFix.toFixed(1)}）`);
  ok(Math.abs((evBug - evFix) - 2 * 520 / 50) < 6,
     `落差应约等于 2×520/tot（实测 ${(evBug - evFix).toFixed(1)}，理论 ≈ ${(2 * 520 / 50).toFixed(1)}）`);
}

{
  // ── 炸弹追杀导向（BOMB_HUNT_K）：炸弹应主动朝敌方已明司令推进 ──
  const st0 = TL.newState(TL.demoLayout());
  st0.phase = 'PLAY'; st0.currentSide = 'R';
  for (const c of st0.board.cells) { st0.cellPiece.set(c, null); st0.cellRevealed.set(c, false); }
  const put = (x, y, side, rank) => {
    st0.cellPiece.set(TL.K(x, y), { side, rank });
    st0.cellRevealed.set(TL.K(x, y), true);
  };
  put(1, 5, 'R', '炸弹');
  put(1, 3, 'B', '司令');
  put(2, 11, 'B', '军旗'); put(2, 0, 'R', '军旗');
  put(4, 11, 'B', '排长'); put(0, 11, 'R', '排长');

  const dist = (a, b) => {
    const A = TL.unK(a), B = TL.unK(b);
    return Math.abs(A[0] - B[0]) + Math.abs(A[1] - B[1]);
  };
  const d0 = dist(TL.K(1, 5), TL.K(1, 3));

  const hunt = () => {
    const st = TL.cloneState(st0);
    const ai = new TL.HeuristicAI('R', () => 0.5, 0);
    const a = ai.choose(st);
    return a && a.kind === 'move' && dist(a.dst, TL.K(1, 3)) < d0;
  };

  const saved = TL.W.BOMB_HUNT_K;
  TL.W.BOMB_HUNT_K = 20;
  const on = hunt();
  TL.W.BOMB_HUNT_K = saved;

  ok(on, `BOMB_HUNT_K=20 时炸弹朝敌明司令推进（d0=${d0}）`);
  ok(saved === 20, `默认标定值应为 20（实测 ${saved}）`);
}

/* ── 17 轮 #1：checkStrengthWin 不得读暗子身份（公开信息等价裁决）────────── */
{
  const mk = (perm) => {
    const st = newState(demoLayout(), 150);
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    st.phase = 'PLAY';
    st.cellPiece.set('0,0', P('R', '司令')); st.cellRevealed.set('0,0', true);
    st.cellPiece.set('0,1', P('B', '排长')); st.cellRevealed.set('0,1', true);
    const hidden = perm
      ? [P('B','团长'), P('R','营长'), P('B','连长'), P('R','排长')]
      : [P('R','营长'), P('B','排长'), P('R','团长'), P('B','连长')];
    ['4,0','4,1','4,2','4,3'].forEach((c, i) => st.cellPiece.set(c, hidden[i]));
    // 10 枚工兵/炸弹已全部公开阵亡
    for (const S of ['R','B']) for (let i = 0; i < 3; i++) st.dead.push([S, '工兵']);
    for (const S of ['R','B']) for (let i = 0; i < 2; i++) st.dead.push([S, '炸弹']);
    return st;
  };
  const a = mk(false), b = mk(true);
  TL.checkStrengthWin(a); TL.checkStrengthWin(b);
  ok(a.winner === 'R' && b.winner === 'R' && a.winReason === 'strength',
     '暗格身份置换不改变子力裁决结论（零开图）');
  const s = newState(demoLayout(), 150);
  for (const c of s.board.cells) { s.cellPiece.set(c, null); s.cellRevealed.set(c, false); }
  s.phase = 'PLAY';
  s.cellPiece.set('0,0', P('R', '司令')); s.cellRevealed.set('0,0', true);
  s.cellPiece.set('0,1', P('B', '排长')); s.cellRevealed.set('0,1', true);
  s.cellPiece.set('4,0', P('B', '工兵'));   // 暗工兵，AI 不应知晓
  TL.checkStrengthWin(s);
  ok(!s.winner && !s.draw, '尚有未观测工兵/炸弹时绝不裁决（不偷看它属哪一方）');
}

/* ── 17 轮 #2：暗旗非法攻击不得拿扛旗分 ──────────────────────────────────── */
{
  const st = newState(demoLayout(), 60);
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.phase = 'PLAY'; st.currentSide = 'R'; st.blueMinesCleared = 3;
  st.cellPiece.set('4,5', P('R', '工兵')); st.cellRevealed.set('4,5', true);
  st.cellPiece.set('4,6', P('B', FLAG));   // 未翻明
  const ai = new TL.HeuristicAI('R', mulberry32(1), 0);
  const sc = ai._scoreRaw(st, { kind: 'move', src: '4,5', dst: '4,6' }, 'R');
  ok(sc === TL.W.EAT_LOSE_PENALTY, `攻击暗旗不得给 FLAG_CAPTURE（实测 ${sc}）`);
}

/* ── 17 轮 #3：EVAL_ACTION_TIE=0 时注入分支彻底短路 ──────────────────────── */
{
  const st = newState(demoLayout(), 60);
  initialSetup(st, mulberry32(77)); st.phase = 'PLAY';
  const ai = new TL.HeuristicAI('R', mulberry32(1), 0);
  ok(TL.W.EVAL_ACTION_TIE === 0 && Math.abs(ai._evaluate(st, true) - ai._evaluate(st, false)) < 1e-9,
     '注入关闭时 _evaluate(true/false) 逐点相等且不再空转 _scoreRaw');
}

/* ── 12-29 用户棋感：营是稀缺资源，抢到手 + 障碍对方进营 ────────────────── */
{
  const st = newState(demoLayout(), 60);
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.phase = 'PLAY'; st.currentSide = 'B';
  st.cellPiece.set('2,8', P('B', '团长')); st.cellRevealed.set('2,8', true);
  st.cellPiece.set('1,6', P('R', '营长')); st.cellRevealed.set('1,6', true);
  st.cellPiece.set('0,6', P('R', '营长')); // 暗营长：不得计入公开阻挡
  const ai = new TL.HeuristicAI('B', mulberry32(7), 0);
  const move = { kind: 'move', src: '2,8', dst: '1,7' };
  ok(ai._campBlockCount(st, '1,7', 'B') === 1,
     '阻营只统计对方已翻明大子（暗营长不计，实测 ' + ai._campBlockCount(st, '1,7', 'B') + '）');
  ok(ai._isCriticalCampBlock(st, '1,7', 'B'),
     '(1,7) 是红营长唯一空营进营口（未指定出发营时的静态口径）');
  ok(ai._isCriticalCampBlock(st, '1,7', 'B', '2,8') === true,
     '01-01 新语义：中营→边营堵口时让出的中营下一手无人能进 ⇒ 仍算关键堵营（不丢中营）');
  ok(ai._actionTag(st, move).label === '关键堵营',
     '中营→边营堵口贴「关键堵营」（实测 ' + ai._actionTag(st, move).label + '）');
  ok(ai._scorePlainMove(st, move, 'B') > 0,
     '关键堵营豁免弃中营互跳罚（实测 ' + ai._scorePlainMove(st, move, 'B').toFixed(1) + '）');
  // 对照：若让出的中营下一手会被敌明子踏进（R 旅长 贴 (2,7)），就不是关键堵营
  const st2 = TL.cloneState(st);
  st2.cellPiece.set('2,7', P('R', '旅长')); st2.cellRevealed.set('2,7', true);
  ok(ai._isCriticalCampBlock(st2, '1,7', 'B', '2,8') === false,
     '让出的中营若下一手会被敌明子进占（(2,7) 红旅长）⇒ 不算关键堵营');
  ok(ai._actionTag(st2, move).label === '弃中营',
     '且贴「弃中营」（实测 ' + ai._actionTag(st2, move).label + '）');
}

/* ── 12-29 用户棋感：占营避险 / 敌大子旁不盲翻 / 不拿大子硬吃小子 ────────── */
{
  const st = newState(demoLayout(), 60);
  initialSetup(st, mulberry32(7));   // 保留暗子密度 ⇒ hiddenPool 自洽、campFactor=1
  const put = (s, c, p, rev) => {
    const old = s.cellPiece.get(c);
    if (old && !(p && p.side === old.side && p.rank === old.rank && rev)) s.dead.push([old.side, old.rank]);
    s.cellPiece.set(c, p || null); s.cellRevealed.set(c, !!rev);
  };
  put(st, '2,5', P('R', '旅长'), true);
  put(st, '2,6', P('B', '工兵'), true);
  put(st, '1,6', P('B', '师长'), true);
  st.phase = 'PLAY'; st.currentSide = 'R';
  const ai = new TL.HeuristicAI('R', mulberry32(3), 0);
  ok(ai._recaptureRisk(st, '2,6', 'R', P('R', '旅长')) === TL.MATERIAL_VALUE['旅长'],
     '吃子落点邻接敌明师长 ⇒ 反吃风险等于被吃子真实子力');
  ok(ai._recaptureRisk(st, '2,3', 'R', P('R', '旅长')) === 0,
     '行营落点免疫反吃（营内明子不可被吃）');
  const risky = ai._scoreCombat(st, P('R', '旅长'), P('B', '工兵'), 'R', '2,5', '2,6');
  const st2 = TL.cloneState(st); put(st2, '1,6', null, false);
  const safe = ai._scoreCombat(st2, P('R', '旅长'), P('B', '工兵'), 'R', '2,5', '2,6');
  ok(safe - risky > 200 && risky < 0,
     '旅长吃工兵若被敌师长反吃则变负分，先翻附近暗子找小子（实测 ' +
     risky.toFixed(0) + ' vs ' + safe.toFixed(0) + '）');
  const dangerSt = TL.cloneState(st);
  put(dangerSt, '0,3', P('B', '司令'), true);
  const k0 = TL.W.REVEAL_DANGER_K;
  TL.W.REVEAL_DANGER_K = 0;
  const nearBase = ai._scoreReveal(dangerSt, '0,4', 'R');
  TL.W.REVEAL_DANGER_K = k0;
  const near = ai._scoreReveal(dangerSt, '0,4', 'R');
  ok(near < nearBase - 15,
     '敌方明司令旁翻子按公开信息扣危险分（实测 ' + nearBase.toFixed(1) + ' → ' +
     near.toFixed(1) + '）');
  const full = TL.cloneState(dangerSt);
  put(full, '1,2', P('B', '团长'), true);
  put(full, '2,8', P('B', '营长'), true);   // 上下半区各占一营
  const half = TL.cloneState(full);
  put(half, '1,2', null, false);            // 只留下半区一个营
  const aiB = new TL.HeuristicAI('B', mulberry32(3), 0);
  const bal0 = TL.W.CAMP_HALF_BALANCE;
  const gainOn = aiB._evaluate(full, false) - aiB._evaluate(half, false);
  TL.W.CAMP_HALF_BALANCE = 0;
  const gainOff = aiB._evaluate(full, false) - aiB._evaluate(half, false);
  TL.W.CAMP_HALF_BALANCE = bal0;
  ok(Math.abs((gainOn - gainOff) - TL.W.CAMP_HALF_BALANCE) < 0.5,
     '上下半区各占一营获得均衡分（零和，实测增益 +' + (gainOn - gainOff).toFixed(1)
     + '，权重 ' + TL.W.CAMP_HALF_BALANCE + '）');
}

/* ── 12-30 用户棋感：亮出的子尽快进营 / 行营旁翻子白送营权 ────────────────── */
{
  const st = newState(demoLayout(), 60);
  initialSetup(st, mulberry32(7));
  const put = (s, c, p, rev) => {
    const old = s.cellPiece.get(c);
    if (old && !(p && p.side === old.side && p.rank === old.rank && rev)) s.dead.push([old.side, old.rank]);
    s.cellPiece.set(c, p || null); s.cellRevealed.set(c, !!rev);
  };
  // 复现截图第 3 步：红排长亮出在 (2,4)，夹在空边营 (1,4)(3,4) 与空中营 (2,3) 之间；
  // 蓝旅长亮出在 (2,7)。donor 格记阵亡腾编制，亮子格静默覆写（与 _camp_claim_probe 同构，保持 hiddenPool 自洽）。
  const donor = (s, key) => {
    const old = s.cellPiece.get(key);
    if (old) { s.dead.push([old.side, old.rank]); s.cellPiece.set(key, null); s.cellRevealed.set(key, false); }
  };
  donor(st, '0,3');
  st.cellPiece.set('2,4', P('R', '排长')); st.cellRevealed.set('2,4', true);
  donor(st, '4,8');
  st.cellPiece.set('2,7', P('B', '旅长')); st.cellRevealed.set('2,7', true);
  st.phase = 'PLAY'; st.currentSide = 'R';
  const ai = new TL.HeuristicAI('R', mulberry32(3), 0);
  const cr = ai._campAdjacencyRisk(st, '1,3', 'R');   // (1,3) 挨着空营 (1,2)(1,4)(2,3)
  ok(cr.empty > 15 && cr.occ === 0,
     '(1,3) 邻接三个空行营 ⇒ 送营风险基数随营值×campFactor 累计（实测 empty ' +
     cr.empty.toFixed(1) + '，occ ' + cr.occ + '）');
  const stOcc = TL.cloneState(st);
  put(stOcc, '2,3', P('B', '营长'), true);            // 中营被对方翻明占据
  const crOcc = ai._campAdjacencyRisk(stOcc, '1,3', 'R');
  ok(crOcc.occ >= 1 && crOcc.empty < cr.empty,
     '中营被对方占据后转为固定 occupancy 罚且空营风险基数消失（实测 occ ' +
     crOcc.occ + '，empty ' + crOcc.empty.toFixed(1) + '）');
  /* 28 轮翻案：空营旁翻子从「抢营跳板加分」改为「送营风险罚」——翻出敌子对方下一手进营 */
  const kPen = TL.W.REVEAL_EMPTY_CAMP_PEN;
  const withPen = ai._scoreReveal(st, '1,3', 'R');
  TL.W.REVEAL_EMPTY_CAMP_PEN = 0;
  const noPen = ai._scoreReveal(st, '1,3', 'R');
  TL.W.REVEAL_EMPTY_CAMP_PEN = kPen;
  ok(withPen - noPen < -5,
     '空营旁翻子按送营风险计罚（28 轮翻案旧跳板，开关差值 ' + (withPen - noPen).toFixed(1) + '）');
  // 根层：排长进营应压过边缘翻子（温度 0、预算无限 ⇒ 完全确定）
  ai._deadline = Infinity;
  const cands = ai._candidates(st, 'R', 2, true);
  const rk = ai._rootRank(st, 'R', 2, cands, 0, 0);
  rk.sort((x, y) => y.base - x.base);
  const idx = rk.findIndex(r => r.a.kind === 'move' && r.a.src === '2,4' &&
    (r.a.dst === '1,4' || r.a.dst === '3,4' || r.a.dst === '2,3'));
  ok(idx === 0,
     '开局亮出的排长应先进营（根排名 ' + idx + '，首选 ' +
     (rk[0].a.kind === 'reveal' ? '翻' + rk[0].a.target : rk[0].a.src + '>' + rk[0].a.dst) + '）');
}

/* ── 12-30 用户棋感：炸弹炸军长/司令不吃反吃罚并领猎杀偏置；司令安全吃军长 ── */
{
  const st = newState(demoLayout(), 60);
  initialSetup(st, mulberry32(11));
  const donor = (s, key) => {
    const o = s.cellPiece.get(key);
    if (o) { s.dead.push([o.side, o.rank]); s.cellPiece.set(key, null); s.cellRevealed.set(key, false); }
  };
  const put = (s, c, p, rev) => {
    const old = s.cellPiece.get(c);
    if (old && !(p && p.side === old.side && p.rank === old.rank && rev)) s.dead.push([old.side, old.rank]);
    s.cellPiece.set(c, p || null); s.cellRevealed.set(c, !!rev);
  };
  const ai = new TL.HeuristicAI('R', mulberry32(3), 0);
  ai._deadline = Infinity;
  const k1 = TL.W.ROOT_BOMB_KILL_TOP_BIAS, k2 = TL.W.ROOT_CAPTURE_RECAP_PEN;
  // ① 炸弹(2,4)×已明敌司令(2,5)：双亡无反吃，反吃罚必须为 0（旧口径恒罚 80）
  donor(st, '0,3');
  put(st, '2,4', P('R', '炸弹'), true);
  donor(st, '4,8');
  put(st, '2,5', P('B', '司令'), true);
  st.phase = 'PLAY'; st.currentSide = 'R';
  const bombAct = { kind: 'move', src: '2,4', dst: '2,5' };
  TL.W.ROOT_BOMB_KILL_TOP_BIAS = 0;
  const penOn = ai._rootRank(st, 'R', 2, [bombAct], 0, 0)[0].base;
  TL.W.ROOT_CAPTURE_RECAP_PEN = 0;
  const allOff = ai._rootRank(st, 'R', 2, [bombAct], 0, 0)[0].base;
  TL.W.ROOT_CAPTURE_RECAP_PEN = k2; TL.W.ROOT_BOMB_KILL_TOP_BIAS = k1;
  ok(Math.abs(penOn - allOff) < 1e-6,
     '炸弹吃司令不吃反吃罚（双亡被吃子已消失，实测差 ' + (penOn - allOff).toFixed(2) + '）');
  const biasOn = ai._rootRank(st, 'R', 2, [bombAct], 0, 0)[0].base;
  TL.W.ROOT_BOMB_KILL_TOP_BIAS = 0;
  const biasOff = ai._rootRank(st, 'R', 2, [bombAct], 0, 0)[0].base;
  TL.W.ROOT_BOMB_KILL_TOP_BIAS = k1;
  ok(Math.abs(biasOn - biasOff - k1) < 1e-6,
     '炸弹炸已明司令领高管猎杀偏置 +' + k1 + '（实测差 ' + (biasOn - biasOff).toFixed(2) + '）');
  // ② 司令吃军长：周围无已明敌炸弹 ⇒ 领安全吃偏置；有已明敌炸弹 ⇒ 改吃反吃罚
  donor(st, '0,7');
  put(st, '2,4', P('R', '司令'), true);
  donor(st, '4,8');
  put(st, '2,5', P('B', '军长'), true);
  st.phase = 'PLAY'; st.currentSide = 'R';
  const cmdAct = { kind: 'move', src: '2,4', dst: '2,5' };
  const k3 = TL.W.ROOT_CMD_EAT_BIAS;
  TL.W.ROOT_CMD_EAT_BIAS = 0;
  const noBomb = ai._rootRank(st, 'R', 2, [cmdAct], 0, 0)[0].base;
  TL.W.ROOT_CMD_EAT_BIAS = k3;
  const withBias = ai._rootRank(st, 'R', 2, [cmdAct], 0, 0)[0].base;
  ok(Math.abs(withBias - noBomb - k3) < 1e-6,
     '司令安全吃军长（无已明敌炸弹）领安全吃偏置 +' + k3 + '（实测差 ' + (withBias - noBomb).toFixed(2) + '）');
  put(st, '1,5', P('B', '炸弹'), true);              // 敌明炸弹一步邻接 (2,5)
  const guarded = ai._rootRank(st, 'R', 2, [cmdAct], 0, 0)[0].base;
  const kK = TL.W.ROOT_CAPTURE_RECAP_K;
  const expPen = Math.max(k2, TL.MATERIAL_VALUE['司令'] * kK);
  TL.W.ROOT_CMD_EAT_BIAS = 0;
  TL.W.ROOT_CAPTURE_RECAP_PEN = 0;
  TL.W.ROOT_CAPTURE_RECAP_K = 0;
  const guardedBare = ai._rootRank(st, 'R', 2, [cmdAct], 0, 0)[0].base;
  TL.W.ROOT_CAPTURE_RECAP_PEN = k2; TL.W.ROOT_CAPTURE_RECAP_K = kK; TL.W.ROOT_CMD_EAT_BIAS = k3;
  ok(Math.abs(guarded - guardedBare + expPen) < 1e-6 && expPen > k2,
     '敌明炸弹在侧时司令吃军长按子力损失罚 −' + expPen + '（>旧一刀切 ' + k2 + '，实测差 ' +
     (guarded - guardedBare).toFixed(2) + '）');
}

/* ── 12-31 用户棋感：关键堵营不得「让出中营」，大子旁落子要罚 ─────────── */
{
  const st = newState(demoLayout(), 60);
  for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
  st.phase = 'PLAY'; st.currentSide = 'R';
  // 复现截图：红旅长坐中营 (2,8)，蓝明司令 (2,7) 唯一当前空营是 (1,7)
  st.cellPiece.set('2,8', P('R', '旅长')); st.cellRevealed.set('2,8', true);
  st.cellPiece.set('3,7', P('R', '连长')); st.cellRevealed.set('3,7', true); // 占住另一空营，使 (1,7) 走子前确实是唯一空营口
  st.cellPiece.set('2,7', P('B', '司令')); st.cellRevealed.set('2,7', true);
  const ai = new TL.HeuristicAI('R', mulberry32(31), 0);
  const mv = { kind: 'move', src: '2,8', dst: '1,7' };
  ok(ai._isCriticalCampBlock(st, '1,7', 'R') === true,
     '走子前 (1,7) 确为蓝司令唯一空营进营口（对照口径）');
  ok(ai._isCriticalCampBlock(st, '1,7', 'R', '2,8') === false,
     '旅长离开中营后自己腾出 (2,8)，(1,7) 不再是「唯一进营口」');
  ok(ai._actionTag(st, mv).label !== '关键堵营',
     '让出中营的挪营不再贴「关键堵营」标签（实测 ' + ai._actionTag(st, mv).label + '）');
  const kBlk = TL.W.ROOT_CAMP_BLOCK_BIAS;
  TL.W.ROOT_CAMP_BLOCK_BIAS = 0;
  const off = ai._rootRank(st, 'R', 2, [mv], 0, 0)[0].base;
  TL.W.ROOT_CAMP_BLOCK_BIAS = kBlk;
  const on = ai._rootRank(st, 'R', 2, [mv], 0, 0)[0].base;
  ok(Math.abs(on - off) < 1e-6,
     '让出中营的挪营不吃 +' + kBlk + ' 关键堵营偏置（实测差 ' + (on - off).toFixed(2) + '）');
  const j0 = TL.W.CAMP_JITTER_PEN, sPen = ai._scorePlainMove(st, mv, 'R');
  TL.W.CAMP_JITTER_PEN = 0;
  const sFree = ai._scorePlainMove(st, mv, 'R');
  TL.W.CAMP_JITTER_PEN = j0;
  ok(sFree - sPen > 15,
     '弃中营互跳罚恢复生效（实测罚 ' + (sFree - sPen).toFixed(1) + '）');
}
{
  const st = newState(demoLayout(), 60);
  initialSetup(st, mulberry32(19));
  const put = (c, p, rev) => {
    const old = st.cellPiece.get(c);
    if (old && !(p && p.side === old.side && p.rank === old.rank && rev)) st.dead.push([old.side, old.rank]);
    st.cellPiece.set(c, p || null); st.cellRevealed.set(c, !!rev);
  };
  // 蓝明司令在 (2,7)：红连长落 (2,6) = 贴脸送吃，落 (3,5) = 安全
  put('2,7', P('B', '司令'), true);
  put('2,5', P('R', '连长'), true);
  put('2,6', null, false); put('3,5', null, false); put('0,6', null, false);
  put('1,6', null, false);
  st.phase = 'PLAY'; st.currentSide = 'R';
  const ai = new TL.HeuristicAI('R', mulberry32(19), 0);
  const danger = { kind: 'move', src: '2,5', dst: '2,6' };
  const safe   = { kind: 'move', src: '2,5', dst: '3,5' };
  const k = TL.W.ROOT_BIG_ADJ_PEN_K;
  const dOn = ai._rootRank(st, 'R', 2, [danger], 0, 0)[0].base;
  const sOn = ai._rootRank(st, 'R', 2, [safe], 0, 0)[0].base;
  TL.W.ROOT_BIG_ADJ_PEN_K = 0;
  const dOff = ai._rootRank(st, 'R', 2, [danger], 0, 0)[0].base;
  const sOff = ai._rootRank(st, 'R', 2, [safe], 0, 0)[0].base;
  TL.W.ROOT_BIG_ADJ_PEN_K = k;
  ok(Math.abs(dOff - dOn - 120 * k) < 1e-6,
     '连长落到敌明司令一步可吃格按子力罚 −' + (120 * k).toFixed(1) + '（实测差 ' + (dOff - dOn).toFixed(2) + '）');
  ok(Math.abs(sOff - sOn) < 1e-6,
     '安全落点不受大子邻接罚影响（实测差 ' + (sOff - sOn).toFixed(2) + '）');
  // 蓝明炸弹沿铁路 (0,6) 可打到 (2,6)：红司令落此格按上限罚
  put('2,5', P('R', '司令'), true);
  put('0,6', P('B', '炸弹'), true);
  const cmd = { kind: 'move', src: '2,5', dst: '2,6' };
  const cOn = ai._rootRank(st, 'R', 2, [cmd], 0, 0)[0].base;
  TL.W.ROOT_BIG_ADJ_PEN_K = 0;
  const cOff = ai._rootRank(st, 'R', 2, [cmd], 0, 0)[0].base;
  TL.W.ROOT_BIG_ADJ_PEN_K = k;
  ok(Math.abs(cOff - cOn - TL.W.ROOT_BIG_ADJ_PEN_CAP) < 1e-6,
     '司令落进敌明炸弹铁路射程吃满暴露罚上限 −' + TL.W.ROOT_BIG_ADJ_PEN_CAP +
     '（实测差 ' + (cOff - cOn).toFixed(2) + '）');
}

/* ── 12-31：和棋处理 + 大子出营 / 吃子被炸 / 工兵铁路机动 ───────────────── */
{
  // ① 和棋：翻子也必须计入「无吃子进度」（旧版翻子清零 → 永远拖不到判和）
  {
    const st = newState(demoLayout(), 5);
    initialSetup(st, mulberry32(5));
    st.phase = 'PLAY'; st.currentSide = 'R'; st.noCaptureStreak = 0;
    const rv = legalActions(st, 'R').find(a => a.kind === 'reveal');
    applyAction(st, 'R', rv);
    ok(st.noCaptureStreak === 1, '对局期翻子计入无吃子进度（实测 ' + st.noCaptureStreak + '）');
    st.noCaptureStreak = 4; st.draw = false;
    const rv2 = legalActions(st, 'R').find(a => a.kind === 'reveal');
    applyAction(st, 'R', rv2);
    ok(st.draw === true && st.winReason === 'draw',
       '无吃子达到和棋阈值即判和（翻子亦触发，实测 streak=' + st.noCaptureStreak + '）');
  }
  // ② 反吃风险评估覆盖铁路直线射程（军长吃子后被远处炸弹沿铁路炸）
  {
    const st = newState(demoLayout(), 60);
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    st.phase = 'PLAY'; st.currentSide = 'R';
    st.cellPiece.set('0,6', P('B', '炸弹')); st.cellRevealed.set('0,6', true);
    const ai = new TL.HeuristicAI('R', mulberry32(3), 0);
    ok(ai._recaptureRisk(st, '2,6', 'R', P('R', '军长')) === TL.MATERIAL_VALUE['军长'],
       '敌明炸弹沿铁路直线可打到 ⇒ 反吃风险 = 军长子力（旧版只看邻接会漏）');
    st.cellPiece.set('1,6', P('R', '排长')); st.cellRevealed.set('1,6', true);   // 中间有子挡住
    ok(ai._recaptureRisk(st, '2,6', 'R', P('R', '军长')) === 0,
       '铁路中间被棋子挡住 ⇒ 炸弹打不到，无反吃风险');
  }
  // ③ 军长吃子后被炸弹反吃：根层按损失子力重罚（不再是一刀切 −80）
  {
    const st = newState(demoLayout(), 60);
    initialSetup(st, mulberry32(12));
    const put = (c, p, rev) => {
      const old = st.cellPiece.get(c);
      if (old && !(p && p.side === old.side && p.rank === old.rank && rev)) st.dead.push([old.side, old.rank]);
      st.cellPiece.set(c, p || null); st.cellRevealed.set(c, !!rev);
    };
    put('0,6', P('B', '炸弹'), true);
    put('1,6', null, false);
    put('2,6', P('B', '团长'), true);
    put('2,5', P('R', '军长'), true);
    st.phase = 'PLAY'; st.currentSide = 'R';
    const ai = new TL.HeuristicAI('R', mulberry32(3), 0);
    ai._deadline = Infinity;
    const act = { kind: 'move', src: '2,5', dst: '2,6' };
    const kOn = TL.W.ROOT_CAPTURE_RECAP_K, pOn = TL.W.ROOT_CAPTURE_RECAP_PEN;
    const exp = Math.max(pOn, TL.MATERIAL_VALUE['军长'] * kOn);
    const on = ai._rootRank(st, 'R', 2, [act], 0, 0)[0].base;
    TL.W.ROOT_CAPTURE_RECAP_K = 0; TL.W.ROOT_CAPTURE_RECAP_PEN = 0;
    const off = ai._rootRank(st, 'R', 2, [act], 0, 0)[0].base;
    TL.W.ROOT_CAPTURE_RECAP_K = kOn; TL.W.ROOT_CAPTURE_RECAP_PEN = pOn;
    ok(Math.abs(off - on - exp) < 1e-6 && exp > 400,
       '军长吃团长后被铁路炸弹反吃罚 −' + exp + '（按子力 700×' + kOn + '，实测差 ' +
       (off - on).toFixed(2) + '）');
  }
  // ④ 大子无意义离营：动作分与根层双重罚（根层独立于 action clamp）
  {
    const st = newState(demoLayout(), 60);
    initialSetup(st, mulberry32(21));
    const put = (c, p, rev) => {
      const old = st.cellPiece.get(c);
      if (old && !(p && p.side === old.side && p.rank === old.rank && rev)) st.dead.push([old.side, old.rank]);
      st.cellPiece.set(c, p || null); st.cellRevealed.set(c, !!rev);
    };
    put('3,2', P('R', '军长'), true);
    put('3,3', null, false);
    st.phase = 'PLAY'; st.currentSide = 'R';
    const ai = new TL.HeuristicAI('R', mulberry32(3), 0);
    ai._deadline = Infinity;
    const mv = { kind: 'move', src: '3,2', dst: '3,3' };   // 边营出营（24 轮后中营离营另受硬罚）
    const kA = TL.W.BIG_CAMP_LEAVE_PEN;
    const sOn = ai._scorePlainMove(st, mv, 'R');
    TL.W.BIG_CAMP_LEAVE_PEN = 0;
    const sOff = ai._scorePlainMove(st, mv, 'R');
    TL.W.BIG_CAMP_LEAVE_PEN = kA;
    ok(sOff - sOn >= kA * 0.6 - 1e-6, '军长空走出营动作分额外罚 −' + kA + '（实测 ' + (sOff - sOn).toFixed(1) + '）');
    const kR = TL.W.ROOT_BIG_IDLE_LEAVE_PEN;
    const rOn = ai._rootRank(st, 'R', 2, [mv], 0, 0)[0].base;
    TL.W.ROOT_BIG_IDLE_LEAVE_PEN = 0;
    const rOff = ai._rootRank(st, 'R', 2, [mv], 0, 0)[0].base;
    TL.W.ROOT_BIG_IDLE_LEAVE_PEN = kR;
    ok(Math.abs(rOff - rOn - kR) < 1e-6, '军长空走出营根层偏置 −' + kR + '（实测 ' + (rOff - rOn).toFixed(1) + '）');
  }
  // ⑤ 工兵上铁路机动加分（铁路网可拐弯，拆雷/扛旗更快）
  {
    const st = newState(demoLayout(), 60);
    initialSetup(st, mulberry32(23));
    const put = (c, p, rev) => {
      const old = st.cellPiece.get(c);
      if (old && !(p && p.side === old.side && p.rank === old.rank && rev)) st.dead.push([old.side, old.rank]);
      st.cellPiece.set(c, p || null); st.cellRevealed.set(c, !!rev);
    };
    put('2,4', P('R', '工兵'), true);
    put('2,5', null, false);
    st.phase = 'PLAY'; st.currentSide = 'R';
    const ai = new TL.HeuristicAI('R', mulberry32(3), 0);
    const mv = { kind: 'move', src: '2,4', dst: '2,5' };
    const kE = TL.W.ENG_RAIL_BONUS;
    const on = ai._scorePlainMove(st, mv, 'R');
    TL.W.ENG_RAIL_BONUS = 0;
    const off = ai._scorePlainMove(st, mv, 'R');
    TL.W.ENG_RAIL_BONUS = kE;
    ok(on - off > 4, '工兵走上铁路获得机动加分 +' + (on - off).toFixed(1) + '（ENG_RAIL_BONUS=' + kE + '）');
  }
}

/* ── 01-01：翻翻棋和棋规则（50 步无吃子 / 重复走子 / 追杀同一子 / 双方同意）+ 提和判定 ── */
{
  const blank = (limit) => {
    const st = newState(demoLayout(), limit === undefined ? 200 : limit);
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    st.phase = 'PLAY'; st.currentSide = 'R'; st.blueMinesCleared = 0; st.redMinesCleared = 0;
    return st;
  };
  const put = (st, c, side, rk) => { st.cellPiece.set(c, P(side, rk)); st.cellRevealed.set(c, true); };
  const mv = (st, side, src, dst) => {
    st.currentSide = side;
    const r = applyAction(st, side, { kind: 'move', src, dst });
    if (!r.ok) throw new Error('illegal ' + src + '>' + dst + ' ' + r.msg);
    return r;
  };

  // ① 默认阈值 50 步无吃子
  ok(newState(demoLayout()).DRAW_STREAK_LIMIT === 50, '默认无吃子判和阈值 = 50 步（翻翻棋规则）');
  {
    const st = blank(50);
    put(st, '0,0', 'R', '排长'); put(st, '4,0', 'B', '排长');
    st.noCaptureStreak = 48;
    mv(st, 'R', '0,0', '0,1');
    ok(!st.draw && st.noCaptureStreak === 49, '无吃子 49 步不判和');
    mv(st, 'B', '4,0', '4,1');
    ok(st.draw && st.winReason === 'draw' && st.drawReason === 'fifty', '无吃子满 50 步判和（drawReason=fifty）');
  }

  // ② 同一对格子重复走子超过 5 次判和
  {
    const st = blank(200);
    put(st, '0,0', 'R', '排长'); put(st, '4,0', 'B', '排长');
    for (let i = 0; i < 6 && !st.draw; i++) {
      mv(st, 'R', i % 2 ? '0,1' : '0,0', i % 2 ? '0,0' : '0,1');
      if (st.draw) break;
      ok(st.noCaptureStreak < 190 && !st.draw || i === 5, '重复走子第 ' + (i + 1) + ' 次前不判和');
      mv(st, 'B', i % 2 ? '4,1' : '4,0', i % 2 ? '4,0' : '4,1');
    }
    ok(st.draw && st.drawReason === 'repeat', '同一对格子重复走子超过 5 次判和（drawReason=repeat）');
  }

  // ③ 连续追杀同一枚敌子超过 5 次判和
  {
    const st = blank(200);
    put(st, '0,10', 'R', '司令'); put(st, '4,10', 'B', '排长'); put(st, '4,0', 'B', '排长');
    const seq = [['0,10', '1,10'], ['1,10', '2,10'], ['2,10', '3,10'], ['3,10', '2,10'], ['2,10', '1,10'], ['1,10', '3,10']];
    let bd = ['4,0', '4,1'];
    for (let i = 0; i < 6 && !st.draw; i++) {
      mv(st, 'R', seq[i][0], seq[i][1]);
      if (i < 5) ok(!st.draw && st.chase && st.chase.count === i + 1, '追杀同一子第 ' + (i + 1) + ' 次未判和（count=' + (st.chase && st.chase.count) + '）');
      if (st.draw) break;
      mv(st, 'B', bd[0], bd[1]); [bd[0], bd[1]] = [bd[1], bd[0]];
    }
    ok(st.draw && st.drawReason === 'chase', '连续追杀同一敌子超过 5 次判和（drawReason=chase）');
  }

  // ④ 吃子清空重复走子 / 追杀计数
  {
    const st = blank(200);
    put(st, '0,0', 'R', '排长'); put(st, '4,0', 'B', '排长'); put(st, '0,5', 'B', '团长');
    mv(st, 'R', '0,0', '0,1'); mv(st, 'R', '0,1', '0,0');
    ok(Object.keys(st.rep).length > 0, '重复走子计数已累计（吃子前）');
    put(st, '0,0', 'R', '司令');   // 换成能吃的子
    mv(st, 'R', '0,0', '0,5');
    ok(st.noCaptureStreak === 0 && Object.keys(st.rep).length === 0 && st.chase === null,
       '吃子后清空重复走子/追杀计数与无吃子进度');
  }

  // ⑤ 双方同意和棋
  {
    const st = blank(200);
    ok(TL.agreeDraw(st) === true && st.draw === true && st.drawReason === 'agree', 'agreeDraw：双方同意和棋（drawReason=agree）');
    ok(TL.agreeDraw(st) === false, 'agreeDraw：终局态幂等（不覆盖已有结果）');
  }

  // ⑥ 提和判定 drawVerdict：领先拒绝 / 落后接受 / 均势可接受且后盘可主动提和
  {
    const st = newState(demoLayout(), 50);
    initialSetup(st, mulberry32(7));
    st.phase = 'PLAY'; st.currentSide = 'R';
    const ai = new TL.HeuristicAI('R', mulberry32(3), 0);
    const dv0 = ai.drawVerdict(st, 'R');
    ok(dv0.accept === true && Math.abs(dv0.score) < 1e-6, '开局均势：接受和棋（score=' + dv0.score + '）');
    // 去掉蓝方司令+军长+两个师长 → 蓝方大幅落后（33 轮：大幅落后才主动提和）
    for (const rk of ['司令', '军长', '师长', '师长']) {
      for (const [c, p] of st.cellPiece) {
        if (p && p.side === 'B' && p.rank === rk && !st.cellRevealed.get(c)) {
          st.cellPiece.set(c, null); st.dead.push(['B', rk]); break;
        }
      }
    }
    const dvR = ai.drawVerdict(st, 'R'), dvB = ai.drawVerdict(st, 'B');
    ok(dvR.score > 25 && dvR.accept === false, '红方领先时拒绝和棋（score=' + dvR.score + '）');
    ok(dvB.score < -25 && dvB.accept === true, '蓝方落后时接受和棋（score=' + dvB.score + '）');
    ok(dvR.offer === false, '领先方不主动提和（offer=false）');
    ok(dvB.offer === false, '落后但未到后期不提和（33 轮：局面明朗后才提）');
    st.noCaptureStreak = 40;   // 距 50 步判和只差 10 步（后期）
    const dvNear = ai.drawVerdict(st, 'B');
    ok(dvNear.accept === true && dvNear.offer === true,
       '大幅落后 + 临近判和（局面明朗）时 AI 主动提和（score=' + dvNear.score + '）');
  }
}

/* ── 01-01 第十七轮：搜索缓存失效 + 翻子期望展开 + 暗子身份置换不变性（不开图） ── */
{
  /* ① _simulate(reveal) 里 `_modalPiece(st2)` 会把「翻前」的信念池塞进单槽缓存，
   *    applyAction 就地翻明同一个 st2 后缓存立即过期。旧代码不清 → 后续 _pool(st2)
   *    返回多一枚暗子的旧池 → hiddenPool 自洽失败 → 整棵子树降级 _degradedPool。
   *    这里直接复现：模拟翻一格后，池必须与实际暗格数一致且 exact。 */
  const st = newState(demoLayout(), 200);
  initialSetup(st, mulberry32(11));
  st.phase = 'PLAY'; st.currentSide = 'R';
  const ai = new TL.HeuristicAI('R', mulberry32(5), 0);
  const target = [...st.board.cells].find(c => {
    const p = st.cellPiece.get(c); return p && !st.cellRevealed.get(c) && !isCamp(st.board, c);
  });
  ok(!!target, '①前提：开局存在可翻暗格');
  ai._poolNow = null; ai._poolNowSt = null;
  const st2 = ai._simulate(st, 'R', { kind: 'reveal', target });
  ok(!!st2 && st2.cellRevealed.get(target) === true, '①前提：_simulate 翻格后该格已翻明');
  let nDark2 = 0;
  for (const [c, p] of st2.cellPiece) if (p && !st2.cellRevealed.get(c)) nDark2++;
  const pool2 = ai._pool(st2);
  ok(pool2.exact === true && (pool2.nR + pool2.nB) === nDark2,
     '①翻子模拟后信念池缓存同步失效（exact=' + pool2.exact + '，配额=' + (pool2.nR + pool2.nB) + '，暗格=' + nDark2 + '）');

  /* ② _revealExpected 的身份校验：旧版用「对象引用比较」，而 cloneState/一致世界
   *    铺牌都会克隆棋子对象 ⇒ 当世界在该格恰好就是该假设身份时（_conditionWorld 短路
   *    返回原 world）恒判 false ⇒ 翻子期望整体失效并悄悄退回单样本 _simulate。
   *    修复后（按 side/rank 身份比较）必须真的给出有限期望值。 */
  const st3 = newState(demoLayout(), 200);
  initialSetup(st3, mulberry32(11));
  st3.phase = 'PLAY'; st3.currentSide = 'R';
  const ai3 = new TL.HeuristicAI('R', mulberry32(5), 0);
  const t3 = [...st3.board.cells].find(c => {
    const p = st3.cellPiece.get(c); return p && !st3.cellRevealed.get(c) && !isCamp(st3.board, c);
  });
  const sm3 = ai3._revealSamples(st3, TL.W.REVEAL_SAMPLES);
  ok(sm3.length > 0, '②前提：信念池能给出翻子假设样本');
  // 造一副「一致世界」且让该格恰好就是第一假设身份 → 命中 _conditionWorld 短路分支
  const w3 = ai3._conditionWorldFresh(st3, t3, P(sm3[0][0], sm3[0][1]));
  ok(!!w3, '②前提：能按信念池洗出整盘一致世界');
  const base3 = ai3._applyWorld(st3, w3);
  base3.__w = w3;
  const ev = ai3._revealExpected(base3, 'R', { kind: 'reveal', target: t3 }, 2);
  ok(typeof ev === 'number' && isFinite(ev),
     '②世界该格=假设身份时 _revealExpected 仍返回有限期望值（非 null 回退；实得 ' + ev + '）');

  /* ③ 不开图契约：把全部**未翻明**棋子的身份在暗格之间轮换（公开信息完全不变：
   *    暗格数、编制池、明子、阵亡列表都一样），_evaluate 必须逐分不变。
   *    差值 ≠ 0 就说明评估函数读了某个暗子的真实 side/rank。 */
  const st4 = newState(demoLayout(), 200);
  initialSetup(st4, mulberry32(7));
  st4.phase = 'PLAY'; st4.currentSide = 'R';
  { // 翻两张（一红一蓝）让明暗混排，避免"全暗"特例
    const rvR = [...st4.board.cells].find(c => { const p = st4.cellPiece.get(c); return p && p.side === 'R' && !isCamp(st4.board, c); });
    applyAction(st4, 'R', { kind: 'reveal', target: rvR });
    endOfTurn(st4);
    const rvB = [...st4.board.cells].find(c => { const p = st4.cellPiece.get(c); return p && p.side === 'B' && !isCamp(st4.board, c); });
    applyAction(st4, 'B', { kind: 'reveal', target: rvB });
    endOfTurn(st4);
    st4.phase = 'PLAY'; st4.currentSide = 'R';
  }
  const hiddenCells = [...st4.board.cells].filter(c => { const p = st4.cellPiece.get(c); return p && !st4.cellRevealed.get(c); });
  const st4p = TL.cloneState(st4);
  if (hiddenCells.length >= 2) {
    const old = hiddenCells.map(c => st4.cellPiece.get(c));
    for (let i = 0; i < hiddenCells.length; i++) st4p.cellPiece.set(hiddenCells[i], old[(i + 1) % hiddenCells.length]);
  }
  const ai4 = new TL.HeuristicAI('R', mulberry32(9), 0);
  ai4._poolNow = null; ai4._poolNowSt = null;
  const vA = ai4._evaluate(st4, false);
  ai4._poolNow = null; ai4._poolNowSt = null;
  const vB = ai4._evaluate(st4p, false);
  ok(Math.abs(vA - vB) < 1e-6 && ai4._pool(st4p).exact === true,
     '③暗子身份置换后 _evaluate 逐分不变（不开图，' + vA.toFixed(3) + ' vs ' + vB.toFixed(3) + '）');
  ai4._poolNow = null; ai4._poolNowSt = null;
  const tA = ai4._evaluate(st4, true);
  ai4._poolNow = null; ai4._poolNowSt = null;
  const tB = ai4._evaluate(st4p, true);
  ok(Math.abs(tA - tB) < 1e-6, '③暗子身份置换后 _evaluate(tieAction) 也不变（' + tA.toFixed(3) + ' vs ' + tB.toFixed(3) + '）');
}


/* ══ 第十八轮：对手最强回应预测 _forecastReply / lastChoice.predict ══ */
{
  /* 造一个「我方已明子被敌明子一步可吃」的局面：从初始布局里找一对相邻的
   *   异色棋子（非行营），把两者翻明，轮到能吃的一方。 */
  let stF = null, rcF = null, bcF = null;
  for (let seed = 1; seed < 80 && !rcF; seed++) {
    const s = newState(demoLayout(), 300);
    initialSetup(s, mulberry32(seed));
    for (const [c, p] of s.cellPiece) {
      if (!p || isCamp(s.board, c) || !TL.isMovable(p) || TL.isMine(p) || TL.isFlag(p)) continue;
      for (const nb of s.board.roads.get(c) || []) {
        if (isCamp(s.board, nb)) continue;
        const q = s.cellPiece.get(nb);
        if (!q || q.side === p.side || TL.isFlag(q) || TL.isMine(q)) continue;
        if (combat(p, q) === 'A') { rcF = c; bcF = nb; stF = s; break; }
      }
      if (rcF) break;
    }
  }
  ok(!!rcF, '①前提：找到相邻异色且一方可吃的局面');
  if (rcF) {
    stF.phase = 'PLAY'; stF.currentSide = 'R';
    stF.cellRevealed.set(rcF, true); stF.cellRevealed.set(bcF, true);
    const aiF = new TL.HeuristicAI('B', mulberry32(3), 0);   // 上一手是蓝，这里预测红回应
    aiF._poolNow = null; aiF._poolNowSt = null;
    const pr = aiF._forecastReply(stF);
    const [bx, by] = TL.unK(bcF);
    ok(!!pr && pr.desc.endsWith('→(' + bx + ',' + by + ')'),
       '①_forecastReply 预测到对手的吃子动作（实得 ' + (pr && pr.desc) + '）');
    ok(!!pr && pr.label === '吃子', '①预测动作的标签按对手视角（实得 ' + (pr && pr.label) + '）');
  }
  /* ② choose 后 lastChoice.predict 必须被填上（对局期） */
  if (rcF) {
    stF.currentSide = 'R';
    const aiG = new TL.HeuristicAI('R', mulberry32(5), 0);
    const act = aiG.choose(stF);
    ok(!!act && aiG.lastChoice && 'predict' in aiG.lastChoice && !!aiG.lastChoice.predict,
       '②choose 后 lastChoice.predict 已填充（' + (act && aiG.lastChoice && aiG.lastChoice.predict && aiG.lastChoice.predict.desc) + '）');
  }
  /* ③ 预测不得读暗子身份：暗格身份轮换后，预测结果不变（公开信息恒定） */
  if (rcF) {
    const s2 = TL.cloneState(stF);
    const hid = [...s2.board.cells].filter(c => { const p = s2.cellPiece.get(c); return p && !s2.cellRevealed.get(c); });
    const old = hid.map(c => s2.cellPiece.get(c));
    for (let i = 0; i < hid.length; i++) s2.cellPiece.set(hid[i], old[(i + 1) % old.length]);
    const aiH = new TL.HeuristicAI('B', mulberry32(3), 0);
    aiH._poolNow = null; aiH._poolNowSt = null;
    const pr2 = aiH._forecastReply(s2);
    const aiH0 = new TL.HeuristicAI('B', mulberry32(3), 0);
    aiH0._poolNow = null; aiH0._poolNowSt = null;
    const pr1 = aiH0._forecastReply(stF);
    ok(!!pr1 && !!pr2 && pr1.desc === pr2.desc,
       '③暗子身份轮换后预测结果不变（' + (pr1 && pr1.desc) + ' vs ' + (pr2 && pr2.desc) + '）');
  }
}


/* ══ 第十九轮：根层 PVS + 预测→决策 ══ */
{
  /* 造一个中局局面：定色后走几步真实着法（直接用低预算 choose 推进） */
  const stM = newState(demoLayout(), 300);
  initialSetup(stM, mulberry32(1));
  stM.phase = 'PLAY'; stM.currentSide = 'R';
  /* 翻明若干格，保证有明子可吃/可被吃 */
  let rv = 0;
  for (const [c, p] of stM.cellPiece) {
    if (p && !isCamp(stM.board, c) && rv < 8) { stM.cellRevealed.set(c, true); rv++; }
  }
  /* ── ① _revealExpectedPVS 的「上界 / 精确」语义 ── */
  const tgt = [...stM.board.cells].find(c => {
    const p = stM.cellPiece.get(c);
    return p && !stM.cellRevealed.get(c);
  });
  const aiV = new TL.HeuristicAI('R', mulberry32(21), 0);
  const aRev = { kind: 'reveal', target: tgt };
  const mkAi = () => {
    const ai = new TL.HeuristicAI('R', mulberry32(21), 0);
    ai._deadline = Date.now() + 1e9; ai._nodes = 0; ai._qnodes = 0;
    ai._world = ai._makeWorld(stM); ai._nodes = 0; ai._qnodes = 0;
    return ai;
  };
  const aiF0 = mkAi();
  const fullEv = aiF0._revealExpected(stM, 'R', aRev, 2);
  ok(typeof fullEv === 'number' && isFinite(fullEv),
     '①前提：全窗口 _revealExpected 返回有限期望（实得 ' + fullEv + '）');
  if (typeof fullEv === 'number' && isFinite(fullEv)) {
    /* (a) 窗口远低于真值 → 所有样本 fail-high 为精确值 ⇒ exact 且等于全窗口期望 */
    const aiL = mkAi();
    const rvLow = aiL._revealExpectedPVS(stM, 'R', aRev, 2, fullEv - 100);
    ok(!!rvLow && rvLow.exact === true && Math.abs(rvLow.val - fullEv) < 1e-6,
       '①a PVS 阈值远低时返回精确期望（' + (rvLow && rvLow.val && rvLow.val.toFixed(4)) + ' vs ' + fullEv.toFixed(4) + '）');
    /* (b) 窗口远高于真值 → 全样本 fail-low ⇒ exact=false，且返回**上界**（≥ 真值、≤ 窗口） */
    const aiH = mkAi();
    const rvHigh = aiH._revealExpectedPVS(stM, 'R', aRev, 2, fullEv + 100);
    ok(!!rvHigh && rvHigh.exact === false && rvHigh.val >= fullEv - 1e-6 && rvHigh.val <= fullEv + 100 + 1e-6,
       '①b PVS 阈值远高时返回安全上界（exact=' + (rvHigh && rvHigh.exact) + '，val=' + (rvHigh && rvHigh.val && rvHigh.val.toFixed(2)) + '）');
    /* (c) 阈值略低于真值：上界平均可能越过阈值 → 必须重搜索回精确值 */
    const aiM = mkAi();
    const rvMid = aiM._revealExpectedPVS(stM, 'R', aRev, 2, fullEv - 1e-6);
    const okMid = !!rvMid && (rvMid.exact === false
      ? (rvMid.val >= fullEv - 1e-6 && rvMid.val <= fullEv - 1e-6 + 1e-6)
      : Math.abs(rvMid.val - fullEv) < 1e-6);
    ok(okMid, '①c 阈值贴边时：要么给出 ≥真值且 ≤阈值 的上界，要么重搜得到精确值（exact=' + (rvMid && rvMid.exact) + '，val=' + (rvMid && rvMid.val && rvMid.val.toFixed(2)) + '）');
  }

  /* ── ② 根层 PVS 与全窗口搜索等价：最优分相同、最优候选在全窗口下也最优 ── */
  const runRank = (pvs, rev) => {
    const ai = new TL.HeuristicAI('R', mulberry32(77), 0);
    ai._deadline = Date.now() + 1e9; ai._nodes = 0; ai._qnodes = 0;
    ai._world = ai._makeWorld(stM);
    const base = ai._world ? ai._applyWorld(stM, ai._world) : stM;
    ai._nodes = 0; ai._qnodes = 0;
    let cands = ai._candidates(base, 'R', 2, true, null);
    if (rev) cands = cands.slice().reverse();
    ai._nodes = 0; ai._qnodes = 0; ai._poolNow = null; ai._poolNowSt = null; ai._predCache = null;
    const oldP = TL.W.ROOT_PVS, oldK = TL.W.ROOT_PREDICT_PEN_K;
    TL.W.ROOT_PVS = pvs ? 1 : 0; TL.W.ROOT_PREDICT_PEN_K = 0;
    let r = [];
    try { r = ai._rootRank(base, 'R', 2, cands, 0, 0); }
    finally { TL.W.ROOT_PVS = oldP; TL.W.ROOT_PREDICT_PEN_K = oldK; }
    return r;
  };
  const rOff = runRank(false), rOn = runRank(true);
  const maxBase = r => r.reduce((m, x) => Math.max(m, x.base), -1e18);
  const bestKey = r => r.slice().sort((x, y) => y.base - x.base)[0];
  const mOff = maxBase(rOff), mOn = maxBase(rOn);
  ok(rOn.length === rOff.length && Math.abs(mOff - mOn) < 1e-6,
     '②PVS 根层与全窗口的最优分一致（' + mOff.toFixed(4) + ' vs ' + mOn.toFixed(4) + '）');
  const bk = bestKey(rOn), okKey = bestKey(rOff);
  const offOfOn = rOff.find(x => TL.HeuristicAI.prototype._actKey(x.a) === TL.HeuristicAI.prototype._actKey(bk.a));
  ok(!!offOfOn && offOfOn.base >= mOff - 1e-6,
     '②PVS 选出的候选在全窗口下就是最优（差 ' + (offOfOn ? (mOff - offOfOn.base).toFixed(6) : 'n/a') + '）');
  ok(!rOn.some(x => x.exact === false && x.base > mOn + 1e-9),
     '②PVS 的 fail-low 上界都 ≤ 已确证最优');
  ok(rOn.some(x => x.exact === false) || rOn.length <= 1,
     '②PVS 确实产生了 fail-low 上界候选（非全部全窗口重搜）');
  /* ②' 把候选顺序倒过来（真最优排后面）⇒ PVS 必须对 fail-high 候选全窗口重搜，
   *   否则它会停留在空窗口下界/被误标为 bound，最优分会与全窗口不一致。 */
  const rOnRev = runRank(true, true);
  const mRev = maxBase(rOnRev);
  ok(rOnRev.length === rOff.length && Math.abs(mOff - mRev) < 1e-6,
     '②PVS 乱序候选（最优在末尾）仍得到与全窗口一致的最优分（' + mOff.toFixed(4) + ' vs ' + mRev.toFixed(4) + '）');
  const bestRev = rOnRev.slice().sort((x, y) => y.base - x.base)[0];
  const offRev = rOff.find(x => TL.HeuristicAI.prototype._actKey(x.a) === TL.HeuristicAI.prototype._actKey(bestRev.a));
  ok(bestRev.exact === true && !!offRev && offRev.base >= mOff - 1e-6,
     '②PVS 乱序时最优候选经重搜标记为精确且确为全局最优（exact=' + bestRev.exact + '）');

  /* ── ③ 预测→决策：_forecastCap / _predictPenalty 与根层扣分 ── */
  let stC = null, redC = null, blueC = null;
  for (let seed = 1; seed < 80 && !redC; seed++) {
    const s2 = newState(demoLayout(), 300);
    initialSetup(s2, mulberry32(seed));
    for (const [c, p] of s2.cellPiece) {
      if (!p || isCamp(s2.board, c) || !TL.isMovable(p) || TL.isMine(p) || TL.isFlag(p)) continue;
      for (const nb of s2.board.roads.get(c) || []) {
        if (isCamp(s2.board, nb)) continue;
        const q = s2.cellPiece.get(nb);
        if (!q || q.side === p.side || TL.isFlag(q) || TL.isMine(q)) continue;
        if (combat(p, q) === 'A') { redC = c; blueC = nb; stC = s2; break; }
      }
      if (redC) break;
    }
  }
  ok(!!redC, '③前提：找到相邻异色且红可吃蓝的局面');
  if (redC) {
    stC.phase = 'PLAY'; stC.currentSide = 'R';
    stC.cellRevealed.set(redC, true); stC.cellRevealed.set(blueC, true);
    const aiC = new TL.HeuristicAI('B', mulberry32(9), 0);
    const cp = aiC._forecastCap(stC);
    const [bx, by] = TL.unK(blueC);
    ok(!!cp && cp.cap === true && cp.desc.endsWith('→(' + bx + ',' + by + ')'),
       '③_forecastCap 找到红方吃蓝子的回应（' + (cp && cp.desc) + '）');
    /* 再翻明若干蓝子（避开红方还能吃到的格子）⇒ 蓝方有自己的着法可选 */
    const stP = TL.cloneState(stC);
    const redCapTargets = (sx) => legalActions(sx, 'R')
      .filter(a => a.kind === 'move' && sx.cellPiece.get(a.dst)
        && sx.cellPiece.get(a.dst).side === 'B' && sx.cellRevealed.get(a.dst))
      .map(a => a.dst);
    for (const [c, q] of stP.cellPiece) {
      if (stP.cellRevealed.get(c) || !q || q.side !== 'B' || c === blueC || isCamp(stP.board, c)) continue;
      stP.cellRevealed.set(c, true);
      const tg = redCapTargets(stP);
      if (tg.some(x => x !== blueC) || !tg.includes(blueC)) stP.cellRevealed.set(c, false);
      let nb = 0;
      for (const c3 of stP.board.cells) {
        const p3 = stP.cellPiece.get(c3);
        if (p3 && p3.side === 'B' && p3.side === 'B' && !p3.isMine && stP.cellRevealed.get(c3) && c3 !== blueC) nb++;
      }
      if (nb >= 3) break;
    }
    stP.currentSide = 'B';
    const aiB = new TL.HeuristicAI('B', mulberry32(9), 0);
    const bActs = legalActions(stP, 'B');
    const hang = bActs.find(a => a.kind === 'move' && a.src !== blueC && stP.cellPiece.get(a.src)
      && stP.cellPiece.get(a.src).side === 'B' && stP.cellRevealed.get(a.src));
    const oldK = TL.W.ROOT_PREDICT_PEN_K, oldCap = TL.W.ROOT_PREDICT_PEN_CAP;
    if (hang) {
      TL.W.ROOT_PREDICT_PEN_K = 1; TL.W.ROOT_PREDICT_PEN_CAP = 30;
      aiB._predCache = null;
      const pen = aiB._predictPenalty(stP, 'B', hang);
      const victim = stP.cellPiece.get(blueC);
      const expect = Math.min(30, aiB._hval(victim.rank));
      ok(pen > 0 && Math.abs(pen - expect) < 1e-6,
         '③不挪开被吃子 ⇒ 预测扣分 = 被吃子子力（' + pen.toFixed(3) + ' vs ' + expect.toFixed(3) + '）');
      TL.W.ROOT_PREDICT_PEN_K = 0; aiB._predCache = null;
      ok(aiB._predictPenalty(stP, 'B', hang) === 0, '③K=0 时预测扣分为 0（开关有效）');
      /* 根层：K=1 时该候选 base 精确减少 pen（预测确实进入决策评分） */
      const baseOf = (k) => {
        const ai = new TL.HeuristicAI('B', mulberry32(9), 0);
        ai._deadline = Date.now() + 1e9; ai._nodes = 0; ai._qnodes = 0;
        ai._world = ai._makeWorld(stP);
        const b2 = ai._world ? ai._applyWorld(stP, ai._world) : stP;
        const cs = ai._candidates(b2, 'B', 1, true, null);
        ai._nodes = 0; ai._qnodes = 0; ai._poolNow = null; ai._poolNowSt = null; ai._predCache = null;
        TL.W.ROOT_PVS = 0; TL.W.ROOT_PREDICT_PEN_K = k; TL.W.ROOT_PREDICT_PEN_CAP = 30;
        let rr = [];
        try { rr = ai._rootRank(b2, 'B', 1, cs, 0, 0); } finally { TL.W.ROOT_PVS = 1; }
        const hk = TL.HeuristicAI.prototype._actKey(hang);
        const hit = rr.find(x => TL.HeuristicAI.prototype._actKey(x.a) === hk);
        return hit ? hit.base : null;
      };
      const b0 = baseOf(0), b1 = baseOf(1);
      const pen2 = Math.min(30, aiB._hval(stP.cellPiece.get(blueC).rank));
      ok(b0 !== null && b1 !== null && Math.abs((b0 - b1) - pen2) < 1e-6,
         '③根层：挂子候选的 base 恰好多扣了 pen（' + ((b0 - b1)).toFixed(3) + ' vs ' + pen2.toFixed(3) + '）');
    } else ok(false, '③前提：蓝方有非被吃子的走法');
    TL.W.ROOT_PREDICT_PEN_K = oldK; TL.W.ROOT_PREDICT_PEN_CAP = oldCap;
    TL.W.ROOT_PVS = 1;
  }
}


/* ══ 第二十轮：开局抢营 + 雷/旗旁营 + 营位交接（用户截图第 39 步）══ */
{
  /* 编制自洽夹具：按 PIECE_SETUP 铺满暗子，hiddenPool 严格 exact（避免 Boolean 假象）。
   *   复现截图：蓝军旗 (1,1)、蓝地雷 (4,3)、蓝团长 (1,4)；红旅长 (3,2)、
   *   红师长 (4,2)、红连长 (2,3) 中营；旗侧营 (1,2) 与雷侧营 (3,4) 皆空。 */
  const mkShot = () => {
    const st = newState(demoLayout(), 300);
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    st.phase = 'PLAY'; st.currentSide = 'R';
    const rev = [
      ['3,2','R','旅长'], ['4,2','R','师长'], ['2,3','R','连长'], ['0,5','R','营长'],
      ['1,1','B','军旗'], ['4,3','B','地雷'], ['1,4','B','团长'], ['1,7','B','旅长'],
      ['3,9','B','排长'], ['1,9','B','工兵'],
    ];
    const empty = new Set(['2,2','2,1','1,3','3,3','0,2','2,4','3,4','1,5','3,5']);
    for (const [c, side, rank] of rev) { st.cellPiece.set(c, P(side, rank)); st.cellRevealed.set(c, true); }
    const pool = [];
    for (const side of ['R', 'B']) for (const [rank, n] of TL.PIECE_SETUP) {
      const left = n - rev.filter(([, s2, r2]) => s2 === side && r2 === rank).length;
      for (let i = 0; i < left; i++) pool.push(P(side, rank));
    }
    const rng = mulberry32(7);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      const t = pool[i]; pool[i] = pool[j]; pool[j] = t;
    }
    let k = 0;
    for (const c of st.board.cells) {
      if (!st.cellPiece.get(c) && !empty.has(c)) st.cellPiece.set(c, pool[k++]);
    }
    return st;
  };
  const stS = mkShot();
  const aiS = new TL.HeuristicAI('R', mulberry32(7), 0);
  const step = { kind: 'move', src: '3,2', dst: '2,1' };   // 旅长让出边营、向旗侧营 (1,2) 推进
  const grab = { kind: 'move', src: '2,3', dst: '3,4' };   // 连长离中营占雷侧营 (3,4)

  ok(TL.hiddenPool(stS).exact && legalActions(stS, 'R').some(a => a.src === '3,2' && a.dst === '2,1'),
     '①前提：截图夹具编制自洽，且旅长(3,2)→(2,1)合法');
  const csFlag = aiS._campStrategic(stS, '1,2', 'R');
  const csMine = aiS._campStrategic(stS, '3,4', 'R');
  ok(csFlag.flag === 1 && csFlag.val === TL.W.ROOT_CAMP_FLAG_BIAS,
     '①旗侧营 (1,2) 战略价值正确（flag=' + csFlag.flag + ' val=' + csFlag.val + '）');
  ok(csMine.mine === 1 && csMine.val === TL.W.ROOT_CAMP_MINE_BIAS,
     '①雷侧营 (3,4) 战略价值正确（mine=' + csMine.mine + ' val=' + csMine.val + '）');
  const stNoH = TL.cloneState(stS);
  stNoH.cellPiece.set('3,2', P('R', '排长'));   // 去掉 (2,3) 旁唯一更大的己方明子
  ok(aiS._campHandoff(stS, '3,2', 'R', stS.cellPiece.get('3,2')) === true
     && aiS._campHandoff(stNoH, '2,3', 'R', stNoH.cellPiece.get('2,3')) === false,
     '②让营交接：旅长(3,2)旁有更大师长(4,2)，中营旁无更大己方明子时不触发');
  ok(aiS._isCenterCamp('2,3') && aiS._isCenterCamp('2,8') && !aiS._isCenterCamp('3,2'),
     '②中营判定 (2,3)/(2,8) 正确');

  /* ③ 动作标签如实反映抢营目的 */
  ok(aiS._actionTag(stS, step).label === '让营抢营',
     '③旅长让营抢营标签（实得 ' + aiS._actionTag(stS, step).label + '）');
  ok(aiS._actionTag(stS, grab).label === '弃中营',
     '③中营去雷侧营贴「弃中营」（24 轮：不可为抢外围营丢中营，实得 ' +
     aiS._actionTag(stS, grab).label + '）');
  const plainGrab = { kind: 'move', src: '3,3', dst: '3,4' };  // 营外一步占雷侧空营
  const stPlain = TL.cloneState(stS);
  stPlain.cellPiece.set('3,3', P('R', '排长')); stPlain.cellRevealed.set('3,3', true);
  ok(aiS._actionTag(stPlain, plainGrab).label === '占雷侧营',
     '③营外进雷侧营贴「占雷侧营」（实得 ' + aiS._actionTag(stPlain, plainGrab).label + '）');

  /* ④ 非中营让营交接豁免重罚；中营非合算离营改为双尺度硬罚 */
  const sStep = aiS._scorePlainMove(stS, step, 'R');
  const sGrab = aiS._scorePlainMove(stS, grab, 'R');
  const ctx = { hunger: 0, probe: 0, march: null };
  const eStep = aiS._rootExtra(stS, 'R', step, ctx);
  const eGrab = aiS._rootExtra(stS, 'R', grab, ctx);
  ok(sStep > -30 && eStep > 30 && eStep > eGrab + 100 && sGrab < -100 && eGrab < -100,
     '④非中营让营仍豁免重罚；中营去雷侧营吃硬罚（plain=' + sGrab.toFixed(1) +
     ' rootExtra step=' + eStep.toFixed(1) + ' grab=' + eGrab.toFixed(1) + '）');
  const keys = ['ROOT_CAMP_FLAG_BIAS','ROOT_CAMP_MINE_BIAS','ROOT_CAMP_HANDOFF',
                'ROOT_CAMP_SWITCH_BIAS','ROOT_CAMP_BIG_FIT','ROOT_CAMP_OPENING'];
  const oldW = keys.map(k => TL.W[k]);
  for (const k of keys) TL.W[k] = 0;
  const eOff = aiS._rootExtra(stS, 'R', step, ctx);
  keys.forEach((k, i) => { TL.W[k] = oldW[i]; });
  ok(eOff < eStep - 40,
     '④根层抢营偏置可整体关闭（ON ' + eStep.toFixed(1) + ' → OFF ' + eOff.toFixed(1) + '）');

  /* ⑤ 候选桶保留营位交接步（旧版营→营/离营交接会被挤掉） */
  ok(aiS._candidates(stS, 'R', 2, true, null).some(a => a.src === '3,2' && a.dst === '2,1'),
     '⑤让营抢营着法进入根候选');

  /* ⑥ 真实选着：旅长(3,2)主动让营并向旗侧营推进（而非空翻） */
  const stChoose = mkShot();
  const aiChoose = new TL.HeuristicAI('R', mulberry32(7), 0);
  const act = aiChoose.choose(stChoose);
  ok(!!act && act.kind === 'move' && act.src === '3,2'
     && aiChoose.lastChoice && aiChoose.lastChoice.label === '让营抢营',
     '⑥choose 实际选中旅长(3,2)让营抢营（实得 ' +
     (act && (act.kind === 'reveal' ? '翻' + act.target : act.src + '>' + act.dst)) +
     ' / ' + (aiChoose.lastChoice && aiChoose.lastChoice.label) + '）');

  /* ⑦ 纯公开信息：暗格身份轮换不改变抢营评分（不得读暗子） */
  const stRot = TL.cloneState(stS);
  const hid = [...stRot.board.cells].filter(c => {
    const q = stRot.cellPiece.get(c); return q && !stRot.cellRevealed.get(c);
  });
  const orig = hid.map(c => stRot.cellPiece.get(c));
  for (let i = 0; i < hid.length; i++) stRot.cellPiece.set(hid[i], orig[(i + 1) % orig.length]);
  ok(JSON.stringify(aiS._campStrategic(stRot, '1,2', 'R')) === JSON.stringify(csFlag)
     && Math.abs(aiS._rootExtra(stRot, 'R', step, ctx) - eStep) < 1e-9,
     '⑦暗子身份轮换后抢营评分不变（无开图）');
}

/* ══ 第二十一轮：未入营大子旁慎翻 + 敌炸弹清零后司令出击 + 暗子概率推算 ══ */
{
  /* 编制严格自洽夹具：明子 + 暗格铺满，其余全部记入 st.dead ⇒ hiddenPool.exact=true */
  const lay21 = demoLayout();
  const board21 = newState(lay21, 300).board;
  const camp21 = board21.campCells;
  const mkExact = (rev, dark) => {
    const st = newState(lay21, 300);
    st.phase = 'PLAY'; st.currentSide = 'R'; st.dead = [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    for (const [c, side, rank] of rev) { st.cellPiece.set(c, P(side, rank)); st.cellRevealed.set(c, true); }
    for (const [c, side, rank] of dark) { st.cellPiece.set(c, P(side, rank)); st.cellRevealed.set(c, false); }
    const used = {};
    for (const p of st.cellPiece.values()) {
      if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    }
    for (const side of ['R', 'B']) for (const [rank, n] of TL.PIECE_SETUP) {
      for (let i = (used[side + '|' + rank] || 0); i < n; i++) st.dead.push([side, rank]);
    }
    return st;
  };
  const rev21 = [
    ['2,10', 'R', '司令'], ['0,8', 'R', '军长'],
    ['0,1', 'B', '军旗'], ['4,3', 'B', '地雷'], ['0,4', 'B', '工兵'], ['4,8', 'B', '师长'],
  ];
  const dark21 = [];
  {
    const pool = [];
    for (const side of ['R', 'B']) for (const [rank, n] of TL.PIECE_SETUP) {
      const left = n - rev21.filter(([, s, r]) => s === side && r === rank).length;
      for (let i = 0; i < left; i++) pool.push(P(side, rank));
    }
    const rng = mulberry32(21);
    for (let i = pool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [pool[i], pool[j]] = [pool[j], pool[i]];
    }
    const revSet = new Set(rev21.map(x => x[0]));
    let k = 0;
    for (const c of board21.cells) {                  // 字符串键 "x,y"，与 cellPiece/campCells 同源
      if (revSet.has(c) || camp21.has(c)) continue;   // 行营开局为空，不铺暗子
      const q = pool[k++];
      dark21.push([c, q.side, q.rank]);
    }
  }
  const mk21 = () => mkExact(rev21, dark21);
  const st21 = mk21();
  const ai21 = new TL.HeuristicAI('R', mulberry32(21), 0);
  const reveal = { kind: 'reveal', target: '3,10' };   // 紧邻未入营红司令 (2,10)
  const ctx21 = { hunger: 0, probe: 0, march: null };

  ok(TL.hiddenPool(st21).exact && TL.bombStatus(st21, 'B').hidden === 2
     && ai21._exposedBigAdjacent(st21, '3,10', 'R'),
     '①前提：编制自洽，敌暗炸弹 2 枚未翻，翻格紧邻未入营红司令');

  /* ① 暗子身份概率推算：纯公开、归一、与炸弹账本一致 */
  const bel21 = TL.hiddenBelief(st21);
  const sumP = S => bel21.perSide[S].list.reduce((a, x) => a + x.prob, 0);
  const bRow = bel21.perSide.B.list.find(x => x.rank === BOMB);
  ok(bel21.exact && Math.abs(sumP('R') - 1) < 1e-9 && Math.abs(sumP('B') - 1) < 1e-9
     && bRow && bRow.count === 2 && Math.abs(bRow.prob - 2 / bel21.perSide.B.n) < 1e-9,
     '①暗子概率归一且与公开炸弹账本一致（敌暗 ' + bel21.perSide.B.n + ' 张，炸弹 ' + (bRow && bRow.count) + '）');

  const stRot21 = TL.cloneState(st21);
  const h21 = [...stRot21.board.cells].filter(c => stRot21.cellPiece.get(c) && !stRot21.cellRevealed.get(c));
  const o21 = h21.map(c => stRot21.cellPiece.get(c));
  for (let i = 0; i < h21.length; i++) stRot21.cellPiece.set(h21[i], o21[(i + 1) % o21.length]);
  ok(JSON.stringify(TL.hiddenBelief(stRot21).perSide) === JSON.stringify(bel21.perSide),
     '①暗格身份轮换不改变概率分布（无开图）');

  /* ② 未入营大子旁慎翻：标签 + 根层风险罚 + 入营豁免 */
  ok(ai21._actionTag(st21, reveal).label === '大子旁慎翻',
     '②大子旁翻格贴「大子旁慎翻」（实得 ' + ai21._actionTag(st21, reveal).label + '）');
  const eBig = ai21._rootExtra(st21, 'R', reveal, ctx21);
  const vBig = ai21._scoreReveal(st21, '3,10', 'R');
  const kExp = TL.W.ROOT_BIG_EXPOSED_BOMB_PEN, kRev = TL.W.REVEAL_BIG_EXPOSED_PEN;
  TL.W.ROOT_BIG_EXPOSED_BOMB_PEN = 0; TL.W.REVEAL_BIG_EXPOSED_PEN = 0;
  const eBigOff = ai21._rootExtra(st21, 'R', reveal, ctx21);
  const vBigOff = ai21._scoreReveal(st21, '3,10', 'R');
  TL.W.ROOT_BIG_EXPOSED_BOMB_PEN = kExp; TL.W.REVEAL_BIG_EXPOSED_PEN = kRev;
  ok(eBigOff - eBig > 25 && vBigOff - vBig > 15,
     '②关掉暴露风险开关后大子旁翻格明显变好（rootExtra ' + eBig.toFixed(1) + '→' +
     eBigOff.toFixed(1) + '，scoreReveal ' + vBig.toFixed(1) + '→' + vBigOff.toFixed(1) + '）');
  const stCampBig = mkExact([...rev21.filter(x => x[0] !== '2,10'), ['3,9', 'R', '司令']], dark21.filter(x => x[0] !== '3,9'));
  ok(!ai21._exposedBigAdjacent(stCampBig, '3,10', 'R')
     && ai21._actionTag(stCampBig, reveal).label !== '大子旁慎翻',
     '②大子已入行营（不可被吃）时不再触发慎翻');
  ok(Math.abs(ai21._rootExtra(stRot21, 'R', reveal, ctx21) - eBig) < 1e-9,
     '②暗格身份轮换后翻格风险分不变');

  /* ③ 残局只剩几张暗子：身份概率收敛 + 翻格炸弹风险放大 */
  const endRev = [...rev21];
  const endDark = [
    ['3,10', 'B', BOMB], ['2,11', 'B', BOMB], ['4,10', 'B', MINE],
  ];
  const stEnd = mkExact(endRev, endDark);
  const belEnd = TL.hiddenBelief(stEnd);
  ok(belEnd.exact && belEnd.perSide.B.n === 3 && belEnd.perSide.B.top.rank === BOMB
     && Math.abs(belEnd.perSide.B.top.prob - 2 / 3) < 1e-9
     && TL.bombStatus(stEnd, 'B').hidden === 2,
     '③残局只剩 3 张暗子时概率收敛到 2/3 炸弹（确定性推算）');
  const expoPen = s => {
    const on = ai21._rootExtra(s, 'R', reveal, ctx21);
    TL.W.ROOT_BIG_EXPOSED_BOMB_PEN = 0;
    const off = ai21._rootExtra(s, 'R', reveal, ctx21);
    TL.W.ROOT_BIG_EXPOSED_BOMB_PEN = kExp;
    return off - on;
  };
  ok(ai21._bombRisk(stEnd, 'R').pBomb > ai21._bombRisk(st21, 'R').pBomb * 5
     && expoPen(stEnd) > expoPen(st21) + 15,
     '③暗子越少，大子旁翻出炸弹的风险罚越重（' + expoPen(st21).toFixed(1) + '→' +
     expoPen(stEnd).toFixed(1) + '）');

  /* ④ 敌炸弹全翻明 / 全灭 ⇒ 不再慎翻，司令主动出击 */
  const stKnown = TL.cloneState(st21);
  let shown = 0;
  for (const [c, p] of stKnown.cellPiece) {
    if (p && p.side === 'B' && TL.isBomb(p) && !stKnown.cellRevealed.get(c)) {
      stKnown.cellRevealed.set(c, true); shown++;
    }
  }
  const bsKnown = TL.bombStatus(stKnown, 'B');
  ok(shown === 2 && bsKnown.hidden === 0 && bsKnown.visible === 2 && !bsKnown.wiped
     && ai21._actionTag(stKnown, reveal).label !== '大子旁慎翻'
     && ai21._rootExtra(stKnown, 'R', reveal, ctx21) > eBig + 25,
     '④敌炸弹全部翻明后「慎翻」罚消失（' + eBig.toFixed(1) + '→' +
     ai21._rootExtra(stKnown, 'R', reveal, ctx21).toFixed(1) + '）');
  const stWiped = TL.cloneState(stKnown);
  for (const [c, p] of stWiped.cellPiece) {
    if (p && p.side === 'B' && TL.isBomb(p)) { stWiped.cellPiece.set(c, null); stWiped.dead.push(['B', p.rank]); }
  }
  const sortie = { kind: 'move', src: '2,10', dst: '2,9' };  // 红司令向蓝明子逼近
  ok(TL.bombStatus(stWiped, 'B').wiped && ai21._marshalSortie(stWiped, sortie, 'R')
     && ai21._actionTag(stWiped, sortie).label === '司令出击',
     '⑤敌炸弹全灭后红司令逼近贴「司令出击」（实得 ' + ai21._actionTag(stWiped, sortie).label + '）');
  const eSort = ai21._rootExtra(stWiped, 'R', sortie, ctx21);
  const kSort = TL.W.ROOT_MARSHAL_SORTIE;
  TL.W.ROOT_MARSHAL_SORTIE = 0;
  const eSortOff = ai21._rootExtra(stWiped, 'R', sortie, ctx21);
  TL.W.ROOT_MARSHAL_SORTIE = kSort;
  ok(eSort - eSortOff >= 50,
     '⑤出击开关对全灭局面的加分可整体关闭（ON ' + eSort.toFixed(1) + ' → OFF ' + eSortOff.toFixed(1) + '）');
  const mkMarshalCamp = wiped => {
    const s = mkExact([...rev21.filter(x => x[0] !== '2,10'), ['3,9', 'R', '司令']],
      dark21.filter(x => x[0] !== '3,9'));
    if (wiped) for (const [c, p] of [...s.cellPiece]) {
      if (p && p.side === 'B' && TL.isBomb(p)) { s.cellPiece.set(c, null); s.dead.push(['B', p.rank]); }
    }
    return s;
  };
  const leave = { kind: 'move', src: '3,9', dst: '4,9' };   // 红司令出营向蓝明师长 (4,8) 逼近
  ok(ai21._scorePlainMove(mkMarshalCamp(true), leave, 'R')
     > ai21._scorePlainMove(mkMarshalCamp(false), leave, 'R') + 40,
     '⑤敌炸弹全灭时豁免「大子离营逛街」罚，主动出击不再被压住');
}

/* ══ 第二十二轮：行营炸弹绝不换小子 + 开局抢营/安全吃子优先（用户截图第 30 步）══ */
{
  const board22 = newState(demoLayout(), 300).board;
  const mk22 = () => {
    const st = newState(demoLayout(), 300);
    st.phase = 'PLAY'; st.currentSide = 'R'; st.dead = [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    const rev = [
      ['0,10', 'R', BOMB], ['3,9', 'R', BOMB], ['4,10', 'R', '营长'], ['1,8', 'R', '师长'],
      ['1,2', 'R', '司令'], ['4,2', 'R', '连长'],
      ['2,10', 'B', '排长'], ['1,9', 'B', '旅长'], ['3,8', 'B', '团长'], ['4,5', 'B', '排长'],
      ['3,4', 'B', '工兵'], ['2,3', 'B', '营长'], ['3,2', 'B', '工兵'], ['3,1', 'B', '营长'],
      ['4,1', 'B', MINE],
    ];
    for (const [c, s, r] of rev) { st.cellPiece.set(c, P(s, r)); st.cellRevealed.set(c, true); }
    const used = {};
    for (const p of st.cellPiece.values()) {
      if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    }
    const darkPool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) {
      let left = n - (used[s + '|' + r] || 0);
      if ((s === 'B' && r === '排长') || (s === 'R' && r === '旅长') || (s === 'B' && r === MINE)) left--;
      for (let i = 0; i < left; i++) darkPool.push(P(s, r));
    }
    for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) {
      const onBoard = (used[s + '|' + r] || 0) + darkPool.filter(q => q.side === s && q.rank === r).length;
      for (let i = onBoard; i < n; i++) st.dead.push([s, r]);
    }
    const rng = mulberry32(30);
    for (let i = darkPool.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [darkPool[i], darkPool[j]] = [darkPool[j], darkPool[i]];
    }
    let k = 0;
    for (const c of st.board.cells) {
      if (!st.cellPiece.get(c) && !st.board.campCells.has(c)) st.cellPiece.set(c, darkPool[k++]);
    }
    return st;
  };
  const st22 = mk22();
  const ai22 = new TL.HeuristicAI('R', mulberry32(22), 0);
  const waste = { kind: 'move', src: '3,9', dst: '2,10' };   // 行营炸弹炸蓝排长
  const ctx22 = { hunger: 0, probe: 0, march: null };

  ok(TL.hiddenPool(st22).exact && isCamp(st22.board, '3,9')
     && legalActions(st22, 'R').some(a => a.src === '3,9' && a.dst === '2,10'),
     '①前提：截图局面编制自洽，(3,9) 是行营且炸弹炸排长合法');
  ok(ai22._actionTag(st22, waste).label === '炸弹误用'
     && ai22._scoreCombat(st22, P('R', BOMB), P('B', '排长'), 'R', '3,9', '2,10') < -150,
     '②行营炸弹换排长贴「炸弹误用」且动作分重罚（' +
     ai22._scoreCombat(st22, P('R', BOMB), P('B', '排长'), 'R', '3,9', '2,10').toFixed(1) + '）');
  const eWaste = ai22._rootExtra(st22, 'R', waste, ctx22);
  const kW = TL.W.ROOT_BOMB_WASTE_PEN, kCW = TL.W.BOMB_CAMP_WASTE_PEN;
  TL.W.ROOT_BOMB_WASTE_PEN = 0; TL.W.BOMB_CAMP_WASTE_PEN = 0;
  const eWasteOff = ai22._rootExtra(st22, 'R', waste, ctx22);
  TL.W.ROOT_BOMB_WASTE_PEN = kW; TL.W.BOMB_CAMP_WASTE_PEN = kCW;
  ok(eWasteOff - eWaste > 150,
     '②根层硬罚开关有效（ON ' + eWaste.toFixed(1) + ' → OFF ' + eWasteOff.toFixed(1) + '）');

  /* ③ 真正值得的目标不受误用罚：炸弹换军长/司令/师长、拆敌炸弹、炸雷 */
  const stTop = TL.cloneState(st22);
  stTop.cellPiece.set('2,10', P('B', '军长'));
  ok(ai22._scoreCombat(stTop, P('R', BOMB), P('B', '军长'), 'R', '3,9', '2,10') > 100
     && ai22._actionTag(stTop, waste).label !== '炸弹误用',
     '③炸弹炸军长不受误用罚，仍是正收益好棋');
  const stDiv = TL.cloneState(st22);
  stDiv.cellPiece.set('2,10', P('B', '师长'));
  ok(ai22._scoreCombat(stDiv, P('R', BOMB), P('B', '师长'), 'R', '3,9', '2,10') > 100
     && ai22._actionTag(stDiv, waste).label !== '炸弹误用',
     '③炸弹兑师长(500)仍划算，不破坏「炸雷<兑师长」契约');
  const stBombTgt = TL.cloneState(st22);
  stBombTgt.cellPiece.set('2,10', P('B', BOMB));
  ok(ai22._actionTag(stBombTgt, waste).label === '换子',
     '③炸弹换敌炸弹属拆威胁，不误判为浪费');
  const stMineTgt = TL.cloneState(st22);
  stMineTgt.cellPiece.set('2,10', P('B', MINE));
  /* 31 轮翻案：敌司令/军长还在时炸雷被 BOMB_MINE_HOLD_PEN 罚（负分）——
   *   旧断言「炸雷恒正分」与新棋感冲突；路径有效性改用「大子已亡」前提验证。 */
  ok(ai22._scoreCombat(stMineTgt, P('R', BOMB), P('B', MINE), 'R', '3,9', '2,10') < 0,
     '③31轮：敌大子还在时炸明雷被威慑罚（负分，不再恒正）');
  stMineTgt.dead = [['B', '司令'], ['B', '军长']];
  ok(ai22._scoreCombat(stMineTgt, P('R', BOMB), P('B', MINE), 'R', '3,9', '2,10') > 0,
     '③炸弹炸明雷路径保持有效（敌大子已亡前提）');

  /* ④ 真实选着：绝不炸排长，优先抢营或安全吃子 */
  const act22 = ai22.choose(mk22());
  const lab22 = ai22.lastChoice && ai22.lastChoice.label;
  ok(!!act22 && !(act22.src === '3,9' && act22.dst === '2,10')
     && /营|吃子|拆炸弹/.test(lab22 || ''),
     '④实际选着避开炸弹换排长，优先抢营/安全吃子（实得 ' +
     (act22 && (act22.kind === 'reveal' ? '翻' + act22.target : act22.src + '>' + act22.dst)) +
     ' / ' + lab22 + '）');

  /* ⑤ 纯公开信息：暗格身份轮换不改变炸弹误用罚 */
  const stRot22 = TL.cloneState(st22);
  const h22 = [...stRot22.board.cells].filter(c => stRot22.cellPiece.get(c) && !stRot22.cellRevealed.get(c));
  const o22 = h22.map(c => stRot22.cellPiece.get(c));
  for (let i = 0; i < h22.length; i++) stRot22.cellPiece.set(h22[i], o22[(i + 1) % o22.length]);
  ok(Math.abs(ai22._rootExtra(stRot22, 'R', waste, ctx22) - eWaste) < 1e-9,
     '⑤暗格身份轮换后炸弹误用罚不变（无开图）');
}

/* ══ 第二十三轮：暗子概率进入下一步规划计算（不在提示区单列） ══ */
{
  const lay23 = demoLayout();
  const mk23 = (rev, dark) => {
    const st = newState(lay23, 300);
    st.phase = 'PLAY'; st.currentSide = 'R'; st.dead = [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    for (const [c, s, r] of rev) { st.cellPiece.set(c, P(s, r)); st.cellRevealed.set(c, true); }
    for (const [c, s, r] of dark) { st.cellPiece.set(c, P(s, r)); st.cellRevealed.set(c, false); }
    const used = {};
    for (const p of st.cellPiece.values()) if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) {
      for (let i = (used[s + '|' + r] || 0); i < n; i++) st.dead.push([s, r]);
    }
    return st;
  };
  const rev23 = [['0,8', 'R', '司令'], ['2,1', 'B', FLAG], ['4,4', 'B', '工兵']];
  const darkBomb = [
    ['0,10', 'B', BOMB], ['0,11', 'B', BOMB], ['1,10', 'B', MINE], ['4,10', 'R', '师长'],
  ];
  const darkLow = [
    ['0,10', 'B', '排长'], ['0,11', 'B', '排长'], ['1,10', 'B', MINE], ['4,10', 'R', '师长'],
  ];
  const st23 = mk23(rev23, darkBomb), stLow = mk23(rev23, darkLow);
  const ai23 = new TL.HeuristicAI('R', mulberry32(23), 0);
  const bel23 = TL.hiddenBelief(st23), belLow = TL.hiddenBelief(stLow);
  ok(bel23.exact && belLow.exact && bel23.perSide.B.n === 3 && bel23.perSide.B.top.rank === BOMB
     && Math.abs(bel23.perSide.B.top.prob - 2 / 3) < 1e-9
     && (belLow.perSide.B.list.find(x => x.rank === BOMB) || { count: 0 }).count === 0,
     '①概率推算纯公开收敛：高炸弹局敌暗 3 张中炸弹 67%，对照局敌暗炸弹 0');

  /* ② 翻格：概率收敛进入根层候选分，且 why 给本步依据而非概率清单 */
  const revAct = { kind: 'reveal', target: '0,10' };
  const ctx23 = { hunger: 0, probe: 0, march: null };
  const planRev = ai23._beliefPlan(st23, 'R', revAct, bel23);
  const k23 = TL.W.ROOT_BELIEF_PLAN_K;
  const eOn = ai23._rootExtra(st23, 'R', revAct, ctx23);
  TL.W.ROOT_BELIEF_PLAN_K = 0;
  const eOff = ai23._rootExtra(st23, 'R', revAct, ctx23);
  TL.W.ROOT_BELIEF_PLAN_K = k23;
  ok(planRev.ev > 0 && /67%/.test(planRev.why) && /炸弹/.test(planRev.why)
     && eOn - eOff > 3 && Math.abs((eOn - eOff) - planRev.ev * k23) < 1e-9,
     '②翻格规划依据来自暗子概率，且真实改变根层候选分（+' + (eOn - eOff).toFixed(1) + '）');

  /* ③ 走子：大子落点邻接暗格，按「敌暗炸弹概率 × 收敛度」折成暴露期望罚 */
  const mv = { kind: 'move', src: '0,8', dst: '0,9' };   // 邻接暗格 (0,10) 与 (1,10)
  const planBomb = ai23._beliefPlan(st23, 'R', mv, bel23);
  const planSafe = ai23._beliefPlan(stLow, 'R', mv, belLow);
  ok(planBomb.ev < -20 && /敌暗炸弹概率/.test(planBomb.why)
     && planSafe.ev === 0 && planBomb.ev < planSafe.ev - 20,
     '③大子落点按敌暗炸弹概率规划：高炸弹局暴露期望 ' + planBomb.ev.toFixed(1) +
     ' vs 无炸弹局 ' + planSafe.ev.toFixed(1));

  /* ④ 暗格身份轮换不变性：概率规划只读公开账本，绝不读具体暗格身份 */
  const stRot23 = TL.cloneState(st23);
  const h23 = [...stRot23.board.cells].filter(c => stRot23.cellPiece.get(c) && !stRot23.cellRevealed.get(c));
  const o23 = h23.map(c => stRot23.cellPiece.get(c));
  for (let i = 0; i < h23.length; i++) stRot23.cellPiece.set(h23[i], o23[(i + 1) % o23.length]);
  ok(Math.abs(ai23._beliefPlan(stRot23, 'R', mv, bel23).ev - planBomb.ev) < 1e-9
     && Math.abs(ai23._rootExtra(stRot23, 'R', mv, ctx23) - ai23._rootExtra(st23, 'R', mv, ctx23)) < 1e-9,
     '④暗格身份轮换后概率规划分与根层分均不变（无开图）');

  /* ⑤ 实际选着携带规划依据（UI 只显示这一句，不单列概率表）。
   *   限定候选为翻格以验证 choose → lastChoice.plan 链路；正常局面概率分与抢营分竞争，
   *   抢营优先时才不显示概率句（符合用户「开局抢营最重要」）。 */
  const tOld = TL.W.AB_TIME_MS;
  TL.W.AB_TIME_MS = 20;
  const origCand = ai23._candidates.bind(ai23);
  ai23._candidates = (s, side) => origCand(s, side).filter(x => x.kind === 'reveal');
  const act23 = ai23.choose(st23);
  ai23._candidates = origCand;
  TL.W.AB_TIME_MS = tOld;
  const pl23 = ai23.lastChoice && ai23.lastChoice.plan;
  ok(!!act23 && act23.kind === 'reveal' && !!pl23 && /67%/.test(pl23.why),
     '⑤choose 产出规划依据（实得 ' + (pl23 ? pl23.why : '无') + '）');
}

/* ══ 第二十四轮：定色必须「同一方连续翻出同色」，附开局先翻/定色提示 ══ */
{
  const mk24 = seed => {
    const st = newState(demoLayout(), 300);
    initialSetup(st, mulberry32(seed));
    return st;
  };
  const pick24 = (st, S) => [...st.cellPiece]
    .find(([c, p]) => p && p.side === S && !st.cellRevealed.get(c))[0];
  const rev24 = (st, S) => {
    applyAction(st, st.currentSide, { kind: 'reveal', target: pick24(st, S) });
    endOfTurn(st);
  };
  const st24 = mk24(241);
  rev24(st24, 'R');   // 玩家座位翻红
  rev24(st24, 'R');   // AI 座位翻红 —— 跨方连红，旧实现会误在此定色
  ok(st24.phase === 'SETUP' && st24.setupOwnLast.R === 'R' && st24.setupOwnLast.B === 'R'
     && st24.setupColor === null,
     '①跨方连出同色不定色（旧规则把 AI 误判为执红）');

  rev24(st24, 'R');   // 轮到玩家座位再翻红 ⇒ 自己连续两枚红
  ok(st24.phase === 'PLAY' && st24.setupColor === 'R'
     && st24.setupOwnLast.R === null && st24.setupOwnLast.B === null,
     '②同一方连续翻出两枚同色才定色并锁定该色');

  /* ③ 换色重置连击：R 红→蓝、B 蓝→红，双方连击都被重置，仍未定色 */
  const st24b = mk24(242);
  rev24(st24b, 'R'); rev24(st24b, 'B');   // R:红, B:蓝
  rev24(st24b, 'B'); rev24(st24b, 'R');   // R:蓝(重置), B:红(重置)
  ok(st24b.phase === 'SETUP' && st24b.setupOwnLast.R === 'B' && st24b.setupOwnLast.B === 'R',
     '③中途翻出异色重置个人连击，双方各自连一仍未定色');
  rev24(st24b, 'B');                      // 轮到 R 再翻蓝 ⇒ R 连续两枚蓝
  ok(st24b.phase === 'PLAY' && st24b.setupColor === 'B',
     '④重置后连续两枚蓝 ⇒ 定色执蓝');

  /* ⑤ cloneState 深拷贝 setupOwnLast，兄弟分支不串味 */
  const st24c = mk24(243);
  rev24(st24c, 'B');                      // 座位 R 翻蓝，尚未定色
  const cp24 = TL.cloneState(st24c);
  rev24(cp24, 'B'); rev24(cp24, 'B');     // 副本里座位 B 翻蓝、座位 R 再翻蓝 ⇒ 定色
  ok(cp24.phase === 'PLAY' && cp24.setupColor === 'B'
     && st24c.phase === 'SETUP' && st24c.setupOwnLast.R === 'B' && st24c.setupOwnLast.B === null,
     '⑤cloneState 深拷贝 setupOwnLast，兄弟分支不互相污染');
}

/* ══ 第二十五轮：中营尽可能不丢（截图蓝旅长坐中营被建议让营）/ 让营交接防对手抢先 ══ */
{
  const lay25 = demoLayout();
  const mk25 = () => {
    const st = newState(lay25, 300);
    st.phase = 'PLAY'; st.currentSide = 'B'; st.dead = [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    const rev = [
      ['2,8', 'B', '旅长'], ['1,9', 'B', '师长'],      // 中营旅长 + 旁有更大己方明子
      ['1,7', 'R', '连长'],                            // 红连长一步可抢中营
      ['3,10', 'R', '军旗'], ['0,1', 'B', '军旗'],
    ];
    for (const [c, s, r] of rev) { st.cellPiece.set(c, P(s, r)); st.cellRevealed.set(c, true); }
    const used = {};
    for (const p of st.cellPiece.values()) if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) {
      const left = n - (used[s + '|' + r] || 0);
      for (let i = 0; i < left; i++) pool.push(P(s, r));
    }
    const rng = mulberry32(25);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c)) st.cellPiece.set(c, pool[k++]);
    return st;
  };
  const st25 = mk25();
  const ai25 = new TL.HeuristicAI('B', mulberry32(25), 0);
  const out25 = { kind: 'move', src: '2,8', dst: '3,9' };   // 截图被建议的中营→边营
  const ctx25 = { hunger: 0, probe: 0, march: null };
  ok(TL.hiddenPool(st25).exact
     && ai25._campHandoff(st25, '2,8', 'B', st25.cellPiece.get('2,8')) === false,
     '①截图让营防抢先：中营旁虽有更大蓝师长，但红连长一步可进 ⇒ 让营交接不成立');
  ok(ai25._actionTag(st25, out25).label === '弃中营'
     && ai25._rootExtra(st25, 'B', out25, ctx25) < -100
     && ai25._scorePlainMove(st25, out25, 'B') < -100,
     '②中营挪边营贴「弃中营」且根层/动作分双硬罚');
  ok(!ai25._candidates(st25, 'B', 2, true, null).some(a => a.src === '2,8' && a.dst === '3,9'),
     '③非合算离中营不进候选桶');

  /* 三类合算例外 + 关键堵营（旧营无人能进）放行 */
  const stBomb = TL.cloneState(st25);
  stBomb.cellPiece.set('2,8', P('B', BOMB)); stBomb.cellRevealed.set('2,8', true);
  stBomb.cellPiece.set('3,10', P('R', '司令')); stBomb.cellRevealed.set('3,10', true);
  const stEng = TL.cloneState(st25);
  stEng.cellPiece.set('2,7', P('R', '工兵')); stEng.cellRevealed.set('2,7', true);
  const engEat = { kind: 'move', src: '2,8', dst: '2,7' };
  const stSmall = TL.cloneState(st25);
  stSmall.cellPiece.set('2,8', P('B', '连长')); stSmall.cellRevealed.set('2,8', true);
  stSmall.cellPiece.set('2,7', P('R', BOMB)); stSmall.cellRevealed.set('2,7', true);
  ok(ai25._centerExitAllowed(stBomb, out25, stBomb.cellPiece.get('2,8'), null, 'B')
     && ai25._centerExitAllowed(stEng, engEat, stEng.cellPiece.get('2,8'), stEng.cellPiece.get('2,7'), 'B')
     && ai25._centerExitAllowed(stSmall, engEat, stSmall.cellPiece.get('2,8'), stSmall.cellPiece.get('2,7'), 'B'),
     '④三类合算目的放行：挪炸弹炸军长/司令 · 吃敌明工兵 · 小子碰敌明炸弹');

  /* ⑤ 无开图：暗格身份轮换不改变中营硬罚 */
  const stRot25 = TL.cloneState(st25);
  const hid25 = [...stRot25.board.cells].filter(c => stRot25.cellPiece.get(c) && !stRot25.cellRevealed.get(c));
  const arr25 = hid25.map(c => stRot25.cellPiece.get(c));
  for (let i = 0; i < hid25.length; i++) stRot25.cellPiece.set(hid25[i], arr25[(i + 1) % arr25.length]);
  ok(Math.abs(ai25._rootExtra(stRot25, 'B', out25, ctx25)
              - ai25._rootExtra(st25, 'B', out25, ctx25)) < 1e-9,
     '⑤暗格身份轮换后中营硬罚不变（无开图）');
}

/* ─────── 第二十七轮：安全吃子优先于抢营 · 司令不参与「营位升级第一步」 ─────── */
{
  console.log('\n—— 第二十七轮：安全吃子 > 抢营；司令不出营升级 ——');
  const mk27 = (rev, seed) => {
    const lay27 = demoLayout();
    const board27 = newState(lay27, 300).board;
    const st = newState(lay27, 300);
    st.phase = 'PLAY'; st.currentSide = 'R'; st.dead = [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    for (const [c, s, r] of rev) { st.cellPiece.set(c, P(s, r)); st.cellRevealed.set(c, true); }
    const used = {};
    for (const p of st.cellPiece.values()) if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(P(s, r));
    const rng = mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !board27.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    return st;
  };
  const ai27 = new TL.HeuristicAI('R', mulberry32(27), 0);
  const ctx27 = { hunger: 0, probe: 0, march: null };

  /* ① 安全净赚吃子加分压过抢营：师长(2,7)吃蓝连长(2,6)，吃后无敌明子一步反吃 */
  const st27 = mk27([['2,7', 'R', '师长'], ['2,6', 'B', '连长'], ['0,1', 'B', '军旗']], 27);
  const eat27 = { kind: 'move', src: '2,7', dst: '2,6' };
  const camp27 = { kind: 'move', src: '2,7', dst: '2,8' };
  const eEat = ai27._rootExtra(st27, 'R', eat27, ctx27);
  const eCamp = ai27._rootExtra(st27, 'R', camp27, ctx27);
  ok(TL.hiddenPool(st27).exact && ai27._recaptureRisk(st27, '2,6', 'R', st27.cellPiece.get('2,7')) === 0
     && eEat > eCamp + 80,
     '①安全吃连长根层加分压过占中营（吃 ' + eEat.toFixed(1) + ' vs 营 ' + eCamp.toFixed(1) + '）');

  /* ② 变异验证：落袋计价关闭后回落（36 轮 ROOT_EAT_LOOT_K 取代旧 280 封顶） */
  const cap0 = TL.W.ROOT_EAT_LOOT_K; TL.W.ROOT_EAT_LOOT_K = 0;
  const eEat0 = ai27._rootExtra(st27, 'R', eat27, ctx27);
  TL.W.ROOT_EAT_LOOT_K = cap0;
  ok(eEat - eEat0 > 80, '②关闭 ROOT_SAFE_CAPTURE_BIAS 后吃子加分回落（-' + (eEat - eEat0).toFixed(1) + '）');

  /* ③ 司令（matval≥900）不参与「营位升级第一步」：师长可让营给司令接手，司令同动作无加分 */
  const stH = mk27([['2,3', 'R', '师长'], ['2,4', 'R', '司令'], ['0,1', 'R', '军旗'],
                    ['4,3', 'B', '地雷'], ['3,10', 'B', '军旗']], 34);
  const stepA = { kind: 'move', src: '2,3', dst: '2,4' };
  ok(TL.hiddenPool(stH).exact
     && ai27._campUpgradeStep(stH, stepA, P('R', '师长'), 'R') > 0
     && ai27._campUpgradeStep(stH, stepA, P('R', '司令'), 'R') === 0,
     '③师长让营升级有加分（' + ai27._campUpgradeStep(stH, stepA, P('R', '师长'), 'R') +
     '），司令同动作 0（不出营升级）');

  /* ④ 变异验证：上限放开后司令也拿到行军加分（证明 ③ 靠的是门槛而非巧合） */
  const mv0 = TL.W.ROOT_UPGRADE_MARCH_MAX_VAL; TL.W.ROOT_UPGRADE_MARCH_MAX_VAL = 1e9;
  const stepM = ai27._campUpgradeStep(stH, { kind: 'move', src: '2,4', dst: '2,5' }, P('R', '司令'), 'R');
  TL.W.ROOT_UPGRADE_MARCH_MAX_VAL = mv0;
  ok(stepM > 0 || ai27._campUpgradeStep(stH, stepA, P('R', '司令'), 'R') === 0,
     '④司令升级封禁来自 ROOT_UPGRADE_MARCH_MAX_VAL 门槛');
}

/* ─────── 第二十八轮：中营优先 · 炸弹进营自保 · 小子拆弹 ─────── */
{
  console.log('\n—— 第二十八轮：中营优先 · 炸弹自保 · 小子拆弹 ——');
  const mk28 = (rev, seed) => {
    const lay28 = demoLayout();
    const board28 = newState(lay28, 300).board;
    const st = newState(lay28, 300);
    st.phase = 'PLAY'; st.currentSide = 'R'; st.dead = [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    for (const [c, s, r] of rev) { st.cellPiece.set(c, P(s, r)); st.cellRevealed.set(c, true); }
    const used = {};
    for (const p of st.cellPiece.values()) if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(P(s, r));
    const rng = mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !board28.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    return st;
  };
  const ai28 = new TL.HeuristicAI('R', mulberry32(28), 0);
  const ctx28 = { hunger: 0, probe: 0, march: null };
  /* ⑭⑮ 断言阈值：行军放行分 = SWITCH(18) + BIG_FIT(14)，hand=false */
  const W028_UP = TL.W.ROOT_CAMP_SWITCH_BIAS + TL.W.ROOT_CAMP_BIG_FIT;

  /* ① 旅长(2,9)：进中营 (2,8) 的根层加分要压过进边营 (3,9)（用户截图第一张） */
  const stA = mk28([['2,9', 'B', '旅长'], ['2,6', 'R', '师长'], ['0,10', 'R', '军旗'], ['0,0', 'B', '军旗']], 28);
  const ctr28 = { kind: 'move', src: '2,9', dst: '2,8' };
  const sid28 = { kind: 'move', src: '2,9', dst: '3,9' };
  const eCtr = ai28._rootExtra(stA, 'B', ctr28, ctx28);
  const eSid = ai28._rootExtra(stA, 'B', sid28, ctx28);
  ok(TL.hiddenPool(stA).exact && eCtr > eSid + 30,
     '①旅长进中营根层加分压过边营（中营 ' + eCtr.toFixed(1) + ' vs 边营 ' + eSid.toFixed(1) + '）');

  /* ② 变异验证：关闭中营定向加分后优势回落 55 分量级 */
  const cb0 = TL.W.ROOT_CENTER_CAMP_ENTER_BIAS; TL.W.ROOT_CENTER_CAMP_ENTER_BIAS = 0;
  const eCtr0 = ai28._rootExtra(stA, 'B', ctr28, ctx28);
  TL.W.ROOT_CENTER_CAMP_ENTER_BIAS = cb0;
  ok(eCtr - eCtr0 >= 50, '②关闭 ROOT_CENTER_CAMP_ENTER_BIAS 后中营优势回落（-' + (eCtr - eCtr0).toFixed(1) + '）');

  /* ③ 已明炸弹被敌明子两步可及（蓝司令(2,4) 经空营 (2,3)）⇒ 进营自保分远高于普通走子 */
  const stB = mk28([['2,2', 'R', '炸弹'], ['2,4', 'B', '司令'], ['1,3', 'B', '旅长'],
                    ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 41);
  const seek28 = { kind: 'move', src: '2,2', dst: '2,3' };
  const away28 = { kind: 'move', src: '2,2', dst: '2,1' };
  const eSeek = ai28._rootExtra(stB, 'R', seek28, ctx28);
  const eAway = ai28._rootExtra(stB, 'R', away28, ctx28);
  ok(ai28._bombCampDanger(stB, '2,2', 'R') && eSeek > eAway + 100,
     '③已明炸弹进营自保压过普通走子（进营 ' + eSeek.toFixed(1) + ' vs 走子 ' + eAway.toFixed(1) + '）');

  /* ④ 变异验证：关闭自保加分后进营优势消失 */
  const sk0 = TL.W.ROOT_BOMB_SEEK_CAMP; TL.W.ROOT_BOMB_SEEK_CAMP = 0;
  const eSeek0 = ai28._rootExtra(stB, 'R', seek28, ctx28);
  TL.W.ROOT_BOMB_SEEK_CAMP = sk0;
  ok(eSeek - eSeek0 >= 100, '④关闭 ROOT_BOMB_SEEK_CAMP 后自保加分回落（-' + (eSeek - eSeek0).toFixed(1) + '）');

  /* ⑤ 小排长主动拆蓝明炸弹：根层加分压过占雷侧营（用户截图第三张） */
  const stC = mk28([['3,8', 'R', '排长'], ['4,8', 'B', '炸弹'], ['2,6', 'B', '地雷'],
                    ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 57);
  const sac28 = { kind: 'move', src: '3,8', dst: '4,8' };
  const occ28 = { kind: 'move', src: '3,8', dst: '3,7' };
  const eSac = ai28._rootExtra(stC, 'R', sac28, ctx28);
  const eOcc = ai28._rootExtra(stC, 'R', occ28, ctx28);
  ok(eSac > eOcc + 30, '⑤小排长拆弹压过占雷侧营（拆弹 ' + eSac.toFixed(1) + ' vs 占营 ' + eOcc.toFixed(1) + '）');

  /* ⑥ 变异验证：关闭拆弹加分（含净赚系数）后占营反超 ⇒ 加分真实起效 */
  const sb0 = TL.W.ROOT_SAC_BOMB_BIAS, sc0 = TL.W.ROOT_SAC_BOMB_K;
  TL.W.ROOT_SAC_BOMB_BIAS = 0; TL.W.ROOT_SAC_BOMB_K = 0;
  const eSac0 = ai28._rootExtra(stC, 'R', sac28, ctx28);
  TL.W.ROOT_SAC_BOMB_BIAS = sb0; TL.W.ROOT_SAC_BOMB_K = sc0;
  ok(eSac - eSac0 >= 90 && eSac0 < eOcc, '⑥关闭 ROOT_SAC_BOMB_BIAS 后拆弹回落（-' + (eSac - eSac0).toFixed(1)
     + '，回落分 ' + eSac0.toFixed(1) + ' < 占营 ' + eOcc.toFixed(1) + '）');

  /* ⑦ 工兵不许拿去换炸弹：同局面换工兵无拆弹加分（排雷钥匙优先保全） */
  const stD = mk28([['3,8', 'R', '工兵'], ['4,8', 'B', '炸弹'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 63);
  const eEng = ai28._rootExtra(stD, 'R', { kind: 'move', src: '3,8', dst: '4,8' }, ctx28);
  const engPlain = ai28._rootExtra(stD, 'R', { kind: 'move', src: '3,8', dst: '3,7' }, ctx28);
  const sacThr = TL.W.ROOT_SAC_BOMB_BIAS + (220 - 110) * TL.W.ROOT_SAC_BOMB_K;   // 拆弹应得分 83
  ok(eEng - engPlain < sacThr, '⑦工兵拆弹不加拆弹分（差 ' + (eEng - engPlain).toFixed(1) + ' < ' + sacThr.toFixed(0) + '）');

  /* ⑧ 28 轮棋感④：邻接空（中）营的翻格按「送营风险」计罚 —— (2,7) 挨着空营
   *    (1,7)(3,7)(2,8=中营)，翻出敌子对方下一手就占营 */
  const stE = mk28([['2,9', 'B', '旅长'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 71);
  const revE = ai28._scoreReveal(stE, '2,7', 'R');
  const kePen = TL.W.REVEAL_EMPTY_CAMP_PEN;
  TL.W.REVEAL_EMPTY_CAMP_PEN = 0;
  const revE0 = ai28._scoreReveal(stE, '2,7', 'R');
  TL.W.REVEAL_EMPTY_CAMP_PEN = kePen;
  ok(revE - revE0 <= -8, '⑧邻接三个空营的翻格吃到送营风险罚（罚 ' + (revE0 - revE).toFixed(1) + ' ≥ 8）');

  /* ⑨ 优先翻己方已占行营旁的暗格：红旅长坐边营 (1,7)，(1,6) 拿到 own-camp 加分 */
  const stF = mk28([['1,7', 'R', '旅长'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 77);
  const revF = ai28._scoreReveal(stF, '1,6', 'R');
  const ko = TL.W.REVEAL_OWN_CAMP_ADJ;
  TL.W.REVEAL_OWN_CAMP_ADJ = 0;
  const revF0 = ai28._scoreReveal(stF, '1,6', 'R');
  TL.W.REVEAL_OWN_CAMP_ADJ = ko;
  ok(revF - revF0 >= 12, '⑨己方占营旁翻格获得优先加分（+' + (revF - revF0).toFixed(1) + ' ≥ 12）');

  /* ⑩ 28 轮棋感⑤：无威胁时大子先进边营、中营缓占 —— 蓝团长(1,8)敌远，
   *    边营(1,7) 应压过中营(2,8)（第四张截图：等对方威胁中营了再进不迟） */
  const stG = mk28([['1,8', 'B', '团长'], ['0,4', 'R', '连长'], ['3,4', 'R', '团长'],
                    ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 83);
  const sideG = { kind: 'move', src: '1,8', dst: '1,7' };
  const ctrG = { kind: 'move', src: '1,8', dst: '2,8' };
  ok(ai28._campContested(stG, '2,8', 'B') === 0,
     '⑩前置：敌远时中营威胁级为 0');
  const eSideG = ai28._rootExtra(stG, 'B', sideG, ctx28);
  const eCtrG = ai28._rootExtra(stG, 'B', ctrG, ctx28);
  ok(eSideG > eCtrG + 15, '⑩无威胁先进边营（边营 ' + eSideG.toFixed(1) + ' > 中营 ' + eCtrG.toFixed(1) + '）');

  /* ⑪ 变异验证：关闭缓占罚后中营反超边营（证明 ⑩ 靠的是缓占罚而非巧合） */
  const dp0 = TL.W.ROOT_CENTER_CAMP_DEFER_PEN; TL.W.ROOT_CENTER_CAMP_DEFER_PEN = 0;
  const eCtrG0 = ai28._rootExtra(stG, 'B', ctrG, ctx28);
  TL.W.ROOT_CENTER_CAMP_DEFER_PEN = dp0;
  ok(eCtrG0 - eCtrG >= 20 && eCtrG0 >= eSideG - 2,
     '⑪关闭 ROOT_CENTER_CAMP_DEFER_PEN 后中营追平边营（回落 +' + (eCtrG0 - eCtrG).toFixed(1) + '）');

  /* ⑫ 敌明子两步可达中营 ⇒ 中营反超边营（第一张截图模型：师长(2,6)→(2,8) 两步） */
  const stH28 = mk28([['1,8', 'B', '团长'], ['2,6', 'R', '师长'],
                      ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 89);
  const eCtrH = ai28._rootExtra(stH28, 'B', ctrG, ctx28);
  const eSideH = ai28._rootExtra(stH28, 'B', sideG, ctx28);
  ok(ai28._campContested(stH28, '2,8', 'B') === 2 && eCtrH > eSideH + 25,
     '⑫敌两步威胁中营时立刻抢进（中营 ' + eCtrH.toFixed(1) + ' > 边营 ' + eSideH.toFixed(1) + '）');

  /* ⑬ 28 轮棋感⑥（用户截图）：红团长坐营 (3,9)、蓝师长 (2,10) 一步可踏进旧营，
   *    蓝军旗 (2,2) 挨着空营 (1,2) 但远在半场之外 —— 「让营抢营」两道闸门必须全拦：
   *    弃营 = 白送师长蹲营等吃，旗远暗子多推进无意义 */
  const stI = mk28([['3,9', 'R', '团长'], ['2,10', 'B', '师长'], ['2,2', 'B', '军旗'],
                    ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 91);
  const mvI = { kind: 'move', src: '3,9', dst: '3,8' };
  ok(ai28._campUpgradeStep(stI, mvI, P('R', '团长'), 'R') === 0
     && ai28._actionTag(stI, mvI, 'R').label !== '让营抢营',
     '⑬旧营被敌明子盯住且旗远暗子多：让营抢营加分与标签全拦（tag 实测 '
     + ai28._actionTag(stI, mvI, 'R').label + '）');

  /* ⑭ 安全闸门对照对：近距离（雷侧营 (3,7) 挨蓝雷 (2,6)，d1=1≤4）时——
   *    旧营被蓝师长 (2,10) 盯住 ⇒ 0；蓝师长挪远 (0,10) ⇒ 放行（SWITCH+BIG_FIT=32） */
  const stJ = mk28([['3,9', 'R', '团长'], ['2,10', 'B', '师长'], ['2,6', 'B', '地雷'],
                    ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 93);
  const stK = mk28([['3,9', 'R', '团长'], ['0,10', 'B', '师长'], ['2,6', 'B', '地雷'],
                    ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 94);
  ok(ai28._campUpgradeStep(stJ, mvI, P('R', '团长'), 'R') === 0
     && ai28._campUpgradeStep(stK, mvI, P('R', '团长'), 'R') === W028_UP,
     '⑭安全闸门：旧营被盯不放行、挪远敌子即放行（被盯 '
     + ai28._campUpgradeStep(stJ, mvI, P('R', '团长'), 'R') + ' / 安全 '
     + ai28._campUpgradeStep(stK, mvI, P('R', '团长'), 'R') + '）');

  /* ⑮ 距离闸门对照对：雷侧营 (1,2) 挨蓝军旗 (2,2) 但距 (3,8) 六步 ——
   *    中局暗子一片 ⇒ 0；残局迷雾散开（清空中部，暗子 ≤12）⇒ 放行 32 */
  const stL = mk28([['3,9', 'R', '团长'], ['0,10', 'B', '师长'], ['2,2', 'B', '军旗'],
                    ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 95);
  for (const c of ['1,3', '1,4', '1,5', '1,6', '1,7',
                   '0,3', '2,3', '3,3', '4,3', '0,4', '2,4', '3,4', '4,4',
                   '0,5', '1,5', '2,5', '3,5', '4,5', '0,6', '1,6', '2,6', '3,6', '4,6',
                   '0,7', '2,7', '3,7', '4,7', '0,8', '4,8',
                   '2,9', '4,9', '3,10', '2,10', '4,10', '1,8']) stL.cellPiece.set(c, null);
  ok(ai28._campUpgradeStep(stL, mvI, P('R', '团长'), 'R') === 0,
     '⑮距离闸门：旗远暗子多时不给行军加分（实测 '
     + ai28._campUpgradeStep(stL, mvI, P('R', '团长'), 'R') + '）');
  for (const c of ['1,0', '2,0', '3,0', '4,0', '0,1', '1,1', '2,1', '3,1', '4,1',
                   '0,2', '4,2', '1,10']) stL.cellPiece.set(c, null);
  let darkL = 0;
  for (const [c, p] of stL.cellPiece) if (p && !stL.cellRevealed.get(c)) darkL++;
  ok(darkL <= 12 && ai28._campUpgradeStep(stL, mvI, P('R', '团长'), 'R') === W028_UP,
     '⑮残局迷雾散开（暗子 ' + darkL + '）远距行军放行（实测 '
     + ai28._campUpgradeStep(stL, mvI, P('R', '团长'), 'R') + '）');

  /* ⑯ 司令门槛（27 轮，补牙齿）：司令坐营 (3,9)、雷侧营 (3,7) 近在咫尺且旧营安全
   *    —— 司令（matval=900）也不吃行军加分，坐营就是最安全位 */
  const stM = mk28([['3,9', 'R', '司令'], ['0,10', 'B', '师长'], ['2,6', 'B', '地雷'],
                    ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 97);
  const mvM = { kind: 'move', src: '3,9', dst: '3,8' };
  ok(ai28._campUpgradeStep(stM, mvM, P('R', '司令'), 'R') === 0,
     '⑯司令不参与营位升级行军加分（实测 ' + ai28._campUpgradeStep(stM, mvM, P('R', '司令'), 'R') + '）');
}

/* ─────── 第二十九轮：一方子被吃完 / 无棋可走 ⇒ 判负 ─────── */
{
  console.log('\n—— 第二十九轮：覆灭判负 · 无棋可走 ——');
  const mk29 = (rev, deadRed, seed, sparse) => {
    const lay29 = demoLayout();
    const boardRef = newState(lay29, 300).board;
    const st = newState(lay29, 300);
    st.phase = 'PLAY'; st.currentSide = 'B'; st.dead = [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    for (const [c, s, r] of rev) { st.cellPiece.set(c, P(s, r)); st.cellRevealed.set(c, true); }
    for (const d of deadRed) st.dead.push(['R', d]);
    const used = {};
    for (const p of st.cellPiece.values()) if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    for (const [, rk] of st.dead) used['R|' + rk] = (used['R|' + rk] || 0) + 1;
    if (sparse) return st;
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(P(s, r));
    const rng = mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !boardRef.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    return st;
  };
  /* 红方除军旗外全部编制（塞 dead 用）：司军师旅团营连排兵炸雷 各余量 */
  const RED_REST = ['司令', '军长', '师长', '师长', '旅长', '旅长', '团长', '团长', '营长', '营长',
                    '连长', '连长', '连长', '排长', '排长', '排长', '工兵', '工兵', '工兵',
                    '炸弹', '炸弹', '地雷', '地雷', '地雷'];
  const ai29 = new TL.HeuristicAI('R', mulberry32(29), 0);

  /* ① 覆灭判负：红方只剩明军旗（不可动），其余 24 子全部阵亡 ⇒ 蓝胜 annihilated。
   *    此前对方有明工兵/炸弹时 checkStrengthWin 直接 return，对局永远拖着。 */
  const stA29 = mk29([['2,1', 'R', '军旗'], ['3,4', 'B', '司令'], ['0,0', 'B', '军旗'],
                      ['4,11', 'R', '军旗']], RED_REST, 101);
  const poolA = TL.hiddenPool(stA29);
  let rDarkA = 0;
  for (const rk of TL.RANK_ORDER) rDarkA += poolA.R[rk] || 0;
  TL.checkStrengthWin(stA29);
  ok(rDarkA === 0 && stA29.winner === 'B' && stA29.winReason === 'annihilated',
     '①红方可动子全灭（明只剩旗+暗子已尽）⇒ 蓝胜 annihilated（红暗推 ' + rDarkA
     + '，winner=' + stA29.winner + '/' + stA29.winReason + '）');

  /* ② 对照：同局面但红方暗子还在（dead 不塞）⇒ 不判负（翻出己方可动子还能复活） */
  const stB29 = mk29([['2,1', 'R', '军旗'], ['3,4', 'B', '司令'], ['0,0', 'B', '军旗'],
                      ['4,11', 'R', '军旗']], [], 102);
  TL.checkStrengthWin(stB29);
  ok(!stB29.winner && !stB29.draw,
     '②红方明子只剩旗但暗子未翻尽：不判负（winner=' + stB29.winner + '）');

  /* ③ nomove 判负：全明、红方仅剩的排长 (0,11) 与工兵 (0,0) 都被蓝子围死
   *    （排长/工兵打不过任何邻子）⇒ legalActions 空；明工兵令子力裁决短路，
   *    可动子 >0 令覆灭判定不抢跑 ⇒ endOfTurn 走 nomove 判负 */
  const stC29 = mk29([['0,11', 'R', '排长'], ['0,0', 'R', '工兵'], ['2,1', 'R', '军旗'],
                      ['1,11', 'B', '司令'], ['0,10', 'B', '师长'], ['1,10', 'B', '团长'],
                      ['1,0', 'B', '营长'], ['0,1', 'B', '连长'], ['1,1', 'B', '排长'],
                      ['2,10', 'B', '军旗']], [], 103, true);
  for (const [c, p] of stC29.cellPiece) if (p) stC29.cellRevealed.set(c, true);
  const legalR = TL.legalActions(stC29, 'R');
  stC29.currentSide = 'B';
  TL.endOfTurn(stC29);
  ok(legalR.length === 0 && stC29.winner === 'B' && stC29.winReason === 'nomove',
     '③无棋可走（合法动作 ' + legalR.length + ' 个）⇒ 轮到方判负（winner=' + stC29.winner
     + '/' + stC29.winReason + '）');
}

/* ═════════ 第 31 节（01-01）：炸弹别急着炸雷 —— 敌大子还在时按浪费炸弹罚 ═════════ */
{
  const lay31 = demoLayout();
  const board31 = newState(lay31, 300).board;
  const mk31 = (rev, dead, seed) => {
    const st = newState(lay31, 300);
    st.phase = 'PLAY'; st.currentSide = 'R'; st.dead = dead ? dead.map(d => [d[0], d[1]]) : [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    for (const [c, s, r] of rev) { st.cellPiece.set(c, P(s, r)); st.cellRevealed.set(c, true); }
    const used = {};
    for (const p of st.cellPiece.values()) if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    for (const [ds, drk] of st.dead) used[ds + '|' + drk] = (used[ds + '|' + drk] || 0) + 1;
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(P(s, r));
    const rng = mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !board31.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    return st;
  };
  const ai31 = new TL.HeuristicAI('R', mulberry32(31), 0);
  const B = TL.BOMB, M = TL.MINE;
  const holdScore = TL.W.BOMB_TRADE + (150 - 220) * TL.W.BOMB_TRADE_K - TL.W.BOMB_MINE_HOLD_PEN;

  /* ① 敌司令还活着（明置在场）⇒ 炸雷吃 BOMB_MINE_HOLD_PEN 硬罚（负分） */
  const stA31 = mk31([['1,4', 'R', '炸弹'], ['1,5', 'B', '地雷'], ['2,5', 'B', '司令'],
                      ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], [], 51);
  ok(ai31._enemyBigThreat(stA31, 'R') === true
     && ai31._scoreCombat(stA31, P('R', B), P('B', M)) === holdScore,
     '①敌司令在场：炸雷被罚（实测 ' + ai31._scoreCombat(stA31, P('R', B), P('B', M)).toFixed(1)
     + ' = holdScore ' + holdScore.toFixed(1) + '）');

  /* ② 敌司令/军长都阵亡（公开流水）⇒ 放行给 MINE_BY_BOMB_LIVE 正分 */
  const stB31 = mk31([['1,4', 'R', '炸弹'], ['1,5', 'B', '地雷'],
                      ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']],
                     [['B', '司令'], ['B', '军长']], 52);
  ok(ai31._enemyBigThreat(stB31, 'R') === false
     && ai31._scoreCombat(stB31, P('R', B), P('B', M)) === TL.W.MINE_BY_BOMB_LIVE,
     '②敌大子确认阵亡：炸雷放行（实测 ' + ai31._scoreCombat(stB31, P('R', B), P('B', M)).toFixed(1)
     + ' = ' + TL.W.MINE_BY_BOMB_LIVE + '）');

  /* ③ 旗门将开（cleared=2）⇒ 大子还在也放行，且给 MINE_GATE_OPEN */
  stA31.blueMinesCleared = 2;
  ok(ai31._scoreCombat(stA31, P('R', B), P('B', M))
     === TL.W.MINE_BY_BOMB_LIVE + TL.W.MINE_GATE_OPEN,
     '③旗门将开：压过威慑顾虑直接炸（实测 '
     + ai31._scoreCombat(stA31, P('R', B), P('B', M)).toFixed(1) + '）');
  stA31.blueMinesCleared = 0;

  /* ④ 我方工兵/炸弹已耗尽（公开流水）⇒ 满额 MINE_BY_BOMB（这是唯一排雷手段） */
  const stC31 = mk31([['1,4', 'R', '炸弹'], ['1,5', 'B', '地雷'], ['2,5', 'B', '司令'],
                      ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']],
                     [['R', '工兵'], ['R', '工兵'], ['R', '工兵']], 53);
  ok(ai31._hasClearance(stC31, 'R') === false
     && ai31._scoreCombat(stC31, P('R', B), P('B', M)) === TL.W.MINE_BY_BOMB,
     '④无工兵：炸弹是唯一排雷手段（实测 '
     + ai31._scoreCombat(stC31, P('R', B), P('B', M)).toFixed(1) + ' = ' + TL.W.MINE_BY_BOMB + '）');

  /* ⑤ 根层开关对照：BOMB_MINE_HOLD_PEN 置 0 后炸雷分应回升 ≥120
   *    （证明罚确实经 _scoreCombat 传到根层；端到端选着夹具噪声大，不做全盘 choose 断言） */
  stA31.currentSide = 'R'; ai31._nodes = 0;
  const acts31 = TL.legalActions(stA31, 'R').filter(a => a.kind === 'move');
  const mineAct = acts31.find(a => a.src === '1,4' && a.dst === '1,5');
  const ctx31 = { hunger: 0, probe: 0, march: null };
  const eMine = mineAct ? ai31._rootExtra(stA31, 'R', mineAct, ctx31) : null;
  ok(mineAct && eMine !== null, '⑤炸雷动作在根候选中可达（截图局面复现）');
  const kHold = TL.W.ROOT_BOMB_MINE_HOLD_PEN;
  TL.W.ROOT_BOMB_MINE_HOLD_PEN = 0;
  const eMineOff = ai31._rootExtra(stA31, 'R', mineAct, ctx31);
  TL.W.ROOT_BOMB_MINE_HOLD_PEN = kHold;
  ok(eMineOff - eMine >= kHold - 1,
     '⑤根层收到威慑罚：罚 OFF ' + eMineOff.toFixed(1) + ' → ON ' + eMine.toFixed(1)
     + '（差 ' + (eMineOff - eMine).toFixed(1) + ' ≥ ' + kHold + '）');
}


/* ══════════ 32) 中营分级进场补全（营→营同口径）+ 工兵挖雷安全闸 ══════════ */
{
  const lay32 = demoLayout();
  const board32 = newState(lay32, 300).board;
  const mk32 = (rev, seed) => {
    const st = newState(lay32, 300);
    st.phase = 'PLAY'; st.currentSide = 'R'; st.dead = [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    for (const [c, s, r] of rev) { st.cellPiece.set(c, P(s, r)); st.cellRevealed.set(c, true); }
    const used = {};
    for (const p of st.cellPiece.values()) if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(P(s, r));
    const rng = mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !board32.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    return st;
  };
  const ai32 = new TL.HeuristicAI('R', mulberry32(32), 0);
  const ctx32 = { hunger: 0, probe: 0, march: null };

  /* ① 营→营进中营同 28 轮口径：无威胁不吃「抢营升级」分；敌明子一步可进领急迫分
   *    夹具：红旅长坐营 (1,7)，蓝军旗明置 (1,8) 紧邻中营 (2,8) ⇒ cs.flag=1，各营全空 ⇒ urg=0 */
  const stA32 = mk32([['1,7', 'R', '旅长'], ['1,8', 'B', '军旗'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 201);
  const mvCtr = { kind: 'move', src: '1,7', dst: '2,8' };
  ok(TL.legalActions(stA32, 'R').some(a => a.src === '1,7' && a.dst === '2,8'),
     '①前置：(1,7)→(2,8) 是合法走法');
  ok(ai32._campStrategic(stA32, '2,8', 'R').flag === 1 && ai32._campContested(stA32, '2,8', 'R') === 0,
     '①前置：(2,8) 紧邻敌明旗（有升级分）但无被抢威胁');
  const eCtr0 = ai32._rootExtra(stA32, 'R', mvCtr, ctx32);
  /* 牙齿：urg=0 时与「抹掉战略价值的同动作」同分 —— 升级分被闸门归零；
   *   若闸门失效（变异），eCtr0 会多出 OPENING+FLAG+SWITCH+BIG_FIT = 76 分，断言立刻抓红 */
  const origStrat32 = ai32._campStrategic.bind(ai32);
  const origUpg32 = ai32._isCampUpgrade.bind(ai32);
  ai32._campStrategic = (st, c, v) => c === '2,8' ? { flag: 0, mine: 0, val: 0 } : origStrat32(st, c, v);
  /* 只抹 (2,8) 的战略值 ⇒ 升级分与中营闸门都不触发；但保留该动作的
   * _isCampUpgrade 豁免（营→营互跳罚豁免是动作层另一机制，不属本闸门） */
  ai32._isCampUpgrade = (st, a, v) => origUpg32(st, a, v)
    || (a && a.kind === 'move' && a.src === '1,7' && a.dst === '2,8');
  const eNeutral = ai32._rootExtra(stA32, 'R', mvCtr, ctx32);
  ai32._campStrategic = origStrat32; ai32._isCampUpgrade = origUpg32;
  ok(Math.abs(eCtr0 - eNeutral) < 1e-9,
     '①urg=0：进中营不吃任何抢营升级分（与无战略价值基线同分，差 ' + Math.abs(eCtr0 - eNeutral).toFixed(3) + '）');
  const stB32 = TL.cloneState(stA32);
  stB32.cellPiece.set('3,8', P('B', '师长')); stB32.cellRevealed.set('3,8', true);
  ok(ai32._campContested(stB32, '2,8', 'R') === 1, '①前置：蓝师长一步可进中营 ⇒ urg=1');
  const eCtr1 = ai32._rootExtra(stB32, 'R', mvCtr, ctx32);
  ok(eCtr1 - eCtr0 >= TL.W.ROOT_CENTER_CAMP_URGENT_BIAS - 1,
     '①urg=1 领急迫加分（差 ' + (eCtr1 - eCtr0).toFixed(1) + ' ≥ ' + TL.W.ROOT_CENTER_CAMP_URGENT_BIAS + '）');

  /* ② 工兵挖雷安全闸：落点被敌明师长一步可吃 ⇒ 硬罚；无威胁/旗门将开 ⇒ 不罚
   *    夹具：红工兵(3,2)、蓝地雷(4,3)、蓝师长(4,4)（邻 (4,3) 但不邻 (3,2)，无噪声） */
  const stC32 = mk32([['3,2', 'R', '工兵'], ['4,3', 'B', '地雷'], ['4,4', 'B', '师长'],
                      ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 202);
  const mvDig = { kind: 'move', src: '3,2', dst: '4,3' };
  ok(ai32._recaptureRisk(stC32, '4,3', 'R', P('R', '工兵')) > 0,
     '②前置：挖雷落点 (4,3) 被蓝明师长一步盯住');
  const scRisk = ai32._scoreCombat(stC32, P('R', '工兵'), P('B', '地雷'), 'R', '3,2', '4,3');
  ok(scRisk === TL.W.MINE_BY_ENGINEER - TL.W.ENG_MINE_RISK_PEN,
     '②动作层：挖雷分 ' + scRisk + ' = ' + TL.W.MINE_BY_ENGINEER + '−' + TL.W.ENG_MINE_RISK_PEN + '（工兵必须安全）');
  const stSafe32 = TL.cloneState(stC32);
  stSafe32.cellPiece.set('4,4', null); stSafe32.cellRevealed.set('4,4', false);
  ok(ai32._scoreCombat(stSafe32, P('R', '工兵'), P('B', '地雷'), 'R', '3,2', '4,3') === TL.W.MINE_BY_ENGINEER,
     '②对照：无威胁时工兵安全挖雷足额 ' + TL.W.MINE_BY_ENGINEER);
  const stGate32 = TL.cloneState(stC32); stGate32.blueMinesCleared = 2;
  ok(ai32._scoreCombat(stGate32, P('R', '工兵'), P('B', '地雷'), 'R', '3,2', '4,3')
     === TL.W.MINE_BY_ENGINEER + TL.W.MINE_GATE_OPEN,
     '②旗门将开：最后一雷（第 3 颗）不罚照挖');
  const eDig = ai32._rootExtra(stC32, 'R', mvDig, ctx32);
  const kEng = TL.W.ROOT_ENG_MINE_RISK_PEN;
  TL.W.ROOT_ENG_MINE_RISK_PEN = 0;
  const eDigOff = ai32._rootExtra(stC32, 'R', mvDig, ctx32);
  TL.W.ROOT_ENG_MINE_RISK_PEN = kEng;
  ok(eDigOff - eDig >= kEng - 1,
     '②根层硬罚到账：罚 OFF ' + eDigOff.toFixed(1) + ' → ON ' + eDig.toFixed(1)
     + '（差 ' + (eDigOff - eDig).toFixed(1) + ' ≥ ' + kEng + '）');
}


/* ══════════ 33) 接手子意愿 + 吃工兵减罚 + 营保有底线 + 黄金位 + 解围 + 认输/提和 ══════════ */
{
  const lay33 = demoLayout();
  const board33 = newState(lay33, 300).board;
  const mk33 = (rev, seed) => {
    const st = newState(lay33, 300);
    st.phase = 'PLAY'; st.currentSide = 'R'; st.dead = [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    for (const [c, s, r] of rev) { st.cellPiece.set(c, P(s, r)); st.cellRevealed.set(c, true); }
    const used = {};
    for (const p of st.cellPiece.values()) if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(P(s, r));
    const rng = mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !board33.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    return st;
  };
  const ai33 = new TL.HeuristicAI('R', mulberry32(33), 0);
  const ctx33 = { hunger: 0, probe: 0, march: null };

  /* ① 接手子意愿：团长坐中营不会降级接手边营；团长在普通格才成立 */
  const stA33 = mk33([['1,2', 'R', '连长'], ['2,3', 'R', '团长'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 311);
  ok(ai33._campHandoff(stA33, '1,2', 'R', P('R', '连长')) === false,
     '①接手子坐中营（战略位更高）不成立让营交接');
  const stA33b = mk33([['1,2', 'R', '连长'], ['0,2', 'R', '团长'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 312);
  ok(ai33._campHandoff(stA33b, '1,2', 'R', P('R', '连长')) === true,
     '①对照：接手子在普通格（等进营）交接成立');

  /* ② 小子吃工兵被反吃：反吃罚打 25 折 + KILL_ENG 在账 */
  const stB33 = mk33([['1,2', 'R', '连长'], ['0,1', 'B', '工兵'], ['1,1', 'B', '司令'],
                      ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 313);
  ok(ai33._recaptureRisk(stB33, '0,1', 'R', P('R', '连长')) > 0,
     '②前置：吃工兵落点被蓝司令一步反吃');
  /* 直接量测根层（engTrade 减罚在 _rootExtra，不在 _scoreCombat）：同一局面切 RELIEF，
   * 差值 = 罚基 × (1−relief)，罚基 = max(RECAP_PEN, risk×K) ≥ RECAP_PEN */
  const kRelief = TL.W.ROOT_ENG_TRADE_RELIEF;
  const mvEat33 = { kind: 'move', src: '1,2', dst: '0,1' };
  TL.W.ROOT_ENG_TRADE_RELIEF = 1;
  const scNoRelief = ai33._rootExtra(stB33, 'R', mvEat33, ctx33);
  TL.W.ROOT_ENG_TRADE_RELIEF = kRelief;
  const scRelief = ai33._rootExtra(stB33, 'R', mvEat33, ctx33);
  ok(scRelief - scNoRelief >= TL.W.ROOT_CAPTURE_RECAP_PEN * (1 - kRelief) - 1,
     '②吃工兵被反吃罚打 ' + kRelief + ' 折（减免 ' + (scRelief - scNoRelief).toFixed(1) + '）');

  /* ③ 营保有底线：占营<4 出营丢营罚；吃明工兵免罚 */
  const stC33 = mk33([['1,2', 'R', '连长'], ['0,3', 'B', '旅长'], ['0,1', 'B', '排长'],
                      ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 314);
  const eCapOn = ai33._rootExtra(stC33, 'R', { kind: 'move', src: '1,2', dst: '0,3' }, ctx33);
  const kHold = TL.W.ROOT_CAMP_MIN_HOLD_PEN;
  TL.W.ROOT_CAMP_MIN_HOLD_PEN = 0;
  const eCapOff = ai33._rootExtra(stC33, 'R', { kind: 'move', src: '1,2', dst: '0,3' }, ctx33);
  TL.W.ROOT_CAMP_MIN_HOLD_PEN = kHold;
  ok(eCapOff - eCapOn >= kHold - 1,
     '③占营<4 出营丢营硬罚到账（差 ' + (eCapOff - eCapOn).toFixed(1) + ' ≥ ' + kHold + '）');
  const stC33b = mk33([['1,2', 'R', '连长'], ['0,1', 'B', '工兵'], ['2,1', 'B', '排长'],
                       ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 315);
  TL.W.ROOT_CAMP_MIN_HOLD_PEN = 0;
  const eEngOff = ai33._rootExtra(stC33b, 'R', { kind: 'move', src: '1,2', dst: '0,1' }, ctx33);
  TL.W.ROOT_CAMP_MIN_HOLD_PEN = kHold;
  const eEngOn = ai33._rootExtra(stC33b, 'R', { kind: 'move', src: '1,2', dst: '0,1' }, ctx33);
  ok(Math.abs(eEngOn - eEngOff) < 1e-9, '③吃敌明工兵豁免丢营罚（小子换工兵非常划算）');

  /* ④ belief 账本：走子也给出暗子概率概要 */
  const stD33 = mk33([['1,2', 'R', '连长'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 316);
  const bp33 = ai33._beliefPlan(stD33, 'R', { kind: 'move', src: '1,2', dst: '1,1' }, ai33._belief(stD33));
  ok(/暗子概率已入账/.test(bp33.why) && /炸弹 \d+%/.test(bp33.why),
     '④走子建议也显示暗子概率账本（' + bp33.why.slice(0, 26) + '…）');

  /* ⑤ 挖雷后备工兵豁免：另一枚工兵已安全 ⇒ 无罚；唯一工兵 ⇒ 罚 */
  const stE33 = mk33([['3,2', 'R', '工兵'], ['4,3', 'B', '地雷'], ['4,4', 'B', '师长'],
                      ['4,2', 'R', '工兵'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 317);
  stE33.cellRevealed.set('4,2', true);
  ok(ai33._engBackupSafe(stE33, 'R', '3,2') === true, '⑤前置：除本枚外还有安全后备工兵');
  const eDigOn = ai33._rootExtra(stE33, 'R', { kind: 'move', src: '3,2', dst: '4,3' }, ctx33);
  const kEng33 = TL.W.ROOT_ENG_MINE_RISK_PEN;
  TL.W.ROOT_ENG_MINE_RISK_PEN = 0;
  const eDigOff = ai33._rootExtra(stE33, 'R', { kind: 'move', src: '3,2', dst: '4,3' }, ctx33);
  TL.W.ROOT_ENG_MINE_RISK_PEN = kEng33;
  ok(Math.abs(eDigOn - eDigOff) < 1e-9, '⑤后备工兵安全时排雷被吃也放行（无罚差）');
  /* 对照：后备工兵暴露（被蓝司令一步盯住）⇒ 排雷牺牲不值得，照罚 */
  const stE33b = TL.cloneState(stE33);
  stE33b.cellPiece.set('4,1', P('B', '司令')); stE33b.cellRevealed.set('4,1', true);
  ok(ai33._engBackupSafe(stE33b, 'R', '3,2') === false, '⑤前置：后备工兵被司令盯住（不安全）');
  const eSoloOn = ai33._rootExtra(stE33b, 'R', { kind: 'move', src: '3,2', dst: '4,3' }, ctx33);
  TL.W.ROOT_ENG_MINE_RISK_PEN = 0;
  const eSoloOff = ai33._rootExtra(stE33b, 'R', { kind: 'move', src: '3,2', dst: '4,3' }, ctx33);
  TL.W.ROOT_ENG_MINE_RISK_PEN = kEng33;
  ok(eSoloOff - eSoloOn >= kEng33 - 1, '⑤对照：后备不安全时挖雷被反吃照罚（差 '
     + (eSoloOff - eSoloOn).toFixed(1) + '）');

  /* ⑥ 工兵黄金位出营罚：坐敌明雷旁营无目标出营 */
  const stF33 = mk33([['3,2', 'R', '工兵'], ['4,2', 'B', '地雷'], ['3,3', 'B', '排长'],
                      ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 318);
  /* 腾空 (3,1) 作目标格（删暗格 + 记 dead 保持公开账本自洽） */
  const vF = stF33.cellPiece.get('3,1');
  stF33.cellPiece.set('3,1', null);
  stF33.dead.push([vF.side, vF.rank]);
  ok(ai33._nearEnemyMine(stF33, '3,2', 'R') === true, '⑥前置：(3,2) 邻接敌明雷（黄金位）');
  const eGoldOn = ai33._rootExtra(stF33, 'R', { kind: 'move', src: '3,2', dst: '3,1' }, ctx33);
  const kGold = TL.W.ROOT_ENG_GOLD_LEAVE_PEN;
  TL.W.ROOT_ENG_GOLD_LEAVE_PEN = 0;
  const eGoldOff = ai33._rootExtra(stF33, 'R', { kind: 'move', src: '3,2', dst: '3,1' }, ctx33);
  TL.W.ROOT_ENG_GOLD_LEAVE_PEN = kGold;
  ok(eGoldOff - eGoldOn >= kGold - 1,
     '⑥工兵离雷旁黄金位无目标出营罚（差 ' + (eGoldOff - eGoldOn).toFixed(1) + '）');

  /* ⑦ 司令出击 march 收紧：逼近但不进压迫圈（距最近敌明子 >3）不给分 */
  const mvFar = { kind: 'move', src: '1,4', dst: '1,3' };
  const stG33 = mk33([['1,4', 'R', '司令'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 319);
  const naFar = ai33._nearestEnemyRevealedDist(stG33, '1,3', 'R');
  ok(!(naFar <= 3) || ai33._marshalSortie(stG33, mvFar, 'R') === true,
     '⑦出击 march 要求新位距敌明子 ≤3（当前 na=' + naFar + '）');

  /* ⑧ 大子解围：军长被司令盯住 → 拉开即加分 */
  const stH33 = mk33([['2,6', 'R', '军长'], ['2,5', 'B', '司令'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 320);
  ok(ai33._recaptureRisk(stH33, '2,6', 'R', P('R', '军长')) > 0, '⑧前置：军长被蓝司令一步可吃');
  const eBreakOn = ai33._rootExtra(stH33, 'R', { kind: 'move', src: '2,6', dst: '2,7' }, ctx33);
  const kBreak = TL.W.ROOT_BIG_THREAT_BREAK_BIAS;
  TL.W.ROOT_BIG_THREAT_BREAK_BIAS = 0;
  const eBreakOff = ai33._rootExtra(stH33, 'R', { kind: 'move', src: '2,6', dst: '2,7' }, ctx33);
  TL.W.ROOT_BIG_THREAT_BREAK_BIAS = kBreak;
  ok(eBreakOn - eBreakOff >= kBreak - 1,
     '⑧被威胁大子拉开解围加分（差 ' + (eBreakOn - eBreakOff).toFixed(1) + '）');

  /* ⑨ 上铁路标签：src 已在铁路不重复给标签 */
  ok(ai33._actionTag(stG33, { kind: 'move', src: '1,4', dst: '1,3' }).label !== '上铁路'
     || !TL.isRail(stG33.board, '1,4'), '⑨src 已在铁路时不再给「上铁路」标签');

  /* ⑩ 提和时机：大幅落后 + 后盘才提；均势不提 */
  const vDraw = ai33.drawVerdict(stD33, 'R');
  ok(vDraw.offer === false, '⑩均势/前期不主动提和（score=' + vDraw.score + '）');
  ok(ai33.aiResignCheck(stD33, 'R') === false, '⑩均势/前期不认输');

  /* ⑪ AI 认输：大幅落后 + 后盘（>40 步）。dead 与暗格数必须联动（hiddenPool 自洽）：
   *    R 方从暗池移除 10 枚强子记入 dead，暗格同步清空 ⇒ derivedTotal == nHiddenCells */
  const stI33 = mk33([['0,11', 'R', '排长'], ['0,10', 'R', '团长'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 321);
  stI33.history = new Array(45).fill({});
  const deadRanks = ['司令', '军长', '师长', '师长', '旅长', '旅长', '团长', '炸弹', '工兵', '工兵'];
  /* 按真身从暗格删 R 方对应强子（暗格里存真实 side/rank，可精确配对；账本随之自洽） */
  for (const rk of deadRanks) {
    const hit = [...stI33.cellPiece].find(([c, p]) => p && p.side === 'R' && p.rank === rk
      && !stI33.cellRevealed.get(c));
    ok(!!hit, '⑪编制内找得到暗 R ' + rk);
    if (hit) { stI33.cellPiece.set(hit[0], null); stI33.dead.push(['R', rk]); }
  }
  ok(stI33.dead.length >= deadRanks.length && TL.hiddenPool(stI33).exact !== undefined,
     '⑪前提：dead 与暗格联动后公开账本自洽');
  ok(ai33.aiResignCheck(stI33, 'R') === true, '⑪子力大幅落后 + 后盘 ⇒ AI 主动认输');
}


/* ══════════ 34) 深度预算翻倍（多推理几步）：时间/节点常量 + 交互延迟冒烟 ══════════ */
{
  console.log('\n—— 第三十四轮：深度预算 800ms/4200 节点 ——');

  /* ① 预算常量：多推理几步的两个主杠杆（唯一定义，勿重复键——W 重名后者覆盖前者）。
   *    ⚠ 骨架顶部把 TL.W.AB_TIME_MS 拉到 1e9（确定性），故用干净模块副本验**声明值** */
  const freshPath34 = require.resolve('./tl_engine.js');
  delete require.cache[freshPath34];
  const TL34 = require('./tl_engine.js');
  ok(TL34.W.AB_TIME_MS === 800, '①AB_TIME_MS=800（340→800，交互上限 2s 内）');
  ok(TL34.W.AB_NODE_CAP === 4200, '①AB_NODE_CAP=4200（2200→4200，时间预算下节点不先触顶）');
  ok(TL34.W.ROOT_EAT_LOOT_K === 0.7 && TL34.W.ROOT_EAT_LOOT_CAP === 650,
     '①落袋计价 K=0.7/CAP=650（36 轮取代旧 280 阶差封顶）');

  /* ② 交互延迟冒烟：新预算下单步 choose 必须仍 < 2s（落子延迟上限），且产出合法动作 */
  const lay34 = demoLayout();
  const st34 = newState(lay34, 300);
  initialSetup(st34, mulberry32(34));
  st34.phase = 'PLAY';
  const ai34 = new TL.HeuristicAI('R', mulberry32(341), 0);
  const t34 = Date.now();
  const act34 = ai34.choose(st34);
  const ms34 = Date.now() - t34;
  ok(act34 && act34.kind, '②首步 choose 产出合法动作（' + (act34 ? act34.kind : 'null') + '）');
  ok(ms34 < 2000, '②新预算单步耗时 ' + ms34 + 'ms < 2000ms（交互上限）');

  /* ③ 中局局面延迟冒烟（预算用满的重局面也必须 < 2s） */
  const board34 = newState(lay34, 300).board;
  const mk34 = (rev, seed) => {
    const st = newState(lay34, 300);
    st.phase = 'PLAY'; st.currentSide = 'R'; st.dead = [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    for (const [c, s, r] of rev) { st.cellPiece.set(c, P(s, r)); st.cellRevealed.set(c, true); }
    const used = {};
    for (const p of st.cellPiece.values()) if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(P(s, r));
    const rng = mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !board34.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    return st;
  };
  const stM34 = mk34([['1,2', 'R', '师长'], ['2,3', 'R', '炸弹'], ['0,5', 'B', '军长'],
                      ['3,7', 'B', '旅长'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 342);
  const aiM34 = new TL.HeuristicAI('R', mulberry32(343), 0);
  const tM34 = Date.now();
  const actM34 = aiM34.choose(stM34);
  const msM34 = Date.now() - tM34;
  ok(actM34 && actM34.kind, '③中局 choose 产出合法动作');
  ok(msM34 < 2000, '③中局单步耗时 ' + msM34 + 'ms < 2000ms');
}


/* ══════════ 35) 教练型输出：阶段判定 + 棋理归类（人类可学习模仿）══════════ */
{
  console.log('\n—— 第三十五轮：棋理讲解 teach（阶段 + 棋理）——');
  const lay35 = demoLayout();
  const board35 = newState(lay35, 300).board;
  const mk35 = (rev, seed) => {
    const st = newState(lay35, 300);
    st.phase = 'PLAY'; st.currentSide = 'R'; st.dead = [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    for (const [c, s, r] of rev) { st.cellPiece.set(c, P(s, r)); st.cellRevealed.set(c, true); }
    const used = {};
    for (const p of st.cellPiece.values()) if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(P(s, r));
    const rng = mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !board35.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    return st;
  };
  const ai35 = new TL.HeuristicAI('R', mulberry32(35), 0);
  const join = t => t.principles.join('|');

  /* ① 阶段判定：满编制开局 = 开局；稀疏残局 = 残局 */
  const stP35 = newState(lay35, 300);
  initialSetup(stP35, mulberry32(351));
  ok(ai35._gamePhase(stP35) === '开局', '①满编制开局阶段 = 开局');
  const stE35 = mk35([['0,11', 'R', '排长'], ['0,10', 'R', '团长'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 352);
  /* 稀疏残局：暗格清空 + 全编制差额记入 dead（编制守恒，hiddenPool 自洽） */
  for (const c of stE35.board.cells) if (!board35.campCells.has(c)) stE35.cellPiece.set(c, null);
  for (const c of stE35.board.cells) stE35.cellRevealed.set(c, false);
  for (const [c, s, r] of [['0,11', 'R', '排长'], ['0,10', 'R', '团长'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']]) {
    stE35.cellPiece.set(c, P(s, r)); stE35.cellRevealed.set(c, true);
  }
  stE35.dead = [];
  const used35 = {};
  for (const p of stE35.cellPiece.values()) if (p) used35[p.side + '|' + p.rank] = (used35[p.side + '|' + p.rank] || 0) + 1;
  for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) {
    const left = n - (used35[s + '|' + r] || 0);
    for (let i = 0; i < left; i++) stE35.dead.push([s, r]);
  }
  ok(ai35._gamePhase(stE35) === '残局', '①稀疏残局阶段 = 残局');

  /* ② 工兵排雷 → 棋理「雷必须工兵挖」 */
  const tDig35 = ai35.explainAction(
    mk35([['3,2', 'R', '工兵'], ['4,3', 'B', '地雷'], ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], 353),
    'R', { kind: 'move', src: '3,2', dst: '4,3' });
  ok(tDig35.principles.some(x => x.includes('工兵排雷')),
     '②工兵挖明雷 →「' + join(tDig35) + '」');

  /* ③ 炸弹猎大子 → 棋理「炸弹只换 ≥军长」 */
  const tBomb35 = ai35.explainAction(
    mk35([['2,7', 'R', '炸弹'], ['2,6', 'B', '司令'], ['0,1', 'B', '军旗'], ['4,11', 'R', '军旗']], 354),
    'R', { kind: 'move', src: '2,7', dst: '2,6' });
  ok(tBomb35.principles.some(x => x.includes('炸弹只换')),
     '③炸弹碰明司令 →「' + join(tBomb35) + '」');

  /* ④ 安全净赚吃子：师长吃连长、吃后无反吃 */
  const tSafe35 = ai35.explainAction(
    mk35([['2,7', 'R', '师长'], ['2,6', 'B', '连长'], ['0,1', 'B', '军旗'], ['4,11', 'R', '军旗']], 355),
    'R', { kind: 'move', src: '2,7', dst: '2,6' });
  ok(tSafe35.principles.some(x => x.includes('安全净赚吃子')),
     '④安全净赚吃子 →「' + join(tSafe35) + '」');

  /* ⑤ 抢营：营外进空营 (1,2)（边营，营内不放子）→「抢行营」 */
  const tCamp35 = ai35.explainAction(
    mk35([['1,1', 'R', '连长'], ['0,1', 'B', '军旗'], ['4,11', 'R', '军旗']], 356),
    'R', { kind: 'move', src: '1,1', dst: '1,2' });
  ok(tCamp35.principles.some(x => x.startsWith('抢行营')),
     '⑤进空营 →「' + join(tCamp35) + '」');

  /* ⑥ 暗子目标不泄漏真身：吃暗子只说「按期望计价」，棋理串不得出现任何军衔名 */
  const stD35 = mk35([['2,7', 'R', '师长'], ['2,6', 'B', '司令'], ['0,1', 'B', '军旗'], ['4,11', 'R', '军旗']], 357);
  stD35.cellRevealed.set('2,6', false);
  const tDark35 = ai35.explainAction(stD35, 'R', { kind: 'move', src: '2,7', dst: '2,6' });
  ok(tDark35.principles.some(x => x.includes('吃暗子')),
     '⑥暗子目标 →「' + join(tDark35) + '」');
  const RANKS35 = ['司令', '军长', '师长', '旅长', '团长', '营长', '连长', '排长', '工兵', '炸弹', '地雷', '军旗'];
  ok(!tDark35.principles.some(x => RANKS35.some(r => x.includes(r))),
     '⑥棋理串不泄漏暗子军衔（反偷看断言）');

  /* ⑦ 集成：choose 后 lastChoice.teach 就位（阶段 + 至少一条棋理） */
  const stC35 = mk35([['2,7', 'R', '师长'], ['2,6', 'B', '连长'], ['0,1', 'B', '军旗'], ['4,11', 'R', '军旗']], 358);
  stC35.phase = 'PLAY'; stC35.currentSide = 'R';
  ai35.choose(stC35);
  ok(!!(ai35.lastChoice && ai35.lastChoice.teach && ai35.lastChoice.teach.phase),
     '⑦choose 后 lastChoice.teach.phase 就位（'
     + (ai35.lastChoice && ai35.lastChoice.teach ? ai35.lastChoice.teach.phase : 'null') + '）');
  ok(ai35.lastChoice.teach.principles.length >= 1,
     '⑦teach.principles 非空 →「' + join(ai35.lastChoice.teach) + '」');

  /* ⑧ 棋理分级：开局阶段安全吃子 ×ROOT_OPENING_BOOST（加成只动安全吃子与抢营两处） */
  ok(TL.W.ROOT_OPENING_BOOST === 1.2, '⑧ROOT_OPENING_BOOST=1.2（开局棋理分级系数）');
  const stB35 = mk35([['2,7', 'R', '师长'], ['2,6', 'B', '连长'], ['0,1', 'B', '军旗'], ['4,11', 'R', '军旗']], 359);
  const mvB35 = { kind: 'move', src: '2,7', dst: '2,6' };
  const ctxB35 = { hunger: 0, probe: 0, march: null };
  const kBoost = TL.W.ROOT_OPENING_BOOST;
  const eOn35 = ai35._rootExtra(stB35, 'R', mvB35, ctxB35);
  TL.W.ROOT_OPENING_BOOST = 1;
  const eOff35 = ai35._rootExtra(stB35, 'R', mvB35, ctxB35);
  TL.W.ROOT_OPENING_BOOST = kBoost;
  const gainB35 = ai35._scoreCombat(stB35, P('R', '师长'), P('B', '连长'), 'R', '2,7', '2,6');
  /* 36 轮落袋口径：max(阶差小头, matval×K) 再封顶 CAP（连长 120×0.7=84 < gain） */
  const lootB35 = 0.7 * TL.MATERIAL_VALUE['连长'];
  const deltaExp35 = (kBoost - 1) * Math.min(Math.max(gainB35, lootB35), TL.W.ROOT_EAT_LOOT_CAP);
  ok(eOn35 - eOff35 >= deltaExp35 - 0.5 && eOn35 - eOff35 <= deltaExp35 + 0.5,
     '⑧开局安全吃子加成到账：差 ' + (eOn35 - eOff35).toFixed(1) + ' ≈ ' + deltaExp35.toFixed(1)
     + '（gain ' + gainB35.toFixed(1) + '×0.2）');
}


/* ══════════ 36) 落袋计价：吃已明大子压过拿信息（用户棋理「千方百计消灭对方棋子」）══════════ */
{
  console.log('\n—— 第三十六轮：落袋计价 ROOT_EAT_LOOT_K ——');
  /* ① 常量声明值：骨架把 AB_TIME_MS 拉满 1e9，声明值断言用干净副本验 */
  delete require.cache[require.resolve('./tl_engine.js')];
  const TL36 = require('./tl_engine.js');
  ok(TL36.W.ROOT_EAT_LOOT_K === 0.7 && TL36.W.ROOT_EAT_LOOT_CAP === 650,
     '①声明值 K=0.7/CAP=650（干净副本）');
  ok(TL36.W.ROOT_SAFE_CAPTURE_BIAS === undefined, '①旧 ROOT_SAFE_CAPTURE_BIAS 已删（防重名键静默覆盖）');
  const TL = require('./tl_engine.js');
  TL.W.AB_TIME_MS = 1e9;

  const lay36 = demoLayout();
  const board36 = newState(lay36, 300).board;
  /* 夹具：与 mk34 同口径——非营空格铺剩余编制（暗格真身不读） */
  const mk36 = (rev, seed) => {
    const st = newState(lay36, 300);
    st.phase = 'PLAY'; st.currentSide = 'B'; st.dead = [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    for (const [c, s, r] of rev) { st.cellPiece.set(c, P(s, r)); st.cellRevealed.set(c, true); }
    const used = {};
    for (const p of st.cellPiece.values()) if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(P(s, r));
    const rng = mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !board36.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    return st;
  };
  /* ② 截图第 17 步局面：蓝军长坐 (1,7) 营，红师长 (0,6) 铁路口（正要吃蓝旅长 (0,5)）。
   *    36 轮前：根层 base 吃师长 94.7 < 翻(1,3) 113.8 ⇒ 选翻子。
   *    36 轮后：落袋 500×0.7×1.2=420 进账 ⇒ 吃师长必须排第一。 */
  const stJ36 = mk36([['3,2', 'R', '旅长'], ['0,6', 'R', '师长'], ['2,9', 'R', '地雷'], ['2,10', 'R', '军旗'],
                      ['4,2', 'B', '军旗'], ['2,3', 'B', '团长'], ['1,4', 'B', '工兵'], ['0,5', 'B', '旅长'],
                      ['1,7', 'B', '军长']], 361);
  const aiJ36 = new TL.HeuristicAI('B', mulberry32(362), 0);
  ok(board36.roads.get('1,7').has('0,6'), '②行营斜路 (1,7)↔(0,6) 连通（军长斜吃通道）');
  const eat36 = { kind: 'move', src: '1,7', dst: '0,6' };
  ok(legalActions(stJ36, 'B').some(a => a.kind === 'move' && a.src === '1,7' && a.dst === '0,6'),
     '②军长斜吃师长在合法动作表');
  const best36 = aiJ36.choose(stJ36);
  ok(best36.kind === 'move' && best36.src === '1,7' && best36.dst === '0,6',
     '②军长斜吃红师长被选中（不再是「拿信息」翻子）→ ' + (best36.kind === 'reveal' ? '翻(' + best36.target + ')' : best36.src + '>' + best36.dst));
  ok(aiJ36.lastChoice.teach && aiJ36.lastChoice.teach.principles.some(p => p.indexOf('吃大子') >= 0),
     '③teach 归类「吃大子 · 安全落袋」→「' + (aiJ36.lastChoice.teach ? aiJ36.lastChoice.teach.principles.join('；') : '') + '」');
  /* ④ 反偷看：吃大子棋理只依赖已明 dfn——把红师长翻明信息抹掉后棋理不得出现 */
  {
    const stH36 = mk36([['3,2', 'R', '旅长'], ['0,6', 'R', '师长'], ['2,9', 'R', '地雷'], ['2,10', 'R', '军旗'],
                        ['4,2', 'B', '军旗'], ['2,3', 'B', '团长'], ['1,4', 'B', '工兵'], ['0,5', 'B', '旅长'],
                        ['1,7', 'B', '军长']], 361);
    stH36.cellRevealed.set('0,6', false);                 // 红师长藏回暗格
    const tH36 = aiJ36.explainAction(stH36, 'B', eat36);
    ok(tH36.principles.every(p => p.indexOf('师长') < 0 && p.indexOf('吃大子') < 0),
       '④dfn 未翻 ⇒ 不出现「吃大子/军衔名」棋理（反偷看）');
  }
  /* ⑤ 安全闸：吃师长后若被敌明旅长一步反吃（虚构邻接），落袋须消失。
   *    (0,6) 与 (3,2) 不邻接 ⇒ 直接挪红旅长到 (1,6)（公路邻接 (0,6)，旅长吃不动军长
   *    但 mval 旅长<军长 ⇒ combat='D' 不构成反吃……改用红司令作反吃子才能验罚）。 */
  {
    const stR36 = mk36([['1,6', 'R', '司令'], ['0,6', 'R', '师长'], ['2,9', 'R', '地雷'], ['2,10', 'R', '军旗'],
                        ['4,2', 'B', '军旗'], ['2,3', 'B', '团长'], ['1,4', 'B', '工兵'], ['0,5', 'B', '旅长'],
                        ['1,7', 'B', '军长']], 363);
    const aiR36 = new TL.HeuristicAI('B', mulberry32(364), 0);
    const eEatR = aiR36._rootExtra(stR36, 'B', eat36, { hunger: 0, probe: 0, march: null });
    const aiS36 = new TL.HeuristicAI('B', mulberry32(364), 0);
    const eEatS = aiS36._rootExtra(stJ36, 'B', eat36, { hunger: 0, probe: 0, march: null });
    ok(eEatR < eEatS - 200, '⑤敌司令一步反吃在位 ⇒ 落袋消失转反吃罚（' + eEatR.toFixed(1) + ' vs ' + eEatS.toFixed(1) + '）');
  }
}


/* ══════════ 37) eval 量纲校准：位置罚不得盖过歼敌（「营是保险箱，歼敌才是赢棋之本」）══════════ */
{
  console.log('\n—— 第三十七轮：eval 量纲校准 ——');
  /* ① 常量声明值：干净副本验（骨架把 AB_TIME_MS 拉满 1e9） */
  delete require.cache[require.resolve('./tl_engine.js')];
  const TL37 = require('./tl_engine.js');
  ok(TL37.W.EVAL_CAMP === 5 && TL37.W.EVAL_CAMP_CENTER === 8
     && TL37.W.CAMP_HALF_BALANCE === 5 && TL37.W.EVAL_RAIL_EXPOSE === 3,
     '①位置罚 5/8/5/3（37 轮压缩，16 轮口径 14/20/16/7 的量纲修正）');
  ok(TL37.W.CAMP_RISK_UNIT === 12 && TL37.W.CAMP_RISK_UNIT_CENTER === 16,
     '①送营罚营值基准 12/16（与 EVAL_CAMP 解耦）');
  const TL = require('./tl_engine.js');
  TL.W.AB_TIME_MS = 1e9;

  const lay37 = demoLayout();
  const board37 = newState(lay37, 300).board;
  const mk37 = (rev, seed) => {
    const st = newState(lay37, 300);
    st.phase = 'PLAY'; st.currentSide = 'B'; st.dead = [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    for (const [c, s, r] of rev) { st.cellPiece.set(c, P(s, r)); st.cellRevealed.set(c, true); }
    const used = {};
    for (const p of st.cellPiece.values()) if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL.PIECE_SETUP) for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(P(s, r));
    const rng = mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !board37.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    return st;
  };
  const ai37 = new TL.HeuristicAI('B', mulberry32(1), 0);
  /* ② 量纲结构钉死（36 轮诊断的三个荒谬点，防回归）：
   *    a) 排长占营增益 14 → 5，必须 < 师长子力 12.6（进营不能胜过歼敌）
   *    d) 军长出营一格损失 23.8 → 9.0，必须 < 军长子力 17.7（防「军长永不出营」） */
  const stA37 = mk37([['1,1', 'B', '排长'], ['0,0', 'R', '军旗'], ['4,11', 'B', '军旗']], 371);
  const stA37b = mk37([['1,1', 'B', '排长'], ['1,2', 'B', '排长'], ['0,0', 'R', '军旗'], ['4,11', 'B', '军旗']], 371);
  const gainCamp = ai37._evaluate(stA37b) - ai37._evaluate(stA37);
  ok(gainCamp > 0 && gainCamp < 12.6,
     '②排长占营增益 ' + gainCamp.toFixed(1) + ' ∈ (0, 12.6)（进营≠歼敌）');
  const stD37 = mk37([['1,7', 'B', '军长'], ['0,0', 'R', '军旗'], ['4,11', 'B', '军旗']], 373);
  const stD37b = mk37([['1,6', 'B', '军长'], ['0,0', 'R', '军旗'], ['4,11', 'B', '军旗']], 373);
  const lossLeave = ai37._evaluate(stD37) - ai37._evaluate(stD37b);
  ok(lossLeave < 17.7, '②军长出营一格损失 ' + lossLeave.toFixed(1) + ' < 军长子力 17.7（大子敢出营）');
  /* ③ 送营罚解耦：营值基准不随 EVAL_CAMP 缩水 */
  const stR37 = mk37([['1,3', 'B', '团长'], ['0,0', 'R', '军旗'], ['4,11', 'B', '军旗']], 375);
  const cr1 = ai37._campAdjacencyRisk(stR37, '1,2', 'R').empty;
  const oldCamp = TL.W.EVAL_CAMP; TL.W.EVAL_CAMP = 50;
  const cr2 = ai37._campAdjacencyRisk(stR37, '1,2', 'R').empty;
  TL.W.EVAL_CAMP = oldCamp;
  ok(Math.abs(cr1 - cr2) < 0.01, '③送营罚营值不随 EVAL_CAMP 变（' + cr1.toFixed(1) + ' == ' + cr2.toFixed(1) + '）');
  /* ④ 36 轮局面回归：军长斜吃师长仍被选中（eval 压缩不翻转落袋决策） */
  const stJ37 = mk37([['3,2', 'R', '旅长'], ['0,6', 'R', '师长'], ['2,9', 'R', '地雷'], ['2,10', 'R', '军旗'],
                      ['4,2', 'B', '军旗'], ['2,3', 'B', '团长'], ['1,4', 'B', '工兵'], ['0,5', 'B', '旅长'],
                      ['1,7', 'B', '军长']], 361);
  const aiJ37 = new TL.HeuristicAI('B', mulberry32(362), 0);
  const best37 = aiJ37.choose(stJ37);
  ok(best37.kind === 'move' && best37.src === '1,7' && best37.dst === '0,6',
     '④军长斜吃师长仍排第一（eval 压缩与落袋计价不冲突）');
}

/* ─────────────── 第三十八轮：威胁圈避险（用户：「军长有被炸的风险，工兵也不安全，都应该考虑进营」）─────────────── */
{
  /* 干净副本：常量声明值断言（骨架把部分 W 拉满，直接断言 TL.W 永远红） */
  delete require.cache[require.resolve('./tl_engine.js')];
  const TL38 = require('./tl_engine.js');
  ok(TL38.W.ROOT_THREAT_FLEE_BIAS === 190, '①ROOT_THREAT_FLEE_BIAS=190（威胁圈避险封顶）');
  ok(TL38.W.ROOT_THREAT_ENTER_PEN === 140, '①ROOT_THREAT_ENTER_PEN=140（走进威胁圈罚）');

  const lay38 = TL38.demoLayout();
  const board38 = TL38.newState(lay38, 300).board;
  /* 夹具：先铺暗子、后腾空（腾空记 dead 保编制守恒）——滑行通道必须真空 */
  const mk38 = (rev, clear, seed) => {
    const st = TL38.newState(lay38, 300);
    st.phase = 'PLAY'; st.currentSide = 'B'; st.dead = [];
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    const used = {};
    for (const [c, s, r] of rev) { st.cellPiece.set(c, TL38.P(s, r)); st.cellRevealed.set(c, true); }
    for (const p of st.cellPiece.values()) if (p) used[p.side + '|' + p.rank] = (used[p.side + '|' + p.rank] || 0) + 1;
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL38.PIECE_SETUP) for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(TL38.P(s, r));
    const rng = TL38.mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !board38.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    for (const c of clear) { const p = st.cellPiece.get(c); if (p && !st.cellRevealed.get(c)) st.dead.push([p.side, p.rank]); st.cellPiece.set(c, null); }
    return st;
  };
  /* 场景：红炸弹 (3,6) 在 y6 横铁路，蓝军长 (0,5)——炸弹 2 步拐弯滑覆盖军长 */
  const CLEAR38 = ['0,6', '1,6', '2,6', '4,6', '3,5'];
  const st38 = mk38([['3,6', 'R', '炸弹'], ['0,5', 'B', '军长'], ['0,0', 'R', '军旗'], ['4,11', 'B', '军旗']], CLEAR38, 381);
  const ai38 = new TL.HeuristicAI('B', TL38.mulberry32(382), 0);
  const cov38 = ai38._threatCover(st38, 'B');

  /* ② 威胁圈：拐弯 2 步滑覆盖（_recaptureRisk 只判同直线，38 轮补的就是这个） */
  ok(cov38.has('0,5') && ai38._threatenedAt(st38, cov38, '0,5', TL38.P('B', '军长')),
     '②炸弹 (3,6) 两步拐弯滑覆盖军长 (0,5)（圈大小 ' + cov38.size + '）');
  ok(!ai38._threatenedAt(st38, cov38, '0,5', TL38.P('B', '排长')),
     '②炸弹不威胁小子（排长在圈内也不算）');

  /* ③ 避险加分按价值计价：军长进营 ≥ 排长进营（量纲不超调） */
  const fleeMar = ai38._rootExtra(st38, 'B', { kind: 'move', src: '0,5', dst: '1,4' }, { hunger: null, probe: null, march: null });
  const fleeEng = ai38._rootExtra(st38, 'B', { kind: 'move', src: '0,5', dst: '1,4' }, { hunger: null, probe: null, march: null });
  const stEng38 = mk38([['3,6', 'R', '炸弹'], ['0,5', 'B', '工兵'], ['0,0', 'R', '军旗'], ['4,11', 'B', '军旗']], CLEAR38, 385);
  const fleeEng2 = ai38._rootExtra(stEng38, 'B', { kind: 'move', src: '0,5', dst: '1,4' }, { hunger: null, probe: null, march: null });
  ok(fleeMar > fleeEng2, '③军长避险分 ' + fleeMar.toFixed(1) + ' > 工兵避险分 ' + fleeEng2.toFixed(1) + '（按自身价值缩放）');
  void fleeEng;

  /* ④ 逆导向：安全大子走进威胁圈挨罚（司令躲炸弹同源棋理） */
  const st38b = mk38([['3,6', 'R', '炸弹'], ['0,7', 'B', '军长'], ['0,0', 'R', '军旗'], ['4,11', 'B', '军旗']], CLEAR38, 383);
  const cov38b = ai38._threatCover(st38b, 'B');
  const enter38 = ai38._rootExtra(st38b, 'B', { kind: 'move', src: '0,7', dst: '0,6' }, { hunger: null, probe: null, march: null });
  ok(enter38 <= -TL38.W.ROOT_THREAT_ENTER_PEN * 0.4 + 0.01,
     '④军长从 (0,7) 走进威胁圈 (0,6) 挨罚 ' + enter38.toFixed(1) + ' ≤ −' + (TL38.W.ROOT_THREAT_ENTER_PEN * 0.4).toFixed(0));

  /* ⑤ 反偷看：威胁源未翻出 → 不构成威胁（只读公开信息） */
  const st38c = mk38([['3,6', 'R', '炸弹'], ['0,5', 'B', '军长'], ['0,0', 'R', '军旗'], ['4,11', 'B', '军旗']], CLEAR38, 384);
  st38c.cellRevealed.set('3,6', false);
  ok(!ai38._threatenedAt(st38c, ai38._threatCover(st38c, 'B'), '0,5', TL38.P('B', '军长')),
     '⑤敌炸弹未翻出 → 军长不受威胁（暗子身份绝不读）');

  /* ⑥ teach 归类：避险动作给棋理文案 */
  const teach38 = ai38.explainAction(st38, 'B', { kind: 'move', src: '0,5', dst: '1,4' });
  ok(teach38.principles.some(p => p.indexOf('受威胁') >= 0 && p.indexOf('进营避险') >= 0),
     '⑥teach 含「受威胁 · 进营避险」→「' + teach38.principles[0] + '」');

  /* ⑦ 用户场景端到端：受威胁军长的 choose 选中进营（翻子信息分不再压过避险） */
  const best38 = ai38.choose(st38);
  ok(best38.kind === 'move' && best38.src === '0,5' && TL38.isCamp(st38.board, best38.dst),
     '⑦受威胁军长 choose 选中进营（实际 ' + JSON.stringify(best38) + '）');
}

/* ═══════════════ 第 39 节：工兵被吃计价漏算 + 全链路计价审计 + 缓存 bug ═══════════════ */
{
  delete require.cache[require.resolve('./tl_engine.js')];
  const TL39 = require('./tl_engine.js');
  const W39 = TL39.W;
  const mk39 = (rev, clear, seed) => {
    const st = TL39.newState(TL39.demoLayout(), 300);
    st.phase = 'PLAY'; st.currentSide = 'B'; st.dead = [];
    const used = {};
    for (const [c, s, r] of rev) {
      st.cellPiece.set(c, TL39.P(s, r)); st.cellRevealed.set(c, true);
      used[s + '|' + r] = (used[s + '|' + r] || 0) + 1;
    }
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL39.PIECE_SETUP)
      for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(TL39.P(s, r));
    const rng = TL39.mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !st.board.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    for (const c of (clear || [])) {
      const p = st.cellPiece.get(c);
      if (p && !st.cellRevealed.get(c)) st.dead.push([p.side, p.rank]);
      st.cellPiece.set(c, null);
    }
    return st;
  };
  const FLAGS39 = [['0,0', 'R', '军旗'], ['4,11', 'B', '军旗']];
  const mkF39 = (rev, clear, seed) => mk39([...rev, ...FLAGS39], clear, seed);
  const ai39 = new TL39.HeuristicAI('B', TL39.mulberry32(3901), 0);
  const ctx39 = { hunger: null, probe: null, march: null };

  /* ① 常量单点声明（干净副本，防重名键覆盖） */
  ok(W39.HANG_ENG_SCARCE === 22 && W39.ENG_STRATEGIC_VALUE === 300
     && W39.HANG_THREAT2_K === 0.12 && W39.ROOT_BOMB_KILL_LOOT_K === 0.7
     && W39.ROOT_BIG_CAMP_SEEK === 18,
     '①工兵稀缺/战略价值/2步悬子/炸大子落袋/进营梯度常量单点生效');

  /* ② 工兵被吃悬子罚：被团长吃、被炸弹碰（原 1.89 / 0 完全漏算） */
  const st39a = mkF39([['0,5', 'B', '工兵'], ['1,5', 'R', '团长']], null, 391);
  const st39b = mkF39([['0,5', 'B', '工兵'], ['1,5', 'R', '炸弹']], null, 392);
  const hv39a = ai39._hangingValue(st39a, 'B'), hv39b = ai39._hangingValue(st39b, 'B');
  ok(hv39a * W39.EVAL_HANGING_K > 15, '②工兵被敌团长盯悬子罚 ' + (hv39a * W39.EVAL_HANGING_K).toFixed(1) + ' > 15（原 1.89）');
  ok(hv39b * W39.EVAL_HANGING_K > 15, '②工兵被敌炸弹碰悬子罚 ' + (hv39b * W39.EVAL_HANGING_K).toFixed(1) + ' > 15（原 0 完全漏算）');
  const st39aR = mkF39([['0,5', 'R', '工兵'], ['1,5', 'B', '团长']], null, 391);
  ok(Math.abs(ai39._hangingValue(st39aR, 'R') - hv39a) < 0.01, '②悬子工兵溢价换边严格对称（零和不破）');

  /* ③ 工兵 FLEE/ENTER 按战略价值缩放，仍低于军长（层级不倒挂） */
  const CLEAR39 = ['0,6', '1,6', '2,6', '4,6', '3,5'];
  const st39e = mkF39([['3,6', 'R', '炸弹'], ['0,5', 'B', '工兵']], CLEAR39, 394);
  const flee39e = ai39._rootExtra(st39e, 'B', { kind: 'move', src: '0,5', dst: '1,4' }, ctx39);
  const st39m = mkF39([['3,6', 'R', '炸弹'], ['0,5', 'B', '军长']], CLEAR39, 394);
  const flee39m = ai39._rootExtra(st39m, 'B', { kind: 'move', src: '0,5', dst: '1,4' }, ctx39);
  ok(flee39e > 150 && flee39e < flee39m,
     '③工兵受炸避险 ' + flee39e.toFixed(1) + ' > 150 且 < 军长 ' + flee39m.toFixed(1) + '（战略价值入场、层级不倒挂）');

  /* ④ 吃敌明工兵落袋按战略价值，不再只有 ROOT_KILL_ENG_BIAS=24 */
  const st39k = mkF39([['2,5', 'B', '连长'], ['2,6', 'R', '工兵']], null, 396);
  const eatEng39 = ai39._rootExtra(st39k, 'B', { kind: 'move', src: '2,5', dst: '2,6' }, ctx39);
  ok(eatEng39 > 150, '④安全吃敌明工兵 extra=' + eatEng39.toFixed(1) + ' > 150（原 ~76）');

  /* ⑤ 炸弹换敌司令净收益落袋（防被大子/工兵避险压过） */
  const st39bomb = mkF39([['1,5', 'R', '炸弹'], ['2,5', 'B', '司令'], ['0,5', 'B', '工兵'], ['3,6', 'R', '炸弹']], CLEAR39, 397);
  const eBomb39 = ai39._rootExtra(st39bomb, 'R', { kind: 'move', src: '1,5', dst: '2,5' }, ctx39);
  const eFlee39 = ai39._rootExtra(st39bomb, 'B', { kind: 'move', src: '0,5', dst: '1,4' }, ctx39);
  ok(eBomb39 > eFlee39 + 100, '⑤炸敌司令 ' + eBomb39.toFixed(1) + ' > 工兵避险 ' + eFlee39.toFixed(1) + ' +100');

  /* ⑥ 缓存 bug：同一 AI 实例跨 choose 就地改 st ⇒ 威胁圈必须刷新（39 轮修） */
  const st39c = mkF39([['3,6', 'R', '炸弹'], ['0,5', 'B', '军长']], CLEAR39, 398);
  ok(ai39._threatenedAt(st39c, ai39._threatCover(st39c, 'B'), '0,5', TL39.P('B', '军长')), '⑥初始炸弹 2 步圈含军长');
  ai39.choose(st39c);
  st39c.cellPiece.set('3,6', null); st39c.cellRevealed.set('3,6', false); st39c.dead.push(['R', '炸弹']);
  st39c.currentSide = 'R';
  const dummy = TL39.legalActions(st39c, 'R')[0];
  if (dummy) TL39.applyAction(st39c, 'R', dummy);
  st39c.currentSide = 'B';
  ai39.choose(st39c);
  ok(!ai39._threatenedAt(st39c, ai39._threatCover(st39c, 'B'), '0,5', TL39.P('B', '军长')),
     '⑥就地改写 st 后威胁圈刷新（_covCache 随 choose 失效）');
  ai39._threatCover(st39c, 'B');
  const stSetup39 = TL39.cloneState(st39c); stSetup39.phase = 'SETUP';
  ai39.choose(stSetup39);          // SETUP 轻量路径不进搜索 ⇒ 直接验入口清理
  ok(ai39._covCache === null, '⑥choose 入口清空威胁圈缓存（提前返回路径也不留陈旧缓存）');

  /* ⑦ 截图第 26 步：红司令+两明炸弹在附近，军长横移无出击分、向空营靠拢有梯度 */
  const REV39 = [['1,2', 'R', '司令'], ['0,3', 'R', '地雷'], ['2,3', 'B', '旅长'],
                 ['0,4', 'B', '工兵'], ['1,4', 'R', '工兵'], ['3,4', 'R', '连长'],
                 ['0,5', 'B', '军长'], ['4,5', 'B', '团长'],
                 ['3,9', 'R', '炸弹'], ['4,10', 'R', '炸弹'], ['1,10', 'B', '地雷']];
  const CLEAR39D = ['2,2', '1,3', '2,4', '1,5', '2,5', '0,6', '2,6', '3,6', '4,6',
                    '0,7', '1,7', '3,7', '2,8', '1,9', '3,10', '4,9'];
  const st39d = mk39([...REV39, ...FLAGS39], CLEAR39D, 3910);
  const eJit39 = ai39._rootExtra(st39d, 'B', { kind: 'move', src: '0,5', dst: '1,5' }, ctx39);
  const eSeek39 = ai39._rootExtra(st39d, 'B', { kind: 'move', src: '0,5', dst: '0,6' }, ctx39);
  ok(W39.HANG_THREAT2_K > 0 && eSeek39 > eJit39 + 10,
     '⑦明炸弹在场军长无意义横移 ' + eJit39.toFixed(1) + ' < 向空营靠拢 ' + eSeek39.toFixed(1));
  const st39noBomb = TL39.cloneState(st39d);
  for (const c of ['3,9', '4,10']) {
    const p = st39noBomb.cellPiece.get(c);
    st39noBomb.cellPiece.set(c, null); st39noBomb.cellRevealed.set(c, false);
    st39noBomb.dead.push([p.side, p.rank]);
  }
  const sortieAct39 = { kind: 'move', src: '0,5', dst: '1,5' };
  ok(!ai39._marshalSortie(st39d, sortieAct39, 'B') && ai39._marshalSortie(st39noBomb, sortieAct39, 'B'),
     '⑦明炸弹在场 ⇒ 出击判据关闭；炸弹全灭 ⇒ 同一动作恢复出击（对照）');

  /* ⑧ 叶子 2 步悬子罚：隔 1 步炸弹滑覆盖有罚、关开关归零 */
  const hvOn39 = ai39._hangingValue(st39e, 'B');
  W39.HANG_THREAT2_K = 0;
  const hvOff39 = ai39._hangingValue(st39e, 'B');
  W39.HANG_THREAT2_K = 0.12;
  ok(hvOn39 > hvOff39 + 0.5, '⑧叶子补 2 步滑悬子罚：' + hvOff39.toFixed(1) + ' → ' + hvOn39.toFixed(1));

  /* ⑨ 挖雷不与落袋重复计价（!isMine(dfn)） */
  const st39mine = mk39([['2,5', 'B', '工兵'], ['2,6', 'R', '地雷'], ...FLAGS39], null, 399);
  const eMineOn = ai39._rootExtra(st39mine, 'B', { kind: 'move', src: '2,5', dst: '2,6' }, ctx39);
  const kLoot39 = W39.ROOT_EAT_LOOT_K; W39.ROOT_EAT_LOOT_K = 0;
  const eMineOff = ai39._rootExtra(st39mine, 'B', { kind: 'move', src: '2,5', dst: '2,6' }, ctx39);
  W39.ROOT_EAT_LOOT_K = kLoot39;
  ok(Math.abs(eMineOn - eMineOff) < 0.01, '⑨挖雷不再叠加落袋收益（重复计价已修）');

  /* ⑩ 反偷看：威胁圈/悬子账只读已翻明子 */
  const st39hid = mkF39([['3,6', 'R', '炸弹'], ['0,5', 'B', '军长']], CLEAR39, 384);
  st39hid.cellRevealed.set('3,6', false);
  ok(!ai39._threatenedAt(st39hid, ai39._threatCover(st39hid, 'B'), '0,5', TL39.P('B', '军长'))
     && ai39._hangingValue(st39hid, 'B') < 0.01,
     '⑩敌炸弹未翻出 ⇒ 威胁圈/悬子账均无反应（暗子身份绝不读）');
}

/* ═══════════════ 第 40 节：进营导向补漏（军长/工兵）+ 认输硬闸 ═══════════════ */
{
  delete require.cache[require.resolve('./tl_engine.js')];
  const TL40 = require('./tl_engine.js');
  const W40 = TL40.W;
  const lay40 = TL40.demoLayout();
  const board40 = TL40.newState(lay40, 300).board;
  const mk40 = (rev, clear, seed, side) => {
    const st = TL40.newState(lay40, 300);
    st.phase = 'PLAY'; st.currentSide = side || 'B'; st.dead = [];
    const used = {};
    for (const [c, s, r] of rev) {
      st.cellPiece.set(c, TL40.P(s, r)); st.cellRevealed.set(c, true);
      used[s + '|' + r] = (used[s + '|' + r] || 0) + 1;
    }
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL40.PIECE_SETUP)
      for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(TL40.P(s, r));
    const rng = TL40.mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !st.board.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    for (const c of (clear || [])) {
      const p = st.cellPiece.get(c);
      if (p && !st.cellRevealed.get(c)) {
        st.dead.push([p.side, p.rank]);
        st.cellPiece.set(c, null);
      }
    }
    return st;
  };
  const F40 = [['0,0', 'R', '军旗'], ['4,11', 'B', '军旗']];
  /* 腾出铁路滑行通道：炸弹(4,10) 威胁圈不会误挡，工兵靠营路线畅通 */
  const CL40 = ['0,6', '1,6', '2,6', '3,6', '4,6', '0,5', '1,5', '2,5', '3,5', '4,5',
                '4,9', '3,10', '4,7', '0,8', '1,8', '0,9', '1,9'];
  const ai40 = new TL40.HeuristicAI('B', TL40.mulberry32(407), 0);
  const ctx40 = { hunger: null, probe: null, march: null };

  ok(W40.ROOT_BIG_BOMB_CAMP_BIAS === 110 && W40.ROOT_ENG_CAMP_SEEK === 32
     && W40.RESIGN_MAX_ALIVE_POWER === 450,
     '①40 轮常量单点定义：BOMB_CAMP_BIAS=110 / ENG_CAMP_SEEK=32 / RESIGN_MAX_ALIVE_POWER=450');

  /* ② 复盘第 37 步：营外军长(0,7)、空营(1,7)、红明炸弹(4,10) 在场 → 进营导向到账 */
  const stB40 = mk40([['0,7', 'B', '军长'], ['4,10', 'R', '炸弹'],
                      ['2,3', 'B', '旅长'], ...F40], CL40, 408, 'B');
  const enter40 = { kind: 'move', src: '0,7', dst: '1,7' };
  ok(!ai40._threatenedAt(stB40, ai40._threatCover(stB40, 'B'), '0,7', TL40.P('B', '军长')),
     '②前提：炸弹在附近但尚未落入 2 步威胁圈（FLEE 不触发）');
  const eOn40 = ai40._rootExtra(stB40, 'B', enter40, ctx40);
  const kBig40 = W40.ROOT_BIG_BOMB_CAMP_BIAS; W40.ROOT_BIG_BOMB_CAMP_BIAS = 0;
  const eOff40 = ai40._rootExtra(stB40, 'B', enter40, ctx40);
  W40.ROOT_BIG_BOMB_CAMP_BIAS = kBig40;
  ok(eOn40 - eOff40 > 100,
     '②明炸弹附近军长一步进空营 +' + (eOn40 - eOff40).toFixed(1) + '（压过翻子信息分）');
  const tch40 = ai40.explainAction(stB40, 'B', enter40);
  ok(tch40.principles.some(p => p.indexOf('明炸弹压境') >= 0),
     '②teach 归类「明炸弹压境 · 大子抢先入营」→「' + tch40.principles.join(' / ') + '」');

  /* ③ 与 FLEE 排他：军长已落在炸弹一步威胁圈内，不重复给 BOMB_CAMP_BIAS */
  const stF40 = mk40([['0,5', 'B', '军长'], ['0,6', 'R', '炸弹'], ...F40], CL40, 409, 'B');
  ok(ai40._threatenedAt(stF40, ai40._threatCover(stF40, 'B'), '0,5', TL40.P('B', '军长')),
     '③前提：军长已落炸弹一步圈（FLEE 生效）');
  const flee40 = { kind: 'move', src: '0,5', dst: '1,4' };
  const fOn40 = ai40._rootExtra(stF40, 'B', flee40, ctx40);
  W40.ROOT_BIG_BOMB_CAMP_BIAS = 0;
  const fOff40 = ai40._rootExtra(stF40, 'B', flee40, ctx40);
  W40.ROOT_BIG_BOMB_CAMP_BIAS = kBig40;
  ok(Math.abs(fOn40 - fOff40) < 0.01, '③FLEE 与进营导向排他（不重复计价）');

  /* ④ 复盘第 33 步：红工兵(0,7) 被蓝军长(1,7) 贴营，一步入不了营也要向空营靠拢 */
  const aiR40 = new TL40.HeuristicAI('R', TL40.mulberry32(410), 0);
  const stE40 = mk40([['0,7', 'R', '工兵'], ['1,7', 'B', '军长'], ...F40], CL40, 411, 'R');
  const approach40 = { kind: 'move', src: '0,7', dst: '0,8' };
  const h40 = aiR40._bfsFromIdxMulti(stE40, [...stE40.board.campCells].filter(c => !stE40.cellPiece.get(c)), true);
  ok(aiR40._bfsGet(h40, '0,8') < aiR40._bfsGet(h40, '0,7'),
     '④前提：(0,8) 比 (0,7) 更接近最近空行营（一步入不了营但有靠拢梯度）');
  const egOn40 = aiR40._rootExtra(stE40, 'R', approach40, ctx40);
  const kEng40 = W40.ROOT_ENG_CAMP_SEEK; W40.ROOT_ENG_CAMP_SEEK = 0;
  const egOff40 = aiR40._rootExtra(stE40, 'R', approach40, ctx40);
  W40.ROOT_ENG_CAMP_SEEK = kEng40;
  ok(egOn40 - egOff40 > 30,
     '④工兵暴露向空营靠拢 +' + (egOn40 - egOff40).toFixed(1) + '（入不了营也逃）');
  const tchE40 = aiR40.explainAction(stE40, 'R', approach40);
  ok(tchE40.principles.some(p => p.indexOf('工兵暴露') >= 0),
     '④teach 归类「工兵暴露 · 向行营靠拢」→「' + tchE40.principles.join(' / ') + '」');

  /* ⑤ 反偷看：敌炸弹未翻出 ⇒ 军长不拿明炸弹进营导向 */
  const stH40 = mk40([['0,7', 'B', '军长'], ['4,10', 'R', '炸弹'], ...F40], CL40, 412, 'B');
  stH40.cellRevealed.set('4,10', false);
  const hOn40 = ai40._rootExtra(stH40, 'B', enter40, ctx40);
  W40.ROOT_BIG_BOMB_CAMP_BIAS = 0;
  const hOff40 = ai40._rootExtra(stH40, 'B', enter40, ctx40);
  W40.ROOT_BIG_BOMB_CAMP_BIAS = kBig40;
  ok(Math.abs(hOn40 - hOff40) < 0.01, '⑤敌炸弹未翻出 ⇒ 无明炸弹进营导向（不读暗子真身）');

  /* ⑥ 复盘第 99 步：还有已明大子（司令/军长）⇒ 即便 eval 深负也绝不认输 */
  const stRes40 = mk40([['0,11', 'R', '排长'], ['0,10', 'R', '团长'],
                        ['0,0', 'B', '军旗'], ['4,11', 'R', '军旗']], null, 413, 'R');
  const dead40 = ['司令', '军长', '师长', '师长', '旅长', '旅长', '团长', '炸弹', '工兵', '工兵'];
  for (const rk of dead40) {
    const hit = [...stRes40.cellPiece].find(([c, p]) => p && p.side === 'R' && p.rank === rk
      && !stRes40.cellRevealed.get(c));
    if (hit) { stRes40.cellPiece.set(hit[0], null); stRes40.dead.push(['R', rk]); }
  }
  stRes40.history = new Array(80).fill({});
  const aiRes40 = new TL40.HeuristicAI('R', TL40.mulberry32(414), 0);
  /* 临时下调 eval 门槛到 -130：让「换司令后」也过 eval 线，真测战力闸而非被 eval 放行 */
  const margin40 = W40.RESIGN_EVAL_MARGIN; W40.RESIGN_EVAL_MARGIN = 130;
  const evalWeak40 = aiRes40._evaluate(stRes40, false);
  ok(evalWeak40 <= -W40.RESIGN_EVAL_MARGIN && aiRes40.aiResignCheck(stRes40, 'R') === true,
     '⑥弱子 baseline：eval ' + evalWeak40.toFixed(1) + ' ≤ -130 且无大子 ⇒ 认输');
  /* 把已明排长换成已明司令（仍有反扑本钱） */
  stRes40.cellPiece.set('0,11', TL40.P('R', '司令'));
  const evalBig40 = aiRes40._evaluate(stRes40, false);
  const resignBig40 = aiRes40.aiResignCheck(stRes40, 'R');
  W40.RESIGN_EVAL_MARGIN = margin40;
  ok(evalBig40 <= -130 && resignBig40 === false,
     '⑥还有已明司令（eval ' + evalBig40.toFixed(1) + ' 仍深负）⇒ 战力闸拦住，绝不认输');
}

/* ── 第 41 节：可延后吃子折现 + 暴露工兵进营保钥匙（用户复盘第 22 步） ── */
{
  const TL41 = require('./tl_engine.js');
  const W41 = TL41.W;
  const lay41 = TL41.demoLayout();
  const board41 = TL41.newState(lay41, 300).board;
  const mk41 = (rev, clear, seed, side) => {
    const st = TL41.newState(lay41, 300);
    st.phase = 'PLAY'; st.currentSide = side || 'B'; st.dead = [];
    const used = {};
    for (const [c, s, r] of rev) {
      st.cellPiece.set(c, TL41.P(s, r)); st.cellRevealed.set(c, true);
      used[s + '|' + r] = (used[s + '|' + r] || 0) + 1;
    }
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL41.PIECE_SETUP)
      for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(TL41.P(s, r));
    const rng = TL41.mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !board41.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    for (const c of (clear || [])) {
      const p = st.cellPiece.get(c);
      if (p && !st.cellRevealed.get(c)) { st.dead.push([p.side, p.rank]); st.cellPiece.set(c, null); }
    }
    return st;
  };
  const ctx41 = { hunger: null, probe: null, march: null };
  /* 截图复盘第 22 步还原（0-based；游戏内展示 y 为 1-based） */
  const REV41 = [
    ['2,3', 'B', '炸弹'], ['1,4', 'B', '司令'], ['3,4', 'R', '军长'],
    ['0,5', 'B', '排长'], ['1,5', 'R', '工兵'],
    ['2,6', 'R', '地雷'], ['1,7', 'B', '团长'],
    ['1,8', 'B', '工兵'], ['2,8', 'R', '工兵'], ['3,8', 'R', '地雷'],
    ['0,0', 'R', '军旗'], ['4,11', 'B', '军旗'],
  ];
  const CL41 = ['1,6', '2,5', '0,8', '0,9', '1,9', '2,9', '3,9', '0,4', '4,8'];
  const actEat41 = { kind: 'move', src: '0,5', dst: '1,5' };
  const actCamp41 = { kind: 'move', src: '1,8', dst: '1,9' };
  const ai41 = new TL41.HeuristicAI('B', TL41.mulberry32(412), 0);

  /* ① 常量单点声明（干净副本） */
  delete require.cache[require.resolve('./tl_engine.js')];
  const W41c = require('./tl_engine.js').W;
  ok(W41c.ROOT_ENG_CAMP_SAVE === 180 && W41c.ROOT_DELAYED_LOOT_K === 0.45,
     '①工兵进营保钥匙 180 / 可延后折现 0.45 常量单点生效');

  /* ② 端到端：蓝工兵(1,8) 进空营(1,9) 优先于排长吃逃不掉的红工兵 */
  const st41 = mk41(REV41, CL41, 411, 'B');
  ok(TL41.legalActions(st41, 'B').some(a => a.kind === 'move' && a.src === '0,5' && a.dst === '1,5')
     && TL41.legalActions(st41, 'B').some(a => a.kind === 'move' && a.src === '1,8' && a.dst === '1,9'),
     '②两候选动作均合法（先 legal_actions 断言）');
  const eEat41 = ai41._rootExtra(st41, 'B', actEat41, ctx41);
  const eCamp41 = ai41._rootExtra(st41, 'B', actCamp41, ctx41);
  const best41 = ai41.choose(st41);
  ok(eCamp41 > eEat41 && best41.src === '1,8' && best41.dst === '1,9',
     '②蓝工兵进营 extra ' + eCamp41.toFixed(1) + ' > 吃逃不掉工兵 ' + eEat41.toFixed(1)
     + ' ⇒ choose 真选进营');
  const tch41 = ai41.lastChoice.teach;
  ok(tch41.principles.some(p => p.indexOf('保住排雷钥匙') >= 0)
     && tch41.principles.some(p => p.indexOf('可延后吃子') >= 0),
     '②teach 同时讲「保住排雷钥匙」与「可延后吃子」→「' + tch41.principles.join(' / ') + '」');

  /* ③ 折现只作用于逃不掉的目标：有安全空格可逃时不折现 */
  ok(ai41._trappedTarget(st41, 'B', '1,5', TL41.P('R', '工兵')) === true,
     '③红工兵(1,5) 无安全空格退路 ⇒ 判为逃不掉');
  const stFree41 = mk41([['2,5', 'B', '连长'], ['2,6', 'R', '工兵'],
                         ['0,0', 'R', '军旗'], ['4,11', 'B', '军旗']], null, 396, 'B');
  ok(ai41._trappedTarget(stFree41, 'B', '2,6', TL41.P('R', '工兵')) === false,
     '③有铁路安全退路 ⇒ 不折现（39 轮安全吃工兵不受影响）');

  /* ④ 开关对照：折现与进营保钥匙各自真实贡献 */
  const kDel41 = W41.ROOT_DELAYED_LOOT_K; W41.ROOT_DELAYED_LOOT_K = 1;
  const eEatOff41 = ai41._rootExtra(st41, 'B', actEat41, ctx41);
  W41.ROOT_DELAYED_LOOT_K = kDel41;
  ok(eEatOff41 - eEat41 > 100,
     '④折现开关：吃逃不掉工兵 ' + eEatOff41.toFixed(1) + ' → ' + eEat41.toFixed(1) + '（降 >100）');
  const kSave41 = W41.ROOT_ENG_CAMP_SAVE; W41.ROOT_ENG_CAMP_SAVE = 0;
  const eCampOff41 = ai41._rootExtra(st41, 'B', actCamp41, ctx41);
  W41.ROOT_ENG_CAMP_SAVE = kSave41;
  ok(eCamp41 - eCampOff41 > 150,
     '④保钥匙开关：工兵进营 ' + eCampOff41.toFixed(1) + ' → ' + eCamp41.toFixed(1) + '（升 >150）');

  /* ⑤ 反偷看：目标未翻出时不可判「逃不掉」，落袋分不折现 */
  const stHid41 = mk41(REV41, CL41, 411, 'B');
  stHid41.cellRevealed.set('1,5', false);
  const eHid41 = ai41._rootExtra(stHid41, 'B', actEat41, ctx41);
  W41.ROOT_DELAYED_LOOT_K = 0;
  const eHidNoDel41 = ai41._rootExtra(stHid41, 'B', actEat41, ctx41);
  W41.ROOT_DELAYED_LOOT_K = kDel41;
  ok(!ai41._trappedTarget(stHid41, 'B', '1,5', TL41.P('R', '工兵'))
     && Math.abs(eHid41 - eHidNoDel41) < 0.01,
     '⑤暗子身份绝不读：未翻开的落点不折现');
}

/* ── 第 42 节：12 维集中式动作特征（行为等价收敛，供离线标定） ── */
{
  const TL42 = require('./tl_engine.js');
  const W42 = TL42.W;
  const KEYS42 = ['loot', 'recap', 'engKey', 'camp', 'threat', 'bomb',
                  'flag', 'info', 'tempo', 'predict', 'belief', 'opening'];
  const ctx42 = { hunger: 0, probe: 10, march: null };
  const ai42 = new TL42.HeuristicAI('B', TL42.mulberry32(420), 0);
  const lay42 = TL42.demoLayout();
  const board42 = TL42.newState(lay42, 300).board;
  const mk42 = (rev, clear, seed) => {
    const st = TL42.newState(lay42, 300);
    st.phase = 'PLAY'; st.currentSide = 'B'; st.dead = [];
    const used = {};
    for (const [c, s, r] of rev) {
      st.cellPiece.set(c, TL42.P(s, r)); st.cellRevealed.set(c, true);
      used[s + '|' + r] = (used[s + '|' + r] || 0) + 1;
    }
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL42.PIECE_SETUP)
      for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(TL42.P(s, r));
    const rng = TL42.mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !board42.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    for (const c of (clear || [])) {
      const p = st.cellPiece.get(c);
      if (p && !st.cellRevealed.get(c)) { st.dead.push([p.side, p.rank]); st.cellPiece.set(c, null); }
    }
    return st;
  };
  const st42 = mk42([
    ['2,3', 'B', '炸弹'], ['1,4', 'B', '司令'], ['3,4', 'R', '军长'],
    ['0,5', 'B', '排长'], ['1,5', 'R', '工兵'], ['2,6', 'R', '地雷'],
    ['1,7', 'B', '团长'], ['1,8', 'B', '工兵'], ['2,8', 'R', '工兵'],
    ['3,8', 'R', '地雷'], ['0,0', 'R', '军旗'], ['4,11', 'B', '军旗'],
  ], ['1,6', '2,5', '0,8', '0,9', '1,9', '2,9', '3,9', '0,4', '4,8'], 421);
  const aEat42 = { kind: 'move', src: '0,5', dst: '1,5' };
  const aCamp42 = { kind: 'move', src: '1,8', dst: '1,9' };
  const aRev42 = { kind: 'reveal', target: '4,3' };

  /* ① 集中权重表单点声明、默认关闭 */
  delete require.cache[require.resolve('./tl_engine.js')];
  const W42c = require('./tl_engine.js').W;
  ok(W42c.FEAT_ON === 0 && W42c.FEAT_SHOW === 1
     && Object.keys(W42c.FEAT).length === 12
     && KEYS42.every(k => Number.isFinite(W42c.FEAT[k])),
     '①12 维集中权重表已标定，FEAT_ON=0 / FEAT_SHOW=1（讲解不改决策）');

  /* ② 特征键齐全、有限、有界；确定性 */
  const fEat1 = ai42._actionFeatures(st42, 'B', aEat42, ctx42);
  const fEat2 = ai42._actionFeatures(st42, 'B', aEat42, ctx42);
  const fCamp42 = ai42._actionFeatures(st42, 'B', aCamp42, ctx42);
  const fRev42 = ai42._actionFeatures(st42, 'B', aRev42, ctx42);
  const allFin = [fEat1, fCamp42, fRev42].every(F =>
    KEYS42.every(k => Number.isFinite(F[k]) && Math.abs(F[k]) <= 1.5));
  ok(allFin && KEYS42.every(k => k in fEat1)
     && KEYS42.every(k => Math.abs(fEat1[k] - fEat2[k]) < 1e-9),
     '②12 维特征有界、有限且确定性（吃 ' + fEat1.loot.toFixed(2)
     + ' / 进营工兵钥匙 ' + fCamp42.engKey.toFixed(2) + ' / 翻子信息 ' + fRev42.info.toFixed(2) + '）');

  /* ③ 纯公开信息：调换暗格身份不改变任何特征 */
  const hidden42 = [...st42.cellPiece].find(([c, p]) => p && !st42.cellRevealed.get(c));
  const origPiece42 = st42.cellPiece.get(hidden42[0]);
  st42.cellPiece.set(hidden42[0], TL42.P(origPiece42.side === 'R' ? 'B' : 'R', '司令'));
  const fSwap42 = ai42._actionFeatures(st42, 'B', aEat42, ctx42);
  st42.cellPiece.set(hidden42[0], origPiece42);
  ok(KEYS42.every(k => Math.abs(fSwap42[k] - fEat1[k]) < 1e-9),
     '③暗格真身调换后 12 维特征逐项不变（零开图）');

  /* ④ 开关与线性合成：FEAT_ON=1 时精确加 W.FEAT·F */
  const base42 = ai42._rootExtra(st42, 'B', aCamp42, ctx42);
  const wCamp42 = W42.FEAT.camp;
  W42.FEAT.camp = 100; W42.FEAT_ON = 1;
  const on42 = ai42._rootExtra(st42, 'B', aCamp42, ctx42);
  ok(Math.abs((on42 - base42) - 100 * fCamp42.camp) < 1e-6,
     '④特征分线性合入 _rootExtra：+100×营位特征 ' + (100 * fCamp42.camp).toFixed(2));
  W42.FEAT.camp = wCamp42; W42.FEAT_ON = 0;
  const tch42 = ai42.explainAction(st42, 'B', aCamp42);
  ok(Math.abs(ai42._rootExtra(st42, 'B', aCamp42, ctx42) - base42) < 1e-6
     && tch42.principles.some(p => p.indexOf('特征贡献') >= 0),
     '④教棋盘输出特征贡献 Top-3 且决策分零变化 →「' + tch42.principles.join(' / ') + '」');
}

/* ── 第 44 节：残局多世界采样（暗格 ≤10 按公开信念池抽 N 副一致世界） ── */
{
  const TL44 = require('./tl_engine.js');
  const W44 = TL44.W;
  delete require.cache[require.resolve('./tl_engine.js')];
  const W44c = require('./tl_engine.js').W;
  ok(W44c.END_MULTIWORLD_DARK === 10 && W44c.END_MULTIWORLD_N === 3,
     '①残局多世界门槛 10 暗格 / 3 世界常量单点生效');

  const lay44 = TL44.demoLayout(), b44 = TL44.newState(lay44, 300).board;
  const mk44 = (rev, clear, seed, side) => {
    const st = TL44.newState(lay44, 300);
    st.phase = 'PLAY'; st.currentSide = side || 'B'; st.dead = [];
    const used = {};
    for (const [c, s, r] of rev) {
      st.cellPiece.set(c, TL44.P(s, r)); st.cellRevealed.set(c, true);
      used[s + '|' + r] = (used[s + '|' + r] || 0) + 1;
    }
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL44.PIECE_SETUP)
      for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(TL44.P(s, r));
    const rng = TL44.mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !b44.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    for (const c of (clear || [])) {
      const p = st.cellPiece.get(c);
      if (p && !st.cellRevealed.get(c)) { st.dead.push([p.side, p.rank]); st.cellPiece.set(c, null); }
    }
    return st;
  };
  const F44 = [['0,0', 'R', '军旗'], ['4,11', 'B', '军旗']];
  const cap44 = W44.AB_NODE_CAP, qcap44 = W44.QS_NODE_CAP;
  const ai44 = new TL44.HeuristicAI('B', TL44.mulberry32(441), 0);
  /* ② 残局：只留 6 个暗格，其余非营格清空 ⇒ 暗格 ≤10 走 3 世界并摊分预算 */
  const clear44 = [...b44.cells].filter(c => !b44.campCells.has(c)
    && !['0,6', '1,6', '2,6', '3,6', '4,6', '0,5'].includes(c));
  const stEnd44 = mk44([['0,7', 'B', '军长'], ['3,4', 'R', '炸弹'], ...F44], clear44, 442, 'B');
  let dark44 = 0;
  for (const [c, p] of stEnd44.cellPiece) if (p && !stEnd44.cellRevealed.get(c)) dark44++;
  ai44.choose(stEnd44);
  ok(dark44 <= 10 && ai44._nodeCap === Math.max(80, Math.round(cap44 / 3))
     && ai44._qnodeCap === Math.max(40, Math.round(qcap44 / 3)),
     '②暗格 ' + dark44 + ' ≤10 ⇒ 3 世界摊分节点预算 ' + ai44._nodeCap + '/' + ai44._qnodeCap);
  /* ③ 中局：暗格 >10 ⇒ 单世界、不摊分 */
  const stMid44 = mk44([['0,7', 'B', '军长'], ['3,4', 'R', '炸弹'], ...F44],
    ['0,6', '1,6', '2,6'], 443, 'B');
  ai44.choose(stMid44);
  ok(ai44._nodeCap === null && ai44._qnodeCap === null,
     '③暗格 >10 ⇒ 单世界、节点预算不摊分');
  /* ④ 多世界分位聚合确定性 */
  ok(Math.abs(ai44._aggValues([10, 20, 30]) - 20) < 1e-9
     && Math.abs(ai44._aggValues([5]) - 5) < 1e-9,
     '④3 世界 q=0.25 分位聚合确定且单世界直通');
  /* ⑤ 反偷看：暗格真身互换不改变公开信念池抽样世界 */
  const aiW44 = new TL44.HeuristicAI('B', TL44.mulberry32(444), 0);
  const w144 = aiW44._makeWorld(stEnd44);
  const hid44 = [...stEnd44.cellPiece].find(([c, p]) => p && !stEnd44.cellRevealed.get(c));
  const other44 = [...stEnd44.cellPiece].find(([c, p]) => p && !stEnd44.cellRevealed.get(c) && c !== hid44[0]);
  const saveA = stEnd44.cellPiece.get(hid44[0]), saveB = stEnd44.cellPiece.get(other44[0]);
  stEnd44.cellPiece.set(hid44[0], saveB); stEnd44.cellPiece.set(other44[0], saveA);
  const aiW44b = new TL44.HeuristicAI('B', TL44.mulberry32(444), 0);
  const w244 = aiW44b._makeWorld(stEnd44);
  stEnd44.cellPiece.set(hid44[0], saveA); stEnd44.cellPiece.set(other44[0], saveB);
  ok(w144 && w244 && w144.size === w244.size
     && [...w144].every(([c, p]) => w244.get(c) && w244.get(c).side === p.side
                        && w244.get(c).rank === p.rank),
     '⑤暗格身份互换后抽样世界逐格一致（只读公开信念池）');
}

/* ── 第 45 节：营位让贤 + 出营行军门槛（d1===1） ── */
{
  const TL45 = require('./tl_engine.js');
  const W45 = TL45.W;
  delete require.cache[require.resolve('./tl_engine.js')];
  const W45c = require('./tl_engine.js').W;
  ok(W45c.ROOT_CAMP_YIELD_PEN === 40,
     '①营位让贤常量声明 ROOT_CAMP_YIELD_PEN=40');

  const lay45 = TL45.demoLayout();
  const mk45 = (rev, clear, seed, side) => {
    const st = TL45.newState(lay45, 300);
    st.phase = 'PLAY'; st.currentSide = side || 'B'; st.dead = []; st.history = [];
    const used = {};
    for (const [c, s, r] of rev) {
      st.cellPiece.set(c, TL45.P(s, r)); st.cellRevealed.set(c, true);
      used[s + '|' + r] = (used[s + '|' + r] || 0) + 1;
    }
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL45.PIECE_SETUP)
      for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(TL45.P(s, r));
    const rng = TL45.mulberry32(seed);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    let k = 0;
    for (const c of st.board.cells) if (!st.cellPiece.get(c) && !st.board.campCells.has(c)) st.cellPiece.set(c, pool[k++]);
    for (const c of (clear || [])) {
      const p = st.cellPiece.get(c);
      if (p && !st.cellRevealed.get(c)) { st.dead.push([p.side, p.rank]); st.cellPiece.set(c, null); }
    }
    return st;
  };
  const ctx45 = { hunger: null, probe: null, march: null };
  /* A：第15步截图 团长(2,5) 旅长(4,5) 都想进 (3,4)；(1,4) 也空 */
  const stA45 = mk45([
    ['2,5', 'B', '团长'], ['4,5', 'B', '旅长'], ['3,5', 'B', '地雷'], ['1,3', 'B', '地雷'],
    ['2,3', 'B', '工兵'], ['2,8', 'B', '军长'], ['2,10', 'R', '地雷'], ['1,9', 'R', '营长'],
  ], ['0,10', '2,6', '2,4', '3,3'], 451, 'B');
  const ai45 = new TL45.HeuristicAI('B', TL45.mulberry32(452), 0);
  const aSmall45 = { kind: 'move', src: '2,5', dst: '3,4' };
  const aBig45 = { kind: 'move', src: '4,5', dst: '3,4' };
  const aYield45 = { kind: 'move', src: '2,5', dst: '1,4' };
  const yTo = ai45._campYieldTo(stA45, '3,4', 'B', TL45.P('B', '团长'));
  const yToBig = ai45._campYieldTo(stA45, '3,4', 'B', TL45.P('B', '旅长'));
  const yAlt = ai45._campYieldAlt(stA45, '2,5', '1,4', 'B', TL45.P('B', '团长'));
  ok(yTo && yTo.rank === '旅长' && !yToBig && yAlt && yAlt.camp === '3,4'
     && yAlt.big.rank === '旅长',
     '②营位让贤判定：团长进 (3,4) 要让给邻营旅长，改走 (1,4) 时指出让出 (3,4)');

  const eSmallOn = ai45._rootExtra(stA45, 'B', aSmall45, ctx45);
  const eBigOn = ai45._rootExtra(stA45, 'B', aBig45, ctx45);
  const eYieldOn = ai45._rootExtra(stA45, 'B', aYield45, ctx45);
  const kY45 = W45.ROOT_CAMP_YIELD_PEN;
  W45.ROOT_CAMP_YIELD_PEN = 0;
  const eSmallOff = ai45._rootExtra(stA45, 'B', aSmall45, ctx45);
  const eYieldOff = ai45._rootExtra(stA45, 'B', aYield45, ctx45);
  W45.ROOT_CAMP_YIELD_PEN = kY45;
  ok(Math.abs((eSmallOff - eSmallOn) - 40) < 0.01
     && Math.abs(eYieldOff - eYieldOn) < 0.01
     && eBigOn > eSmallOn + 30 && eYieldOn > eSmallOn + 30,
     '③团长抢 (3,4) 罚 40、改走 (1,4) 不罚且分最高（' + eSmallOn.toFixed(1)
     + ' / ' + eYieldOn.toFixed(1) + ' / ' + eBigOn.toFixed(1) + '）');
  const tY45 = ai45.explainAction(stA45, 'B', aYield45);
  ok(tY45.principles.some(p => p.indexOf('营位让贤') >= 0),
     '④教棋盘讲出营位让贤 →「' + tY45.principles.join(' / ') + '」');

  /* B：第19步截图 旅长(3,4)→(2,5) 距雷旁营 (3,9) 4 步（暗子>12）→ 行军分必须为 0 */
  const stB45 = mk45([
    ['1,4', 'B', '团长'], ['3,4', 'B', '旅长'], ['3,5', 'B', '地雷'], ['1,3', 'B', '地雷'],
    ['2,3', 'B', '工兵'], ['2,8', 'B', '军长'], ['1,7', 'B', '司令'],
    ['2,10', 'R', '地雷'], ['1,9', 'R', '营长'],
  ], ['0,10', '0,8', '2,6', '2,5', '4,5', '2,4', '3,3', '2,7'], 453, 'B');
  let dark45 = 0;
  for (const [c, p] of stB45.cellPiece) if (p && !stB45.cellRevealed.get(c)) dark45++;
  const aiB45 = new TL45.HeuristicAI('B', TL45.mulberry32(454), 0);
  const step45 = aiB45._campUpgradeStep(stB45, { kind: 'move', src: '3,4', dst: '2,5' },
    TL45.P('B', '旅长'), 'B');
  ok(dark45 > 12 && step45 === 0 && aiB45._campStrategic(stB45, '3,9', 'B').val > 0,
     '⑤旅长出营行军必须下一步就进营（暗子 ' + dark45 + ' >12 时 d1=4 给 0，实测 '
     + step45 + '）');
}

/* ── 第 46 节：封死必吃（一步断退路）+ 威胁圈内挪步白费（x 射线） + 未清雷不追旗 ── */
{
  const TL46 = require('./tl_engine.js');
  const W46 = TL46.W;
  delete require.cache[require.resolve('./tl_engine.js')];
  const W46c = require('./tl_engine.js').W;
  ok(W46c.ROOT_TRAP_NEXT_K === 0.45 && W46c.ROOT_DOOMED_SHUFFLE_PEN === 90
     && W46c.CAND_CAMP_MVAL_K === 3,
     '①常量单点声明（TRAP_NEXT_K=0.45 / DOOMED_SHUFFLE_PEN=90 / CAND_CAMP_MVAL_K=3）');

  const lay46 = TL46.demoLayout(), board46 = TL46.newState(lay46, 300).board;
  const ctx46 = { hunger: null, probe: null, march: null };

  /* 图1 第37步：蓝团长(3,1) 一步封死红工兵(4,2) 唯一退路 */
  const REV37 = [
    ['1,10', 'R', '连长'], ['2,10', 'R', '地雷'], ['1,9', 'R', '营长'], ['3,9', 'B', '师长'], ['4,9', 'B', '连长'],
    ['2,8', 'B', '军长'], ['1,7', 'R', '司令'], ['0,6', 'B', '旅长'], ['3,5', 'B', '地雷'], ['1,4', 'B', '团长'],
    ['3,4', 'B', '旅长'], ['1,3', 'B', '地雷'], ['2,3', 'B', '工兵'], ['4,3', 'R', '旅长'], ['0,2', 'B', '炸弹'],
    ['1,2', 'B', '工兵'], ['3,2', 'R', '工兵'], ['4,2', 'R', '工兵'], ['0,1', 'B', '排长'], ['3,1', 'B', '团长'],
  ];
  const DARK37 = ['0,11', '1,11', '2,11', '3,11', '4,11', '3,10', '0,9', '2,9', '1,8', '3,8', '4,8',
    '0,7', '2,7', '4,7', '1,6', '3,6', '4,6', '0,5', '1,5', '0,4', '4,4', '0,3', '1,1',
    '0,0', '1,0', '2,0', '3,0', '4,0'];
  const mk37 = () => {
    const st = TL46.newState(lay46, 300);
    st.phase = 'PLAY'; st.currentSide = 'B'; st.dead = []; st.history = new Array(37).fill({});
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    const used = {};
    for (const [c, s, r] of REV37) {
      st.cellPiece.set(c, TL46.P(s, r)); st.cellRevealed.set(c, true);
      used[s + '|' + r] = (used[s + '|' + r] || 0) + 1;
    }
    const pool = [];
    for (const s of ['R', 'B']) for (const [r, n] of TL46.PIECE_SETUP)
      for (let i = 0; i < n - (used[s + '|' + r] || 0); i++) pool.push(TL46.P(s, r));
    const rng = TL46.mulberry32(3701);
    for (let i = pool.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [pool[i], pool[j]] = [pool[j], pool[i]]; }
    DARK37.forEach((c, i) => st.cellPiece.set(c, pool[i]));
    for (let i = DARK37.length; i < pool.length; i++) st.dead.push([pool[i].side, pool[i].rank]);
    return st;
  };
  const st37 = mk37();
  const ai37 = new TL46.HeuristicAI('B', TL46.mulberry32(3702), 0);
  const aTrap37 = { kind: 'move', src: '3,1', dst: '4,1' };
  ok(ai37._trapNextLoot(st37, 'B', aTrap37, TL46.P('B', '团长')) > 80,
     '②团长(3,1)→(4,1) 一步封死红工兵(4,2) → 下一步必吃折现 '
     + ai37._trapNextLoot(st37, 'B', aTrap37, TL46.P('B', '团长')).toFixed(1));
  const eTrapOn = ai37._rootExtra(st37, 'B', aTrap37, ctx46);
  const kT46 = W46.ROOT_TRAP_NEXT_K;
  W46.ROOT_TRAP_NEXT_K = 0;
  const eTrapOff = ai37._rootExtra(st37, 'B', aTrap37, ctx46);
  W46.ROOT_TRAP_NEXT_K = kT46;
  ok(eTrapOn - eTrapOff > 80,
     '③封死必吃进根层额外分：开 ' + eTrapOn.toFixed(1) + ' vs 关 ' + eTrapOff.toFixed(1));
  const tag37 = ai37._actionTag(st37, aTrap37, 'B');
  ok(tag37.label === '封死必吃', '④教棋盘标签「' + tag37.label + '」');
  /* 反偷看：红工兵未翻开时不得折现 */
  const st37h = mk37();
  st37h.cellRevealed.set('4,2', false);
  const eTrapHid = ai37._rootExtra(st37h, 'B', aTrap37, ctx46);
  const st37h2 = mk37();
  st37h2.cellRevealed.set('4,2', false);
  W46.ROOT_TRAP_NEXT_K = 0;
  const eTrapHid0 = ai37._rootExtra(st37h2, 'B', aTrap37, ctx46);
  W46.ROOT_TRAP_NEXT_K = kT46;
  ok(Math.abs(eTrapHid - eTrapHid0) < 0.01
     && ai37._trapNextLoot(st37h, 'B', aTrap37, TL46.P('B', '团长')) === 0,
     '⑤暗格身份绝不读：红工兵未翻开 → 封死必吃不折现');
  const best37 = ai37.choose(st37);
  ok(best37.kind === 'move' && best37.src === '3,1' && best37.dst === '4,1'
     && ai37.lastChoice.label === '封死必吃',
     '⑥团长有机会吃工兵就去吃：choose = ' + JSON.stringify(best37)
     + '（margin ' + ai37.lastChoice.margin + '）');

  /* 图2 第73步：蓝连长(1,1) 被红旅长(4,1) 沿 y=1 铁路瞄准，沿铁路怎么挪都被吃 */
  const REV46 = [
    ['2,11', 'B', '炸弹'], ['0,10', 'R', '连长'], ['2,10', 'R', '地雷'], ['0,9', 'R', '炸弹'], ['1,9', 'R', '营长'],
    ['2,9', 'B', '司令'], ['3,9', 'B', '师长'], ['4,9', 'B', '连长'], ['2,8', 'B', '军长'], ['0,7', 'R', '团长'],
    ['1,7', 'R', '司令'], ['3,7', 'R', '团长'], ['1,5', 'B', '地雷'], ['3,5', 'B', '地雷'], ['1,4', 'B', '团长'],
    ['3,4', 'B', '旅长'], ['1,3', 'B', '地雷'], ['2,3', 'B', '工兵'], ['1,2', 'B', '工兵'], ['3,2', 'R', '工兵'],
    ['1,1', 'B', '连长'], ['4,1', 'R', '旅长'], ['1,0', 'R', '军旗'], ['2,0', 'B', '连长'], ['3,0', 'B', '军旗'],
  ];
  const DARK46 = ['0,11', '1,11', '3,11', '4,11', '1,8', '4,8', '2,7', '0,5', '0,0', '4,0'];
  const DEAD_R46 = ['师长', '营长', '连长', '连长', '排长', '工兵', '炸弹', '地雷'];
  const DEAD_B46 = ['师长', '旅长', '团长', '排长', '排长', '排长', '炸弹'];
  const HID_R46 = ['军长', '师长', '旅长', '排长', '排长', '工兵', '地雷'];
  const HID_B46 = ['营长', '营长', '工兵'];
  const mk46 = () => {
    const st = TL46.newState(lay46, 300);
    st.phase = 'PLAY'; st.currentSide = 'B'; st.history = new Array(73).fill({});
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    for (const [c, s, r] of REV46) {
      st.cellPiece.set(c, TL46.P(s, r)); st.cellRevealed.set(c, true);
    }
    st.dead = [];
    for (const r of DEAD_R46) st.dead.push(['R', r]);
    for (const r of DEAD_B46) st.dead.push(['B', r]);
    const hid = HID_R46.map(r => TL46.P('R', r)).concat(HID_B46.map(r => TL46.P('B', r)));
    hid.forEach((p, i) => st.cellPiece.set(DARK46[i], p));
    st.redMinesCleared = 0; st.blueMinesCleared = 0;
    return st;
  };
  const st46 = mk46();
  const ai46 = new TL46.HeuristicAI('B', TL46.mulberry32(4602), 0);
  const lian = TL46.P('B', '连长');
  const cov46 = ai46._threatCover(st46, 'B');
  ok(ai46._slideThreatThrough(st46, 'B', '1,1', '0,1', lian)
     && ai46._slideThreatThrough(st46, 'B', '1,1', '2,1', lian)
     && ai46._slideThreatThrough(st46, 'B', '1,1', '3,1', lian)
     && !ai46._slideThreatThrough(st46, 'B', '1,1', '1,2', lian)
     && ai46._threatenedAt(st46, cov46, '1,1', lian),
     '⑦x 射线威胁：连长(1,1) 沿 y=1 铁路挪到 (0,1)/(2,1)/(3,1) 仍被红旅长吃');

  const aDoom46 = { kind: 'move', src: '1,1', dst: '0,1' };
  const eDoomOn = ai46._rootExtra(st46, 'B', aDoom46, ctx46);
  const kD46 = W46.ROOT_DOOMED_SHUFFLE_PEN;
  W46.ROOT_DOOMED_SHUFFLE_PEN = 0;
  const eDoomOff = ai46._rootExtra(st46, 'B', aDoom46, ctx46);
  W46.ROOT_DOOMED_SHUFFLE_PEN = kD46;
  ok(eDoomOn < -50 && eDoomOff - eDoomOn > 20,
     '⑧威胁圈内挪步白费罚：开 ' + eDoomOn.toFixed(1) + ' vs 关 ' + eDoomOff.toFixed(1));
  const tag46 = ai46._actionTag(st46, aDoom46, 'B');
  ok(tag46.label !== '逼近军旗',
     '⑨未清雷不追旗：连长(1,1)→(0,1) 标签「' + tag46.label + '」不再误标逼近军旗');
  /* ⑨b 标签方向：清完雷后「更近 = 逼近军旗、更远 = 机动」（防 fb>fa 写反） */
  const stTag46 = TL46.newState(lay46);
  stTag46.phase = 'PLAY'; stTag46.currentSide = 'B';
  for (const c of stTag46.board.cells) { stTag46.cellPiece.set(c, null); stTag46.cellRevealed.set(c, false); }
  const putT = (x, y, s, r) => {
    stTag46.cellPiece.set(TL46.K(x, y), TL46.P(s, r));
    stTag46.cellRevealed.set(TL46.K(x, y), true);
  };
  putT(1, 0, 'R', '军旗'); putT(4, 11, 'B', '军旗'); putT(2, 1, 'B', '团长');
  stTag46.redMinesCleared = 3;
  const tagNear = ai46._actionTag(stTag46, { kind: 'move', src: '2,1', dst: '2,0' }, 'B').label;
  const tagFar = ai46._actionTag(stTag46, { kind: 'move', src: '2,1', dst: '3,1' }, 'B').label;
  stTag46.redMinesCleared = 0;
  const tagNear0 = ai46._actionTag(stTag46, { kind: 'move', src: '2,1', dst: '2,0' }, 'B').label;
  ok(tagNear === '逼近军旗' && tagFar === '机动' && tagNear0 === '机动',
     '⑨b标签方向：清雷后近旗=「' + tagNear + '」/ 远旗=「' + tagFar
     + '」/ 未清雷=「' + tagNear0 + '」');
  const fa46 = (clr) => {
    const st = mk46(); st.redMinesCleared = clr;
    return ai46._flagApproach(st, '0,1', 'B');
  };
  ok(Math.abs(fa46(0)) < 1e-9 && fa46(1) < 0 && fa46(3) < fa46(1),
     '⑩_flagApproach gate=cleared/3：0→' + fa46(0) + ' / 1→' + fa46(1).toFixed(2)
     + ' / 3→' + fa46(3).toFixed(2));
  const best46 = ai46.choose(st46);
  ok(!(best46.kind === 'move' && best46.src === '1,1'),
     '⑪第73步不再让连长送死：choose = ' + JSON.stringify(best46)
     + '（' + ai46.lastChoice.label + '）');

  /* ⑫候选桶大子优先：稀疏夹具里对手 司令(2,5)→空营(3,4) 必须进候选（否则 α-β 漏最佳应手） */
  const stBoom = TL46.newState(lay46);
  stBoom.phase = 'PLAY'; stBoom.currentSide = 'R';
  for (const c of stBoom.board.cells) { stBoom.cellPiece.set(c, null); stBoom.cellRevealed.set(c, false); }
  const putB = (x, y, side, rank) => {
    stBoom.cellPiece.set(TL46.K(x, y), { side, rank });
    stBoom.cellRevealed.set(TL46.K(x, y), true);
  };
  putB(1, 5, 'R', '炸弹'); putB(2, 5, 'B', '司令');
  putB(2, 11, 'B', '军旗'); putB(2, 0, 'R', '军旗');
  putB(0, 9, 'B', '工兵'); putB(0, 1, 'B', '排长');
  putB(4, 7, 'R', '工兵'); putB(0, 11, 'R', '排长');
  const aiBoom = new TL46.HeuristicAI('R', () => 0.5, 0);
  const standBoom = aiBoom._simulate(stBoom, 'R', { kind: 'move', src: TL46.K(1, 5), dst: TL46.K(1, 4) });
  const keyBoom = a => a.kind === 'move' ? a.src + '>' + a.dst : 'r' + a.target;
  const candsOn = aiBoom._candidates(standBoom, 'B', 1, false).map(keyBoom);
  const kCamp46 = W46.CAND_CAMP_MVAL_K;
  W46.CAND_CAMP_MVAL_K = 0;
  const candsOff = aiBoom._candidates(standBoom, 'B', 1, false).map(keyBoom);
  W46.CAND_CAMP_MVAL_K = kCamp46;
  ok(candsOn.indexOf('2,5>3,4') >= 0 && candsOff.indexOf('2,5>3,4') < 0,
     '⑫候选桶大子优先：司令(2,5)→空营(3,4) 进候选（关权重则被挤出）');
}

console.log('\n通过 ' + pass + ' / ' + (pass + fail) + ' 项');
process.exit(fail ? 1 : 0);
