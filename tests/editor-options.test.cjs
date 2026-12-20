const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
global.window = global;
require("../editor-options.js");
require("../rules-core.js");
const read = (name) =>
  JSON.parse(fs.readFileSync(path.join(__dirname, "../data", name + ".json"), "utf8"));
const defs = read("catalog-definitions"),
  units = read("units"),
  upgrades = read("upgrades");
const pkg = read("slot-rules"),
  fields = read("rule-fields");
const options = EditorOptions.create(defs, units.units, upgrades.cards, pkg, fields);

test('named exclusion keeps a free text name and two explicit scopes', () => {
  const rule = {name:'自定分组',scope:'unit'};
  assert.deepEqual(options.rule(['exclusion','name'],rule,rule.name),[]);
  assert.deepEqual(options.rule(['exclusion','scope'],rule,rule.scope).map(o=>[o.value,o.label]),
    [['unit','同单位卡'],['army','同军表']]);
});

test('editing or clearing display text preserves legacy and multiple OR targets', () => {
  const solo = {kind: 'unit', id: 'rebels-solo'};
  for (const refs of [{}, {parameterRef: solo}, {parameterRefs: [solo, {kind: 'rank', id: 1}]}]) {
    const original = {id: 'entourage', value: 2, action: 'free-action', ...refs};
    const keyword = structuredClone(original);
    for (const text of ['自定义译名', '']) {
      EditorOptions.setKeywordParameter(keyword, text);
      assert.deepEqual(keyword, {...original, parameter: text || null});
    }
  }
});

test('missing target warnings cover both faces, weapons and granted keywords, and allow cancellation', t => {
  const messages = [];
  global.confirm = message => {messages.push(message);return messages.length > 1;};
  t.after(() => {delete global.confirm;});
  const ref = {kind: 'rank', id: 1};
  const card = {keywords: [{id: 'retinue'}, {id: 'entourage', parameterRef: ref}],
    back: {weapons: [{name: {zh: '测试'}, keywords: [{id: 'detachment', parameterRefs: [ref]}]}]}};
  assert.equal(EditorOptions.confirmKeywordTargets(card), true);
  assert.equal(EditorOptions.confirmKeywordTargets(pkg), true);
  assert.equal(messages.length, 0);
  delete card.keywords[1].parameterRef;
  delete card.back.weapons[0].keywords[0].parameterRefs;
  assert.equal(EditorOptions.confirmKeywordTargets(card), false);
  assert.match(messages[0], /正面.*统率/);
  assert.match(messages[0], /背面.*测试.*附属/);
  assert.doesNotMatch(messages[0], /随从/);
  assert.equal(EditorOptions.confirmKeywordTargets(card), true);
  const modifier = {field: 'keywords', op: 'remove', value: {id: 'entourage'}};
  const force = {engineVersion: 2, name: {zh: '测试部队'}, v2: {ruleGroups: [{modifiers: [modifier]}]}};
  EditorOptions.confirmKeywordTargets({battleForces: {1: force}});
  assert.equal(messages.length, 2);
  modifier.op = 'add';
  EditorOptions.confirmKeywordTargets({battleForces: {1: force}});
  assert.match(messages[2], /测试部队.*统率/);
});

test('parameter target dictionaries preserve numeric and local string IDs independently of labels', () => {
  for (const id of [1, 'local:wookiee_trooper']) {
    const target = options.table('keywordTargets').find(t => t.value.kind === 'unitType' && t.value.id === id);
    assert.ok(target);
    const keyword = {id: 'entourage'};
    EditorOptions.setKeywordParameter(keyword, target.text, target.value);
    assert.deepEqual(keyword.parameterRef, {kind: 'unitType', id});
    assert.notEqual(keyword.parameterRef, target.value);
    assert.equal(keyword.parameter, target.text);
  }
  const target = options.table('keywordTargets').find(t => t.value.kind === 'unit' && t.value.id === 'rebels-solo');
  assert.equal(target.text, 'Han Solo');
  assert.ok(target.label.includes('汉'));
});

