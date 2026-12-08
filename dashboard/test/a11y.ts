// Accessibility check of the built dashboard: axe at WCAG 2.2 AA on every tab at 390 and 1280 px, in four feed states
// (fixture, a failed feed, an empty feed, a feed with unreadable rows), plus the switch confirm state, the skip link,
// one h1 and one main, and no sideways scroll at 320 px. It fails on any violation and prints what it examined.
// Run `bun run build` first. Set CHROMIUM_PATH to use a browser Playwright did not install.
import { chromium, type Page } from 'playwright-core';

const root = `${import.meta.dir}/../dist`;
const fixture = await Bun.file(`${root}/fixtures/dashboard.json`).json();
const server = Bun.serve({
  port: 0,
  async fetch(req) {
    const { pathname } = new URL(req.url);
    if (pathname === '/__axe.js') return new Response(Bun.file(`${import.meta.dir}/../node_modules/axe-core/axe.min.js`), { headers: { 'content-type': 'text/javascript' } });
    const f = Bun.file(root + (pathname === '/' ? '/index.html' : pathname));
    return (await f.exists()) ? new Response(f) : new Response('nf', { status: 404 });
  },
});

const states: Record<string, (p: Page) => Promise<void>> = {
  fixture: async () => {},
  'feed failed': async (p) => void (await p.route('**/fixtures/dashboard.json', (r) => r.fulfill({ status: 502, body: 'bad' }))),
  'feed empty': async (p) => void (await p.route('**/fixtures/dashboard.json', (r) => r.fulfill({ json: { generatedAt: '2026-11-16T22:00:00Z', source: 'test', needs: [], alerts: [], services: [], triage: null, cve: null, plane: null } }))),
  'rows unreadable': async (p) => void (await p.route('**/fixtures/dashboard.json', (r) => r.fulfill({ json: { ...fixture, services: [{ name: 'x' }, ...fixture.services], alerts: [{ monitor: 'm', state: 'x' }] } }))),
};
const TABS = ['now', 'act', 'services', 'health', 'work'];
const RUN = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'];
const fail: string[] = [];
let runs = 0, rules = 0, measured = 0, polls = 0, folds = 0;
const state_demo = (text: string | null): boolean => !text?.includes('Demo data');
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
try {
  for (const [w, h] of [[390, 844], [1280, 800]] as const) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, reducedMotion: 'reduce' });
    for (const [state, setup] of Object.entries(states)) {
      for (const tab of TABS) {
        const p = await ctx.newPage();
        await setup(p);
        await p.goto(`${server.url.origin}/#${tab}`, { waitUntil: 'load' });
        await p.waitForFunction(() => !document.body.textContent?.includes('Reading the feed.'));
        await p.addScriptTag({ url: '/__axe.js' });
        const r = await p.evaluate((run) => (window as any).axe.run(document, { runOnly: run }), RUN);
        runs++; rules += r.passes.length;
        for (const v of r.violations) fail.push(`${state}/${tab} @${w}: ${v.id} (${v.nodes.length}): ${v.help}; first ${v.nodes[0].target.join(' ')}`.slice(0, 300));
        const shown = await p.evaluate(() => [...document.querySelectorAll<HTMLElement>('[role=tabpanel]')].filter((e) => !e.hidden).map((e) => e.id));
        if (shown.length !== 1 || shown[0] !== tab) fail.push(`${state}/${tab} @${w}: visible panels are [${shown}]`);
        if (state === 'feed failed' && !(await p.locator('[role=alert]').count())) fail.push(`${state}/${tab} @${w}: a failed feed shows no alert`);
        if (state === 'fixture' && w === 390) {
          // Answer first: on a phone the question starts in the top third and the verdict ends above the fold.
          const at = await p.evaluate(() => { const panel = [...document.querySelectorAll<HTMLElement>('[role=tabpanel]')].find((e) => !e.hidden)!; const q = panel.querySelector('.dash-q'), v = panel.querySelector('.toon-verdict, .toon-brief'); return { q: q ? q.getBoundingClientRect().top : -1, v: v ? v.getBoundingClientRect().bottom : -1, small: [...document.querySelectorAll<HTMLElement>('body *')].filter((e) => !e.closest('svg, [aria-hidden="true"], [hidden]') && e.getClientRects().length && [...e.childNodes].some((t) => t.nodeType === 3 && t.textContent!.trim()) && parseFloat(getComputedStyle(e).fontSize) < 12).map((e) => `${e.className || e.tagName} ${getComputedStyle(e).fontSize}`) }; });
          folds++;
          if (at.q < 0 || at.q > h / 3) fail.push(`fixture/${tab} @${w}: the question starts at ${Math.round(at.q)} px, below the top third of ${h} px`);
          if (at.v < 0 || at.v > h * 0.62) fail.push(`fixture/${tab} @${w}: the verdict ends at ${Math.round(at.v)} px, past 62% of ${h} px`);
          if (at.small.length) fail.push(`fixture/${tab} @${w}: text under 12 px: ${[...new Set(at.small)].join(', ')}`.slice(0, 300));
        }
        if (state === 'fixture' && tab === 'now' && !(await p.textContent('main'))!.includes('Read ')) fail.push(`fixture/now @${w}: the view does not say what it read`);
        await p.close();
      }
    }
    // The switch panel: one pressed side per service, a reason under every card, and no way to ask on a read-only feed.
    const p = await ctx.newPage();
    await p.goto(`${server.url.origin}/#services`, { waitUntil: 'load' });
    await p.waitForSelector('.toon-switch-card');
    const OPEN = '[data-toon-switch-to][aria-pressed="false"]:not([aria-disabled="true"])';
    if ((await p.locator(OPEN).count()) !== 0) fail.push(`services @${w}: a switch is enabled on a read-only feed`);
    for (const reason of await p.locator('.toon-switch-card-reason').allTextContents()) if (!reason.trim()) fail.push(`services @${w}: a service shows no reason for its switch state`);
    const cards = await p.evaluate(() => { const cs = [...document.querySelectorAll('.toon-switch-card')]; return { n: cs.length, bad: cs.filter((c) => c.querySelectorAll('button[aria-pressed="true"]').length !== 1 || c.querySelectorAll('button[aria-pressed]').length !== 2 || !c.querySelector('.toon-switch-card-reason')).length, short: [...document.querySelectorAll<HTMLElement>('.toon-switch-card-side')].filter((b) => b.getBoundingClientRect().height < 44).length }; });
    if (cards.n !== fixture.services.length) fail.push(`services @${w}: ${cards.n} cards for ${fixture.services.length} services`);
    if (cards.bad) fail.push(`services @${w}: ${cards.bad} cards lack two sides, one pressed side or a reason`);
    if (cards.short) fail.push(`services @${w}: ${cards.short} side buttons are under 44 px tall`);
    if (state_demo(await p.textContent('main'))) fail.push(`services @${w}: the fixture feed shows no demo banner`);
    // The confirm flow, with a feed that can request a switch: the HTML gets the switch meta and /sw answers.
    {
      const q = await ctx.newPage();
      await q.route(server.url.origin + '/', async (r) => r.fulfill({ contentType: 'text/html', body: (await Bun.file(`${root}/index.html`).text()).replace('<title>', '<meta name="dashboard-switch" content="/sw"><title>') }));
      await q.route('**/sw', (r) => r.fulfill({ json: { message: 'Request queued. Waiting for the lab-write tap.' } }));
      // A live feed with old watchdog records: every side reads as unknown, so no switch may be asked for.
      await q.route('**/fixtures/dashboard.json', (r) => r.fulfill({ json: { ...fixture, source: 'pete-bot' } }));
      await q.goto(`${server.url.origin}/#services`, { waitUntil: 'load' });
      await q.waitForSelector('.toon-switch-card');
      if ((await q.locator(OPEN).count()) !== 0) fail.push(`services @${w}: a switch is enabled against stale watchdog records`);
      if ((await q.textContent('main'))!.includes('Demo data')) fail.push(`services @${w}: a live feed shows the demo banner`);
      await q.unroute('**/fixtures/dashboard.json');
      await q.route('**/fixtures/dashboard.json', (r) => {
        const now = new Date().toISOString();
        const fresh = JSON.parse(JSON.stringify(fixture));
        fresh.source = 'pete-bot';
        fresh.generatedAt = now;
        for (const sv of fresh.services) for (const k of ['lab', 'cloud']) if (sv[k]) sv[k].checkedAt = now;
        return r.fulfill({ json: fresh });
      });
      await q.reload({ waitUntil: 'load' });
      await q.waitForSelector(OPEN);
      await q.locator(OPEN).first().click();
      const focused = await q.evaluate(() => document.activeElement?.textContent ?? '');
      if (!focused.startsWith('Confirm')) fail.push(`services @${w}: focus is on "${focused}" after a tap on the idle side, not the Confirm button`);
      await q.addScriptTag({ url: '/__axe.js' });
      const cr = await q.evaluate((run) => (window as any).axe.run(document, { runOnly: run }), RUN);
      runs++;
      for (const v of cr.violations) fail.push(`confirm state @${w}: ${v.id}: ${v.help}`);
      // Cancel returns focus to the side that opened the step, and a second tap confirms.
      await q.getByRole('button', { name: 'Cancel' }).click();
      const back = await q.evaluate(() => document.activeElement?.getAttribute('data-toon-switch-to') ?? '');
      if (!back) fail.push(`services @${w}: Cancel did not return focus to the side button`);
      await q.locator(OPEN).first().click();
      await q.getByRole('button', { name: /^Confirm/ }).click();
      await q.waitForFunction(() => document.querySelector('.dash-status')?.textContent?.includes('queued'));
      // A pressed side asks for nothing.
      await q.locator('.toon-switch-card-side[aria-pressed="true"]').first().click();
      if (await q.getByRole('button', { name: /^Confirm/ }).count()) fail.push(`services @${w}: a tap on the serving side opened the confirm step`);
      await q.close();
    }
    // A poll must not close a row the reader opened, or move their focus.
    {
      const q = await ctx.newPage();
      let n = 0;
      await q.route('**/fixtures/dashboard.json', (r) => r.fulfill({ json: { ...fixture, source: 'pete-bot', needs: fixture.needs.map((x: { why: string }) => ({ ...x, why: `${x.why} Read ${n}.` })), generatedAt: new Date(Date.now() - n++ * 7000).toISOString() } }));
      await q.goto(`${server.url.origin}/#act`, { waitUntil: 'load' });
      await q.waitForSelector('#act details');
      const last = q.locator('#act details.toon-disclosure-details summary').last();
      await last.click();
      const before = await q.evaluate(() => ({ open: [...document.querySelectorAll<HTMLDetailsElement>('#act details.toon-disclosure-details')].map((d) => d.open).join(), id: document.activeElement?.id }));
      const html = await q.locator('#act').innerHTML();
      await q.evaluate(() => (window as any).__dashPoll?.());
      await q.waitForFunction((h) => document.getElementById('act')!.innerHTML !== h, html);
      const after = await q.evaluate(() => ({ open: [...document.querySelectorAll<HTMLDetailsElement>('#act details.toon-disclosure-details')].map((d) => d.open).join(), id: document.activeElement?.id }));
      if (before.open !== after.open || before.id !== after.id || !after.id) fail.push(`act @${w}: a poll changed the open rows or the focus (${JSON.stringify(before)} to ${JSON.stringify(after)})`);
      // A link in an open row has no id. Each read changes the row's text, so the row is drawn again, and focus has to come back to the link.
      const link = q.locator('#act details[open] .dash-go a').first();
      await link.focus();
      const linkText = await link.textContent();
      const html2 = await q.locator('#act').innerHTML();
      await q.evaluate(() => (window as any).__dashPoll?.());
      await q.waitForFunction((h) => document.getElementById('act')!.innerHTML !== h, html2);
      const on = await q.evaluate(() => { const a = document.activeElement; return a instanceof HTMLAnchorElement && !!a.closest('#act') ? a.textContent : `not a link: ${a?.tagName}`; });
      if (!linkText || on !== linkText) fail.push(`act @${w}: a poll moved focus off a link in an open row (was "${linkText}", is "${on}")`);
      polls++;
      await q.close();
    }
    // Villains: the menu opens a preview whose buttons are all greyed out. Each button keeps focus, says why in a described line,
    // is 44 px tall, and axe passes. The tabs hide while it shows, and Back returns to Now.
    {
      const v = await ctx.newPage();
      await v.goto(`${server.url.origin}/`, { waitUntil: 'load' });
      await v.locator('summary[aria-label="Settings"]').click();
      await v.getByRole('link', { name: 'Villains' }).click();
      await v.waitForSelector('#villains:not([hidden])');
      const o = await v.evaluate(() => {
        const bs = [...document.querySelectorAll<HTMLElement>('#villains button')];
        return { view: document.getElementById('main')!.dataset.view, tabs: getComputedStyle(document.querySelector('.toon-tabbar')!).display, n: bs.length, enabled: bs.filter((b) => b.getAttribute('aria-disabled') !== 'true').length, noWhy: bs.filter((b) => !document.getElementById(b.getAttribute('aria-describedby') ?? '')?.textContent).length, short: bs.filter((b) => b.getBoundingClientRect().height < 43.5).length, focus: document.activeElement?.id };
      });
      if (o.view !== 'villains' || o.tabs !== 'none') fail.push(`villains @${w}: the page did not replace the tabs (${JSON.stringify(o)})`);
      if (o.n !== 5 || o.enabled !== 0) fail.push(`villains @${w}: expected 5 greyed buttons and 0 live ones, read ${JSON.stringify(o)}`);
      if (o.noWhy !== 0 || o.short !== 0) fail.push(`villains @${w}: a button has no reason or is under 44 px (${JSON.stringify(o)})`);
      if (o.focus !== 'villains-h') fail.push(`villains @${w}: focus is on "${o.focus}", not the page's heading`);
      await v.addScriptTag({ url: '/__axe.js' });
      const ar = await v.evaluate((run) => (window as any).axe.run(document, { runOnly: run }), RUN);
      runs++;
      for (const x of ar.violations) fail.push(`villains @${w}: ${x.id} (${x.nodes.length}): ${x.help}; first ${x.nodes[0].target.join(' ')}`.slice(0, 300));
      await v.getByRole('link', { name: 'Back to dashboard' }).click();
      await v.waitForFunction(() => document.getElementById('main')!.dataset.view === 'tabs');
      await v.close();
    }
    // Secrets: the menu opens the screen. Without a key API the screen shows no key and no button; with one it lists keys,
    // a change asks, waits for the tap and ends done, and axe passes in the list, the confirm step and the "off" state.
    {
      const KEYS = { rows: [{ name: 'muse', owner: 'pedro', hasToken: true, version: '3', expires: '2027-02-10T00:00:00Z', daysLeft: 84, expired: false, renewSoon: false, inCallers: true }, { name: 'batsy', owner: 'sonia', hasToken: true, version: '1', expires: '2026-12-01T00:00:00Z', daysLeft: 13, expired: false, renewSoon: true, inCallers: true }], read: 'keys list: read 2 agents in callers.yml and 2 Vault entries; 0 expired', unparsed: 0 };
      const off = await ctx.newPage();
      await off.goto(`${server.url.origin}/`, { waitUntil: 'load' });
      await off.locator('summary[aria-label="Settings"]').click();
      await off.getByRole('link', { name: 'Secrets' }).click();
      await off.waitForSelector('#secrets:not([hidden])');
      const o = await off.evaluate(() => ({ view: document.getElementById('main')!.dataset.view, tabs: getComputedStyle(document.querySelector('.toon-tabbar')!).display, buttons: document.querySelectorAll('#secrets .dash-keys, #secrets button').length, text: document.getElementById('secrets')!.textContent ?? '', focus: document.activeElement?.id, menuOpen: (document.getElementById('settings') as HTMLDetailsElement).open }));
      if (o.view !== 'secrets' || o.tabs !== 'none') fail.push(`secrets @${w}: the screen did not replace the tabs (${JSON.stringify(o)})`);
      if (o.buttons !== 0 || !o.text.includes('cannot be managed')) fail.push(`secrets @${w}: a build with no key API shows keys or buttons, or does not say so`);
      if (o.focus !== 'secrets-h') fail.push(`secrets @${w}: focus is on "${o.focus}", not the screen's heading`);
      if (o.menuOpen) fail.push(`secrets @${w}: the menu stayed open after choosing Secrets`);
      await off.addScriptTag({ url: '/__axe.js' });
      const ar = await off.evaluate((run) => (window as any).axe.run(document, { runOnly: run }), RUN);
      runs++;
      for (const v of ar.violations) fail.push(`secrets off @${w}: ${v.id} (${v.nodes.length}): ${v.help}; first ${v.nodes[0].target.join(' ')}`.slice(0, 300));
      await off.getByRole('link', { name: 'Back to dashboard' }).click();
      await off.waitForFunction(() => document.getElementById('main')!.dataset.view === 'tabs');
      if (!(await off.locator('#now').isVisible())) fail.push(`secrets @${w}: Back did not return to the Now tab`);
      await off.close();

      const on = await ctx.newPage();
      let taps = 0;
      const posts: string[] = [];
      await on.route(server.url.origin + '/', async (r) => r.fulfill({ contentType: 'text/html', body: (await Bun.file(`${root}/index.html`).text()).replace('<title>', '<meta name="dashboard-keys" content="/api/keys"><title>') }));
      await on.route('**/api/keys/runs', (r) => { posts.push(r.request().postData() ?? ''); return r.fulfill({ status: 202, json: { requestId: 'pb-abc-123456', run: { url: 'https://github.com/x/y/actions/runs/1' } } }); });
      await on.route('**/api/keys/runs/pb-abc-123456?action=*', (r) => {
        const a = new URL(r.request().url()).searchParams.get('action');
        if (a === 'list') return r.fulfill({ json: { state: 'done', url: 'https://github.com/x/y/actions/runs/1', list: KEYS } });
        return r.fulfill({ json: { state: ++taps < 2 ? 'waiting_tap' : 'done', url: 'https://github.com/x/y/actions/runs/1' } });
      });
      await on.goto(`${server.url.origin}/#secrets`, { waitUntil: 'load' });
      await on.waitForSelector('.dash-key');
      await on.evaluate(() => document.querySelectorAll('#secrets details').forEach((d) => ((d as HTMLDetailsElement).open = true)));
      const k = await on.evaluate(() => ({ n: document.querySelectorAll('.dash-key').length, short: [...document.querySelectorAll<HTMLElement>('#secrets .toon-btn')].filter((b) => b.getBoundingClientRect().height < 43.5).length, text: document.getElementById('secrets')!.textContent ?? '' }));
      if (k.n !== 2 || k.short) fail.push(`secrets @${w}: ${k.n} key rows, ${k.short} buttons under 44 px`);
      if (!k.text.includes('expire within 21 days') && !k.text.includes('expires within 21 days')) fail.push(`secrets @${w}: a key with 13 days left does not lead the verdict`);
      if (/ca14c1dd|d620c3dd|\.access\b|cf-access|"header"/i.test(k.text)) fail.push(`secrets @${w}: the screen text names a client id or a header value`);
      await on.getByRole('button', { name: 'Renew batsy' }).click();
      await on.waitForFunction(() => document.activeElement?.textContent?.startsWith('Confirm'), null, { timeout: 3000 }).catch(() => {});
      const f = await on.evaluate(() => document.activeElement?.textContent ?? '');
      if (!f.startsWith('Confirm')) fail.push(`secrets @${w}: focus is on "${f}" after Renew, not Confirm`);
      await on.addScriptTag({ url: '/__axe.js' });
      const cr2 = await on.evaluate((run) => (window as any).axe.run(document, { runOnly: run }), RUN);
      runs++;
      for (const v of cr2.violations) fail.push(`secrets confirm @${w}: ${v.id} (${v.nodes.length}): ${v.help}; first ${v.nodes[0].target.join(' ')}`.slice(0, 300));
      if (posts.length !== 1) fail.push(`secrets @${w}: ${posts.length} requests before confirming; the list run only`);
      await on.getByRole('button', { name: 'Cancel' }).click();
      await on.waitForFunction(() => document.activeElement?.id === 'key-batsy-renew', null, { timeout: 3000 }).catch(() => {});
      if ((await on.evaluate(() => document.activeElement?.id)) !== 'key-batsy-renew') fail.push(`secrets @${w}: Cancel did not return focus to the Renew button that opened the step`);
      await on.getByRole('button', { name: 'Renew batsy' }).click();
      await on.waitForFunction(() => document.activeElement?.textContent?.startsWith('Confirm'), null, { timeout: 3000 }).catch(() => {});
      await on.getByRole('button', { name: /^Confirm/ }).click();
      if (!(await on.evaluate(() => document.activeElement?.classList.contains('dash-status')))) await on.waitForFunction(() => document.activeElement?.classList.contains('dash-status'), null, { timeout: 3000 }).catch(() => fail.push(`secrets @${w}: focus did not move to the status line after Confirm`));
      await on.waitForFunction(() => document.querySelector('#secrets .dash-status')?.textContent?.includes('waiting for your tap'));
      await on.waitForFunction(() => document.querySelector('#secrets .dash-status')?.textContent?.includes('done'), null, { timeout: 15000 });
      if (!posts.some((x) => x === '{"action":"renew","name":"batsy"}')) fail.push(`secrets @${w}: the renew request was ${JSON.stringify(posts)}`);
      await on.close();

      // The read-only build (staging): the keys the lab sent through the feed, buttons that open the steps and send nothing.
      for (const withList of [false, true]) {
        const ro = await ctx.newPage();
        const sent: string[] = [];
        await ro.route(server.url.origin + '/', async (r) => r.fulfill({ contentType: 'text/html', body: (await Bun.file(`${root}/index.html`).text()).replace('<title>', '<meta name="dashboard-keys-mode" content="readonly"><title>') }));
        await ro.route('**/api/keys/**', (r) => { sent.push(r.request().url()); return r.fulfill({ status: 500, json: {} }); });
        await ro.route('**/fixtures/dashboard.json', async (r) => {
          const feed = (await Bun.file(`${root}/fixtures/dashboard.json`).json()) as Record<string, unknown>;
          return r.fulfill({ json: withList ? { ...feed, keys: { at: new Date().toISOString(), ...KEYS } } : feed });
        });
        await ro.goto(`${server.url.origin}/#secrets`, { waitUntil: 'load' });
        await ro.waitForFunction(() => document.querySelectorAll('#secrets .dash-key').length > 0);
        await ro.evaluate(() => document.querySelectorAll('#secrets details').forEach((d) => ((d as HTMLDetailsElement).open = true)));
        const t = await ro.evaluate(() => ({ names: [...document.querySelectorAll('#secrets .dash-key-name')].map((e) => e.textContent), short: [...document.querySelectorAll<HTMLElement>('#secrets .toon-btn')].filter((b) => b.getBoundingClientRect().height < 43.5).length, text: document.getElementById('secrets')!.textContent ?? '' }));
        const want = withList ? ['batsy', 'muse'] : ['example-soon', 'example-agent', 'example-new'];
        if (JSON.stringify(t.names) !== JSON.stringify(want)) fail.push(`secrets read-only ${withList ? 'list' : 'examples'} @${w}: rows ${JSON.stringify(t.names)}`);
        if (t.short) fail.push(`secrets read-only @${w}: ${t.short} buttons under 44 px`);
        await ro.getByRole('button', { name: /^Needs you/ }).click();
        const sw = await ro.evaluate(() => ({ groups: [...document.querySelectorAll('#secrets .dash-group-h')].map((h) => h.textContent ?? ''), pressed: document.querySelector('#secrets .toon-seg-btn[aria-pressed="true"]')?.getAttribute('data-value') }));
        if (sw.pressed !== 'needs' || sw.groups.length !== 1 || !sw.groups[0]!.startsWith('Needs you')) fail.push(`secrets read-only @${w}: the Needs you switch left ${JSON.stringify(sw)}`);
        await ro.getByRole('button', { name: /^All/ }).click();
        if (!withList && !t.text.includes('not your keys')) fail.push(`secrets read-only @${w}: example rows are not labelled as examples`);
        if (withList && /example-/.test(t.text)) fail.push(`secrets read-only @${w}: example rows appear beside a real list`);
        await ro.getByRole('button', { name: withList ? 'Renew batsy' : 'Renew example-soon' }).click();
        await ro.waitForFunction(() => document.activeElement?.textContent === 'Cancel', null, { timeout: 3000 }).catch(() => fail.push(`secrets read-only @${w}: focus did not move into the confirm step`));
        const c = await ro.evaluate(() => { const b = [...document.querySelectorAll<HTMLButtonElement>('#secrets .dash-confirm button')]; return { off: b.find((x) => x.textContent?.startsWith('Confirm'))?.disabled, text: document.querySelector('.dash-confirm-box')?.textContent ?? '' }; });
        if (c.off !== true || !c.text.includes('nothing is sent')) fail.push(`secrets read-only @${w}: the confirm step is not switched off or does not say so`);
        await ro.addScriptTag({ url: '/__axe.js' });
        const rr = await ro.evaluate((run) => (window as any).axe.run(document, { runOnly: run }), RUN);
        runs++;
        for (const v of rr.violations) fail.push(`secrets read-only ${withList ? 'list' : 'examples'} @${w}: ${v.id} (${v.nodes.length}): ${v.help}; first ${v.nodes[0].target.join(' ')}`.slice(0, 300));
        await ro.getByRole('button', { name: 'Cancel' }).click();
        await ro.waitForFunction((id) => document.activeElement?.id === id, withList ? 'key-batsy-renew' : 'key-example-soon-renew', { timeout: 3000 }).catch(() => fail.push(`secrets read-only @${w}: Cancel did not return focus to the button that opened the step`));
        if (sent.length) fail.push(`secrets read-only @${w}: the page made ${sent.length} request to the key API: ${sent[0]}`);
        await ro.close();
      }
    }
    // The skip link is the first stop on a fresh load with no hash; a hash makes the kit move focus to its tab.
    await p.goto(server.url.origin + '/', { waitUntil: 'load' });
    await p.keyboard.press('Tab');
    const first = await p.evaluate(() => document.activeElement?.className);
    if (!String(first).includes('toon-skip')) fail.push(`@${w}: the first tab stop is "${first}", not the skip link`);
    const s = await p.evaluate(() => ({ h1: document.querySelectorAll('h1').length, main: document.querySelectorAll('main').length, lang: document.documentElement.lang }));
    if (s.h1 !== 1 || s.main !== 1 || !s.lang) fail.push(`@${w}: ${s.h1} h1, ${s.main} main, lang "${s.lang}"`);
    await p.close();
    await ctx.close();
  }
  const ctx = await browser.newContext({ viewport: { width: 320, height: 640 }, reducedMotion: 'reduce' });
  for (const tab of TABS) {
    const p = await ctx.newPage();
    await p.goto(`${server.url.origin}/#${tab}`, { waitUntil: 'load' });
    await p.waitForFunction(() => !document.body.textContent?.includes('Reading the feed.'));
    const sw = await p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    if (sw > 0) fail.push(`${tab} @320: scrolls sideways by ${sw}px`);
    const cut = await p.evaluate(() => {
      const vw = document.documentElement.clientWidth;
      let n = 0;
      const out: string[] = [];
      // A data table is the one thing WCAG 1.4.10 lets scroll in two dimensions. The kit puts it
      // in .toon-table-wrap, so the cells are exempt here and the wrap is checked instead: it has
      // to fit the page, and a keyboard has to reach it under a name.
      for (const w of document.querySelectorAll<HTMLElement>('main .toon-table-wrap')) {
        if (w.closest('[hidden]')) continue;
        const r = w.getBoundingClientRect();
        if (!r.width) continue;
        n++;
        if (r.right > vw + 2 || r.left < -2) out.push(`table wrap ${Math.round(r.left)} to ${Math.round(r.right)} of ${vw}`);
        if (w.scrollWidth > w.clientWidth && !(w.tabIndex === 0 && w.getAttribute('role') === 'region' && (w.getAttribute('aria-label') || w.getAttribute('aria-labelledby'))))
          out.push('table wrap scrolls with no keyboard reach or no name');
      }
      for (const el of document.querySelectorAll<HTMLElement>('main *')) {
        if (el.closest('[hidden], [aria-hidden="true"], svg, .toon-table-wrap')) continue;
        if (![...el.childNodes].some((t) => t.nodeType === 3 && t.textContent!.trim())) continue;
        const r = el.getBoundingClientRect();
        if (!r.width) continue;
        n++;
        if (r.right > vw + 2 || r.left < -2) out.push(`${el.tagName.toLowerCase()} "${(el.textContent ?? '').trim().slice(0, 30)}" ${Math.round(r.left)} to ${Math.round(r.right)} of ${vw}`);
      }
      return { n, out };
    });
    measured += cut.n;
    for (const c of cut.out.slice(0, 3)) fail.push(`${tab} @320: cut off: ${c}`);
    await p.close();
  }
  await ctx.close();
} finally {
  await browser.close();
  server.stop(true);
}
console.log(`a11y: ${runs} axe runs (5 tabs x 4 feed states x 2 widths, plus the switch confirm and the two Secrets states and the two read-only states and the Villains preview at each width), the switch confirm flow, ${polls} poll checks and the skip link at 2 widths, ${measured} elements measured at 320 px, the fold and text size on ${folds} phone tabs; ${rules} rule passes, ${fail.length} failures`);
if (runs !== TABS.length * Object.keys(states).length * 2 + 12 || measured < 20 || polls !== 2 || folds !== TABS.length) { console.error(`a11y check read too little: ${runs} runs, ${measured} elements measured, ${polls} poll checks, ${folds} phone tabs read for the fold`); process.exit(1); }
if (fail.length) { console.error('a11y check FAILED:\n- ' + fail.join('\n- ')); process.exit(1); }
