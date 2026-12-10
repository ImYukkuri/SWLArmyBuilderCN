/* Optional real-browser regression: npm run test:scroll (requires Playwright).
 * PLAYWRIGHT_CHROMIUM_EXECUTABLE may point at an existing Chrome installation.
 * BUILDER_TEST_URL can target the real local server. Requests remain read-only;
 * browser storage is isolated and discarded.
 */
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {createServer} = require('node:http');
const {readFile} = require('node:fs/promises');
const path = require('node:path');
const {chromium} = require('playwright');
let server, browser, base;
const root = path.resolve(__dirname, '..');
before(async () => {
  // Also run against the real local server to catch missing runtime routes.
  if (process.env.BUILDER_TEST_URL) {
    base = process.env.BUILDER_TEST_URL.replace(/\/?$/, '/');
  } else {
    server = createServer(async (req, res) => {
      const file = path.resolve(root, '.' + decodeURIComponent(new URL(req.url, 'http://local').pathname).replace(/\/$/, '/index.html'));
      if (!file.startsWith(root + path.sep)) {res.writeHead(403).end(); return;}
      try {
        const body = await readFile(file);
        res.setHeader('Content-Type', {'.js':'text/javascript','.css':'text/css','.html':'text/html','.json':'application/json',
          '.webp':'image/webp','.png':'image/png','.jpg':'image/jpeg','.ttf':'font/ttf'}[path.extname(file)] || 'application/octet-stream');
        res.setHeader('Cache-Control', 'no-store');res.end(body);
      } catch {res.writeHead(404).end();}
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}/`;
  }
  browser = await chromium.launch({headless:true, executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined});
});
after(async () => {await browser?.close(); if (server) await new Promise(resolve => server.close(resolve));});

async function setup(t, mobile = true) {
  const context = await browser.newContext({viewport:mobile ? {width:390,height:844} : {width:1440,height:1000},
    isMobile:mobile,hasTouch:mobile});
  const page = await context.newPage(), errors = [];
  page.on('pageerror', e => errors.push(e.message));
  t.after(async () => {await context.close();assert.deepEqual(errors, []);});
  await page.goto(base);await page.waitForFunction(() => typeof data !== 'undefined' && data);
  await page.evaluate(() => {
    const record = BuilderLibrary.create(1, 'Scroll regression', data, uid, new Date().toISOString());
    record.army.units = Object.values(data.units).filter(u => !u.isCounterpart && u.usage !== 'counterpart' &&
      u.factionId === 1 && u.upgradeSlots?.length).slice(0,18).map(u => ({unitId:u.id,instanceId:uid(),upgrades:[]}));
    openRoster(record);
  });
  await page.evaluate(() => document.fonts.ready);
  return page;
}
async function frames(page) {await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));}
async function positionAt(page, locator) {
  await locator.scrollIntoViewIfNeeded();await frames(page);
  const y = await page.evaluate(() => scrollY);assert(y > 600, 'probe must be well below the page header');return y;
}
async function samePosition(page, y) {
  await frames(page);
  assert(Math.abs(await page.evaluate(() => scrollY) - y) <= 2, `page should stay at ${y}`);
  assert.equal(await page.locator('html').evaluate(n => n.classList.contains('page-overlay-open')), false);
}

test('play unit detail uses the builder attribute, rule and weapon components below the full card', async t => {
  const page = await setup(t);
  await page.evaluate(() => {
    army.units = [{instanceId: uid(), unitId: 'rebels-lando', upgrades: [
      {instanceId: uid(), upgradeId: 'command-lead', slotIndex: 0}
    ]}];
    render();
  });
  await page.locator('#army-units .expand-unit').click();
  const snapshot = card => card.evaluate(node => {
    const text = selector => [...node.querySelectorAll(selector)].map(item => item.textContent.trim());
    const weapon = node.querySelector('.weapon-card');
    return {
      stats: text('.attribute:not([aria-label^="人数"])'),
      phases: text('.phase-title'),
      weapons: text('.weapon-title'),
      weaponBackground: getComputedStyle(weapon).backgroundColor
    };
  });
  const expected = await snapshot(page.locator('#army-units .roster-unit'));
  assert(expected.phases.length && expected.weapons.length);
  await page.locator('#roster-play').click();
  await page.locator('.home-action-secondary').click();
  await page.getByRole('button', {name: '我方军表', exact: true}).click();
  const unitArt = page.locator('#play-roster .unit-card-piece .roster-art');
  await unitArt.click();
  const detail = page.locator('[data-detail-dialog]');
  const image = await detail.locator('.detail-image img').boundingBox();
  const card = detail.locator('.roster-unit');
  assert(image && image.y + image.height <= (await card.boundingBox()).y);
  assert.deepEqual(await snapshot(card), expected);
  assert.equal(await card.locator('[data-phase="army_building"]').count(), 0);
  const toggles = card.locator('.rule-tag-toggle');
  assert(await card.locator('.selected-upgrades .rule-tag-toggle').count() > 0);
  const count = await toggles.count();
  assert(count > 1);
  assert.equal(await card.locator('.rule-tag-toggle[aria-expanded=false]').count(), count);
  await detail.getByRole('button', {name: '展开全部词条'}).click();
  assert.equal(await card.locator('.rule-tag-toggle[aria-expanded=true]').count(), count);
  await toggles.first().click();
  await detail.getByRole('button', {name: '展开全部词条'}).click();
  await detail.getByRole('button', {name: '收起全部词条'}).click();
  assert.equal(await card.locator('.rule-tag-toggle[aria-expanded=false]').count(), count);
  await card.locator('.phase-tags .rule-tag-main').first().click();
  const rule = detail.locator('.unit-card-subdialog');
  await rule.getByRole('tab', {name: '完整规则'}).click();
  assert.equal(await rule.getByRole('tab', {name: '完整规则'}).getAttribute('aria-selected'), 'true');
  await rule.getByRole('button', {name: '关闭词条'}).click();
  await rule.waitFor({state: 'detached'});
  assert.equal(await detail.evaluate(node => node.open), true);
  await detail.getByRole('button', {name: '展开全部词条'}).click();
  await detail.getByRole('button', {name: '关闭', exact: true}).click();
  await unitArt.click();
  assert.equal(await card.locator('.rule-tag-toggle[aria-expanded=false]').count(), count);

  await detail.getByRole('button', {name: '关闭', exact: true}).click();
  await page.locator('#play-roster .upgrade-piece .roster-art').click();
  const upgrade = detail.locator('.card-detail-page[data-upgrade]');
  assert.equal(await upgrade.locator('.upgrade-effect').evaluate(node => getComputedStyle(node).fontSize), '16px');
  assert.equal(await upgrade.locator('.rule-tag-main').first().evaluate(node => getComputedStyle(node).fontSize), '14px');
  assert(await upgrade.locator('.detail-image img').evaluate(async node => {
    await node.decode();
    const {width, height} = node.getBoundingClientRect();
    return width <= 280 && height <= innerHeight * 0.48 + 1 &&
      Math.abs(width / height - node.naturalWidth / node.naturalHeight) < 0.01;
  }));
  assert.equal(await detail.getByRole('button', {name: '展开全部词条'}).isVisible(), false);
});

for (const mobile of [true, false]) test(`${mobile ? 'mobile' : 'desktop'} play roster wraps upgrades and retains page position during card updates`, async t => {
  const page = await setup(t, mobile);
  const press = locator => mobile ? locator.tap() : locator.click();
  await page.evaluate(() => {
    army.units[12].upgrades = Array.from({length: 14}, (_, slotIndex) => ({
      instanceId: uid(), upgradeId: "grenade-impact", slotIndex
    }));
  });
  await page.locator('#roster-play').click();
  await page.locator('.home-action-secondary').click();
  await page.getByRole('button', {name: '我方军表', exact: true}).click();
  const row = page.locator('#play-roster .unit').nth(12);
  const unit = row.locator('.unit-card-piece');
  const layout = await row.locator('.roster-art').evaluateAll(cards => {
    const boxes = cards.map(card => card.getBoundingClientRect());
    const first = boxes[0];
    const wrapped = boxes.find(box => box.top > first.top);
    return {
      widthRatio: first.width / cards[0].closest('.unit').clientWidth,
      upgradeRatio: boxes[1].width / first.height,
      aligned: boxes[1].top === first.top && boxes[1].height === first.height,
      wrapsFromStart: wrapped?.left === first.left
    };
  });
  assert(Math.abs(layout.widthRatio - 0.37) < 0.01);
  assert(Math.abs(layout.upgradeRatio - 725 / 1040) < 0.01);
  assert(layout.aligned && layout.wrapsFromStart);
  const exhausted = unit.getByRole('button', {name: '横置'});
  const y = await positionAt(page, exhausted);
  await press(exhausted);
  assert.equal(await exhausted.getAttribute('aria-pressed'), 'true');
  await samePosition(page, y);
  await press(unit.getByRole('button', {name: '就绪'}));
  await samePosition(page, y);

  const lastUpgrade = row.locator('.upgrade-piece').last();
  const remove = lastUpgrade.getByRole('button', {name: '移除'});
  const upgradeY = await positionAt(page, remove);
  assert(await row.evaluate(node => node.scrollWidth <= node.clientWidth + 1));
  await press(remove);
  assert.equal(await remove.getAttribute('aria-pressed'), 'true');
  await samePosition(page, upgradeY);

  await press(lastUpgrade.locator('.roster-art'));
  await press(page.locator('[data-detail-dialog]').getByRole('button', {name: '关闭'}));
  await samePosition(page, upgradeY);

  const toggle = page.getByRole('checkbox', {name: '显示单位词条'});
  assert.equal(await toggle.isChecked(), false);
  await toggle.check();
  const rules = row.locator('.unit-keywords');
  const [art, keyword, upgrade] = await Promise.all([
    unit.locator('.roster-art').boundingBox(),
    rules.boundingBox(),
    row.locator('.upgrade-piece .roster-art').first().boundingBox()
  ]);
  assert.equal(art.y, keyword.y);
  assert(keyword.x > art.x && upgrade.y > art.y && upgrade.x === art.x);
  const upgradedRows = await row.locator('.upgrade-piece .roster-art').evaluateAll(cards =>
    cards.map(card => card.getBoundingClientRect().toJSON()));
  assert(upgradedRows.some(card => card.y >= keyword.y + keyword.height && card.x >= keyword.x));
  assert(upgradedRows.every(card => card.y >= keyword.y + keyword.height || card.right <= keyword.x + 1));
  const impact = rules.getByRole('button', {name: /冲击.*来自/}).first();
  assert.match(await impact.innerText(), /来自 冲击手雷/);
  await press(impact);
  const rule = page.getByRole('dialog', {name: '词条规则'});
  await rule.getByRole('tab', {name: '完整规则'}).click();
  await rule.getByRole('button', {name: '关闭词条'}).click();
  await rule.waitFor({state: 'detached'});
});

test('narrow play panel keeps mission scoring, card details and restart accessible', async t => {
  const page = await setup(t);
  await page.setViewportSize({width:320, height:740});
  await page.getByRole('button', {name: '对局助手', exact: true}).tap();
  await page.locator('.home-action-secondary').tap();
  await page.getByRole('checkbox', {name: '沙盒模式'}).uncheck();
  assert.equal(await page.getByRole('group', {name: '选择我方颜色'}).isVisible(), false);
  const panel = page.locator('.match-panel');
  await panel.locator('.mission-left select').selectOption('deployment-14');
  await panel.locator('.mission-right select').selectOption('objective-15');
  await panel.locator('.advantage-left select').selectOption('condition-29');
  const sections = await panel.evaluate(node => [
    '.mission-row', '.mission-scoring', '.map-and-commands', '.scoreboard', '.victory-board', '.advantage-row'
  ].map(selector => node.querySelector(selector).getBoundingClientRect().y));
  assert(sections.every((y, index) => !index || y > sections[index - 1]));
  const [commands, map] = await Promise.all([
    panel.locator('.command-slot').evaluateAll(nodes => nodes.map(node => node.getBoundingClientRect().toJSON())),
    panel.locator('.mission-map').boundingBox()
  ]);
  assert(commands[0].right < map.x && map.x + map.width < commands[1].left);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320);

  const add = panel.getByRole('button', {name: '蓝方增加碉堡控制分', exact: true});
  assert((await add.boundingBox()).width >= 32);
  await add.tap();
  const totals = panel.locator('.mission-group-heading').first().locator('b');
  assert.equal(await totals.first().innerText(), '1');
  const scoring = panel.locator('.mission-scoring');
  const heading = scoring.locator('summary');
  assert.equal(await scoring.evaluate(node => node.open), true);
  await heading.tap();
  assert.equal(await scoring.evaluate(node => node.open), false);
  assert.equal(await add.isVisible(), false);
  await page.getByRole('button', {name: '镜像'}).tap();
  assert.equal(await scoring.evaluate(node => node.open), false);
  await heading.tap();
  assert.equal(await add.isVisible(), true);
  assert.equal(await totals.last().getAttribute('data-color'), 'blue');
  assert.equal(await totals.last().innerText(), '1');
  await panel.locator('.mission-left .battle-preview').tap();
  const detail = page.locator('[data-detail-dialog]');
  assert.equal(await detail.locator('h2').innerText(), '迫使其就范');
  await detail.getByRole('button', {name: '关闭', exact: true}).tap();

  const records = page.locator('.match-records');
  const phase = records.getByText('本阶段流程', {exact: true});
  assert.equal(await phase.isVisible(), false);
  await records.locator('summary').first().tap();
  assert.equal(await phase.isVisible(), true);
  const reset = page.getByRole('button', {name: '重新设置', exact: true});
  page.once('dialog', dialog => dialog.dismiss());
  await reset.tap();
  assert.equal(await panel.isVisible(), true);
  page.once('dialog', dialog => dialog.accept());
  await reset.tap();
  assert.equal(await page.getByRole('button', {name: '开始设置流程'}).isVisible(), true);
});

test('opponent roster can be imported in place and sandbox mission replacement resets related scoring', async t => {
  const page = await setup(t);
  await page.evaluate(() => {
    army.units = [{unitId: 'rebels-rebel-troopers', instanceId: uid(), upgrades: []}];
  });
  const opponent = await page.evaluate(() => {
    const makeId = () => crypto.randomUUID();
    const record = BuilderLibrary.create(2, '临场导入军表', data, makeId, new Date().toISOString());
    record.army.units = [{unitId: 'empire-stormtroopers', instanceId: makeId(), upgrades: [
      {upgradeId: 'gear-binoculars', instanceId: makeId(), slotIndex: 0}
    ]}];
    return JSON.stringify(record);
  });
  await page.locator('#roster-play').click();
  await page.getByRole('button', {name: '沙盒模式 自由设定任务/优势卡/红蓝方'}).click();
  assert.equal(await page.getByRole('checkbox', {name: '沙盒模式'}).isChecked(), true);

  const panel = page.locator('.match-panel');
  await panel.locator('.advantage-left .mission-replace-empty').click();
  let choices = page.locator('[data-sandbox-mission] .sandbox-mission-choice');
  assert(await choices.filter({hasText: '混乱命令'}).count() > 0);
  assert(await choices.filter({hasText: '高级情报'}).count() > 0);
  assert.equal(await choices.filter({hasText: '极端纪律'}).count(), 0);
  await page.locator('[data-sandbox-mission]').getByRole('button', {name: '关闭'}).click();

  await page.getByRole('button', {name: '对方军表', exact: true}).click();
  const importPanel = page.locator('.opponent-roster-import');
  assert.equal(await importPanel.isVisible(), true);
  await importPanel.locator('summary').click();
  await importPanel.locator('textarea').fill(opponent);
  await importPanel.getByRole('button', {name: '导入对方军表'}).click();
  await page.locator('#play-roster .unit').filter({hasText: '冲锋队'}).waitFor();

  const effectsToggle = page.getByRole('checkbox', {name: '显示卡牌效果'});
  assert.equal(await effectsToggle.isChecked(), false);
  await effectsToggle.click();
  await page.waitForFunction(() => document.querySelector('.roster-effects-toggle input').checked);
  const upgrade = page.locator('#play-roster .upgrade-piece').first();
  const effectOverlay = upgrade.locator('.upgrade-effect-overlay');
  await effectOverlay.waitFor();
  const [overlay, card] = await Promise.all([effectOverlay.boundingBox(), upgrade.locator('.roster-art').boundingBox()]);
  assert(overlay.height <= card.height * .5 + 1);
  for (const width of [320, 390, 1280]) {
    await page.setViewportSize({width, height: 900});
    const [effectBounds, cardBounds, pageWidth] = await Promise.all([
      effectOverlay.boundingBox(), upgrade.locator('.roster-art').boundingBox(),
      page.evaluate(() => document.documentElement.scrollWidth)
    ]);
    assert(effectBounds.height <= cardBounds.height * .5 + 1, width);
    assert.equal(pageWidth, width);
  }
  await page.setViewportSize({width: 390, height: 844});
  await effectOverlay.click();
  const detail = page.locator('[data-detail-dialog]');
  assert.equal(await detail.locator('h2').innerText(), '电子望远镜');
  await detail.getByRole('button', {name: '关闭'}).click();

  const states = upgrade.getByRole('group', {name: '升级卡状态'}).getByRole('button');
  await states.nth(0).click();
  assert.equal(await states.nth(1).getAttribute('aria-pressed'), 'true');
  await states.nth(1).click();
  assert.equal(await states.nth(0).getAttribute('aria-pressed'), 'true');
  await states.nth(2).click();
  assert.equal(await states.nth(2).getAttribute('aria-pressed'), 'true');
  await states.nth(1).click();
  assert.equal(await states.nth(1).getAttribute('aria-pressed'), 'true');

  await page.getByRole('button', {name: '任务与计分', exact: true}).click();
  await panel.locator('.advantage-right .mission-replace-empty').click();
  choices = page.locator('[data-sandbox-mission] .sandbox-mission-choice');
  assert(await choices.filter({hasText: '极端纪律'}).count() > 0);
  assert.equal(await choices.filter({hasText: '混乱命令'}).count(), 0);
  await page.locator('[data-sandbox-mission]').getByRole('button', {name: '关闭'}).click();
  await panel.locator('.mission-left .mission-replace-empty').click();
  const picker = page.locator('[data-sandbox-mission]');
  await picker.getByRole('button', {name: '拦截信号', exact: true}).first().click();
  const score = panel.locator('.mission-scoring');
  const controlScore = score.getByRole('button', {name: '蓝方增加控制得分', exact: true});
  await controlScore.click();
  assert.equal(await score.locator('.mission-group-heading').first().locator('[data-color=blue]').innerText(), '1');
  await panel.getByRole('button', {name: '蓝方指挥卡', exact: true}).click();
  await page.locator('[data-command-picker] [data-action="chooseCommand"]').first().click();
  assert.equal(await panel.locator('.command-left .command-back').isVisible(), true);
  const colorPicker = page.getByRole('group', {name: '选择我方颜色'});
  await colorPicker.getByRole('button', {name: '我方红色'}).click();
  assert.equal(await score.locator('.mission-group-heading').first().locator('[data-color=red]').innerText(), '1');
  assert.equal(await score.locator('.mission-group-heading').first().locator('[data-color=blue]').innerText(), '0');
  assert.equal(await panel.locator('.command-right .command-back').isVisible(), true);
  await page.getByRole('button', {name: '我方军表', exact: true}).click();
  assert.equal(await page.locator('#play-roster > header small').innerText(), '红方');
  assert.equal(await page.getByRole('button', {name: '红方 情报标记', exact: true}).count(), 5);
  await page.reload();
  await colorPicker.getByRole('button', {name: '我方红色', pressed: true}).waitFor();
  assert.equal(await page.getByRole('checkbox', {name: '沙盒模式'}).isChecked(), true);
  await colorPicker.getByRole('button', {name: '我方蓝色'}).click();
  assert.equal(await score.locator('.mission-group-heading').first().locator('[data-color=blue]').innerText(), '1');

  await panel.locator('.mission-left .mission-replace-overlay').click();
  await picker.getByRole('button', {name: '突破', exact: true}).click();
  assert.equal(await score.locator('.mission-group-heading').first().locator('[data-color=blue]').innerText(), '0');
  const match = await page.evaluate(() => JSON.parse(sessionStorage.getItem('swl.play.session:' + new URL(location.href).searchParams.get('roster'))).match);
  assert(match.scoreEvents.some(event => event.category === 'primary' && event.reversed));
  assert.equal(match.tokens.filter(token => token.missionCategory === 'primary').length, 0);

  await panel.locator('.advantage-right .mission-replace-empty').click();
  choices = page.locator('[data-sandbox-mission] .sandbox-mission-choice');
  assert.equal(await choices.filter({hasText: '混乱命令'}).count(), 0);
  assert(await choices.filter({hasText: '极端纪律'}).count() > 0);
  await picker.getByRole('button', {name: '关闭'}).click();
});

for (const mobile of [true, false]) test(`${mobile ? 'touch' : 'mouse'} moves play tokens above unit cards and back to the tray`, async t => {
  const page = await setup(t, mobile);
  if (!mobile) await page.setViewportSize({width: 1440, height: 1200});
  await page.evaluate(() => { army.units.splice(2); });
  await page.locator('#roster-play').click();
  await page.locator('.home-action-secondary').click();
  await page.getByRole('button', {name: '我方军表', exact: true}).click();
  const roster = page.locator('#play-roster');
  const tray = roster.locator('.token-tray');
  const units = roster.locator('.unit');
  const tokenRows = roster.locator('.unit-tokens');
  const token = roster.getByRole('button', {name: '蓝方 赏金', exact: true});
  const capture = mobile && await page.context().newCDPSession(page);
  const drag = async (from, to, cancel = false) => {
    const source = await from.boundingBox();
    const target = await to.boundingBox();
    const start = {x: source.x + source.width / 2, y: source.y + source.height / 2};
    // Use the area near the right edge to exercise dropping beyond the unit card art.
    const end = {x: target.x + target.width - 12, y: target.y + target.height / 2};
    if (mobile) {
      await capture.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [start]});
      await capture.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: [end]});
    } else {
      await page.mouse.move(start.x, start.y);
      await page.mouse.down();
      await page.mouse.move(end.x, end.y);
    }
    await page.waitForFunction(() => document.querySelector('.token-drop-active'), null, {timeout: 2000});
    assert.equal(await to.evaluate(node => node.classList.contains('token-drop-active')), true);
    if (mobile) await capture.send('Input.dispatchTouchEvent', {type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: []});
    else await page.mouse.up();
    assert.equal(await page.locator('.token-drag-preview').count(), 0);
  };

  assert.deepEqual(await tokenRows.evaluateAll(rows => rows.map(row => row.offsetHeight)), [0, 0]);
  await roster.getByRole('button', {name: '添加赏金', exact: true}).click();
  await drag(token, units.first());
  await tokenRows.first().getByRole('button', {name: '蓝方 赏金', exact: true}).waitFor();
  const row = await tokenRows.first().boundingBox();
  assert(row.height > 0 && row.y + row.height <= (await units.first().locator('.roster-art').boundingBox()).y);
  if (mobile) {
    await drag(token, units.last(), true);
    assert.equal(await tokenRows.first().locator('.token-chip').count(), 1);
  }
  await drag(token, units.last());
  await tokenRows.last().getByRole('button', {name: '蓝方 赏金', exact: true}).waitFor();
  assert.equal(await tokenRows.first().evaluate(node => node.offsetHeight), 0);
  await drag(token, tray);
  await tray.getByRole('button', {name: '蓝方 赏金', exact: true}).waitFor();
  assert.deepEqual(await tokenRows.evaluateAll(rows => rows.map(row => row.offsetHeight)), [0, 0]);
  assert.equal(await page.locator('[data-detail-dialog]').evaluate(node => node.open), false);
  await (mobile ? token.tap() : token.click());
  await page.waitForFunction(() => document.querySelector('.token-tray .token-chip[aria-pressed=true]'), null, {timeout: 2000});
});

for (const mobile of [true,false]) test(`${mobile?'mobile':'desktop'} four factions keep mercenaries last under every personal sort`,async t=>{
  const page=await setup(t,mobile);
  for(const faction of [1,2,4,5]){
    const result=await page.evaluate(faction=>{
      if(browser)closeBrowser();
      openRoster(BuilderLibrary.create(faction,'Mercenary sorting',data,uid,new Date().toISOString()));
      selectContext({mode:'units',rank:2});
      const merc=c=>RulesCore.armyMembership(c,army.armyId,data.pkg,data.defs)?.tierPools?.includes('mercenary');
      const eligible=currentCandidates.filter(c=>itemState(c).ok),hire=eligible.find(merc);
      if(!hire||!eligible.some(c=>!merc(c)))throw Error('Need native and mercenary candidates in faction '+faction);
      cardUsage.recordMany([{kind:'units',card:hire,count:1000}]);cardUsage.toggleFavorite('units',hire);
      const results=[];
      for(const mode of ['usage','recent','favorites','name','points']){
        $('#candidate-sort').value=mode;filterCandidates();
        const flags=[...document.querySelectorAll('#card-grid .unit-candidate')].map(n=>merc(data.units[n.dataset.id]));
        const first=flags.indexOf(true);
        results.push({mode,grouped:first>0&&flags.slice(first).every(Boolean)});
      }
      return results;
    },faction);
    for(const r of result)assert.equal(r.grouped,true,`faction ${faction} / ${r.mode}`);
  }
  // Bright Tree Village explicitly treats its Ewoks as native, despite their
  // mercenary status in the base Rebel army.
  const override=await page.evaluate(()=>{
    closeBrowser();openRoster(BuilderLibrary.create(1,'Native override',data,uid,new Date().toISOString()));
    const force=Object.entries(data.pkg.battleForces).find(([,bf])=>bf.name==='Bright Tree Village');
    if(!force)throw Error('Missing Bright Tree Village');army.armyId=Number(force[0]);render();
    selectContext({mode:'units',rank:2});
    const ewok=currentCandidates.find(c=>/Ewok/i.test(c.name.en)&&itemState(c).ok);
    if(!ewok)throw Error('Missing native Ewok');
    cardUsage.toggleFavorite('units',ewok);$('#candidate-sort').value='favorites';filterCandidates();
    return {expected:ewok.id,first:$('#card-grid .unit-candidate').dataset.id};
  });
  assert.equal(override.first,override.expected);
});

test('card editors display immutable numeric IDs and unit copies start without one',async t=>{
  const page=await setup(t,false);
  await page.goto(base+'units.html');
  const numeric=page.getByRole('textbox',{name:'数字 ID',exact:true});
  await numeric.waitFor();assert.equal(await numeric.evaluate(n=>n.readOnly),true);
  assert.match(await numeric.inputValue(),/^\d+$/);
  await page.locator('#copy-unit').click();
  assert.equal(await numeric.inputValue(),'');assert.equal(await numeric.getAttribute('placeholder'),'保存时自动分配');
  await page.goto(base+'upgrades.html');
  await numeric.waitFor();assert.equal(await numeric.evaluate(n=>n.readOnly),true);
  assert.match(await numeric.inputValue(),/^\d+$/);
});

for (const mobile of [true,false]) test(`${mobile?'mobile':'desktop'} personal sorting only counts successful choices and never reads storage on candidate queries`,async t=>{
  const context=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:1000},isMobile:mobile,hasTouch:mobile});
  const page=await context.newPage(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  t.after(async()=>{await context.close();assert.deepEqual(errors,[]);});
  await page.addInitScript(()=>{
    window.preferenceIO={reads:0,writes:0};
    const get=Storage.prototype.getItem,set=Storage.prototype.setItem;
    Storage.prototype.getItem=function(key){if(key==='legion-user-preferences')preferenceIO.reads++;return get.call(this,key);};
    Storage.prototype.setItem=function(key,value){if(key==='legion-user-preferences')preferenceIO.writes++;return set.call(this,key,value);};
  });
  await page.goto(base);await page.waitForFunction(()=>typeof data!=='undefined'&&data);
  await page.evaluate(()=>{
    openRoster(BuilderLibrary.create(1,'Personal sorting',data,uid,new Date().toISOString()));
    for(let i=0;i<5;i++){selectContext({mode:'units',rank:2});filterCandidates();closeBrowser();}
    selectContext({mode:'units',rank:2});
  });
  assert.deepEqual(await page.evaluate(()=>preferenceIO),{reads:1,writes:0});
  assert.equal(await page.locator('#candidate-sort').inputValue(),'usage');
  const unit=page.locator('.unit-candidate[data-id="rebels-rebel-troopers"]');
  assert.equal(await unit.locator('.candidate-unit-meta').textContent().then(s=>s.includes('独特')),false);
  await unit.locator('.favorite-card').click();
  assert.equal(await unit.locator('.favorite-card').getAttribute('aria-pressed'),'true');
  assert.equal(await page.evaluate(()=>army.units.length),0,'favorite must not add the unit');
  await page.selectOption('#candidate-sort','favorites');
  assert.equal(await page.locator('.unit-candidate').first().getAttribute('data-id'),'rebels-rebel-troopers');
  await unit.locator('.candidate-unit-name').click();
  assert.equal(await page.evaluate(()=>cardUsage.stats('units',data.units['rebels-rebel-troopers']).count),1);
  await page.locator('#army-units .copy-unit').click();
  assert.equal(await page.evaluate(()=>cardUsage.stats('units',data.units['rebels-rebel-troopers']).count),2);
  const slot=await page.evaluate(()=>{
    const inst=army.units[0],records=unitSlotRecords(data.units[inst.unitId],inst);
    const index=records.findIndex(r=>r.key==='gear');if(index<0)throw Error('gear fixture missing');
    return index;
  });
  await page.locator(`#army-units .compact-slot[data-slot-index="${slot}"] .slot-name`).click();
  await page.locator('#apply-all-units').check();
  await page.selectOption('#candidate-sort','name');
  const upgrade=page.locator('.upgrade-candidate.available[data-id="recon-intel"]');
  const upgrades=page.locator('.upgrade-candidate.available');
  const selected=await upgrade.count()?upgrade:upgrades.first(), upgradeId=await selected.getAttribute('data-id');
  await selected.locator('.favorite-card').click();
  assert.equal(await page.evaluate(id=>cardUsage.stats('upgrades',data.upgrades[id]).count,upgradeId),0);
  await selected.locator('h3').click();
  assert.equal(await page.evaluate(id=>cardUsage.stats('upgrades',data.upgrades[id]).count,upgradeId),2);
  await page.evaluate(()=>{
    if(browser)closeBrowser();
    // Reject an impossible choice through the real UI callback, not just the pure model.
    const inst=army.units[0],index=unitSlotRecords(data.units[inst.unitId],inst).findIndex(s=>s.key==='gear');
    selectContext({mode:'upgrades',unitInstanceId:inst.instanceId,slotIndex:index,slotKey:'gear'});
    choose(data.upgrades['force-push']);closeBrowser();
    cardUsage.flush();
  });
  const before=await page.evaluate(()=>({...preferenceIO}));
  await page.evaluate(()=>{
    for(let i=0;i<5;i++){
      selectContext({mode:'units',rank:2});filterCandidates();closeBrowser();
      const inst=army.units[0],slot=unitSlotRecords(data.units[inst.unitId],inst)[0];
      selectContext({mode:'upgrades',unitInstanceId:inst.instanceId,slotIndex:0,slotKey:slot.key});filterCandidates();closeBrowser();
    }
    selectContext({mode:'units',rank:1});
  });
  assert.deepEqual(await page.evaluate(()=>preferenceIO),before,'opening/filtering/closing does not touch usage storage');
  assert.equal(before.reads,1);
  assert.equal(await page.locator('.unit-candidate .candidate-unit-meta').allTextContents().then(a=>a.some(s=>s.includes('独特'))),false);
  assert.equal(await page.evaluate(()=>cardUsage.stats('upgrades',data.upgrades['force-push']).count),0);
  await page.reload();await page.waitForFunction(()=>typeof data!=='undefined'&&data);
  assert.equal(await page.evaluate(()=>cardUsage.stats('units',data.units['rebels-rebel-troopers']).count),2);
  assert.equal(await page.evaluate(id=>cardUsage.stats('upgrades',data.upgrades[id]).count,upgradeId),2);
  assert.equal(await page.evaluate(()=>cardUsage.isFavorite('units',data.units['rebels-rebel-troopers'])),true);
});

for (const mobile of [true,false]) test(`${mobile?'mobile':'desktop'} share link restores V2 native state in another browser and keeps editing URLs short`,async t=>{
  const page=await setup(t,mobile);
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw Error('denied');}}});
    openRoster(BuilderLibrary.create(4,'分享：克隆人营 🛡',data,uid,new Date().toISOString()));
  });
  await page.selectOption('#battleforce','28');
  for(const id of ['ccb_scout','ccb_decisive','ccb_reinforced']) await page.locator(`[data-option-id="${id}"]`).click();
  await page.evaluate(()=>{
    army=BuilderModel.addUnit(army,data,'republic-jedi-knight-general',uid,1).draft;
    data=RulesCore.resolveArmyData(army,data);
    const inst=army.units[0],u=RulesCore.unitFor(inst,army,data);
    const slot=RulesCore.slotListFor(data.pkg,u,inst,data.upgrades,army.armyId).findIndex(s=>s.key==='training');
    if(slot<0)throw Error('test requires a training slot');
    inst.upgrades.push({instanceId:uid(),upgradeId:'training-stance-b',slotIndex:slot,face:'both'});
    const other=structuredClone(inst);other.instanceId=uid();other.upgrades.forEach(c=>{c.instanceId=uid();c.face='back';});
    army.units.push(other);
    army.deck=Object.fromEntries(['primary','secondary','advantage'].map(kind=>[kind,deckCatalog(kind).slice(0,3).map(c=>String(c.id))]));
    army.options=['preserved-native-option'];army.contingencies=['1','2'];army.notes='保留未识别原生字段';
    render();
  });
  const initialUrl=page.url(), snapshot=await page.evaluate(()=>structuredClone({...activeRecord,army}));
  assert.match(new URL(initialUrl).hash,/^#faction\/4\/army\//);
  assert(initialUrl.length<150);
  await page.locator('#roster-share').click();
  await page.waitForFunction(()=>document.querySelector('#share-link')?.value.includes('#share/1.'));
  const link=await page.locator('#share-link').inputValue();
  assert.equal(page.url(),initialUrl,'generating a share never changes the editing URL');
  assert.deepEqual(await page.evaluate(link=>BuilderShare.readRequest(BuilderShare.request(link)),link),snapshot);
  await page.getByRole('button',{name:'复制链接',exact:true}).click();
  assert((await page.locator('#share-dialog').innerText()).includes('请复制已选中的链接'));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  if(process.env.BUILDER_QA_SCREENSHOTS)
    await page.screenshot({path:path.join(process.env.BUILDER_QA_SCREENSHOTS,`${mobile?'mobile':'desktop'}-share-dialog.png`)});
  await page.getByRole('button',{name:'关闭分享链接',exact:true}).click();
  await page.selectOption('#points-limit','800');
  assert.equal(page.url(),initialUrl);

  const receiving=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:1000},isMobile:mobile,hasTouch:mobile});
  t.after(()=>receiving.close());
  // A colliding sender ID must never overwrite an existing receiver record.
  await receiving.addInitScript(snapshot=>{
    if(!localStorage.getItem('swl-army-library'))localStorage.setItem('swl-army-library',
      JSON.stringify({version:1,migratedLegacy:true,records:[snapshot]}));
  },snapshot);
  const target=await receiving.newPage(),errors=[];
  target.on('pageerror',e=>errors.push(e.message));
  await target.goto(link);
  await target.waitForFunction(()=>typeof army!=='undefined'&&army?.units.length===2);
  assert.deepEqual(await target.evaluate(()=>army),snapshot.army);
  assert.equal(await target.locator('#roster-name').inputValue(),snapshot.name);
  assert.equal(await target.locator('#battleforce').inputValue(),'28');
  assert.equal(await target.locator('#summary-activations').innerText(),'2');
  const stored=await target.evaluate(()=>({records:BuilderLibrary.read(localStorage).records,id:activeRecord.id}));
  assert.notEqual(stored.id,snapshot.id);assert.equal(stored.records.length,2);
  assert.deepEqual(stored.records.find(r=>r.id===snapshot.id),snapshot);
  assert.match(new URL(target.url()).hash,/^#faction\/4\/army\//);
  assert.equal(new URL(target.url()).search,'');
  await target.reload();
  await target.waitForFunction(()=>typeof army!=='undefined'&&army?.units.length===2);
  assert.deepEqual(await target.evaluate(()=>army),snapshot.army);
  assert.equal(await target.evaluate(()=>BuilderLibrary.read(localStorage).records.length),2);
  await target.locator('#back-library').click();
  assert.equal(new URL(target.url()).hash,'#home');
  await target.locator(`.saved-roster[data-id="${stored.id}"] .saved-roster-main`).click();
  assert.deepEqual(await target.evaluate(()=>army),snapshot.army);
  assert.deepEqual(errors,[]);
  t.diagnostic(`Native JSON ${Buffer.byteLength(JSON.stringify(snapshot))} bytes; share code ${new URL(link).hash.length-7} characters`);
});

