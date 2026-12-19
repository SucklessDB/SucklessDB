/* Runs all check sets against ../index.html at once. Needs Google Chrome on macOS. */
const { spawn } = require('child_process');
const path = require('path');
const page = path.join(__dirname, '../index.html');

const run = name =>
    new Promise(done => {
        let out = '';
        const p = spawn(process.execPath, [path.join(__dirname, `${name}.cjs`), page]);
        p.stdout.on('data', d => (out += d));
        p.stderr.on('data', d => (out += d));
        p.on('close', code => {
            const lines = out.trimEnd().split('\n');
            console.log(`${name}: ${lines.filter(l => l.startsWith('ok')).length} ok`);
            console.log(lines.filter(l => !l.startsWith('ok')).join('\n'));
            done(code);
        });
    });

Promise.all(['core', 'schema', 'databases', 'plan'].map(run)).then(codes => {
    process.exitCode = codes.some(Boolean) ? 1 : 0;
});
