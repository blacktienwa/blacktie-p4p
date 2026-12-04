// Reads the sheet's finished numbers and shapes them into one person's dashboard view. No money math happens here.
import { TAB } from './tabs.js';
import { buildCafeView, computeBalances, pendingByBank } from './cafe.js';

const q = (t) => `'${t}'`;
const num = (v) => (typeof v === 'number' ? v : Number(v) || 0);
const str = (v) => String(v ?? '');
const norm = (v) => str(v).trim().toLowerCase();

// Results / history columns (A..Q)
const R = { name: 0, base: 1, hours: 2, ot: 3, basePay: 4, gross: 5, cards: 6, net: 7, over: 8, bankBegin: 9, room: 10, toBank: 11, draw: 12, bonusPaid: 13, deficit: 14, bankEnd: 15, total: 16 };
const summary = (r) => Object.fromEntries(Object.entries(R).slice(1).map(([k, i]) => [k, num(r[i])]));
const payout = (r) => ({ job: num(r[0]), employee: str(r[1]), period: str(r[2]), budgetHours: r[3] === '' || r[3] === undefined ? null : num(r[3]), pool: num(r[4]), hours: num(r[5]), totalHours: num(r[6]), share: num(r[7]), rate: num(r[8]), earned: num(r[9]), cards: num(r[10]), net: num(r[11]), flag: str(r[12]) });

let cache = null;
export async function loadData(sh, now = Date.now(), ttlMs = 60000) {
  if (cache && now - cache.at < ttlMs) return cache.data;
  const g = (range) => sh.get(range);
  const [emp, periods, prev, pay, jobs, hist, payHist, ledger, cards, settings] = await Promise.all([
    g(`${q(TAB.emp)}!A2:G60`), g(`${q(TAB.periods)}!A2:F60`), g(`${q(TAB.preview)}!A1:Q60`), g(`${q(TAB.payouts)}!A2:M1501`),
    g(`${q(TAB.jobs)}!A2:T1501`), g(`${q(TAB.history)}!A2:T5000`), g(`${q(TAB.payHist)}!A2:N5000`), g(`${q(TAB.ledger)}!A2:G5000`),
    g(`${q(TAB.cards)}!A2:H1501`), g(`${q(TAB.settings)}!B6`),
  ]);
  const data = {
    loadedAt: now,
    threshold: num(settings[0]?.[0]) || 1000,
    employees: emp.filter((r) => r[0]).map((r) => ({ name: str(r[0]), base: num(r[2]), rate: num(r[3]), active: norm(r[4]) !== 'no', startBank: num(r[5]) })),
    periods: periods.filter((r) => r[0]).map((r) => ({ id: str(r[0]), start: num(r[1]), end: num(r[2]), pay: num(r[3]), status: norm(r[4]) })),
    preview: prev[1]?.[0] ? { id: str(prev[1][0]), start: num(prev[1][1]), end: num(prev[1][2]), pay: num(prev[1][3]), updated: str(prev[1][4]), rows: prev.slice(4).filter((r) => r[0]) } : null,
    payouts: pay.filter((r) => r[0] && r[1]),
    excludedJobs: new Set(jobs.filter((r) => r[0] && str(r[14]) === 'Excluded').map((r) => num(r[0]))),
    jobs: new Map(jobs.filter((r) => r[0]).map((r) => [num(r[0]), { title: str(r[1]), status: str(r[2]), invoice: str(r[4]), budgetHours: r[8] === '' || r[8] === undefined ? null : num(r[8]), hours: num(r[9]), used: r[10] === '' || r[10] === undefined ? null : num(r[10]), review: str(r[14]) }])),
    history: hist.filter((r) => r[0]),
    payHist: payHist.filter((r) => r[0]),
    ledger: ledger.filter((r) => r[0]),
    cards: cards.filter((r) => r[1]).map((r) => ({ date: r[0], employee: str(r[1]), job: r[2], type: str(r[3]), amount: num(r[4]), reason: str(r[5]), period: str(r[7]) })),
  };
  cache = { at: now, data };
  return data;
}
export const clearCache = () => { cache = null; };

const jobLine = (data, p) => ({ ...p, title: data.jobs.get(p.job)?.title || '' });