test('share dispatcher reads legacy query payloads and gives malformed links a recoverable error',async t=>{
  const page=await setup(t),snapshot=await page.evaluate(()=>structuredClone({...activeRecord,army}));
  const count=await page.evaluate(()=>collection.records.length);
  await page.goto(base+'?roster=j:'+encodeURIComponent(JSON.stringify(snapshot)));
  await page.waitForFunction(()=>typeof army!=='undefined'&&army?.units.length===18);
  assert.deepEqual(await page.evaluate(()=>army),snapshot.army);
  assert.equal(new URL(page.url()).search,'');
  assert.equal(await page.evaluate(()=>collection.records.length),count+1);
  await page.goto(base+'#share/1.broken');
  await page.waitForFunction(()=>document.querySelector('#status').classList.contains('error'));
  assert.deepEqual(await page.evaluate(()=>army),snapshot.army,'a failed hash navigation leaves the open roster intact');
  await page.goto(new URL('index.html#share/1.broken',base).href);
  await page.waitForFunction(()=>document.querySelector('#status').classList.contains('error'));
  assert.equal(await page.locator('#library-page').isVisible(),true);
  assert.equal(await page.evaluate(()=>collection.records.length),count+1);
  await page.locator('.faction-choice[data-faction="1"]').click();
  assert.equal(await page.locator('#editor-page').isVisible(),true);
  assert.equal(await page.evaluate(()=>army.units.length),0);
  await page.goto(base+'#faction/8');
  await page.waitForFunction(()=>typeof army!=='undefined'&&army?.armyId===8);
  const id=await page.evaluate(()=>activeRecord.id);
  await page.reload();await page.waitForFunction(()=>typeof army!=='undefined'&&army?.armyId===8);
  assert.equal(await page.evaluate(()=>activeRecord.id),id);
});

