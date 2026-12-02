"""Semantic list-building rule engine (upstream-free).

Pure functions only: no network, no DOM, no file writes. All machine rules are
read from our own data files (data/upgrades.json, data/units.json,
data/slot-rules.json, data/catalog-definitions.json). The upstream legion.json
snapshot is a development-time source only and is not loaded at runtime.
"""
from __future__ import annotations

import json
import copy
from unit_identity import resolve_id
from upgrade_schema import normalize_army_faces
import re
import sys
import command_requirements
from pathlib import Path

# Optional faction extensions can be detached without changing base calculations.
try:
    import mandalorian_rules
    ARMY_RULE_EXTENSIONS = [mandalorian_rules]
except ModuleNotFoundError as error:
    if error.name != 'mandalorian_rules':
        raise
    ARMY_RULE_EXTENSIONS = []

def extensions(army_id, package):
    return [e for e in ARMY_RULE_EXTENSIONS if e.applies(army_id, package)]

def prepare_data(data):
    for extension in ARMY_RULE_EXTENSIONS:
        extension.prepare_data(data)
    return data

def runtime_available(card,army,package):
    return all(e.available(card,army,package) for e in ARMY_RULE_EXTENSIONS)

def upgrade_points(card,unit,army,data):
    points=card.get('points') or 0
    unit_ids={str(data['units'].get(i['unitId'],{}).get('upstream',{}).get('id')) for i in army.get('units',[])}
    for modifier in card.get('rules',{}).get('modifiedPointsWith',[]):
        if any(e.owns_point_modifier(modifier) for e in ARMY_RULE_EXTENSIONS):
            continue
        if (modifier.get('property')=='units' and str(modifier.get('id')) in unit_ids) or (modifier.get('property')=='options' and str(modifier.get('id')) in list(map(str,army.get('options',[]))) and str(modifier.get('in')) in unit_ids):
            points+=modifier.get('modifier') or 0
    for e in extensions(army['armyId'],data['pkg']):
        points+=e.adjustment(card,unit,army,data['pkg'])
    return max(0,points)

from dice_enums import (
    AttackDieColor,
    AttackDieFace,
    DefenseDieColor,
    DefenseDieFace,
    DICE as DICE_ENUMS,
)

ROOT = Path(__file__).resolve().parent

_UNKNOWN = object()


def _read(name: str):
    return json.loads((ROOT / name).read_bytes())


def load_package():
    return _read("data/slot-rules.json")


def load_cards():
    units = {u["id"]: u for u in _read("data/units.json")["units"]}
    upgrades = {c["id"]: c for c in _read("data/upgrades.json")["cards"]}
    definitions = _read("data/catalog-definitions.json")
    return units, upgrades, definitions


def _resolve(ctx: dict, field: str):
    node = ctx
    for part in str(field).split("."):
        if not isinstance(node, dict) or part not in node:
            return _UNKNOWN
        node = node[part]
    return node


def evaluate(cond, ctx: dict, predicates: dict | None = None):
    """Three-valued condition evaluation (True / False / None)."""
    if not isinstance(cond, dict):
        return None
    if "ref" in cond:
        if predicates and cond.get("ref") in predicates:
            return evaluate(predicates[cond["ref"]], ctx, predicates)
        return None
    if "all" in cond:
        out = True
        for c in cond["all"]:
            r = evaluate(c, ctx, predicates)
            if r is False:
                return False
            if r is None:
                out = None
        return out
    if "any" in cond:
        out = False
        for c in cond["any"]:
            r = evaluate(c, ctx, predicates)
            if r is True:
                return True
            if r is None:
                out = None
        return out
    if "not" in cond:
        r = evaluate(cond["not"], ctx, predicates)
        return None if r is None else not r
    if "field" in cond:
        actual = _resolve(ctx, cond["field"])
        if actual is _UNKNOWN:
            return None
        op = cond.get("op", "eq")
        value = cond.get("value")
        try:
            if op == "eq":
                return actual == value
            if op == "in":
                return actual in value
            if op == "contains":
                if isinstance(actual, list):
                    return any(str(x) == str(value) for x in actual)
                if isinstance(actual, str):
                    return str(value).lower() in actual.lower()
                return None
            if op == "gte":
                return actual >= value
            if op == "lte":
                return actual <= value
        except (TypeError, ValueError):
            return None
        return None
    return None


def slot_registry(package):
    by_id = {}
    by_source = {}
    for s in package.get("slots", []):
        by_id[s["id"]] = s
        by_source[str(s.get("sourceId"))] = s
    return by_id, by_source


def slot_key(package, source_id):
    _, by_source = slot_registry(package)
    slot = by_source.get(str(source_id))
    return slot["id"] if slot else f"unknown_source_slot_{source_id}"


def access_keys(card, package, upgrade_rule=None):
    keys = ([a['slot'] for a in upgrade_rule['access'] if a.get('slot')]
            if upgrade_rule and 'access' in upgrade_rule else
            [slot_key(package, sid) for sid in card.get('slotIds') or []])
    grants = [g for g in (card.get('rules') or {}).get('slotGrants') or []
              if isinstance(g, dict) and g.get('trigger') == 'unitQualifies' and g.get('slot')]
    if grants:
        by_id, _ = slot_registry(package)
        # Missing-slot exceptions also admit the card to the named ordinary
        # categories; legacy access lists must not hide those candidates.
        for grant in grants:
            keys.extend(k for k in grant.get('ifAbsentAny') or [] if by_id.get(k, {}).get('kind') == 'category')
        keys.append('special:' + card['id'])
    return list(dict.fromkeys(keys))


def has_equip(unit, package):
    children = package.get('unitRules', {}).get(str(unit.get('upstream', {}).get('id', '')), {}).get('requiredChildren')
    if children is None:
        children = (unit.get('rules') or {}).get('requiredChildren', [])
    return bool(unit.get('equipUpgradeIds') or unit.get('equipSlotIds') or
                any(k.get('id') == 'equip' for k in unit.get('keywords', []) if isinstance(k, dict)) or
                any(c.get('elementPropertyName') == 'upgrades' for c in children or []))


def _unit_context(unit, package):
    return {
        "unit": {
            "id": unit.get("id"),
            "upstreamId": str(unit.get("upstream", {}).get("id", "")),
            "unitTypeId": unit.get("unitTypeId"),
            "unitCategoryId": unit.get("unitCategoryId"),
            "unitSubtypeId": unit.get("unitSubtypeId"),
            "nameIdentityId": unit.get("nameIdentityId"),
            "defenseDie": (unit.get("stats") or {}).get("defenseDie"),
            "factionId": unit.get("factionId"),
            "rankId": unit.get("rankId"),
            "affiliationIds": [str(a) for a in (unit.get("affiliationIds") or [])],
            "keywords": [k.get("id") for k in unit.get("keywords", []) if isinstance(k, dict)],
            "hasEquip": has_equip(unit, package),
            "title": (((unit.get("title") or {}).get("en") or "") + " " + ((unit.get("title") or {}).get("zh") or "")).strip(),
            "titleEn": (unit.get("title") or {}).get("en") or "",
            "titleZh": (unit.get("title") or {}).get("zh") or "",
            "name": (((unit.get("name") or {}).get("en") or "") + " " + ((unit.get("name") or {}).get("zh") or "")).strip(),
            "nameEn": (unit.get("name") or {}).get("en") or "",
            "nameZh": (unit.get("name") or {}).get("zh") or "",
        }
    }


def slot_grants_for(package, unit, inst, upgrades):
    """All slot grants that apply to this instance.

    Card-level rules.slotGrants entries carry a trigger:
      * equipped      -> applies while the card is carried
      * unitQualifies -> applies when the unit meets the grant condition
    """
    ctx = _unit_context(unit, package)
    predicates = package.get("predicates") or {}
    equipped_grants = []
    for sel in (inst.get("upgrades") if inst else []) or []:
        card = upgrades.get(sel.get("upgradeId"))
        if not card:
            continue
        for grant in (card.get("rules") or {}).get("slotGrants") or []:
            if not isinstance(grant, dict) or grant.get("trigger") != "equipped" or not grant.get("slot"):
                continue
            if grant.get("when") is not None and evaluate(grant["when"], ctx, predicates) is not True:
                continue
            equipped_grants.append({"key": grant["slot"], "addedBy": card.get("id")})
    qualify_grants = []
    uid = str(unit.get("upstream", {}).get("id", ""))
    for card_id in sorted(upgrades):
        for grant in (upgrades[card_id].get("rules") or {}).get("slotGrants") or []:
            if not isinstance(grant, dict) or grant.get("trigger") != "unitQualifies" or not grant.get("slot"):
                continue
            if grant.get("condition") is not None:
                ok = evaluate(grant["condition"], ctx, predicates) is True
            else:
                ok = any(ref.get('id') == unit.get('id')
                         if isinstance(ref, dict) and ref.get('kind') == 'unit'
                         else isinstance(ref, (int, str)) and str(ref) == uid
                         for ref in grant.get('holders') or [])
            if ok:
                qualify_grants.append({"key": grant["slot"], "ifAbsentAny": grant.get("ifAbsentAny"), "upgradeId": card_id})
    return equipped_grants, qualify_grants


