// Model Context Protocol server (stdio), so Claude can query Coach directly instead of you pasting exports.
// Messages are newline-delimited JSON-RPC on stdin/stdout; nothing else may be written to stdout.
//
//   claude mcp add coach -- node --no-warnings /path/to/Coach/scripts/mcp.js

import readline from 'node:readline';
import { db, VISIBLE } from '../lib/db.js';
import { METRICS, METRIC_BY_KEY } from '../lib/metrics.js';
import { buildMarkdown, writeExports } from '../lib/exporter.js';
import { goalProgress, records } from '../lib/records.js';
import { exerciseDetail } from '../lib/strength.js';

const DATE = { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$', description: 'YYYY-MM-DD' };
const isDate = d => /^\d{4}-\d{2}-\d{2}$/.test(d || '');
const schema = (properties = {}, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const readOnly = { readOnlyHint: true };

const TOOLS = [
  {
    name: 'get_health_summary',
    description: 'A Markdown digest of the user’s health data: goals, readiness, detected patterns, averages, recent days, workouts, strength training and journal. Start here.',
    inputSchema: schema({ daily_days: { type: 'integer', minimum: 7, maximum: 90, description: 'Days of day-by-day detail (default 30)' } }),
    annotations: readOnly,
    run: ({ daily_days = 30 }) => buildMarkdown({ dailyDays: Math.max(7, Math.min(90, Number(daily_days) || 30)) }),
  },
  {
    name: 'list_metrics',
    description: 'Metrics that have data, with unit, date range and number of days.',
    inputSchema: schema(),
    annotations: readOnly,
    run: () => db.prepare('SELECT metric, MIN(date) first, MAX(date) last, COUNT(*) days FROM daily GROUP BY metric').all()
      .map(r => ({ ...r, label: METRIC_BY_KEY[r.metric]?.label, unit: METRIC_BY_KEY[r.metric]?.unit })),
  },
  {
    name: 'query_daily',
    description: 'Daily values for chosen metrics over a date range (use list_metrics for keys).',
    inputSchema: schema({ metrics: { type: 'array', items: { type: 'string', enum: METRICS.map(m => m.key) }, minItems: 1, maxItems: 12 }, from: DATE, to: DATE }, ['metrics', 'from']),
    annotations: readOnly,
    run: ({ metrics, from, to = '9999-99-99' }) => {
      if (!Array.isArray(metrics) || !metrics.length || !isDate(from)) throw new Error('Give a list of metrics and a from date (YYYY-MM-DD)');
      const rows = db.prepare(`SELECT date, metric, value FROM daily WHERE metric IN (${metrics.map(() => '?').join(',')}) AND date BETWEEN ? AND ? AND ${VISIBLE} ORDER BY date LIMIT 5000`).all(...metrics, from, to);
      const byDate = {};
      for (const r of rows) (byDate[r.date] ||= {})[r.metric] = Math.round(r.value * 100) / 100;
      return byDate;
    },
  },
  {
    name: 'list_workouts',
    description: 'Workouts in a date range, newest first.',
    inputSchema: schema({ from: DATE, to: DATE, limit: { type: 'integer', minimum: 1, maximum: 500 } }),
    annotations: readOnly,
    run: ({ from = '0000-00-00', to = '9999-99-99', limit = 50 }) => db.prepare('SELECT start, type, title, duration_min, distance_km, energy_kcal, avg_hr, max_hr FROM workouts WHERE date BETWEEN ? AND ? ORDER BY start DESC LIMIT ?')
      .all(from, to, Math.max(1, Math.min(500, Number(limit) || 50))),
  },
  {
    name: 'get_exercise_history',
    description: 'Records and recent sessions for one strength exercise, by its exact name as shown in the summary.',
    inputSchema: schema({ exercise: { type: 'string' } }, ['exercise']),
    annotations: readOnly,
    run: ({ exercise }) => {
      const d = exerciseDetail(String(exercise || ''));
      if (!d) throw new Error(`No exercise called "${exercise}"`);
      return { ...d, history: d.history.slice(-20), prs: d.prs.slice(0, 20) };
    },
  },
  {
    name: 'get_records_and_goals',
    description: 'All-time personal bests, lifetime totals, daily goal progress and streaks.',
    inputSchema: schema(),
    annotations: readOnly,
    run: () => ({ records: records(), daily_goals: goalProgress().items.map(({ week, ...i }) => i) }),
  },
  {
    name: 'add_journal_entry',
    description: 'Save a journal note (illness, travel, stress, how training felt). Only call this when the user asks you to record something.',
    inputSchema: schema({ start: DATE, end: DATE, tag: { type: 'string', maxLength: 40 }, text: { type: 'string', maxLength: 2000 } }, ['start', 'text']),
    annotations: { readOnlyHint: false, destructiveHint: false },
    run: ({ start, end = start, tag = null, text }) => {
      if (!isDate(start) || !isDate(end) || end < start || !String(text || '').trim()) throw new Error('Need a start date, an optional end date on or after it, and some text');
      db.prepare('INSERT INTO journal_entries (start, end, tag, text, updated_at) VALUES (?, ?, ?, ?, ?)')
        .run(start, end, tag ? String(tag).slice(0, 40) : null, String(text).trim(), new Date().toISOString());
      writeExports();
      return 'Saved.';
    },
  },
];

const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\n');

function handle({ id, method, params }) {
  if (method === 'initialize') {
    return send({ id, result: { protocolVersion: params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'coach', version: '1.1.0' } } });
  }
  if (id === undefined) return; // notifications need no reply
  if (method === 'ping') return send({ id, result: {} });
  if (method === 'tools/list') return send({ id, result: { tools: TOOLS.map(({ run, ...t }) => t) } });
  if (method === 'tools/call') {
    const tool = TOOLS.find(t => t.name === params?.name);
    if (!tool) return send({ id, error: { code: -32602, message: `Unknown tool: ${params?.name}` } });
    try {
      const out = tool.run(params.arguments || {});
      return send({ id, result: { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out) }] } });
    } catch (e) {
      return send({ id, result: { content: [{ type: 'text', text: e.message }], isError: true } });
    }
  }
  send({ id, error: { code: -32601, message: `Method not found: ${method}` } });
}

readline.createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return send({ id: null, error: { code: -32700, message: 'Parse error' } }); }
  handle(msg);
});