test('share dispatcher cancels an in-flight import when the user navigates elsewhere',async t=>{
  const page=await setup(t),before=await page.evaluate(()=>collection.records.length);
  await page.evaluate(async()=>{
    const code=await BuilderShare.encode({...activeRecord,army});
    const decode=BuilderShare.readRequest;
    BuilderShare.readRequest=async value=>{await new Promise(resolve=>window.finishShare=resolve);return decode(value);};
    location.hash='share/'+code;
  });
  await page.waitForFunction(()=>typeof window.finishShare==='function');
  await page.evaluate(()=>{showLibrary();window.finishShare();});
  await page.waitForTimeout(150);
  assert.equal(new URL(page.url()).hash,'#home');
  assert.equal(await page.locator('#library-page').isVisible(),true);
  assert.equal(await page.evaluate(()=>collection.records.length),before);
});

for(const mobile of [true,false])test(`${mobile?'mobile':'desktop'} Ace uses a two-pip slot with full one-pip cards and recovers from old invisible overflow`,async t=>{
  const page=await setup(t,mobile);
  await page.evaluate(()=>{
    const record=BuilderLibrary.create(1,'Lando hand regression',data,uid,new Date().toISOString());
    record.army.units=[{unitId:'rebels-lando',instanceId:uid(),upgrades:[]}];
    record.army.commandIds=['7','16618','3',null,'9','16624','8'];openRoster(record);
  });
  await page.locator('#deck-panel .empty-command').filter({hasText:'2 牌点指挥卡'}).click();
  const ace=page.locator('#card-grid [data-id="100"]');
  assert.equal(await ace.getAttribute('data-state'),'available');
  assert.equal(await ace.locator('.card-pips small').textContent(),'1 牌点');
  assert((await ace.innerText()).includes('组军占用 2 牌点槽位'));
  await ace.locator('.command-overlay').click();
  assert.deepEqual(await page.evaluate(()=>army.commandIds),['7','16618','3','100','9','16624','8']);
  assert.equal(await page.locator('#deck-panel .command-chosen[data-id="100"]').getAttribute('data-slot-index'),'3');
  assert.equal(await page.evaluate(()=>RulesCore.validateArmy(army,data).issues.filter(i=>['command_min','command_max'].includes(i.code)).length),0);
  await page.evaluate(()=>{army.commandIds=['7','16618','3',null,'9','16624','8','100'];saveActiveRoster();});
  await page.reload();await page.waitForFunction(()=>typeof army!=='undefined'&&army?.units[0]?.unitId==='rebels-lando');
  assert.deepEqual(await page.evaluate(()=>army.commandIds),['7','16618','3','100','9','16624','8']);
  assert.equal(await page.locator('#deck-panel .command-chosen[data-id="100"]').count(),1);
  assert.equal(await page.locator('#deck-panel .command-chosen').count(),6);
  await page.evaluate(()=>{
    army.commandIds[3]=data.defs.commands.find(c=>!c.hidden&&slotPipOf(c)===2&&!['100','3'].includes(c.id)).id;
    army.commandIds.push('100','missing-command');render();
  });
  const extra=page.locator('#deck-panel .command-chosen[data-id="100"]');
  assert.equal(await extra.getAttribute('data-slot-index'),'7');
  assert((await extra.innerText()).includes('超出手牌数量'));
  await page.getByRole('button',{name:'删除未知指挥卡 missing-command',exact:true}).click();
  assert.equal(await page.evaluate(()=>army.commandIds.includes('missing-command')),false);
  await extra.getByRole('button',{name:'移除袖中王牌',exact:true}).click();
  assert.equal(await page.evaluate(()=>army.commandIds.includes('100')),false);
  await page.locator('#deck-panel .command-chosen[data-slot-index="2"] .command-overlay').click();
  assert.equal(await ace.getAttribute('data-state'),'available');
  await ace.locator('.command-overlay').click();
  assert.equal(await page.evaluate(()=>army.commandIds[2]),'100');
  assert.equal(await page.evaluate(()=>army.commandIds.length),7);
});

for (const mobile of [true, false]) test(`${mobile ? 'mobile' : 'desktop'} card thumbnails defer originals until opening full artwork`, async t => {
  const page = await setup(t, mobile), requests = [];
  page.on('request', request => requests.push(decodeURIComponent(new URL(request.url()).pathname)));
  const screenshot = async name => {
    if (process.env.BUILDER_QA_SCREENSHOTS) {
      await page.screenshot({path:path.join(process.env.BUILDER_QA_SCREENSHOTS, `${mobile?'mobile':'desktop'}-images-${name}.png`)});
    }
  };
  await page.evaluate(() => {
    const record = BuilderLibrary.create(4, 'Image regression', data, uid, new Date().toISOString());
    record.army = BuilderModel.addUnit(record.army, data, 'republic-anakin', uid).draft;
    openRoster(record);
  });
  await page.locator('#army-units .compact-slot[data-slot-index="2"] .slot-name').click();
  await page.locator('#candidate-search').fill('Stance');
  const stance = page.locator('#card-grid [data-id="training-stance-b"]');
  const thumbnail = stance.locator('.candidate-art img');
  // On mobile the lazy-image observer can run after the search redraw.
  await thumbnail.scrollIntoViewIfNeeded();
  await page.waitForFunction(() => {
    const image = document.querySelector('#card-grid [data-id="training-stance-b"] .candidate-art img');
    return image?.complete && image.naturalWidth > 0;
  });
  await thumbnail.evaluate(n => n.decode());
  assert((await thumbnail.getAttribute('data-source')).includes('assets/thumbnails/'));
  const sources = await page.evaluate(() => UpgradeFaces.variants(data.upgrades['training-stance-b']).map(c => c.assets.front));
  assert(!requests.some(url => url.includes('/assets/upgrade-cards/')), 'opening a picker must not preload upgrade originals');
  await screenshot('upgrade-picker');
  await stance.locator('.candidate-art').click();
  await page.locator('#image-dialog .image-face:not([hidden]) img').evaluate(n => n.decode());
  for (const source of sources) assert(requests.some(url => url.endsWith('/' + source)), 'full faces load on opening the image dialog');
  await page.locator('#image-dialog .face-tab[data-face="back"]').click();
  await page.locator('#image-dialog .image-face:not([hidden]) img').evaluate(n => n.decode());
  assert.equal(await page.locator('#image-dialog .image-face:not([hidden]) img').getAttribute('data-source'),sources[1]);
  await screenshot('upgrade-full');
  await page.getByRole('button', {name:'关闭卡图',exact:true}).click();
  await stance.locator('h3').click();
  await page.evaluate(() => closeBrowser());
  const slot = page.locator('#army-units .compact-slot[data-slot-index="2"] .slot-art img');
  await slot.evaluate(n => n.decode());
  assert((await slot.getAttribute('data-source')).includes('assets/thumbnails/'));

  await page.locator('.empty-command').first().click();
  const command = page.locator('#card-grid .command-candidate:has(img)').first();
  await command.scrollIntoViewIfNeeded();
  const art = command.locator('.command-face-image');
  await art.evaluate(n => n.decode());
  assert((await art.getAttribute('src')).includes('assets/thumbnails/'));
  assert(!requests.some(url => url.includes('/assets/command-cards/')));
  await screenshot('command-picker');
  const fullCommand = await command.getAttribute('data-id');
  const fullCommandSource = await page.evaluate(id => data.defs.commands.find(c => c.id === id).image, fullCommand);
  await art.click({position:{x:20,y:30}});
  await page.locator('#image-dialog .full-card-image').evaluate(n => n.decode());
  assert.equal(await page.locator('#image-dialog .full-card-image').getAttribute('src'),fullCommandSource);
  await page.getByRole('button', {name:'关闭卡图',exact:true}).click();
  await command.locator('.command-overlay').click();
  await page.evaluate(() => closeBrowser());
  assert((await page.locator('.command-chosen .command-face-image').first().getAttribute('src')).includes('assets/thumbnails/'));

  const payload = await page.evaluate(() => deckCatalog('primary').find(c => c.name.en === 'Payload'));
  await page.locator('.mission-section[data-kind="primary"] .mission-card').first().click();
  const mission = page.locator(`#deck-picker [data-id="${payload.id}"]`);
  await mission.scrollIntoViewIfNeeded();
  await mission.locator('img').evaluate(n => n.decode());
  assert.equal(await mission.locator('img').getAttribute('src'),payload.thumbnail);
  assert(!requests.some(url => url.includes('/assets/battle-deck/')));
  await screenshot('mission-picker');
  await mission.click();
  await page.getByRole('button',{name:'关闭任务卡选择',exact:true}).click();
  const chosen = page.locator('.mission-section[data-kind="primary"] .mission-slot.filled').first();
  assert.equal(await chosen.locator('img').getAttribute('src'),payload.thumbnail);
  await chosen.getByRole('button', {name:'查看' + payload.name.zh + '大图',exact:true}).click();
  await page.locator('#image-dialog .battle-card-art img').evaluate(n => n.decode());
  assert.equal(await page.locator('#image-dialog .battle-card-art img').getAttribute('src'),payload.image);
  await screenshot('mission-full');
  await page.getByRole('button', {name:'关闭卡图',exact:true}).click();
  await page.locator('.mission-tools .battle-text-toggle input').check();
  assert.equal(await page.locator('.mission-sections').evaluate(n => n.classList.contains('text-mode')),true);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth),false);
});
const unit = page => page.locator('#army-units > .roster-unit').nth(10);

for(const mobile of [true,false])test(`${mobile?'mobile':'desktop'} mercenary picker shares one Allies bonus and flags its removal`,async t=>{
  const page=await setup(t,mobile);
  const context=await page.evaluate(()=>{
    const record=BuilderLibrary.create(2,'Mercenary limits',data,uid,new Date().toISOString());
    for(const id of ['empire-veers','mercenary-pyke-syndicate-pyke-syndicate-footsoldier',
      'mercenary-black-sun-black-sun-enforcers','mercenary-rogue-bossk']) {
      const added=BuilderModel.addUnit(record.army,data,id,uid);
      if(!added.ok)throw Error(added.reason);record.army=added.draft;
    }
    openRoster(record);
    const host=army.units[0];
    const index=RulesCore.slotListFor(data.pkg,data.units[host.unitId],host,data.upgrades,army.armyId).findIndex(s=>s.key==='command');
    return {id:host.instanceId,index};
  });
  await page.locator('#rank-add-bar [data-rank="6"]').click();
  const cad=page.locator('#card-grid [data-id="mercenary-rogue-cad-bane"]');
  assert.equal(await cad.count(),0);
  await page.locator('#show-unavailable').check();
  assert.equal(await cad.getAttribute('data-state'),'blocked');
  assert((await cad.innerText()).includes('通常上限 1'));
  await page.locator('#browser-close').click();
  const host=page.locator(`#army-units .roster-unit[data-instance="${context.id}"]`);
  const commandSlot=host.locator(`[data-slot-index="${context.index}"]`);
  await commandSlot.locator('.slot-name').click();
  await page.locator('#candidate-search').fill('Underworld Connections');
  await page.locator('#card-grid [data-id="command-underworld"] h3').click();
  await page.evaluate(()=>closeBrowser());
  await page.locator('#rank-add-bar [data-rank="6"]').click();
  assert.equal(await cad.getAttribute('data-state'),'available');
  await cad.locator('.candidate-unit-name').click();
  assert.equal(await page.evaluate(()=>army.units.some(i=>i.unitId==='mercenary-rogue-cad-bane')),true);
  assert.equal(await page.locator('#rank-add-bar [data-rank="6"]').evaluate(n=>n.classList.contains('invalid')),false);
  await page.locator('#rank-add-bar [data-rank="2"]').click();
  const pyke=page.locator('#card-grid [data-id="mercenary-pyke-syndicate-pyke-syndicate-footsoldier"]');
  await page.locator('#show-unavailable').check();
  assert.equal(await pyke.getAttribute('data-state'),'blocked','Operatives have already used the only extra allowance');
  await page.locator('#browser-close').click();
  await commandSlot.locator('.slot-remove').click();
  assert.equal(await page.locator('#rank-add-bar [data-rank="6"]').evaluate(n=>n.classList.contains('invalid')),true);
  assert.equal(await page.locator('#rank-bar [data-rank="6"]').evaluate(n=>n.classList.contains('invalid')),true);
  assert.equal(await page.evaluate(()=>RulesCore.validateArmy(army,data).issues.filter(i=>i.code==='mercenary_pool').length),1);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
});