def dedicated_slot_keys(package, unit, upgrades=None):
    if upgrades is None:
        upgrades = {c["id"]: c for c in _read("data/upgrades.json")["cards"]}
    return slot_grants_for(package, unit, None, upgrades)[1]


def matches_target(unit, target):
    import re as _re
    if not target:
        return True
    norm = lambda v: _re.sub(r"[^a-z0-9]", "", str(v or "").lower())
    name = norm((unit.get("name") or {}).get("en"))
    names = target.get("unitNames")
    if names is not None and name not in [norm(n) for n in names]:
        return False
    types = target.get("unitTypes")
    if types is not None and unit.get("unitTypeId") not in types:
        return False
    kws = target.get("keywords")
    if kws is not None and not any((k or {}).get("id") in kws for k in unit.get("keywords") or []):
        return False
    return True


def army_overrides_for(package, army_id):
    return ((package or {}).get("armyOverrides") or {}).get(str(army_id))


def effective_keywords(unit, equipped, definitions, package, army_id):
    eff = apply_property_effects(unit, equipped, definitions)
    keywords = [(k or {}).get("id") for k in eff.get("keywords") or []]
    ov = army_overrides_for(package, army_id) or {}
    for rule in ov.get("keywords") or []:
        if isinstance(rule, dict) and rule.get("op") == "remove" and rule.get("keyword") and matches_target(unit, rule.get("target")):
            keywords = [k for k in keywords if k != rule["keyword"]]
    return keywords


def unit_cap_for(unit, package, army_id):
    for ext in extensions(army_id,package):
        cap=ext.cap(unit,army_id,package)
        if cap is not NotImplemented:
            return cap
    ov = army_overrides_for(package, army_id) or {}
    for cap in ov.get("unitCaps") or []:
        if isinstance(cap, dict) and cap.get("unitName") is not None and matches_target(unit, {"unitNames": [cap["unitName"]]}):
            return int(cap["max"])
    own = (unit.get("rules") or {}).get("limit")
    return own if isinstance(own, int) else None


def flexible_response_count(unit):
    value = next((k.get("value") for k in unit.get("keywords") or []
                  if isinstance(k, dict) and k.get("id") == "flexible_response"), None)
    return value if type(value) is int and 0 <= value <= 9007199254740991 else None


def equip_slot_keys(unit, package):
    """Explicit slot targets override legacy text, including an empty list."""
    if isinstance(unit.get('equipSlotIds'), list):
        return list(dict.fromkeys(unit['equipSlotIds']))
    import re
    slots = package.get('slots') or []
    keys = []
    def add(slot):
        if slot and slot['id'] not in keys:keys.append(slot['id'])
    def norm(value):return re.sub(r'[\s_-]+', '', str(value or '').strip().lower())
    for kw in unit.get('keywords') or []:
        if kw.get('id') != 'equip':continue
        for ref in kw.get('parameterRefs') or ([kw['parameterRef']] if kw.get('parameterRef') else []):
            if ref.get('kind') == 'slot':
                add(next((s for s in slots if s['id'] == ref.get('id') or s['sourceId'] == ref.get('id')), None))
        text = re.sub(r'^\s*equip\s*[:：]\s*', '', str(kw.get('parameter') or ''), flags=re.I)
        for part in re.split(r'[,，、;/；]+', text):
            add(next((s for s in slots if any(n and norm(n) == norm(part)
                for n in (s['id'], s.get('name', {}).get('en'), s.get('name', {}).get('zh'), *(s.get('aliases') or [])))), None))
        for raw in unit.get('upgradeSlots') or []:
            if isinstance(raw, dict) and raw.get('required'):
                add(next((s for s in slots if s['sourceId'] == raw.get('id')), None))
    return keys


def slot_list_for(package, unit, inst, upgrades, army_id=None, legacy_shared=False):
    out = []
    by_id, _ = slot_registry(package)
    count = flexible_response_count(unit)
    for sid in unit.get("upgradeSlots") or []:
        raw = sid.get("id") if isinstance(sid, dict) else sid
        key = slot_key(package, raw)
        if by_id.get(key, {}).get("kind") == "dedicated":
            continue  # derive per-card slots from current qualifying rules
        out.append({"key": key, "required": bool(sid.get("required")) if isinstance(sid, dict) else False})
    # Reserve the minimum before grants, preserving printed slots and indices.
    # Subsequent slot modifiers still apply normally.
    if count is not None:
        heavy = sum(s['key'] == 'heavy_weapon' for s in out)
        out.extend({"key": "heavy_weapon", "required": False}
                   for _ in range(count - heavy))
    equipped_grants, qualify_grants = slot_grants_for(package, unit, inst, upgrades)
    out.extend(equipped_grants)
    for g in qualify_grants if legacy_shared else []:
        if any(r["key"] == g["key"] for r in out):
            continue
        if g.get("ifAbsentAny") and any(r["key"] in g["ifAbsentAny"] for r in out):
            continue
        out.append({"key": g["key"], "required": False, "virtual": True})
    ov = army_overrides_for(package, army_id) or {}
    slot_rules = ov.get("slots") or []
    for r in slot_rules:
        if isinstance(r, dict) and r.get("op") == "deny" and r.get("slot") and matches_target(unit, r.get("target")):
            out = [x for x in out if x["key"] != r["slot"]]
    for r in slot_rules:
        if isinstance(r, dict) and r.get("op") == "add" and r.get("slot") and matches_target(unit, r.get("target")) and not any(x["key"] == r["slot"] for x in out):
            out.append({"key": r["slot"], "addedBy": "override"})
    for g in [] if legacy_shared else qualify_grants:
        card = upgrades[g['upgradeId']]
        key = 'special:' + card['id']
        if any(r['key'] == key for r in out):continue
        rule = (package.get('upgradeRules') or {}).get(str((card.get('upstream') or {}).get('id')))
        normal = [k for k in access_keys(card, package, rule) if k in by_id and by_id[k]['kind'] != 'dedicated']
        if any(not r.get('virtual') and r['key'] in normal + (g.get('ifAbsentAny') or []) for r in out):continue
        cond = (card.get('restrictions') or {}).get('condition')
        if card.get('deprecated') or (cond is not None and evaluate(cond, _unit_context(unit, package), package.get('predicates') or {}) is False):continue
        cr = card.get('rules') or {}
        if army_id is not None and cr.get('factions') is not None and int(army_id) not in [int(f) for f in cr['factions']]:continue
        if army_id is not None and cr.get('requiresTier'):
            rank = army_rank(unit, army_id, package, {}, {})
            if rank is not None and rank not in [int(r) for r in cr['requiresTier']]:continue
        if any(r.get('op') == 'deny' and r.get('slot') in [key, g['key'], *normal] and matches_target(unit, r.get('target')) for r in slot_rules):continue
        out.append({'key': key, 'required': False, 'virtual': True, 'upgradeId': card['id']})
    if count is not None:
        # Any X occupied heavy slots satisfy the minimum, including granted slots.
        occupied = set()
        for choice in (inst or {}).get('upgrades') or []:
            card = upgrades.get(choice.get('upgradeId'))
            if card and 'heavy_weapon' in access_keys(card, package,
                    (package.get('upgradeRules') or {}).get(str((card.get('upstream') or {}).get('id')))):
                occupied.add(choice.get('slotIndex'))
        heavy = [(i, s) for i, s in enumerate(out) if s['key'] == 'heavy_weapon']
        heavy.sort(key=lambda row: (row[0] not in occupied, not row[1].get('required')))
        for _, slot in heavy[:count]:
            if not slot.get('required'):
                slot.update(required=True, requiredBy='flexible_response')
    for key in equip_slot_keys(unit, package):
        matches = [(i,s) for i,s in enumerate(out) if s['key'] == key]
        def occupied(index):
            for choice in inst.get('upgrades') or []:
                card = upgrades.get(choice.get('upgradeId'))
                if choice.get('slotIndex') == index and card and key in access_keys(card, package,
                        (package.get('upgradeRules') or {}).get(str((card.get('upstream') or {}).get('id')))):
                    return True
            return False
        target = next((s for i,s in matches if occupied(i)), None)
        if target is None:target = next((s for _,s in matches if s.get('required')), matches[0][1] if matches else None)
        if target is not None:
            target['equipRequired'] = True
            if not target.get('required'):target.update(required=True, requiredBy='equip')
    return out


def unit_divisions(unit):
    return [str(d) for d in (unit.get("divisions") or [])]


def upstream_hosts(upgrade_rule, card):
    local = (card.get("rules") or {}).get("availableIn")
    if local and any(isinstance(h, dict) and h.get('kind') == 'unit' for h in local):
        return local
    if upgrade_rule and upgrade_rule.get("host"):
        return upgrade_rule["host"]
    if local:
        return local
    return None


def _normalize_key(value):
    import re
    return re.sub(r"[^a-z0-9]", "", str(value).lower())