// Everything one person may see. Other people's rows are never copied into the result.
export function buildView(data, name, plan = null) {
  const emp = data.employees.find((e) => e.name === name);
  const cafe = plan ? buildCafeView(plan, name, data.periods) : null;
  if (!emp) {
    // Cafeteria-plan-only staff: no P4P sections
    if (!cafe) return null;
    return { name, p4p: false, updated: data.preview?.updated || '', cafe, leaderboard: buildLeaderboard(data, name) };
  }
  const mine = data.payouts.filter((r) => str(r[1]) === name && !data.excludedJobs.has(num(r[0]))).map(payout);
  const frozenIds = new Set(data.periods.filter((p) => p.status === 'frozen' || p.status === 'skipped').map((p) => p.id));

  // Upcoming payroll
  let upcoming = null;
  const pv = data.preview;
  if (pv) {
    const row = pv.rows.find((r) => str(r[0]) === name);
    upcoming = {
      period: { id: pv.id, start: pv.start, end: pv.end, pay: pv.pay },
      summary: row ? summary(row) : null,
      jobs: mine.filter((p) => p.period === pv.id).sort((a, b) => a.job - b.job).map((p) => jobLine(data, p)),
      cards: data.cards.filter((c) => c.employee === name && c.period === pv.id),
    };
  }

  // Last payroll = most recent frozen period that has a history row for this person
  let last = null;
  const frozen = data.periods.filter((p) => p.status === 'frozen').sort((a, b) => b.pay - a.pay);
  for (const p of frozen) {
    const row = data.history.find((r) => str(r[0]) === p.id && str(r[3]) === name);
    if (!row) continue;
    last = {
      period: { id: p.id, start: p.start, end: p.end, pay: p.pay },
      summary: summary(row.slice(3)),
      jobs: data.payHist.filter((r) => str(r[2]) === p.id && str(r[1]) === name).map(payout).sort((a, b) => a.job - b.job).map((x) => jobLine(data, x)),
      cards: data.cards.filter((c) => c.employee === name && c.period === p.id),
    };
    break;
  }

  // Current projects: jobs they have clocked on that are not in the upcoming or a closed period
  const projects = mine
    .filter((p) => p.period !== pv?.id && !frozenIds.has(p.period))
    .sort((a, b) => b.job - a.job)
    .map((p) => {
      const j = data.jobs.get(p.job) || {};
      return { job: p.job, title: j.title || '', status: j.review || j.status || '', hours: p.hours, totalHours: p.totalHours, budgetHours: p.budgetHours, used: j.used ?? null, period: p.period, flag: p.flag };
    });

  // Bank
  const ledger = data.ledger.filter((r) => str(r[2]) === name);
  const balance = emp.startBank + ledger.reduce((s, r) => s + num(r[4]) - num(r[5]), 0);
  const bank = { balance, threshold: data.threshold, projected: upcoming?.summary ? upcoming.summary.bankEnd : null };

  return { name, p4p: true, rate: emp.rate, base: emp.base, updated: pv?.updated || '', upcoming, last, projects, bank, cafe, leaderboard: buildLeaderboard(data, name) };
}

// Leaderboard for the most recent frozen payroll.
// Score = net P4P after yellow and red cards / hours worked in the period.
// Efficiency = actual hours / budget hours, on the jobs paid that period: the person's hours divided by their
// share of each job's budget (budget x their hours / all hours on the job). Under 100% means faster than budget.
export function leaderboardFor(data, periodId) {
  const rows = data.history.filter((r) => str(r[0]) === periodId).map((r) => ({ name: str(r[3]), s: summary(r.slice(3)) }));
  const jobs = data.payHist.filter((r) => str(r[2]) === periodId).map(payout);
  const list = rows.filter((r) => r.name && r.s.hours > 0).map(({ name, s }) => {
    let actual = 0;
    let budget = 0;
    for (const j of jobs) {
      if (str(j.employee) !== name || !(j.budgetHours > 0) || !(j.totalHours > 0) || !(j.hours > 0)) continue;
      actual += j.hours;
      budget += j.budgetHours * (j.hours / j.totalHours);
    }
    return { name, net: s.net, hours: s.hours, score: s.net / s.hours, efficiency: budget > 0 ? actual / budget : null };
  });
  list.sort((a, b) => b.score - a.score || (a.efficiency ?? 9) - (b.efficiency ?? 9) || a.name.localeCompare(b.name));
  list.forEach((r, i) => { r.rank = i + 1; });
  return list;
}

// The leaderboard stays hidden until this many payrolls have been closed. Set to 0 to show it right away.
export const LEADERBOARD_MIN_PERIODS = 6;
export const LEADER_MIN = 20; // net p4p per hour a figure must exceed to be shown on the leaderboard

