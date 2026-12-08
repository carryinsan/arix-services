import { storeKey } from './store.js';

export const PLAN_LIMITS = {
  daily: Number(process.env.ARIX_DAILY_LIMIT) || 2000,
  monthly: Number(process.env.ARIX_MONTHLY_LIMIT) || 50000,
  perMinute: Number(process.env.ARIX_PER_MINUTE_LIMIT) || 120
};

function utcDay(offsetDays = 0) {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function utcMonth() {
  return new Date().toISOString().slice(0, 7);
}

function utcMinute() {
  return new Date().toISOString().slice(0, 16);
}

export async function checkAndMeter(store, auth) {
  const uid = auth.userId;
  const day = utcDay();
  const month = utcMonth();
  const min = utcMinute();

  const kMin = storeKey('rl', 'min', uid, min);
  const kDay = storeKey('rl', 'day', uid, day);
  const kMon = storeKey('rl', 'mon', uid, month);

  const [mCount, dCount, moCount] = await store.pipeline([
    ['INCR', kMin],
    ['INCR', kDay],
    ['INCR', kMon],
    ['EXPIRE', kMin, 120],
    ['EXPIRE', kDay, 8 * 86400],
    ['EXPIRE', kMon, 35 * 86400]
  ]);

  const minuteUsed = Number(mCount) || 1;
  const dailyUsed = Number(dCount) || 1;
  const monthlyUsed = Number(moCount) || 1;

  if (minuteUsed > PLAN_LIMITS.perMinute) {
    return { allowed: false, reason: 'minute', minuteUsed, dailyUsed, monthlyUsed, limits: PLAN_LIMITS };
  }
  if (dailyUsed > PLAN_LIMITS.daily) {
    return { allowed: false, reason: 'daily', minuteUsed, dailyUsed, monthlyUsed, limits: PLAN_LIMITS };
  }
  if (monthlyUsed > PLAN_LIMITS.monthly) {
    return { allowed: false, reason: 'monthly', minuteUsed, dailyUsed, monthlyUsed, limits: PLAN_LIMITS };
  }
  return { allowed: true, minuteUsed, dailyUsed, monthlyUsed, limits: PLAN_LIMITS };
}

export async function recordAnalytics(store, auth, event) {
  const uid = auth.userId;
  const suite = String(event.suite || 'unknown');
  const tool = String(event.tool || 'unknown');
  const ok = Boolean(event.ok);
  const durationMs = Math.max(0, Math.round(Number(event.durationMs) || 0));
  const bytesOut = Math.max(0, Math.round(Number(event.bytesOut) || 0));

  const kSummary = storeKey('stats', 'summary', uid);
  const kSuites = storeKey('stats', 'suites', uid);
  const kTools = storeKey('stats', 'tools', uid);
  const kLogs = storeKey('stats', 'logs', uid);

  const logEntry = JSON.stringify({
    ts: new Date().toISOString(),
    requestId: event.requestId || '',
    suite,
    tool,
    status: Number(event.status) || (ok ? 200 : 500),
    ok,
    durationMs,
    bytesOut
  });

  await store.pipeline([
    ['HINCRBY', kSummary, 'total', 1],
    ['HINCRBY', kSummary, ok ? 'success' : 'errors', 1],
    ['HINCRBY', kSummary, 'totalLatencyMs', durationMs],
    ['HINCRBY', kSummary, 'totalBytesOut', bytesOut],
    ['HINCRBY', kSuites, suite, 1],
    ['HINCRBY', kTools, `${suite}:${tool}`, 1],
    ['LPUSH', kLogs, logEntry],
    ['LTRIM', kLogs, 0, 24]
  ]);
}

function decodeHash(raw) {
  if (Array.isArray(raw)) {
    const obj = {};
    for (let i = 0; i + 1 < raw.length; i += 2) obj[raw[i]] = raw[i + 1];
    return obj;
  }
  if (raw && typeof raw === 'object') return raw;
  return {};
}

export async function getAnalytics(store, userId) {
  const days = [];
  for (let i = 6; i >= 0; i--) days.push(utcDay(-i));

  const month = utcMonth();
  const min = utcMinute();

  const cmds = [
    ['HGETALL', storeKey('stats', 'summary', userId)],
    ['HGETALL', storeKey('stats', 'suites', userId)],
    ['HGETALL', storeKey('stats', 'tools', userId)],
    ['LRANGE', storeKey('stats', 'logs', userId), 0, 24],
    ['GET', storeKey('rl', 'mon', userId, month)],
    ['GET', storeKey('rl', 'min', userId, min)],
    ...days.map((d) => ['GET', storeKey('rl', 'day', userId, d)])
  ];

  const results = await store.pipeline(cmds);
  const summary = decodeHash(results[0]);
  const suitesRaw = decodeHash(results[1]);
  const toolsRaw = decodeHash(results[2]);
  const logsRaw = Array.isArray(results[3]) ? results[3] : [];
  const monthlyUsed = Number(results[4]) || 0;
  const minuteUsed = Number(results[5]) || 0;

  const dailySeries = days.map((date, idx) => ({
    date,
    calls: Number(results[6 + idx]) || 0
  }));
  const dailyUsed = dailySeries[dailySeries.length - 1]?.calls || 0;

  const totalCalls = Number(summary.total) || 0;
  const successCalls = Number(summary.success) || 0;
  const errorCalls = Number(summary.errors) || 0;
  const totalLatencyMs = Number(summary.totalLatencyMs) || 0;
  const totalBytesOut = Number(summary.totalBytesOut) || 0;

  const bySuite = {
    artifacts: Number(suitesRaw.artifacts) || 0,
    docs: Number(suitesRaw.docs) || 0,
    compute: Number(suitesRaw.compute) || 0,
    tools: Number(suitesRaw.tools) || 0
  };

  const topTools = Object.entries(toolsRaw)
    .map(([key, val]) => {
      const [suite, ...rest] = key.split(':');
      return { suite, tool: rest.join(':'), calls: Number(val) || 0 };
    })
    .sort((a, b) => b.calls - a.calls)
    .slice(0, 15);

  const recentRequests = logsRaw
    .map((line) => {
      try {
        return typeof line === 'string' ? JSON.parse(line) : line;
      } catch {
        return null;
      }
    })
    .filter(Boolean);

  return {
    quota: {
      dailyUsed,
      dailyLimit: PLAN_LIMITS.daily,
      monthlyUsed,
      monthlyLimit: PLAN_LIMITS.monthly,
      minuteUsed,
      perMinuteLimit: PLAN_LIMITS.perMinute
    },
    totals: {
      calls: totalCalls,
      success: successCalls,
      errors: errorCalls,
      successRate: totalCalls > 0 ? Number(((successCalls / totalCalls) * 100).toFixed(2)) : 100,
      avgLatencyMs: totalCalls > 0 ? Math.round(totalLatencyMs / totalCalls) : 0,
      totalBytesOut
    },
    bySuite,
    dailySeries,
    topTools,
    recentRequests
  };
}