for(const mobile of [true,false])test(`${mobile?'mobile':'desktop'} unit memberships can add mercenary counting without existing pool fields`,async t=>{
  const page=await setup(t,mobile);
  const catalog=JSON.parse(await readFile(path.join(root,'data/units.json'),'utf8'));
  const card=catalog.units.find(u=>u.id==='mercenary-rogue-cad-bane');
  card.factions=[{id:2,rankId:6,tierPools:['mercenary'],tierCounting:{ignoreMinimum:true}},
    {id:4,rankId:6}];
  const initial=structuredClone(card);let saved;
  await page.route('**/data/units.json',r=>r.fulfill({json:catalog}));
  await page.route('**/api/catalog',r=>r.fulfill({json:{revision:'membership-qa'}}));
  await page.route('**/api/save',r=>{
    saved=r.request().postDataJSON().card;
    return r.fulfill({json:{card:saved,revision:'membership-saved',snapshot:'test-only'}});
  });
  await page.goto(base+'units.html');await page.locator('#list button').first().waitFor();
  await page.locator('#search').fill(card.id);await page.locator('#list button').click();
  assert.deepEqual(await page.evaluate(()=>draft.factions),initial.factions,'rendering does not change membership data');
  const memberships=page.locator('#fields > fieldset').filter({has:page.locator('legend').filter({hasText:'可加入军队及军阶'})});
  const republic=memberships.locator(':scope > .array-item').nth(1);
  assert.equal(await republic.getByRole('checkbox',{name:'按雇佣兵编入',exact:true}).isChecked(),false);
  await republic.getByRole('checkbox',{name:'按雇佣兵编入',exact:true}).check();
  assert.equal(await republic.getByRole('checkbox',{name:'不计军阶最低数量',exact:true}).isChecked(),true);
  assert.equal(await republic.getByRole('checkbox',{name:'不计军阶上限',exact:true}).isChecked(),false);
  await memberships.getByRole('button',{name:'＋ 添加可加入军队及军阶',exact:true}).click();
  const added=memberships.locator(':scope > .array-item').last();
  await added.getByRole('checkbox',{name:'按雇佣兵编入',exact:true}).check();
  await added.getByRole('checkbox',{name:'不计军阶上限',exact:true}).check();
  await added.getByRole('checkbox',{name:'按雇佣兵编入',exact:true}).uncheck();
  const value=await page.evaluate(()=>draft.factions.at(-1));
  assert(!value.tierPools);assert.deepEqual(value.tierCounting,{ignoreMaximum:true});
  await added.getByRole('checkbox',{name:'不计军阶上限',exact:true}).uncheck();
  await added.getByRole('checkbox',{name:'按雇佣兵编入',exact:true}).check();
  const before=await page.evaluate(()=>structuredClone(draft.factions));
  await page.locator('#save').click();await page.waitForFunction(()=>revision==='membership-saved');
  assert.deepEqual(saved.factions,before);
  assert.deepEqual(saved.factions[1],{id:4,rankId:6,tierPools:['mercenary'],tierCounting:{ignoreMinimum:true}});
  assert.deepEqual(saved.keywords,initial.keywords);assert.equal(saved.factionId,initial.factionId);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
});

for(const mobile of [true,false])test(`${mobile?'mobile':'desktop'} command rules editor searches local options, saves groups and refreshes new units`,async t=>{
  const page=await setup(t,mobile);
  const definitions=JSON.parse(await readFile(path.join(root,'data/catalog-definitions.json'),'utf8'));
  const source=definitions.commands.find(c=>c.id==='20052');
  let stored=structuredClone(source),saved;
  const respond=(route,body)=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(body)});
  await page.route('**/api/commands',route=>respond(route,{catalog:{...definitions,commands:[stored]},revision:'qa'}));
  await page.route('**/api/commands/save',route=>{
    saved=route.request().postDataJSON().card;stored=structuredClone(saved);
    return respond(route,{card:stored,revision:'saved',snapshot:'qa'});
  });
  await page.goto(base+'commands.html');
  const form=page.locator('#command-matching');await form.waitFor();
  assert((await form.innerText()).includes('绝地飞车将军'));
  assert((await form.innerText()).includes('欧比-旺'));
  assert(!(await form.innerText()).includes('36283'));
  async function pick(label,text){
    await page.getByRole('button',{name:label,exact:true}).click();
    const search=page.getByRole('textbox',{name:'搜索'+label,exact:true});await search.fill(text);
    await page.locator('.combo-panel:not([hidden]) [role="option"]').filter({hasText:text}).first().click();
  }
  await pick('匹配方式 1-1','按单位名称组合');
  await pick('添加匹配值 1-1','Han Solo');
  await pick('添加匹配值 1-1','Luke Skywalker');
  await form.getByRole('button',{name:'＋ 添加备选条件组',exact:true}).click();
  await pick('匹配方式 2-1','按具体单位');
  await pick('添加匹配值 2-1-1','Mounted Jedi General');
  await page.locator('#save').click();await page.waitForFunction(()=>revision==='saved');
  assert.equal(saved.requirements.any.length,2);
  assert.deepEqual(saved.requirements.any[0].all[0],{type:'unitNames',values:['Han Solo','Luke Skywalker']});
  assert(!saved.unlockedBy&&!saved.factions);
  const beforeReload=await form.elementHandle();
  await page.locator('#reload').click();
  await page.waitForFunction(previous=>!previous.isConnected,beforeReload);await form.waitFor();
  assert.equal(await form.locator('.command-match-group').count(),2);
  // Newly saved units must enter the selector without discarding this draft.
  const units=JSON.parse(await readFile(path.join(root,'data/units.json'),'utf8'));
  units.units.push({...units.units[0],id:'qa-new-local-unit',name:{en:'QA Newly Added',zh:'刚新增测试单位'},title:{en:'',zh:''}});
  await page.route('**/data/units.json',route=>respond(route,units));
  await page.getByLabel('卡面归属（owner 文本）',{exact:true}).fill('未保存的归属');
  await form.getByRole('button',{name:'刷新候选项',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#status').textContent==='候选项已刷新');
  assert.equal(await page.getByLabel('卡面归属（owner 文本）',{exact:true}).inputValue(),'未保存的归属');
  assert.equal(await page.evaluate(()=>dirty),true);
  await pick('添加匹配值 2-1-1','QA Newly Added');
  assert.equal(await page.evaluate(()=>draft.requirements.any[1].all[0].all[0].values.includes('qa-new-local-unit')),true);
  const types=await form.locator('select[aria-label="匹配方式 2-1"] option').allTextContents();
  for(const value of ['按称号','按单位名称','按名称标识','按单位名称组合（全部在场）','按军表阵营','按战斗部队','按组织'])assert(types.includes(value),value);
  await pick('匹配方式 2-1','按战斗部队');
  await pick('添加匹配值 2-1','224');
  await form.getByRole('button',{name:'＋ 添加条件',exact:true}).last().click();
  await pick('匹配方式 2-2','按组织');
  await pick('添加匹配值 2-2-1','965');
  if(process.env.BUILDER_QA_SCREENSHOTS){
    await form.scrollIntoViewIfNeeded();await page.screenshot({path:path.join(process.env.BUILDER_QA_SCREENSHOTS,`${mobile?'mobile':'desktop'}-command-rules-editor.png`)});
  }
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await page.locator('#save').click();await page.waitForFunction(()=>!busy&&!dirty);
  assert.deepEqual(saved.requirements.any[1].all,[{type:'battleForce',values:[27]},
    {type:'unit',all:[{field:'affiliationIds',values:['965']}]}]);
  // An empty row must block saving; deleting all groups explicitly permits a generic card.
  await form.getByRole('button',{name:'＋ 添加条件',exact:true}).last().click();
  const previous=JSON.stringify(saved);
  await page.locator('#save').click();
  assert((await page.locator('#status').innerText()).includes('取值无效'));
  assert.equal(JSON.stringify(saved),previous);
  await form.getByRole('button',{name:'删除条件组',exact:true}).last().click();
  await form.getByRole('button',{name:'删除条件组',exact:true}).last().click();
  await page.locator('#save').click();await page.waitForFunction(()=>!busy&&!dirty);
  assert.deepEqual(saved.requirements,{any:[]});
});

for(const mobile of [true,false])test(`${mobile?'mobile':'desktop'} command picker and validation agree on mounted Obi-Wan and required pairs`,async t=>{
  const page=await setup(t,mobile);
  for(const unitId of ['new-unit-mw9obgc9','republic-obiwan']){
    await page.evaluate(id=>{
      closeBrowser();const record=BuilderLibrary.create(4,'Obi-Wan command checks',data,uid,new Date().toISOString());
      record.army.units=[{unitId:id,instanceId:uid(),upgrades:[]}];openRoster(record);
    },unitId);
    await page.locator('.empty-command').first().click();
    assert.equal(await page.locator('#card-grid [data-id="51"]').count(),1);
    assert.equal(await page.locator('#card-grid [data-id="20052"]').count(),unitId==='new-unit-mw9obgc9'?1:0);
    if(unitId==='new-unit-mw9obgc9'){
      await page.locator('#card-grid [data-id="20052"] .command-overlay').click();
      assert.equal(await page.evaluate(()=>army.commandIds[0]),'20052');
      assert.equal(await page.evaluate(()=>RulesCore.validateArmy(army,data).issues.some(i=>i.code==='command_unlock')),false);
    }else{
      await page.locator('#show-unavailable').check();
      const blocked=page.locator('#card-grid [data-id="20052"]');
      assert.equal(await blocked.getAttribute('data-state'),'blocked');
      assert((await blocked.innerText()).includes('绝地飞车将军'));
    }
  }
  await page.evaluate(()=>{
    closeBrowser();const record=BuilderLibrary.create(1,'Pair checks',data,uid,new Date().toISOString());
    record.army.units=[{unitId:'rebels-solo',instanceId:uid(),upgrades:[]}];openRoster(record);
    selectContext({mode:'commands',slotIndex:0});
  });
  assert.equal(await page.evaluate(()=>commandAvailable(commandOf('18903'))),false);
  await page.evaluate(()=>{army.units.push({unitId:'rebels-luke-skywalker-jedi',instanceId:uid(),upgrades:[]});render();});
  assert.equal(await page.evaluate(()=>commandAvailable(commandOf('18903'))),true);
});

test('image uploads update editor previews and subsequent saves without stale thumbnails', async t => {
  const page = await setup(t, false);
  page.on('dialog', dialog => dialog.accept());
  for (const [kind,file,key] of [['upgrades','upgrades','cards'],['commands','catalog-definitions','commands']]) {
    const catalog = JSON.parse(await readFile(path.join(root, 'data', file + '.json'), 'utf8'));
    const records = catalog[key];
    const first = records.find(c => kind === 'upgrades' ? c.assets?.thumbnail : c.thumbnail);
    const alternate = records.find(c => c.id !== first.id && (kind === 'upgrades' ? c.assets?.thumbnail : c.thumbnail));
    catalog[key] = [first];
    const preview = kind === 'upgrades' ? alternate.assets.thumbnail : alternate.thumbnail;
    let saved;
    const response = (route, payload) => route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(payload)});
    await page.route(`**/api/${kind}`, route => response(route, {catalog,revision:'test'}));
    await page.route(`**/api/${kind}/image`, route => {
      const card = structuredClone(first);
      if (kind === 'upgrades') card.assets.thumbnail = preview;
      else card.thumbnail = preview;
      return response(route, {card,revision:'uploaded',front:kind === 'upgrades' ? card.assets.front : card.image,snapshot:'test'});
    });
    await page.route(`**/api/${kind}/save`, route => {
      saved = route.request().postDataJSON().card;
      return response(route, {card:saved,revision:'saved',snapshot:'test'});
    });
    await page.goto(base + kind + '.html');
    await page.locator('#list button').first().click();
    const initial = kind === 'upgrades' ? first.assets.thumbnail : first.thumbnail;
    assert.equal(await page.locator('#list img').first().getAttribute('src'),initial);
    await page.locator('#image-file').setInputFiles({name:'test.png',mimeType:'image/png',
      buffer:Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD1sAAAAASUVORK5CYII=','base64')});
    await page.waitForFunction(expected => document.querySelector('#list img')?.getAttribute('src') === expected, preview);
    await page.locator('#save').click();
    await page.waitForFunction(() => revision === 'saved');
    assert.equal(kind === 'upgrades' ? saved.assets.thumbnail : saved.thumbnail,preview);
  }
});

for(const mobile of [true,false]) test(`${mobile?'mobile':'desktop'} battle force group info preserves choices and keyword sources`,async t=>{
  const page=await setup(t,mobile);
  await page.evaluate(()=>openRoster(BuilderLibrary.create(4,'Rule group regression',data,uid,new Date().toISOString())));
  await page.selectOption('#battleforce','28');
  const choice=page.locator('.army-option-tag[data-option-id="ccb_decisive"]');
  const info=page.locator('.army-option-info[data-rule-group-id="ccb_decisive"]');
  const before=await page.evaluate(()=>JSON.stringify(army));
  await info.click();
  const dialog=page.locator('.battleforce-dialog');
  assert.equal(await dialog.isVisible(),true);
  assert.equal(await dialog.locator('h2').innerText(),'果决');
  assert((await dialog.innerText()).includes('绝地武士'));
  assert.equal(await page.evaluate(()=>JSON.stringify(army)),before,'reading a rule must not choose it');
  await page.keyboard.press('Escape');await frames(page);
  assert.equal(await info.evaluate(n=>n===document.activeElement),true);
  for(const id of ['ccb_scout','ccb_reinforced','ccb_decisive']) await page.locator(`.army-option-tag[data-option-id="${id}"]`).click();
  assert.equal(await choice.getAttribute('aria-pressed'),'true');
  await info.click();await dialog.getByRole('button',{name:'关闭战斗部队规则'}).click();
  assert.equal(await choice.getAttribute('aria-pressed'),'true','info must not deselect a rule');
  await page.locator('#rank-add-bar [data-rank="6"]').click();
  const candidate=page.locator('#card-grid [data-id="republic-jedi-knight"]');
  const local=candidate.locator('[data-rule-id="bf:28:ccb_decisive-rule"]');
  assert.equal(await local.locator('.rule-origin').innerText(),'来自 果决');
  assert.equal(await candidate.locator('[data-rule-id="bf:28:ccb_scout-rule"] .rule-origin').innerText(),'来自 侦察营');
  await candidate.locator('.candidate-unit-name').click();
  const roster=page.locator('#army-units > .roster-unit').first();
  await roster.locator('.expand-unit').click();
  await roster.locator('[data-rule-id="bf:28:ccb_decisive-rule"] .rule-tag-main').click();
  assert.equal(await page.locator('#keyword-popover .rule-origin').innerText(),'来自 果决');
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
});

for(const mobile of [true,false]) test(`${mobile?'mobile':'desktop'} irregular summaries show matching phases, sources and real symbols`,async t=>{
  const page=await setup(t,mobile);
  await page.evaluate(()=>openRoster(BuilderLibrary.create(1,'Irregulars regression',data,uid,new Date().toISOString())));
  await page.selectOption('#battleforce','29');
  await page.locator('#rank-add-bar [data-rank="6"]').click();
  const candidate=page.locator('#card-grid [data-id="rebels-cassian"]');
  assert.equal(await candidate.locator('[data-rule-id^="bf:29:"]').count(),2);
  assert.equal(await candidate.locator('[data-rule-id="field_commander"] .rule-origin').innerText(),'来自 非正规军');
  await candidate.locator('.candidate-unit-name').click();
  const roster=page.locator('#army-units > .roster-unit').first();
  await roster.locator('.expand-unit').click();
  assert.equal(await roster.locator('[data-phase="global"] [data-rule-id="bf:29:irregulars"]').count(),1);
  const operative=roster.locator('[data-phase="activation_start"] [data-rule-id="bf:29:undisciplined-operative"]');
  await operative.locator('.rule-tag-toggle').click();
  assert.equal(await operative.locator('[data-rule-icon="range-half"]').count(),3);
  assert.equal(await operative.locator('[data-rule-icon="hit"]').count(),1);
  assert.equal(await operative.locator('[data-rule-icon="critical"]').count(),1);
  await operative.locator('.rule-tag-main').click();
  assert.equal(await page.locator('#keyword-popover [role="tab"][aria-selected="true"]').innerText(),'简写');
  assert((await page.locator('#rule-text-panel').innerText()).includes('扔5颗黑攻击骰'));
  await page.getByRole('button',{name:'关闭词条',exact:true}).click();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
});