def build_name_index(upgrades, definitions):
    idx = {}

    def add(key, uid):
        if key is None or key == "":
            return
        k = _normalize_key(key)
        if not k:
            return
        idx.setdefault(k, set()).add(str(uid))

    for card in (upgrades or {}).values():
        uid = str((card.get("upstream") or {}).get("id", ""))
        if not uid:
            continue
        add(card.get("id"), uid)
        add((card.get("name") or {}).get("en", ""), uid)
    for u in (definitions or {}).get("upgrades", []) or []:
        add(u.get("id"), u.get("name", {}).get("en") if isinstance(u.get("name"), dict) else None)
        add((u.get("name") or {}).get("en", ""), u.get("id"))
    return idx


def unavailable_sets(card, idx, definitions):
    up = set()
    fac = set()
    own = str((card.get("upstream") or {}).get("id", ""))
    own_aliases = {_normalize_key(card.get("id")), _normalize_key((card.get("name") or {}).get("en", ""))}
    du = next((x for x in (definitions or {}).get("upgrades", []) or [] if str(x.get("id")) == own), None)
    if du and du.get("name"):
        own_aliases.add(_normalize_key(du["name"].get("en")))
    for item in ((card.get("rules") or {}).get("unavailableWithIds") or []):
        if isinstance(item, dict):
            if item.get("propertyName") == "upgrades":
                up.add(str(item["id"]))
            elif item.get("propertyName") == "factions":
                fac.add(int(item["id"]))
        elif isinstance(item, str):
            k = _normalize_key(item)
            if k in own_aliases:
                continue  # self-name: already enforced via unique-by-name
            for uid in (idx or {}).get(k, set()):
                if uid != own:
                    up.add(uid)
    return {"up": up, "fac": fac}


def _norm_rp(rp):
    if not rp:
        return None
    if isinstance(rp, list) and rp and isinstance(rp[0], list):
        return rp
    return [rp]


def _required_properties_ok(unit, rp, definitions):
    groups = _norm_rp(rp)
    if groups is None:
        return True
    kw_map = {}
    for k in definitions.get("keywords", []):
        for uid in k.get("upstreamIds") or []:
            kw_map[str(uid)] = k["id"]
    ut_map = {1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7, 8: "local:wookiee_trooper", 9: 9}
    unit_kw = {k.get("id") for k in unit.get("keywords", []) if isinstance(k, dict)}
    affiliation = {str(a) for a in unit.get("affiliationIds") or []}
    for group in groups:
        ok = True
        for atom in group:
            if not isinstance(atom, dict):
                continue
            prop = atom.get("property")
            v = atom.get("value")
            vlist = v if isinstance(v, list) else [v]
            if prop == "faction":
                if unit.get("factionId") not in vlist:
                    ok = False
            elif prop == "unitType":
                local = [ut_map.get(x, x) for x in vlist]
                if unit.get("unitTypeId") not in local:
                    ok = False
            elif prop == "affiliation":
                if not any(str(x) in affiliation for x in vlist):
                    ok = False
            elif prop == "keywords":
                local = [kw_map.get(str(x)) for x in vlist if kw_map.get(str(x))]
                if not any(k in unit_kw for k in local):
                    ok = False
        if ok:
            return True
    return False


def normalize_name(value):
    return re.sub(r"[^a-z0-9]", "", str(value or "").lower())


def keyword_targets(kw, units):
    """Explicit OR references override the display text; legacy refs still load."""
    if isinstance(kw.get("parameterRefs"), list):
        return [(r.get("kind"), r.get("id")) for r in kw["parameterRefs"]]
    ref = kw.get("parameterRef")
    if isinstance(ref, dict) and ref.get("id") not in (None, ""):
        return [(ref.get("kind"), ref["id"])]
    name = kw.get("parameter")
    if name:
        key = normalize_name(name)
        return [("unit", u["id"]) for u in units.values()
                if normalize_name((u.get("name") or {}).get("en") or "") == key]
    return []


def matches_keyword_target(unit, target, context=None):
    kind, target_id = target
    if not unit or target_id in (None, ""):
        return False
    if kind == "rank":
        rank = army_rank(unit,context['armyId'],context['pkg'],context['defs'],context['units']) if context else unit.get('rankId')
        return rank == target_id
    field = {"unit": "id", "unitType": "unitTypeId", "type": "unitTypeId",
             "unitCategory": "unitCategoryId", "unitSubtype": "unitSubtypeId",
             "nameIdentity": "nameIdentityId"}.get(kind)
    return bool(field) and unit.get(field) == target_id


def detachment_limits(unit, army_units, units, context=None):
    legacy = (unit.get("rules") or {}).get("quantityLimitedBy") or []
    keywords = [k for k in unit.get("keywords", []) if k.get("id") == "detachment"]
    targets = [t for k in keywords for t in keyword_targets(k, units)]
    explicit = any(isinstance(k.get("parameterRefs"), list) or k.get("parameterRef") for k in keywords)
    if explicit or (not legacy and targets):
        cap = sum(1 for i in army_units if i.get("unitId") != unit["id"] and
                  any(matches_keyword_target(units.get(i.get("unitId")), t, context) for t in targets))
        return {"caps": [cap], "unresolved": not targets}
    if legacy:
        return {"caps": [(q.get("ratio") or 1) * sum(1 for i in army_units
                          if i.get("unitId") != unit["id"] and
                          str((units.get(i.get("unitId"), {}).get("upstream") or {}).get("id")) == str(q.get("unit")))
                         for q in legacy], "unresolved": False}
    return {"caps": [], "unresolved": bool(keywords)}


def entourage_exemptions(army_units, units, context=None):
    """One entitlement per keyword; OR alternatives share it. Keyed by local ID."""
    budgets = []
    for source, inst in enumerate(army_units):
        for kw in (units.get(inst.get("unitId")) or {}).get("keywords", []):
            if kw.get("id") == "entourage":
                budgets.append((source, keyword_targets(kw, units)))
    assignments = {}

    def assign(index, seen):
        source, targets = budgets[index]
        for i, inst in enumerate(army_units):
            if i == source or i in seen or not any(matches_keyword_target(units.get(inst.get("unitId")), t, context) for t in targets):
                continue
            seen.add(i)
            if i not in assignments or assign(assignments[i], seen):
                assignments[i] = index
                return True
        return False

    for index in range(len(budgets)):
        assign(index, set())
    exempt = {}
    for i in assignments:
        uid = army_units[i]["unitId"]
        exempt[uid] = exempt.get(uid, 0) + 1
    return exempt


def keyword_map(definitions):
    m = {}
    for k in definitions.get("keywords", []):
        for uid in k.get("upstreamIds") or []:
            m[str(uid)] = k["id"]
    return m


def apply_property_effects(unit, cards, definitions):
    """Apply addProperties / replaceProperties of the equipped cards to a unit copy."""
    if not cards:
        return unit
    kw = keyword_map(definitions)
    keywords = {k.get("id") for k in (unit.get("keywords") or []) if isinstance(k, dict)}
    affiliations = [str(a) for a in (unit.get("affiliationIds") or [])]
    for card in cards:
        r = (card or {}).get("rules") or {}
        for group in r.get("addProperties") or []:
            for atom in group:
                if not isinstance(atom, dict):
                    continue
                vals = atom.get("value") if isinstance(atom.get("value"), list) else [atom.get("value")]
                if atom.get("property") == "keywords":
                    for v in vals:
                        keywords.add(kw.get(str(v), str(v)))
                elif atom.get("property") == "affiliation":
                    for v in vals:
                        if str(v) not in affiliations:
                            affiliations.append(str(v))
        for group in r.get("replaceProperties") or []:
            for atom in group:
                if not isinstance(atom, dict):
                    continue
                vals = atom.get("value") if isinstance(atom.get("value"), list) else [atom.get("value")]
                if atom.get("property") == "affiliation":
                    affiliations = [str(v) for v in vals]
                elif atom.get("property") == "keywords":
                    keywords = {kw.get(str(v), str(v)) for v in vals}
    out = dict(unit)
    out["keywords"] = [{"id": k} for k in keywords]
    out["affiliationIds"] = affiliations
    return out


def _unit_upstream_ids_by_name(name, definitions):
    import re as _re
    key = _re.sub(r"[^a-z0-9]", "", str(name or "").lower())
    out = []
    if any(str(s.get("id")) == str(name) for s in definitions.get("sourceUnits") or []):
        return [str(name)]
    for s in definitions.get("sourceUnits") or []:
        full = (s.get("name") or {}).get("en") or ""
        if _re.sub(r"[^a-z0-9]", "", full.lower()) == key or _re.sub(r"[^a-z0-9]", "", full.split("·")[0].lower()) == key:
            out.append(str(s.get("id")))
    return out


