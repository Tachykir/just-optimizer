  // ---- CRAFT FORM: static option lists ----
  const ITEM_TYPES = [
    'Helm', 'Shoulders', 'Chest', 'Bracers', 'Gloves', 'Waist',
    'Legs', 'Boots', 'Amulet', 'Ring', 'Trinket', 'Main Hand', 'Off Hand'
  ];

  const ITEM_ICONS = {
    'Helm': '/icons/helm.png',
    'Shoulders': '/icons/shoulders.png',
    'Chest': '/icons/chest.png',
    'Bracers': '/icons/bracers.png',
    'Gloves': '/icons/gloves.png',
    'Waist': '/icons/waist.png',
    'Legs': '/icons/legs.png',
    'Boots': '/icons/boots.png',
    'Amulet': '/icons/amulet.png',
    'Ring': '/icons/ring.png',
    'Trinket': '/icons/trinket.png',
    'Main Hand': '/icons/main-hand.png',
    'Off Hand': '/icons/off-hand.png',
  };

  const RARITIES = ['Common', 'Rare', 'Epic', 'Legendary', 'Mythic'];
  // Legendary and Mythic can only be created via the Legendary/Mythic
  // catalog (double-click an entry in Mythic/Legendary Items lists)
  // they're locked out of the free-craft rarity picker below.
  const DISABLED_RARITIES = ['Legendary', 'Mythic'];
  const SELECTABLE_RARITIES = RARITIES.filter(r => !DISABLED_RARITIES.includes(r));

  // ---- CRAFT FORM: rollable affix count per rarity ----
  // The number of ROLLABLE affix slots is fixed per rarity and does NOT
  // depend on item type. Health / Defense (see AFFIX_POOL below) are
  // separate fixed slots added on top of this for the types that have them.
  const AFFIX_TABLE = {
    common: 2,
    rare: 3,
    epic: 4,
    legendary: 4,
    mythic: 4
  };

  // ---- AFFIX POOLS: which affix types each item type can roll ----
  // `pool` is the list of ordinary, selectable affix types for that item
  // type (never includes Health or Defense - those are handled specially
  // below). `fixedHealth: true` means the item's FIRST affix slot is always
  // "Health" and is locked (can't be changed, not even via Reforge).
  // `hasDefense: true` means the item gets ONE EXTRA affix slot beyond the
  // normal count from AFFIX_TABLE, always "Defense" and always locked.
  const AFFIX_POOL = {
    'Helm': {
      pool: ['Attack Power','Spell Power','Critical Rating','Crit Damage','Block Rating','Dodge Rating','Resist Rating','Armor','Frost Mastery','Bleed Mastery','Execute Mastery','Fire Mastery','Holy Mastery','Lightning Mastery','Poison Mastery','Shadow Mastery','Thorns Mastery','Vampire Mastery'],
      fixedHealth: true, hasDefense: true
    },
    'Shoulders': {
      pool: ['Attack Power','Spell Power','Critical Rating','Crit Damage','Resist Rating','Armor','Frost Mastery','Bleed Mastery','Execute Mastery','Fire Mastery','Holy Mastery','Lightning Mastery','Poison Mastery','Shadow Mastery','Thorns Mastery','Vampire Mastery'],
      fixedHealth: true, hasDefense: true
    },
    'Amulet': {
      pool: ['Health','Attack Power','Spell Power','Critical Rating','Crit Damage','Resist Rating','Frost Mastery','Bleed Mastery','Execute Mastery','Fire Mastery','Holy Mastery','Lightning Mastery','Poison Mastery','Shadow Mastery','Thorns Mastery','Vampire Mastery'],
      fixedHealth: false, hasDefense: false
    },
    'Chest': {
      pool: ['Attack Power','Spell Power','Critical Rating','Crit Damage','Block Rating','Dodge Rating','Resist Rating','Armor','Frost Mastery','Bleed Mastery','Execute Mastery','Fire Mastery','Holy Mastery','Lightning Mastery','Poison Mastery','Shadow Mastery','Thorns Mastery','Vampire Mastery'],
      fixedHealth: true, hasDefense: true
    },
    'Bracers': {
      pool: ['Health','Attack Power','Spell Power','Critical Rating','Crit Damage','Block Rating','Dodge Rating','Resist Rating','Armor','Frost Mastery','Bleed Mastery','Execute Mastery','Fire Mastery','Holy Mastery','Lightning Mastery','Poison Mastery','Shadow Mastery','Thorns Mastery','Vampire Mastery'],
      fixedHealth: false, hasDefense: true
    },
    'Gloves': {
      pool: ['Health','Attack Power','Spell Power','Critical Rating','Crit Damage','Block Rating','Dodge Rating','Resist Rating','Armor','Frost Mastery','Bleed Mastery','Execute Mastery','Fire Mastery','Holy Mastery','Lightning Mastery','Poison Mastery','Shadow Mastery','Thorns Mastery','Vampire Mastery','Life Steal Rating','Attack Speed Rating'],
      fixedHealth: false, hasDefense: true
    },
    'Waist': {
      pool: ['Health','Attack Power','Spell Power','Critical Rating','Crit Damage','Block Rating','Dodge Rating','Resist Rating','Armor','Frost Mastery','Bleed Mastery','Execute Mastery','Fire Mastery','Holy Mastery','Lightning Mastery','Poison Mastery','Shadow Mastery','Thorns Mastery','Vampire Mastery'],
      fixedHealth: false, hasDefense: true
    },
    'Legs': {
      pool: ['Attack Power','Spell Power','Critical Rating','Crit Damage','Block Rating','Dodge Rating','Resist Rating','Armor','Frost Mastery','Bleed Mastery','Execute Mastery','Fire Mastery','Holy Mastery','Lightning Mastery','Poison Mastery','Shadow Mastery','Thorns Mastery','Vampire Mastery'],
      fixedHealth: true, hasDefense: true
    },
    'Boots': {
      pool: ['Health','Attack Power','Spell Power','Critical Rating','Crit Damage','Block Rating','Dodge Rating','Resist Rating','Armor','Frost Mastery','Bleed Mastery','Execute Mastery','Fire Mastery','Holy Mastery','Lightning Mastery','Poison Mastery','Shadow Mastery','Thorns Mastery','Vampire Mastery'],
      fixedHealth: false, hasDefense: true
    },
    'Ring': {
      pool: ['Health','Attack Power','Spell Power','Critical Rating','Crit Damage','Resist Rating','Frost Mastery','Bleed Mastery','Execute Mastery','Fire Mastery','Holy Mastery','Lightning Mastery','Poison Mastery','Shadow Mastery','Thorns Mastery','Vampire Mastery','Life Steal Rating','Attack Speed Rating'],
      fixedHealth: false, hasDefense: false
    },
    'Trinket': {
      pool: ['Health','Attack Power','Spell Power','Critical Rating','Crit Damage','Resist Rating','Frost Mastery','Bleed Mastery','Execute Mastery','Fire Mastery','Holy Mastery','Lightning Mastery','Poison Mastery','Shadow Mastery','Thorns Mastery','Vampire Mastery'],
      fixedHealth: false, hasDefense: false
    },
    'Main Hand': {
      pool: ['Health','Attack Power','Spell Power','Critical Rating','Crit Damage','Resist Rating','Frost Mastery','Bleed Mastery','Execute Mastery','Fire Mastery','Holy Mastery','Lightning Mastery','Poison Mastery','Shadow Mastery','Thorns Mastery','Vampire Mastery','Life Steal Rating','Attack Speed Rating'],
      fixedHealth: false, hasDefense: false
    },
    'Off Hand': {
      pool: ['Health','Attack Power','Spell Power','Critical Rating','Crit Damage','Resist Rating','Armor','Frost Mastery','Bleed Mastery','Execute Mastery','Fire Mastery','Holy Mastery','Lightning Mastery','Poison Mastery','Shadow Mastery','Thorns Mastery','Vampire Mastery'],
      fixedHealth: false, hasDefense: true
    }
  };

  function getAffixPoolInfo(type){
    return AFFIX_POOL[type] || { pool: [], fixedHealth: false, hasDefense: false };
  }

  // Admin-editable override for AFFIX_POOL[type].pool ONLY - fixedHealth/
  // hasDefense are intentionally never touched by this (see
  // server/default-affix-pools.js for why: they control affix SLOT
  // COUNT, not just which names are selectable, and editing them from
  // the admin panel isn't supported). Runs once on page load (see
  // fetchAffixPoolsFromServer() call in 09-app-init.js) and again
  // whenever the admin saves a change on the Affix Pools editor
  // (10-access-panel.js) so every open tab picks up the new pool
  // without a refresh.
  async function fetchAffixPoolsFromServer(){
    try{
      const res = await fetch('/api/affix-pools');
      if(!res.ok) throw new Error('Bad response: ' + res.status);
      const parsed = await res.json();
      const pools = parsed && parsed.pools;
      if(pools && typeof pools === 'object'){
        Object.keys(AFFIX_POOL).forEach(type => {
          if(Array.isArray(pools[type])) AFFIX_POOL[type].pool = pools[type];
        });
      }
    } catch(e){
      console.error('Failed to load affix pools from server, using built-in defaults.', e);
    }
    // The Craft form's affix dropdowns are built from AFFIX_POOL at
    // render time, so a pool that changed after the form was already
    // open needs an explicit re-render to actually show the new list.
    // Only auto-refresh the currently-rendered affix dropdowns if the
    // form is still empty (no item type chosen yet) - this fetch
    // resolves asynchronously shortly after page load, and forcibly
    // rebuilding renderAffixes() while someone has already started
    // filling out a craft would silently wipe their in-progress affix
    // choices. If they've already picked a type, the freshly-fetched
    // pool still applies the next time they change type/rarity (both
    // call renderAffixes() themselves) or open the form fresh.
    const typeAlreadyChosen = typeInput && typeInput.value && matchFromList(ITEM_TYPES, typeInput.value);
    if(!typeAlreadyChosen && typeof renderAffixes === 'function') renderAffixes();
  }

  // Affix values, Defense and Score: see 02a-game-item-formulas.js.

  function parseDepthValue(raw){
    const cleaned = (raw || '').toString().trim().replace(/[^\d.,-]/g, '').replace(',', '.');
    if(cleaned === '') return null;
    const num = parseFloat(cleaned);
    return isNaN(num) ? null : num;
  }

  // ---- LEGENDARY / MYTHIC named items, keyed by ITEM_TYPES value ----
  // This is only the FACTORY DEFAULT catalog. The live, editable catalog
  // (LEGEND_MYTHIC_CATALOG below) is loaded from localStorage if present,
  // and can be edited from Options -> Database once logged in.
  const DEFAULT_LEGEND_MYTHIC_ITEMS_BY_TYPE = {
    'Helm': [
      { name: "Bone King's Crown", rarity: 'Legendary', effect: 'SHATTER', element: 'frost', affixes: ['Health', 'Spell Power', 'Frost Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Crown of Eternal Flame', rarity: 'Legendary', effect: 'INFERNO', element: 'burn', affixes: ['Health', 'Spell Power', 'Fire Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Helm of the First Hunter', rarity: 'Legendary', effect: 'EXECUTE', element: 'execute', affixes: ['Health', 'Attack Power', 'Execute Mastery', 'Critical Rating', 'Armor', 'Defense'] },
      { name: 'Miasma Crown', rarity: 'Legendary', effect: 'MIASMA', element: 'poison', affixes: ['Health', 'Spell Power', 'Poison Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Crown of Gore', rarity: 'Legendary', effect: 'LACERATE', element: 'bleed', affixes: ['Health', 'Attack Power', 'Bleed Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Helm of Sanctuary', rarity: 'Legendary', effect: 'SANCTUARY', element: 'holy', affixes: ['Health', 'Spell Power', 'Holy Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Bloodfeast Crown', rarity: 'Legendary', effect: 'BLOODFEAST', element: 'vampire', affixes: ['Health', 'Attack Power', 'Vampire Mastery', 'Life Steal Rating', 'Armor', 'Defense'] },
      { name: 'Briar Crown', rarity: 'Legendary', effect: 'BRIARSKIN', element: 'thorns', affixes: ['Health', 'Attack Power', 'Thorns Mastery', 'Block Rating', 'Armor', 'Defense'] },
      { name: 'Crown of the Endless Winter', rarity: 'Mythic', effect: 'ABSOLUTE ZERO', element: 'frost', affixes: ['Health', 'Spell Power', 'Frost Mastery', 'Resist Rating', 'Armor', 'Defense'] }
    ],
    'Shoulders': [
      { name: 'Storm Mantle', rarity: 'Legendary', effect: 'OVERCHARGE', element: 'lightning', affixes: ['Health', 'Spell Power', 'Lightning Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Blooddrinker Pauldrons', rarity: 'Legendary', effect: 'BLOOD RUSH', element: 'bleed', affixes: ['Health', 'Attack Power', 'Bleed Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Void Shoulders', rarity: 'Legendary', effect: 'SHADOW ECHO', element: 'shadow', affixes: ['Health', 'Spell Power', 'Shadow Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Aegis Mantle', rarity: 'Legendary', effect: 'AEGIS', element: 'holy', affixes: ['Health', 'Spell Power', 'Holy Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Spike Mantle', rarity: 'Legendary', effect: 'SPIKE MANTLE', element: 'thorns', affixes: ['Health', 'Attack Power', 'Thorns Mastery', 'Block Rating', 'Armor', 'Defense'] },
      { name: "Titan's Burden", rarity: 'Mythic', effect: 'COLOSSUS', element: 'neutral', affixes: ['Health', 'Spell Power', 'Resist Rating', 'Armor', 'Attack Power', 'Defense'] }
    ],
    'Chest': [
      { name: 'Hollow Plate of Silence', rarity: 'Legendary', effect: 'THORNS', element: 'thorns', affixes: ['Health', 'Attack Power', 'Thorns Mastery', 'Block Rating', 'Armor', 'Defense'] },
      { name: 'Infernal Chestguard', rarity: 'Legendary', effect: 'LIVING FIRE', element: 'burn', affixes: ['Health', 'Spell Power', 'Fire Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Frostwoven Robe', rarity: 'Legendary', effect: 'ICE ARMOR', element: 'frost', affixes: ['Health', 'Spell Power', 'Frost Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: "Conductor's Plate", rarity: 'Legendary', effect: 'STORMHEART', element: 'lightning', affixes: ['Health', 'Spell Power', 'Lightning Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Plagueheart Carapace', rarity: 'Legendary', effect: 'PLAGUEHEART', element: 'poison', affixes: ['Health', 'Spell Power', 'Poison Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Sanguine Plate', rarity: 'Legendary', effect: 'BLOODLUST', element: 'bleed', affixes: ['Health', 'Attack Power', 'Bleed Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Shroud of Ambush', rarity: 'Legendary', effect: 'AMBUSH', element: 'shadow', affixes: ['Health', 'Spell Power', 'Shadow Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Sanguine Cuirass', rarity: 'Legendary', effect: 'SANGUINE FURY', element: 'vampire', affixes: ['Health', 'Attack Power', 'Vampire Mastery', 'Life Steal Rating', 'Armor', 'Defense'] },
      { name: 'Heart of the Mountain', rarity: 'Mythic', effect: 'UNBREAKABLE', element: 'holy', affixes: ['Health', 'Spell Power', 'Holy Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Cuirass of the Bloodhunt', rarity: 'Mythic', effect: 'BLOODHUNT', element: 'execute', affixes: ['Health', 'Attack Power', 'Execute Mastery', 'Critical Rating', 'Armor', 'Defense'] }
    ],
    'Bracers': [
      { name: 'Venom Wraps', rarity: 'Legendary', effect: 'TOXIC', element: 'poison', affixes: ['Spell Power', 'Poison Mastery', 'Health', 'Armor', 'Defense'] },
      { name: 'Execution Bindings', rarity: 'Legendary', effect: 'FINISHER', element: 'execute', affixes: ['Attack Power', 'Execute Mastery', 'Critical Rating', 'Armor', 'Defense'] },
      { name: 'Arcane Cuffs', rarity: 'Legendary', effect: 'SPELL SURGE', element: 'neutral', affixes: ['Spell Power', 'Health', 'Armor', 'Attack Power', 'Defense'] },
      { name: 'Timebinder Wraps', rarity: 'Mythic', effect: 'TEMPORAL LOOP', element: 'neutral', affixes: ['Spell Power', 'Health', 'Armor', 'Attack Power', 'Defense'] }
    ],
    'Gloves': [
      { name: 'Gloves of Embers', rarity: 'Legendary', effect: 'IGNITE', element: 'burn', affixes: ['Spell Power', 'Fire Mastery', 'Health', 'Armor', 'Defense'] },
      { name: 'Frozen Fingers', rarity: 'Legendary', effect: 'ICE LANCE', element: 'frost', affixes: ['Spell Power', 'Frost Mastery', 'Health', 'Armor', 'Defense'] },
      { name: 'Assassin Gloves', rarity: 'Legendary', effect: 'PRECISION', element: 'crit', affixes: ['Spell Power', 'Critical Rating', 'Crit Damage', 'Armor', 'Defense'] },
      { name: 'Voltaic Gauntlets', rarity: 'Legendary', effect: 'VOLTAIC TOUCH', element: 'lightning', affixes: ['Spell Power', 'Lightning Mastery', 'Attack Speed Rating', 'Armor', 'Defense'] },
      { name: 'Bile-Tipped Gauntlets', rarity: 'Legendary', effect: 'BILE TOUCH', element: 'poison', affixes: ['Spell Power', 'Poison Mastery', 'Health', 'Armor', 'Defense'] },
      { name: 'Gauntlets of Mercy', rarity: 'Legendary', effect: 'LAY ON HANDS', element: 'holy', affixes: ['Spell Power', 'Holy Mastery', 'Health', 'Armor', 'Defense'] },
      { name: 'Nightshackle Gauntlets', rarity: 'Legendary', effect: 'NIGHTFALL', element: 'shadow', affixes: ['Spell Power', 'Shadow Mastery', 'Dodge Rating', 'Armor', 'Defense'] },
      { name: 'Wardbreaker Gauntlets', rarity: 'Legendary', effect: 'WARDBREAKER', element: 'execute', affixes: ['Attack Power', 'Execute Mastery', 'Critical Rating', 'Armor', 'Defense'] },
      { name: 'Vampiric Grasp', rarity: 'Legendary', effect: 'VAMPIRIC TOUCH', element: 'vampire', affixes: ['Attack Power', 'Vampire Mastery', 'Life Steal Rating', 'Armor', 'Defense'] },
      { name: 'Razorwire Gauntlets', rarity: 'Legendary', effect: 'RAZORWIRE', element: 'thorns', affixes: ['Attack Power', 'Thorns Mastery', 'Block Rating', 'Armor', 'Defense'] },
      { name: 'Hands of Infinity', rarity: 'Mythic', effect: 'OVERLOAD', element: 'shadow', affixes: ['Spell Power', 'Shadow Mastery', 'Dodge Rating', 'Armor', 'Defense'] }
    ],
    'Waist': [
      { name: 'Girdle of the Bulwark', rarity: 'Legendary', effect: 'IRONBOUND', element: 'holy', affixes: ['Spell Power', 'Holy Mastery', 'Health', 'Armor', 'Defense'] },
      { name: 'Phantom Cord', rarity: 'Legendary', effect: 'EVASIVE FLOW', element: 'shadow', affixes: ['Spell Power', 'Shadow Mastery', 'Health', 'Armor', 'Defense'] },
      { name: "Warlord's Belt", rarity: 'Legendary', effect: 'RETRIBUTION', element: 'thorns', affixes: ['Attack Power', 'Thorns Mastery', 'Block Rating', 'Armor', 'Defense'] },
      { name: 'First Blood Cord', rarity: 'Mythic', effect: 'FIRST BLOOD', element: 'crit', affixes: ['Spell Power', 'Critical Rating', 'Crit Damage', 'Armor', 'Defense'] }
    ],
    'Legs': [
      { name: 'Stormborn Legguards', rarity: 'Legendary', effect: 'STATIC', element: 'lightning', affixes: ['Health', 'Spell Power', 'Lightning Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Gravewalker Leggings', rarity: 'Legendary', effect: 'NECROTIC', element: 'poison', affixes: ['Health', 'Spell Power', 'Poison Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Flamestride Pants', rarity: 'Legendary', effect: 'COMBUSTION', element: 'burn', affixes: ['Health', 'Spell Power', 'Fire Mastery', 'Resist Rating', 'Armor', 'Defense'] },
      { name: 'Shadowmarked Leggings', rarity: 'Legendary', effect: 'AFTERMATH', element: 'shadow', affixes: ['Health', 'Spell Power', 'Shadow Mastery', 'Dodge Rating', 'Armor', 'Defense'] },
      { name: 'Chrono Legguards', rarity: 'Mythic', effect: 'TIME DILATION', element: 'neutral', affixes: ['Health', 'Spell Power', 'Resist Rating', 'Armor', 'Attack Power', 'Defense'] }
    ],
    'Boots': [
      { name: 'Frostwalkers', rarity: 'Legendary', effect: 'GLACIAL STEP', element: 'frost', affixes: ['Spell Power', 'Frost Mastery', 'Health', 'Armor', 'Defense'] },
      { name: 'Ash Boots', rarity: 'Legendary', effect: 'HOT PURSUIT', element: 'burn', affixes: ['Spell Power', 'Fire Mastery', 'Health', 'Armor', 'Defense'] },
      { name: 'Silent Boots', rarity: 'Legendary', effect: 'SHADOWSTEP', element: 'shadow', affixes: ['Spell Power', 'Shadow Mastery', 'Dodge Rating', 'Armor', 'Defense'] },
      { name: 'Crimson Greaves', rarity: 'Legendary', effect: 'FRENZY', element: 'bleed', affixes: ['Attack Power', 'Bleed Mastery', 'Health', 'Armor', 'Defense'] },
      { name: 'Bulwark Greaves', rarity: 'Legendary', effect: 'BULWARK', element: 'holy', affixes: ['Spell Power', 'Holy Mastery', 'Health', 'Armor', 'Defense'] },
      { name: 'Greaves of the Final Blow', rarity: 'Legendary', effect: 'FLURRY', element: 'execute', affixes: ['Attack Power', 'Execute Mastery', 'Critical Rating', 'Armor', 'Defense'] },
      { name: 'Bloodthrill Treads', rarity: 'Legendary', effect: 'BLOODTHRILL', element: 'vampire', affixes: ['Attack Power', 'Vampire Mastery', 'Life Steal Rating', 'Armor', 'Defense'] },
      { name: 'Ironbark Greaves', rarity: 'Legendary', effect: 'IRONBARK', element: 'thorns', affixes: ['Attack Power', 'Thorns Mastery', 'Block Rating', 'Armor', 'Defense'] },
      { name: 'Boots of Acceleration', rarity: 'Mythic', effect: 'RELENTLESS', element: 'neutral', affixes: ['Spell Power', 'Health', 'Armor', 'Attack Power', 'Defense'] }
    ],
    'Amulet': [
      { name: 'Stormborn Charm', rarity: 'Legendary', effect: 'THUNDERCALL', element: 'lightning', affixes: ['Spell Power', 'Lightning Mastery', 'Attack Speed Rating', 'Attack Power'] },
      { name: 'Ancient Charm', rarity: 'Legendary', effect: 'ARCANE POWER', element: 'neutral', affixes: ['Spell Power', 'Health', 'Attack Power', 'Critical Rating'] },
      { name: 'Crimson Charm', rarity: 'Legendary', effect: 'BLOOD MAGIC', element: 'vampire', affixes: ['Attack Power', 'Vampire Mastery', 'Life Steal Rating', 'Health'] },
      { name: 'Beacon of Hope', rarity: 'Legendary', effect: 'BEACON', element: 'holy', affixes: ['Spell Power', 'Holy Mastery', 'Health', 'Attack Power'] },
      { name: 'Veilwalk Charm', rarity: 'Legendary', effect: 'VEILWALK', element: 'shadow', affixes: ['Spell Power', 'Shadow Mastery', 'Health', 'Attack Power'] },
      { name: 'Pendant of the Prey', rarity: 'Legendary', effect: 'DEATH MARK', element: 'execute', affixes: ['Attack Power', 'Execute Mastery', 'Critical Rating', 'Health'] },
      { name: 'Living Briar', rarity: 'Legendary', effect: 'LIVING BRIAR', element: 'thorns', affixes: ['Attack Power', 'Thorns Mastery', 'Armor', 'Health'] },
      { name: 'Soul Prism', rarity: 'Mythic', effect: 'ELEMENTAL ASCENSION', element: 'neutral', affixes: ['Spell Power', 'Health', 'Attack Power', 'Critical Rating'] }
    ],
    'Ring': [
      { name: 'Frozen Band', rarity: 'Legendary', effect: 'DEEP FREEZE', element: 'frost', affixes: ['Spell Power', 'Frost Mastery', 'Health', 'Attack Power'] },
      { name: 'Burning Ring', rarity: 'Legendary', effect: 'SCORCH', element: 'burn', affixes: ['Spell Power', 'Fire Mastery', 'Health', 'Attack Power'] },
      { name: 'Poison Ring', rarity: 'Legendary', effect: 'DECAY', element: 'poison', affixes: ['Spell Power', 'Poison Mastery', 'Health', 'Attack Power'] },
      { name: 'Serrated Band', rarity: 'Legendary', effect: 'SERRATED EDGE', element: 'bleed', affixes: ['Attack Power', 'Bleed Mastery', 'Health', 'Spell Power'] },
      { name: 'Void Band', rarity: 'Legendary', effect: 'VOID STRIKE', element: 'shadow', affixes: ['Spell Power', 'Shadow Mastery', 'Health', 'Attack Power'] },
      { name: 'Ring of Eternity', rarity: 'Mythic', effect: 'INFINITE LOOP', element: 'shadow', affixes: ['Spell Power', 'Shadow Mastery', 'Health', 'Attack Power'] },
      { name: 'Vampire Band', rarity: 'Legendary', effect: 'LEECH', element: 'vampire', affixes: ['Attack Power', 'Vampire Mastery', 'Life Steal Rating', 'Health'] },
      { name: 'Holy Ring', rarity: 'Legendary', effect: 'DIVINE LIGHT', element: 'holy', affixes: ['Spell Power', 'Holy Mastery', 'Health', 'Attack Power'] },
      { name: 'Thunder Ring', rarity: 'Legendary', effect: 'SHOCK OVERCHARGE', element: 'lightning', affixes: ['Spell Power', 'Lightning Mastery', 'Attack Speed Rating', 'Attack Power'] },
      { name: 'Band of the Kill', rarity: 'Legendary', effect: 'HUNT FOCUS', element: 'execute', affixes: ['Attack Power', 'Execute Mastery', 'Critical Rating', 'Health'] },
      { name: 'Exsanguinate Band', rarity: 'Legendary', effect: 'EXSANGUINATE', element: 'vampire', affixes: ['Attack Power', 'Vampire Mastery', 'Life Steal Rating', 'Health'] },
      { name: 'Ring of Chaos', rarity: 'Mythic', effect: 'CHAOS THEORY', element: 'shadow', affixes: ['Spell Power', 'Shadow Mastery', 'Health', 'Attack Power'] },
      { name: 'Iron Will Band', rarity: 'Mythic', effect: 'IRON WILL', element: 'neutral', affixes: ['Spell Power', 'Health', 'Attack Power', 'Critical Rating'] }
    ],
    'Trinket': [
      { name: 'Frozen Crystal', rarity: 'Legendary', effect: 'ICE NOVA', element: 'frost', affixes: ['Spell Power', 'Frost Mastery', 'Health', 'Attack Power'] },
      { name: 'Burning Ember', rarity: 'Legendary', effect: 'METEOR CORE', element: 'burn', affixes: ['Spell Power', 'Fire Mastery', 'Health', 'Attack Power'] },
      { name: 'Poison Idol', rarity: 'Legendary', effect: 'VENOM SURGE', element: 'poison', affixes: ['Spell Power', 'Poison Mastery', 'Health', 'Attack Power'] },
      { name: 'Adrenaline Idol', rarity: 'Legendary', effect: 'ADRENALINE', element: 'bleed', affixes: ['Attack Power', 'Bleed Mastery', 'Health', 'Spell Power'] },
      { name: 'Consecrated Relic', rarity: 'Legendary', effect: 'CONSECRATION', element: 'holy', affixes: ['Spell Power', 'Holy Mastery', 'Health', 'Attack Power'] },
      { name: 'Eye of Creation', rarity: 'Mythic', effect: 'GENESIS', element: 'shadow', affixes: ['Spell Power', 'Shadow Mastery', 'Health', 'Attack Power'] },
      { name: 'Blood Relic', rarity: 'Legendary', effect: 'HEMORRHAGE', element: 'bleed', affixes: ['Attack Power', 'Bleed Mastery', 'Health', 'Spell Power'] },
      { name: 'Arcane Orb', rarity: 'Legendary', effect: 'ARCANE ECHO', element: 'neutral', affixes: ['Spell Power', 'Health', 'Attack Power', 'Critical Rating'] },
      { name: 'Storm Totem', rarity: 'Legendary', effect: 'TEMPEST', element: 'lightning', affixes: ['Spell Power', 'Lightning Mastery', 'Attack Speed Rating', 'Attack Power'] },
      { name: 'Relic of the Last Breath', rarity: 'Legendary', effect: 'OVERKILL', element: 'execute', affixes: ['Attack Power', 'Execute Mastery', 'Critical Rating', 'Health'] },
      { name: 'Orb of Destiny', rarity: 'Mythic', effect: 'FATE', element: 'crit', affixes: ['Spell Power', 'Critical Rating', 'Crit Damage', 'Health'] }
    ],
    'Main Hand': [
      { name: 'Crimson Sword of Frost', rarity: 'Legendary', effect: 'SHATTER STRIKE', element: 'frost', affixes: ['Attack Power', 'Frost Mastery', 'Critical Rating', 'Crit Damage'] },
      { name: 'Infernal Blade', rarity: 'Legendary', effect: 'HELLFIRE', element: 'burn', affixes: ['Attack Power', 'Fire Mastery', 'Critical Rating', 'Crit Damage'] },
      { name: 'Venom Fang', rarity: 'Legendary', effect: 'DEADLY TOXIN', element: 'poison', affixes: ['Attack Power', 'Poison Mastery', 'Critical Rating', 'Crit Damage'] },
      { name: 'Stormbreaker Blade', rarity: 'Legendary', effect: 'STORMBLADE', element: 'lightning', affixes: ['Attack Power', 'Lightning Mastery', 'Critical Rating', 'Crit Damage'] },
      { name: 'Bloodletter', rarity: 'Legendary', effect: 'OPEN WOUNDS', element: 'bleed', affixes: ['Attack Power', 'Bleed Mastery', 'Critical Rating', 'Crit Damage'] },
      { name: "Headsman's Blade", rarity: 'Legendary', effect: 'COUP DE GRACE', element: 'execute', affixes: ['Attack Power', 'Execute Mastery', 'Critical Rating', 'Crit Damage'] },
      { name: 'Crimson Fang', rarity: 'Legendary', effect: 'CRIMSON STRIKE', element: 'vampire', affixes: ['Attack Power', 'Vampire Mastery', 'Life Steal Rating', 'Crit Damage'] },
      { name: 'Thornlance', rarity: 'Legendary', effect: 'THORNLANCE', element: 'thorns', affixes: ['Attack Power', 'Thorns Mastery', 'Armor', 'Crit Damage'] },
      { name: 'Worldbreaker', rarity: 'Mythic', effect: 'ANNIHILATION', element: 'execute', affixes: ['Attack Power', 'Execute Mastery', 'Critical Rating', 'Crit Damage'] },
      { name: 'Blade of the Apex', rarity: 'Mythic', effect: 'APEX PREDATOR', element: 'execute', affixes: ['Attack Power', 'Execute Mastery', 'Critical Rating', 'Crit Damage'] }
    ],
    'Off Hand': [
      { name: 'Arcane Tome', rarity: 'Legendary', effect: 'SPELLCHAIN', element: 'neutral', affixes: ['Spell Power', 'Health', 'Armor', 'Attack Power', 'Defense'] },
      { name: 'Ice Shield', rarity: 'Legendary', effect: 'FROZEN WALL', element: 'frost', affixes: ['Spell Power', 'Frost Mastery', 'Health', 'Armor', 'Defense'] },
      { name: 'Blood Shield', rarity: 'Legendary', effect: 'LAST STAND', element: 'holy', affixes: ['Spell Power', 'Holy Mastery', 'Health', 'Armor', 'Defense'] },
      { name: 'Mirror of Worlds', rarity: 'Mythic', effect: 'REFLECTION', element: 'shadow', affixes: ['Spell Power', 'Shadow Mastery', 'Health', 'Armor', 'Defense'] }
    ]
  };

  // ---- CATALOG: flat, editable list built from the defaults above ----
  const CATALOG_STORAGE_KEY = 'justbuild_legendMythicCatalog_v1';
  let catalogIdCounter = 0;

  function generateCatalogId(){
    return 'item-' + Date.now().toString(36) + '-' + (++catalogIdCounter);
  }

  // Effect descriptions shown in the Database editor and used to prefill
  // the Craft form are sourced LIVE from GLOSSARY_DATA (Legendary + Mythic
  // chapters), keyed by item name. There is no separate copy to maintain
  // edit an entry in GLOSSARY_DATA and the Database (and Craft form) will
  // automatically pick up the change the next time it's rendered.
  let _effectDescriptionsByItemName = null;

  function buildEffectDescriptionsFromGlossary(){
    const map = {};
    (GLOSSARY_DATA.legendary || []).forEach(it => {
      map[it.item] = { summary: it.summary || '', mechanics: it.mechanics || '' };
    });
    (GLOSSARY_DATA.mythic || []).forEach(it => {
      map[it.item] = { summary: it.summary || '', mechanics: it.mechanics || '' };
    });
    (GLOSSARY_DATA.variants || []).forEach(it => {
      map[it.item] = { summary: it.summary || '', mechanics: it.mechanics || '' };
    });
    return map;
  }

  function getEffectDescription(name){
    // Built lazily (and cached) on first use - by then GLOSSARY_DATA has
    // already been initialized further down this same script.
    if(!_effectDescriptionsByItemName){
      _effectDescriptionsByItemName = buildEffectDescriptionsFromGlossary();
    }
    return _effectDescriptionsByItemName[name] || null;
  }


  // Turns an ALL-CAPS effect key ("BLOOD RUSH") into Title Case ("Blood Rush")
  // for display in the Craft form's "Effect - Name" field.
  function formatEffectName(raw){
    return (raw || '')
      .toLowerCase()
      .split(' ')
      .filter(Boolean)
      .map(w => w.charAt(0).toUpperCase() + w.slice(1))
      .join(' ');
  }

  // Combines a glossary entry's summary + mechanics into the plain text
  // that goes in the Craft form's "Effect - Description" textarea.
  function composeEffectDescription(desc){
    if(!desc) return '';
    const parts = [desc.summary, desc.mechanics].filter(Boolean);
    return parts.join('\n\n');
  }

  // Legendary/Mythic catalog items use the same slot layout as the Craft
  // form: [optional fixed Health] + rollable affix slots (flat count from
  // AFFIX_TABLE.legendary, independent of type) + [optional fixed Defense].
  function getCatalogAffixSlots(type){
    const poolInfo = getAffixPoolInfo(type);
    const rollableCount = AFFIX_TABLE.legendary || 0;
    const slots = [];
    if(poolInfo.fixedHealth) slots.push({ kind: 'fixed', value: 'Health' });
    for(let i = 0; i < rollableCount; i++) slots.push({ kind: 'rollable' });
    if(poolInfo.hasDefense) slots.push({ kind: 'fixed', value: 'Defense' });
    return slots;
  }

  function getCatalogAffixCount(type){
    return getCatalogAffixSlots(type).length;
  }

  // Pads/trims an affixes array to match the expected slot layout for the
  // type, so catalog entries always carry the right number of affix slots
  // (with Health/Defense pinned in place) even after the type changes or
  // after loading older saved data.
  function normalizeCatalogAffixes(rawAffixes, type){
    const slots = getCatalogAffixSlots(type);
    const source = Array.isArray(rawAffixes) ? rawAffixes : [];
    return slots.map((slot, i) => {
      if(slot.kind === 'fixed') return slot.value;
      return typeof source[i] === 'string' ? source[i] : '';
    });
  }

  // Layout mirrors renderAffixes(): [optional fixed Health] + rollable
  // slots (count depends on the item's rarity) + [optional fixed Defense].
  // Used to tell rollable affix slots apart from locked ones (Health/Defense)
  // when checking an item for empty rolls.
  function getItemAffixSlots(item){
    const type = matchFromList(ITEM_TYPES, item.type);
    const rollableCount = type ? (getAffixTableForRarity(item.rarity) || 0) : 0;
    const poolInfo = getAffixPoolInfo(type);
    const slots = [];
    if(poolInfo.fixedHealth) slots.push({ kind: 'fixed' });
    for(let i = 0; i < rollableCount; i++) slots.push({ kind: 'rollable' });
    if(poolInfo.hasDefense) slots.push({ kind: 'fixed' });
    return slots;
  }

  function itemHasEmptyRollableAffix(item){
    const slots = getItemAffixSlots(item);
    const values = item.affixes || [];
    return slots.some((slot, i) => slot.kind === 'rollable' && !(values[i] || '').trim());
  }

  function buildDefaultCatalog(){
    const flat = [];
    Object.keys(DEFAULT_LEGEND_MYTHIC_ITEMS_BY_TYPE).forEach(type => {
      DEFAULT_LEGEND_MYTHIC_ITEMS_BY_TYPE[type].forEach(it => {
        flat.push({
          id: generateCatalogId(),
          name: it.name,
          type,
          rarity: it.rarity,
          effect: it.effect || '',
          element: it.element || '',
          affixes: normalizeCatalogAffixes(it.affixes, type)
        });
      });
    });
    // Legendary variants (Ancient / Cursed / Fused, 02b-legendary-variants.js)
    LEGENDARY_VARIANTS.forEach(v => {
      flat.push({
        id: generateCatalogId(), name: v.name, type: v.type, rarity: 'Legendary',
        effect: v.effect, element: v.element, affixes: normalizeCatalogAffixes(v.affixes, v.type)
      });
    });
    return flat;
  }

  // ---- CATALOG: now served from Postgres via /api/catalog instead of
  // localStorage. The catalog used to be available synchronously on page
  // load (localStorage.getItem is instant); a network fetch is not, so
  // the app starts with an empty catalog and re-renders the views that
  // depend on it once the real data arrives. Anything that wants to
  // react to the catalog becoming available should push a callback onto
  // CATALOG_READY_HOOKS - see registerCatalogReadyHook() below.
  const CATALOG_READY_HOOKS = [];
  function registerCatalogReadyHook(fn){
    CATALOG_READY_HOOKS.push(fn);
  }

  function normalizeServerCatalogItem(it){
    const type = it.type || ITEM_TYPES[0];
    return {
      id: it.id || generateCatalogId(),
      name: it.name || '',
      type,
      rarity: (it.rarity === 'Mythic') ? 'Mythic' : 'Legendary',
      effect: it.effect || '',
      element: it.element || '',
      affixes: normalizeCatalogAffixes(it.affixes, type)
    };
  }

  async function fetchCatalogFromServer(){
    try{
      const res = await fetch('/api/catalog');
      if(!res.ok) throw new Error('Bad response: ' + res.status);
      const parsed = await res.json();
      if(Array.isArray(parsed) && parsed.length){
        LEGEND_MYTHIC_CATALOG = parsed.map(normalizeServerCatalogItem);
      } else {
        LEGEND_MYTHIC_CATALOG = buildDefaultCatalog();
      }
    } catch(e){
      console.error('Failed to load catalog from server, falling back to built-in defaults.', e);
      LEGEND_MYTHIC_CATALOG = buildDefaultCatalog();
    }
    CATALOG_READY_HOOKS.forEach(fn => {
      try{ fn(); } catch(e){ console.error(e); }
    });
  }

  // saveCatalog() (PUT /api/catalog) lives in the admin-only
  // js-admin/07-database-page.js, its only caller.

  // Populated once fetchCatalogFromServer() resolves (kicked off from
  // 09-app-init.js so every module has finished registering its hooks
  // first). Starts empty so code that runs during initial script
  // evaluation doesn't crash on an undefined catalog.
  let LEGEND_MYTHIC_CATALOG = [];

  function getLegendMythicItems(rawType, rawRarity){
    const type = matchFromList(ITEM_TYPES, rawType);
    // All rarities: Legendary / Mythic are not free-craft picks
    // (SELECTABLE_RARITIES), but they are exactly what this looks up.
    const rarity = matchFromList(RARITIES, rawRarity);
    if(!type || (rarity !== 'Legendary' && rarity !== 'Mythic')) return [];
    return LEGEND_MYTHIC_CATALOG.filter(it => it.type === type && it.rarity === rarity);
  }

  function findLegendMythicItem(rawType, rawRarity, name){
    const matches = getLegendMythicItems(rawType, rawRarity);
    const needle = (name || '').trim().toLowerCase();
    return matches.find(it => it.name.toLowerCase() === needle) || null;
  }

  function matchFromList(list, raw){
    const needle = (raw || '').trim().toLowerCase();
    return list.find(item => item.toLowerCase() === needle) || null;
  }

  function getAffixTableForRarity(rawRarity){
    // Affix-count lookup is independent of whether a rarity is pickable in
    // the free-craft form - Legendary/Mythic still need their affix table
    // when loaded from the catalog or while editing an existing item.
    const rarity = matchFromList(RARITIES, rawRarity);
    if(!rarity) return null;
    const key = rarity.toLowerCase();
    return AFFIX_TABLE[key] || null;
  }

  // ---- CUSTOM COMBO (styled dropdown, matches site chrome) ----
  function buildCombo(wrapper, options, onSelect, disabledOptions){
    disabledOptions = disabledOptions || [];
    const input = wrapper.querySelector('.craft-input');
    const dropdown = wrapper.querySelector('.combo-dropdown');

    function getOptions(){
      if(wrapper.classList.contains('combo-plain')) return [];
      return typeof options === 'function' ? options() : options;
    }

    function renderOptions(filterText){
      const needle = (filterText || '').trim().toLowerCase();
      const currentOptions = getOptions();
      const filtered = currentOptions.filter(o => o.toLowerCase().includes(needle));

      if(currentOptions.length === 0){
        dropdown.innerHTML = '<div class="combo-empty">Custom field - type your own value</div>';
        return;
      }

      if(filtered.length === 0){
        dropdown.innerHTML = '<div class="combo-empty">No matches</div>';
        return;
      }

      const current = input.value.trim().toLowerCase();
      dropdown.innerHTML = filtered.map(o => {
        const isSelected = o.toLowerCase() === current;
        const isDisabled = disabledOptions.includes(o);
        const classes = ['combo-option'];
        if(isSelected) classes.push('selected');
        if(isDisabled) classes.push('disabled');
        // Only the rarity picker passes disabled options: Legendary and
        // Mythic are fixed catalogue items, made from the Legendary /
        // Mythic Items lists. "Locked" read as a paywall or a bug.
        const suffix = isDisabled ? ' <span class="combo-option-tag">From catalog</span>' : '';
        const hint = isDisabled ? ` data-disabled="true" title="Pick one from the ${o} Items list"` : '';
        return `<div class="${classes.join(' ')}" data-value="${o}"${hint}>${o}${suffix}</div>`;
      }).join('');
    }

    function openDropdown(){
      if(wrapper.classList.contains('combo-plain')) return;
      renderOptions(input.value);
      wrapper.classList.add('open');
    }

    function closeDropdown(){
      wrapper.classList.remove('open');
    }

    input.addEventListener('focus', openDropdown);
    input.addEventListener('click', openDropdown);

    input.addEventListener('input', () => {
      if(!wrapper.classList.contains('combo-plain')){
        renderOptions(input.value);
        wrapper.classList.add('open');
      }
      if(onSelect) onSelect(input.value, false);
    });

    dropdown.addEventListener('mousedown', (e) => {
      const opt = e.target.closest('.combo-option');
      if(!opt || opt.dataset.disabled === 'true') return;
      e.preventDefault();
      input.value = opt.dataset.value;
      closeDropdown();
      if(onSelect) onSelect(input.value, true);
    });

    input.addEventListener('keydown', (e) => {
      if(e.key === 'Escape') closeDropdown();
      if(e.key === 'Enter') closeDropdown();
    });

    document.addEventListener('click', (e) => {
      if(!wrapper.contains(e.target)) closeDropdown();
    });
  }

  // ---- CRAFT FORM: affixes, driven by Type + Rarity ----
  const affixList = document.getElementById('craft-affix-list');
  const typeInput = document.getElementById('craft-type');
  const rarityInput = document.getElementById('craft-rarity');
  const effectsContainer = document.getElementById('craft-effects');

  // Auto-expand the Legendary/Mythic effect description textarea so long
  // text is never clipped or forced to scroll - it just grows to fit.
  function autoGrowTextarea(el){
    if(!el) return;
    el.style.height = 'auto';
    // scrollHeight has no borders; the box is border-box, so add them or
    // the last line is cut by a couple of pixels.
    el.style.height = (el.scrollHeight + el.offsetHeight - el.clientHeight) + 'px';
  }
  // Text is often filled while the Items tab is hidden (picking an item
  // elsewhere, importing), where scrollHeight is 0, and the box's width
  // changes with the window: grow again whenever its width changes,
  // which includes the moment it is first shown.
  const textareaWidths = new WeakMap();
  const textareaResize = window.ResizeObserver ? new ResizeObserver(entries => {
    entries.forEach(({ target }) => {
      const w = target.clientWidth;
      if(!w || textareaWidths.get(target) === w) return;
      textareaWidths.set(target, w);
      autoGrowTextarea(target);
    });
  }) : null;
  function watchEffectTextarea(){
    const el = document.getElementById('craft-effect-description');
    if(el && textareaResize) textareaResize.observe(el);
  }

  effectsContainer.addEventListener('input', (e) => {
    if(e.target.classList && e.target.classList.contains('craft-effect-textarea')){
      autoGrowTextarea(e.target);
    }
  });

  const comboNameWrapper = document.getElementById('combo-name');

  buildCombo(comboNameWrapper, () => {
    return getLegendMythicItems(typeInput.value, rarityInput.value).map(it => it.name);
  });

  // Name is a free-typed field for Common/Rare/Epic - only Legendary/Mythic
  // get the catalog-driven dropdown, since only those rarities have a fixed
  // set of known item names to suggest.
  function updateNameFieldMode(){
    const rarity = matchFromList(SELECTABLE_RARITIES, rarityInput.value);
    const isLegendMythic = rarity === 'Legendary' || rarity === 'Mythic';
    comboNameWrapper.classList.toggle('combo-plain', !isLegendMythic);
    if(!isLegendMythic) comboNameWrapper.classList.remove('open');
    const reroll = document.getElementById('craft-name-reroll');
    if(reroll){
      const locked = typeof isCatalogLockedCraft !== 'undefined' && isCatalogLockedCraft;
      const anyRarity = matchFromList(RARITIES, rarityInput.value);
      reroll.style.display = (anyRarity === 'Legendary' || anyRarity === 'Mythic' || locked) ? 'none' : '';
    }
    if(typeof updateAffixRerollVisibility === 'function') updateAffixRerollVisibility();
  }

  function renderAffixes(){
    if(typeof updateAffixRerollVisibility === 'function') setTimeout(updateAffixRerollVisibility, 0);
    const type = matchFromList(ITEM_TYPES, typeInput.value);
    const rollableCount = type ? getAffixTableForRarity(rarityInput.value) : 0;

    affixList.innerHTML = '';

    if(!rollableCount){
      affixList.innerHTML = '<div class="craft-affix-empty">Select an item type and rarity to see affix slots.</div>';
      return;
    }

    const poolInfo = getAffixPoolInfo(type);
    // Layout: [optional fixed Health] + rollable affix slots + [optional fixed Defense].
    // rollableCount depends only on rarity (Common 2 / Rare 3 / Epic+ 4).
    // Health and Defense are separate fixed slots ADDED on top of that count
    // for the item types that have them.
    const slots = [];
    if(poolInfo.fixedHealth) slots.push({ kind: 'fixed', value: 'Health' });
    for(let i = 0; i < rollableCount; i++) slots.push({ kind: 'rollable' });
    if(poolInfo.hasDefense) slots.push({ kind: 'fixed', value: 'Defense' });

    let rollableIndex = 0;

    slots.forEach((slot, i) => {
      const field = document.createElement('div');
      field.className = 'craft-field craft-affix-field';
      field.dataset.affixIndex = String(i);

      if(slot.kind === 'fixed'){
        field.classList.add('craft-affix-fixed');
        field.innerHTML = `
          <label class="craft-label">Affix ${i + 1} <span class="craft-affix-locked-tag">Locked</span></label>
          <div class="craft-affix-row">
            <input type="text" class="craft-input craft-affix-value-input" placeholder="25000" disabled>
            <div class="craft-input craft-affix-input craft-affix-fixed-value" data-fixed-value="${slot.value}">${slot.value}</div>
          </div>
        `;
        affixList.appendChild(field);
        return;
      }

      const thisRollableIndex = rollableIndex++;
      field.innerHTML = `
        <label class="craft-label">Affix ${i + 1}</label>
        <div class="craft-affix-row">
          <input type="text" class="craft-input craft-affix-value-input" placeholder="25000" disabled>
          <div class="craft-combo" id="combo-affix-${i}">
            <input type="text" class="craft-input craft-affix-input" placeholder="Affix ${i + 1}..." autocomplete="off">
            <span class="combo-arrow">▾</span>
            <div class="combo-dropdown"></div>
          </div>
        </div>
        <button type="button" class="craft-affix-pick-btn">Reforge this</button>
      `;
      affixList.appendChild(field);

      // Options = this type's pool, minus whatever's already chosen in any
      // OTHER rollable affix slot on this item (each affix type can only
      // appear once per item).
      buildCombo(field.querySelector('.craft-combo'), () => {
        const chosenElsewhere = Array.from(document.querySelectorAll('.craft-affix-field:not(.craft-affix-fixed) .craft-affix-input'))
          .filter(inp => inp !== field.querySelector('.craft-affix-input'))
          .map(inp => inp.value.trim())
          .filter(Boolean);
        return poolInfo.pool.filter(a => !chosenElsewhere.includes(a));
      }, () => {
        // Picking (or typing) an affix name doesn't by itself recompute its
        // value - only Quality's own input handler did that before. If
        // Quality was already set BEFORE the affix was chosen, the value
        // field was stuck blank forever. Recompute here too so affix order
        // doesn't matter.
        if(typeof applyQualityToValues === 'function') applyQualityToValues();
      });

      field.querySelector('.craft-affix-pick-btn').addEventListener('click', () => {
        if(reforgeAffixIndex === i){
          setReforgePickableState(true); // clicked "Reforged" again -> pick a different one
        } else {
          setReforgeAffixTarget(i);
        }
      });
    });

    // If "Exact item" is on, freshly (re)rendered value fields must stay
    // unlocked for manual entry too - renderAffixes() rebuilds them from
    // scratch (disabled by default), so re-apply the checkbox's state here.
    if(exactItemCheckbox && exactItemCheckbox.checked){
      document.querySelectorAll('.craft-affix-value-input').forEach(input => {
        input.disabled = false;
        input.placeholder = 'exact value';
      });
    }

    // Typing directly into an affix's exact value must recompute Score
    // right away (Exact mode only - applyQualityToValues() never overwrites
    // these fields while exactMode is on, it only reads them back for the
    // Score formula, so it's safe to call on every keystroke here).
    document.querySelectorAll('.craft-affix-value-input').forEach(input => {
      input.addEventListener('input', () => {
        if(exactItemCheckbox && exactItemCheckbox.checked && typeof applyQualityToValues === 'function'){
          applyQualityToValues();
        }
      });
    });

    // Freshly (re)rendered affix slots start blank - fill them in right
    // away from whatever Quality value is currently set.
    if(typeof applyQualityToValues === 'function') applyQualityToValues();
  }

  // ---- CRAFT FORM: rarity-driven panel border + Legendary/Mythic effect fields ----
  function renderRarityState(){
    // Catalog-locked crafts (double-clicked catalog entry, or editing an
    // existing Legendary/Mythic item) legitimately carry a Legendary/Mythic
    // rarity even though that rarity is excluded from free-craft picking
    // match against the full list in that case so their effect fields still render.
    const rarity = isCatalogLockedCraft
      ? matchFromList(RARITIES, rarityInput.value)
      : matchFromList(SELECTABLE_RARITIES, rarityInput.value);
    const key = rarity ? rarity.toLowerCase() : null;

    if(key){
      craftPanel.setAttribute('data-rarity', key);
    } else {
      craftPanel.removeAttribute('data-rarity');
    }

    effectsContainer.innerHTML = '';

    if(key === 'legendary' || key === 'mythic'){
      const label = key === 'legendary' ? 'Legendary' : 'Mythic';
      effectsContainer.innerHTML = `
        <div class="craft-effect-field is-${key}">
          <label class="craft-label craft-effect-label is-${key}" for="craft-effect-name">${label} Effect - Name</label>
          <input type="text" id="craft-effect-name" class="craft-input" placeholder="e.g. Shatter">
          <label class="craft-label craft-effect-label is-${key}" for="craft-effect-description">${label} Effect - Description</label>
          <textarea id="craft-effect-description" class="craft-effect-textarea" placeholder="Describe what this effect does..."></textarea>
        </div>
        <div class="craft-effect-field is-${key}">
          <div class="craft-reforge-row">
            <input type="checkbox" id="craft-reforge" class="craft-reforge-checkbox">
            <label for="craft-reforge" class="craft-reforge-label">Reforge</label>
          </div>
          <p class="craft-reforge-hint">Swaps one affix from the reforge pool (added later).</p>
        </div>
        ${key === 'legendary' ? `<div class="craft-effect-field is-legendary craft-forged-field">
          <div class="craft-reforge-row">
            <input type="checkbox" id="craft-forged" class="craft-reforge-checkbox">
            <label for="craft-forged" class="craft-reforge-label">Forged</label>
          </div>
          <p class="craft-reforge-hint">Season 2 drop from map bosses: the same item at 95%+ Quality with a 15% stronger effect and a school prefix (Fireforged, Frostforged...).</p>
        </div>` : ''}
      `;
      const forgedEl = document.getElementById('craft-forged');
      if(forgedEl) forgedEl.addEventListener('change', () => {
        if(!forgedEl.checked){ try{ applyQualityToValues(); } catch(e){} return; }
        const q = parseFloat(String(qualityInput.value).replace(',', '.'));
        if(!(q >= 95)){
          qualityInput.value = '95';
          qualityInput.dispatchEvent(new Event('input', { bubbles: true }));
          qualityInput.dispatchEvent(new Event('blur'));
        }
        try{ applyQualityToValues(); } catch(e){ /* preview only */ }
      });
      if(typeof watchEffectTextarea === 'function') watchEffectTextarea();
    }
  }

  // ---- CRAFT FORM: auto Name (game rules) ----
  // Common / Rare / Epic get a name rolled the way the game names dropped
  // items (gameGenerateItemName in 02a-game-item-formulas.js): slot base
  // word + prefix, often "of …", themed by the item's mastery affixes.
  // Only fills the field while it is empty or still holds a name we
  // generated ourselves - once the person types their own name we leave
  // it alone. The dice button (#craft-name-reroll) always re-rolls.
  let isAutoFillingName = false;
  let autoFilledName = null;
  let autoFilledThemeKey = null;

  function craftFormAffixNames(){
    return Array.from(document.querySelectorAll('#craft-affix-list .craft-affix-field')).map(f => {
      const fixedEl = f.querySelector('.craft-affix-fixed-value');
      if(fixedEl) return (fixedEl.dataset.fixedValue || '').trim();
      const input = f.querySelector('.craft-affix-input');
      return input ? input.value.trim() : '';
    }).filter(Boolean);
  }

  function isGeneratedNameRarity(){
    const rarity = matchFromList(RARITIES, rarityInput.value);
    return rarity !== 'Legendary' && rarity !== 'Mythic';
  }

  function setAutoName(force){
    const type = matchFromList(ITEM_TYPES, typeInput.value);
    if(!type || !isGeneratedNameRarity()) return;
    if(typeof isCatalogLockedCraft !== 'undefined' && isCatalogLockedCraft) return;
    const current = nameInput.value.trim();
    if(!force && current !== '' && current !== autoFilledName) return;
    const affixes = craftFormAffixNames();
    const name = typeof gameGenerateItemName === 'function' ? gameGenerateItemName(type, affixes) : type;
    if(!name) return;
    isAutoFillingName = true;
    nameInput.value = name;
    isAutoFillingName = false;
    autoFilledName = name;
    autoFilledThemeKey = typeof gameNameThemeKey === 'function' ? gameNameThemeKey(affixes) : '';
  }

  function applyAutoNameForType(){
    setAutoName(false);
  }

  // re-roll an auto-filled name when the mastery affixes (its theme) change
  function refreshAutoNameForAffixes(){
    if(autoFilledName === null || nameInput.value.trim() !== autoFilledName) return;
    const key = typeof gameNameThemeKey === 'function' ? gameNameThemeKey(craftFormAffixNames()) : '';
    if(key !== autoFilledThemeKey) setAutoName(true);
  }

  buildCombo(document.getElementById('combo-type'), ITEM_TYPES, (value) => {
    renderAffixes();
    applyAutoNameForType(value);
  });

  buildCombo(document.getElementById('combo-rarity'), RARITIES, () => {
    renderAffixes();
    renderRarityState();
    updateNameFieldMode();
    applyAutoNameForType();
  }, DISABLED_RARITIES);

  const nameRerollBtn = document.getElementById('craft-name-reroll');
  if(nameRerollBtn){
    nameRerollBtn.addEventListener('click', () => {
      setAutoName(true);
      nameInput.focus();
    });
  }
  // ---- CRAFT FORM: roll affixes like a game drop (Common / Rare / Epic) ----
  // Fills the free affix slots from this type's pool with the game's odds
  // (gameRollAffixes). Picking affixes by hand works exactly as before.
  const affixRerollBtn = document.getElementById('craft-affix-reroll');
  function updateAffixRerollVisibility(){
    if(!affixRerollBtn) return;
    const anyRarity = matchFromList(RARITIES, rarityInput.value);
    const type = matchFromList(ITEM_TYPES, typeInput.value);
    const locked = typeof isCatalogLockedCraft !== 'undefined' && isCatalogLockedCraft;
    affixRerollBtn.style.display = (!type || !anyRarity || anyRarity === 'Legendary' || anyRarity === 'Mythic' || locked) ? 'none' : '';
  }
  if(affixRerollBtn){
    affixRerollBtn.addEventListener('click', () => {
      const type = matchFromList(ITEM_TYPES, typeInput.value);
      if(!type || typeof gameRollAffixes !== 'function') return;
      const inputs = Array.from(document.querySelectorAll('#craft-affix-list .craft-affix-field:not(.craft-affix-fixed) .craft-affix-input'))
        .filter(inp => !inp.disabled);
      if(!inputs.length) return;
      const rolled = gameRollAffixes(type, inputs.length, getAffixPoolInfo(type).pool);
      inputs.forEach((inp, i) => {
        inp.value = rolled[i] || '';
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        inp.dispatchEvent(new Event('change', { bubbles: true }));
      });
      if(typeof applyQualityToValues === 'function') applyQualityToValues();
      refreshAutoNameForAffixes();
    });
  }
  typeInput.addEventListener('change', updateAffixRerollVisibility);
  typeInput.addEventListener('input', updateAffixRerollVisibility);
  rarityInput.addEventListener('change', updateAffixRerollVisibility);
  rarityInput.addEventListener('input', updateAffixRerollVisibility);

  const affixListForNames = document.getElementById('craft-affix-list');
  if(affixListForNames){
    affixListForNames.addEventListener('change', refreshAutoNameForAffixes);
    affixListForNames.addEventListener('input', refreshAutoNameForAffixes);
  }

  updateNameFieldMode();

  // ---- CRAFT FORM: Quality field clamped to 70%-105% ----
  const qualityInput = document.getElementById('craft-quality');
  const scoreInput = document.getElementById('craft-score');

  // ---- CRAFT FORM: "Exact item" checkbox ----
  // Unchecked (default): affix values are auto-derived from Depth/Quality/
  // rarity as before, and Score uses the usual random-ratio formula.
  // Checked: affix value fields unlock so the item's real, already-known
  // exact values can be typed in, and Score is computed straight from those
  // values with the game's Score formula (gameItemScore).
  const exactItemCheckbox = document.getElementById('craft-exact-item');

  function setExactItemMode(enabled){
    document.querySelectorAll('.craft-affix-value-input').forEach(input => {
      input.disabled = !enabled;
      if(enabled) input.placeholder = 'exact value';
      else input.placeholder = '25000';
    });
    applyQualityToValues();
  }

  if(exactItemCheckbox){
    exactItemCheckbox.addEventListener('change', () => {
      setExactItemMode(exactItemCheckbox.checked);
    });
  }

  // ---- CRAFT FORM: "Exact" checkbox next to Score ----
  // Unchecked (default): Score stays disabled/read-only and auto-computed,
  // always computed with gameItemScore from the affix values shown.
  // Checked: the Score field itself unlocks so an already-known real value
  // can be typed straight in, overriding whatever would otherwise be
  // auto-computed. Independent of the "Exact item" (affixes) checkbox.
  const scoreExactCheckbox = document.getElementById('craft-score-exact');

  function setScoreExactMode(enabled){
    scoreInput.disabled = !enabled;
    scoreInput.placeholder = enabled ? 'exact value' : '25000';
    // Turning it back off hands Score back to auto-computation right away.
    if(!enabled && typeof applyQualityToValues === 'function') applyQualityToValues();
  }

  if(scoreExactCheckbox){
    scoreExactCheckbox.addEventListener('change', () => {
      setScoreExactMode(scoreExactCheckbox.checked);
    });
  }

  // Base value (placeholder) used for auto-calculating Affix values and
  // Score from Quality - e.g. Quality 70% -> 25000 * 0.70, Quality 105% ->
  // 25000 * 1.05, Quality 87,50% -> 25000 * 0.8750, etc.

  // Parses a Quality field value (accepts either "," or "." as the decimal
  // separator, with an optional trailing "%") into a plain number, e.g.
  // "87,50%" -> 87.5. Returns null if it isn't a valid number.
  function parseQualityNumber(raw){
    const cleaned = (raw || '').trim().replace('%', '').replace(',', '.');
    if(cleaned === '') return null;
    const num = parseFloat(cleaned);
    return isNaN(num) ? null : num;
  }

  // Recomputes every Affix value and the Score from the current
  // Depth / Quality / Rarity / Type / chosen-affixes state, per
  // affix_table.md:
  //   Affix value = ROUND((Depth * ratio) * (quality + 0.375*(1-quality)))
  //   Score value = Depth * ratio
  // where "ratio" is looked up per affix name + rarity (Crit Damage is a
  // flat "always" value regardless of Depth/Quality; Score's ratio is
  // random-rolled once per craft for Common/Rare/Legendary, fixed for
  // Epic/Mythic).
  function updateAffixTierBadges(){
    document.querySelectorAll('#craft-affix-list .craft-affix-tier').forEach(el => el.remove());
  }

  function applyQualityToValues(){
    try{ updateAffixTierBadges(); } catch(e){ /* visual only */ }
    const rarity = matchFromList(RARITIES, rarityInput.value);
    const rarityKey = rarity ? rarity.toLowerCase() : null;
    const type = matchFromList(ITEM_TYPES, typeInput.value);
    const poolInfo = getAffixPoolInfo(type);

    const depth = parseDepthValue(depthInput.value);
    const qNum = parseQualityNumber(qualityInput.value);
    const qFrac = qNum === null ? null : qNum / 100;

    const exactMode = !!(exactItemCheckbox && exactItemCheckbox.checked);

    const affixFields = Array.from(document.querySelectorAll('.craft-affix-field'));

    function fieldAffixName(field){
      const fixedEl = field.querySelector('.craft-affix-fixed-value');
      if(fixedEl) return (fixedEl.dataset.fixedValue || '').trim();
      const input = field.querySelector('.craft-affix-input');
      return input ? input.value.trim() : '';
    }

    const chosenNames = affixFields.map(fieldAffixName);
    const hasBothAttackAndSpell = chosenNames.includes('Attack Power') && chosenNames.includes('Spell Power');

    // In "Exact item" mode, affix value fields are unlocked for manual entry
    // (the person types in the item's real, already-known values) instead of
    // being auto-derived from Depth/Quality/rarity - so we skip overwriting
    // them here and only read them back further down for the Score formula.
    if(!exactMode){
      // Game formula (02a-game-item-formulas.js): value from the stat's
      // roll range for this rarity, Quality multiplier, loot budget of
      // the Depth and the affix tier of its slot (Legendary/Mythic).
      const catalogEntry = (rarityKey === 'legendary' || rarityKey === 'mythic') && typeof findLegendMythicItem === 'function'
        ? findLegendMythicItem(type, rarity, nameInput ? nameInput.value.trim() : '') : null;
      const tiers = gameAffixTiers(type, rarityKey, chosenNames, catalogEntry && catalogEntry.element, catalogEntry && catalogEntry.name);
      affixFields.forEach((field, i) => {
        const valueInput = field.querySelector('.craft-affix-value-input');
        if(!valueInput) return;

        const affixName = fieldAffixName(field);
        if(!affixName || !rarityKey || depth === null || qNum === null){
          valueInput.value = '';
          return;
        }
        const value = affixName === 'Defense'
          ? gameDefenseValue(rarityKey, depth, qNum)
          : gameAffixValue(affixName, rarityKey, depth, qNum, tiers[i]);
        valueInput.value = (value === null) ? '' : String(value);
      });
    }

    // If the Score "Exact" checkbox is on, the field holds a manually typed
    // value (the item's real, already-known Score) - never overwrite it
    // with an auto-computed one, regardless of the Affixes "Exact" mode.
    const scoreExactMode = !!(scoreExactCheckbox && scoreExactCheckbox.checked);

    if(scoreExactMode){
      // leave scoreInput.value exactly as typed
    } else if(rarityKey && depth !== null && qNum !== null){
      // Score = game formula (gameItemScore) over the affix values
      // typed in Exact mode, auto-derived from Depth/Quality/rarity above
      // otherwise. Either way, the value fields already hold the right
      // numbers by this point, so the same read-back logic works for both.
      const entries = affixFields.map(field => {
        const valueInput = field.querySelector('.craft-affix-value-input');
        const num = parseAffixNumber(valueInput ? valueInput.value : '');
        return { name: fieldAffixName(field), value: isNaN(num) ? 0 : num };
      });
      const effectNameEl = document.getElementById('craft-effect-name');
      const hasNamedEffect = (rarityKey === 'legendary' || rarityKey === 'mythic') && !!(effectNameEl && effectNameEl.value.trim());
      scoreInput.value = String(gameItemScore(depth, rarityKey, qNum, entries, hasNamedEffect));
    } else {
      scoreInput.value = '';
    }

    // Power (game 8a7005f2): from the affix values shown, whatever mode.
    const powerInput = document.getElementById('craft-power');
    if(powerInput){
      const powerEntries = affixFields.map(field => {
        const valueInput = field.querySelector('.craft-affix-value-input');
        const num = parseAffixNumber(valueInput ? valueInput.value : '');
        return { name: fieldAffixName(field), value: isNaN(num) ? 0 : num };
      });
      const effectEl = document.getElementById('craft-effect-name');
      const hasEffect = (rarityKey === 'legendary' || rarityKey === 'mythic') && !!(effectEl && effectEl.value.trim());
      // (the game's item Power for the kit on screen, from the server)
      const askId = ++craftPowerAsk;
      if(rarityKey && depth !== null && powerEntries.some(e => e.value > 0) && typeof window.__previewItemPower === 'function'){
        clearTimeout(craftPowerTimer);
        craftPowerTimer = setTimeout(() => {
          window.__previewItemPower({
            name: nameInput.value || 'Item', type: typeInput.value, rarity: rarityKey, rarityKey, depth: String(depth), quality: qNum === null ? '100' : String(qNum),
            effectName: hasEffect ? effectEl.value.trim() : '', affixes: powerEntries.map(e => e.name), affixValues: powerEntries.map(e => String(e.value)),
            forged: rarityKey === 'legendary' && !!(document.getElementById('craft-forged') || {}).checked
          }).then(power => {
            if(askId !== craftPowerAsk) return;
            powerInput.value = power === null ? '' : power.toLocaleString('en-US');
            renderCraftPowerGain(power, rarityKey);
          });
        }, 200);
      } else {
        powerInput.value = '';
        renderCraftPowerGain(null, rarityKey);
      }
    }
  }
  let craftPowerAsk = 0;
  let craftPowerTimer = null;

  // The game's calculateEquipPowerGain: Power of the new item minus the
  // Power of the one in its slot (an empty slot counts 0); for a ring or
  // trinket the better of its two slots. An item being edited is compared
  // with how it was saved.
  function renderCraftPowerGain(power, rarityKey){
    const el = document.getElementById('craft-power-gain');
    const hide = () => { if(el) el.hidden = true; };
    if(!el) return;
    const type = typeInput ? typeInput.value : '';
    const slotMap = typeof SLOT_TYPE_MAP !== 'undefined' ? SLOT_TYPE_MAP : null;
    if(power === null || !Number.isFinite(power) || !type || !slotMap || typeof equippedBySlot === 'undefined'){ hide(); return; }
    const slots = rarityKey === 'mythic' ? ['mythic'] : Object.keys(slotMap).filter(k => slotMap[k] === type);
    if(!slots.length){ hide(); return; }
    let editing = null;
    try{ editing = editingItemId; } catch(e){ editing = null; }
    let best = -Infinity;
    let against = '';
    let againstItem = null;
    slots.forEach(slotKey => {
      const id = equippedBySlot.get(slotKey);
      const entry = id && itemsRegistry.get(id);
      const old = entry && entry.data && typeof window.__itemPowerOf === 'function' ? window.__itemPowerOf(entry.data) : null;
      const gain = power - (old === null ? 0 : old);
      if(gain > best){
        best = gain;
        againstItem = entry && entry.data ? entry.data : null;
        against = againstItem ? (id === editing ? 'saved version' : againstItem.name) : 'empty slot';
      }
    });
    if(!Number.isFinite(best)){ hide(); return; }
    const signed = (n, up, down, same) => n > 0 ? `▲ +${n.toLocaleString('en-US')}${up}` : n < 0 ? `▼ −${Math.abs(n).toLocaleString('en-US')}${down}` : same;
    const tone = (n) => 'craft-power-gain ' + (n > 0 ? 'is-up' : n < 0 ? 'is-down' : 'is-same');
    const rounded = Math.round(best);
    el.hidden = false;
    el.className = tone(rounded);
    el.textContent = signed(rounded, ' UPGRADE', ' DOWNGRADE', '±0 SAME POWER');
    el.title = `Power against the equipped item (${against}), as the game compares items`;
  }

  const PVP_SCALING_DEPTH = 10000;

  // Recomputes an item's Affix values + Score AS IF it had dropped at
  // PVP_SCALING_DEPTH (10000), using the exact same formulas as
  // applyQualityToValues() above - just fed the
  // item's already-collected name/rarity/quality/chosen-affixes instead
  // of re-reading the (still depth-specific) form inputs. Independent of
  // whatever Depth was actually typed in, and independent of the item's
  // own Exact-item/Exact-score flags - a PvP variant is always freshly
  // computed from the formula at depth 10000, per spec ("Skaluj również
  // Exact items"). Returns null if there isn't enough info (no rarity,
  // no affix names) to compute anything.
  //
  // Called once at craft-submit time (see collectCraftFormItemData in
  // 06-catalog-browse.js) and stored as item.pvpAffixValues/pvpScore
  // a second, independently-computed set of numbers living alongside
  // the normal ones, not a live recalculation. Toggling PvP mode in
  // Equipment just switches which set of numbers computeEquippedStats()
  // reads (see 04-equipment-slots.js); it never mutates either one.
  function computePvpAffixesAndScore(itemData){
    if(!itemData || !itemData.rarityKey) return null;

    const rarityKey = itemData.rarityKey;
    const type = itemData.type;
    const qNum = parseQualityNumber(itemData.quality);
    if(qNum === null) return null;

    const affixNames = itemData.affixes || [];

    // Game formula (normalizeItemToDepth in the Just Loot client, used
    // for every Arena V2 loadout): the item's ACTUAL rolled values are
    // rescaled from its drop depth to depth 10000
    //   flat stats & Defense:  value * lootBudget(10000) / lootBudget(depth)
    //   percent stats (Crit Damage): value * (1 + 0.15*log10(10000)) / (1 + 0.15*log10(depth))
    // rounded, min 1. Items already at depth 10000 stay unchanged. Only
    // falls back to re-rolling from the formula tables (old behaviour)
    // when the item carries no usable value/depth.
    const itemDepth = Math.max(1, parseInt(String(itemData.depth || '').replace(/\D/g, ''), 10) || 0);
    const rawValues = Array.isArray(itemData.affixValues) ? itemData.affixValues : [];
    const lootBudget = d => Math.max(1, Math.round(2 * d));
    const flatRatio = lootBudget(PVP_SCALING_DEPTH) / lootBudget(itemDepth);
    const pctRatio = (1 + 0.15 * Math.log10(Math.max(1, PVP_SCALING_DEPTH))) / (1 + 0.15 * Math.log10(Math.max(1, itemDepth)));

    const pvpTiers = gameAffixTiers(type, rarityKey, affixNames, itemData.element ||
      ((rarityKey === 'legendary' || rarityKey === 'mythic') && typeof findLegendMythicItem === 'function'
        ? (findLegendMythicItem(type, itemData.rarity, itemData.name) || {}).element : ''), itemData.name);
    const pvpAffixValues = affixNames.map((rawName, i) => {
      const affixName = (rawName || '').trim();
      if(!affixName) return '';

      const actual = parseAffixNumber(rawValues[i]);
      if(itemData.depth && !isNaN(actual) && actual > 0){
        if(itemDepth === PVP_SCALING_DEPTH) return String(Math.round(actual));
        const ratio = affixName === 'Crit Damage' ? pctRatio : flatRatio;
        return String(Math.max(1, Math.round(actual * ratio)));
      }
      const value = affixName === 'Defense'
        ? gameDefenseValue(rarityKey, PVP_SCALING_DEPTH, qNum)
        : gameAffixValue(affixName, rarityKey, PVP_SCALING_DEPTH, qNum, pvpTiers[i]);
      return (value === null) ? '' : String(value);
    });

    const entries = affixNames.map((rawName, i) => {
      const num = parseAffixNumber(pvpAffixValues[i]);
      return { name: (rawName || '').trim(), value: isNaN(num) ? 0 : num };
    });
    const hasNamedEffect = (rarityKey === 'legendary' || rarityKey === 'mythic') && !!(itemData.effectName && itemData.effectName.trim() !== '');
    const pvpScore = gameItemScore(PVP_SCALING_DEPTH, rarityKey, qNum, entries, hasNamedEffect);

    return { pvpAffixValues, pvpScore: String(pvpScore), pvpVersion: PVP_FORMULA_VERSION };
  }

  // Bump when the PvP formula changes - ensurePvpVariant() recomputes any
  // stored pvpAffixValues/pvpScore carrying an older version.
  // 5 - the pre-Season 70% gear is gone: no item is cut any more.
  const PVP_FORMULA_VERSION = 5;
  function ensurePvpVariant(item){
    if(!item || item.pvpVersion === PVP_FORMULA_VERSION) return item;
    const v = computePvpAffixesAndScore(item);
    if(v){
      item.pvpAffixValues = v.pvpAffixValues;
      item.pvpScore = v.pvpScore;
      item.pvpVersion = v.pvpVersion;
    }
    return item;
  }

  qualityInput.addEventListener('input', () => {
    // Allow digits, one decimal separator (either , or .), and %.
    let value = qualityInput.value.replace(/[^0-9.,%]/g, '');
    // Auto-convert "." to "," as the person types, so the field always
    // ends up showing a comma as the decimal separator.
    value = value.replace(/\./g, ',');

    // Keep only the first comma (extra ones typed/pasted are dropped).
    const firstComma = value.indexOf(',');
    if(firstComma !== -1){
      value = value.slice(0, firstComma + 1) + value.slice(firstComma + 1).replace(/,/g, '');
    }

    // Limit to 2 decimal places after the comma.
    if(firstComma !== -1){
      const intPart = value.slice(0, firstComma);
      let decPart = value.slice(firstComma + 1).replace(/%/g, '');
      decPart = decPart.slice(0, 2);
      const hadPercent = qualityInput.value.includes('%') && value.indexOf('%') === -1 ? false : /%$/.test(value);
      value = intPart + ',' + decPart;
      if(hadPercent) value += '%';
    }

    qualityInput.value = value;
    applyQualityToValues();
  });

  qualityInput.addEventListener('blur', () => {
    const raw = qualityInput.value.trim();
    if(raw === '' || raw === '%' || raw === ','){
      qualityInput.value = '';
      applyQualityToValues();
      return;
    }

    let num = parseQualityNumber(raw);
    if(num === null) return;

    num = Math.min(Math.max(num, 70), 105);
    // Always display with a comma and up to 2 decimals, trimming a
    // trailing ",00" / trailing zero for whole or one-decimal values.
    let display = num.toFixed(2).replace('.', ',');
    display = display.replace(/,00$/, '').replace(/(,\d)0$/, '$1');
    qualityInput.value = display + '%';
    applyQualityToValues();
  });

  // ---- CRAFT FORM: submit -> render item into "Items in your build" list ----
  const buildItemsList = document.getElementById('build-items-list');
  const catalogItemsList = document.getElementById('catalog-items-list');
  const otherItemsList = document.getElementById('other-items-list');
  const buildItemsSearchInput = document.getElementById('build-items-search');
  const otherItemsSearchInput = document.getElementById('other-items-search');
  const craftSubmitBtn = document.getElementById('craft-submit');
  const craftSubmitHint = document.getElementById('craft-submit-hint');
  const nameInput = document.getElementById('craft-name');
  nameInput.addEventListener('input', () => {
    if(isAutoFillingName) return;
    autoFilledName = null; // person is typing their own name; stop overwriting it
  });
  const depthInput = document.getElementById('craft-depth');

  // "Your depth" (above "Items in your build") drives the disabled Depth
  // field on the craft form for every rarity (Mythic/Legendary/Epic/Rare/
  // Common). Falls back to 10000 if left empty. Clamped to 1-9999999.
  const yourDepthInput = document.getElementById('your-depth-input');
  const YOUR_DEPTH_MIN = 1;
  const YOUR_DEPTH_MAX = 9999999;
  // Longest value the digit-only fields accept while typing (7 for
  // 9999999); the clamp on blur does the rest.
  const YOUR_DEPTH_MAX_DIGITS = String(YOUR_DEPTH_MAX).length;
  function getYourDepthValue(){
    const raw = yourDepthInput ? yourDepthInput.value.trim() : '';
    return raw !== '' ? raw : '10000';
  }
  function syncCraftDepthFromYourDepth(){
    // In "Custom" mode the Depth field is a manual, per-item value and
    // must not be overwritten by changes to "Your depth".
    if(depthCustomCheckbox && depthCustomCheckbox.checked) return;
    depthInput.value = getYourDepthValue();
  }

  // ---- CRAFT FORM: Depth "Custom" checkbox ----
  // Unchecked (default): Depth stays disabled and mirrors "Your depth"
  // above the build list, same for every item. Checked: Depth unlocks so
  // this one item can carry its own manually-typed value instead.
  const depthCustomCheckbox = document.getElementById('craft-depth-custom');

  // enabled: whether Custom mode should be on. explicitValue: when turning
  // Custom on for a specific stored value (e.g. restoring an item being
  // edited), the value to fill the now-unlocked field with; when omitted,
  // whatever's currently displayed is left as-is.
  function setDepthCustomEnabled(enabled, explicitValue){
    if(depthCustomCheckbox) depthCustomCheckbox.checked = enabled;
    depthInput.disabled = !enabled;
    if(enabled){
      if(explicitValue !== undefined && explicitValue !== null && explicitValue !== ''){
        depthInput.value = explicitValue;
      }
    } else {
      depthInput.value = getYourDepthValue();
    }
    if(typeof applyQualityToValues === 'function') applyQualityToValues();
  }

  if(depthCustomCheckbox){
    depthCustomCheckbox.addEventListener('change', () => {
      setDepthCustomEnabled(depthCustomCheckbox.checked);
      if(depthCustomCheckbox.checked) depthInput.focus();
    });
  }

  // While Custom is on, Depth behaves like "Your depth": digits only while
  // typing, clamped to the same 1-9999999 range on blur.
  depthInput.addEventListener('input', () => {
    if(depthInput.disabled) return;
    depthInput.value = depthInput.value.replace(/[^0-9]/g, '').slice(0, YOUR_DEPTH_MAX_DIGITS);
    if(typeof applyQualityToValues === 'function') applyQualityToValues();
  });

  depthInput.addEventListener('blur', () => {
    if(depthInput.disabled) return;
    const raw = depthInput.value.trim();
    if(raw === ''){
      if(typeof applyQualityToValues === 'function') applyQualityToValues();
      return;
    }
    const num = Math.min(Math.max(parseInt(raw, 10) || YOUR_DEPTH_MIN, YOUR_DEPTH_MIN), YOUR_DEPTH_MAX);
    depthInput.value = String(num);
    if(typeof applyQualityToValues === 'function') applyQualityToValues();
  });

  if(yourDepthInput){
    // While typing: digits only, so an in-progress value can never end up
    // negative, decimal, or otherwise malformed. Clamping to the
    // min/max happens on blur (below), same pattern as Quality - this
    // lets someone briefly type through an intermediate value like "1"
    // on the way to "150000" without it being force-corrected mid-keystroke.
    yourDepthInput.addEventListener('input', () => {
      yourDepthInput.value = yourDepthInput.value.replace(/[^0-9]/g, '').slice(0, YOUR_DEPTH_MAX_DIGITS);
      syncCraftDepthFromYourDepth();
      if(typeof applyQualityToValues === 'function') applyQualityToValues();
    });

    yourDepthInput.addEventListener('blur', () => {
      const raw = yourDepthInput.value.trim();
      if(raw === ''){
        syncCraftDepthFromYourDepth();
        if(typeof applyQualityToValues === 'function') applyQualityToValues();
        return;
      }
      const num = Math.min(Math.max(parseInt(raw, 10) || YOUR_DEPTH_MIN, YOUR_DEPTH_MIN), YOUR_DEPTH_MAX);
      yourDepthInput.value = String(num);
      syncCraftDepthFromYourDepth();
      if(typeof applyQualityToValues === 'function') applyQualityToValues();
    });
  }

  const itemsRegistry = new Map();
  let itemIdCounter = 0;
  let editingItemId = null;

  // "Other" is a fully independent list - its own registry, own ids, own
  // storage key. Items land here as an independent COPY when crafted
  // (Common/Rare/Epic), but afterwards have no link back to the "Items in
  // your build" entry: editing/removing one side never affects the other.
  const otherItemsRegistry = new Map();
  let otherItemIdCounter = 0;

  const ITEMS_STORAGE_KEY = 'justbuild_items_registry';
  const OTHER_ITEMS_STORAGE_KEY = 'justbuild_other_items_registry';

  function saveItemsToStorage(){
    try{
      const items = Array.from(itemsRegistry.entries()).map(([id, entry]) => ({ id, data: entry.data }));
      localStorage.setItem(ITEMS_STORAGE_KEY, JSON.stringify(items));
    } catch(e){
      // Storage unavailable - the build just won't persist across reloads.
    }
  }

  function loadItemsFromStorage(){
    try{
      const raw = localStorage.getItem(ITEMS_STORAGE_KEY);
      if(!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch(e){
      return [];
    }
  }

  function saveOtherItemsToStorage(){
    try{
      const items = Array.from(otherItemsRegistry.entries()).map(([id, entry]) => ({ id, data: entry.data }));
      localStorage.setItem(OTHER_ITEMS_STORAGE_KEY, JSON.stringify(items));
    } catch(e){
      // Storage unavailable - Other just won't persist across reloads.
    }
  }

  function loadOtherItemsFromStorage(){
    try{
      const raw = localStorage.getItem(OTHER_ITEMS_STORAGE_KEY);
      if(!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch(e){
      return [];
    }
  }

  function clearBuildListEmptyState(){
    clearListEmptyState(buildItemsList);
  }

  function clearListEmptyState(listEl){
    const empty = listEl.querySelector('.items-list-empty');
    if(empty) empty.remove();
  }

  // Common/Rare/Epic crafted items are copied into the independent "Other"
  // list at creation time, in addition to always living in the main "Items
  // in your build" list. After that copy is made, the two are unrelated
  // editing or removing one has no effect on the other.
  function itemGoesInOtherList(item){
    const key = (item && item.rarityKey || '').toLowerCase();
    return key === 'common' || key === 'rare' || key === 'epic';
  }

