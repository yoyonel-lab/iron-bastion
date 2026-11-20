<script setup>
import { ref, computed, onMounted } from 'vue';
import { loadSt4dTelemetry } from '../utils/st4dTelemetry.js';

const tab = ref('envelope');
const c = ref(null);
const t = ref(null);

onMounted(async () => {
  const [cMod, tData] = await Promise.all([
    import('../../../data/st4d.constants.json'),
    loadSt4dTelemetry(),
  ]);
  c.value = cMod.default || cMod;
  t.value = tData;
});

const enemyRows = computed(() => {
  if (!c.value) return [];
  const data = c.value;
  return Object.keys(data.pools.enemies).map((kind) => {
    const meta = data.patterns[`${kind}/meta`] || {};
    const pat = meta.defaultPattern || 'weave';
    const mot = data.patterns[`${kind}/${pat}`] || {};
    const fire = data.patterns[`${kind}/fire`] || {};
    const pool = data.pools.enemies[kind] || {};
    return {
      kind,
      pat,
      cap: pool.capacity,
      radius: pool.radius,
      hp: meta.maxHp,
      zSpeed: mot.zSpeed,
      ampX: mot.ampX,
      freqX: mot.freqX,
      ampY: mot.ampY,
      boltCount: fire.boltCount,
      boltSpeed: (fire.boltSpeeds || []).join('/'),
      cooldown: fire.cooldown,
      spread: (fire.spreadAnglesDeg || []).join(' / '),
    };
  });
});

const bossRows = computed(() => {
  if (!c.value) return [];
  const data = c.value;
  return [data.boss.level1, data.boss.level2, data.boss.level3].map((b) => {
    const dur = b.beamStateMachine?.cycleDurations || {};
    return {
      level: b.level,
      hasCentralBeam: b.hasCentralBeam,
      beamCount: b.beamCount,
      isSerpentine: b.isSerpentine,
      idleToCharge: (dur['IDLE->CHARGE'] || []).slice(0, 3).join(', ') || '—',
      chargeToFire: (dur['CHARGE->FIRE'] || []).slice(0, 3).join(', ') || '—',
      fireToIdle: (dur['FIRE->IDLE'] || []).slice(0, 3).join(', ') || '—',
      barbCd: `${b.barbette.fireCooldownMin ?? '—'} .. ${b.barbette.fireCooldownMax ?? '—'} s`,
      teleMax: b.barbette.telegraphMaxCdVisible,
    };
  });
});

const telemetryRows = computed(() => {
  if (!t.value) return [];
  return t.value.runs.map((r) => {
    const beamFire = r.events.filter((e) => e[1] === 'AUDIO_BOSS_BEAM_FIRE').length;
    const floors = r.frames.map((f) => f[4]);
    return {
      level: r.level,
      label: r.label,
      samples: r.frames.length,
      duration: r.simulatedUntil,
      beamFire,
      floorSpan: `${Math.min(...floors)} .. ${Math.max(...floors)} u`,
    };
  });
});

function fmtSrc(node) {
  if (!node?.src) return '—';
  return node.src.line ? `${node.src.file}:${node.src.line}` : node.src.symbol ? `${node.src.file} (${node.src.symbol})` : node.src.file;
}
</script>

