/* Simuleret Fenris A4. Taler samme bytes som den rigtige højttaler skal gøre.
   Den efterligner aftalen i protokollen, ikke lyden og ikke radioen.
   EQ og loudness følger claude/Fenris_EQ_plan.md. Som i planen svarer den med de valgte
   værdier og aldrig med loudness-tillægget, så det beregnes ikke her. */
(function (root) {
  'use strict';
  const F = root.Fenris;
  const wait = ms => new Promise(r => setTimeout(r, ms));
  const FACTORY = { eqOn: false, loudOn: false, eq: [0, 0, 0, 0, 0], ledMode: 1, ledLevel: 100, volume: 38, source: 0 };
  // Lydstyrke og kilde (byte 9-10) gemmes ikke her. Det står højttaleren selv for.
  const savedPart = b => Array.from(b.slice(0, 9)).join();

  class DemoSpeaker {
    constructor() {
      this.onlost = null; this.onchange = null;
      this.firmware = 'full';      // 'full' | 'noloud' | 'eqonly' | 'nocontrol'
      this.attError = true;        // false: afviser uden fejlkode
      this.visible = true;         // kan findes
      this.playing = true;
      this.standby = false;        // byte 9-10 læses som 255 og ignoreres ved skrivning
      this.dropOnSwitch = false;   // BLE forsvinder, når en anden kilde end Bluetooth vælges
      this.moving = false;         // midt i et kildeskift: kilden læses som 255
      this.sbc = false;
      this.corruptNext = false;
      this.connected = false;
      this.ram = F.encode(FACTORY);
      this.flash = this.ram.slice();
      this.flashWrites = 0; this.lastChange = 0; this.writes = 0;
      this.tick = setInterval(() => this._tick(), 500);
    }
    get aacPlaying() { return this.playing && !this.standby && !this.sbc && this.ram[10] === 0; }
    get dirty() { return savedPart(this.ram) !== savedPart(this.flash); }
    _changed() { if (this.onchange) this.onchange(); }
    _tick() {
      if (this.dirty && !this.aacPlaying && Date.now() - this.lastChange >= 5000) {
        this.flash = this.ram.slice(); this.flashWrites++; this._changed();
      }
    }
    async connect() {
      await wait(350);
      if (!this.visible || this.ram[10] !== 0 || this.moving) {
        const e = new Error('Højttaleren kunne ikke findes.'); e.code = 'notfound'; throw e;
      }
      this.connected = true;
      return { control: this.firmware !== 'nocontrol' };
    }
    _need() { if (!this.connected) throw new Error('Forbindelsen er afbrudt.'); }
    disconnect() { this.drop(); }     // som i browseren: egen afbrydelse udløser også signalet
    drop() { const was = this.connected; this.connected = false; if (was && this.onlost) this.onlost(); }
    async readControl() { await wait(30); this._need(); const b = this.ram.slice(); b[11] = this.playing && !this.standby && b[10] === 0 && !this.moving ? (this.sbc ? 1 : 2) : 0; 
      if (this.moving) b[10] = F.KEEP;
      if (this.standby) b.fill(F.KEEP, 9, 11);
      // Funktioner, som firmwaren mangler, læses som 255
      if (this.firmware === 'eqonly') { b.fill(F.KEEP, 7, 11); b[11] = 0; }
      return new DataView(b.buffer); }
    async writeControl(b) {
      await wait(45); this._need();
      if (this.corruptNext) { b = b.slice(); b[2] = 9; this.corruptNext = false; }   // +9 dB er ugyldigt
      // ... og en sendt værdi til dem ignoreres uden fejl
      if (this.firmware === 'eqonly') { b = b.slice(); b.fill(F.KEEP, 7, 11); }
      const bad = F.validate(b);     // én ugyldig byte: hele beskeden afvises, intet ændres
      if (bad) { this._changed(); if (this.attError) throw new Error(bad); return; }
      this.writes++;
      const next = this.ram.slice();
      for (let i = 0; i < 9; i++) if (i < 7 || b[i] !== F.KEEP) next[i] = b[i];
      if (next[8] < F.LED_MIN) next[8] = F.LED_MIN;
      // Lydstyrke og kilde udføres lidt efter svaret, som i den rigtige hovedtråd
      if (!this.standby && b[9] !== F.KEEP) setTimeout(() => { this.ram[9] = F.VOLUME[F.volumeStep(b[9])]; this._changed(); }, 120);
      if (!this.standby && b[10] !== F.KEEP && b[10] !== this.ram[10]) this._switch(b[10]);
      if (this.firmware === 'noloud' || this.firmware === 'eqonly') next[1] &= 1;
      if (next.join() !== this.ram.join()) this.lastChange = Date.now();
      this.ram = next; this._changed();
    }
    _switch(to) {
      clearTimeout(this.t1); clearTimeout(this.t2);
      this.t1 = setTimeout(() => { this.moving = true; if (this.dropOnSwitch && to !== 0) this.drop(); }, 700);
      this.t2 = setTimeout(() => { this.moving = false; this.ram[10] = to; this._changed(); }, 2200);
    }
    // Det, der sker uden om appen
    turnKnob(d) { this.ram[9] = F.VOLUME[Math.min(16, Math.max(0, F.volumeStep(this.ram[9]) + d))]; this._changed(); }
    chooseBluetooth() { clearTimeout(this.t1); clearTimeout(this.t2); this.moving = false; this.ram[10] = 0; this._changed(); }
    powerCycle() {
      const vol = this.ram[9]; this.standby = this.moving = false; clearTimeout(this.t1); clearTimeout(this.t2);
      // Ugyldige gemte data giver Argon original
      this.ram = F.validate(this.flash) ? F.encode(FACTORY) : this.flash.slice(); this.ram[9] = vol; this.ram[10] = 0;
      this.drop(); this._changed();
    }
  }
  root.FenrisDemo = DemoSpeaker;
})(typeof self !== 'undefined' ? self : globalThis);
