// The page's server for `npm run desktop`: the one already running (npm run dev), or a new one.
import { spawn } from 'node:child_process';

const running = await fetch('http://localhost:5173/').then((r) => r.text()).then((t) => t.includes('/src/app/main.tsx'), () => false);
if (running) console.log('Using the page server already on port 5173.');
else spawn(process.execPath, ['node_modules/vite/bin/vite.js'], { stdio: 'inherit' }).on('exit', (code) => process.exit(code ?? 0));
