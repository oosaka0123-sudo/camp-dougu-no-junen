import { chromium, firefox, webkit } from 'playwright';

const base = process.env.QA_BASE_URL || 'http://127.0.0.1:4173/';
const pages = [
  '', 'concept/', 'longseller/', 'longseller/snowpeak-takibi/', 'longseller/soto-windmaster/', 'longseller/coleman-286a/', 'longseller/helinox-chair-one/', 'longseller/montbell-moonlight/', 'categories/', 'archive/', 'repair/', 'value/',
  'journal/', 'about/', 'contact/', 'privacy/', 'rankings/torch/'
];
const viewports = [
  ['360',360,800], ['390',390,844], ['430',430,900],
  ['tablet',768,1024], ['laptop',1366,768],
  ['desktop',1440,1000], ['large',1920,1080],
];
const engines = [['chromium', chromium], ['firefox', firefox], ['webkit', webkit]];

let failed = false;

const isIgnorableConsoleError = (message) =>
  /Cookie .+ has been rejected because it is in a cross-site context and its .SameSite. is .Lax. or .Strict./i.test(message);

// Dedicated opening-video check: validate source and autoplay/muted attributes without relying on Linux H.264 decoding.
{
  const browser = await chromium.launch({ headless:true });
  const context = await browser.newContext({ viewport:{width:1440,height:900}, reducedMotion:'no-preference' });
  const page = await context.newPage();
  const errors = [];
  page.on('console', msg => { if (msg.type() === 'error' && !isIgnorableConsoleError(msg.text())) errors.push(msg.text()); });
  page.on('pageerror', err => errors.push(String(err)));
  await page.goto(base, { waitUntil:'load' });

  const attrs = await page.locator('[data-opening] video').evaluate((v) => ({
    muted: v.muted,
    autoplay: v.autoplay,
    playsInline: v.playsInline,
    source: v.querySelector('source')?.getAttribute('src') || ''
  }));
  const sourceUrl = new URL(attrs.source, base).href;
  const response = await page.request.get(sourceUrl);
  const contentType = response.headers()['content-type'] || '';
  const openingOk =
    attrs.muted &&
    attrs.autoplay &&
    attrs.playsInline &&
    sourceUrl.endsWith('/media/opening.mp4') &&
    response.status() === 200 &&
    contentType.includes('video/mp4') &&
    errors.length === 0;

  console.log(JSON.stringify({check:'opening-video',attrs,sourceUrl,status:response.status(),contentType,errors,ok:openingOk}));
  if (!openingOk) failed = true;
  await context.close();
  await browser.close();
}

// Regression: static content must remain readable without scripting; denied storage must not trap the opening.
{
  const browser = await chromium.launch({ headless:true });
  const noJs = await browser.newContext({ javaScriptEnabled:false, viewport:{width:390,height:844}, reducedMotion:'no-preference' });
  const page = await noJs.newPage();
  const res = await page.goto(base, { waitUntil:'load' });
  const heroOpacity = await page.locator('h1').evaluate(h => getComputedStyle(h.closest('[data-reveal]') || h).opacity);
  const openingHidden = await page.locator('[data-opening]').isHidden();
  const noJsOk = !!res?.ok() && heroOpacity === '1' && openingHidden;
  console.log(JSON.stringify({check:'no-javascript',heroOpacity,openingHidden,ok:noJsOk}));
  if (!noJsOk) failed = true;
  await noJs.close();

  const denied = await browser.newContext({ viewport:{width:390,height:844}, reducedMotion:'no-preference' });
  const deniedPage = await denied.newPage();
  const errors = [];
  deniedPage.on('pageerror', err => errors.push(String(err)));
  await deniedPage.addInitScript(() => {
    Object.defineProperty(window,'sessionStorage',{
      configurable:true, get(){ throw new DOMException('Storage denied','SecurityError'); }
    });
    // Isolate keyboard dismissal from media decoding/end events in headless CI.
    for (const type of ['error','ended']) document.addEventListener(type, event => {
      if (event.target instanceof HTMLMediaElement || event.target instanceof HTMLSourceElement) event.stopImmediatePropagation();
    }, true);
  });
  await deniedPage.goto(base,{waitUntil:'domcontentloaded'});
  const overlay = deniedPage.locator('[data-opening]');
  const skip = deniedPage.locator('[data-opening][data-active]:not(.is-leaving) [data-opening-skip]');
  await skip.waitFor({state:'visible',timeout:5000});
  await deniedPage.keyboard.press('Tab');
  const keyboardOk = await skip.evaluate(el => document.activeElement === el);
  await deniedPage.keyboard.press('Escape');
  const dismissed = await overlay.waitFor({state:'hidden',timeout:2000}).then(()=>true,()=>false);
  const restored = await deniedPage.locator('main').evaluate(el => !el.inert && document.activeElement === el);
  const deniedOk = dismissed && restored && keyboardOk && errors.length === 0;
  console.log(JSON.stringify({check:'storage-denied',dismissed,restored,keyboardOk,errors,ok:deniedOk}));
  if (!deniedOk) failed = true;
  await denied.close();

  const reduced = await browser.newContext({ viewport:{width:390,height:844}, reducedMotion:'reduce' });
  const reducedPage = await reduced.newPage();
  await reducedPage.goto(base,{waitUntil:'load'});
  const reducedHidden = await reducedPage.locator('[data-opening]').isHidden();
  const reducedOpacity = await reducedPage.locator('h1').evaluate(h => getComputedStyle(h.closest('[data-reveal]') || h).opacity);
  const reducedOk = reducedHidden && reducedOpacity === '1';
  console.log(JSON.stringify({check:'reduced-motion',reducedHidden,reducedOpacity,ok:reducedOk}));
  if (!reducedOk) failed = true;
  await reduced.close();
  const seen = await browser.newContext({viewport:{width:390,height:844}});
  const seenPage = await seen.newPage();
  await seenPage.addInitScript(() => sessionStorage.setItem('camp-ten-opening','1'));
  await seenPage.goto(base,{waitUntil:'load'});
  const seenOk = await seenPage.locator('[data-opening]').isHidden() && await seenPage.locator('main').evaluate(el => !el.inert);
  console.log(JSON.stringify({check:'opening-already-seen',ok:seenOk}));
  if (!seenOk) failed = true;
  await seen.close();
  await browser.close();
}