// Net p4p per hour across the given closed payrolls (all of the person's hours in them).
function ratePerHour(data, name, ids) {
  let net = 0;
  let hours = 0;
  for (const r of data.history) {
    if (str(r[3]) !== name || !ids.includes(str(r[0]))) continue;
    const s = summary(r.slice(3));
    net += s.net;
    hours += s.hours;
  }
  return hours > 0 ? net / hours : null;
}
const closedPayrolls = (data) => data.periods.filter((x) => x.status === 'frozen' && data.history.some((r) => str(r[0]) === x.id)).sort((a, b) => b.pay - a.pay);

// Three sections: the average over the last 2, last 4 and last 6 closed payrolls. The average is total net p4p divided by
// total hours across those payrolls. Only people above LEADER_MIN per hour are listed. Efficiency = actual hours divided by
// the person's share of the budget hours on the jobs paid in those payrolls (under 100% = faster than budget).
function efficiencyOver(data, name, ids) {
  let actual = 0;
  let budget = 0;
  for (const j of data.payHist.filter((r) => ids.includes(str(r[2]))).map(payout)) {
    if (str(j.employee) !== name || !(j.budgetHours > 0) || !(j.totalHours > 0) || !(j.hours > 0)) continue;
    actual += j.hours;
    budget += j.budgetHours * (j.hours / j.totalHours);
  }
  return budget > 0 ? actual / budget : null;
}

export function buildLeaderboard(data, name = null, top = 10) {
  const closed = closedPayrolls(data);
  if (!closed.length || closed.length < LEADERBOARD_MIN_PERIODS) return null;
  const sections = [2, 4, 6].map((n) => {
    const ids = closed.slice(0, n).map((x) => x.id);
    const names = new Set(data.history.filter((r) => ids.includes(str(r[0])) && str(r[3])).map((r) => str(r[3])));
    const list = [...names].map((nm) => ({ name: nm, score: ratePerHour(data, nm, ids), efficiency: efficiencyOver(data, nm, ids) }))
      .filter((r) => r.score !== null && r.score > LEADER_MIN)
      .sort((a, b) => b.score - a.score || (a.efficiency ?? 9) - (b.efficiency ?? 9) || a.name.localeCompare(b.name));
    list.forEach((r, i) => { r.rank = i + 1; });
    const me = name ? list.find((r) => r.name === name) || null : null;
    return { n, used: ids.length, top: name === null ? list : list.slice(0, top), me: me && me.rank > top ? me : null, count: list.length };
  });
  const p = closed[0];
  return { period: { id: p.id, start: p.start, end: p.end, pay: p.pay }, min: LEADER_MIN, sections };
}

// Admin overview: one line per active employee (summary figures only)
export function buildOverview(data, plan = null) {
  const pv = data.preview;
  const rows = data.employees.filter((e) => e.active).map((e) => {
    const r = pv?.rows.find((x) => str(x[0]) === e.name);
    return { name: e.name, rate: e.rate, summary: r ? summary(r) : null };
  });
  // Last payroll: every person's figures from the most recent closed payroll
  let last = null;
  const lp = closedPayrolls(data)[0];
  if (lp) last = { period: { id: lp.id, start: lp.start, end: lp.end, pay: lp.pay }, rows: data.history.filter((r) => str(r[0]) === lp.id).map((r) => ({ name: str(r[3]), summary: summary(r.slice(3)) })).sort((a, b) => a.name.localeCompare(b.name)) };
  const pending = [...data.jobs.entries()].filter(([, j]) => j.review === 'Ready for review').map(([n]) => n);
  return { period: pv ? { id: pv.id, start: pv.start, end: pv.end, pay: pv.pay } : null, updated: pv?.updated || '', rows, last, readyForReview: pending, leaderboard: buildLeaderboard(data), cafe: plan ? cafeOverview(plan) : null };
}

function cafeOverview(plan) {
  const bal = computeBalances(plan);
  const rows = plan.employees.filter((e) => e.eligible).map((e) => {
    const b = bal.get(e.name);
    const pend = [...pendingByBank(plan, e.name).values()].reduce((x, y) => x + y, 0);
    return { name: e.name, banks: plan.banks.map((k) => b.get(k)), total: plan.banks.reduce((x, k) => x + b.get(k), 0), pending: pend };
  });
  const waiting = plan.requests.filter((r) => r.status.trim().toLowerCase() === 'pending');
  return { banks: plan.banks, rows, waiting };
}
