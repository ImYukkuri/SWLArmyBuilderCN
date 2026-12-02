/* A physical upgrade has one identity/cost and independent printed faces. */
window.UpgradeFaces = (() => {
  const fields = ['name', 'description', 'keywords', 'weapons', 'assets', 'actionTypes', 'usageMode'];
  const isDual = card => card?.dualSided === true && !!card.back;
  const mode = face => ['front', 'back', 'both'].includes(face) ? face : 'front';
  const slotLayoutVersion = 2;
  const indexedCatalogs = new WeakSet();
  function view(card, face = card?._face || 'front') {
    if (!isDual(card)) return card;
    const base = card._base || card;
    const side = mode(face);
    const printed = side === 'back' ? base.back : base;
    return {...base, ...Object.fromEntries(fields.map(k => [k, printed[k]])),
      ...(card._choiceId ? {_choiceId: card._choiceId, _unitId: card._unitId} : {}),
      _base: base, _face: side};
  }
  const variants = card => isDual(card) ? [view(card, 'front'), view(card, 'back')] : [card];
  // Keep each printed face intact, including weapon keywords and source labels.
  const visible = card => isDual(card) && card._face === 'both' ? variants(card) : [card];
  function usageMode(card) {
    if (['normal', 'exhaust', 'expend'].includes(card.usageMode)) return card.usageMode;

    const text = value => (Array.isArray(value) ? value : [value]).filter(Boolean).join('\n');
    const en = text(card.description?.en);
    const zh = text(card.description?.zh);
    if (/\{@icon\.expend\}\s*this\s*card/i.test(en) ||
        (!en && /\{@icon\.expend\}\s*(?:此卡|这张卡)/.test(zh))) return 'expend';
    if (/\{@icon\.exhaust\}\s*this\s*card/i.test(en) || /\{@icon\.free-exhaust\}/.test(en) ||
        (!en && /\{@icon\.exhaust\}\s*(?:此卡|这张卡)/.test(zh))) return 'exhaust';
    return 'normal';
  }
  function index(cards) {
    const result = Object.fromEntries(cards.map(c => [c.id, c]));
    for (const card of cards) if (isDual(card) && card.back.legacyId && !result[card.back.legacyId]) {
      Object.defineProperty(result, card.back.legacyId, {value: view(card, 'back'), enumerable: false});
    }
    indexedCatalogs.add(result);
    return result;
  }
  // Mutable/editor catalogs must be indexed afresh: a face or legacy ID may
  // have changed. Only our own completed, frozen runtime catalogs are reusable.
  const forCatalog = cards => Object.isFrozen(cards) && indexedCatalogs.has(cards)
    ? cards : index(Object.values(cards));
  function normalizeArmy(army, data) {
    const oldSlotLayout = (army.slotLayoutVersion ?? 0) < slotLayoutVersion;
    let migratedSlots = false;
    for (const inst of army.units || []) {
      const aliases=data.unitIdAliases||{},seen=new Set();
      while(Object.hasOwn(aliases,inst.unitId)&&!seen.has(inst.unitId)) {
        seen.add(inst.unitId);inst.unitId=aliases[inst.unitId];
      }
      const remap = oldSlotLayout && data.units?.[inst.unitId]?.legacySlotIndexMap;
      if (Array.isArray(remap)) {
        migratedSlots = true;
        for (const choice of inst.upgrades || []) {
          if (!Number.isInteger(choice.slotIndex)) continue;
          const index = remap[choice.slotIndex];
          if (Number.isInteger(index)) choice.slotIndex = index;
        }
      }
    }
    if (oldSlotLayout) {
      // An empty roster can add units that already use the new order.
      const grants = data.pkg?.battleForces?.[army.armyId]?.v2?.common?.unitGrants;
      if (migratedSlots || Array.isArray(grants) && grants.some(grant => Array.isArray(data.units?.[grant?.unitId]?.legacySlotIndexMap)))
        army.slotLayoutVersion = slotLayoutVersion;
    }
    for (const inst of army.units || []) for (const choice of inst.upgrades || []) {
      const card = data.upgrades[choice.upgradeId];
      if (!card) continue;
      if (card.id !== choice.upgradeId) {
        choice.upgradeId = card.id;
        choice.face = 'back';
        // Older DC-17m backs were incorrectly assigned to Gear instead of Configuration.
        const unit = data.units?.[inst.unitId];
        const slots = unit?.upgradeSlots || [];
        const source = s => typeof s === 'object' ? s.id : s;
        if (unit && !card.slotIds.includes(source(slots[choice.slotIndex]))) {
          const replacement = slots.findIndex((s, i) => card.slotIds.includes(source(s)) &&
            !inst.upgrades.some(c => c !== choice && c.slotIndex === i));
          if (replacement >= 0) choice.slotIndex = replacement;
        }
      }
      if (isDual(card)) choice.face = mode(choice.face);
      else delete choice.face;
    }
    return army;
  }
  return {fields, isDual, mode, view, variants, visible, usageMode, index, forCatalog, normalizeArmy, slotLayoutVersion};
})();