test('manual non-global parameters preserve upgrade eligibility while keyword identity remains required', () => {
  const data = {defs, pkg,
    units: Object.fromEntries(units.units.map(u => [u.id, u])),
    upgrades: Object.fromEntries(upgrades.cards.map(c => [c.id, c]))};
  data.nameIndex = RulesCore.buildNameIndex(data.upgrades, defs);
  for (const [id, unitId, upgradeId, armyId] of [
    ['transport', 'separatists-persuader', 'crew-door-gunner', 5],
    ['infiltrate', 'empire-iden-versio', 'lying-in-wait', 2],
    ['prepared_position', 'separatists-bx-strike', 'lying-in-wait', 5],
    ['speeder', 'separatists-stap', 'training-strike-and-fade', 5],
  ]) {
    const unit = structuredClone(data.units[unitId]), card = data.upgrades[upgradeId];
    const keyword = unit.keywords.find(k => k.id === id), army = {armyId, mode: 'standard'};
    const before = RulesCore.upgradeEligibility(card, unit, army, data, []);
    assert.equal(before.ok, true, id);
    for (const text of ['自由参数 / 任意中文 2', '']) {
      EditorOptions.setKeywordParameter(keyword, text);
      assert.deepEqual(RulesCore.upgradeEligibility(card, unit, army, data, []), before, id);
    }
    unit.keywords = unit.keywords.filter(k => k.id !== id);
    assert.equal(RulesCore.upgradeEligibility(card, unit, army, data, []).ok, false, id);
  }
});

test("catalog indexes retain local and upstream identity and bilingual searchable names", () => {
  const unit = units.units.find((u) => u.id === "rebels-solo");
  assert.ok(
    options.table("units").some((x) => x.value === unit.id && x.label.includes("Han Solo")),
  );
  assert.ok(
    options
      .table("sourceUnits")
      .some((x) => x.value === String(unit.upstream.id) && x.label.includes("汉")),
  );
  assert.ok(options.table("upgrades").length >= defs.upgrades.length);
});
test("reference enumeration is pure and does not mutate any source catalog", () => {
  const before = JSON.stringify({ defs, units, upgrades, pkg, fields });
  EditorOptions.create(defs, units.units, upgrades.cards, pkg, fields);
  assert.equal(JSON.stringify({ defs, units, upgrades, pkg, fields }), before);
});

test('allowed hosts include new local units without conflating them with unlinked source names', () => {
  const local = {id: 'test-local-mudtroopers', name: {zh: '新建泥地部队', en: 'Imperial Mudtroopers'}, title: {en: '', zh: ''}};
  const index = EditorOptions.create(defs, [...units.units, local], upgrades.cards, pkg, fields);
  const choices = index.rule(['availableIn', 0], [], null);
  const target = choices.find(o => o.value?.kind === 'unit' && o.value.id === local.id);
  assert(target.label.includes('新建泥地部队'));
  const grantChoices = index.rule(['slotGrants', 0, 'holders', 0], [], null);
  assert.deepEqual(grantChoices, choices, 'slot-grant hosts use the same live local unit dictionary');
  const legacy = choices.find(o => o.value === '36899');
  assert(legacy.label.includes('来源编号') && legacy.label.includes('未关联本地单位'));
  assert(!index.condition('unit.upstreamId').some(o => typeof o.value === 'object'));
  const linked = {...local, upstream: {collection: 'units', id: '36899'}};
  const linkedIndex = EditorOptions.create(defs, [...units.units, linked], upgrades.cards, pkg, fields);
  const source = linkedIndex.rule(['availableIn', 0], [], null).find(o => o.value === '36899');
  assert(source.label.includes('新建泥地部队') && source.label.includes('已关联本地单位'));
});