for(const mobile of [true,false]) test(`${mobile?'mobile':'desktop'} symbol drawer preserves selection, inserts real tokens and copies without changing text`,async t=>{
  const page=await setup(t,mobile);
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await page.goto(base+'keywords.html');await page.locator('#keyword-list button').first().click();
  const input=page.locator('#summary'),panel=page.locator('#editor-symbols');
  await input.fill('开头替换结尾');await input.evaluate(n=>{n.focus();n.setSelectionRange(2,4);});
  const pageY=await page.evaluate(()=>scrollY);
  await page.locator('#editor-symbols-toggle').click();
  assert.equal(await panel.getAttribute('aria-modal'),'false');
  await page.getByRole('searchbox',{name:'查找图标',exact:true}).fill('飞机');
  assert.equal(await panel.locator('[data-rule-icon="rank-flier"]').count(),1);
  await panel.locator('[data-symbol="rank-flier"]').click();
  assert.equal(await input.inputValue(),'开头{@icon.rank-flier}结尾');
  assert.equal(await page.locator('#preview-text [data-rule-icon="rank-flier"]').count(),1);
  assert((await page.locator('#dirty').innerText()).includes('未保存'));
  await page.getByRole('searchbox',{name:'查找图标',exact:true}).fill('range-half');
  await panel.locator('[data-symbol="range-half"]').click();
  const inserted='开头{@icon.rank-flier}{@icon.range-half}结尾';
  assert.equal(await input.inputValue(),inserted);
  assert.equal(await page.evaluate(()=>scrollY),pageY,'drawer must not scroll the page');
  await panel.getByRole('button',{name:'复制文本',exact:true}).click();
  await panel.locator('[data-symbol="range-half"]').click();
  await page.waitForFunction(()=>document.querySelector('.editor-symbols-feedback').textContent.startsWith('已复制'));
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'{@icon.range-half}');
  assert.equal(await input.inputValue(),inserted);
  await page.keyboard.press('Escape');assert.equal(await panel.isVisible(),false);
  assert.equal(await input.evaluate(n=>document.activeElement===n),true);
  // Verify the normal save path receives the inserted text, without writing source files.
  let saved;
  await page.route('**/api/keywords/save',route=>{saved=route.request().postDataJSON();return route.fulfill({status:400,
    contentType:'application/json',body:JSON.stringify({error:'测试已截获保存，不写入源文件'})});});
  await Promise.all([page.waitForResponse('**/api/keywords/save'),page.locator('#save').click()]);
  assert.equal(saved.card.summary,inserted);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
});

test('symbol reference loads in every editor and refuses stale, search and numeric insertion targets',async t=>{
  const page=await setup(t,false);
  for(const file of ['units','upgrades','commands','armies','rules','keywords']){
    await page.goto(base+file+'.html');await page.locator('#editor-symbols-toggle').click();
    const panel=page.locator('#editor-symbols');
    await page.getByRole('combobox',{name:'图标类别',exact:true}).selectOption('军阶');
    assert.equal(await panel.locator('.editor-symbol-option').count(),7,file);
    assert.equal(await panel.locator('[data-rule-icon="rank-flier"]').count(),1,file);
    await page.getByRole('button',{name:'关闭图标参考',exact:true}).click();
  }
  await page.locator('#keyword-list button').first().click();
  await page.locator('#summary').focus();
  await page.locator('#keyword-list button').nth(1).click();
  const next=await page.locator('#summary').inputValue();
  await page.context().grantPermissions(['clipboard-read','clipboard-write']);
  await page.locator('#editor-symbols-toggle').click();
  await page.getByRole('combobox',{name:'图标类别',exact:true}).selectOption('');
  await page.locator('#editor-symbols [data-symbol="hit"]').click();
  await page.waitForFunction(()=>document.querySelector('.editor-symbols-feedback').textContent.startsWith('已复制'));
  assert.equal(await page.locator('#summary').inputValue(),next,'switching cards must forget the old caret');
  assert.equal(await page.evaluate(()=>navigator.clipboard.readText()),'{@icon.hit}');
  await page.getByRole('button',{name:'关闭图标参考',exact:true}).click();
  await page.goto(base+'upgrades.html');await page.locator('#list button').first().click();
  const points=page.getByRole('spinbutton',{name:'点数',exact:true}),value=await points.inputValue();
  await points.focus();await page.locator('#editor-symbols-toggle').click();
  await page.locator('#editor-symbols [data-symbol="hit"]').click();
  assert.equal(await points.inputValue(),value);
  // Clipboard rejection leaves the exact token selected for manual copying.
  await page.evaluate(()=>{
    Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText:async()=>{throw Error('denied');}}});
    document.execCommand=()=>false;
  });
  await page.locator('#editor-symbols [data-symbol="critical"]').click();
  assert.equal(await page.getByRole('textbox',{name:'手动复制图标标记',exact:true}).inputValue(),'{@icon.critical}');
  assert((await page.locator('.editor-symbols-feedback').innerText()).includes('复制未完成'));
});

for(const mobile of [false,true]) test(`${mobile?'mobile':'desktop'} upgrade click performs one fresh formal simulation and rejects stale availability`,async t=>{
  const page=await setup(t,mobile);
  await page.evaluate(()=>{
    const record=BuilderLibrary.create(4,'Equipment confirmation',data,uid,new Date().toISOString());
    record.army.units=[{unitId:'republic-anakin',instanceId:uid(),upgrades:[]}];openRoster(record);
    const equip=BuilderModel.equip;window.formalEquipCalls=0;
    BuilderModel.equip=(...args)=>{if(!args[7])window.formalEquipCalls++;return equip(...args)};
  });
  await page.locator('#army-units [data-slot-index="2"] .slot-name').click();
  await page.evaluate(()=>window.formalEquipCalls=0);
  await page.locator('#card-grid [data-id="training-endurance"] h3').click();
  assert.equal(await page.evaluate(()=>window.formalEquipCalls),1);
  assert.equal(await page.evaluate(()=>army.units[0].upgrades[0].upgradeId),'training-endurance');
  const card=page.locator('#card-grid [data-id="training-tenacity"]');
  assert.equal(await card.getAttribute('data-state'),'available');
  const before=await page.evaluate(()=>{
    // The displayed candidate was legal, but current rules now forbid it.
    data.upgrades['training-tenacity'].rules.exclusion={name:'changed',scope:'unit'};
    data.upgrades['training-endurance'].rules.exclusion={name:'changed',scope:'unit'};
    window.formalEquipCalls=0;return JSON.stringify(army);
  });
  await card.locator('h3').click();
  assert.equal(await page.evaluate(()=>window.formalEquipCalls),1);
  assert.equal(await page.evaluate(()=>JSON.stringify(army)),before);
  assert((await page.locator('#status').innerText()).includes('互斥'));
});

for(const mobile of [false,true]) test(`${mobile?'mobile':'desktop'} named exclusion form adds, saves and removes an optional restriction`,async t=>{
  const page=await setup(t,mobile);
  const catalog=JSON.parse(await readFile(path.join(root,'data/upgrades.json'),'utf8'));
  const card=catalog.cards.find(c=>c.id==='training-tenacity');delete card.rules.exclusion;
  await page.route('**/api/upgrades',route=>route.fulfill({json:{catalog,revision:'test-revision'}}));
  let saved;
  await page.route('**/api/upgrades/save',route=>{
    saved=route.request().postDataJSON().card;
    catalog.cards[catalog.cards.findIndex(c=>c.id===saved.id)]=structuredClone(saved);
    return route.fulfill({json:{card:saved,revision:'test-saved',snapshot:'test-only.json'}});
  });
  await page.goto(base+'upgrades.html');await page.locator('#list button').first().waitFor();
  await page.locator('#search').fill(card.id);await page.locator('#list button').click();
  await page.locator('[data-tab="rules"]').click();
  await page.waitForFunction(()=>!document.querySelector('#refresh-upgrade-options').disabled);
  const section=page.locator('#rule-editor .restriction-section').filter({has:page.locator('summary').filter({hasText:'唯一性与互斥'})});
  const field=section.locator('[data-rule-field="exclusion"]');
  assert.equal(await field.count(),0);
  await section.getByRole('button',{name:'唯一性与互斥添加字段',exact:true}).click();
  await page.locator('.combo-panel:not([hidden])').getByRole('option',{name:'互斥命名依据',exact:true}).click();
  await section.getByRole('button',{name:'添加限制',exact:true}).click();
  const input=field.getByRole('textbox',{name:'规则 exclusion.name',exact:true});
  await input.fill('姿态·手动分组');
  await field.getByRole('button',{name:'规则 exclusion.scope',exact:true}).click();
  await page.locator('.combo-panel:not([hidden])').getByRole('option',{name:'同军表',exact:true}).click();
  await page.locator('#save').click();await page.waitForFunction(()=>document.querySelector('#status').textContent.startsWith('已保存'));
  assert.deepEqual(saved.rules.exclusion,{name:'姿态·手动分组',scope:'army'});
  await page.locator('#reload').click();await page.waitForFunction(()=>document.querySelector('#status').textContent==='');
  assert.equal(await input.inputValue(),'姿态·手动分组');
  assert((await field.getByRole('button',{name:'规则 exclusion.scope',exact:true}).innerText()).startsWith('同军表'));
  await field.getByRole('button',{name:'移除此限制项',exact:true}).click();
  assert.equal(await field.count(),0);
  await page.locator('#save').click();await page.waitForFunction(()=>document.querySelector('#status').textContent.startsWith('已保存'));
  assert(!('exclusion' in saved.rules));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
});

for(const mobile of [false,true]) test(`${mobile?'mobile':'desktop'} named exclusions block actual picker choices and allow slot replacement`,async t=>{
  const page=await setup(t,mobile);
  await page.evaluate(()=>{
    const host=data.units['empire-stormtroopers'];host.upgradeSlots=[10,10];
    for(const id of ['training-tenacity','training-endurance'])
      data.upgrades[id].rules.exclusion={name:'训练互斥',scope:'unit'};
    const record=BuilderLibrary.create(2,'Named exclusions',data,uid,new Date().toISOString());
    record.army.units=[0,1].map(()=>({unitId:host.id,instanceId:uid(),upgrades:[]}));
    openRoster(record);
  });
  const first=()=>page.locator('#army-units > .roster-unit').first();
  await first().locator('[data-slot-index="0"] .slot-name').click();
  await page.locator('#card-grid [data-id="training-tenacity"] h3').click();
  await page.locator('#browser-close').click();
  await first().locator('[data-slot-index="1"] .slot-name').click();
  assert.equal(await page.locator('#card-grid [data-id="training-endurance"]').count(),0,'unavailable choices are hidden by default');
  await page.locator('#show-unavailable').check();
  const candidate=page.locator('#card-grid [data-id="training-endurance"]');
  assert.equal(await candidate.getAttribute('data-state'),'blocked');
  assert((await candidate.innerText()).includes('互斥命名依据'));
  await candidate.locator('h3').click();assert.equal(await page.evaluate(()=>army.units[0].upgrades.length),1);
  await page.locator('#browser-close').click();
  await first().locator('[data-slot-index="0"] .slot-name').click();
  assert.equal(await candidate.getAttribute('data-state'),'available','current slot can replace its conflicting choice');
  await candidate.locator('h3').click();await page.locator('#browser-close').click();
  await page.locator('#army-units > .roster-unit').last().locator('[data-slot-index="0"] .slot-name').click();
  const other=page.locator('#card-grid [data-id="training-tenacity"]');
  assert.equal(await other.getAttribute('data-state'),'available','local exclusion does not block a different unit');
  await page.locator('#show-unavailable').check();
  await page.evaluate(()=>{data.upgrades['training-endurance'].rules.exclusion.scope='army';renderBrowser();});
  assert.equal(await other.getAttribute('data-state'),'blocked');
  assert((await other.innerText()).includes('同军表'));
});

test('224 placeholder cards load in both maintenance editors without missing metadata',async t=>{
  const page=await setup(t,false);
  await page.goto(base+'upgrades.html');await page.locator('#list button').first().waitFor();
  await page.locator('#search').fill('frontal-assault');
  await page.locator('#list button[data-id="frontal-assault"]').click();
  assert.equal(await page.locator('#title').innerText(),'正面突击');
  assert((await page.locator('#issues').innerText()).includes('缺少卡文'));
  await page.locator('[data-tab="rules"]').click();
  assert((await page.locator('#rule-editor').innerText()).includes('帝国军官'));
  await page.goto(base+'commands.html');await page.locator('#list button').first().waitFor();
  const commands=await page.evaluate(async()=> (await (await fetch('/data/catalog-definitions.json')).json()).commands);
  for(const id of ['over-the-top','in-the-trenches','creeping-barrage']) {
    await page.locator('#search').fill(id);await page.locator('#list button').first().click();
    assert.equal(await page.locator('#title').innerText(),commands.find(c=>c.id===id).name.zh);
  }
});

