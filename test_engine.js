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

/* 2) 连续两次同色定色；探色永久翻明（初始信息库） */
{
  const st = newState(demoLayout());
  initialSetup(st, mulberry32(7));
  const reds = [...st.board.cells].filter(c => { const p = st.cellPiece.get(c); return p && p.side === 'R'; });
  applyAction(st, 'R', { kind: 'reveal', target: reds[0] });
  ok(st.phase === 'SETUP', '只翻一张不定色');
  ok(st.cellRevealed.get(reds[0]) === true, '探色永久翻明（定色瞬间即初始信息库）');
  endOfTurn(st);
  applyAction(st, 'B', { kind: 'reveal', target: reds[1] });
  ok(st.phase === 'PLAY', '连续两次同色 → 进入 PLAY');
  endOfTurn(st);
  ok(st.currentSide === 'R', '定色后红方先手');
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
  let placed = 0;                                              // 撒 20 颗暗子模拟开局
  for (const c of st.board.cells) {
    if (placed >= 20) break;
    if (c === TL.K(0,2) || TL.isCamp(st.board, c)) continue;
    st.cellPiece.set(c, { side: placed % 2 ? 'B' : 'R', rank: '排长' });
    placed++;
  }
  // 注(10-16 第二轮)：原来只撒暗子，蓝方**一个明子都没有** → 它一步都走不了
  //   → 任何着法的搜索值都是 +1e6（立即判胜），这条断言其实是靠候选顺序"碰巧"过的。
  //   候选：checkStrengthWin 只要任一方还有工兵/炸弹就跳过裁决，所以这里放工兵。
  //   放在战场另一头（离我方雷区 y≈0 足够远），不会触发 EVAL_MINE_THREAT 干扰本项。
  st.cellPiece.set(TL.K(4, 11), { side: 'B', rank: '工兵' });
  st.cellRevealed.set(TL.K(4, 11), true);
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
    put(3,9,'R','工兵'); put(0,9,'B','工兵');  // 留工兵避免触发子力判和裁决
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
  const ms = Date.now() - t0;
  ok(ms < 2500, '中局单步搜索 < 2.5s（实测 ' + ms + 'ms）');
  const acts = legalActions(st, 'R');
  const legal = acts.some(x => x.kind === a1.kind && (x.target || x.dst) === (a1.target || a1.dst)
    && (x.src === a1.src));
  ok(legal, '搜索产物是合法动作（' + JSON.stringify(a1) + '）');
  const a2 = (new TL.HeuristicAI('R', TL.mulberry32(9), 0)).choose(st);
  ok(JSON.stringify(a1) === JSON.stringify(a2), 'temperature=0 搜索确定性：两次同选');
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

/* 27) 反排雷：敌方已明工兵逼近我方雷区 → 走位加分 + 叶子评估预警（技巧七：残局先保雷） */
{
  const mk = (engY) => {
    const st = newState(demoLayout());
    st.phase = 'PLAY'; st.currentSide = 'R';
    for (const c of st.board.cells) { st.cellPiece.set(c, null); st.cellRevealed.set(c, false); }
    st.redMinesCleared = 0;   // 红方(我)雷未清 → 需保雷
    // 我方（红）司令在右中腹，远离自家雷区（y=0 附近）
    st.cellPiece.set(TL.K(4, 5), { side: 'R', rank: '司令' });  st.cellRevealed.set(TL.K(4, 5), true);
    // 敌方（蓝）工兵：engY 控制离我方雷区(y≈0)的远近
    st.cellPiece.set(TL.K(2, engY), { side: 'B', rank: '工兵' }); st.cellRevealed.set(TL.K(2, engY), true);
    // 各留一个不可动/无关子，避免"无子可动"判负干扰
    st.cellPiece.set(TL.K(0, 6), { side: 'R', rank: '地雷' });  st.cellRevealed.set(TL.K(0, 6), true);
    st.cellPiece.set(TL.K(4, 6), { side: 'B', rank: '地雷' });  st.cellRevealed.set(TL.K(4, 6), true);
    return st;
  };
  const ai = new TL.HeuristicAI('R', () => 0.5, 0);
  // 敌工兵贴着我雷区（y=1）：向它靠拢应得正分，远离应不得分
  const st = mk(1);
  const near = ai._mineDefense(st, TL.K(4, 5), TL.K(3, 5), st.cellPiece.get(TL.K(4, 5)));  // 更近(到(2,1)距离6)
  const away = ai._mineDefense(st, TL.K(4, 5), TL.K(4, 7), st.cellPiece.get(TL.K(4, 5)));  // 更远
  ok(near > 0 && near > away, '反排雷：向逼近的敌工兵靠拢加分（近=' + Math.round(near) + ' > 远=' + Math.round(away) + '）');
  // 叶子评估：敌工兵贴近我雷区 → 我的局面分更低
  const stNear = mk(1), stFar = mk(9);
  ok(ai._evaluate(stNear) < ai._evaluate(stFar),
     '反排雷：敌工兵贴我雷区时评估更低（' + Math.round(ai._evaluate(stNear)) + ' < ' + Math.round(ai._evaluate(stFar)) + '）');
  // 我雷已清完 → 不再有防御项
  const stDone = mk(1); stDone.redMinesCleared = 3;
  ok(ai._mineDefense(stDone, TL.K(4, 5), TL.K(3, 5), stDone.cellPiece.get(TL.K(4, 5))) === 0,
     '反排雷：我方雷清完后不再触发（避免无效走位）');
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
  put(4, 2, 'R', '工兵');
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
  ok(vJit < vLov, '营间空挪应比离营进公路分低（jit=' + Math.round(vJit) + ' < leave=' + Math.round(vLov) + '）');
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
    put(0, 9, 'B', '工兵'); put(0, 1, 'B', '工兵');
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
   *   AI 侧必须给正分，否则残局抱着炸弹不拆最后一颗雷。 */
  ok(combat(P('R', BOMB), P('B', MINE)) === 'X', '引擎：炸弹撞雷 = 双亡');
  const ai = new TL.HeuristicAI('R', mulberry32(11), 0);
  const sc = newState(demoLayout());
  for (const c of sc.board.cells) { sc.cellPiece.set(c, null); sc.cellRevealed.set(c, false); }
  sc.phase = 'PLAY'; sc.currentSide = 'R';
  const vBombMine = ai._scoreCombat(sc, P('R', BOMB), P('B', MINE));
  ok(vBombMine > 0, 'AI：炸弹炸雷给正分 ' + vBombMine + '（旧实现 -200）');
  sc.blueMinesCleared = 2;
  ok(ai._scoreCombat(sc, P('R', BOMB), P('B', MINE)) > vBombMine,
     '炸弹炸掉最后一颗雷（旗门大开）额外加分');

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
  // 营→营不得吃到逼近导向：在 (0,2) 放一颗明雷 —— 没有门槛时 工兵(2,3)→(1,2)
  //   会拿到 approach=(3-1)×34=+68，足以倒贴 JITTER+CENTER 罚分。门槛必须拦住它。
  const sMine = mkC('2,3');
  sMine.cellPiece.set('0,2', P('B', MINE));
  sMine.cellRevealed.set('0,2', true);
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

console.log('\n通过 ' + pass + ' / ' + (pass + fail) + ' 项');
process.exit(fail ? 1 : 0);
