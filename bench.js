/* ═══════════════════════════════════════════════════════════════════════════
 * 对弈基准（10-21 第八轮 P1-4）
 *
 * 之前调参的数据来源写死在注释里：
 *     // 实测 4 局 585 步：进营 97 次、出营 91 次 —— 几乎 1:1
 *     // 头对头实测：16 局净 −4，未见收益
 * 手工、小样本、不可复现。而权重表有 70+ 个键，靠这种数据必然停在局部最优。
 *
 * 这个脚本把「胜率 + 95% 置信区间 + 平均步数 + 和棋率」做成一行命令，
 * pairwise 双色各半（先手优势被对消），并用 Wilson score interval 给置信区间 ——
 * 比起 Wald 区间（p±1.96√(p(1−p)/n)），Wilson 在 n 小、p 靠近 0/1 时不会跑出 [0%, ...]
 * 这种越界废区间，而我们一次也就跑几十上百局，正好落在它的适用场景里。
 *
 * 用法：
 *   node bench.js [每色局数=50] [each|matched] [--vs <模块>] [--feat NAME=ON[:OFF]] [--json]
 *
 *   node bench.js 50                          # 新版 vs 冻结基线，每色 50 局
 *   node bench.js 30 --feat ROOT_TACTIC_BIAS=12:0
 *                                              # 单项权重的自对拍（红开机、蓝开 OFF）
 *   node bench.js 20 --vs ./_engine_prev.js    # 指定任意对手
 *
 * ⚠ 复现性：默认把 AB_TIME_MS 拉满、让节点预算成为唯一约束。
 *   用墙钟预算时同 seed 在不同机器负载下会走出完全不同的棋（MEMORY 记过这条）。
 * ═══════════════════════════════════════════════════════════════════════════ */
const argv = process.argv.slice(2);
const arg = (k, dflt) => {
  const i = argv.indexOf('--' + k);
  return i >= 0 ? argv[i + 1] : dflt;
};
const N = parseInt(argv[0] || '50', 10);
const BUDGET = (argv[1] && !argv[1].startsWith('--')) ? argv[1] : 'each';
const VS = arg('vs', './tl_engine_base.js');
const FEAT = arg('feat', '');
const JSON_OUT = argv.includes('--json');

const A = require('./tl_engine.js');          // 新版（被测）
const B = require(VS);                        // 对手（默认冻结基线）
const SAME = VS === './tl_engine.js';

/* 预算对齐：墙钟预算会让同 seed 不可复现 ⇒ 一律拉满，只留节点预算作为约束 */
for (const E of [A.W, B.W]) {
  if (BUDGET === 'matched') { E.AB_TIME_MS = 60; E.AB_NODE_CAP = 900; E.QS_NODE_CAP = 500; }
  else E.AB_TIME_MS = 1e9;
}

/* ── 单项特征 A/B：红方 ON、蓝方 OFF（利用 W 是模块级共享常量） ── */
let FEAT_NAME = null, FEAT_ON = null, FEAT_OFF = null;
if (FEAT) {
  const m = FEAT.match(/^([A-Z_0-9]+)=(-?[\d.]+)(?::(-?[\d.]+))?$/);
  if (!m) { console.error('--feat 格式应为 NAME=ON[:OFF]，收到', FEAT); process.exit(2); }
  FEAT_NAME = m[1]; FEAT_ON = +m[2]; FEAT_OFF = m[3] !== undefined ? +m[3] : 0;
  for (const E of [A.W, B.W]) if (E[FEAT_NAME] === undefined) {
    console.error(`W 里没有 ${FEAT_NAME}（别拼错权重名，重复键守卫帮不了这个）`); process.exit(2);
  }
  B.W[FEAT_NAME] = FEAT_OFF;                 // 对手侧固定 OFF
}

function playGame(seed, newIsRed) {
  /* 新版/对手 duties 由 newIsRed 决定；返回值含 winner + plies + 结束原因 */
  const st = A.newState(A.demoLayout(), 300);
  A.initialSetup(st, A.mulberry32(seed * 7919 + 13));
  const mkNew = (side) => new A.HeuristicAI(side, A.mulberry32(seed * 2 + (side === 'R' ? 1 : 2)), 0);
  const mkOld = (side) => new B.HeuristicAI(side, B.mulberry32(seed * 2 + (side === 'R' ? 1 : 2)), 0);
  const Ai = (side) => {
    const isNew = (side === 'R') === newIsRed;
    return isNew ? mkNew(side) : mkOld(side);
  };
  const red = Ai('R'), blue = Ai('B');
  let plies = 0;
  for (let i = 0; i < 700; i++) {
    if (st.winner || st.draw) break;
    const side = st.currentSide;
    const who = side === 'R' ? red : blue;
    if (FEAT_NAME) A.W[FEAT_NAME] = ((side === 'R') === newIsRed) ? FEAT_ON : FEAT_OFF;
    const act = who.choose(st);
    if (!act) { st.winner = side === 'R' ? 'B' : 'R'; st.winReason = 'nomove'; break; }
    const r = A.applyAction(st, side, act);
    if (!r.ok) {
      // 非法动作 = 引擎规则不一致（见 _inv.js 不变量 A）。benchmark 里必须看得见。
      console.error('[bench] 非法动作 →', { seed, side, act, msg: r.msg });
      st.winner = side === 'R' ? 'B' : 'R'; st.winReason = 'illegal'; break;
    }
    plies++;
    if (!st.winner && !st.draw) A.endOfTurn(st);
  }
  if (FEAT_NAME) { A.W[FEAT_NAME] = FEAT_OFF; B.W[FEAT_NAME] = FEAT_OFF; }
  return { winner: st.winner, reason: st.winReason || (st.draw ? 'draw' : 'cap'), plies };
}