def source_name_matches(host_id, want, definitions):
    """Match a card host (upstream id) against an include/exclude name.

    A plain name only matches non-variant units; a name containing "·" matches
    that exact variant (e.g. "Scout Troopers · Strike Team")."""
    src = next((s for s in definitions.get("sourceUnits") or [] if str(s.get("id")) == str(host_id)), None)
    if src is None:
        return False
    full = (src.get("name") or {}).get("en") or ""
    target = "" if want is None else str(want)
    if "·" in target:
        return normalize_name(full) == normalize_name(target)
    if "·" in full:
        return False
    return normalize_name(full) == normalize_name(target)


def host_alias_allows(card, unit, army, package, definitions, rule):
    ov = army_overrides_for(package, army.get("armyId")) or {}
    aliases = ov.get("slotHosts") or []
    if not aliases:
        return False
    access = access_keys(card, package, rule)
    ctx = _unit_context(unit, package)
    predicates = package.get("predicates") or {}
    card_hosts = [str(x) for x in (upstream_hosts(rule, card) or [])]
    allowed = False
    for a in aliases:
        if not isinstance(a, dict) or not a.get("slot") or a["slot"] not in access:
            continue
        if not matches_target(unit, a.get("target")):
            continue
        if a.get("when") is not None and evaluate(a["when"], ctx, predicates) is not True:
            continue
        if any(source_name_matches(ch, n, definitions) for ch in card_hosts for n in (a.get("exclude") or [])):
            return False
        if any(source_name_matches(ch, n, definitions) for ch in card_hosts for n in (a.get("include") or [])):
            allowed = True
    return allowed


def parent_faction_id(package, definitions, army_id):
    bf = (package.get("battleForces") or {}).get(str(army_id)) or {}
    name = bf.get("parentFaction")
    if not name:
        return None
    for a in definitions.get("armies") or []:
        if (a.get("name") or {}).get("en") == name:
            return a["id"]
    return None


def unit_rank_in_army(unit, army_id, package, definitions):
    for ext in extensions(army_id,package):
        rank=ext.rank(unit,army_id,package)
        if rank is not NotImplemented:
            return rank
    for f in unit.get("factions") or []:
        if f.get("id") == army_id:
            return f.get("rankId")
    pid = parent_faction_id(package, definitions, army_id)
    if pid is None:
        return None
    return next((f.get("rankId") for f in unit.get("factions") or [] if f.get("id") == pid), None)


def army_membership(unit, army_id, package, definitions):
    """Prefer explicit force flags; inherit only when that membership is absent."""
    seen = set()
    while army_id not in seen:
        seen.add(army_id)
        membership = next((f for f in unit.get('factions', []) if f.get('id') == army_id), None)
        if membership is not None:
            return membership
        parent = package.get('battleForces', {}).get(str(army_id), {}).get('v2', {}).get('parentFactionId')
        if parent is None:
            parent = parent_faction_id(package, definitions, army_id)
        if parent is None:
            break
        army_id = parent
    return {}


def army_rank(unit, army_id, package, definitions, units):
    for ext in extensions(army_id,package):
        rank=ext.rank(unit,army_id,package)
        if rank is not NotImplemented:
            return rank
    ov = army_overrides_for(package, army_id) or {}
    unit_name = normalize_name((unit.get("name") or {}).get("en") or "")
    for rule in ov.get("rankOverrides") or []:
        if isinstance(rule, dict) and any(normalize_name(n) == unit_name for n in rule.get("unitNames") or []):
            return int(rule["rankId"])
    bf = (package.get("battleForces") or {}).get(str(army_id)) or {}
    allowed = bf.get("allowedUnits")
    if isinstance(allowed, dict):
        name = normalize_name((unit.get("name") or {}).get("en") or "")
        for key in sorted(allowed.keys(), key=lambda k: int(k) if str(k).isdigit() else 99):
            if any(normalize_name(n) == name for n in allowed.get(key) or []):
                return int(key) if str(key).isdigit() else None
        return None
    rank = unit_rank_in_army(unit, army_id, package, definitions)
    if rank is None:
        return None
    if any(f.get("id") == army_id for f in unit.get("factions") or []):
        return rank
    name = (unit.get("name") or {}).get("en")
    for other in units.values():
        if ((other.get("name") or {}).get("en")) != name:
            continue
        if any(f.get("id") == army_id and f.get("rankId") == rank for f in other.get("factions") or []):
            return rank
    return None


def condition_is_host_only(cond):
    """True when a card restriction only constrains the host unit (unit.* fields)."""
    state = {"host_only": True}

    def walk(node):
        if not state["host_only"] or node is None:
            return
        if isinstance(node, list):
            for item in node:
                walk(item)
            return
        if isinstance(node, dict):
            field = node.get("field")
            if isinstance(field, str) and not field.startswith("unit."):
                state["host_only"] = False
            for key, value in node.items():
                if key == "field":
                    continue
                if isinstance(value, (dict, list)):
                    walk(value)

    walk(cond)
    return state["host_only"]


def upgrade_eligibility(card, unit, army, package, definitions, name_index, equipped=None):
    """Single source of truth for card-vs-unit eligibility.

    Used by full army validation (S1), candidate filtering (S2/S8) so the two
    can never drift apart."""
    if card.get("deprecated"):
        return [("invalid", "deprecated_card", "该卡为废案，不参与组军")]
    if equipped:
        unit = apply_property_effects(unit, equipped, definitions)
    rule = (package.get("upgradeRules") or {}).get(str((card.get("upstream") or {}).get("id", "")), {})
    name = (card.get("name") or {}).get("en") or card.get("id")
    host_rank = unit_rank_in_army(unit, army.get("armyId"), package, definitions)
    out = []
    hosts = upstream_hosts(rule, card)
    if not runtime_available(card,army,package):
        out.append(('invalid','extension_card_unavailable','此卡需要启用对应的战斗部队规则'))
    for ext in extensions(army['armyId'],package):
        out.extend(ext.eligibility(card,unit,army,{'pkg':package,'defs':definitions},sys.modules[__name__]))
    alias_ok = host_alias_allows(card, unit, army, package, definitions, rule)
    printed_condition = (card.get("restrictions") or {}).get("condition")
    condition_governs_host = printed_condition is not None and condition_is_host_only(printed_condition)
    host_matches = hosts is not None and any(
        ref.get('id') == unit.get('id') if isinstance(ref, dict) and ref.get('kind') == 'unit'
        else str(ref) == str((unit.get('upstream') or {}).get('id', '')) for ref in hosts)
    explicit_hosts = hosts is not None and any(isinstance(ref, dict) and ref.get('kind') == 'unit' for ref in hosts)
    if hosts is not None and not host_matches and not alias_ok and (not condition_governs_host or explicit_hosts):
        out.append(("invalid", "host_restriction", "此升级仅限特定角色/版本"))
    facs = (card.get("rules") or {}).get("factions")
    army_ids=[army['armyId']]+[i for e in extensions(army['armyId'],package) for i in e.inherited_army_ids(army,package)]
    if facs and not set(army_ids) & set(map(int,facs)):
        out.append(("invalid", "upgrade_faction", f"升级「{name}」不属于当前军队/战斗部队"))
    if set(army_ids) & unavailable_sets(card, name_index, definitions)["fac"]:
        out.append(("invalid", "unavailable_faction", f"升级「{name}」无法加入当前军队/战斗部队"))
    rp = (card.get("rules") or {}).get("requiredProperties")
    if rp and not _required_properties_ok(unit, rp, definitions):
        out.append(("invalid", "required_properties", f"升级「{name}」不满足适用条件（阵营/类型/词条）"))
    rc = (card.get("restrictions") or {}).get("condition")
    if rc is not None:
        rc_ok = evaluate(rc, _unit_context(unit, package), package.get("predicates") or {})
        if rc_ok is False and not (alias_ok and condition_is_host_only(rc)):
            out.append(("invalid", "restriction_condition", f"升级「{name}」不满足卡面限制条件"))
        elif rc_ok is None:
            out.append(("unknown", "restriction_condition_unknown", f"升级「{name}」的卡面限制条件存在未覆盖语义"))
    divs = (card.get("rules") or {}).get("requiredDivisions")
    if divs:
        ud = unit_divisions(unit)
        if ud and not any(d in ud for d in divs):
            out.append(("invalid", "division_restriction", f"升级「{name}」仅限{'/'.join(divs)}阵营"))
    req_tier = (card.get("rules") or {}).get("requiresTier")
    if req_tier:
        if host_rank is None or int(host_rank) not in [int(t) for t in req_tier]:
            out.append(("invalid", "requires_tier", f"升级「{name}」要求母单位军阶为 {'/'.join(str(t) for t in req_tier)}，当前为 {'无' if host_rank is None else host_rank}"))
    return out