for(const mobile of [true,false]) test(`${mobile?'mobile':'desktop'} 224 rank entries, extra copies and editable cards`,async t=>{
  const page=await setup(t,mobile),officer='empire-imperial-officer-ruthless-efficiency';
  await page.evaluate(()=>openRoster(BuilderLibrary.create(2,'224 browser regression',data,uid,new Date().toISOString())));
  await page.selectOption('#battleforce','27');
  assert((await page.locator('#rank-add-bar [data-rank="2"]').innerText()).includes('/7'));
  await page.selectOption('#points-limit','600');
  assert((await page.locator('#rank-add-bar [data-rank="2"]').innerText()).includes('/5'));
  await page.selectOption('#points-limit','1000');
  const add=async(rank,id)=>{
    await page.locator(`#rank-add-bar [data-rank="${rank}"]`).click();
    await page.locator(`#card-grid [data-id="${id}"] .candidate-unit-name`).click();
  };
  await add(3,'empire-riot-squad-trench-buster');
  assert.equal(await page.evaluate(()=>RulesCore.validateArmy(army,data).rankCounts[3]),1);
  await add(1,officer);
  const commanders=()=>page.locator('#army-units > .roster-unit').filter({hasText:'Ruthless Efficiency'});
  await commanders().first().locator('[data-slot-index="0"] .slot-name').click();
  await page.locator('#card-grid [data-id="academy-trained"] .identity h3').click();
  await page.locator('#browser-close').click();
  await commanders().first().locator('.copy-unit').click();
  assert.deepEqual(await commanders().first().locator('.instance-controls>*').evaluateAll(ns=>ns.map(n=>n.className)),
    ['remove-unit','group-count','copy-unit']);
  assert.equal(await page.evaluate(()=>army.units.flatMap(i=>i.upgrades).filter(c=>c.upgradeId==='academy-trained').length),2);
  await add(1,officer);
  await commanders().last().locator('[data-slot-index="0"] .slot-name').click();
  await page.locator('#show-unavailable').check();
  assert.equal(await page.locator('#card-grid [data-id="academy-trained"]').getAttribute('data-state'),'blocked');
  const frontal=page.locator('#card-grid [data-id="frontal-assault"]');
  assert.equal(await frontal.getAttribute('data-state'),'available');assert((await frontal.innerText()).includes('Frontal Assault'));
  await frontal.locator('.identity h3').click();await page.locator('#browser-close').click();
  for(const id of ['over-the-top','in-the-trenches','creeping-barrage']) {
    const pips=await page.evaluate(id=>data.defs.commands.find(c=>c.id===id).pips,id);
    await page.locator('#deck-panel .empty-command').filter({hasText:pips+' 牌点指挥卡'}).first().click();
    await page.locator('#show-unavailable').uncheck();
    const candidate=page.locator(`#card-grid [data-id="${id}"]`);
    assert.equal(await candidate.getAttribute('data-state'),'available');
    assert((await candidate.innerText()).includes('命令对象'));
    await candidate.locator('.command-overlay').click();
    if(await page.evaluate(()=>!!browser)) await page.locator('#browser-close').click();
  }
  await page.evaluate(()=>saveActiveRoster());await page.reload();
  await page.waitForFunction(()=>typeof army!=='undefined'&&army?.armyId===27&&army.units.length===4);
  assert.equal(await page.locator('#deck-panel .command-chosen').count(),3);
  assert.equal(await page.evaluate(()=>army.units.flatMap(i=>i.upgrades).filter(c=>c.upgradeId==='academy-trained').length),2);
  await page.selectOption('#battleforce','2');
  assert.equal(await page.evaluate(()=>!!data.pkg._v2),false);
  assert.equal(await page.evaluate(()=>army.units.length),0);
  assert.equal(await page.locator('#army-units > .roster-unit').count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
});

for (const mobile of [true,false]) test(`${mobile?'mobile':'desktop'} V2 choices, ranks, weapon effects and save/reopen work through builder controls`,async t=>{
  const page=await setup(t,mobile);
  await page.evaluate(()=>openRoster(BuilderLibrary.create(4,'V2 browser regression',data,uid,new Date().toISOString())));
  await page.selectOption('#battleforce','28');
  assert.deepEqual(await page.locator('.v2-trait-group .army-option-tags').evaluateAll(ns=>ns.map(n=>n.children.length)),[3,3,6]);
  for(const id of ['ccb_scout','ccb_decisive','ccb_reinforced']) await page.locator(`[data-option-id="${id}"]`).click();
  const add=async(rank,id)=>{
    await page.locator(`#rank-add-bar [data-rank="${rank}"]`).click();
    await page.locator(`#card-grid [data-id="${id}"] .candidate-unit-name`).click();
    if(mobile)assert.equal(await page.locator('html').evaluate(n=>n.classList.contains('page-overlay-open')),false);
  };
  await page.locator('#rank-add-bar [data-rank="1"]').click();
  assert.equal(await page.locator('#card-grid [data-id="republic-barc"]').count(),0);
  await page.locator('#browser-close').click();
  await add(1,'republic-clone-commander-leadership');await add(4,'republic-barc');await add(1,'republic-jedi-knight-general');
  assert.deepEqual(await page.evaluate(()=>army.units.map(i=>i.rankId)),[1,4,1]);
  const general=page.locator('#army-units .roster-unit').filter({hasText:'绝地武士将军'});
  await general.locator('[data-slot-index="5"] .slot-name').click();
  const lightsaber=page.locator('#card-grid [data-id="lightsaber"]');
  assert((await lightsaber.innerText()).includes('致命1'));
  await lightsaber.locator('.identity h3').click();
  await page.locator('#browser-close').click();
  await general.locator('.expand-unit').click();
  assert((await general.innerText()).includes('致命1'));
  await general.locator('[data-rule-id="bf:28:ccb_decisive-rule"] .rule-tag-main').click();
  assert((await page.locator('#keyword-popover').innerText()).includes('近战武器'));
  await page.keyboard.press('Escape');
  // Save uses normal builder storage; reloading keeps all three choices and the unit ranks.
  const choices=await page.evaluate(()=>{saveActiveRoster();return army.battleForceSelection;});
  await page.reload();await page.waitForFunction(()=>typeof army!=='undefined'&&army?.units?.length===3);
  assert.deepEqual(await page.evaluate(()=>army.battleForceSelection),choices);
  assert.deepEqual(await page.evaluate(()=>army.units.map(i=>i.rankId)),[1,4,1]);
  await page.locator('[data-option-id="ccb_wise"]').click();
  await general.locator('.expand-unit').click();
  assert(!(await general.innerText()).includes('致命1'));
  assert((await general.innerText()).includes('援助：克隆人士兵'));
  await page.selectOption('#battleforce','12');
  assert.equal(await page.locator('#army-options').isVisible(),false);
  assert.equal(await page.evaluate(()=>!!data.pkg._v2),false);
  assert.deepEqual(await page.evaluate(()=>army.units),[]);
  assert.equal(await page.locator('#army-units > .roster-unit').count(),0);
  assert.equal(await page.locator('#points b').innerText(),'0');
  assert.equal(await page.locator('#summary-activations').innerText(),'0');
  await page.evaluate(()=>saveActiveRoster());await page.reload();
  await page.waitForFunction(()=>typeof army!=='undefined'&&army?.armyId===12);
  assert.deepEqual(await page.evaluate(()=>army.units),[]);
  await page.locator('#rank-add-bar [data-rank="1"]').click();
  assert.equal(await page.locator('#card-grid [data-id="republic-barc"]').count(),0);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
});

for(const mobile of [true,false])test(`${mobile?'mobile':'desktop'} ARC trait gives precise only to ARC candidates and roster cards without repeating the trait summary`,async t=>{
  const page=await setup(t,mobile);
  await page.evaluate(()=>openRoster(BuilderLibrary.create(4,'局部词条范围验证',data,uid,new Date().toISOString())));
  await page.selectOption('#battleforce','28');
  for(const id of ['ccb_assault','ccb_decisive','ccb_superior_arc_training'])await page.locator(`[data-option-id="${id}"]`).click();
  await page.locator('#rank-add-bar [data-rank="3"]').click();
  const arc=page.locator('#card-grid [data-id="republic-arc-troopers"]');
  assert.equal(await arc.locator('[data-rule-id="precise"] .rule-origin').innerText(),'来自 卓越 ARC 训练');
  assert.equal(await arc.locator('[data-rule-id="bf:28:ccb_superior_arc_training-rule"]').count(),0);
  await arc.locator('.candidate-unit-name').click();
  await page.locator('#rank-add-bar [data-rank="2"]').click();
  const core=page.locator('#card-grid [data-id="republic-clone-trooper"]');
  assert.equal(await core.locator('[data-rule-id="precise"], [data-rule-id="bf:28:ccb_superior_arc_training-rule"]').count(),0);
  await core.locator('.candidate-unit-name').click();
  for(const unit of await page.locator('#army-units > .roster-unit').all())await unit.locator('.expand-unit').click();
  assert.equal(await page.locator('#army-units [data-rule-id="precise"] .rule-origin').count(),1);
  assert.equal(await page.locator('#army-units [data-rule-id="precise"] .rule-origin').innerText(),'来自 卓越 ARC 训练');
  assert.equal(await page.locator('#army-units [data-rule-id="bf:28:ccb_superior_arc_training-rule"]').count(),0);
  await page.locator('#army-units [data-rule-id="precise"] .rule-tag-main').click();
  assert.equal(await page.locator('#keyword-popover .rule-origin').innerText(),'来自 卓越 ARC 训练');
  await page.getByRole('button',{name:'关闭词条',exact:true}).click();
  if(process.env.BUILDER_QA_SCREENSHOTS){
    await page.locator('#army-units > .roster-unit').last().scrollIntoViewIfNeeded();
    await page.screenshot({path:path.join(process.env.BUILDER_QA_SCREENSHOTS,`local-entry-${mobile?'mobile':'desktop'}-roster.png`)});
  }
});

for(const mobile of [true,false]) test(`${mobile?'mobile':'desktop'} switching base, legacy and V2 forces clears every unit and upgrade`,async t=>{
  const page=await setup(t,mobile);
  for(const [from,to] of [[4,28],[28,4],[28,21],[12,16],[16,28]]) {
    await page.evaluate(({from})=>{
      const record=BuilderLibrary.create(4,'切换部队验证',data,uid,new Date().toISOString());
      record.army.armyId=from;
      record.army.units=[{instanceId:uid(),unitId:'republic-clone-commander-leadership',upgrades:[
        {instanceId:uid(),upgradeId:'command-improvised',slotIndex:0}]}];
      openRoster(record);
    },{from});
    const commands=await page.evaluate(()=>army.commandIds);
    await page.selectOption('#battleforce',String(to));
    assert.equal(await page.evaluate(()=>army.armyId),to);
    assert.deepEqual(await page.evaluate(()=>army.units),[]);
    assert.deepEqual(await page.evaluate(()=>army.commandIds),commands);
    assert.equal(await page.locator('#army-units > .roster-unit').count(),0);
    assert.equal(await page.locator('#points b').innerText(),'0');
    assert.equal(await page.locator('#summary-activations').innerText(),'0');
  }
});

test('V2 trait cancellation removes equipped extra slots and irregulars has Imperial LAAT candidates',async t=>{
  const page=await setup(t,true);
  await page.evaluate(()=>openRoster(BuilderLibrary.create(4,'V2 slots',data,uid,new Date().toISOString())));
  await page.selectOption('#battleforce','28');
  await page.locator('[data-option-id="ccb_reinforced"]').click();
  await page.locator('#rank-add-bar [data-rank="2"]').click();
  await page.locator('#card-grid [data-id="republic-clone-trooper"] .candidate-unit-name').click();
  const index=await page.evaluate(()=>unitSlotRecords(data.units[army.units[0].unitId],army.units[0]).findIndex(s=>s.effectId==='reinforced-personnel'));
  assert(index>=0);
  await page.locator(`.compact-slot[data-slot-index="${index}"] .slot-name`).click();
  await page.locator('#card-grid [data-id="clone-specialist"] .identity h3').click();
  await page.locator('#browser-close').click();
  await page.locator('[data-option-id="ccb_armored_support"]').click();
  assert.equal(await page.evaluate(()=>army.units[0].upgrades.length),0);
  assert((await page.locator('#status').innerText()).includes('失效槽位'));
  await page.evaluate(()=>openRoster(BuilderLibrary.create(1,'Irregulars',data,uid,new Date().toISOString())));
  await page.selectOption('#battleforce','29');
  await page.locator('#rank-add-bar [data-rank="5"]').click();
  assert.equal(await page.locator('#card-grid [data-id="republic-laat-gar"]').count(),0);
  await page.locator('#card-grid [data-id="empire-laat-empire"] .candidate-unit-name').click();
  assert.equal(await page.evaluate(()=>RulesCore.unitFor(army.units[0],army,data).factionId),1);
  await page.locator('#rank-add-bar [data-rank="5"]').click();
  assert.equal(await page.locator('#card-grid [data-id="empire-laat-empire"]').count(),0);
  await page.locator('#browser-close').click();
  await page.locator('#battleforce-info').click();
  assert((await page.locator('.battleforce-dialog').innerText()).includes('隐秘破坏者'));
});

for (const width of [320, 390, 1440]) test(`Flier navigation and empty selection at ${width}px`, async t => {
  const page=await setup(t,width<760);
  await page.setViewportSize({width,height:900});
  const add=page.locator('#rank-add-bar [data-rank="7"]'), shortcut=page.locator('#rank-bar [data-rank="7"]');
  assert.equal(await page.locator('#rank-bar button').count(),7);
  assert((await add.innerText()).includes('飞机'));
  assert((await add.innerText()).includes('/2'));
  assert.equal(await shortcut.locator('svg[data-rule-icon="rank-flier"]').count(),1);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
  await shortcut.click();assert.equal(await shortcut.getAttribute('aria-pressed'),'true');
  assert.equal(await shortcut.locator('.rank-icon').innerText(),'+');
  await shortcut.click();
  assert.equal(await page.evaluate(()=>browser.rank),7);
  assert.equal(await page.locator('#card-grid .candidate').count(),0);
  assert((await page.locator('#card-grid').innerText()).includes('没有可选项目'));
  await page.locator('#browser-close').click();
  await page.evaluate(()=>scrollBy(0,250));await frames(page);
  assert.equal(await shortcut.getAttribute('aria-pressed'),'false');
  assert.equal(await shortcut.locator('svg').count(),1);
  await add.click();assert.equal(await page.evaluate(()=>browser.rank),7);
  await page.locator('#browser-close').click();
  await page.evaluate(()=>{army.pointsLimit=600;army.mode='recon';render();});
  assert((await add.innerText()).includes('/1'));
  await page.evaluate(()=>showBattleForceRules());
  const row=page.locator('.battleforce-quotas tbody tr').filter({hasText:'飞机'});
  assert.equal(await row.count(),1);assert.equal(await row.locator('td').last().innerText(),'1');
  assert.equal(await row.locator('svg[data-rule-icon="rank-flier"]').count(),1);
});

for (const mobile of [true, false]) test(`${mobile ? 'mobile' : 'desktop'} roster miniatures reuse the unit picker name band`, async t => {
  const page = await setup(t, mobile);
  await page.evaluate(() => {
    const record = BuilderLibrary.create(4, 'Roster name band', data, uid, new Date().toISOString());
    record.army.units = [
      'republic-clone-trooper',
      'mercenary-pyke-syndicate-pyke-syndicate-footsoldier',
    ].map(unitId => ({unitId, instanceId:uid(), upgrades:[]}));
    openRoster(record);
    selectContext({mode:'units',rank:2});
  });
  for (const id of ['republic-clone-trooper','mercenary-pyke-syndicate-pyke-syndicate-footsoldier']) {
    const row = page.locator('#army-units [data-unit-id="' + id + '"] .roster-name-band');
    const candidate = page.locator('#card-grid [data-id="' + id + '"] .candidate-unit-name');
    assert.equal(await row.count(),1);
    assert.equal(await candidate.count(),1);
    const style = await page.evaluate(id => {
      const row = document.querySelector('#army-units [data-unit-id="' + id + '"] .roster-name-band');
      const candidate = document.querySelector('#card-grid [data-id="' + id + '"] .candidate-unit-name');
      return {
        rowBackground:candidate && getComputedStyle(row).getPropertyValue('--unit-bg'),
        candidateBackground:candidate && getComputedStyle(candidate).getPropertyValue('--unit-bg'),
        direction:getComputedStyle(row).flexDirection,
        height:row.getBoundingClientRect().height,
        oneLine:row.scrollHeight <= row.clientHeight + 1,
        english:!!row.querySelector('span'),
      };
    },id);
    assert.equal(style.rowBackground,style.candidateBackground);
    assert.equal(style.direction,'row');
    assert(style.height >= 27 && style.height <= 29);
    assert.equal(style.oneLine,true);
    assert.equal(style.english,true);
  }
  const separation = await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#card-grid > .unit-candidate')];
    const first = cards[0], second = cards[1];
    const style = getComputedStyle(first);
    return {
      count:cards.length,
      gap:second.getBoundingClientRect().top - first.getBoundingClientRect().bottom,
      border:style.borderTopWidth + ' ' + style.borderTopStyle,
      borderColor:style.borderTopColor,
      borderRadius:style.borderTopLeftRadius,
      background:style.backgroundColor,
    };
  });
  assert(separation.count >= 2);
  assert(Math.abs(separation.gap - 8) <= 1);
  assert.equal(separation.border,'1px solid');
  assert.equal(separation.borderColor,'rgb(203, 213, 221)');
  assert.equal(separation.borderRadius,'4px');
  assert.equal(separation.background,'rgb(255, 255, 255)');
  if (mobile) await page.locator('#browser-close').tap();
  await page.locator('#army-units [data-unit-id="republic-clone-trooper"] .roster-name-band').click();
  assert.equal(await page.locator('#unit-detail .roster-name-band').count(),0);
});

for (const mobile of [true, false]) test(`${mobile ? 'mobile' : 'desktop'} real card headers stick and are pushed away in both scroll directions`, async t => {
  const page = await setup(t, mobile);
  await page.evaluate(() => {for (const inst of army.units) cardView.expanded.add(inst.instanceId); renderUnits();});
  const totals = await page.locator('#roster-info').innerText();
  assert.equal(await page.locator('#current-unit-dock, #current-unit-summary').count(), 0);
  const show = async index => {
    await page.evaluate(index => {
      const card = document.querySelectorAll('#army-units > .roster-unit')[index];
      window.scrollTo({top: scrollY + card.getBoundingClientRect().top - document.querySelector('#roster-info').offsetHeight + 20, behavior: 'instant'});
    }, index);
    await frames(page);
    const card = page.locator('#army-units > .roster-unit').nth(index);
    const head = card.locator(':scope > .unit-brief');
    const bar = await page.locator('#roster-info').boundingBox();
    assert(Math.abs(bar.y) <= 1);
    assert(Math.abs((await head.boundingBox()).y - bar.height) <= 1, 'the original header sticks directly below totals');
    assert.equal(await card.locator('.unit-brief').count(), 1);
    assert.equal(await head.locator('.compact-slots').count(), 0);
    assert.equal(await card.locator(':scope > .compact-slots').count(), 1);
    assert.equal(await page.locator('#roster-info').innerText(), totals);
    const controls = await head.locator('.instance-controls').boundingBox();
    const cost = await head.locator('.brief-cost').boundingBox();
    assert(controls.x >= cost.x + cost.width, 'copy and delete controls follow points');
    if (!mobile) assert((await page.locator('#card-browser').boundingBox()).y >= bar.height);
  };
  for (const index of [0, 1, 2, 3, 9, 10, 9, 3, 2, 1]) await show(index);
  // At the boundary the previous header slides out, never stacking over the next one.
  await page.evaluate(() => {
    const cards = document.querySelectorAll('#army-units > .roster-unit');
    const height = cards[1].querySelector('.unit-brief').offsetHeight;
    scrollTo(0, scrollY + cards[2].getBoundingClientRect().top - document.querySelector('#roster-info').offsetHeight - height / 2);
  }); await frames(page);
  const previous = await page.locator('#army-units > .roster-unit').nth(1).locator(':scope > .unit-brief').boundingBox();
  const next = await page.locator('#army-units > .roster-unit').nth(2).locator(':scope > .unit-brief').boundingBox();
  assert(previous.y < (await page.locator('#roster-info').boundingBox()).height);
  assert(previous.y + previous.height <= next.y + 1, 'neighboring headers do not overlap');
  await show(3);
  const y = await page.evaluate(() => scrollY);
  await page.evaluate(() => renderUnits());await frames(page);
  assert.equal(await page.evaluate(() => scrollY), y);
  // Collapsed cards use the same header and leave only their upgrade slots below it.
  await page.evaluate(() => {cardView.expanded.clear();renderUnits();});
  await show(3);
  await page.evaluate(() => {
    const list = document.querySelector('#army-units');scrollTo(0, scrollY + list.getBoundingClientRect().bottom);
  });await frames(page);
  const last = await page.locator('#army-units > .roster-unit > .unit-brief').last().boundingBox();
  assert(last.y + last.height <= (await page.locator('#roster-info').boundingBox()).height);
  await page.evaluate(() => scrollTo(0,0));await frames(page);
  assert.equal(await page.locator('#roster-heading-tools').isVisible(), true);
  await page.evaluate(() => showLibrary());await frames(page);
  assert.equal(await page.locator('#roster-info').isVisible(), false);
});