/* Wilson score interval（95%）—— 小样本、p 靠边时比 Wald 稳 */
function wilson(w, n, z = 1.96) {
  if (n === 0) return [0, 1];
  const p = w / n, d = 1 + z * z / n;
  const c = (p + z * z / (2 * n)) / d;
  const h = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}

const t0 = Date.now();
let newWin = 0, oldWin = 0, draw = 0, pliesSum = 0;
const reasons = {};
/* 逐局进度输出（10-21 补）：第一版跑满才打印一行，9 小时都看不出跑到第几局、
 * 也分不清是慢还是卡死。现在每局打到 stderr 并且 flush（stdout 重定向时是块缓冲的）。 */
const prog = (s) => process.stderr.write(s + '\n');
for (let s = 1; s <= N; s++) {
  for (const newIsRed of [true, false]) {
    const tg = Date.now();
    const { winner, reason, plies } = playGame(s, newIsRed);
    const newSide = newIsRed ? 'R' : 'B';
    if (!winner || winner === 'draw') draw++;
    else if (winner === newSide) newWin++;
    else oldWin++;
    pliesSum += plies;
    reasons[reason] = (reasons[reason] || 0) + 1;
    const elapsed = ((Date.now() - t0) / 1000).toFixed(0);
    prog(`[bench] seed ${s} ${newIsRed ? 'new=R' : 'new=B'} → ${winner || 'draw'}` +
         ` (${reason}, ${plies} plies, ${((Date.now() - tg) / 1000).toFixed(1)}s)` +
         `  累计 ${newWin}-${oldWin}-${draw}  ${elapsed}s`);
  }
}
const n = N * 2;
const decided = newWin + oldWin;
/* ⚠ 两个口径的 CI 必须各用自己的分母：含和用 n，去和用 decided。
 *   （第一版把 scoreRate 用 n、CI 用 n-draw，混着算会给出对不上的数字。） */
const [lo, hi] = wilson(newWin, n);
const [lo2, hi2] = wilson(newWin, decided);
const secs = ((Date.now() - t0) / 1000).toFixed(0);

const res = {
  vs: VS, budget: BUDGET, games: n, newWin, oldWin, draw,
  scoreRate: +(newWin / n).toFixed(3),
  winRateExDraw: decided ? +(newWin / decided).toFixed(3) : null,
  ci95: [+lo.toFixed(3), +hi.toFixed(3)],
  ci95_exDraw: decided ? [+lo2.toFixed(3), +hi2.toFixed(3)] : null,
  drawRate: +(draw / n).toFixed(3),
  avgPlies: +(pliesSum / n).toFixed(1),
  reasons, seconds: +secs,
  net: newWin - oldWin,
};
/* 显著性判据：先看去和口径的 Wilson CI 是否整体跨过 50%，再要求最少的决出局数。
 * 注意 4 胜 0 负这种小样本 CI 是 [51%, 100%] 级别的 —— 所以下限门槛不能太低。 */
const sig = decided >= 10 && (lo2 > 0.5 || hi2 < 0.5);
res.verdict = sig ? '显著' : (decided < 20 ? '样本不足' : '不显著（=噪声）');

if (JSON_OUT) console.log(JSON.stringify(res, null, 2));
else {
  console.log(`=== bench: tl_engine.js vs ${VS} (预算=${BUDGET}) ===` +
    (FEAT_NAME ? `\n   单项特征 ${FEAT_NAME} = ${FEAT_ON} vs ${FEAT_OFF}` : ''));
  console.log(`局数 ${n}（每色各半）`);
  console.log(`胜负和  ${newWin} - ${oldWin} - ${draw}   净 ${res.net >= 0 ? '+' : ''}${res.net}`);
  console.log(`胜率(含和) ${(res.scoreRate * 100).toFixed(1)}%   95%CI [${(lo * 100).toFixed(1)}%, ${(hi * 100).toFixed(1)}%]`);
  console.log(`胜率(去和) ${decided ? (res.winRateExDraw * 100).toFixed(1) + '%' : '—'}   ` +
    `95%CI [${(lo2 * 100).toFixed(1)}%, ${(hi2 * 100).toFixed(1)}%]`);
  console.log(`和棋率 ${(res.drawRate * 100).toFixed(1)}%   平均 ${res.avgPlies} plies`);
  console.log(`结束原因`, reasons);
  console.log(`结论：${res.verdict}   (${secs}s)`);
}
