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

  const SWITCH_MS = 10000;         // så længe ventes der på et kildeskift
  const DEVICE_KEY = 'fenris-enhed';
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
    const b = new Uint8Array(SIZE);
    b[0] = VERSION;
    b[1] = (s.eqOn ? 1 : 0) | (s.loudOn ? 2 : 0);
    for (let i = 0; i < 5; i++) b[2 + i] = clamp(Math.round(s.eq[i]), EQ_MIN, EQ_MAX) & 0xff;
    for (const k in OPTIONAL) b[OPTIONAL[k]] = s[k] == null ? KEEP : s[k];
    if (b[8] < LED_MIN) b[8] = LED_MIN;
    b[11] = 0;
    return b;
  }

  function decode(view) {
    const b = new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    if (b.length !== SIZE) throw new Error('Styreværdien er ' + b.length + ' bytes, ikke ' + SIZE);
    if (b[0] !== VERSION) throw new Error('Ukendt protokolversion ' + b[0]);
    const s = { eqOn: !!(b[1] & 1), loudOn: !!(b[1] & 2), eq: [] };
    for (let i = 0; i < 5; i++) s.eq.push((b[2 + i] << 24) >> 24);
    s.codec = CODECS[b[11]] || null;
    for (const k in OPTIONAL) s[k] = b[OPTIONAL[k]] === KEEP ? null : b[OPTIONAL[k]];
    return s;
  }

  // De samme kontroller skal ligge i firmwaren. Hele beskeden afvises, hvis én byte er ugyldig.
  function validate(b) {
    if (b.length !== SIZE) return 'forkert længde';
    if (b[0] !== VERSION) return 'forkert version';
    if (b[1] & ~3) return 'ukendte bits i byte 1';
    for (let i = 2; i < 7; i++) {
      const v = (b[i] << 24) >> 24;
      if (v < EQ_MIN || v > EQ_MAX) return 'EQ-bånd ' + (i - 1) + ' uden for grænsen';
    }
    if (b[7] !== KEEP && b[7] > 1) return 'ukendt LED-tilstand';
    if (b[8] !== KEEP && b[8] > 100) return 'LED-lysstyrke over 100';
    if (b[9] !== KEEP && b[9] > 100) return 'lydstyrke over 100';
    if (b[10] !== KEEP && !(b[10] in SOURCES)) return 'ukendt kilde';
    if (b[11] !== 0) return 'byte 11 er ikke 0';
    return null;
  }

  function fail(code, text) { const e = new Error(text); e.code = code; return e; }
  function timeout(p, ms, text) {
    let t;
    return Promise.race([p, new Promise((_, no) => { t = setTimeout(() => no(fail('timeout', text)), ms); })])
      .finally(() => clearTimeout(t));
  }

  /* Rigtig forbindelse. Samme metoder som DemoSpeaker i fenris-demo.js. */
  class BleSpeaker {
    constructor() { this.device = null; this.onlost = null; this.control = null; this.known = new WeakSet(); }
    _use(device) {
      this.device = device;
      if (this.known.has(device)) return;
      this.known.add(device);
      device.addEventListener('gattserverdisconnected', () => this.device === device && this.onlost && this.onlost());
    }
    // Finder højttaleren fra sidst uden at vise listen. PolyBLE husker godkendte enheder pr. adresse.
    async recall() {
      try {
        const id = root.localStorage.getItem(DEVICE_KEY), bt = root.navigator.bluetooth;
        if (!id || !bt || !bt.getDevices) return false;
        const d = (await timeout(bt.getDevices(), 3000, '')).find(x => x.id === id);
        if (d) this._use(d);
        return !!d;
      } catch (_) { return false; }
    }
    // Skal kaldes direkte fra et tryk.
    async connect() {
      const nav = root.navigator || {}, bt = nav.bluetooth;   // i Safari leveres den af PolyBLE
      if (!bt && nav.standalone) throw fail('standalone', 'PolyBLE er ikke aktiv, når appen er åbnet som webapp.');
      if (!bt) throw fail('unsupported', 'Siden har ikke adgang til Bluetooth.');
      if (!this.device) {
        try {
          const d = await bt.requestDevice({
            // Kun tjenestens ID, aldrig navnet: den endelige firmware kan annoncere uden navn
            filters: [{ services: [SERVICE] }]
          });
          this._use(d);
          try { root.localStorage.setItem(DEVICE_KEY, d.id); } catch (_) {}
        } catch (e) {
          if (e.name === 'NotFoundError') throw fail('notfound', 'Ingen højttaler blev valgt.');
          if (e.name === 'SecurityError') throw fail('blocked', 'Siden har ikke lov til at bruge Bluetooth her.');
          if (e.name === 'NotSupportedError') throw fail('unsupported', 'Bluetooth er slået fra, eller PolyBLE har ikke fået adgang til det.');
          throw e;
        }
      }
      try {
        const setup = (async () => {
          const server = await this.device.gatt.connect();
          const service = await server.getPrimaryService(SERVICE);
          try { this.control = await service.getCharacteristic(CONTROL); }
          catch (e) { if (e.name !== 'NotFoundError') throw e; this.control = null; }
        })();
        setup.catch(() => {});
        await timeout(setup, 12000, 'Højttaleren svarede ikke.');
      } catch (e) {
        try { this.device.gatt.disconnect(); } catch (_) {}
        this.device = null;            // næste tryk søger forfra
        throw typeof e.code === 'string' ? e : fail('notfound', 'Højttaleren kunne ikke nås.');
      }
      return { control: !!this.control };
    }
    disconnect() { if (this.device && this.device.gatt.connected) this.device.gatt.disconnect(); }
    readControl() { return timeout(this.control.readValue(), 5000, 'Læsning tog for lang tid.'); }
    // Skrivning med svar, så en ATT-fejl (planen er 0x13) når frem. Ældre browsere har kun writeValue.
    writeControl(b) {
      const c = this.control;
      return timeout(c.writeValueWithResponse ? c.writeValueWithResponse(b) : c.writeValue(b), 5000, 'højttaleren svarede ikke')
        .catch(e => { throw typeof e.code === 'string' ? e : fail('rejected', 'højttaleren tog ikke imod den'); });
    }
  }

  /* Styring: samler ændringer, sender højst hver 150 ms og læser altid værdien tilbage. */
  class Controller {
    constructor(speaker, emit) {
      this.sp = speaker; this.emit = emit;
      this.real = null; this.pending = {}; this.sending = null; this.held = {};
      this.switching = null;           // { to, at }: kildeskift, som højttaleren ikke har bekræftet
      this.wait = null;                // lydstyrke, som højttaleren endnu ikke er nået til
      this.online = false; this.canControl = false;
      this.timer = 0; this.tail = Promise.resolve();
      speaker.onlost = () => this._lost();
    }
    // Værdien, som brugeren skal se: højttalerens plus det, der endnu ikke er sendt.
    // En skyder, som brugeren holder på, bliver hvor den er, uanset hvad en læsning svarer.
    get state() {
      if (!this.real) return null;
      const s = Object.assign({}, this.real, this.sending, this.pending), h = this.held;
      s.source = this.real.source;     // kilden vises først som skiftet, når højttaleren svarer det
      if (this.wait != null && !('volume' in this.pending) && !(this.sending && 'volume' in this.sending)) s.volume = this.wait;
      s.eq = s.eq.map((v, i) => h['eq' + i] == null ? v : h['eq' + i]);
      for (const k of ['volume', 'ledLevel']) if (h[k] != null) s[k] = h[k];
      return s;
    }
    hold(key, v) { this.held[key] = v; }
    release(key) { delete this.held[key]; this.emit('change'); }
    // GATT tåler kun én handling ad gangen.
    _queue(fn) { const p = this.tail.then(fn); this.tail = p.catch(() => {}); return p; }
    _got(s) {
      this.real = s;
      if (this.switching && s.source === this.switching.to && !('source' in this.pending)) this.switching = null;
    }
    // Under et kildeskift læses der hvert sekund, til højttaleren svarer den nye kilde.
    _watch() {
      clearInterval(this.watch);
      this.watch = setInterval(() => {
        if (!this.switching) return clearInterval(this.watch);
        if (Date.now() - this.switching.at < SWITCH_MS) return this.poll();
        const to = this.switching.to; this.switching = null; clearInterval(this.watch);
        this.emit('notswitched', to); this.emit('change');
      }, 1000);
    }
    async connect() {
      const r = await this.sp.connect(); this.switching = null; this.wait = null;
      this.online = true; this.canControl = false; this.pending = {}; this.sending = null; this.real = null;
      if (r.control) {
        try { this.real = decode(await this._queue(() => this.sp.readControl())); this.canControl = true; }
        catch (e) { if (!this.online) throw e; this.emit('warning', 'Styring er slået fra: ' + e.message); }
      }
      this.emit('change');
    }
    disconnect() { this.sp.disconnect(); this._lost(true); }
    _lost(wanted) {
      if (!this.online) return;
      clearTimeout(this.timer); this.timer = 0; clearInterval(this.watch); clearTimeout(this.settle);
      const source = this.switching ? this.switching.to : this.real && this.real.source;
      this.switching = null; this.wait = null;
      this.online = this.canControl = false; this.real = null; this.pending = {}; this.sending = null; this.held = {};
      this.emit('lost', { wanted, source });
    }
    set(patch) {
      if (!this.canControl) return;
      if ('source' in patch) {
        if (patch.source === this.real.source && !this.switching) return;
        this.switching = { to: patch.source, at: Date.now() }; this._watch();
      }
      Object.assign(this.pending, patch);
      if (!this.timer) this.timer = setTimeout(() => this._flush(), SEND_MS);
      this.emit('change');
    }
    async _flush() {
      if (this.sending) { this.timer = setTimeout(() => this._flush(), 50); return; }
      this.timer = 0;
      const p = this.sending = this.pending; this.pending = {};
      // Byte 7-10 sendes kun, når brugeren selv har ændret dem. Ellers kunne en gammel
      // lydstyrke i appen skrue op for højttaleren, efter at telefonen har skruet ned.
      const out = Object.assign({}, this.real, { ledMode: null, ledLevel: null, volume: null, source: null }, p);
      let error = null, read = false;
      this.wait = null; clearTimeout(this.settle);
      try { await this._queue(() => this.sp.writeControl(encode(out))); } catch (e) { error = e; }
      try { if (this.online) { this._got(decode(await this._queue(() => this.sp.readControl()))); read = true; } }
      catch (e) { error = error || e; }
      this.sending = null;
      if (!this.online) return;
      // Svarer højttaleren slet ikke under et kildeskift, er det ikke en afvisning. _watch læser videre.
      if (!read && this.switching) return this.emit('change');
      if (error && 'source' in p) this.switching = null;
      // Højttaleren ændrer lydstyrken lidt efter svaret. Læs igen, før skyderen flyttes tilbage.
      if (!error && p.volume != null && this.real.volume != null && this.real.volume !== p.volume) {
        this.wait = p.volume;
        this.settle = setTimeout(async () => { await this.poll(); this.wait = null; this.emit('change'); }, 400);
      }
      // Firmwaren sender måske ingen fejlkode. Så ses en afvisning kun ved, at EQ ikke blev som sendt.
      const r = this.real;
      if (!error && (r.eqOn !== !!out.eqOn || r.eq.join() !== out.eq.join() || (r.loudOn && !out.loudOn)))
        error = new Error('højttaleren beholdt sine værdier');
      if (error) this.emit('rejected', error.message);
      // Firmware uden loudness ignorerer bit 1 og svarer 0. Det er ikke en fejl.
      else if (p.loudOn) this.emit('loudness', this.real.loudOn);
      this.emit('change');
    }
    async poll() {
      if (!this.canControl || this.sending || this.timer) return;
      try {
        const s = decode(await this._queue(() => this.sp.readControl()));
        if (this.online && !this.sending && !this.timer) { this._got(s); this.emit('change'); }
      } catch (_) { /* næste læsning prøver igen */ }
    }
  }

  root.Fenris = {
    SERVICE, CONTROL, KEEP, POLL_MS, SEND_MS, LED_MIN, EQ_MIN, EQ_MAX, BANDS, SOURCES, VOLUME, volumeStep,
    encode, decode, validate, BleSpeaker, Controller
  };
})(typeof self !== 'undefined' ? self : globalThis);