for (const mobile of [true, false]) test(`${mobile ? 'mobile' : 'desktop'} rank shortcut jumps, adds on second click and resets on page scroll`, async t => {
  const page = await setup(t, mobile);
  const rank = await page.evaluate(() => Number([...document.querySelectorAll('#rank-bar button')].find(b => Number(b.dataset.count) > 0).dataset.rank));
  const button = page.locator(`#rank-bar [data-rank="${rank}"]`);
  assert(!/军表总分|剩余/.test(await page.locator('#roster-info').innerText()));
  assert.equal(await page.locator('#rank-bar button').count(), 7);
  await page.evaluate(() => scrollTo(0, document.querySelector('#army-units').offsetTop + 1000));await frames(page);
  await button.click();await frames(page);
  assert.equal(await button.getAttribute('aria-pressed'), 'true');
  assert.equal(await button.locator('.rank-icon').innerText(), '+');
  const target = await page.locator(`#army-units > .roster-unit[data-rank="${rank}"]`).first().boundingBox();
  assert(Math.abs(target.y - (await page.locator('#roster-info').boundingBox()).height) <= 1);
  const y = await page.evaluate(() => scrollY);
  await button.click();await frames(page);
  assert.deepEqual(await page.evaluate(() => ({mode:browser.mode,rank:browser.rank})), {mode:'units',rank});
  await page.locator('#browser-close').click();await samePosition(page,y);
  assert.equal(await button.getAttribute('aria-pressed'), 'true', 'closing a panel is not user scrolling');
  await page.evaluate(() => scrollBy(0,80));await frames(page);
  assert.equal(await button.getAttribute('aria-pressed'), 'false');
  assert.notEqual(await button.locator('.rank-icon').innerText(), '+');
  await button.click();await frames(page);
  assert.equal(await button.getAttribute('aria-pressed'), 'true');
  await page.evaluate(() => scrollBy(0,-60));await frames(page);
  assert.equal(await button.getAttribute('aria-pressed'), 'false');
});

test('rank counts include merged copies and empty ranks still open the correct add list', async t => {
  const page = await setup(t);
  await page.evaluate(() => {
    const record = BuilderLibrary.create(1, 'Rank counts', data, uid, new Date().toISOString());
    const trooper = Object.values(data.units).find(u => u.name.en === 'Rebel Troopers' && rankOf(u,1) === 2);
    record.army.units = [0,1,2].map(() => ({unitId:trooper.id,instanceId:uid(),upgrades:[]}));
    openRoster(record);
  });
  assert.equal(await page.locator('#army-units > .roster-unit').count(), 1);
  assert.equal(await page.locator('#rank-bar [data-rank="2"] .rank-badge').innerText(), '3');
  assert.equal(await page.locator('#rank-add-bar [data-rank="2"] .rank-total').innerText(), '3');
  assert.equal(await page.locator('#summary-activations').innerText(), '3');
  await page.locator('#army-units .copy-unit').click();
  assert.equal(await page.locator('#rank-bar [data-rank="2"] .rank-badge').innerText(), '4');
  assert.equal(await page.locator('#rank-add-bar [data-rank="2"] .rank-total').innerText(), '4');
  await page.locator('#army-units .remove-unit').click();
  assert.equal(await page.locator('#rank-bar [data-rank="2"] .rank-badge').innerText(), '3');
  assert.equal(await page.locator('#unit-detail-dialog').evaluate(n => n.open), false);
  const zero = page.locator('#rank-bar [data-rank="6"]');
  assert.equal(await zero.locator('.rank-badge').innerText(), '—');
  await zero.click();await frames(page);assert.equal(await zero.getAttribute('aria-pressed'), 'true');
  await zero.click();assert.equal(await page.evaluate(() => browser.rank), 6);
  await page.locator('#browser-close').click();
  await page.evaluate(() => showLibrary());
  await page.evaluate(() => createRoster(2));
  assert.equal(await page.locator('#rank-bar [aria-pressed="true"]').count(), 0);
});

for (const mobile of [true, false]) test(`${mobile ? 'mobile' : 'desktop'} list-top rank buttons open each rank with one click`, async t => {
  const page = await setup(t, mobile);
  const addBar = page.locator('#rank-add-bar');
  assert.equal(await addBar.locator('button').count(), 7);
  assert((await addBar.boundingBox()).y < (await page.locator('#army-units').boundingBox()).y);
  for (const rank of [1,6,2,3,4,5,7]) {
    const button = addBar.locator(`[data-rank="${rank}"]`);
    await button.scrollIntoViewIfNeeded();await frames(page);
    const y = await page.evaluate(() => scrollY);
    if (mobile) await button.tap(); else await button.click();
    assert.deepEqual(await page.evaluate(() => ({mode:browser?.mode,rank:browser?.rank})), {mode:'units',rank});
    assert.equal(await button.getAttribute('aria-pressed'), 'true');
    await page.locator('#browser-close').click();await samePosition(page,y);
    assert.equal(await button.getAttribute('aria-pressed'), 'false');
  }
});

test('compact slots omit face tabs while image and expanded upgrade controls still switch both faces', async t => {
  const page = await setup(t);
  const slotIndex = await page.evaluate(() => {
    const record = BuilderLibrary.create(4, 'Dual card controls', data, uid, new Date().toISOString());
    const added = BuilderModel.addUnit(record.army, data, 'republic-clone-commandos', uid);
    if (!added.ok) throw Error(added.reason);
    const inst = added.draft.units[0], unit = data.units[inst.unitId];
    const card = Object.values(data.upgrades).find(c => UpgradeFaces.isDual(c) && /DC-17m/i.test(c.name.en));
    const slots = unitSlotRecords(unit, inst);
    const slotIndex = slots.findIndex(s => RulesCore.accessKeys(card,data.pkg,data.pkg.upgradeRules?.[String(card.upstream?.id)]).includes(s.key));
    const equipped = BuilderModel.equip(added.draft, data, {unitInstanceId:inst.instanceId,slotIndex,slotKey:slots[slotIndex].key}, card.id, false, uid);
    if (!equipped.ok) throw Error(equipped.reason);
    record.army = equipped.draft;openRoster(record);return slotIndex;
  });
  const slots = page.locator('#army-units > .roster-unit > .compact-slots');
  assert.equal(await slots.locator('.face-control, .face-tabs').count(), 0);
  await slots.locator(`[data-slot-index="${slotIndex}"] .slot-art`).click();
  await page.locator('.image-dialog .face-tabs [data-face="both"]').click();
  await page.getByRole('button',{name:'关闭卡图',exact:true}).click();
  assert.equal(await slots.locator('.slot-back-line').count(), 1);
  assert.equal(await slots.locator('.face-control, .face-tabs').count(), 0);
  await page.locator('#army-units .expand-unit').click();
  await page.locator('#army-units .selected-upgrades .face-control [data-face="back"]').click();
  assert.equal(await slots.locator('.slot-back-line').count(), 0);
  assert.equal(await page.locator('#army-units .selected-upgrades .face-control [data-face="back"]').getAttribute('aria-pressed'), 'true');
});

for(const mobile of [true,false]) test(`${mobile?'mobile':'desktop'} stance faces share one upgrade and survive image switching and reload`,async t=>{
  const page=await setup(t,mobile);
  await page.evaluate(()=>{
    const record=BuilderLibrary.create(4,'Stance regression',data,uid,new Date().toISOString());
    record.army=BuilderModel.addUnit(record.army,data,'republic-anakin',uid).draft;
    openRoster(record);
  });
  await page.locator('#army-units .compact-slot[data-slot-index="2"] .slot-name').click();
  await page.locator('#candidate-search').fill('Stance');
  const choices=page.locator('#card-grid .upgrade-candidate[data-id="training-stance-b"]');
  assert.equal(await choices.count(),1,'the picker lists the physical card once, using its front face');
  assert.equal(await page.locator('#card-grid [data-id="training-stance-a"]').count(),0);
  assert.equal(await choices.locator('.weapon-card').count(),0,'stances have effects without weapons');
  assert((await choices.innerText()).includes('获得2个瞄准'));
  await choices.filter({has:page.locator('[alt="进攻架势卡图"]')}).locator('h3').click();
  if(await page.locator('#card-browser').evaluate(n=>n.classList.contains('is-open')))
    await page.locator('#browser-close').click();
  assert.deepEqual(await page.evaluate(()=>army.units[0].upgrades.map(c=>[c.upgradeId,c.face])),[['training-stance-b','front']]);
  const points=await page.locator('#points b').innerText();
  const slot=page.locator('#army-units .compact-slot[data-slot-index="2"]');
  await slot.locator('.slot-art').click();
  await page.locator('#image-dialog .face-tab[data-face="back"]').click();
  const back=page.locator('#image-dialog .image-face:not([hidden])');
  assert((await back.locator('.upgrade-effect').innerText()).includes('获得2个闪避'));
  assert.equal(await back.locator('.full-card-image').getAttribute('alt'),'反面 · 防御架势完整卡图');
  assert.equal(await page.evaluate(()=>army.units[0].upgrades[0].face),'back');
  await page.getByRole('button',{name:'关闭卡图',exact:true}).click();
  await frames(page);
  assert((await slot.innerText()).includes('防御架势'));
  assert.equal(await page.locator('#points b').innerText(),points);
  await page.evaluate(()=>saveActiveRoster());await page.reload();
  await page.waitForFunction(()=>typeof army!=='undefined'&&army?.units?.[0]?.upgrades?.length===1);
  assert.equal(await page.evaluate(()=>army.units[0].upgrades[0].face),'back');
  assert((await slot.innerText()).includes('防御架势'));
});

test('mobile picker hides background sticky rows and keeps weapon data directly visible and interactive', async t => {
  const page = await setup(t);
  const slot = page.locator('#army-units > .roster-unit').nth(9).locator('.slot-name').last();
  const y = await positionAt(page, slot);await slot.tap();
  assert.equal(await page.locator('#roster-info').isVisible(), false);
  assert.equal(await page.locator('#army-units > .roster-unit > .unit-brief').first().isVisible(), false);
  const card = page.locator('#card-grid .upgrade-candidate').filter({has:page.locator('.weapon-card')}).first();
  await card.scrollIntoViewIfNeeded();
  assert.equal(await card.locator('.range-pill').first().isVisible(), true);
  assert.equal(await card.locator('.attack-pool').first().isVisible(), true);
  assert.equal(await card.locator('.candidate-footer, .candidate-weapon-link').count(), 0);
  await card.locator('.candidate-art').tap();
  assert.equal(await page.locator('#image-dialog .weapon-card').first().isVisible(), true);
  await page.getByRole('button',{name:'关闭卡图',exact:true}).tap();
  assert.equal(await page.locator('#card-browser').isVisible(), true);
  assert.equal(await page.locator('#roster-info').isVisible(), false);
  await page.locator('#browser-close').tap();await samePosition(page, y);
  assert.equal(await page.locator('#roster-info').isVisible(), true);
});

for (const [width,height] of [[320,640],[390,844],[1440,1000]]) test(`upgrade requirements, image effects and weapon rules remain accessible at ${width}px`, async t => {
  const page = await setup(t, width < 760);
  await page.setViewportSize({width,height});
  const slotIndex = await page.evaluate(() => {
    const record = BuilderLibrary.create(2,'Upgrade detail regression',data,uid,new Date().toISOString());
    record.army.units = [0,1].map(() => ({unitId:'empire-shoretroopers',instanceId:uid(),upgrades:[]}));
    openRoster(record);
    return unitSlotRecords(data.units['empire-shoretroopers'],army.units[0]).findIndex(s => s.key === 'heavy_weapon');
  });
  await page.locator(`#army-units .compact-slot[data-slot-index="${slotIndex}"] .slot-name`).click();
  const candidate = page.locator('#card-grid [data-id="del-meeko"]');
  assert.equal(await candidate.getAttribute('data-state'),'available');
  assert.equal(await candidate.locator('.identity-main .requirements').count(),1);
  assert.equal(await candidate.locator('.candidate-footer, .weapon-inspect').count(),0);
  assert(!(await candidate.innerText()).includes('仅应用到'));
  await candidate.locator('.candidate-art').click();
  const dialog = page.locator('#image-dialog');
  await dialog.locator('.full-card-image').evaluate(n => n.decode());
  const expectVisibleEffect = async () => {
    const visible = await dialog.evaluate(n => {
      const effect = [...n.querySelectorAll('.upgrade-effect')].find(e => e.getClientRects().length);
      const rect = effect.getBoundingClientRect(), box = n.getBoundingClientRect();
      return rect.top >= box.top && rect.top + 24 < box.bottom && n.scrollWidth <= n.clientWidth;
    });
    assert(visible,'the first effect line must be visible without scrolling');
  };
  await expectVisibleEffect();
  assert.equal(await dialog.locator('.weapon-card').count(),1);
  assert((await dialog.locator('.weapon-tags .rule-tag').count()) > 0);
  await dialog.locator('.weapon-tags .rule-tag-main').first().click();
  assert.equal(await dialog.locator('#keyword-popover [role="tab"][aria-selected="true"]').innerText(),'简写');
  await page.getByRole('tab',{name:'完整规则',exact:true}).click();
  await page.getByRole('button',{name:'关闭词条',exact:true}).click();
  await page.getByRole('button',{name:'关闭卡图',exact:true}).click();
  assert(await page.evaluate(() => army.units.every(i => !i.upgrades.length)),'preview actions must not equip');
  await page.locator('#show-unavailable').check();
  await page.locator('#apply-all-units').check();
  assert.equal(await candidate.getAttribute('data-state'),'blocked','unique upgrade cannot apply to both units');
  assert((await candidate.locator('.identity-main .eligibility-note').innerText()).length > 0);
  await candidate.locator('h3').click();
  assert(await page.evaluate(() => army.units.every(i => !i.upgrades.length)));
  await page.locator('#apply-all-units').uncheck();
  await candidate.locator('h3').click();
  assert.equal(await page.evaluate(() => army.units.flatMap(i => i.upgrades).filter(c => c.upgradeId === 'del-meeko').length),1);
  // Dual cards use the same constrained art and keep both faces' weapons.
  await page.evaluate(() => {
    closeBrowser();
    const card = Object.values(data.upgrades).find(c => UpgradeFaces.isDual(c) && /DC-17m/i.test(c.name.en));
    showImage(UpgradeFaces.view(card));
  });
  await dialog.locator('.image-face:not([hidden]) .full-card-image').evaluate(n => n.decode());
  await expectVisibleEffect();
  await dialog.locator('.face-tab[data-face="back"]').click();
  assert.equal(await dialog.locator('.image-face:not([hidden])').getAttribute('data-face'),'back');
  assert((await dialog.locator('.image-face:not([hidden]) .weapon-tags .rule-tag').count()) > 0);
  await dialog.locator('.face-tab[data-face="both"]').click();
  assert.equal(await dialog.locator('.image-face:not([hidden])').count(),2);
});

test('mobile upgrade selector survives repeated close button, backdrop and Escape without jumping', async t => {
  const page = await setup(t);
  for (const method of ['button','backdrop','escape','button']) {
    const slot = unit(page).locator('.compact-slot .slot-name').last(), y = await positionAt(page, slot);
    await slot.tap();
    assert.equal(await page.locator('html').evaluate(n => n.classList.contains('page-overlay-open')), true);
    await page.locator('#card-grid').evaluate(n => {n.scrollTop = 300;});
    if (method === 'button') await page.locator('#browser-close').tap();
    else if (method === 'backdrop') await page.touchscreen.tap(6, 6);
    else await page.keyboard.press('Escape');
    await samePosition(page, y);
    assert.equal(await page.evaluate(() => document.activeElement.className), 'slot-name');
  }
});

test('mobile unit picker preserves its bottom-of-roster opener when adding a unit', async t => {
  const page = await setup(t), add = page.locator('#army-units > .add-unit');
  const y = await positionAt(page, add);await add.tap();
  await page.locator('#candidate-search').fill('Rebel Troopers');
  const choice = page.locator('#card-grid .candidate[data-state="available"]').first();
  await choice.locator('.candidate-unit-name').tap();await samePosition(page, y);
  assert.equal(await page.locator('#card-browser').evaluate(n => n.classList.contains('is-open')), false);
  assert.equal(await page.locator('#summary-activations').innerText(), '19');
});

