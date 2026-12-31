#!/usr/bin/env node
// Test double for a tunnel process: prints a "ready" line, then stays alive
// until killed, logging the signal so we can assert clean shutdown.
const mode = process.argv[2] ?? 'ready';

if (mode === 'crash') {
  console.error('boom');
  process.exit(2);
}

if (mode === 'done') {
  console.log('all done');
  process.exit(0);
}

setTimeout(() => {
  console.log('Listening on port 5432');
  // Extra arguments show which command line a restart actually ran.
  if (process.argv.length > 3) console.log(`args ${process.argv.slice(3).join(' ')}`);
}, 50);

process.on('SIGTERM', () => {
  console.log('got SIGTERM');
  process.exit(0);
});

// Keep the event loop alive.
setInterval(() => {}, 1000);
