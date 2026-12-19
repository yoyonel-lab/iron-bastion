// @ts-check
/**
 * Shared JSDoc type contracts (pure leaf module: zero runtime imports, zero runtime code).
 * @module core/types
 */

/**
 * @typedef {'MOBILE' | 'PERFORMANCE' | 'BALANCED' | 'HIGH' | 'ULTRA'} QualityPreset
 */

/**
 * @typedef {'MINIMAL' | 'GLASS' | 'SOLID' | 'CUSTOM'} HudStyle
 */

/**
 * @typedef {Object} KeyBindings
 * @property {string} up
 * @property {string} down
 * @property {string} left
 * @property {string} right
 * @property {string} fire
 * @property {string} lock
 * @property {string} boost
 * @property {string} brake
 * @property {string} rollLeft
 * @property {string} rollRight
 * @property {string} nova
 * @property {string} pause
 * @property {string} camera
 */

/**
 * @typedef {Object} Settings
 * @property {QualityPreset} [preset]
 * @property {number} [resScale]
 * @property {number} [resCeiling]
 * @property {string | null} [gpuProfileId]
 * @property {boolean} [shadows]
 * @property {number} [shadowMapSize]
 * @property {number} [aoMode]
 * @property {number} [aoIntensity]
 * @property {number} [giMode]
 * @property {number} [giQuality]
 * @property {number} [giIntensity]
 * @property {number} [sunMode]
 * @property {number} [cloudMode]
 * @property {number} [waterShadowStrength]
 * @property {number} [waterReflMode]
 * @property {number} [shipReflectionMode]
 * @property {boolean} [fxaa]
 * @property {boolean} [specularAA]
 * @property {number} [msaaSamples]
 * @property {number} [bloomMode]
 * @property {boolean} [bloom]
 * @property {boolean} [relief]
 * @property {number} [reliefScale]
 * @property {number} [smokeBrightness]
 * @property {number} [smokeOpacity]
 * @property {number} [waterSwellHeight]
 * @property {number} [waterSwellSpeed]
 * @property {number} [waterSwellFoam]
 * @property {number} [volMaster]
 * @property {number} [volSfx]
 * @property {number} [volBgm]
 * @property {number} [volComms]
 * @property {number} [sfxSubGain]
 * @property {number} [sfxReverbMix]
 * @property {number} [sfxDelayMix]
 * @property {boolean} [audioSpatial]
 * @property {boolean} [audioDucking]
 * @property {boolean} [bgmOrchestral]
 * @property {number} [audioMaxVoices]
 * @property {number} [touchScale]
 * @property {number} [touchOpacity]
 * @property {boolean} [touchLeftHanded]
 * @property {boolean} [haptics]
 * @property {boolean} [autoFire]
 * @property {number} [gamepadStickDeadzone]
 * @property {number} [gamepadTriggerDeadzone]
 * @property {number} [gamepadSensitivity]
 * @property {number} [gamepadCurve]
 * @property {KeyBindings} [keyBindings]
 * @property {HudStyle} [hudStyle]
 * @property {number} [uiThemeVersion]
 * @property {number} [hudBgOpacity]
 * @property {number} [uiModalOpacity]
 * @property {number} [replayBgOpacity]
 * @property {boolean} [uiBlur]
 * @property {string} [shipLivery]
 * @property {string} [shipPrimary]
 * @property {string} [shipSecondary]
 * @property {string} [shipAccent]
 * @property {string} [shipTrim]
 * @property {string} [shipCanopy]
 * @property {string} [shipFinish]
 * @property {boolean} [showFps]
 * @property {number} [fpsCap]
 * @property {boolean} [reduceMotion]
 * @property {number} [uiScale]
 * @property {boolean} [telemetry]
 * @property {boolean} [replayCloud]
 * @property {string} [label]
 */

/**
 * @typedef {Object} GpuProfile
 * @property {string} id
 * @property {'tbdr' | 'imr' | string} architecture
 * @property {string} family
 * @property {string} [source]
 * @property {Record<string, any>} [policy]
 * @property {Record<string, any>} [caps]
 */

/**
 * @typedef {Record<string, any>} TextureRegistry
 */

/**
 * @typedef {Record<string, any>} MaterialLibrary
 */

/**
 * @typedef {Object} GameFsmState
 * @property {string} current
 * @property {string | null} [prev]
 * @property {number} [activeLevel]
 * @property {number} [activePhase]
 * @property {number} [level]
 * @property {number} [phase]
 * @property {number} [timer]
 */

/**
 * @typedef {Object} SessionState
 * @property {string} current
 * @property {string | null} [prev]
 * @property {string | null} [returnSession]
 * @property {string | null} [preSeekSession]
 * @property {number} [transitionCount]
 */

/**
 * @typedef {Object} SimState
 * @property {number} [level]
 * @property {number} [score]
 * @property {number} [shield]
 * @property {number} [boost]
 * @property {number} [bombs]
 * @property {number} [weaponTier]
 * @property {number} [simTime]
 * @property {number} [tick]
 * @property {number} [worldScrollZ]
 * @property {number} [worldSpeed]
 * @property {number} [plateauY]
 * @property {number} [biomeMix]
 * @property {number} [jungleMix]
 * @property {boolean} [userPaused]
 * @property {boolean} [attractMode]
 * @property {boolean} [sessionFrozen]
 * @property {boolean} [debugThirdCamActive]
 * @property {boolean} [wasBoosting]
 * @property {boolean} [wasBraking]
 * @property {GameFsmState} [fsm]
 * @property {SessionState} [session]
 * @property {{ parts?: Record<string, { hp?: number, detached?: boolean }> }} [shipDamage]
 * @property {Record<string, any>} [kin]
 * @property {Record<string, any>} [runStats]
 */

/**
 * @typedef {Navigator & {
 *   deviceMemory?: number,
 *   brave?: unknown,
 *   keyboard?: { getLayoutMap?: () => Promise<Map<string, string>> }
 * }} NavigatorExtended
 */

/**
 * @typedef {Window & typeof globalThis & {
 *   __PROC_TEX_W1_PROMISE__?: { size: number, promise: Promise<any> },
 *   __AO_UV2_PROMISE__?: Promise<any>,
 *   __AO_BENT_PROMISE__?: Promise<any>,
 *   __CLOUD_PANO_PRELOAD__?: any,
 *   __GI_PREBAKED_PROMISE__?: Promise<any>
 * }} WindowExtended
 */

export {};
