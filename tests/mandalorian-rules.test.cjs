const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {spawnSync}=require('node:child_process');
global.window=global;
require('../dice-enums.js');require('../upgrade-faces.js');require('../rules-core.js');
require('../battleforce-v2.js');require('../battleforce-runtime.js');
require('../builder-model.js');require('../builder-library.js');require('../builder-transfer.js');
const root=path.resolve(__dirname,'..'),read=n=>JSON.parse(fs.readFileSync(path.join(root,'data',n+'.json'),'utf8'));
const data={units:Object.fromEntries(read('units').units.map(u=>[u.id,u])),upgrades:Object.fromEntries(read('upgrades').cards.map(c=>[c.id,c])),
  pkg:read('slot-rules'),defs:read('catalog-definitions'),ttsNames:read('tts-names'),deckData:read('battle-deck')};
const original=JSON.stringify([data.units,data.upgrades]);RulesCore.prepareData(data);data.nameIndex=RulesCore.buildNameIndex(data.upgrades,data.defs);
let serial=0;const uid=()=>String(++serial);
const army=(armyId=26,options=[])=>({armyId,options,mode:'standard',pointsLimit:1000,units:[],commandIds:[],slotLayoutVersion:UpgradeFaces.slotLayoutVersion});
const warrior='mercenary-creedless-mandalorian-warriors-corps',leader='mercenary-creedless-mandalorian-leader',initiate='mercenary-creedless-mandalorian-initiates';
function add(a,id){const result=BuilderModel.addUnit(a,data,id,uid);assert(result.ok,result.reason);return result.draft;}
function equip(a,index,id){const d=RulesCore.resolveArmyData(a,data),inst=a.units[index],card=d.upgrades[id];
  const u=RulesCore.unitFor(inst,a,d),slots=RulesCore.slotListFor(d.pkg,u,inst,d.upgrades,a.armyId);
  const slotIndex=slots.findIndex((s,i)=>RulesCore.accessKeys(card,d.pkg,{}).includes(s.key)&&
    (s.key==='helmet'||!inst.upgrades.some(c=>c.slotIndex===i)));
  assert(slotIndex>=0,'missing slot for '+id);return BuilderModel.equip(a,data,{unitInstanceId:inst.instanceId,slotIndex,slotKey:slots[slotIndex].key},id,false,uid);}
const codes=a=>RulesCore.validateArmy(a,data).issues.map(i=>i.code);
const parity=[];
const choose=(a,ids)=>BattleForceV2.choose(a,data.pkg.battleForces[a.armyId],'custom-clan','clan-rules',ids);