test('nested upgrade images, automatic slot advance and final selection retain the original page position', async t => {
  const page = await setup(t);
  const slot = page.locator('#army-units > .roster-unit').nth(9).locator('.slot-name').last();
  const y = await positionAt(page, slot);await slot.tap();
  await page.locator('#card-grid .upgrade-candidate').filter({has:page.locator('.weapon-card')}).first().locator('.candidate-art').tap();
  await page.getByRole('button',{name:'关闭卡图',exact:true}).tap();await frames(page);
  assert.equal(await page.locator('html').evaluate(n => n.classList.contains('page-overlay-open')), true);
  await page.locator('#card-grid .candidate[data-state="available"] .identity h3').first().tap();
  assert.equal(await page.locator('#card-browser').evaluate(n => n.classList.contains('is-open')), true);
  await page.locator('#card-grid .candidate[data-state="available"] .identity h3').first().tap();
  assert.equal(await page.locator('#card-browser').evaluate(n => n.classList.contains('is-open')), false);
  await samePosition(page, y);
});

test('automatic upgrade slot advance preserves the scrolled candidate list', async t => {
  const page = await setup(t);
  await page.evaluate(() => {
    const record = BuilderLibrary.create(4, 'Scrolled upgrades', data, uid, new Date().toISOString());
    const result = BuilderModel.addUnit(record.army, data, 'republic-anakin', uid);
    if (!result.ok) throw Error(result.reason);
    record.army = result.draft;
    openRoster(record);
  });
  const unit = page.locator('#army-units [data-unit-id="republic-anakin"]');
  await unit.locator('.compact-slot .slot-name').filter({hasText: '原力'}).first().tap();
  const slot = await page.evaluate(() => browser.slotIndex);
  const grid = page.locator('#card-grid');
  const choice = grid.locator('.upgrade-candidate.available h3').nth(7);
  await choice.scrollIntoViewIfNeeded();
  const before = await grid.evaluate(n => n.scrollTop);
  assert(before > 100);
  await choice.tap();
  assert.equal(await page.evaluate(() => browser.slotIndex), slot + 1);
  const after = await grid.evaluate(n => ({top:n.scrollTop,max:n.scrollHeight-n.clientHeight}));
  assert(Math.abs(after.top - Math.min(before, after.max)) <= 2);
});

for (const mobile of [true,false]) test(`${mobile?'mobile':'desktop'} large-card mode persists and supports unit and upgrade selection`, async t => {
  const page = await setup(t,mobile);
  await page.locator('#back-library').click();
  const settings = page.locator('.masthead').getByRole('button',{name:'设置',exact:true});
  await settings.click();
  await page.getByRole('radio',{name:'大图',exact:true}).check();
  await page.getByRole('button',{name:'关闭设置',exact:true}).click();
  await page.getByRole('button',{name:'新建银河帝国军表',exact:true}).click();
  await page.reload();
  await settings.click();
  assert.equal(await page.getByRole('radio',{name:'大图',exact:true}).isChecked(),true);
  await page.getByRole('button',{name:'关闭设置',exact:true}).click();

  await page.locator('#rank-add-bar [data-rank="2"]').click();
  const grid = page.locator('#card-grid');
  const unit = grid.locator('.large-card-candidate[data-id="empire-shoretroopers"]');
  async function checkRows() {
    const columns = mobile ? 1 : 2;
    const layout = await grid.locator('.large-card-candidate').evaluateAll(async cards => {
      for (const card of cards) {
        const image = card.querySelector('img');
        if (image) image.loading = 'eager';
      }
      await Promise.all(cards.map(card => card.querySelector('img')?.decode().catch(() => {})));
      return cards.map(card => {
        const {top,bottom} = card.getBoundingClientRect();
        const image = card.querySelector('img');
        const imageRect = image?.getBoundingClientRect();
        const fullArt = !imageRect || (image.naturalWidth > 0 &&
          Math.abs(imageRect.height - imageRect.width * image.naturalHeight / image.naturalWidth) < 1 &&
          imageRect.bottom <= card.querySelector('.large-card-tools').getBoundingClientRect().top + 1);
        return {top,bottom,fullArt};
      });
    });
    assert.ok(layout.length >= 2);
    for (let i = 0; i < layout.length; i += columns) {
      const row = layout.slice(i,i+columns);
      assert.ok(row.every(card => card.fullArt && Math.abs(card.top - row[0].top) < 1));
      const next = layout[i+columns];
      if (next) assert.ok(next.top > Math.max(...row.map(card => card.bottom)));
    }
  }
  await checkRows();
  assert.ok(await unit.locator('.large-card-slot-icon[aria-label="重武"]').count());
  await unit.locator('.large-card-expand').click();
  await checkRows();
  assert.ok(await unit.locator('.large-card-details .rule-origin').count(),'weapon keyword lists its source');
  assert.equal(await unit.locator('.weapon-card').count(),0);
  await unit.locator('img').click();

  const rosterUnit = page.locator('#army-units .roster-unit[data-unit-id="empire-shoretroopers"]');
  await rosterUnit.locator('.slot-name').filter({hasText:'重武'}).click();
  const upgrade = grid.locator('.large-card-candidate.available').first();
  await upgrade.locator('img').evaluate(image => image.decode());
  assert.ok(await upgrade.locator('.large-card-slot-icon[aria-label="重武"]').count());
  await upgrade.locator('.large-card-expand').click();
  await checkRows();
  assert.equal(await upgrade.locator('.large-card-details').isVisible(),true);
  assert.equal(await upgrade.locator('.weapon-card').count(),0);
  await upgrade.locator('img').click();
  assert.equal(await page.evaluate(() => army.units[0].upgrades.length),1);
});

test('manual roster save promotes a draft and autosave protects the existing archive', async t => {
  const page = await setup(t);
  assert.equal(await page.locator('#save-state').innerText(),'草稿 · 自动保存');
  const archiveId = await page.evaluate(() => activeRecord.id);
  await page.locator('#save-roster').click();
  const name = page.locator('#roster-name');
  await name.fill('Edited roster');
  assert.equal(await page.locator('#save-state').innerText(),'草稿 · 自动保存');
  const snapshot = await page.evaluate(archiveId => {
    const {records} = BuilderLibrary.read(localStorage);
    return {
      name:records.find(r => r.id === archiveId).name,
      draftId:activeRecord.id,
      draftName:records.find(r => r.id === activeRecord.id)?.name,
      unitCount:army.units.length,
    };
  },archiveId);
  assert.equal(snapshot.name,'Scroll regression');
  assert.notEqual(snapshot.draftId,archiveId);
  assert.equal(snapshot.draftName,'Edited roster','typing saves the draft before the input loses focus');
  await page.reload();
  await page.locator('#editor-page').waitFor();
  assert.equal(await name.inputValue(),'Edited roster');
  assert.equal(await page.evaluate(() => activeRecord.id),snapshot.draftId);
  assert.equal(await page.evaluate(() => army.units.length),snapshot.unitCount);
  await page.goto(base);
  await page.locator('#draft-rosters').getByRole('button',{name:'打开军表 Edited roster',exact:true}).click();
  assert.equal(await page.evaluate(() => activeRecord.id),snapshot.draftId);
  await page.locator('#save-roster').click();
  assert.equal(await page.evaluate(() => activeRecord.id),archiveId);
  await page.locator('#back-library').click();
  assert.equal(await page.locator('#saved-rosters .saved-roster').count(),1);
  assert.equal(await page.locator('#draft-rosters .saved-roster').count(),0);
  assert.equal(await page.getByRole('button',{name:'打开军表 Edited roster',exact:true}).count(),1);
});

test('mobile detail, nested card image and keyword rules preserve page and parent dialog scroll', async t => {
  const page = await setup(t), summary = unit(page).locator('.brief-first'), y = await positionAt(page, summary);
  // Touch on iOS need not focus the tapped element; keep stale focus near the header.
  await page.locator('#rank-bar button').first().evaluate(n => n.focus({preventScroll:true}));
  await summary.tap();
  const detail = page.locator('#unit-detail-dialog');
  await detail.locator('.unit-art').tap();
  await page.getByRole('button',{name:'关闭卡图',exact:true}).tap();await frames(page);
  assert.equal(await detail.evaluate(n => n.open), true);
  assert.equal(await page.locator('html').evaluate(n => n.classList.contains('page-overlay-open')), true);
  const keyword = detail.locator('.rule-tag-main').last();await keyword.scrollIntoViewIfNeeded();
  const inner = await detail.evaluate(n => n.scrollTop);assert(inner > 0);
  await keyword.tap();await page.getByRole('tab',{name:'完整规则',exact:true}).tap();
  await page.getByRole('button',{name:'关闭词条',exact:true}).tap();
  assert(Math.abs(await detail.evaluate(n => n.scrollTop) - inner) <= 2);
  await page.keyboard.press('Escape');await samePosition(page, y);
});

test('mobile candidate image returns to the scrolled selection list before returning to the roster', async t => {
  const page = await setup(t), add = page.locator('#army-units > .add-unit'), y = await positionAt(page, add);
  await add.tap();
  const art = page.locator('#card-grid .candidate-portrait').last();await art.scrollIntoViewIfNeeded();
  const inner = await page.locator('#card-grid').evaluate(n => n.scrollTop);assert(inner > 0);
  await art.tap();await page.getByRole('button',{name:'关闭卡图',exact:true}).tap();await frames(page);
  assert(Math.abs(await page.locator('#card-grid').evaluate(n => n.scrollTop) - inner) <= 2);
  assert.equal(await page.locator('html').evaluate(n => n.classList.contains('page-overlay-open')), true);
  await page.locator('#browser-close').tap();await samePosition(page, y);
});

test('mobile command and mission selections preserve position after their opener is recreated', async t => {
  const page = await setup(t);
  const command = page.locator('#deck-panel .empty-command').first(), y = await positionAt(page, command);
  await command.tap();await page.locator('#browser-close').tap();await samePosition(page, y);
  const mission = page.getByRole('button',{name:'新增主要任务卡',exact:true});
  const missionY = await positionAt(page, mission);await mission.tap();
  await page.getByRole('button',{name:'关闭任务卡选择',exact:true}).tap();await samePosition(page, missionY);
  await mission.tap();await page.locator('#deck-picker .deck-pick-card').first().tap();
  await page.getByRole('button',{name:'关闭任务卡选择',exact:true}).tap();await samePosition(page, missionY);
});

test('mission categories offer one add slot, advance through unique picks and replace in place', async t => {
  const page = await setup(t);
  const picker = page.locator('#deck-picker');
  for (const [kind, label] of [['primary','主要任务'],['secondary','次要任务'],['advantage','优势']]) {
    const section = page.locator('.mission-section[data-kind="' + kind + '"]');
    const add = section.getByRole('button',{name:'新增' + label + '卡',exact:true});
    const filled = section.locator('.mission-slot.filled');
    const choices = picker.locator('.deck-pick-card');
    const picked = [];
    assert.equal(await section.locator('.mission-slot').count(), 1);
    await add.tap();
    for (let index = 0; index < 3; index++) {
      assert.equal(await add.count(), 1);
      assert.match(await picker.locator('.deck-picker-context').innerText(), new RegExp('第 ' + (index + 1) + ' 张'));
      const ids = await choices.evaluateAll(cards => cards.map(card => card.dataset.id));
      assert.ok(picked.every(id => !ids.includes(id)));
      picked.push(ids[0]);
      await choices.first().tap();
      assert.equal(await filled.count(), index + 1);
    }
    await picker.waitFor({state:'hidden'});
    assert.equal(await add.count(), 0);
    await filled.first().locator('.mission-card').tap();
    const ids = await choices.evaluateAll(cards => cards.map(card => card.dataset.id));
    assert.ok(picked.every(id => !ids.includes(id)));
    await choices.first().tap();
    await picker.waitFor({state:'hidden'});
    assert.deepEqual(await page.evaluate(kind => army.deck[kind], kind), [ids[0],picked[1],picked[2]]);
    await filled.first().locator('.card-remove').tap();
    assert.equal(await add.count(), 1);
    assert.equal(await filled.count(), 2);
  }
});

test('rapid dialog reopen and navigation do not unlock a live modal or restore an old page offset', async t => {
  const page = await setup(t), summary = unit(page).locator('.brief-first'), y = await positionAt(page, summary);
  await summary.tap();
  await page.evaluate(() => {unitDetail.close();showUnitDetail(groupedUnits()[10]);});await frames(page);
  assert.equal(await page.locator('html').evaluate(n => n.classList.contains('page-overlay-open')), true);
  await page.getByRole('button',{name:'关闭单位详情',exact:true}).tap();await samePosition(page, y);
  await summary.tap();await page.evaluate(() => showLibrary());await frames(page);
  assert.equal(await page.evaluate(() => scrollY), 0);
  assert.equal(await page.locator('html').evaluate(n => n.classList.contains('page-overlay-open')), false);
});

test('desktop detail and side selector keep the current viewport', async t => {
  const page = await setup(t, false), summary = unit(page).locator('.brief-first'), y = await positionAt(page, summary);
  await summary.click();await page.getByRole('button',{name:'关闭单位详情',exact:true}).click();await samePosition(page, y);
  const slot = unit(page).locator('.slot-name').last();await slot.scrollIntoViewIfNeeded();
  await slot.click();
  const current = await page.evaluate(() => scrollY);
  await page.locator('#browser-close').evaluate(n => n.click());await samePosition(page, current);
});

for (const mobile of [true, false]) test(`${mobile ? 'mobile' : 'desktop'} upgrade picker offers Dug In in ordinary and missing-slot categories`, async t => {
  const page = await setup(t, mobile);
  const hosts = await page.evaluate(() => Object.values(data.units).filter(u =>
    u.unitTypeId === 4 || (u.unitCategoryId === 'trooper' && u.keywords.some(k => k.id === 'prepared_position'))).map(u => u.id));
  assert(hosts.includes('rebels-rebel-veterans') && hosts.includes('rebels-mark-2-blaster'),
    'exercise both Prepared Position and emplacement hosts, including newly added units');
  for (const id of hosts) {
    const target = await page.evaluate(id => {
      const u = data.units[id], record = BuilderLibrary.create(u.factions[0].id, 'Upgrade slot regression', data, uid, new Date().toISOString());
      record.army.units = [{unitId: id, instanceId: uid(), upgrades: []}];openRoster(record);
      const slots = unitSlotRecords(u, army.units[0]), normal = slots.some(s => s.key === 'training');
      if (normal && slots.some(s => s.key === 'special:training-dug-in')) throw Error('Duplicate special slot');
      return {index: slots.findIndex(s => s.key === (normal ? 'training' : 'special:training-dug-in'))};
    }, id);
    await page.locator(`.compact-slot[data-slot-index="${target.index}"] .slot-name`).click();
    const candidate = page.locator('#card-grid .candidate[data-id="training-dug-in"]');
    assert.equal(await candidate.getAttribute('data-state'), 'available', id);
    await candidate.locator('.identity h3').click();
    assert.deepEqual(await page.evaluate(() => army.units[0].upgrades.map(c => [c.upgradeId, c.slotIndex])),
      [['training-dug-in', target.index]], id);
  }
  // Reproduce a dedicated-only legacy access list, then replace an occupied
  // ordinary slot in a merged group through the same controls the user uses.
  const index = await page.evaluate(() => {
    data.upgrades['training-dug-in'].slotIds = [23, 27];
    data.pkg.upgradeRules['19830'] = {access: [{slot: 'training_exempt'}]};
    const record = BuilderLibrary.create(1, 'Legacy access regression', data, uid, new Date().toISOString());
    record.army.units = [0, 1].map(() => ({unitId: 'rebels-rebel-veterans', instanceId: uid(), upgrades: []}));
    const slots = RulesCore.slotListFor(data.pkg, data.units['rebels-rebel-veterans'], record.army.units[0], data.upgrades, 1);
    const index = slots.findIndex(s => s.key === 'training');
    for (const inst of record.army.units) inst.upgrades = [{upgradeId: 'training-offensive', instanceId: uid(), slotIndex: index}];
    openRoster(record);return index;
  });
  await page.locator(`.compact-slot[data-slot-index="${index}"] .slot-name`).click();
  await page.locator('#apply-all-units').check();
  const candidate = page.locator('#card-grid .candidate[data-id="training-dug-in"]');
  assert.equal(await candidate.getAttribute('data-state'), 'available');
  await candidate.locator('.identity h3').click();
  assert.deepEqual(await page.evaluate(() => army.units.map(i => i.upgrades.map(c => [c.upgradeId, c.slotIndex]))),
    [[['training-dug-in', index]], [['training-dug-in', index]]]);
  assert.equal(await page.locator('#apply-all-units').isChecked(), true);
});
