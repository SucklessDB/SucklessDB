/* The query plan: what is marked as a problem, what is only estimated, and the keyboard. */
const OUT = process.env.SHOTS || require('os').tmpdir();
const { chromium } = require('playwright-core');

(async () => {
    const browser = await chromium.launch({ executablePath: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome' });
    let bad = 0;
    try {
        const page = await browser.newPage({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' });
        const errors = [];
        page.on('pageerror', e => errors.push(e.message));
        const key = k => page.keyboard.press(k);
        const check = async (name, test, arg) => {
            try {
                await page.waitForFunction(test, arg, { timeout: 4000 });
                console.log('ok  ', name);
            } catch {
                bad++;
                console.log('FAIL', name, await page.evaluate(() => document.getElementById('grid').innerText.slice(0, 600)));
            }
        };
        const shows = (name, text) => check(name, t => document.getElementById('grid').innerText.includes(t), text);
        const shot = name => page.screenshot({ path: `${OUT}/${name}.png` });
        const connect = async name => {
            await page.locator('#clist [data-c]', { hasText: name }).click();
            await page.waitForFunction(() => document.activeElement.id === 'tlist');
        };
        const example = async name => {
            await key('Meta+k');
            await page.keyboard.type(`example plan: ${name}`);
            await key('Enter');
            await page.waitForFunction(() => document.activeElement.id === 'grid');
        };

        await page.goto(`file://${process.argv[2]}`);
        await page.waitForFunction(() => getComputedStyle(document.getElementById('conns')).display === 'grid');
        await page.evaluate(() => document.fonts.ready);
        await connect('Shop local');

        await example('slow');
        await shows('names the wasteful scan', 'Reads all 1,200,000 rows of orders to keep 720');
        await check('starts on it', () => document.querySelector('[data-plan][aria-selected=true]').innerText.startsWith('Full scan'));
        await shot('plan-slow');
        await key('Enter');
        await shows('Enter shows details', 'Rows read');
        await shot('plan-detail');
        await key('ArrowUp');
        await check('arrows move and close them', () => !document.querySelector('#grid dl'));
        await key('Escape');
        await check('Escape goes back to the query', () => document.activeElement.id === 'sql');
        await key('Meta+Enter');
        await check('running replaces the plan', () => !!document.querySelector('#grid table') && !document.querySelector('[data-plan]'));
        await page.focus('#sql');
        await key('Meta+Shift+e');
        await check('the shortcut explains', () => !!document.querySelector('[data-plan]'));

        await example('fast');
        await shows('an index is fine', 'Every table is read through an index');
        await shot('plan-fast');
        await example('small');
        await shows('a small table is fine', 'products is small');
        await example('join');
        await shows('finds the slow side of a join', 'Reads all 3,400,000 rows of order_items');
        await shot('plan-join');
        await example('write');
        await shows('writes are only estimated', 'never run here');

        await key('Shift+0');
        await connect('Shop production');
        await example('slow');
        await shows('production is only estimated at first', 'Estimate only');
        await shot('plan-production');
        await key('Meta+Shift+e');
        await check('and measured the second time', () => document.getElementById('grid').innerText.includes('Own time'));
        console.log(errors.length ? `FAIL errors ${errors.join('; ')}` : 'ok   no errors');
        bad += errors.length;
    } finally {
        await browser.close();
    }
    process.exitCode = bad ? 1 : 0;
})();