def exclusion_conflicts(army, units, upgrades):
    """Named exclusions include the host card and its equipped upgrades once each."""
    entries = []
    def add(card, owner, instance):
        value = (card or {}).get('rules', {}).get('exclusion') or {}
        name = value.get('name')
        scope = value.get('scope')
        if not isinstance(name, str) or not name.strip() or scope not in ('unit', 'army'):
            return
        entries.append({'name': name.strip(), 'scope': scope, 'owner': owner, 'instance': instance,
                        'label': card.get('name', {}).get('zh') or card.get('name', {}).get('en') or card['id']})
    for inst in army.get('units', []):
        add(units.get(inst.get('unitId')), inst.get('instanceId'), inst.get('instanceId'))
        for choice in inst.get('upgrades', []):
            add(upgrades.get(choice.get('upgradeId')), inst.get('instanceId'), choice.get('instanceId'))
    groups, conflicts = {}, {}
    for index, entry in enumerate(entries):
        for other_index in groups.get(entry['name'], []):
            other = entries[other_index]
            army_scope = entry['scope'] == 'army' or other['scope'] == 'army'
            if not army_scope and (entry['owner'] is None or entry['owner'] != other['owner']):
                continue
            scope = '同军表' if army_scope else '同单位卡'
            for i, a, b in ((index, entry, other), (other_index, other, entry)):
                conflicts.setdefault(i, {'instanceId': a['instance'], 'unitInstanceId': a['owner'],
                    'message': f"互斥命名依据「{a['name']}」在{scope}内只能选择一张卡，与「{b['label']}」互斥。"})
        groups.setdefault(entry['name'], []).append(index)
    return list(conflicts.values())


