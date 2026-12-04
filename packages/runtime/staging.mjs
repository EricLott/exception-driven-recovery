import http from 'node:http';

/** Issue real loopback health requests to the candidate application handler. */
export async function stage(invoke, smokeCases) {
  let unavailable = false;
  const server = http.createServer((req, res) => {
    if (req.method !== 'GET' || req.url !== '/health') {
      res.writeHead(404).end();
      return;
    }
    try {
      if (unavailable) throw new Error('Injected post-promotion health failure.');
      for (const fixture of smokeCases) invoke(fixture);
      res.writeHead(200, { 'content-type': 'text/plain' }).end('healthy');
    } catch {
      res.writeHead(503).end('unhealthy');
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    async health() {
      const reply = await fetch('http://127.0.0.1:' + server.address().port + '/health', {
        signal: AbortSignal.timeout(3000), redirect: 'error',
      });
      const body = await reply.text();
      return reply.status === 200 && body === 'healthy';
    },
    fail() { unavailable = true; },
    async close() {
      await new Promise((resolve) => { server.close(resolve); server.closeAllConnections(); });
    },
  };
}
