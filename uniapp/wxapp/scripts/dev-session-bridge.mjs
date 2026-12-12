import http from 'node:http'

if (process.env.NODE_ENV === 'production') throw new Error('Development session bridge is disabled in production')
const secret = process.env.TEST_SESSION_SECRET
if (!secret || secret.length < 32) throw new Error('TEST_SESSION_SECRET (32+ chars) is required in the bridge process')
const api = process.env.LOCAL_API_URL || 'http://127.0.0.1:3000/v1'
const port = Number(process.env.DEV_SESSION_BRIDGE_PORT || '3001')

http.createServer(async (request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  if (request.method !== 'POST' || request.url !== '/session') {
    response.writeHead(404).end(JSON.stringify({ code: 'NOT_FOUND' }))
    return
  }
  let raw = ''
  for await (const chunk of request) {
    raw += chunk
    if (raw.length > 512) { response.writeHead(413).end(JSON.stringify({ code: 'BAD_REQUEST' })); return }
  }
  let identity
  try { identity = JSON.parse(raw).test_identity } catch { /* validated below */ }
  if (!['test_a', 'test_b'].includes(identity)) {
    response.writeHead(422).end(JSON.stringify({ code: 'BAD_IDENTITY' }))
    return
  }
  try {
    const upstream = await fetch(`${api}/auth/test-session`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-session-secret': secret },
      body: JSON.stringify({ test_identity: identity }),
    })
    response.writeHead(upstream.status).end(await upstream.text())
  } catch {
    response.writeHead(503).end(JSON.stringify({ code: 'BACKEND_UNAVAILABLE' }))
  }
}).listen(port, '127.0.0.1', () => {
  process.stdout.write(`Development session bridge listening at 127.0.0.1:${port}\n`)
})
