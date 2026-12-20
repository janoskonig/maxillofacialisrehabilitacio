// Isolated entry point for the five-patient V2 pilot only.
// Do not use the normal prestart hook, scheduled jobs or backup workers here.
const http = require('node:http')
const { parse } = require('node:url')
const crypto = require('node:crypto')
const assert = require('node:assert/strict')
const next = require('next')
const { Client } = require('pg')
const env = process.env
const port = Number(env.PORT || 10000)
const session = crypto.randomBytes(32).toString('hex')
const gateName = '__Host-maxrehab-stage'

function matches(a, b) {
  const x = Buffer.from(a)
  const y = Buffer.from(b)
  return x.length === y.length && crypto.timingSafeEqual(x, y)
}

function admitted(req) {
  const auth = req.headers.authorization || ''
  const cookies = (req.headers.cookie || '').split(';').map(s => s.trim())
  const valid = cookies.some(s => matches(s, gateName + '=' + session))
  req.headers.cookie = cookies.filter(s => !s.startsWith(gateName + '=')).join('; ')
  if (!auth.startsWith('Basic ')) return valid
  delete req.headers.authorization
  const pair = Buffer.from(auth.slice(6), 'base64').toString('utf8')
  return valid || (pair.startsWith('staging:') && matches(
    crypto.createHash('sha256').update(pair.slice(8)).digest('hex'),
    env.STAGE_GATE_SHA256))
}

async function verifyTarget() {
  assert(env.NODE_ENV === 'production' && env.PATIENT_CHART_READ_ONLY === 'true')
  assert(env.EMAIL_DRY_RUN === 'true' && env.JWT_SECRET?.length >= 32)
  assert(/^[a-f0-9]{64}$/.test(env.STAGE_GATE_SHA256))
  assert(env.NEXT_PUBLIC_BASE_URL === env.RENDER_EXTERNAL_URL)
  assert(/^https:\/\/[a-z0-9-]+\.onrender\.com$/.test(env.RENDER_EXTERNAL_URL))
  const url = new URL(env.DATABASE_URL)
  assert(url.hostname === env.V2_INTERNAL_HOST && /^dpg-[a-z0-9-]+$/.test(url.hostname))
  assert(url.port === '5432' && !url.search && !url.hash)
  assert(url.pathname === '/maxrehab_v2' && url.username === 'maxrehab_v2_stage')
  const db = new Client({
    connectionString: env.DATABASE_URL, connectionTimeoutMillis: 10000,
    ssl: { rejectUnauthorized: false }, options: '-c default_transaction_read_only=on'
  })
  try {
    await db.connect()
    const { rows } = await db.query(
      "SELECT current_database() = 'maxrehab_v2' AND current_user = 'maxrehab_v2_stage'" +
      " AND (SELECT oid FROM pg_database WHERE datname=current_database()) = $1::oid" +
      " AND (SELECT ssl FROM pg_stat_ssl WHERE pid=pg_backend_pid())" +
      " AND (SELECT paused FROM public.clinical_write_control WHERE singleton)" +
      " AND NOT has_any_column_privilege('public.patients','UPDATE,INSERT')" +
      " AND NOT has_table_privilege('public.patients','DELETE,TRUNCATE')" +
      " AND NOT has_column_privilege('public.users','password_hash','UPDATE')" +
      " AND (SELECT count(*) FROM public.patients_full) = 5 AS safe", [env.V2_DATABASE_OID])
    assert(rows[0]?.safe === true)
  } finally {
    await db.end()
  }
  console.info('[v2-stage] OK: database identity, TLS, read-only controls and pilot count')
}

async function start() {
  await verifyTarget()
  const app = next({ dev: false, hostname: '0.0.0.0', port })
  const handle = app.getRequestHandler()
  await app.prepare()
  // The application server has no listening socket. Both transports go
  // through the separate gateway, including Socket.IO polling and upgrades.
  const inner = http.createServer(async (req, res) => {
    try {
      await handle(req, res, parse(req.url, true))
    } catch {
      if (!res.headersSent) res.statusCode = 500
      res.end()
    }
  })
  require('../lib/socket-server').initSocketIO(inner)
  const outer = http.createServer((req, res) => {
    res.setHeader('X-Robots-Tag', 'noindex, nofollow, noarchive')
    res.setHeader('Cache-Control', 'private, no-store')
    res.setHeader('Referrer-Policy', 'no-referrer')
    res.setHeader('X-Frame-Options', 'DENY')
    if (req.url === '/__stage_health' && ['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      return res.end('ok')
    }
    if (!admitted(req)) {
      res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="MAXREHAB V2 staging", charset="UTF-8"' })
      return res.end('Staging access required')
    }
    if (req.method === 'GET' && req.headers.accept?.includes('text/html')) {
      res.setHeader('Set-Cookie', gateName + '=' + session + '; Path=/; Max-Age=28800; HttpOnly; Secure; SameSite=Strict')
    }
    // Leave the app's clinical write stop in place. Disable integrations
    // and portal entry points even when an authenticated browser requests them.
    const path = parse(req.url).pathname
    if (/^\/api\/(google-calendar|patient-portal|push|cron|backup)(\/|$)/.test(path)) {
      res.writeHead(403)
      return res.end('Integration disabled in staging')
    }
    if (req.headers.origin && req.headers.origin !== env.RENDER_EXTERNAL_URL &&
        !['GET', 'HEAD'].includes(req.method)) {
      res.writeHead(403)
      return res.end()
    }
    inner.emit('request', req, res)
  })
  outer.on('upgrade', (req, socket, head) => {
    if (!req.url.startsWith('/socket.io/') || req.headers.origin !== env.RENDER_EXTERNAL_URL ||
        !admitted(req) || !inner.emit('upgrade', req, socket, head)) socket.destroy()
  })
  outer.listen(port, '0.0.0.0', () => console.info('[v2-stage] guarded server ready'))
}

start().catch(e => {
  const code = String(e?.code ?? 'startup')
  console.error('[v2-stage] startup refused', /^[a-zA-Z0-9_]{1,32}$/.test(code) ? code : 'error')
  process.exit(1)
})