def validate_army(army):
    package = load_package()
    units, upgrades, definitions = load_cards()
    force = package.get('battleForces', {}).get(str(army.get('armyId')), {})
    version = force.get('engineVersion', None if 'v2' in force else 1)
    if 'v2' in force or type(version) not in (int, float) or version != 1:
        from battleforce_bridge import call_js
        return call_js('validateArmy', army=army, data={'units': units, 'upgrades': upgrades,
                       'defs': definitions, 'pkg': package, 'unitIdAliases': _read('data/units.json').get('idAliases', {})})
    data=prepare_data({'units':units,'upgrades':upgrades,'defs':definitions,'pkg':package})
    aliases = _read('data/units.json').get('idAliases', {})
    if aliases:
        army = copy.deepcopy(army)
        for inst in army.get('units', []):
            inst['unitId'] = resolve_id(inst.get('unitId'), aliases)
    army = normalize_army_faces(army, upgrades, units)

    issues = []
    base_points = 0
    seen = []
    sel = []
    name_index = build_name_index(upgrades, definitions)

    def issue(status, code, message, instance, extra=None):
        issues.append({"status": status, "code": code, "message": message, "instanceId": instance, **(extra or {})})

    def battle_force_checks(battle_force, units, upgrades, definitions):
        import re as _re
        norm = lambda v: _re.sub(r"[^a-z0-9]", "", str(v or "").lower())
        for rule in (battle_force or {}).get("machineRules") or []:
            if not isinstance(rule, dict):
                continue
            kind = rule.get("type")
            if kind == "banKeyword" and rule.get("keyword"):
                for inst in army.get("units", []):
                    u = units.get(inst.get("unitId"))
                    if not u:
                        continue
                    equipped = [upgrades[x.get("upgradeId")] for x in inst.get("upgrades", []) if x.get("upgradeId") in upgrades]
                    eff = apply_property_effects(u, equipped, definitions)
                    if any((k or {}).get("id") == rule["keyword"] for k in eff.get("keywords") or []):
                        issue("invalid", "battle_force_keyword_banned", f"战斗部队禁用关键词「{rule['keyword']}」", inst.get("instanceId"))
            elif kind == "unitCap" and rule.get("unitName") is not None and rule.get("max") is not None:
                target = norm(rule["unitName"])
                copies = sum(1 for inst in army.get("units", []) if norm(((units.get(inst.get("unitId")) or {}).get("name") or {}).get("en")) == target)
                if copies > int(rule["max"]):
                    issue("invalid", "battle_force_unit_cap", f"战斗部队限制「{rule['unitName']}」最多 {rule['max']} 个（当前 {copies}）", None)
            elif kind == "uniqueUpgrades" and isinstance(rule.get("allow"), list):
                allowed = {norm(x) for x in rule["allow"]}
                for inst in army.get("units", []):
                    for sel in inst.get("upgrades", []):
                        card = upgrades.get(sel.get("upgradeId"))
                        if not card or not (card.get("rules") or {}).get("unique"):
                            continue
                        if norm((card.get("name") or {}).get("en") or card.get("id")) not in allowed:
                            issue("invalid", "battle_force_unique_upgrade", f"战斗部队不允许独特升级「{(card.get('name') or {}).get('en') or card.get('id')}」", sel.get("instanceId"))

    mode = package.get("modes", {}).get(army.get("mode", "standard"), {})
    battle_force = (package.get("battleForces") or {}).get(str(army.get("armyId")))
    if battle_force:
        bf_mode = (battle_force.get("modes") or {}).get(army.get("mode", "standard"), {})
        mode = {**mode, **bf_mode}
        if battle_force.get('status') == 'draft':
            issue('unknown', 'battle_force_draft', '此战斗部队为尚未启用的规则草案，不能据此确认军表合法性。', None)
        if battle_force.get("unparsedRules"):
            issue("unknown", "battle_force_rules", "战斗部队仍有未机器化的规则文本：" + " / ".join(battle_force["unparsedRules"]), None)
    points_limit = army.get("pointsLimit") or mode.get("points") or 1000

    for inst in army.get("units", []):
        key = inst.get("instanceId")
        unit = units.get(inst.get("unitId"))
        if not unit:
            issue("invalid", "missing_unit", "单位引用不存在", key)
            continue
        if unit.get("usage") == "counterpart" or unit.get("isCounterpart"):
            issue("invalid", "counterpart_as_unit", "伙伴卡需通过宿主单位的伙伴槽加入，不能作为独立单位", key)
        base_points += unit.get("points") or 0
        if not runtime_available(unit,army,package):
            issue('invalid','extension_card_unavailable','此单位需要启用对应的战斗部队规则',key)
        member_rank = army_rank(unit, army.get("armyId"), package, definitions, units)
        if member_rank is None:
            issue("invalid", "army_membership", "此单位未列入当前军队", key)
            continue
        urc = (unit.get("restrictions") or {}).get("condition")
        if urc is not None:
            urc_ok = evaluate(urc, _unit_context(unit, package), package.get("predicates") or {})
            if urc_ok is False:
                issue("invalid", "unit_restriction_condition", f"单位「{(unit.get('name') or {}).get('en', unit.get('id'))}」不满足卡面限制条件", key)
            elif urc_ok is None:
                issue("unknown", "unit_restriction_condition_unknown", f"单位「{(unit.get('name') or {}).get('en', unit.get('id'))}」的卡面限制条件存在未覆盖语义", key)

        slot_list = slot_list_for(package, unit, inst, upgrades, army.get("armyId"))
        for slot in equip_slot_keys(unit, package):
            if not any(s['key'] == slot for s in slot_list):
                name = next((s.get('name') or {} for s in package.get('slots', []) if s['id'] == slot), {})
                issue('invalid', 'required_slot', f"Equip：需要装备「{name.get('zh') or name.get('en') or slot}」升级，但当前没有可用的该类槽位", key)
        heavy_required = flexible_response_count(unit)
        if any((k or {}).get("id") == "flexible_response" for k in unit.get("keywords") or []) and heavy_required is None:
            issue("unknown", "flexible_response_value", "灵活响应的数值 X 未设置或无效，请在单位编辑器填写非负整数", key)
        if heavy_required is not None and sum(s['key'] == 'heavy_weapon' for s in slot_list) < heavy_required:
            issue("invalid", "required_slot", f"灵活响应 {heavy_required}：至少需要 {heavy_required} 个重武器槽，当前可用槽位不足", key)
        for rec in slot_list:
            if rec.get("virtual") and not rec.get('upgradeId'):
                issue("unknown", "dedicated_grant_virtual",
                      f"该单位满足专用槽 {rec['key']} 的语义条件，但本地基础槽未包含；已按虚拟槽补入", key)

        assigned = {}
        equipped = [upgrades[x.get("upgradeId")] for x in inst.get("upgrades", []) if x.get("upgradeId") in upgrades]
        for selected in inst.get("upgrades", []):
            ckey = selected.get("instanceId")
            card = upgrades.get(selected.get("upgradeId"))
            if not card:
                issue("invalid", "missing_upgrade", "升级引用不存在", ckey)
                continue
            base_points += card.get("points") or 0
            rule = (package.get("upgradeRules") or {}).get(str(card.get("upstream", {}).get("id", "")), {})
            seen.append((str(card.get("upstream", {}).get("id", "")), card.get("id"), ckey))
            sel.append({"upstream_id": str(card.get("upstream", {}).get("id", "")), "card_id": card.get("id"),
                        "ckey": ckey, "unit_id": unit.get("id"), "unit_key": key,
                        "unit_upstream_id": str(unit.get("upstream", {}).get("id", ""))})

            index = selected.get("slotIndex")
            if not isinstance(index, int):
                issue("invalid", "slot_missing", "升级未指定槽位", ckey)
                continue
            if not (0 <= index < len(slot_list)):
                issue("invalid", "slot_missing", "对应槽不存在；已保留选择", ckey)
                continue
            slot_rec = slot_list[index]
            allowed = access_keys(card, package, rule)
            if slot_rec["key"] not in allowed:
                issue("invalid", "slot_mismatch", f"升级可匹配槽位 {allowed}，不包含当前槽 {slot_rec['key']}", ckey)
            if index in assigned:
                issue("invalid", "slot_occupied", "该槽已被另一张升级占用", ckey)
            else:
                assigned[index] = ckey

            for status, code, message in upgrade_eligibility(card, unit, army, package, definitions, name_index, equipped):
                issue(status, code, message, ckey)

        for i, s in enumerate(slot_list):
            if s.get("required") and i not in assigned:
                message = (f"灵活响应 {heavy_required}：必选重武器槽尚未配置升级（须至少装备 {heavy_required} 张）"
                           if s.get("requiredBy") == "flexible_response"
                           else f"Equip：必选「{next((r.get('name', {}).get('zh') for r in package.get('slots', []) if r['id'] == s['key']), None) or s['key']}」槽尚未配置升级"
                           if s.get('equipRequired')
                           else f"必选槽位 {s['key']} 尚未配置升级")
                issue("invalid", "required_slot", message, key)

        seen_local = {}
        seen_local_names = {}
        for selected in inst.get("upgrades", []):
            cid = selected.get("upgradeId")
            if cid and cid in seen_local:
                issue("invalid", "local_duplicate", "同一单位重复装备同组升级", selected.get("instanceId"))
            if cid:
                seen_local[cid] = True
            card = upgrades.get(cid) or {}
            nm = str((card.get("name") or {}).get("en") or cid or "").lower()
            if nm in seen_local_names:
                issue("invalid", "local_duplicate_name",
                      f"同一单位不能装备多张同名升级「{(card.get('name') or {}).get('zh') or (card.get('name') or {}).get('en') or nm}」",
                      selected.get("instanceId"))
            seen_local_names[nm] = True

        for cid in unit.get('equipUpgradeIds', []):
            if not any(c.get('upgradeId') == cid for c in inst.get('upgrades', [])):
                name = (upgrades.get(cid) or {}).get('name') or {}
                issue('invalid', 'required_child_missing', '缺少必带升级「' + (name.get('zh') or name.get('en') or cid) + '」', key)
        children = (package.get("unitRules") or {}).get(str(unit.get("upstream", {}).get("id", "")), {}).get("requiredChildren")
        if not children:
            children = (unit.get("rules") or {}).get("requiredChildren")
        if children:
            locally_checked = {str((upgrades.get(cid) or {}).get('upstream', {}).get('id', ''))
                               for cid in unit.get('equipUpgradeIds', [])}
            have = []
            for u in inst.get("upgrades", []):
                c = upgrades.get(u.get("upgradeId"))
                if c:
                    have.append(str(c.get("upstream", {}).get("id", "")))
            for child in children:
                if any(not e.required_child_active(child,army,package) for e in extensions(army['armyId'],package)):
                    continue
                if str(child.get('id')) in locally_checked:
                    continue
                if str(child.get("id")) not in have:
                    issue("invalid", "required_child_missing", f"缺少必带升级（上游 ID {child.get('id')}）", key)

    for conflict in exclusion_conflicts(army, units, upgrades):
        issue('invalid', 'named_exclusion', conflict['message'], conflict['instanceId'],
              {'unitInstanceId': conflict['unitInstanceId']})

    # army-wide uniqueness / conflicts
    by_name = {}
    conflict_groups = {}
    selected_upstream_ids = set()
    for upstream_id, card_id, ckey in seen:
        card = upgrades.get(card_id) or {}
        name = ((card.get("name") or {}).get("en") or card_id).lower()
        by_name.setdefault(card_id if card.get('rules',{}).get('uniqueScope')=='card' else name, set()).add(card_id)
        rule = (package.get("upgradeRules") or {}).get(upstream_id, {})
        group = rule.get("conflictGroup")
        if group:
            conflict_groups.setdefault(group, set()).add(upstream_id)
        selected_upstream_ids.add(upstream_id)
    for name, ids in by_name.items():
        if len(ids) > 1 and any(((upgrades.get(cid) or {}).get("rules") or {}).get("unique") is True for cid in ids):
            issue("invalid", "unique_duplicate", f"独特升级「{name}」跨版本只能携带一次", None)
    for group, ids in conflict_groups.items():
        if len(ids) > 1:
            issue("invalid", "conflict_group", f"互斥组 {group} 中选择了多个互斥升级", None)
    conflict_sets = {card_id: unavailable_sets(upgrades.get(card_id) or {}, name_index, definitions) for _, card_id, _ in seen}
    for i in range(len(seen)):
        for j in range(i + 1, len(seen)):
            au, ac, akey = seen[i]
            bu, bc, bkey = seen[j]
            ra = (package.get("upgradeRules") or {}).get(au, {})
            rb = (package.get("upgradeRules") or {}).get(bu, {})
            if ra.get("conflictGroup") and rb.get("conflictGroup") and ra.get("conflictGroup") == rb.get("conflictGroup"):
                continue  # already reported as conflict_group
            ca = conflict_sets.get(ac) or {}
            cb = conflict_sets.get(bc) or {}
            if bu in ca.get("up", set()) or au in cb.get("up", set()):
                issue("invalid", "upgrade_conflict", "选择了互斥的升级", akey)

    # upgrade unique / limit (from card rules)
    upgrade_counts = {}
    for upstream_id, card_id, ckey in seen:
        upgrade_counts[card_id] = upgrade_counts.get(card_id, 0) + 1
    for card_id, n in upgrade_counts.items():
        card = upgrades.get(card_id) or {}
        r = card.get("rules") or {}
        name = (card.get("name") or {}).get("en") or card_id
        rule = (package.get("upgradeRules") or {}).get(str(card.get("upstream", {}).get("id", "")), {})
        if (r.get("unique") is True or rule.get("armyUnique")) and n > 1:
            issue("invalid", "unique_duplicate", f"独特升级「{name}」整军只能携带一次", None)
        lim = r.get("limit")
        if isinstance(lim, int) and n > lim:
            issue("invalid", "limit_exceeded", f"升级「{name}」超过数量上限 {lim}", None)
    unique_by_name = {}
    for upstream_id, card_id, ckey in seen:
        card = upgrades.get(card_id) or {}
        key = normalize_name((card.get("name") or {}).get("en") or card_id)
        unique_by_name.setdefault(card_id if card.get('rules',{}).get('uniqueScope')=='card' else key, set()).add(card_id)
    for key, ids in unique_by_name.items():
        if len(ids) > 1 and any(((upgrades.get(cid) or {}).get("rules") or {}).get("unique") is True for cid in ids):
            label = (upgrades.get(next(iter(ids))) or {}).get("name", {}).get("en") or key
            issue("invalid", "unique_duplicate", f"独特升级「{label}」跨版本只能携带一次", None)
    # unit uniqueness (group by name for unique units)
    unique_unit_counts = {}
    for inst in army.get("units", []):
        unit = units.get(inst.get("unitId"))
        if not unit:
            continue
        r = unit.get("rules") or {}
        if r.get("unlimited") is False:
            key = str((unit.get("name") or {}).get("en") or unit["id"]).lower()
            unique_unit_counts[key] = unique_unit_counts.get(key, 0) + 1
    for key, n in unique_unit_counts.items():
        if n > 1:
            issue("invalid", "unit_unique_duplicate", f"独特单位「{key}」整军只能携带一次", None)
    unique_unit_keys = {normalize_name(k) for k in unique_unit_counts}
    if unique_unit_keys:
        for upstream_id, card_id, ckey in seen:
            card = upgrades.get(card_id) or {}
            r = card.get("rules") or {}
            rule = (package.get("upgradeRules") or {}).get(str(card.get("upstream", {}).get("id", "")), {})
            if not (r.get("unique") is True or rule.get("armyUnique")):
                continue
            key = normalize_name((card.get("name") or {}).get("en") or card_id)
            if key in unique_unit_keys:
                issue("invalid", "cross_type_duplicate", f"独特卡「{(card.get('name') or {}).get('en') or card_id}」与同名单位在同一军表", ckey)

    # rank counting with tier exemptions (all from local unit rules/factions)
    army_unit_upstream_ids = set()
    army_unit_upstream_counts = {}
    unit_id_counts = {}
    for inst in army.get("units", []):
        u = units.get(inst.get("unitId"))
        if not u:
            continue
        unit_id_counts[u["id"]] = unit_id_counts.get(u["id"], 0) + 1
        if u.get("upstream"):
            uid = str(u["upstream"]["id"])
            army_unit_upstream_ids.add(uid)
            army_unit_upstream_counts[uid] = army_unit_upstream_counts.get(uid, 0) + 1
    unit_name_index = {}
    for u in units.values():
        key = normalize_name((u.get("name") or {}).get("en") or "")
        if key:
            unit_name_index.setdefault(key, set()).add(str((u.get("upstream") or {}).get("id", "")))
    for inst in army.get("units", []):
        u = units.get(inst.get("unitId"))
        if not u:
            continue
        own = str((u.get("upstream") or {}).get("id", ""))
        own_key = normalize_name((u.get("name") or {}).get("en") or "")
        for item in (u.get("rules") or {}).get("unavailableWith") or []:
            ids = set()
            if isinstance(item, dict):
                if item.get("propertyName") == "units":
                    ids.add(str(item.get("id")))
            elif isinstance(item, str):
                key = normalize_name(item)
                if key and key != own_key:
                    ids |= unit_name_index.get(key, set())
            ids.discard(own)
            if ids & army_unit_upstream_ids:
                issue("invalid", "unit_conflict", f"「{(u.get('name') or {}).get('en') or u.get('id')}」与军表中的互斥单位同时出现", inst.get("instanceId"))


    min_counts = {}
    max_counts = {}
    waived_tiers = set()
    unit_replace_tier = {}
    for inst in army.get("units", []):
        for su in inst.get("upgrades", []):
            card = upgrades.get(su.get("upgradeId"))
            rt = (card.get("rules") or {}).get("replaceTier") if card else None
            if rt is not None:
                unit_replace_tier[inst.get("unitId")] = int(rt)
    entourage_exempt = entourage_exemptions(army.get("units", []), units, dict(pkg=package,defs=definitions,units=units,armyId=army.get("armyId")))
    for unit_id, copies in unit_id_counts.items():
        unit = units[unit_id]
        rank = army_rank(unit, army.get("armyId"), package, definitions, units)
        if rank is None:
            continue
        if unit_replace_tier.get(unit_id) is not None:
            rank = unit_replace_tier[unit_id]
        tc = (unit.get("rules") or {}).get("tierCounting") or {}
        ignore_min = tc.get("ignoreMinimum") is True
        ignore_max = tc.get("ignoreMaximum") is True
        ftc = army_membership(unit, army['armyId'], package, definitions).get('tierCounting') or {}
        if ftc.get('ignoreMinimum') is True:
            ignore_min = True
        if ftc.get('ignoreMaximum') is True:
            ignore_max = True
        if any(e.count_mercenaries for e in extensions(army['armyId'],package)):
            ignore_min=False
        exempt_copies = 0
        ex = tc.get("exempt") or tc.get("ignoreMaximumWhenArmyIncludes")
        if ex:
            whens = ex.get("whenArmyIncludes")
            per = ex.get("perSourceUnit") or 1
            if isinstance(whens, str):
                whens = [whens]
            src = sum(1 for w in whens if str(w) in army_unit_upstream_ids)
            if src:
                exempt_copies = min(per * src, copies)
        waives = tc.get("waivesMinimum")
        if waives:
            for t in waives.get("tiers") or []:
                waived_tiers.add(t)
        if not ignore_min:
            min_counts[rank] = min_counts.get(rank, 0) + copies
        ent_exempt = entourage_exempt.get(unit_id, 0)
        max_counts[rank] = max_counts.get(rank, 0) + (0 if ignore_max else max(0, copies - exempt_copies - ent_exempt))

    quotas = {q["rankId"]: q for q in mode.get("rankQuotas", [])}
    for rank_id, count in max_counts.items():
        q = quotas.get(rank_id)
        if q and count > q.get("max", 99):
            issue("invalid", "rank_max", f"军阶 {rank_id} 超过上限 {q['max']}", None, {"rank": int(rank_id)})
    for rank_id, q in quotas.items():
        if rank_id in waived_tiers:
            continue
        if min_counts.get(rank_id, 0) < q.get("min", 0):
            issue("invalid", "rank_min", f"军阶 {rank_id} 未满最低要求 {q['min']}", None, {"rank": int(rank_id)})
    for combo in mode.get("combined", []) or []:
        total = sum(max_counts.get(t, 0) for t in combo.get("tiers", []))
        if total > combo.get("maximum", 99):
            issue("invalid", "rank_combined", f"军阶组合 {combo.get('tiers')} 合计超过上限 {combo['maximum']}", None, {"ranks": combo.get('tiers', [])})

    # command cards: faction / unlock / campaign
    selected_upgrade_upstream = {x["upstream_id"] for x in sel}
    command_context = command_requirements.context(army, units, upgrades, definitions, package, apply_property_effects)
    for cid in army.get("commandIds", []):
        cmd = next((c for c in definitions.get("commands", []) if str(c.get("id")) == str(cid)), None)
        if not cmd:
            issue("invalid", "command_missing", f"命令卡引用不存在：{cid}", None)
            continue
        name = (cmd.get("name") or {}).get("en") or cid
        if cmd.get("hidden"):
            issue("invalid", "command_hidden", f"命令卡「{name}」已停用，请替换", None)
            continue
        if 'requirements' in cmd:
            try:
                for condition in command_requirements.failures(cmd['requirements'], command_context):
                    code = 'command_required_units' if condition['type'] == 'unitNames' else 'command_faction' if condition['type'] in ('armyFaction', 'battleForce') else 'command_unlock'
                    issue('invalid', code, f'命令卡「{name}」不满足使用条件', None)
            except ValueError as error:
                issue('invalid', 'command_unlock', f'命令卡「{name}」使用条件无效：{error}', None)
            if cmd.get('campaigns'):
                issue('unknown', 'command_campaign', f'命令卡「{name}」为战役卡，标准模式资格待核验', None)
            continue
        title_match = str(cmd.get("titleMatch") or "").strip()
        if title_match:
            key = normalize_name(title_match)
            hit = False
            for inst in army.get("units", []):
                unit = units.get(inst.get("unitId"))
                if not unit:
                    continue
                title = normalize_name((unit.get("title") or {}).get("en") or "")
                unit_name = normalize_name((unit.get("name") or {}).get("en") or "")
                if (title and (key in title or title in key)) or (unit_name and key in unit_name):
                    hit = True
                    break
            if not hit:
                issue("invalid", "command_title_match", "命令卡「" + name + "」需要称号包含「" + title_match + "」的单位", None)
        facs = [f for f in (cmd.get("factions") or [])]
        army_id = army.get("armyId")
        if facs and army_id not in facs:
            bf = (package.get("battleForces") or {}).get(str(army_id)) or {}
            parent_name = bf.get("parentFaction")
            parent_id = None
            for a in definitions.get("armies") or []:
                nm = a.get("name") or {}
                if parent_name and parent_name in (nm.get("en"), nm.get("zh")):
                    parent_id = a.get("id")
            if parent_id is None or parent_id not in facs:
                issue("invalid", "command_faction", f"命令卡「{name}」不属于当前军队", None)
        if cmd.get("campaigns"):
            issue("unknown", "command_campaign", f"命令卡「{name}」为战役卡，标准模式资格待核验", None)
        army_units = [units.get(inst.get("unitId")) for inst in army.get("units", [])]
        army_units = [u for u in army_units if u]
        present_unit_ids = {str(u['upstream']['id']) for u in army_units if (u.get('upstream') or {}).get('collection') == 'units'}
        for group in cmd.get('requiredUnitGroups') or []:
            if not any(str(uid) in present_unit_ids for uid in group):
                names = []
                for uid in group:
                    local = next((u for u in units.values() if (u.get('upstream') or {}).get('collection') == 'units' and str(u['upstream']['id']) == str(uid)), None)
                    source = next((u for u in definitions.get('sourceUnits', []) if str(u['id']) == str(uid)), None)
                    nm = (local or source or {}).get('name') or {}
                    label = nm.get('zh') or nm.get('en') or f'单位 {uid}'
                    if label not in names: names.append(label)
                issue('invalid', 'command_required_units', f'命令卡「{name}」还需加入：{" / ".join(names)}（本组任选一个版本，所有组都须满足）', None)
        if cmd.get("mercenary"):
            def _merc(u):
                if any((k or {}).get("id") == "mercenary" for k in (u.get("keywords") or [])):
                    return True
                return any("mercenary" in ((f or {}).get("tierPools") or []) for f in (u.get("factions") or []))
            if not any(_merc(u) for u in army_units):
                issue("invalid", "command_mercenary", f"命令卡「{name}」需要军表中有雇佣兵单位", None)
        cond = cmd.get("condition")
        if cond:
            preds = package.get("predicates") or {}
            if not any(evaluate(cond, _unit_context(u, package), preds) is True for u in army_units):
                issue("invalid", "command_condition", f"命令卡「{name}」需要满足单位条件", None)
        unit_unlocks = [un for un in (cmd.get("unlockedBy") or []) if un.get("propertyName") == "units"]
        if unit_unlocks:
            def _hit(un, u):
                if un.get("id") is not None:
                    up_id = (u.get("upstream") or {}).get("id")
                    return up_id is not None and str(un.get("id")) == str(up_id)
                prop, val = un.get("property"), un.get("value")
                if prop == "faction":
                    return u.get("factionId") == val
                if prop == "affiliation":
                    return str(val) in [str(a) for a in (u.get("affiliationIds") or [])]
                if prop == "unitType":
                    return u.get("unitTypeId") == val
                if prop == "rank":
                    return u.get("rankId") == val
                if prop == "keywords":
                    return any(str((k or {}).get("id")) == str(val) for k in (u.get("keywords") or []))
                return False
            if not any(_hit(un, u) for un in unit_unlocks for u in army_units):
                issue("invalid", "command_unlock", f"命令卡「{name}」需要匹配的解锁单位", None)
        for un in cmd.get("unlockedBy") or []:
            if un.get("propertyName") == "upgrades" and str(un.get("id")) not in selected_upgrade_upstream:
                issue("invalid", "command_unlock", f"命令卡「{name}」需要包含解锁升级（上游 {un.get('id')}）", None)

    hand = mode.get("commandHand")
    if hand and army.get("commandIds"):
        pips = []
        for cid in army.get("commandIds"):
            cmd = next((c for c in definitions.get("commands", []) if str(c.get("id")) == str(cid)), None)
            if cmd and not cmd.get("hidden") and cmd.get("pips") is not None:
                slot_pips = cmd.get("slotPips")
                pips.append(slot_pips if slot_pips is not None else cmd["pips"])
        for rule in hand:
            if pips.count(rule["pips"]) < rule.get("min", 0):
                issue("invalid", "command_min", f"{rule['pips']} 点命令卡不足 {rule['min']} 张", None)
            if pips.count(rule["pips"]) > rule.get("max", 99):
                issue("invalid", "command_max", f"{rule['pips']} 点命令卡超过 {rule['max']} 张", None)

    # Per-rank allowances, with a single shared Allies of Convenience overflow.
    pool = (mode.get("pools") or {}).get("mercenary")
    if pool and not any(e.count_mercenaries for e in extensions(army['armyId'],package)):
        counts, has_bonus = {}, False
        def grants_bonus(card):
            return any(k.get('id') == 'allies_of_convenience' for k in card.get('keywords', [])) or \
                (pool.get('bonus', {}).get('when') or 'extraMercenary') in (card.get('rules', {}).get('poolBonuses') or [])
        for inst in army.get('units', []):
            unit = units.get(inst.get('unitId'))
            if not unit or unit.get('isCounterpart') or unit.get('usage') == 'counterpart':
                continue
            rank = army_rank(unit, army['armyId'], package, definitions, units)
            if rank is None:
                continue
            cards = [upgrades[ch['upgradeId']] for ch in inst.get('upgrades', []) if ch.get('upgradeId') in upgrades]
            has_bonus = has_bonus or grants_bonus(apply_property_effects(unit, cards, definitions)) or any(map(grants_bonus, cards))
            for card in cards:
                if card.get('rules', {}).get('replaceTier') is not None:
                    rank = int(card['rules']['replaceTier'])
            membership = army_membership(unit, army['armyId'], package, definitions)
            if 'mercenary' in membership.get('tierPools', []):
                counts[rank] = counts.get(rank, 0) + 1
        exceeded = [(rank, count, pool.get('perTierMax', {}).get(str(rank), pool.get('max', 1)))
                    for rank, count in sorted(counts.items())]
        exceeded = [(rank, count, limit) for rank, count, limit in exceeded if count > limit]
        overflow = sum(count - limit for _, count, limit in exceeded)
        bonus = pool.get('bonus', {}).get('overflow', 1) if has_bonus else 0
        if overflow > bonus:
            ranks = [rank for rank, _, _ in exceeded]
            def rank_name(rank):
                value = next((r.get('name', {}) for r in definitions.get('ranks', []) if r['id'] == rank), {})
                return value.get('zh') or value.get('en') or '军阶 ' + str(rank)
            detail = '；'.join(f'{rank_name(rank)}雇佣兵 {count} 个（通常上限 {limit}）' for rank, count, limit in exceeded)
            issue('invalid', 'mercenary_pool', f'{detail}；超出名额共 {overflow} 个，全军可用额外名额 {bonus} 个', None,
                  {'rank': ranks[0]} if len(ranks) == 1 else {'ranks': ranks})

    # effects: effective points / chooseOneKey / quantityLimitedBy (local)
    effective_points = base_points
    for selection in sel:
        card=upgrades[selection['card_id']]
        effective_points += upgrade_points(card,units.get(selection['unit_id']),army,data)-(card.get('points') or 0)
    by_unit_choose = {}
    for x in sel:
        card = upgrades.get(x["card_id"]) or {}
        ck = (card.get("rules") or {}).get("chooseOneKey")
        if ck:
            by_unit_choose.setdefault(x["unit_key"], {}).setdefault(ck, set()).add(x["upstream_id"])
    for unit_key, groups in by_unit_choose.items():
        for ck, ids in groups.items():
            if len(ids) > 1:
                issue("invalid", "choose_one", f"单位内互斥选择组「{ck}」只能选择其一", unit_key)
    for unit_id, copies in unit_id_counts.items():
        unit = units[unit_id]
        limits = detachment_limits(unit, army.get("units", []), units, dict(pkg=package,defs=definitions,units=units,armyId=army.get("armyId")))
        if any(copies > cap for cap in limits["caps"]):
            issue("invalid", "quantity_limited", f"「{unit.get('name', {}).get('en', unit_id)}」数量受母单位限制", None)
        if limits["unresolved"]:
            issue("unknown", "detachment_target", f"「{unit.get('name', {}).get('en', unit_id)}」附属目标未关联，暂不能校验母单位", None)

    army_ov = army_overrides_for(package, army.get("armyId")) or {}
    if army_ov:
        for rule in army_ov.get("keywords") or []:
            if not isinstance(rule, dict) or rule.get("op") != "ban" or not rule.get("keyword"):
                continue
            for inst in army.get("units", []):
                u = units.get(inst.get("unitId"))
                if not u:
                    continue
                equipped = [upgrades[x.get("upgradeId")] for x in inst.get("upgrades", []) if x.get("upgradeId") in upgrades]
                if rule["keyword"] in effective_keywords(u, equipped, definitions, package, army.get("armyId")):
                    issue("invalid", "army_keyword_banned", f"本军表禁用关键词「{rule['keyword']}」", inst.get("instanceId"))
    for inst in army.get("units", []):
        u = units.get(inst.get("unitId"))
        if not u:
            continue
        cap = unit_cap_for(u, package, army.get("armyId"))
        if cap is None:
            continue
        copies = sum(1 for x in army.get("units", []) if x.get("unitId") == inst.get("unitId"))
        if copies > cap:
            issue("invalid", "unit_limit_exceeded", f"「{(u.get('name') or {}).get('en') or u.get('id')}」最多 {cap} 个（当前 {copies}）", None)

    if battle_force:
        battle_force_checks(battle_force, units, upgrades, definitions)
    for ext in extensions(army['armyId'],package):
        ext.validate(army,data,sys.modules[__name__],issue)

    if effective_points > points_limit:
        issue("invalid", "points_limit", f"有效费用 {effective_points} 超过上限 {points_limit}", None)

    has_invalid = any(i["status"] == "invalid" for i in issues)
    has_unknown = any(i["status"] == "unknown" for i in issues)
    status = "invalid" if has_invalid else ("unknown" if has_unknown else "valid")
    issues.append({
        "status": "unknown",
        "code": "coverage_note",
        "message": "属性效果（addProperties/replaceProperties）已参与资格判断；卡面限制、费用修正、chooseOneKey、quantityLimitedBy、军阶豁免、军阶要求/替换军阶与互斥卡牌已执行。战斗部队规则未覆盖项仍标 unknown。",
        "instanceId": None,
    })
    return {
        "status": status,
        "basePoints": base_points,
        "effectivePoints": effective_points,
        "rankCounts": max_counts,
        "issues": issues,
    }