test('local host references match exact IDs and cannot be bypassed by generic printed conditions', () => {
  const data = {defs, pkg: structuredClone(pkg), units: Object.fromEntries(units.units.map(u => [u.id, u])), upgrades: {}};
  const base = data.units['empire-stormtroopers'], local = {...base, id: 'test-local-host', upstream: undefined};
  const card = {id: 'test-local-card', name: {en: 'Test'}, upstream: {id: 'test-package-host'},
    rules: {availableIn: [{kind: 'unit', id: local.id}]},
    restrictions: {condition: {field: 'unit.unitTypeId', op: 'eq', value: base.unitTypeId}}};
  data.pkg.upgradeRules['test-package-host'] = {host: [base.upstream.id]};
  const allowed = host => RulesCore.upgradeEligibility(card, host, {armyId: 2}, data, []).ok;
  assert(allowed(local));
  assert(!allowed({...local, id: 'same-name-other-id'}));
  assert(!allowed(base), 'explicit local targets replace legacy package hosts');
  delete data.pkg.upgradeRules['test-package-host'];
  card.rules.availableIn.push(base.upstream.id);
  assert(allowed(base), 'local and source references are OR alternatives');
  card.rules.availableIn = [base.upstream.id];
  card.restrictions.condition = null;
  assert(!allowed(local), 'same English name does not establish a source linkage');
  assert(allowed(base));
  card.rules.availableIn = [];
  assert(allowed(local), 'an empty host filter does not block all units');
});
test("effect keyword arrays resolve numeric source IDs while conditions use local IDs", () => {
  const atom = { property: "keywords", value: [6] };
  const effect = options.rule(["addProperties", 0, 0, "value", 0], atom.value, 6, [atom]);
  assert.ok(effect.some((x) => x.value === 6));
  assert.ok(effect.every((x) => typeof x.value === "number"));
  assert.ok(options.condition("unit.keywords").some((x) => x.value === "guardian"));
});
test("cost modifiers distinguish options from units and resolve scope separately", () => {
  assert.ok(
    options
      .rule(["modifiedPointsWith", 0, "property"], {}, "options")
      .some((x) => x.value === "options"),
  );
  assert.ok(
    options
      .rule(["modifiedPointsWith", 0, "id"], { property: "options" }, "veterans")
      .some((x) => x.value === "veterans"),
  );
  assert.ok(
    options
      .rule(["modifiedPointsWith", 0, "id"], { property: "units" }, 29928)
      .some((x) => String(x.value) === "29928"),
  );
  assert.ok(
    options
      .rule(["modifiedPointsWith", 0, "in"], { property: "options" }, "33788")
      .some((x) => String(x.value) === "33788"),
  );
});
test("nested references honor namespace, slot, rank and predicate dictionaries", () => {
  assert.ok(
    options
      .rule(["requiredChildren", 0, "id"], { elementPropertyName: "upgrades" }, 23420)
      .some((x) => String(x.value) === "23420"),
  );
  assert.ok(
    options.rule(["quantityLimitedBy", 0, "unit"], {}, 15).some((x) => String(x.value) === "15"),
  );
  assert.ok(
    options.rule(["slotGrants", 0, "ifAbsentAny", 0], [], "crew").some((x) => x.value === "crew"),
  );
  assert.ok(options.rule(["requiresTier", 0], [], 2).some((x) => x.value === 2));
  assert.ok(
    options
      .rule(["slotGrants", 0, "when", "ref"], {}, "trooperUnitType")
      .some((x) => x.value === "trooperUnitType"),
  );
});
test("conflicts offer names and namespace-qualified references without flattening objects", () => {
  const choices = options.rule(["unavailableWithIds", 0], [], "Han Solo");
  assert.ok(choices.some((x) => x.value === "Han Solo"));
  assert.ok(choices.some((x) => x.value?.propertyName === "units" && x.value.id === "15"));
  assert.ok(choices.some((x) => x.value?.propertyName === "upgrades"));
});
test("condition values retain engine types and use combined names only for equality", () => {
  assert.ok(options.condition("unit.unitTypeId").some((x) => x.value === 1));
  assert.ok(options.condition("unit.upstreamId").some((x) => x.value === "15"));
  assert.ok(options.condition("unit.name", "contains").some((x) => x.value === "Han Solo"));
  assert.ok(options.condition("unit.name", "eq").some((x) => x.value === "Han Solo 汉·索罗"));
});
test("nested rule arrays choose values from their owning condition or effect", () => {
  const unitType = { property: "unitType", value: [1, 2] };
  const typeChoices = options.rule(["requiredProperties", 0, 0, "value", 0], unitType.value, null, [
    unitType,
  ]);
  assert.ok(typeChoices.some((x) => x.value === 1));
  assert.ok(typeChoices.some((x) => x.value === "local:wookiee_trooper"));
  assert.ok(typeChoices.every((x) => ["number", "string"].includes(typeof x.value)));
  const when = { field: "unit.id", op: "in", value: ["rebels-solo"] };
  assert.ok(
    options
      .rule(["slotGrants", 0, "when", "value", 0], when.value, null, [when])
      .some((x) => x.value === "rebels-solo"),
  );
});
test("one preload shares requests and keeps editor-only indexes out of exported definitions", async () => {
  const oldFetch = global.fetch,
    calls = [];
  const files = {
    "catalog-definitions": defs,
    units,
    upgrades,
    "slot-rules": pkg,
    "rule-fields": fields,
  };
  global.fetch = async (url) => {
    calls.push(url);
    return {
      ok: true,
      json: async () => structuredClone(files[url.split("/").at(-1).replace(".json", "")]),
    };
  };
  try {
    const first = EditorOptions.load(true),
      second = EditorOptions.load();
    assert.equal(first, second);
    const loaded = await first;
    assert.equal(calls.length, 5);
    assert.ok(loaded.defs.editorOptions);
    assert.ok(!JSON.stringify(loaded.defs).includes("editorOptions"));
    await EditorOptions.load(true);
    assert.equal(calls.length, 10);
  } finally {
    global.fetch = oldFetch;
  }
});
test("failed preload can be retried and never resolves an incomplete registry", async () => {
  const oldFetch = global.fetch;
  global.fetch = async () => ({ ok: false, status: 503 });
  try {
    await assert.rejects(EditorOptions.load(true), /503/);
  } finally {
    global.fetch = oldFetch;
  }
});
