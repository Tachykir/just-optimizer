  // =========================================================
  // ITEM OCR - Just Loot item cards read from screenshots, in the browser
  // =========================================================
  // Used by Items -> Inventory (48-items-inventory.js). Nothing leaves the
  // device: Tesseract.js runs here (script + language data from jsDelivr,
  // as on the /Raid pages).
  //
  // 1. The screenshot is cleaned up for every card style the game has
  //    (dark / light, colored text, blackletter, monospace, faded lines):
  //    each pixel becomes dark by how far its color is from the page's
  //    background color, so any text color on any background reads as
  //    black on white. The right edge (DUST column, the next copy peeking
  //    in after SWIPE) is cut off.
  // 2. The text is split into cards on the "Slot · Power … · iLvl …" line
  //    every card has (rarity headers can be lost in some fonts); name
  //    above it, quality and stat lines below. A card cut off by the
  //    bottom bar is skipped. The Hunt inventory's cards print only
  //    "Slot · Power n" (no Item Level): the Power picks the depth there.
  // 3. Depth is solved with the game's own formulas (02a): every stat
  //    line is a roll of (stat, rarity, depth, quality, tier), the Item
  //    Level shown is effectiveItemGearDepth(depth, quality). The values
  //    alone fit several depths (a roll of another tier), the Item Level
  //    picks the one. Numbers misread by a character or two (4 read as
  //    "%" or "4:", 8 as "B" …) are then corrected to the exact roll; a
  //    line that fits no roll (reforged) keeps what was read and is
  //    flagged.

  const ITEM_OCR_TESSERACT_URL = 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist/tesseract.min.js';
  const ITEM_OCR_LANG_PATH = 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng@1.0.0/4.0.0_best_int';

  const ITEM_OCR = (function(){
    const RARITY_WORDS = ['common', 'rare', 'epic', 'legendary', 'mythic'];
    // Stat names as the cards print them -> the app's affix names.
    const STAT_NAMES = {
      'Spell Power': 'Spell Power', 'Attack Power': 'Attack Power', 'Critical Rating': 'Critical Rating',
      'Critical Damage': 'Crit Damage', 'Health': 'Health', 'Armor': 'Armor', 'Defense': 'Defense',
      'Resist Rating': 'Resist Rating', 'Attack Speed Rating': 'Attack Speed Rating', 'Life Steal Rating': 'Life Steal Rating',
      'Block Rating': 'Block Rating', 'Dodge Rating': 'Dodge Rating',
      'Fire Mastery': 'Fire Mastery', 'Frost Mastery': 'Frost Mastery', 'Poison Mastery': 'Poison Mastery',
      'Lightning Mastery': 'Lightning Mastery', 'Bleed Mastery': 'Bleed Mastery', 'Shadow Mastery': 'Shadow Mastery',
      'Holy Mastery': 'Holy Mastery', 'Vampire Mastery': 'Vampire Mastery', 'Thorns Mastery': 'Thorns Mastery',
      'Execute Mastery': 'Execute Mastery',
    };
    const STAT_KEYS = Object.keys(STAT_NAMES);
    const SLOT_WORDS = ['Helm', 'Shoulders', 'Chest', 'Bracers', 'Gloves', 'Waist', 'Legs', 'Boots', 'Amulet', 'Ring', 'Trinket', 'Main Hand', 'Off Hand', 'Mythic'];
    const NAV_WORDS = /\b(PROFILE|INVENTORY|COLLECTION|ARENA|CRAFT|BOARD|DUNGEON|RAID)\b/;

    // ---- small helpers ----
    function lev(a, b){
      const m = a.length, n = b.length;
      let prev = Array.from({ length: n + 1 }, (_, j) => j);
      for(let i = 1; i <= m; i++){
        const cur = [i];
        for(let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
        prev = cur;
      }
      return prev[n];
    }
    const letters = (s) => String(s || '').toUpperCase().replace(/[^A-Z]/g, '');
    const sim = (a, b) => { a = letters(a); b = letters(b); return 1 - lev(a, b) / Math.max(a.length, b.length, 1); };
    function bestOf(list, read, min){
      let best = null, bs = min || 0;
      list.forEach(x => { const s = sim(x, read); if(s > bs){ bs = s; best = x; } });
      return best;
    }

    // Characters the game's fonts get misread as, by digit. A read
    // character maps to these digits at no cost when matching a number.
    const CONFUSE = {
      'O': '0', 'o': '0', 'D': '0', 'Q': '0', '@': '0', 'U': '0',
      'I': '1', 'l': '1', 'i': '1', '|': '1', '!': '1', 'T': '17', 'J': '1', ']': '1', '[': '1', 'L': '14',
      'Z': '2', 'z': '2',
      'E': '3',
      'A': '4', '%': '4', 'h': '4', 'y': '4', '¢': '04', 'X': '4',
      'S': '5', 's': '5', '$': '5',
      'G': '6', 'b': '6', 'B': '86', 'e': '6',
      '?': '7', '/': '7',
      '&': '8', 'R': '8',
      'g': '9', 'q': '9', 'P': '9',
    };
    // Digits the faded / thin fonts swap with each other (cheaper than
    // any other wrong digit, still not free).
    const DIGIT_PAIRS = new Set(['08', '80', '39', '93', '56', '65', '17', '71', '35', '53', '68', '86', '09', '90']);
    // Read characters that are often junk next to a digit (cheap to drop).
    const JUNK = ':;,.\'"`+%¢*#~-_ ^°';
    // Cost of reading `read` as the number `want` (both strings): a
    // Levenshtein distance where a confusable character costs nothing and
    // a junk character costs little to drop.
    function numCost(read, want){
      const m = read.length, n = want.length;
      let prev = [0];
      for(let j = 1; j <= n; j++) prev[j] = j;
      for(let i = 1; i <= m; i++){
        const c = read[i - 1];
        const drop = JUNK.includes(c) ? 0.35 : 1;
        const cur = [prev[0] + drop];
        for(let j = 1; j <= n; j++){
          const w = want[j - 1];
          const same = c === w || (CONFUSE[c] && CONFUSE[c].includes(w));
          const sub = same ? (c === w || /\d/.test(c) ? 0 : 0.15) : (DIGIT_PAIRS.has(c + w) ? 0.5 : 1);
          cur[j] = Math.min(prev[j] + drop, cur[j - 1] + 1, prev[j - 1] + sub);
        }
        prev = cur;
      }
      return prev[n];
    }
    // The plain number a read string most likely is (no expected value).
    // (a % on a line that is not a percentage is a misread 4: "100627%+")
    function plainNumber(read, notPct){
      const s = String(read || '').replace(/%/g, notPct ? '4' : '%').replace(/[%:;,'"`+¢*#~\s]/g, '');
      const d = s.split('').map(c => /\d/.test(c) ? c : (CONFUSE[c] ? CONFUSE[c][0] : '')).join('');
      return d ? Number(d) : null;
    }

    // ---- image clean-up ----
    function loadImage(src){
      return new Promise((resolve, reject) => {
        const url = typeof src === 'string' ? src : URL.createObjectURL(src);
        const im = new Image();
        im.onload = () => { if(typeof src !== 'string') URL.revokeObjectURL(url); resolve(im); };
        im.onerror = () => { if(typeof src !== 'string') URL.revokeObjectURL(url); reject(new Error('Not an image.')); };
        im.src = url;
      });
    }
    // A region of the image -> canvas with text black on white: each pixel
    // as dark as its color is far from the region's most common color.
    // faint: pale text on a light card (stat lines in some styles) - the
    // threshold follows the region's strongest ink instead of a fixed one.
    function cleanRegion(im, sx, sy, sw, sh, sc, faint){
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(sw * sc)); c.height = Math.max(1, Math.round(sh * sc));
      const x = c.getContext('2d', { willReadFrequently: true });
      x.imageSmoothingQuality = 'high';
      x.drawImage(im, sx, sy, sw, sh, 0, 0, c.width, c.height);
      const d = x.getImageData(0, 0, c.width, c.height), p = d.data;
      const hist = new Map();
      for(let i = 0; i < p.length; i += 4 * 7){
        const k = (p[i] >> 3) << 10 | (p[i + 1] >> 3) << 5 | (p[i + 2] >> 3);
        hist.set(k, (hist.get(k) || 0) + 1);
      }
      let best = 0, bk = 0;
      hist.forEach((v, k) => { if(v > best){ best = v; bk = k; } });
      const br = ((bk >> 10) & 31) * 8 + 4, bgc = ((bk >> 5) & 31) * 8 + 4, bb = (bk & 31) * 8 + 4;
      let lo = 22, gain = 5;
      if(faint){
        const hd = new Uint32Array(256);
        for(let i = 0; i < p.length; i += 4) hd[Math.max(Math.abs(p[i] - br), Math.abs(p[i + 1] - bgc), Math.abs(p[i + 2] - bb))]++;
        let n = 0, top = 255;
        for(; top > 0; top--){ n += hd[top]; if(n > p.length / 4 * 0.004) break; }
        lo = Math.max(3, top * 0.25); gain = 255 / Math.max(6, top * 0.5);
      }
      for(let i = 0; i < p.length; i += 4){
        const dist = Math.max(Math.abs(p[i] - br), Math.abs(p[i + 1] - bgc), Math.abs(p[i + 2] - bb));
        const v = 255 - Math.max(0, Math.min(255, (dist - lo) * gain));
        p[i] = p[i + 1] = p[i + 2] = v; p[i + 3] = 255;
      }
      x.putImageData(d, 0, 0);
      return c;
    }
    const CROP = 0.835; // DUST column + the next copy after SWIPE
    function prepare(im){
      const W = Math.round(im.naturalWidth * CROP), H = im.naturalHeight;
      // Small or shrunk screenshots are scaled up to a phone's full width.
      const sc = Math.min(2.5, Math.max(1, 1320 / im.naturalWidth));
      const c = cleanRegion(im, 0, 0, W, H, sc);
      return { canvas: c, scale: sc, width: c.width, height: c.height, image: im };
    }

    // ---- Tesseract ----
    let workerPromise = null;
    let progressCb = null; // the page reading's progress (0-1)
    function loadScript(src){
      return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src; s.async = true;
        s.onload = resolve;
        s.onerror = () => reject(new Error('Could not load the text reader (Tesseract.js from jsDelivr).'));
        document.head.appendChild(s);
      });
    }
    function getWorker(){
      if(!workerPromise){
        workerPromise = (async () => {
          if(!window.Tesseract) await loadScript(ITEM_OCR_TESSERACT_URL);
          const w = await window.Tesseract.createWorker('eng', 1, { langPath: ITEM_OCR_LANG_PATH, logger: (m) => { if(progressCb && m && m.status === 'recognizing text') progressCb(m.progress || 0); } });
          await w.setParameters({ tessedit_pageseg_mode: '3', preserve_interword_spaces: '1' });
          return w;
        })().catch(e => { workerPromise = null; throw e; });
      }
      return workerPromise;
    }

    let psm = '3';
    async function recognize(canvas, mode){
      const worker = await getWorker();
      if(psm !== mode){ await worker.setParameters({ tessedit_pageseg_mode: mode }); psm = mode; }
      return worker.recognize(canvas);
    }
    // One line again, cut from the original image and scaled up (letters
    // ~70 px), read as a single line: a second reading for a line that did
    // not fit a roll.
    async function rereadLine(prep, box, wide, faint){
      if(!box || !prep.image) return null;
      const im = prep.image, sc0 = prep.scale;
      const h = (box.y1 - box.y0) / sc0, pad = h * 0.35;
      const sy = Math.max(0, box.y0 / sc0 - pad), sh = Math.min(im.naturalHeight - sy, h + pad * 2);
      // Stat / quality lines sit in the left 60% (a detail view's run wider,
      // centered); the slot line runs wider.
      const sw = Math.round(im.naturalWidth * (wide ? CROP : 0.6));
      const c = cleanRegion(im, 0, sy, sw, sh, Math.min(3, Math.max(1, 48 / Math.max(8, h))), faint);
      const r = await recognize(c, '7');
      return String(r.data.text || '').replace(/\s+/g, ' ').trim();
    }

    // A detail view whose stat lines were too pale for the page reading:
    // the stretch between the name and POWER read again in faint mode.
    async function readFaintStats(prep, card){
      const g = card.gap, im = prep.image, sc0 = prep.scale;
      if(!g || !im || g.y1 - g.y0 < 20) return;
      const c = cleanRegion(im, 0, g.y0 / sc0, Math.round(im.naturalWidth * CROP), (g.y1 - g.y0) / sc0, sc0, true);
      const r = await recognize(c, '6');
      (r.data.lines || []).forEach(l => {
        const t = String(l.text || '').replace(/\s+/g, ' ').trim();
        const sl = t && statLine(t);
        if(sl){ sl.box = { text: t, y0: g.y0 + l.bbox.y0, y1: g.y0 + l.bbox.y1, h: l.bbox.y1 - l.bbox.y0 }; card.stats.push(sl); }
      });
      if(card.stats.length) card.faint = true;
    }

    // OCR -> lines [{ text, y0, y1, h }] top to bottom, numbers in the
    // DUST column dropped.
    async function readLines(prep){
      const r = await recognize(prep.canvas, '3');
      const W = prep.width;
      const out = [];
      (r.data.lines || []).forEach(l => {
        const words = (l.words || []).filter(w => !(w.bbox.x0 > 0.82 * W && /^([+\-]?[\d.,]+[kKmM]?|DUST|SHARDS?)$/i.test(w.text.trim())));
        const text = words.map(w => w.text).join(' ').replace(/\s+/g, ' ').trim();
        if(!text) return;
        out.push({ text, y0: l.bbox.y0, y1: l.bbox.y1, h: l.bbox.y1 - l.bbox.y0 });
      });
      out.sort((a, b) => a.y0 - b.y0);
      return out;
    }

    // ---- lines -> cards ----
    const POWER_RE = /p\s*[o0]\s*w\s*[e3]\s*r/i;
    const hasIlvl = (t) => /(i\s*[lI1|]\s*[uvy]\s*v?\s*[lI1|]|lvl|level)/i.test(t);
    // "Trinket · Power 295" (the Hunt inventory: no Item Level) - a slot
    // word before the Power, so a stat line never passes for one.
    const slotBeforePower = (t) => { const m = /^\s*([A-Za-z ]{3,12}?)\s*[-·•+.,:]\s*p\s*[o0]\s*w/i.exec(t); return !!(m && bestOf(SLOT_WORDS, m[1], 0.6)); };
    const isSlotLine = (t) => POWER_RE.test(t) && (hasIlvl(t) || slotBeforePower(t));
    // "Power 295" -> '295'
    const powerOf = (t) => { const m = /p\s*[o0]\s*w\s*[e3]\s*r\W*([0-9A-Za-z%:][0-9A-Za-z%:.,]{0,6})/i.exec(t); return m ? m[1].replace(/[.,]/g, '') : null; };
    const isGroupHeader = (t) => /swipe/i.test(t) || /\d\s*[x×*]\s*[-·•.,:]/.test(t);
    // "104.58% Quality" (the % and 4 are often misread: "10%.58%", "104.587")
    const qualityOf = (t) => { const m = /(\S{2,9})\s*[‘'`]?[QO0]\s*u?\s*a\s*[l1I]/i.exec(t) || /(\S{2,9})\s+[QO0]u[a-z]{2,}/i.exec(t); return m ? m[1] : null; };
    // "iLvl 116k" -> { raw: '116', unit: 'k' }
    function ilvlOf(t){
      const m = /(?:i\s*[lI1|]\s*[uvy]\s*v?\s*[lI1|]|lvl|level)\s*([0-9A-Za-z.,%:]{1,7}?)\s*([kKmM])\b/i.exec(t) || /(?:i\s*[lI1|]\s*[uvy]\s*v?\s*[lI1|]|lvl)\s*([0-9A-Za-z.,]{2,7})/i.exec(t);
      return m ? { raw: m[1], unit: m[2] ? m[2].toLowerCase() : '' } : null;
    }
    function rarityWord(t){
      const w = letters(t.split(/\s+/)[0] || '');
      if(w.length < 3) return null;
      let best = null, bs = 0.6;
      RARITY_WORDS.forEach(r => { const s = sim(r, w); if(s > bs){ bs = s; best = r; } });
      return best;
    }
    // "+1934095 Critical Rating" -> { raw: '1934095', stat: 'Critical Rating', pct }
    function statLine(t){
      // Number = everything before the first word of 3+ letters (a misread
      // number can carry a letter or a space); stat = the words after,
      // without stray numbers / DUST from the column on the right.
      const words = String(t).trim().split(/\s+/);
      const k = words.findIndex(w => /[A-Za-z]{3,}/.test(w.replace(/[\[\]|(]/g, 'l')) && !/^[+#*]?\d/.test(w));
      if(k < 1) return null;
      const raw = words.slice(0, k).join('').replace(/^[+#*]+/, '');
      if(!raw || !(/\d/.test(raw) || raw.length >= 4)) return null;
      if(!/^[+#*\d]/.test(words[0]) && !/\d{2}/.test(raw)) return null;
      const statRead = words.slice(k).filter(w => !/^([+\-]?[\d.,]+[kKmM]?|DUST)$/i.test(w)).join(' ')
        .replace(/[\[\]|(]/g, (c) => (c === '(' ? 'C' : 'L'));
      let stat = null, bs = 0.62;
      STAT_KEYS.forEach(s => { const v = sim(s, statRead); if(v > bs){ bs = v; stat = s; } });
      if(!stat) return null;
      return { raw, stat: STAT_NAMES[stat], pct: stat === 'Critical Damage' };
    }
    // A card's bottom edge: a long horizontal line inside the card area
    // (x 10-70%) that does not reach the screen's left edge (the bottom
    // bar's top line does).
    function borderBetween(prep, ya, yb){
      if(!prep || !prep.canvas) return false;
      const W = prep.width, x0 = Math.round(W * 0.1), x1 = Math.round(W * 0.7), xe = Math.round(W * 0.025);
      ya = Math.max(0, Math.round(ya)); yb = Math.min(prep.height - 1, Math.round(yb));
      if(yb <= ya) return false;
      const ctx = prep.canvas.getContext('2d', { willReadFrequently: true });
      const data = ctx.getImageData(0, ya, W, yb - ya + 1).data;
      for(let y = 0; y <= yb - ya; y++){
        let run = 0, best = 0;
        for(let x = x0; x < x1; x++){ const v = data[(y * W + x) * 4]; if(v < 200){ run++; if(run > best) best = run; } else run = 0; }
        if(best < (x1 - x0) * 0.6) continue;
        let edge = 0;
        for(let x = 0; x < xe; x++) if(data[(y * W + x) * 4] < 200) edge++;
        if(edge < xe * 0.5) return true;
      }
      return false;
    }
    // An item's detail view (the card the game opens for one item): rarity,
    // slot (none on a Mythic), "DROPPED AT DEPTH n", quality, name (tiny on
    // a Prismatic card), stat lines, the effect of a Legendary / Mythic,
    // POWER and the full Item Level - and below, a second quality and
    // "Depth n" in the ITEM QUALITY box.
    const isDropLine = (t) => /dr\s*[o0]\s*p\s*p\s*[e3]\s*d\W*\s*a\s*t\W*\s*d\s*[e3]\s*p\s*t\s*h/i.test(t);
    // "ele TAAN Attack Power": a stat line whose number did not read.
    const endsWithStat = (t) => { const w = String(t).trim().split(/\s+/); for(let n = 1; n <= 3 && n < w.length; n++){ const tail = w.slice(-n).join(' '); if(STAT_KEYS.some(k => sim(k, tail) > 0.8)) return true; } return false; };
    const digitsAfter = (t, re) => { const m = re.exec(t); return m ? m[1].replace(/[\s.,]/g, '') : null; };
    // "ITEM LEVEL 115.628" (the full value, "." between thousands).
    const DETAIL_ILVL = /[e3]\s*v\s*[e3]?\s*\S?\W*([0-9][0-9A-Za-z.,\s]{2,10})\s*$/i;
    function detailCardOf(body){
      const di = body.findIndex(l => isDropLine(l.text));
      if(di < 0) return null;
      const depthReads = [];
      const d1 = digitsAfter(body[di].text, /depth\W*([0-9A-Za-z%:][0-9A-Za-z%:.,\s]{2,12})/i);
      if(d1) depthReads.push(d1);
      // Rarity and slot above (a Mythic has no slot line).
      let rarity = null, slot = '', top = body[di].y0;
      for(let j = di - 1; j >= Math.max(0, di - 3); j--){
        const rw = rarityWord(body[j].text);
        if(rw){ rarity = rw; top = body[j].y0; break; }
        if(!slot && letters(body[j].text).length >= 3) slot = body[j].text.trim();
      }
      if(rarity === 'mythic') slot = 'Mythic';
      let j = di + 1, quality = null, qualityBox = null;
      for(; j < Math.min(body.length, di + 4); j++){ const q = qualityOf(body[j].text); if(q){ quality = q; qualityBox = body[j]; j++; break; } }
      if(!quality) j = di + 1;
      // Name: the lines before the first stat line, without badges / stars.
      const nameLines = [], stats = [], unread = [];
      let reforgeNote = false, effect = null, powerAt = -1, ilvlLine = null, reforged = -1, nameEnd = qualityBox ? qualityBox.y1 : body[di].y1;
      for(; j < body.length; j++){
        const t = body[j].text;
        if(/^\W*p\s*[o0]\s*w\s*[e3]\s*r\W*$/i.test(t)){ powerAt = j; break; }
        const sl = statLine(t);
        if(sl && !effect){ sl.box = body[j]; if(/\*\s*$/.test(t)) reforged = stats.length; stats.push(sl); continue; }
        if(stats.length){
          if(/r\s*[e3]\s*f\s*[o0]\s*r\s*g\s*[e3]\s*d/i.test(t)) reforgeNote = true;
          // The effect name: the line's longest run of capitals ("ye i FIRST,
          // BLOOD" = FIRST BLOOD).
          const endsStat = !effect && endsWithStat(t);
          const caps = !effect && !endsStat && !/reforged/i.test(t) ? (t.match(/[A-Z]{2,}(?:[\s,.'’]+[A-Z]{2,})*/g) || []).sort((a, b) => b.length - a.length)[0] : null;
          if(caps && caps.replace(/[^A-Z]/g, '').length >= 4) effect = caps.replace(/[^A-Za-z' ]/g, ' ').replace(/\s+/g, ' ').trim();
          // A stat line read as something else: read again on its own.
          else if(!effect && letters(t).length >= 3) unread.push({ box: body[j], at: stats.length });
          continue;
        }
        const lt = letters(t);
        if(lt.length < 4 || /^(SEASON|SENSON|HUNT|PRISMATIC|SEASOM)$/.test(lt) || /^[K*J%\d.\s¢]+$/i.test(t.replace(/[^A-Za-z0-9*%.¢\s]/g, ''))) continue;
        nameLines.push(t); nameEnd = body[j].y1;
      }
      for(let k = Math.max(powerAt, j); k < body.length; k++){
        const t = body[k].text;
        if(!ilvlLine && /[i1l]\s*t\s*[e3]\s*[mn]\W*\s*\S?\s*[e3]\s*v\s*[e3]/i.test(t)){ ilvlLine = body[k]; continue; }
        const dm = digitsAfter(t, /^\W*d\s*e\s*p\s*t\s*h\W*([0-9A-Za-z%:][0-9A-Za-z%:.,\s]{2,12})/i);
        if(dm) depthReads.push(dm);
        if(ilvlLine && !/item\s*quality/i.test(t)){ const q2 = qualityOf(t.replace(/[-•«*¢e]\s*(excellent|god|perfect|good|great|fine).*$/i, ' Quality')); if(q2 && !quality) quality = q2; }
      }
      const ilRaw = ilvlLine ? digitsAfter(ilvlLine.text, DETAIL_ILVL) : null;
      const card = {
        rarity, name: nameLines.join(' ').replace(/\s+/g, ' ').trim(), slot, detail: true, depthReads,
        ilvlReads: ilRaw ? [{ raw: ilRaw, unit: '' }] : [], qualityRaw: quality, qualityBox, slotBox: ilvlLine || body[di],
        stats, effect, reforged, reforgeNote, unread, complete: powerAt >= 0, slotText: body[di].text,
        gap: !stats.length && powerAt >= 0 ? { y0: nameEnd + 4, y1: body[powerAt].y0 - 4 } : null,
        top: Math.max(0, top - 40), bottom: (ilvlLine ? ilvlLine.y1 : stats.length ? stats[stats.length - 1].box.y1 : body[di].y1) + 30,
      };
      return card;
    }
    function cardsOf(lines, imageHeight, prep){
      // Line pitch (top to top of two stat lines in a row).
      const lineH = (() => {
        const gaps = [];
        for(let i = 1; i < lines.length; i++) if(statLine(lines[i].text) && statLine(lines[i - 1].text)) gaps.push(lines[i].y0 - lines[i - 1].y0);
        gaps.sort((a, b) => a - b);
        if(gaps.length) return gaps[Math.floor(gaps.length / 2)];
        const hs = lines.map(l => l.h).sort((a, b) => a - b);
        return hs.length ? hs[Math.floor(hs.length / 2)] * 1.8 : 50;
      })();
      // The bottom bar starts about 2.4 lines above its first labels.
      const navLine = lines.find(l => l.y0 > imageHeight * 0.75 && NAV_WORDS.test(l.text.toUpperCase()));
      const navTop = navLine ? navLine.y0 - lineH * 2.0 : imageHeight;
      const body = lines.filter(l => l.y1 < navTop);
      const anchors = [];
      body.forEach((l, i) => { if(isSlotLine(l.text)) anchors.push(i); });
      if(!anchors.length){ const dc = detailCardOf(lines); return dc ? [dc] : []; }
      const cards = [];
      anchors.forEach((ai, k) => {
        const slotLine = body[ai];
        // Name: up to two lines just above, stopping at a header.
        const nameLines = [];
        let rarity = null, top = slotLine.y0;
        for(let j = ai - 1; j >= 0 && j >= ai - 4; j--){
          const t = body[j].text;
          if(k > 0 && j <= anchors[k - 1]) break;
          if(isGroupHeader(t)) break;
          const rw = rarityWord(t);
          if(rw && (/s\s*e\s*a\s*s\s*o\s*n/i.test(t) || letters(t).length <= 16 + 6)){ if(nameLines.length){ rarity = rw; break; } }
          if(statLine(t) || qualityOf(t) || /[a-z]{3,}.*[.,]$/.test(t)) break;
          if(slotLine.y0 - body[j].y1 > lineH * 2.5) break;
          nameLines.unshift(t);
          top = body[j].y0;
          if(nameLines.length >= 2) { const up = body[j - 1]; if(up){ const rw2 = rarityWord(up.text); if(rw2) rarity = rw2; } break; }
        }
        if(!rarity && nameLines.length){
          const up = body[ai - nameLines.length - 1];
          if(up && !isGroupHeader(up.text)) rarity = rarityWord(up.text);
        }
        // Quality and stat lines below.
        const end = k + 1 < anchors.length ? anchors[k + 1] : body.length;
        let quality = null, qualityBox = null;
        const stats = [];
        let effect = null, lastY = slotLine.y1, j = ai + 1;
        for(; j < end; j++){
          const t = body[j].text;
          if(!quality){ const q = qualityOf(t); if(q){ quality = q; qualityBox = body[j]; lastY = body[j].y1; continue; } }
          const s = statLine(t);
          if(s){ s.box = body[j]; stats.push(s); lastY = body[j].y1; continue; }
          // A quality line read past recognition still sits right below
          // the slot line.
          if(!quality && j === ai + 1 && !stats.length){ qualityBox = body[j]; continue; }
          if(stats.length) break;
        }
        // After the stats: the effect (an upper-case line) of a Legendary /
        // Mythic, or the next card.
        for(; j < end; j++){
          const t = body[j].text;
          if(isSlotLine(t)) break;
          if(!effect && /^[A-Z'’ ]{3,}$/.test(t.replace(/[^A-Za-z'’ ]/g, '').trim()) && letters(t).length >= 3 && t === t.toUpperCase()){ effect = t.trim(); lastY = body[j].y1; continue; }
          if(effect && /[a-z]/.test(t)) lastY = body[j].y1;
        }
        // Cut off by the bottom bar? The last card on screen is complete
        // when its last line is Defense, it has its effect, or there is
        // room for the card's bottom edge before the bar. (A Legendary /
        // Mythic always has its effect - checked in solve.)
        const isLast = k === anchors.length - 1;
        const lastStat = stats[stats.length - 1];
        const complete = !isLast || (lastStat && lastStat.stat === 'Defense') || !!effect || (navTop - lastY > lineH * 1.1) || borderBetween(prep, lastY + lineH * 0.15, Math.min(navTop + lineH * 0.9, lastY + lineH * 1.6));
        const slotM = /^\s*([^\-·•+]+?)\s*[-·•+.,:]\s*p/i.exec(slotLine.text);
        const il = hasIlvl(slotLine.text) ? ilvlOf(slotLine.text) : null;
        const pw = il ? null : powerOf(slotLine.text);
        cards.push({
          powerReads: pw ? [pw] : [],
          rarity, name: nameLines.filter(l => !(rarityWord(l) && letters(l).length <= 16) && !/s\s*e\s*a\s*s\s*o\s*n/i.test(l)).join(' ').replace(/\s+/g, ' ').trim(),
          slot: slotM ? slotM[1].trim() : '', ilvlReads: il ? [il] : [],
          qualityRaw: quality, qualityBox, slotBox: slotLine, stats, effect, complete, slotText: slotLine.text,
          top: Math.max(0, top - lineH * 1.1), bottom: (stats.length ? stats[stats.length - 1].box.y1 : lastY) + lineH * 0.35,
        });
      });
      return cards;
    }

    // ---- solving: rarity / depth / quality from the game formulas ----
    const RAR_LABEL = { common: 'Common', rare: 'Rare', epic: 'Epic', legendary: 'Legendary', mythic: 'Mythic' };
    // Qualities a read string can be: 70-105 with at most two decimals;
    // the trailing % may be read as "%", "7", "Z" or "/" or lost.
    function qualityCandidates(raw){
      if(!raw) return [];
      const out = new Set();
      const base = String(raw).replace(/,/g, '.').replace(/^[^\dOoIlBS%]+/, '');
      const forms = new Set([base, base.replace(/[%7Z/°]$/, ''), base.replace(/%[^%]*$/, '')]);
      forms.forEach(f => {
        const opts = f.split('').map(c => /\d/.test(c) || c === '.' ? [c] : (CONFUSE[c] ? CONFUSE[c].split('').concat(c === '%' ? [''] : []) : ['']));
        let acc = [''];
        opts.forEach(o => { const next = []; acc.forEach(a => o.forEach(c => next.push(a + c))); acc = next.slice(0, 128); });
        acc.forEach(x => {
          if(!/^\d{2,3}(\.\d{1,2})?$/.test(x)) return;
          const v = Number(x);
          if(v >= 70 && v <= 105) out.add(Math.round(v * 100) / 100);
        });
      });
      return Array.from(out);
    }
    function ilvlCandidates(raw, unit){
      if(!raw) return [];
      const s = String(raw).replace(',', '.');
      // "T" is often two 1s run together ("T7k" = 117k).
      const opts = s.split('').map(c => /\d/.test(c) || c === '.' ? [c] : c === 'T' ? ['1', '7', '11'] : (CONFUSE[c] ? CONFUSE[c].split('') : ['']));
      let acc = [''];
      opts.forEach(o => { const next = []; acc.forEach(a => o.forEach(c => next.push(a + c))); acc = next.slice(0, 64); });
      const mult = unit === 'm' ? 1e6 : unit === 'k' ? 1e3 : 1;
      const out = new Set();
      acc.forEach(x => { const v = Number(x); if(Number.isFinite(v) && v > 0) out.add(v * mult); });
      return Array.from(out);
    }
    // The card shows the Item Level rounded to the unit ("116k"): the
    // depths whose Item Level reads that way.
    function ilvlFits(score, shown, unit){
      if(!shown) return true;
      const div = unit === 'm' ? 1e5 : unit === 'k' ? 1e3 : 1; // 1.6M has one decimal
      const a = Math.floor(score / div) * div, b = Math.round(score / div) * div;
      const show = unit === 'm' ? Math.round(shown / 1e5) * 1e5 : shown;
      return a === show || b === show;
    }
    // Depths where a stat line equals `value` exactly (rolls grow with
    // depth, so a binary search finds the edge).
    function depthsForValue(name, rk, q, tier, value){
      const f = (d) => gameAffixValue(name, rk, d, q, tier);
      if(f(1) > value) return [];
      let lo = 1, hi = 1;
      while(f(hi) < value && hi < 5e8) hi *= 2;
      while(lo < hi){ const mid = Math.floor((lo + hi) / 2); if(f(mid) < value) lo = mid + 1; else hi = mid; }
      const out = [];
      for(let d = lo; d < lo + 6 && f(d) === value; d++) out.push(d);
      return out;
    }
    function catalogFor(card, rk){
      const list = (typeof LEGEND_MYTHIC_CATALOG !== 'undefined' ? LEGEND_MYTHIC_CATALOG : []).filter(c => !rk || c.rarity.toLowerCase() === rk);
      let best = null, bs = 0.72;
      list.forEach(c => { const s = sim(c.name, card.name); if(s > bs){ bs = s; best = c; } });
      // (the detail view of a Prismatic card prints the name tiny: its
      // effect name, printed large, picks the item then)
      if(!best && card.effect){ let be = 0.75; list.forEach(c => { const s = sim(c.effect || '', card.effect); if(s > be){ be = s; best = c; } }); }
      return best;
    }
    function typeOf(card){
      const w = bestOf(SLOT_WORDS, card.slot, 0.5);
      return w === 'Mythic' ? null : w;
    }

    // Lets the page breathe during long work (keeps it responsive).
    let lastYield = 0;
    const breathe = () => {
      const now = (typeof performance !== 'undefined' ? performance.now() : Date.now());
      if(now - lastYield < 25) return null;
      lastYield = now;
      return new Promise(r => setTimeout(r, 0));
    };

    async function solve(card){
      const notes = [];
      const slotWord = bestOf(SLOT_WORDS, card.slot, 0.5);
      let rks = slotWord === 'Mythic' ? ['mythic'] : card.rarity ? [card.rarity] : RARITY_WORDS.slice();
      // Every reading of a line counts (the page and, for doubtful lines,
      // the line read again on its own).
      const qs = Array.from(new Set([].concat(...[card.qualityRaw].concat(card.qualityRaws || []).map(qualityCandidates))));
      const ilvls = [].concat(...(card.ilvlReads || []).map(r => ilvlCandidates(r.raw, r.unit).map(v => ({ v, unit: r.unit }))));
      // A Hunt inventory card prints Power, not the Item Level: its depth
      // stands on the lines alone (every rolled line its exact roll).
      const powerCard = !(card.ilvlReads || []).length && (card.powerReads || []).length > 0;
      // A detail view prints the depth itself ("DROPPED AT DEPTH n", "Depth
      // n"): its readings are candidates and a depth that matches one wins.
      const depthSet = new Set([].concat(...(card.depthReads || []).map(r => ilvlCandidates(r, ''))).filter(v => Number.isInteger(v) && v >= 1 && v < 1e9));
      // (and, as weaker hints, the depths up to two look-alike digits away:
      // "118780" for 110700)
      const LOOK = { 0: '86', 8: '0369', 6: '85', 3: '8', 9: '8', 5: '6', 1: '7', 7: '1' };
      const near = (vs) => { const out = []; vs.forEach(v => { const sd = String(v); for(let i = 0; i < sd.length; i++) for(const c of (LOOK[sd[i]] || '')) if(i || c !== '0') out.push(Number(sd.slice(0, i) + c + sd.slice(i + 1))); }); return out; };
      const near1 = near(Array.from(depthSet));
      const depthNear = new Set(near1.concat(near(near1)).filter(v => !depthSet.has(v)));
      const readsCache = new Map();
      const readsOf = (s) => { let r = readsCache.get(s); if(!r){ r = (s.raws || [s.raw]).filter(Boolean).map(x => String(x).replace(/^[+#*]+/, '')); readsCache.set(s, r); } return r; };
      // Characters off between the readings of a line and a roll; "50%"
      // read as "5087" (the % as digits) counts as 50.
      const costMemo = new Map();
      const lineCost = (s, want) => {
        const k = card.stats.indexOf(s) + ':' + want;
        let c = costMemo.get(k);
        if(c === undefined){ c = lineCost0(s, want); costMemo.set(k, c); }
        return c;
      };
      const lineCost0 = (s, want) => Math.min(...readsOf(s).map(r => {
        let c = numCost(r, String(want));
        // (a detail view's thin "4"s can drop out of the reading: "+445925"
        // read as "5925")
        if(card.detail){ const dg = r.replace(/[^\d]/g, ''); if(dg.length >= 4 && dg.length < String(want).length && String(want).endsWith(dg)) c = Math.min(c, 0.6); }
        if(s.pct){
          const dg = r.replace(/[^\d]/g, ''), w = String(want);
          if(dg.startsWith(w) && dg.length <= w.length + 2) c = Math.min(c, 0.1);
          // the % read as one or two digits and a digit misread ("3087")
          else for(let k = 1; k <= 2; k++) if(dg.length === w.length + k) c = Math.min(c, numCost(dg.slice(0, w.length), w) + 0.1);
        }
        return c;
      }));
      const statNames = card.stats.map(s => s.stat);
      let best = null;
      // Score of a (rarity, quality, depth): each line 3 if it reads as its
      // exact roll, less the more characters are off; +4 if the Item Level
      // shown fits; -qPen for a quality other than the one read.
      // scan: every quality - candidate depths only from the two cleanest
      // lines in their own tier (fast enough for 3,500 qualities).
      const tryRarity = async (rk, qList, wide, qPen, scan) => {
        const cat = (rk === 'legendary' || rk === 'mythic') ? catalogFor(card, rk) : null;
        const type = cat ? cat.type : typeOf(card);
        if(!type) return;
        const tiers = gameAffixTiers(type, rk, statNames, cat ? cat.element : '', cat ? cat.name : null);
        // More lines than this rarity has (an Epic's four masteries fit a
        // Common at another depth just as exactly): that rarity is out.
        const poolInfo = getAffixPoolInfo(type);
        const linesMax = (AFFIX_TABLE[rk] || 0) + (poolInfo.fixedHealth ? 1 : 0) + (poolInfo.hasDefense ? 1 : 0);
        const tooMany = Math.max(0, card.stats.length - linesMax) * 6;
        for(const q of qList){
          const pause = breathe(); if(pause) await pause;
          const cands = new Set();
          card.stats.forEach((s, i) => readsOf(s).forEach(raw => {
            if(s.stat === 'Defense' || s.pct) return;
            if(scan && !scanLines.includes(i)) return;
            const v = plainNumber(raw);
            if(!v || v < 10) return;
            Array.from(new Set(scan ? [tiers[i]] : [tiers[i], 'mid', 'low', 'high'])).forEach(t => {
              const ds = depthsForValue(s.stat, rk, q, t, v);
              ds.forEach(d => cands.add(d));
              // (around a misread number only in the line's own tier)
              if(wide && t === tiers[i]){
                // A digit or two misread: the depths around the estimate.
                const f = (d) => gameAffixValue(s.stat, rk, d, q, t);
                let lo = 1, hi = 1;
                while(f(hi) < v && hi < 5e8) hi *= 2;
                while(lo < hi){ const mid = Math.floor((lo + hi) / 2); if(f(mid) < v) lo = mid + 1; else hi = mid; }
                const w = Math.max(20, Math.round(lo * 0.003));
                for(let d = Math.max(1, lo - w); d <= lo + w; d++) cands.add(d);
              }
            });
          }));
          depthSet.forEach(d => cands.add(d)); depthNear.forEach(d => cands.add(d));
          if(wide && ilvls.length){
            // The depths the Item Level shown allows (rounded to the unit).
            ilvls.forEach(({ v: sv, unit }) => {
              const est = sv / (gameItemScore(sv, rk, q) / sv);
              const span = unit === 'm' ? est * 0.06 : unit === 'k' ? 1600 : 50;
              for(let d = Math.max(1, Math.floor(est - span)); d <= est + span; d++) if(ilvlFits(gameItemScore(d, rk, q), sv, unit)) cands.add(d);
            });
          }
          for(const d of cands){
            const pz = breathe(); if(pz) await pz;
            let score = -(qPen || 0) - tooMany, exact = 0;
            card.stats.forEach((s, i) => {
              const want = s.stat === 'Defense' ? gameDefenseValue(rk, d, q) : gameAffixValue(s.stat, rk, d, q, tiers[i]);
              if(want == null) return;
              const c = lineCost(s, want);
              if(c < 0.01){ score += 3; exact++; if(readsOf(s).length > 1 && readsOf(s).some(r => numCost(r, String(want)) >= 0.01)) score -= 0.2; } else if(c <= 1) score += 2 - c; else if(c <= 2) score += 0.3;
            });
            const ilvlOk = ilvls.some(o => ilvlFits(gameItemScore(d, rk, q), o.v, o.unit));
            if(ilvlOk) score += 4;
            if(depthSet.has(d)) score += 3; else if(depthNear.has(d)) score += 1;
            if(!best || score > best.score + 1e-9 || (Math.abs(score - best.score) < 1e-9 && exact > best.exact)) best = { score, exact, d, q, rk, type, cat, tiers, ilvlOk };
          }
        }
      };
      // Rarity not read: a quick pass (exact rolls only) picks it first, so
      // the slower search runs for one rarity.
      if(qs.length && rks.length > 1){
        for(const rk of rks) await tryRarity(rk, qs, false, 0);
        if(best && best.exact > 0) rks = [best.rk];
        best = null;
      }
      if(qs.length) for(const rk of rks) await tryRarity(rk, qs, true, 0);
      // One digit of the quality swapped for a look-alike (104.28 read as
      // 104.26): wins only when the lines fit it clearly better.
      const qAlt = [];
      qs.forEach(q => {
        const t = q.toFixed(2);
        for(let i = 0; i < t.length; i++) DIGIT_PAIRS.forEach(pr => {
          if(pr[0] !== t[i]) return;
          const v = Number(t.slice(0, i) + pr[1] + t.slice(i + 1));
          if(v >= 70 && v <= 105 && !qs.includes(v) && !qAlt.includes(v)) qAlt.push(v);
        });
      });
      // (only the depths where a reading is an exact roll: the alternative
      // has to fit lines exactly to win anyway)
      if(qAlt.length) for(const rk of rks) await tryRarity(rk, qAlt, false, 0.6);
      // Quality not read, or nothing fits it: every quality (a fit with a
      // quality other than the one read must be clearly better).
      const full = card.stats.length * 3 + 4;
      let qScanned = false;
      // The two lines read most cleanly (digits only, longest first).
      const scanLines = card.stats.map((s, i) => [i, readsOf(s).filter(r => /^\d{3,}$/.test(r)).length, (readsOf(s)[0] || '').length])
        .filter(x => x[1] > 0 && card.stats[x[0]].stat !== 'Defense' && !card.stats[x[0]].pct)
        .sort((a, b) => b[1] - a[1] || b[2] - a[2]).slice(0, 2).map(x => x[0]);
      if(!best || (!qs.length && best.score < full * 0.6)){
        const before = best;
        const list = [];
        for(let k = 7000; k <= 10500; k++) list.push(k / 100);
        for(const rk of rks) await tryRarity(rk, list, false, qs.length ? 3 : 0, scanLines.length > 0);
        if(best !== before){ qScanned = true; notes.push(qs.length ? 'quality read differently - check it' : 'quality not read - check it'); }
      }
      if(!best) return { item: null, notes: notes.concat('could not work out depth') };
      // (a Power card: every rolled line its exact roll, at least two)
      const rolledLines = card.stats.filter(s => !s.pct).length;
      if(powerCard && best.exact >= Math.max(2, rolledLines)) best.ilvlOk = true;
      const rollAt = (st, tier) => st === 'Defense' ? gameDefenseValue(best.rk, best.d, best.q) : gameAffixValue(st, best.rk, best.d, best.q, tier);
      // A detail view where no line is (nearly) this depth's roll (tempered - the
      // game scales the dropped lines by new / old quality - or from before
      // an update): its lines are taken as read.
      const asRead = card.detail && !card.stats.some((s, i) => i !== card.reforged && !s.pct && lineCost(s, rollAt(s.stat, best.tiers[i])) <= 1);
      // Values: the exact roll where the read is close, else what was read.
      const values = card.stats.map((s, i) => {
        const want = rollAt(s.stat, best.tiers[i]);
        const read = readsOf(s)[0] || '';
        // Two clean readings (digits only) that disagree: the line is
        // doubtful even when one of them is an exact roll.
        const clean = readsOf(s).filter(r => /^\d+%?$/.test(r)).map(r => r.replace('%', ''));
        // With three or more lines fitting one depth and the Item Level a
        // stray reading cannot fit by chance; with one or two lines (or no
        // Item Level) it can, so it is flagged.
        const weak = card.stats.length <= 2 || !best.ilvlOk;
        // The line the card marks reforged (*): its value is the reforge
        // roll, kept as read when the readings agree.
        if(i === card.reforged){
          const rr = Array.from(new Set(clean));
          if(rr.length === 1) return { v: Number(rr[0]), ok: true, exact: true };
          // Readings that disagree: a roll one of them reads exactly, else
          // the first reading, to check.
          for(const t of ['low', 'mid', 'high']){
            const w2 = s.stat === 'Defense' ? null : rollAt(s.stat, t);
            if(w2 != null && lineCost(s, w2) < 0.01) return { v: w2, ok: true, exact: true };
          }
          const rv = plainNumber(read, !s.pct);
          notes.push(`${s.stat} (reforged): read as ${rv == null ? read : rv} - check it`);
          return { v: rv, ok: false };
        }
        if(asRead){
          // (a second reading can start with the card's edge: "1+1761388")
          const forms = (r) => [plainNumber(r, !s.pct), plainNumber(r.replace(/^.{0,2}\+/, ''), !s.pct)].filter(v => v != null);
          const rs = readsOf(s), vs = Array.from(new Set([].concat(...rs.map(forms))));
          const both = vs.filter(v => rs.every(r => forms(r).includes(v)));
          const v0 = both.length === 1 ? both[0] : plainNumber(read, !s.pct);
          const sure = both.length === 1 && rs.every(r => /^.{0,2}\+?[\d%+]+$/.test(r));
          if(!sure) notes.push(`${s.stat}: read as ${rs.map(r => plainNumber(r, !s.pct)).filter(v => v != null).join(' and ') || read} - check it`);
          return { v: v0, ok: sure, exact: sure };
        }
        const conflict = weak && !s.pct && want != null && clean.some(r => r !== String(want));
        if(want != null && lineCost(s, want) <= Math.max(1.5, String(want).length * 0.34)){
          if(conflict) notes.push(`${s.stat}: read as ${Array.from(new Set(clean)).join(' and ')} - check it (${want} fits)`);
          return { v: want, ok: !conflict, exact: lineCost(s, want) < (s.pct ? 0.15 : 0.01) && !conflict };
        }
        // Another tier (a reforged line keeps its slot's value range).
        for(const t of ['low', 'mid', 'high']){
          const w2 = s.stat === 'Defense' ? null : rollAt(s.stat, t);
          if(w2 != null && lineCost(s, w2) < 0.5) return { v: w2, ok: true, exact: lineCost(s, w2) < 0.01 };
        }
        const pv = plainNumber(read, !s.pct);
        // A detail view marks its reforged line (*): with the depth printed
        // and the Item Level fitting, every other line is its roll.
        const ilvlNear = best.ilvlOk || (card.ilvlReads || []).some(r => numCost(String(r.raw), String(Math.floor(gameItemScore(best.d, best.rk, best.q)))) <= 1);
        // (not when the card says a line is reforged but no line's * read)
        if(card.detail && want != null && i !== card.reforged && !(card.reforgeNote && card.reforged < 0) && ilvlNear && (depthSet.has(best.d) || depthNear.has(best.d))
          && card.stats.filter((o, k) => k !== i && o.stat !== 'Defense' && lineCost(o, rollAt(o.stat, best.tiers[k])) <= 1).length >= 2){
          notes.push(`${s.stat}: read as ${pv == null ? read : pv} - check it (${want} fits)`);
          return { v: want, ok: false };
        }
        // (a detail view marks its reforged line, so this is an item from
        // before a game update changed the rolls)
        notes.push(card.detail && card.reforged >= 0 ? `${s.stat} ${pv == null ? read : pv}: not this depth's roll (an older item?) - check it` : `${s.stat} ${pv == null ? read : pv}: no exact roll (reforged?) - check it`);
        return { v: pv, ok: false };
      });
      // A card has exactly AFFIX_TABLE[rarity] rolled lines, plus Health on
      // a Helm / Shoulders / Chest / Legs and Defense on armor: fewer means
      // it is cut off (its bottom edge can hide under the bottom bar).
      const pool = getAffixPoolInfo(best.type);
      const wantLines = (AFFIX_TABLE[best.rk] || 0) + (pool.fixedHealth ? 1 : 0) + (pool.hasDefense ? 1 : 0);
      card.complete = card.stats.length >= wantLines;
      if(card.stats.length > wantLines) notes.push(`${card.stats.length} stat lines read, a ${RAR_LABEL[best.rk]} ${best.type} has ${wantLines} - check them`);
      // With every line its exact roll the depth is certain (tiers are
      // fixed); the Item Level only matters when lines are off.
      if(!best.ilvlOk && best.exact < card.stats.length) notes.push((card.powerReads || []).length ? 'Power not read clearly - check depth' : 'Item Level not read clearly - check depth');
      if(!card.complete) notes.push('card may be cut off at the bottom - check its last lines');
      const rk = best.rk, cat = best.cat;
      let name = cat ? cat.name : cleanName(card.name);
      const qText = (Math.round(best.q * 100) / 100).toFixed(2).replace('.', ',').replace(/,00$/, '').replace(/(,\d)0$/, '$1') + '%';
      const item = {
        name: name || `${RAR_LABEL[rk]} ${best.type}`,
        type: best.type,
        rarity: RAR_LABEL[rk],
        rarityKey: rk,
        depth: String(best.d),
        depthCustom: true,
        quality: qText,
        score: String(gameItemScore(best.d, rk, best.q)),
        exactItem: true,
        scoreExact: false,
        affixes: statNames.slice(),
        affixValues: values.map(x => (x.v == null ? '' : String(x.v))),
        effectName: cat ? formatEffectName(cat.effect) : '',
        effectDescription: cat ? composeEffectDescription(getEffectDescription(cat.name)) : '',
        reforged: card.reforged >= 0,
        reforgedAffixIndex: card.reforged >= 0 ? card.reforged : null,
        formulaVersion: GAME_ITEM_FORMULA_VERSION,
      };
      const bad = values.filter(x => !x.ok).length;
      // What to show the player to check: the lines read with doubt, the
      // quality / Item Level line when those were not read clearly.
      const doubt = {
        lines: values.map((x, i) => (x.ok ? -1 : i)).filter(i => i >= 0),
        quality: qScanned,
        depth: !best.ilvlOk && best.exact < card.stats.length,
      };
      const allExact = values.every(x => x.ok && x.exact);
      return { item, notes, doubt, exactLines: values.map(x => !!(x.ok && x.exact)), sure: bad === 0 && allExact && (best.ilvlOk || allExact) && card.complete && !qScanned, score: best.score };
    }

    // Common / Rare / Epic names are built from fixed word lists
    // (gameGenerateItemName): each read word becomes the closest one.
    function cleanName(read){
      const vocab = new Set(['of', 'the']);
      const add = (s) => String(s).split(/\s+/).forEach(w => w && vocab.add(w.replace(/^of$/, 'of')));
      GAME_NAME_PREFIXES.forEach(add); GAME_NAME_SUFFIXES.forEach(add);
      Object.values(GAME_NAME_MASTERY_TOKENS).forEach(t => { t.prefixes.forEach(add); t.suffixes.forEach(add); });
      Object.values(GAME_NAME_BASES).forEach(l => l.forEach(add));
      const words = Array.from(vocab);
      return String(read || '').split(/\s+/).filter(Boolean).map(w => {
        // ("HO{{0W" = HOLLOW)
        const raw = w.replace(/[{}\[\]|!]/g, 'l').replace(/0/g, 'o').replace(/[^A-Za-z']/g, '');
        if(!raw) return '';
        const lw = raw.toLowerCase();
        if(lw === 'of' || lw === 'the' || lw === 'af' || lw === 'df' || lw === 'cf') return lw.length === 3 ? 'the' : 'of';
        let best = null, bs = 0.55;
        words.forEach(x => { const s = sim(x, raw); if(s > bs){ bs = s; best = x; } });
        return best || '';
      }).filter(Boolean).join(' ').replace(/\bThe\b/g, 'the').replace(/\bOf\b/g, 'of');
    }

    // Reads one screenshot: { items: [{ item, notes, sure }], skipped }.
    // The card as it was in the screenshot (JPEG, at most 640 px wide) and
    // where its doubtful lines are (0-1 of its height), to check by eye.
    function cardPreview(prep, card, doubt){
      try{
        const im = prep.image, sc = prep.scale;
        const top = card.top, h = Math.max(1, card.bottom - card.top);
        const sw = Math.round(im.naturalWidth * CROP), sy = top / sc, sh = h / sc;
        const k = Math.min(1, 640 / sw);
        const c = document.createElement('canvas');
        c.width = Math.round(sw * k); c.height = Math.round(sh * k);
        c.getContext('2d').drawImage(im, 0, sy, sw, sh, 0, 0, c.width, c.height);
        const mark = (box, what) => box ? { top: Math.max(0, (box.y0 - top) / h), height: Math.min(1, (box.y1 - box.y0) / h), what } : null;
        const marks = doubt.lines.map(i => mark(card.stats[i].box, card.stats[i].stat))
          .concat(doubt.quality ? [mark(card.qualityBox, 'Quality')] : [])
          .concat(doubt.depth ? [mark(card.slotBox, 'Item Level')] : []).filter(Boolean);
        return { img: c.toDataURL('image/jpeg', 0.82), marks };
      } catch(e){ return null; }
    }

    // onProgress(fraction 0-1) for a progress bar: the page reading is
    // the first half, the cards (second reading, solving) the rest.
    async function readImage(src, onStep, onProgress){
      const prog = (f) => { if(onProgress) onProgress(Math.max(0, Math.min(1, f))); };
      prog(0);
      const im = await loadImage(src);
      if(onStep) onStep('Cleaning up the image');
      const prep = prepare(im);
      if(onStep) onStep('Reading the text');
      prog(0.05);
      progressCb = (p) => prog(0.05 + 0.45 * p);
      let lines;
      try{ lines = await readLines(prep); } finally { progressCb = null; }
      prog(0.5);
      const cards = cardsOf(lines, prep.height, prep);
      let done = 0;
      const items = [], skipped = [];
      const timing = { solve: 0, reread: 0, solve2: 0 };
      for(const c of cards){
        if(c.detail){
          if(!c.stats.length) await readFaintStats(prep, c);
          let guessed = 0;
          for(const u of (c.unread || []).slice().reverse()){
            const t = await rereadLine(prep, u.box, true);
            let sl = t && statLine(t);
            // Still no stat name: the Legendary / Mythic's own affix list
            // names it below, by position.
            if(!sl){
              const w = u.box.text.trim().split(/\s+/), k = w.findIndex(x => /[A-Za-z]{3,}/.test(x));
              const raw = w.slice(0, k < 0 ? w.length : k).join('').replace(/^[^\d]+/, '');
              if(!/\d{3}/.test(raw)) continue;
              sl = { raw, stat: null, pct: false }; guessed++;
            }
            sl.box = u.box; c.stats.splice(u.at, 0, sl);
            if(c.reforged >= u.at) c.reforged++;
          }
          if(guessed){
            const rk = String(c.rarity || '').toLowerCase();
            const cat = (rk === 'legendary' || rk === 'mythic') ? catalogFor(c, rk) : null;
            if(cat && cat.affixes && cat.affixes.length === c.stats.length && c.stats.every((x, i) => !x.stat || x.stat === cat.affixes[i])) c.stats.forEach((x, i) => { if(!x.stat){ x.stat = cat.affixes[i]; x.pct = x.stat === 'Crit Damage'; } });
            else c.stats = c.stats.filter(x => x.stat);
          }
        }
        if(!c.stats.length){ skipped.push({ name: c.name, why: 'no stat lines (cut off?)' }); continue; }
        if(!c.complete && c.stats.length < 2){ skipped.push({ name: c.name, why: 'cut off at the bottom' }); continue; }
        let t0 = performance.now();
        let r = await solve(c);
        timing.solve += performance.now() - t0;
        // Not every line its exact roll (or quality / Item Level unsure):
        // read this card's lines again one by one, larger, and solve with
        // both readings.
        if(c.complete || c.detail){
          if(onStep) onStep('Reading doubtful lines again');
          t0 = performance.now();
          for(const s of c.stats){
            const t = await rereadLine(prep, s.box, !!c.detail, c.faint);
            if(!t) continue;
            const s2 = statLine(t);
            const raw2 = s2 ? s2.raw : t.split(/\s+/)[0];
            if(raw2 && raw2 !== s.raw) s.raws = [s.raw, raw2];
          }
          if(c.qualityBox){ const t = await rereadLine(prep, c.qualityBox, !!c.detail); const q2 = t && qualityOf(t); if(q2) c.qualityRaws = [q2]; }
          if(c.slotBox){
            const t = await rereadLine(prep, c.slotBox, true);
            if(!((c.powerReads || []).length && !hasIlvl(t || ''))){ const il = t && (c.detail ? ((x) => x && { raw: x, unit: '' })(digitsAfter(t, DETAIL_ILVL)) : ilvlOf(t)); if(il) c.ilvlReads = (c.ilvlReads || []).concat([il]); }
          }
          c.complete = true; // recomputed by solve
          timing.reread += performance.now() - t0; t0 = performance.now();
          const r2 = await solve(c);
          timing.solve2 += performance.now() - t0;
          if(r2.item) r = r2;
        }
        if(!r.item){ skipped.push({ name: c.name, why: r.notes.join('; ') }); continue; }
        if(!c.complete){ skipped.push({ name: r.item.name, why: 'cut off at the bottom - scroll so the whole card shows' }); continue; }
        if(r.notes.length) r.preview = cardPreview(prep, c, r.doubt || { lines: [], quality: false, depth: false });
        items.push(r);
        prog(0.5 + 0.5 * (++done) / cards.length);
      }
      prog(1);
      return { items, skipped, cards, lines, timing };
    }

    return { readImage, solve, cardsOf, numCost, cleanName };
  })();
  window.JBItemOCR = ITEM_OCR;