<template>
  <div v-if="c && t" class="st4d-panel">
    <div class="st4d-tabs">
      <button type="button" :class="{ active: tab === 'envelope' }" @click="tab = 'envelope'">Enveloppe &amp; Caméra</button>
      <button type="button" :class="{ active: tab === 'weapons' }" @click="tab = 'weapons'">Armes &amp; Hitboxes</button>
      <button type="button" :class="{ active: tab === 'patterns' }" @click="tab = 'patterns'">Ennemis &amp; Boss (L1–L3)</button>
      <button type="button" :class="{ active: tab === 'telemetry' }" @click="tab = 'telemetry'">Télémétrie Headless</button>
    </div>

    <div v-if="tab === 'envelope'" class="st4d-table-wrap">
      <table>
        <thead>
          <tr><th>Grandeur</th><th>Valeur mesurée</th><th>Provenance</th><th>Source</th></tr>
        </thead>
        <tbody>
          <tr><td>Pas physique <code>FIXED_DT</code></td><td>{{ c.pipeline.fixedDt.value }} s ({{ c.pipeline.simHz.value }} Hz / {{ c.pipeline.stepMs.value }} ms)</td><td><span class="prov-badge probe">probe</span></td><td><code>{{ fmtSrc(c.pipeline.fixedDt) }}</code></td></tr>
          <tr><td>Durée couloir <code>phase1Duration</code></td><td>{{ c.pipeline.phase1Duration.value }} s (approche boss : {{ c.pipeline.seqDurations.bossApproach.value }} s)</td><td><span class="prov-badge probe">probe</span></td><td><code>{{ fmtSrc(c.pipeline.phase1Duration) }}</code></td></tr>
          <tr><td>Bornes latérales X</td><td>[{{ c.envelope.boundsX.min }}, {{ c.envelope.boundsX.max }}] u (largeur {{ c.envelope.boundsX.span }} u)</td><td><span class="prov-badge probe">probe</span></td><td><code>{{ fmtSrc(c.envelope.boundsX) }}</code></td></tr>
          <tr><td>Bornes verticales Y (plancher+)</td><td>[{{ c.envelope.boundsY.min }}, {{ c.envelope.boundsY.max }}] u (hauteur {{ c.envelope.boundsY.span }} u)</td><td><span class="prov-badge probe">probe</span></td><td><code>{{ fmtSrc(c.envelope.boundsY) }}</code></td></tr>
          <tr><td>Altitude spawn vs Centre couloir</td><td>spawn = {{ c.pipeline.spawnAltitude.value }} u · centre = {{ c.derived.maneuverCenterY }} u</td><td><span class="prov-badge derived">derived</span></td><td><code>src/gameplay/state.js + sector.js</code></td></tr>
          <tr><td>Vitesses latérales max</td><td>V_x = {{ c.envelope.steerSpeedX.value }} u/s · V_y = {{ c.envelope.steerSpeedY.value }} u/s</td><td><span class="prov-badge probe">probe</span></td><td><code>{{ fmtSrc(c.envelope.steerSpeedX) }}</code></td></tr>
          <tr><td>Vitesses monde (nominal / boost / frein)</td><td>{{ c.ship.speeds.nominal.value }} / {{ c.ship.speeds.boostMax.value }} / {{ c.ship.speeds.brakeMin.value }} u/s</td><td><span class="prov-badge probe">probe</span></td><td><code>{{ fmtSrc(c.ship.speeds.nominal) }}</code></td></tr>
          <tr><td>Focale &amp; FOV réel (croisière / boost / frein)</td><td>{{ c.ship.focal.cruise }}/{{ c.ship.focal.boost }}/{{ c.ship.focal.brake }} mm → {{ c.camera.fovAtCruise.value }}°/{{ c.camera.fovAtBoost.value }}°/{{ c.camera.fovAtBrake.value }}°</td><td><span class="prov-badge probe">probe</span></td><td><code>{{ fmtSrc(c.camera.bootFovDeg) }}</code></td></tr>
          <tr><td>Parcours nominal Phase 1</td><td>{{ c.derived.stageLengthU_nominal }} u (résolution tranche Δt = {{ c.derived.gridSliceDt.value }} s)</td><td><span class="prov-badge derived">derived</span></td><td><code>{{ c.derived.gridSliceDt.formula }}</code></td></tr>
        </tbody>
      </table>
    </div>

    <div v-if="tab === 'weapons'" class="st4d-table-wrap">
      <table>
        <thead>
          <tr><th>Grandeur</th><th>Valeur mesurée</th><th>Provenance</th><th>Source</th></tr>
        </thead>
        <tbody>
          <tr><td>Tir ennemi standard</td><td>{{ c.weapons.enemyBolt.speeds.join(', ') }} u/s · {{ c.weapons.enemyBolt.damage }} dmg · vie {{ c.weapons.enemyBolt.life }} s</td><td><span class="prov-badge probe">probe</span></td><td><code>{{ fmtSrc(c.weapons.enemyBolt) }}</code></td></tr>
          <tr><td>Tir joueur laser</td><td>{{ c.weapons.playerLaser.speed }} u/s · {{ c.weapons.playerLaser.damage }} dmg · vie {{ c.weapons.playerLaser.life }} s · cd {{ c.weapons.fireCooldown.value }} s</td><td><span class="prov-badge probe">probe</span></td><td><code>{{ fmtSrc(c.weapons.playerLaser) }}</code></td></tr>
          <tr><td>Missile homing</td><td>{{ c.weapons.homing.speedInitial }}→{{ c.weapons.homing.speedSteerMax }} u/s · {{ c.weapons.homing.damage }} dmg</td><td><span class="prov-badge probe">probe</span></td><td><code>src/gameplay/combatSystem.js</code></td></tr>
          <tr><td>Rayons collision (tir / collision vaisseau)</td><td>tir→joueur &lt; {{ c.hitboxes.boltVsPlayer.value }} u · vaisseau+ennemi &lt; r + {{ c.hitboxes.shipVsEnemy.value }} u ({{ c.hitboxes.shipRamDamage.value }} dmg)</td><td><span class="prov-badge scan">scan</span></td><td><code>{{ fmtSrc(c.hitboxes.boltVsPlayer) }}</code></td></tr>
          <tr><td>Laser boss (dégâts / rayon² / cooldown)</td><td>{{ c.bossScans.beamDamage.value }} dmg · r² = {{ c.bossScans.beamHitRadiusSquared.standard }} (Goliath) / {{ c.bossScans.beamHitRadiusSquared.serpentine }} (Boa) · cd {{ c.bossScans.beamHitCooldown.value }} s</td><td><span class="prov-badge scan">scan</span></td><td><code>{{ fmtSrc(c.bossScans.beamHitRadiusSquared) }}</code></td></tr>
          <tr><td>Télégraphie barbettes</td><td>flash visible ≤ {{ c.bossScans.barbetteTelegraph.value }} s · cd base L1 {{ c.bossScans.barbetteBaseCd.lvl1 }} s / L2+ {{ c.bossScans.barbetteBaseCd.lvl2 }} s (+{{ c.bossScans.barbetteJitter.value }} s)</td><td><span class="prov-badge scan">scan</span></td><td><code>{{ fmtSrc(c.bossScans.barbetteTelegraph) }}</code></td></tr>
          <tr><td>Pondération voxels</td><td>{{ c.derived.dangerWeightFormula }} (unité = {{ c.derived.dangerWeightUnit }} dmg)</td><td><span class="prov-badge derived">derived</span></td><td><code>scripts/st4d/extract_constants.mjs</code></td></tr>
        </tbody>
      </table>
    </div>

    <div v-if="tab === 'patterns'" class="st4d-table-wrap">
      <table>
        <thead>
          <tr><th>Boss</th><th>Laser central</th><th>Cycles IDLE→CHARGE→FIRE→IDLE</th><th>Barbettes (cd / télégraphie)</th></tr>
        </thead>
        <tbody>
          <tr v-for="b in bossRows" :key="b.level">
            <td>Niveau {{ b.level }} {{ b.isSerpentine ? '(Boa)' : b.level === 2 ? '(Goliath)' : '(Iron Bastion)' }}</td>
            <td>{{ b.hasCentralBeam ? `${b.beamCount} faisceau(x)` : 'Aucun' }}</td>
            <td>{{ b.idleToCharge }} / {{ b.chargeToFire }} / {{ b.fireToIdle }} s</td>
            <td>{{ b.barbCd }} (≤ {{ b.teleMax }} s)</td>
          </tr>
        </tbody>
      </table>
      <table>
        <thead>
          <tr><th>Classe</th><th>Pool / r / HP</th><th>Pattern défaut</th><th>Vz (u/s)</th><th>Amp X / Freq X / Amp Y</th><th>Salve (nb / vit / angles ° / cd)</th></tr>
        </thead>
        <tbody>
          <tr v-for="e in enemyRows" :key="e.kind">
            <td><code>{{ e.kind }}</code></td>
            <td>{{ e.cap }} / {{ e.radius }} u / {{ e.hp }}</td>
            <td><code>{{ e.pat }}</code></td>
            <td>{{ e.zSpeed }}</td>
            <td>{{ e.ampX }} u / {{ e.freqX }} Hz / {{ e.ampY }} u</td>
            <td>{{ e.boltCount }} × {{ e.boltSpeed }} u/s · [{{ e.spread }}]° · {{ e.cooldown }} s</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="tab === 'telemetry'" class="st4d-table-wrap">
      <table>
        <thead>
          <tr><th>Secteur</th><th>Échantillons ({{ t.sampleHz }} Hz, stride {{ t.stride }})</th><th>Durée simulée</th><th>Tirs laser boss</th><th>Plancher Y</th></tr>
        </thead>
        <tbody>
          <tr v-for="r in telemetryRows" :key="r.level">
            <td>{{ r.label }}</td>
            <td>{{ r.samples }}</td>
            <td>{{ r.duration }} s</td>
            <td>{{ r.beamFire }}</td>
            <td>{{ r.floorSpan }}</td>
          </tr>
        </tbody>
      </table>
    </div>
  </div>
  <div v-else class="st4d-panel" style="padding: 1rem">Chargement des constantes ST4D depuis le moteur…</div>
</template>