for (const [engineName, launcher] of engines) {
  const browser = await launcher.launch({ headless:true });
  for (const [label,width,height] of viewports) {
    const context = await browser.newContext({ viewport:{width,height}, reducedMotion:'no-preference' });
    for (const path of pages) {
      const page = await context.newPage();
      const errors = [];
      page.on('console', msg => { if (msg.type() === 'error' && !isIgnorableConsoleError(msg.text())) errors.push(msg.text()); });
      page.on('pageerror', err => errors.push(String(err)));

      await page.addInitScript(() => sessionStorage.setItem('camp-ten-opening','1'));
      const res = await page.goto(new URL(path, base).href, { waitUntil:'load' });
      await page.locator('img[loading="lazy"]').evaluateAll(imgs => imgs.forEach(img => img.loading='eager'));
      await page.waitForFunction(() => [...document.images].every(img => img.complete), {timeout: 15000}).catch(()=>{});
      await page.waitForTimeout(80);

      const status = res?.status() || 0;
      const metrics = await page.evaluate(() => ({
        iw: innerWidth,
        sw: document.documentElement.scrollWidth,
        h1: document.querySelector('h1')?.textContent?.trim() || '',
        imgs: [...document.images].map(i => ({src:i.currentSrc || i.src, broken:!i.complete || i.naturalWidth === 0 || i.dataset.photoFallback === 'true'}))
      }));
      const overflow = metrics.sw > metrics.iw + 1;
      const brokenImages = metrics.imgs.filter(x => x.broken);

      let menuOk = true;
      if (width <= 768 && path === '') {
        const trigger = page.locator('[data-menu-open]');
        menuOk = await trigger.isVisible();
        if (menuOk) {
          await trigger.click();
          menuOk = await page.locator('[data-menu][data-open="true"]').isVisible()
            && await page.locator('[data-menu-close]').isVisible();
          if (menuOk) await page.locator('[data-menu-close]').click();
        }
      }

      const internal = await page.evaluate(() => [...new Set([...document.querySelectorAll('a[href]')].map(a=>a.href).filter(h=>h.startsWith(location.origin+'/')).map(h=>h.split('#')[0]))]);
      const brokenLinks=[];
      if(engineName==='chromium' && label==='390') for(const url of internal) { const response=await page.request.get(url); if(!response.ok()) brokenLinks.push(url); }
      const ok = brokenLinks.length===0 && status < 400 && !!metrics.h1 && !overflow && errors.length === 0 && brokenImages.length === 0 && menuOk;
      console.log(JSON.stringify({engine:engineName,label,path:path||'/',status,h1:metrics.h1,overflow,errors,brokenImages,brokenLinks,menuOk,ok}));
      if (!ok) failed = true;
      await page.close();
    }
    await context.close();
  }
  await browser.close();
}
if (failed) process.exit(1);
