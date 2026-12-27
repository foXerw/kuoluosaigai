import { createServer } from './index.js'

const port = Number(process.env.PORT) || 8080
const server = createServer()
server.start(port)
  .then((p) => console.log(`kuoluosaigai chat server listening on ws://localhost:${p}`))

// Process managers typically send SIGINT (PM2) or SIGTERM (containers).
// No unauthenticated HTTP shutdown endpoint is exposed.
function retire() {
  void server.drain()
}
process.on('SIGTERM', retire)
process.on('SIGINT', retire)