test('v2 derives active variants without mutating the source catalog',()=>{
  const selected=army(26,['gunsForHire','toolsOfTrade']);
  const resolved=RulesCore.resolveArmyData(selected,data);
  assert.equal(RulesCore.resolveArmyData(selected,data),resolved);
  assert.equal(Object.values(resolved.units).filter(u=>u.runtimeVariant).length,3);
  assert.equal(Object.values(resolved.upgrades).filter(c=>c.runtimeVariant).length,3);
  assert.equal(JSON.stringify([data.units,data.upgrades]),original);
});
test('each clan includes its own units and generic Mandalorians, custom excludes other clans',()=>{
  assert.deepEqual(BuilderLibrary.battleforces(8,data).map(force=>force.id),[22,23,24,25,26]);
  for(const id of [8,22,23,24,25,26]) {
    const d=RulesCore.resolveArmyData(army(id),data);
    assert.equal(d.pkg._v2.armyId,id);
    assert.equal(RulesCore.armyRank(d.units[warrior],id,d.pkg,d.defs,d.units),2);
    const expected=id===8||id===23?1:null;
    assert.equal(RulesCore.armyRank(d.units['mercenary-clan-kryze-bo-katan-kryze'],id,d.pkg,d.defs,d.units),expected);
    assert.equal(RulesCore.armyRank(d.units['empire-tx-225'],id,d.pkg,d.defs,d.units),null);
  }
});
test('automatic helmet uses actual equipment; ambiguous Watch helmets remain a choice',()=>{
  for(const [id,helmet] of [[22,'children-of-the-watch'],[23,'clan-kryze'],[24,'clan-wren'],[25,'clan-saxon']]) {
    const a=add(army(id),warrior);assert.deepEqual(a.units[0].upgrades.filter(c=>data.upgrades[c.upgradeId].slotIds.includes(25)).map(c=>c.upgradeId),[helmet]);parity.push(a);
  }
  for(const [id,host] of [[22,leader],[26,warrior]])
    assert(!add(army(id),host).units[0].upgrades.some(c=>data.upgrades[c.upgradeId].slotIds.includes(25)));
});
test('clan is the first data slot and native rosters migrate old equipment indices once',()=>{
  const clanUnits=Object.values(data.units).filter(u=>u.upgradeSlots.some(s=>(s?.id??s)===25));
  assert(clanUnits.length>0);
  for(const unit of clanUnits) {
    assert.equal(unit.upgradeSlots[0]?.id??unit.upgradeSlots[0],25,unit.id);
  }
  const old={...army(8),slotLayoutVersion:1,units:[{unitId:warrior,instanceId:'legacy-warrior',upgrades:[
    {upgradeId:'clan-kryze',slotIndex:6,instanceId:'clan'},
    {upgradeId:'gear-scopes',slotIndex:3,instanceId:'gear'},
  ]}]};
  const empty=UpgradeFaces.normalizeArmy({...old,units:[]},data);
  assert.equal(empty.slotLayoutVersion,2);
  const expected=structuredClone(old);
  expected.slotLayoutVersion=2;
  expected.units[0].upgrades[0].slotIndex=0;
  expected.units[0].upgrades[1].slotIndex=4;
  assert.deepEqual(UpgradeFaces.normalizeArmy(structuredClone(old),data),expected);
  assert.deepEqual(UpgradeFaces.normalizeArmy(structuredClone(expected),data),expected);
  assert.deepEqual(BuilderTransfer.readNative(old,data,uid,'2026-12-02').record.army.units,expected.units);
  assert(!codes(old).includes('slot_mismatch'));
  parity.push(old,expected);
});
test('affiliation errors are non-blocking, identify the unit and rank, and clear with an effective matching leader',()=>{
  let a=add(army(23),warrior);
  const issue=RulesCore.validateArmy(a,data).issues.find(i=>i.code==='battle_force_affiliation');assert.equal(issue.status,'warning');assert.equal(issue.rank,2);assert.equal(issue.instanceId,a.units[0].instanceId);
  a=add(a,leader);assert(!codes(a).includes('battle_force_affiliation'));parity.push(a);
  const selected=a.units[1].upgrades[0];BuilderModel.removeUpgrade(a,data,a.units[1].instanceId,selected.instanceId);
  assert(codes(a).includes('battle_force_affiliation'));parity.push(a);
});
test('standard helmets can be mixed in either selection order',()=>{
  for(const order of [[0,1],[1,0]]) {
    let a=add(add(army(8),leader),warrior);
    const choices=['clan-kryze','clan-wren'];
    for(const i of order){const result=equip(a,i,choices[i]);assert(result.ok,result.reason);a=result.draft;}
    const warning=RulesCore.validateArmy(a,data).issues.filter(i=>i.code==='battle_force_affiliation');
    assert.deepEqual(warning.map(i=>[i.status,i.instanceId]),[['warning',a.units[1].instanceId]]);
    const same=equip(a,1,'clan-kryze');assert(same.ok,same.reason);assert(!codes(same.draft).includes('battle_force_affiliation'));
    parity.push(a,same.draft);
  }
});
test('two Initiates normally, more allowed for Watch within corps quota',()=>{
  let a=add(add(army(26),initiate),initiate);assert(!BuilderModel.addUnit(a,data,initiate,uid).ok);
  const excess=structuredClone(a);excess.units.push({...structuredClone(a.units[0]),instanceId:uid()});assert(codes(excess).includes('battle_force_unit_max'));parity.push(excess);
  let b=add(add(add(army(22),initiate),initiate),initiate);assert.equal(b.units.length,3);parity.push(a,b);
});
test('discounts apply per eligible host and cannot leak to a different faction',()=>{
  let a=add(army(26,['veterans','rapidDeployment']),warrior);
  assert(a.units[0].upgrades.some(c=>c.upgradeId==='galaar-15-carbines'),'the only available free armament is now automatically equipped');
  assert.equal(RulesCore.upgradePoints(data.upgrades['galaar-15-carbines'],data.units[warrior],a,data),0);
  assert.equal(RulesCore.validateArmy(a,data).basePoints-RulesCore.validateArmy(a,data).effectivePoints,5);parity.push(a);
  let b=add(army(22),initiate);const personnel=equip(b,0,'the-armorer');assert(personnel.ok,personnel.reason);b=personnel.draft;
  assert.equal(RulesCore.validateArmy(b,data).basePoints-RulesCore.validateArmy(b,data).effectivePoints,5);parity.push(b);
  assert.equal(RulesCore.upgradePoints(data.upgrades['the-armorer'],data.units[warrior],b,data),data.upgrades['the-armorer'].points);
  assert.equal(RulesCore.upgradePoints(data.upgrades['galaar-15-carbines'],data.units[warrior],{...a,armyId:1},data),5);
  assert(!equip(add(army(22),initiate),0,'bo-katan-kryze').ok,'Kryze personnel require a Kryze host');
  for(const clan of [24,25]) {const tristan=equip(add(army(clan),initiate),0,'tristan-wren-clan');assert(tristan.ok,tristan.reason);parity.push(tristan.draft);}
});
test('Tools free copies use real slots and allow ordinary Mandalorian troops',()=>{
  for(const id of ['flame-projector','mandalorian-rockets-clan','whipcord-launcher']) {
    const special='mc-tools-'+id;let a=add(army(26,['toolsOfTrade','rapidDeployment']),warrior);
    const result=equip(a,0,special);assert(result.ok,result.reason);a=result.draft;
    assert.equal(RulesCore.validateArmy(a,data).effectivePoints,data.units[warrior].points);parity.push(a);
    a=add(a,warrior);assert(!equip(a,1,special).ok,'free copy unique across army');
    const paid=equip(a,1,id);if(id!=='whipcord-launcher'){assert(paid.ok,paid.reason);parity.push(paid.draft);}
    const retained=a.units[0].upgrades.filter(c=>c.upgradeId!==special);
    const changed=BattleForceRuntime.reconfigure(a,choose(a,['rapid-deployment']),data);
    assert.equal(changed.removed.length,1);assert.deepEqual(changed.draft.units[0].upgrades,retained);
  }
});
test('free and paid versions cannot repeat on one host, and free slots are not invented',()=>{
  let a=add(army(26,['toolsOfTrade','veterans']),warrior),r=equip(a,0,'mc-tools-flame-projector');assert(r.ok,r.reason);a=r.draft;
  const duplicate=structuredClone(a);duplicate.units[0].upgrades.push({upgradeId:'flame-projector',instanceId:uid(),slotIndex:99});assert(codes(duplicate).includes('local_duplicate_name'));
  const d=RulesCore.resolveArmyData(a,data);
  const empty=structuredClone(d.units[warrior]);empty.upgradeSlots=[];
  assert(!RulesCore.slotListFor(d.pkg,empty,{upgrades:[]},d.upgrades,26).some(s=>s.key==='gear'));
  assert(!RulesCore.upgradeEligibility(d.upgrades['mc-tools-whipcord-launcher'],d.units['rebels-rebel-troopers'],a,d).ok);
});
test('Guns for Hire has exactly three source-linked vehicles, one total, with added rules',()=>{
  let a=army(26,['gunsForHire','veterans']);const candidates=Object.values(RulesCore.resolveArmyData(a,data).units).filter(u=>u.runtimeVariant?.kind==='unit');assert.equal(candidates.length,3);
  for(const u of candidates) {assert.deepEqual(u.affiliationIds,['1084']);assert(u.keywords.some(k=>k.id==='coordinate'));assert(u.keywords.some(k=>k.id==='independent'));}
  a=add(a,candidates[0].id);assert(!BuilderModel.addUnit(a,data,candidates[1].id,uid).ok);assert(!BuilderModel.duplicate(a,data,a.units[0].instanceId,uid).ok);parity.push(a);
  assert.equal(BattleForceRuntime.reconfigure(a,choose(a,['veterans']),data).draft.units.length,0);
});
test('old native options migrate to the five-choose-two group and retain variant IDs',()=>{
  const a=add(army(26,['gunsForHire','toolsOfTrade']),'mc-hired-empire-tx-225');
  const imported=BuilderTransfer.readNative(a,data,uid,'2026-12-02').record.army;
  assert.deepEqual(imported.options,[]);
  assert.deepEqual(imported.battleForceSelection.groups['clan-rules'],['tools-of-the-trade','guns-for-hire']);
  assert.equal(imported.units[0].unitId,a.units[0].unitId);
  assert.deepEqual(RulesCore.validateArmy(imported,data),RulesCore.validateArmy(a,data));
  assert.throws(()=>choose(a,['veterans','guns-for-hire','tools-of-the-trade']),/2/);
  parity.push(a,imported);
});
test('empty-faction TTS resolves every clan and exports canonical battle force names',()=>{
  for(const id of [22,23,24,25,26]) {
    const name=data.ttsNames.battleForces[id].name;
    const imported=BuilderTransfer.importTTS({armyFaction:'',battleForce:name,units:[],commandCards:[]},data,uid,'2026-11-17');
    assert.equal(imported.record.army.armyId,id);assert.equal(imported.issues.length,0);
    const exported=BuilderTransfer.exportTTS(imported.record,data);assert.equal(exported.json.armyFaction,'');assert.equal(exported.json.battleForce,name);
  }
});
test('base-faction calculations are unchanged when the optional module is detached',()=>{
  for(const id of [1,2,4,5,9,7,12,17]) {
    const a=army(id),plugins=global.ArmyRuleExtensions;const enabled=RulesCore.validateArmy(a,data);
    global.ArmyRuleExtensions=[];try{assert.deepEqual(RulesCore.validateArmy(a,data),enabled);}finally{global.ArmyRuleExtensions=plugins;}
  }
});
test('JS and Python agree on clan costs, ranks, availability and validation failures',()=>{
  const script=`import json,sys,rules\na=json.load(sys.stdin)\nprint(json.dumps([rules.validate_army(x) for x in a],ensure_ascii=False))`;
  const result=spawnSync('python',['-X','utf8','-c',script],{cwd:root,input:JSON.stringify(parity),encoding:'utf8'});
  assert.equal(result.status,0,result.stderr);const py=JSON.parse(result.stdout);
  parity.forEach((a,i)=>assert.deepEqual(JSON.parse(JSON.stringify(RulesCore.validateArmy(a,data))),py[i],'army '+i));
});
