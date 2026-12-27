/* Fenris A4: protokol, BLE-forbindelse og styring.
   Alt, der afhænger af protokollen, står i denne fil. Siden (index.html) kender ingen bytes.
   EQ og loudness følger claude/Fenris_EQ_plan.md. */
(function (root) {
  'use strict';

  const SERVICE = 'f3e1a400-6b1d-4c52-9a77-464e52495301';
  const CONTROL = 'f3e1a402-6b1d-4c52-9a77-464e52495301';  // 12 bytes, læs og skriv

  // Tider, som kan ændres her og kun her
  const POLL_MS = 5000;            // læsning, mens appen er åben. Virkningen på AAC er ikke målt
  const SEND_MS = 150;             // mindste tid mellem to skrivninger

  const CONNECT_MS = 12000;        // hele forbindelsen: forbind, find tjeneste, find værdi
  const OP_MS = 5000;              // så længe venter brugeren på én læsning eller skrivning
  const HANG_MS = 12000;           // hænger den stadig, lukkes forbindelsen. PolyBLE giver selv op efter 10 sek.
  const SWITCH_MS = 10000;         // så længe ventes der på et kildeskift
  const DEVICE_KEY = 'fenris-enhed';
  const VERIFY_MS = 400;           // tid mellem to kontroller af en sendt lydstyrke
  const LED_MIN = 10;              // laveste LED-styrke i %. Foreløbigt tal, som skal ses på højttaleren

  const VERSION = 1, SIZE = 12;
  const KEEP = 0xff;               // KUN byte 7-10: skriv = "rør ikke", læs = "findes ikke i firmwaren" eller
                                   // for byte 9-10: standby. Kilden alene: opkald eller anden ukendt kilde.
                                   // I byte 2-6 er 0xff altid -1 dB.
  const EQ_MIN = -12, EQ_MAX = 3;
  const BANDS = ['100 Hz', '300 Hz', '1 kHz', '3 kHz', '10 kHz'];
  // Som på fjernbetjeningen. TV = HDMI ARC, D1 = optisk. Numrene er vores egne; firmwaren oversætter til sine.
  const SOURCES = { 0: 'Bluetooth', 1: 'TV', 2: 'D1', 3: 'AUX', 4: 'PHONO' };
  // ledMode: 0 = LED slukket i standby, 1 = tændt i standby. ledLevel: 0-100 %, når højttaleren er tændt.
  // Argons eget lys er 1 og 100. Farverne er faste (Bluetooth blå, andre indgange hvid, standby rød) og vælges ikke her.
  // volume: procent. Højttaleren har 17 trin (0-16), og trin n svarer til VOLUME[n].
  const VOLUME = [0, 6, 13, 19, 25, 31, 38, 44, 50, 56, 63, 69, 75, 81, 88, 94, 100];
  const volumeStep = v => VOLUME.reduce((best, p, i) => Math.abs(p - v) < Math.abs(VOLUME[best] - v) ? i : best, 0);
  // Byte 11: læs = codec på den lyd, der spiller over Bluetooth lige nu. Skriv = altid 0.
  const CODECS = { 1: 'SBC', 2: 'AAC' };               // 0 = intet spiller, eller ukendt
  const OPTIONAL = { ledMode: 7, ledLevel: 8, volume: 9, source: 10 };

  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

  function encode(s) {
    if (!Array.isArray(s.eq) || s.eq.length !== 5 || !s.eq.every(Number.isFinite)) throw fail('data', 'EQ-værdierne er ugyldige');
    const b = new Uint8Array(SIZE);
    b[0] = VERSION;
    b[1] = (s.eqOn ? 1 : 0) | (s.loudOn ? 2 : 0);
    for (let i = 0; i < 5; i++) b[2 + i] = clamp(Math.round(s.eq[i]), EQ_MIN, EQ_MAX) & 0xff;
    for (const k in OPTIONAL) {
      // Kontrolleres før de lægges i en byte, hvor 300 ellers ville blive til 44
      if (s[k] != null && !(Number.isInteger(s[k]) && s[k] >= 0 && s[k] < KEEP)) throw fail('data', k + ' er ugyldig');
      b[OPTIONAL[k]] = s[k] == null ? KEEP : s[k];
    }
    if (b[8] < LED_MIN) b[8] = LED_MIN;
    b[11] = 0;
    const bad = validate(b);
    if (bad) throw fail('data', bad);
    return b;
  }

  function decode(view) {
    const b = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    const bad = check(b);
    if (bad) throw fail('data', bad);
    const s = { eqOn: !!(b[1] & 1), loudOn: !!(b[1] & 2), eq: [] };
    for (let i = 0; i < 5; i++) s.eq.push((b[2 + i] << 24) >> 24);
    s.codec = CODECS[b[11]] || null;   // kun et mærke i appen, så en ukendt codec spærrer ikke for styringen
    for (const k in OPTIONAL) s[k] = b[OPTIONAL[k]] === KEEP ? null : b[OPTIONAL[k]];
    return s;
  }

  // Byte 0-10: samme regler ved læsning og skrivning
  function check(b) {
    if (b.length !== SIZE) return 'forkert længde (' + b.length + ')';
    if (b[0] !== VERSION) return 'ukendt protokolversion ' + b[0];
    if (b[1] & ~3) return 'ukendte bits i byte 1';
    for (let i = 2; i < 7; i++) {
      const v = (b[i] << 24) >> 24;
      if (v < EQ_MIN || v > EQ_MAX) return 'EQ-bånd ' + (i - 1) + ' uden for grænsen';
    }
    if (b[7] !== KEEP && b[7] > 1) return 'ukendt LED-tilstand';
    if (b[8] !== KEEP && b[8] > 100) return 'LED-lysstyrke over 100';
    if (b[9] !== KEEP && b[9] > 100) return 'lydstyrke over 100';
    if (b[10] !== KEEP && !(b[10] in SOURCES)) return 'ukendt kilde';
    return null;
  }
  // De samme kontroller skal ligge i firmwaren. Hele beskeden afvises, hvis én byte er ugyldig.
  const validate = b => check(b) || (b[11] !== 0 ? 'byte 11 er ikke 0' : null);

  function fail(code, text) { const e = new Error(text); e.code = code; return e; }
  function timeout(p, ms, text) {
    let t;
    return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(fail('timeout', text)), ms); })])
      .finally(() => clearTimeout(t));
  }

  // Samme fysiske enhed kan komme som et nyt objekt. ID'et er det, der tæller.
  const idOf = device => device && (device.id || device);

  /* Rigtig forbindelse. Samme metoder som DemoSpeaker i fenris-demo.js. */
  class BleSpeaker {
    constructor() { this.device = null; this.onlost = null; this.control = null; this.known = new WeakSet(); this.run = 0; this.live = null; this.open = new Map(); }
    // Husker hver Bluetooth-handling pr. enhed, til den virkelig er slut, også efter afbrydelse og timeout.
    _track(device, p) {
      const set = this.open.get(idOf(device)) || new Set(); this.open.set(idOf(device), set);
      const q = p.then(() => {}, () => {}).then(() => { set.delete(q); });
      set.add(q); return p;
    }
    // PolyBLE opgiver selv igangværende handlinger ved afbrydelse, men ikke hvis siden er åben i to faner.
    async _idle(device) {
      const set = this.open.get(idOf(device));
      if (!set || !set.size) return;
      try { await timeout(Promise.all([...set]), HANG_MS, ''); }
      catch (_) { throw fail('busy', 'Den forrige Bluetooth-handling er ikke afsluttet. Genindlæs siden, og prøv igen.'); }
    }
    _use(device) {
      this.device = device;
      if (this.known.has(device)) return;
      this.known.add(device);
      device.addEventListener('gattserverdisconnected', () => {
        // Et forsinket signal fra en gammel forbindelse må ikke lukke den nye
        if (this.device !== device || device.gatt.connected) return;
        this.live = null; if (this.onlost) this.onlost();
      });
    }
    // Finder højttaleren fra sidst uden at vise listen. PolyBLE husker godkendte enheder pr. adresse.
    async recall() {
      try {
        const run = this.run, id = root.localStorage.getItem(DEVICE_KEY), bt = root.navigator.bluetooth;
        if (!id || !bt || !bt.getDevices) return false;
        const d = (await timeout(bt.getDevices(), 3000, '')).find(x => x.id === id);
        if (!d || this.device || run !== this.run) return false;   // brugeren er selv gået i gang imens
        this._use(d);
        return true;
      } catch (_) { return false; }
    }
    // Skal kaldes direkte fra et tryk.
    async connect() {
      const run = ++this.run;          // hvert forsøg har sit nummer. Kun det nyeste må ændre noget
      const nav = root.navigator || {}, bt = nav.bluetooth;   // i Safari leveres den af PolyBLE
      if (!bt && nav.standalone) throw fail('standalone', 'PolyBLE er ikke aktiv, når appen er åbnet som webapp.');
      if (!bt) throw fail('unsupported', 'Siden har ikke adgang til Bluetooth.');
      if (!this.device) {
        try {
          const d = await bt.requestDevice({
            // Kun tjenestens ID, aldrig navnet: den endelige firmware kan annoncere uden navn
            filters: [{ services: [SERVICE] }]
          });
          if (run !== this.run) throw fail('stale', 'Forsøget blev afbrudt.');
          this._use(d);
          try { root.localStorage.setItem(DEVICE_KEY, d.id); } catch (_) {}
        } catch (e) {
          if (e.code === 'stale') throw e;
          if (e.name === 'NotFoundError') throw fail('notfound', 'Ingen højttaler blev valgt.');
          if (e.name === 'SecurityError') throw fail('blocked', 'Siden har ikke lov til at bruge Bluetooth her.');
          if (e.name === 'NotSupportedError') throw fail('unsupported', 'Bluetooth er slået fra, eller PolyBLE har ikke fået adgang til det.');
          throw e;
        }
      }
      const device = this.device; this.control = null;
      const current = () => { if (run !== this.run) throw fail('stale', 'Forsøget blev afbrudt.'); };
      await this._idle(device); current();
      this.live = idOf(device);              // enheden, som det nyeste forsøg eller den aktuelle forbindelse bruger
      try {
        const setup = (async () => {
          const server = await device.gatt.connect();
          // Lykkes et opgivet forsøg alligevel, lukkes det, medmindre et nyere bruger netop den enhed
          if (run !== this.run && this.live !== idOf(device)) { try { device.gatt.disconnect(); } catch (_) {} }
          current();
          const service = await server.getPrimaryService(SERVICE); current();
          let control = null;
          try { control = await service.getCharacteristic(CONTROL); }
          catch (e) { if (e.name !== 'NotFoundError') throw e; }
          current(); this.control = control;
        })();
        this._track(device, setup).catch(() => {});
        await timeout(setup, CONNECT_MS, 'Højttaleren svarede ikke.');
      } catch (e) {
        if (run === this.run) {
          this.run++; this.live = null; this.device = null;   // næste tryk søger forfra
          try { device.gatt.disconnect(); } catch (_) {}
        }
        throw typeof e.code === 'string' ? e : fail('notfound', 'Højttaleren kunne ikke nås.');
      }
      return { control: !!this.control };
    }
    disconnect() {
      this.run++; this.live = null; this.control = null;
      if (this.device) { try { this.device.gatt.disconnect(); } catch (_) {} }
    }
    // Uden timeout her: Controller skal vide, hvornår selve Bluetooth-handlingen er slut.
    readControl() { return this._track(this.device, this.control.readValue()); }
    // Skrivning med svar, så en ATT-fejl (0x13) når frem. Ældre browsere har kun writeValue.
    async writeControl(b) {
      const c = this.control;
      try { await this._track(this.device, c.writeValueWithResponse ? c.writeValueWithResponse(b) : c.writeValue(b)); }
      catch (e) { throw typeof e.code === 'string' ? e : fail('rejected', 'højttaleren tog ikke imod den'); }
    }
  }

  /* Styring: samler ændringer, sender højst hver 150 ms og læser altid værdien tilbage.
     real    = det, højttaleren sidst har bekræftet
     sending = ønsker, der er på vej. pending = ønsker, der endnu ikke er sendt
     session = nummer på forbindelsen. Alt fra en gammel forbindelse kasseres og sendes aldrig igen,
               så en gammel lydstyrke ikke kan skrue op bagefter. */
  class Controller {
    constructor(speaker, emit) {
      this.sp = speaker; this.emit = emit;
      this.real = null; this.pending = {}; this.sending = null; this.held = {};
      this.switching = null;           // { to, at, last }: kildeskift uden bekræftelse. last = seneste gode læsning
      this.check = null;               // { volume, good, bad }: sendt lydstyrke, der mangler bekræftelse
      this.online = false; this.canControl = false;
      this.timer = 0; this.tail = Promise.resolve();
      this.session = 0; this.polling = 0; this.badReads = 0; this.connecting = null;
      speaker.onlost = () => this._lost();
    }
    // Værdien, som brugeren skal se: højttalerens plus det, der endnu ikke er sendt.
    // En skyder, som brugeren holder på, bliver hvor den er, uanset hvad en læsning svarer.
    get state() {
      if (!this.real) return null;
      const s = Object.assign({}, this.real, this.sending, this.pending), h = this.held;
      s.source = this.real.source;     // kilden vises først som skiftet, når højttaleren svarer det
      if (this.check && !('volume' in this.pending) && !(this.sending && 'volume' in this.sending)) s.volume = this.check.volume;
      s.eq = s.eq.map((v, i) => h['eq' + i] == null ? v : h['eq' + i]);
      for (const k of ['volume', 'ledLevel']) if (h[k] != null) s[k] = h[k];
      return s;
    }
    hold(key, v) { this.held[key] = v; }
    release(key) { delete this.held[key]; this.emit('change'); }
    // GATT tåler kun én handling ad gangen. Næste begynder først, når den forrige virkelig er slut,
    // også selv om brugeren har fået besked om, at den tog for lang tid.
    _queue(fn) {
      const n = this.session, stale = () => fail('stale', 'Forbindelsen blev afbrudt.');
      return new Promise((yes, no) => {
        this.tail = this.tail.then(async () => {
          if (n !== this.session || !this.online) return no(stale());
          let slow, hang;
          const hung = new Promise(done => {
            slow = setTimeout(() => no(n === this.session ? fail('timeout', 'højttaleren svarede ikke') : stale()), OP_MS);
            hang = setTimeout(() => { done(); if (n === this.session) this._drop(); }, HANG_MS);
          });
          try {
            const v = await Promise.race([Promise.resolve().then(fn), hung]);
            if (n === this.session) yes(v); else no(stale());
          } catch (e) { no(n === this.session ? e : stale()); }
          clearTimeout(slow); clearTimeout(hang);
        });
      });
    }
    async _read() {
      const v = await this._queue(() => this.sp.readControl());
      try { const s = decode(v); this.badReads = 0; return s; }
      catch (e) { if (++this.badReads === 3) this.emit('baddata', e.message); throw e; }
    }
    _got(s) {
      this.real = s;
      const w = this.switching, c = this.check;
      if (w && s.source != null) w.last = Date.now();   // en ukendt kilde (255) beviser ingenting
      if (w && s.source === w.to && !('source' in this.pending)) this.switching = null;
      // Bekræftet, eller standby (null), hvor lydstyrken ikke kan læses
      if (c && (s.volume == null || volumeStep(s.volume) === volumeStep(c.volume))) { this.check = null; clearTimeout(this.settle); }
      // Tæl også læsningerne efter EQ og lys med, men giv højttaleren tid imellem dem
      else if (c && Date.now() - c.at >= VERIFY_MS - 50) { c.good++; c.at = Date.now(); }
    }
    // Under et kildeskift læses der hvert sekund, til højttaleren svarer den nye kilde.
    _watch() {
      clearInterval(this.watch);
      this.watch = setInterval(() => {
        if (!this.switching) return clearInterval(this.watch);
        if (Date.now() - this.switching.at < SWITCH_MS) return this.poll();
        const w = this.switching; this.switching = null; clearInterval(this.watch);
        // seen: højttaleren har for nylig svaret med en anden kilde. Ellers ved vi det ikke.
        this.emit('notswitched', { to: w.to, seen: Date.now() - w.last < 3000 }); this.emit('change');
      }, 1000);
    }
    connect() {                        // to hurtige tryk giver ét forsøg
      if (!this.connecting) this.connecting = this._connect().finally(() => { this.connecting = null; });
      return this.connecting;
    }
    async _connect() {
      if (this.online) this.disconnect();
      const n = ++this.session;
      const r = await this.sp.connect();
      if (n !== this.session) { this.sp.disconnect(); throw fail('stale', 'Forbindelsen blev afbrudt.'); }
      this.tail = Promise.resolve(); this.polling = 0; this.badReads = 0; this.switching = null; this.check = null;
      this.pending = {}; this.sending = null; this.held = {}; this.real = null;
      this.online = true; this.canControl = false;
      if (r.control) {
        try { this.real = await this._read(); this.canControl = true; }
        catch (e) {
          if (n !== this.session) throw fail('stale', 'Forbindelsen blev afbrudt.');
          if (e.code !== 'data') { this.disconnect(); throw fail('notfound', 'Højttaleren svarede ikke.'); }
          this.emit('warning', 'Styring er slået fra: ' + e.message);
        }
      }
      if (n !== this.session) throw fail('stale', 'Forbindelsen blev afbrudt.');
      this.emit('change');
    }
    // _lost først: browseren melder ellers vores egen afbrydelse som et uventet tab.
    disconnect() { if (this.online) this._lost(true); else this.session++; this.sp.disconnect(); }
    _drop() { this._lost(); this.sp.disconnect(); }
    _lost(wanted) {
      if (!this.online) return;
      this.session++;
      clearTimeout(this.timer); this.timer = 0; clearInterval(this.watch); clearTimeout(this.settle);
      const info = {
        wanted: !!wanted, source: this.real ? this.real.source : null,
        switchingTo: this.switching ? this.switching.to : null,
        unsent: !!this.sending || !!this.check || Object.keys(this.pending).length > 0
      };
      this.switching = null; this.check = null;
      this.online = this.canControl = false; this.real = null; this.pending = {}; this.sending = null; this.held = {};
      this.emit('lost', info);
    }
    set(patch) {
      if (!this.canControl) return;
      if ('source' in patch) {
        if (patch.source === this.real.source && !this.switching) return;
        this.switching = { to: patch.source, at: Date.now(), last: 0 }; this._watch();
      }
      Object.assign(this.pending, patch);
      if (!this.timer) this.timer = setTimeout(() => this._flush(), SEND_MS);
      this.emit('change');
    }
    // Blev alt det, brugeren bad om, til noget? null = ja, ellers navnet på det første, der ikke gjorde.
    _refused(p, out) {
      const r = this.real;
      if (r.eqOn !== !!out.eqOn || r.eq.join() !== out.eq.join() || (r.loudOn && !out.loudOn)) return 'lyden';
      if (p.ledMode != null && r.ledMode != null && r.ledMode !== p.ledMode) return 'lyset';
      if (p.ledLevel != null && r.ledLevel != null && r.ledLevel !== Math.max(LED_MIN, p.ledLevel)) return 'lyset';
      return null;
    }
    async _flush() {
      if (this.sending) { this.timer = setTimeout(() => this._flush(), 50); return; }
      this.timer = 0;
      const n = this.session, p = this.sending = this.pending; this.pending = {};
      // Byte 7-10 sendes kun, når brugeren selv har ændret dem. Ellers kunne en gammel
      // lydstyrke i appen skrue op for højttaleren, efter at telefonen har skruet ned.
      const out = Object.assign({}, this.real, { ledMode: null, ledLevel: null, volume: null, source: null }, p);
      let failed = null, read = false;
      // Kun en ny lydstyrke erstatter kontrollen af den forrige
      if ('volume' in p) { this.check = null; clearTimeout(this.settle); }
      try { await this._queue(() => this.sp.writeControl(encode(out))); } catch (e) { failed = e; }
      if (n !== this.session) return;
      try { const s = await this._read(); if (n === this.session) { this._got(s); read = true; } } catch (_) {}
      if (n !== this.session) return;  // en gammel kommando må ikke røre den nye forbindelse
      this.sending = null;
      // Tre udfald: afvist (højttaleren sagde nej, eller en god læsning viser det), lykkedes, eller vi ved det ikke.
      // En timeout er ikke et nej: læsningen bagefter afgør det.
      let no = failed && failed.code !== 'timeout' ? failed.message : null;
      if (!no && read) { const what = this._refused(p, out); if (what) no = 'højttaleren beholdt sin indstilling for ' + what; }
      if (no) {
        if ('source' in p) this.switching = null;
        this.emit('rejected', no);
      } else {
        // Firmware uden loudness ignorerer bit 1 og svarer 0. Det er ikke en fejl.
        if (read && p.loudOn) this.emit('loudness', this.real.loudOn);
        if (p.volume != null && !(read && (this.real.volume == null || volumeStep(this.real.volume) === volumeStep(p.volume))))
          this.check = { volume: p.volume, good: 0, bad: 0, at: Date.now() };
        // Lydstyrke og kilde følges op for sig. Resten kan vi kun sige, at vi ikke ved
        if (!read && Object.keys(p).some(k => k !== 'volume' && k !== 'source')) this.emit('unconfirmed', { volume: null });
      }
      if (this.check && !this._conclude()) this._verify();
      this.emit('change');
    }
    // Højttaleren ændrer lydstyrken lidt efter svaret. Læs igen, før skyderen flyttes tilbage.
    // Kommandoen gentages aldrig: en anden værdi kan også komme fra telefonen eller fjernbetjeningen.
    _verify() {
      const n = this.session, c = this.check;
      clearTimeout(this.settle);
      this.settle = setTimeout(async () => {
        const r = await this.poll();
        if (n !== this.session || this.check !== c) return;
        if (r === 'fail') c.bad++;     // gode læsninger tælles i _got(); en mislykket læsning siger intet om lydstyrken
        if (!this._conclude()) return this._verify();
        this.emit('change');
      }, VERIFY_MS);
    }
    // Efter 3 gode læsninger med en anden værdi, eller 3 mislykkede, vises det, vi ved
    _conclude() {
      const c = this.check;
      if (c.good < 3 && c.bad < 3) return false;
      this.check = null; clearTimeout(this.settle);
      this.emit('unconfirmed', { volume: c.good ? this.real.volume : null });
      return true;
    }
    // 'ok' = ny værdi læst, 'fail' = læsningen mislykkedes, 'skip' = noget andet var i gang
    async poll() {
      if (!this.canControl || this.sending || this.timer || this.polling) return 'skip';
      const n = this.session; let result = 'skip'; this.polling = n;
      try {
        const s = await this._read();
        if (n === this.session && !this.sending && !this.timer) { this._got(s); result = 'ok'; this.emit('change'); }
      } catch (_) { result = 'fail'; }
      if (this.polling === n) this.polling = 0;
      return result;
    }
  }

  root.Fenris = {
    SERVICE, CONTROL, KEEP, POLL_MS, SEND_MS, LED_MIN, EQ_MIN, EQ_MAX, BANDS, SOURCES, VOLUME, volumeStep,
    encode, decode, validate, BleSpeaker, Controller
  };
})(typeof self !== 'undefined' ? self : globalThis);