def query_candidates(unit_id, package=None, units=None, upgrades=None, army_id=None):
    package = package or load_package()
    units = units or {u["id"]: u for u in _read("data/units.json")["units"]}
    upgrades = upgrades or {c["id"]: c for c in _read("data/upgrades.json")["cards"]}
    unit = units.get(unit_id)
    if not unit:
        return []
    definitions = _read("data/catalog-definitions.json")
    name_index = build_name_index(upgrades, definitions)
    army = {"armyId": army_id if army_id is not None else ((unit.get("factions") or [{}])[0].get("id"))}
    slot_keys = [s['key'] for s in slot_list_for(package, unit, {'upgrades': []}, upgrades, army['armyId'])]
    results = []
    for card in upgrades.values():
        rule = (package.get("upgradeRules") or {}).get(str(card.get("upstream", {}).get("id", "")), {})
        matched = [k for k in access_keys(card, package, rule) if k in slot_keys]
        blocked = [i for i in upgrade_eligibility(card, unit, army, package, definitions, name_index) if i[0] == "invalid"]
        available = bool(matched) and not blocked
        reason = ("可匹配槽位 " + "/".join(matched)) if available else (blocked[0][2] if blocked else "无匹配槽位")
        results.append({"upgradeId": card.get("id"), "available": available, "matchedSlots": matched, "reason": reason})
    return results
