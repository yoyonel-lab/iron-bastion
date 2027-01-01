// @ts-check
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { SUN_DIR, lerp } from '../core/math.js';
import { resolveSunMode, resolveBloomMode } from '../core/settingsSpecs.js';
import { resolveEffectiveMsaaSamples, shouldFallbackFxaaForMsaa } from '../core/gpuProfile.js';
import { quantizeMsaaDrsScale, resolveCappedMaxDims, resolveEffectivePostFxCosts } from '../core/gpuBudgets.js';
import { ACTIVE_VFX } from '../core/vfxBuiltin.js';
import { KawaseBloomPass } from './kawaseBloom.js';

const MIN_VIEWPORT_W_PX = 320;
const MIN_VIEWPORT_H_PX = 180;
const isSunFlareTier = (s) => Boolean(s) && resolveSunMode(s) >= 2;
const uVal = (value) => ({ value });
const uVec2 = (x, y) => uVal(new THREE.Vector2(x, y));
const uVec3 = (x, y, z) => uVal(new THREE.Vector3(x, y, z));
const uVec4 = (x, y, z, w) => uVal(new THREE.Vector4(x, y, z, w));

/**
 * Detects browser page zoom-out (< 100%) on HiDPI viewports where `innerWidth/Height`
 * exceed the physical CSS screen dimensions while `devicePixelRatio` shrinks proportionally.
 * Returns a factor in `(0, 1]` so numeric `dprCap` stays invariant to zoom-out inflation.
 * @param {Window | null | undefined} [win=globalThis.window]
 * @returns {number} Scale factor in `(0, 1]`.
 */
export function resolveZoomOutScale(win = globalThis.window) {
  const dpr = Number(win?.devicePixelRatio) || 1;
  const [iw, ih] = [Number(win?.innerWidth) || 0, Number(win?.innerHeight) || 0];
  const [sw, sh] = [Number(win?.screen?.width) || 0, Number(win?.screen?.height) || 0];
  if (dpr <= 1 || iw <= 0 || ih <= 0 || sw <= 0 || sh <= 0) return 1;
  const [inLong, inShort] = iw >= ih ? [iw, ih] : [ih, iw];
  const [scLong, scShort] = sw >= sh ? [sw, sh] : [sh, sw];
  return inLong > scLong && inShort > scShort ? Math.min(1, scLong / inLong, scShort / inShort) : 1;
}

function evalBiomeSunFlareTint(outCol, bm, jm) {
  const p = ACTIVE_VFX.p;
  outCol.set(
    lerp(lerp(p[18], p[21], bm), p[24], jm),
    lerp(lerp(p[19], p[22], bm), p[25], jm),
    lerp(lerp(p[20], p[23], bm), p[26], jm)
  );
}

const CINEMATIC_VERT = `varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}`;
const CINEMATIC_SAMPLER_GLSL = /* glsl */ `vec3 sD(vec2 u,vec2 m){return texture2D(tDiffuse,clamp(u,vec2(0.0),m)).rgb;}`;
const CRUISE_UNIFORMS_GLSL = /* glsl */ `uniform sampler2D tDiffuse,tBloom;uniform float uExposure,uVignette,uKawaseBloomStr;uniform vec2 uTexelSize,uViewportUvScale;uniform vec4 uSunFlare,uWpG,uGrLo;uniform vec3 uSunFlareCol,uGrHi;varying vec2 vUv;`;
const SUN_FLARE_GLSL = /* glsl */ `vec3 evalSunLensFlare(vec2 uv,vec4 sF,vec3 sC){float vis=sF.w*uWpG.w;if(vis<=0.001)return vec3(0.0);float asp=max(sF.z,0.5);vec2 sUv=sF.xy,d=uv-sUv,ax=vec2(0.5)-sUv,g1=sUv+ax*1.44,g2=sUv+ax*2.08;vec3 fl=mix(sC,vec3(0.72,0.90,1.0),0.34)*(exp(-abs(d.x)*3.8)*exp(-abs(d.y)*68.0)*0.58+exp(-abs(d.x)*1.8)*exp(-abs(d.y)*20.0)*0.14)+sC*(exp(-length(vec2(d.x*asp,d.y))*6.8)*0.26);float r1=length(vec2((uv.x-g1.x)*asp,uv.y-g1.y)),r2=length(vec2((uv.x-g2.x)*asp,uv.y-g2.y));return (fl+vec3(sC.r*0.94,sC.g*0.88,0.72)*(smoothstep(0.062,0.015,r1)*0.14)+mix(sC,vec3(0.58,0.92,1.0),0.68)*(exp(-pow((r2-0.072)/0.016,2.0))*0.12))*vis;}`;
const AGX_FAST_GLSL = /* glsl */ `vec3 applyAgXToneMap(vec3 c,float ex){const mat3 s2rIns=mat3(0.5448121,0.1404193,0.0888171,0.3737974,0.7541078,0.1788598,0.0813810,0.1053968,0.7323154),outs=mat3(1.1271006,-0.14132976,-0.14132976,-0.11060664,1.1578237,-0.11060664,-0.016493939,-0.016493939,1.2519364),r2s=mat3(1.6605,-0.1246,-0.0182,-0.5876,1.1329,-0.1006,-0.0728,-0.0083,1.1187);c=clamp((log2(max(s2rIns*(c*ex),1e-10))+12.47393)/16.499999,0.0,1.0);vec3 x2=c*c,x4=x2*x2;c=outs*(15.5*x4*x2-40.14*x4*c+31.96*x4-6.868*x2*c+0.4298*x2+0.1191*c-0.00232);vec3 _c=max(vec3(0.0),c);vec3 _s1=sqrt(_c),_s2=sqrt(_s1),_s3=sqrt(_s2);vec3 _p22=_c*_c*(0.402*_s3+0.618*_s2-0.020*_s1);return clamp(r2s*_p22,0.0,1.0);}`;
const FXAA_CORE_GLSL = /* glsl */ `float fxaaLuma(vec3 rgb){float l=dot(max(rgb,vec3(0.0)),vec3(0.299,0.587,0.114));return l/(1.0+l);}
vec3 evalFxaaConsole(vec2 uv,vec2 px,vec2 maxUv,vec3 rgbC,out float edgeW){edgeW=0.0;float lM=fxaaLuma(rgbC),lNW=fxaaLuma(sD(uv+vec2(-0.5,-0.5)*px,maxUv)),lNE=fxaaLuma(sD(uv+vec2(0.5,-0.5)*px,maxUv)),lSW=fxaaLuma(sD(uv+vec2(-0.5,0.5)*px,maxUv)),lSE=fxaaLuma(sD(uv+vec2(0.5,0.5)*px,maxUv)),lMin=min(lM,min(min(lNW,lNE),min(lSW,lSE))),lMax=max(lM,max(max(lNW,lNE),max(lSW,lSE))),lRng=lMax-lMin;if(lRng<max(0.04,lMax*0.125))return rgbC;vec2 dir=vec2(-((lNW+lNE)-(lSW+lSE)),(lNW+lSW)-(lNE+lSE));float dirReduce=max((lNW+lNE+lSW+lSE)*0.03125,0.0078125);dir=clamp(dir/(min(abs(dir.x),abs(dir.y))+dirReduce),-4.0,4.0)*px;edgeW=clamp(lRng*2.5,0.0,1.0);return 0.5*(sD(uv-dir*0.166667,maxUv)+sD(uv+dir*0.166667,maxUv));}`;
const GRADE_VIGNETTE_CORE_GLSL = /* glsl */ `col=sRGBTransferOETF(vec4(applyAgXToneMap(col,uExposure),1.0)).rgb;vec3 lW=vec3(0.2126,0.7152,0.0722);float lum=dot(col,lW);col=mix(col*uGrLo.rgb,col*uGrHi,smoothstep(0.18,0.78,lum));col=mix(col,col*col*(3.0-2.0*col),uGrLo.w);`;
const VIGNETTE_COS_GLSL = /* glsl */ `float _r2=min(dot(ctr,ctr)*0.9025,1.5625);float cA=1.0-_r2*(0.5-_r2*0.0416667);`;
const CINEMATIC_FRAG_FULL = /* glsl */ `uniform sampler2D tDiffuse,tBloom;uniform float uTime,uExposure,uGrainIntensity,uChromaticAberration,uVignette,uDesaturate,uFastBloom,uKawaseBloomStr,uFxaaMode;uniform vec2 uTexelSize,uViewportUvScale;uniform vec4 uRollWarp,uRollWarpMeta,uRcsJet0,uRcsJet1,uRcsDir,uSunFlare,uBlastWave,uWpG,uGrLo;uniform vec3 uSunFlareCol,uGrHi;varying vec2 vUv;
${CINEMATIC_SAMPLER_GLSL}
vec3 fbT(vec2 u,vec2 m){return max(vec3(0.0),sD(u,m)-1.05);}
${SUN_FLARE_GLSL}
void evalRcsAirWarp(vec2 uv,vec4 jet,vec2 dir,float asp,float t,inout vec2 dA,inout vec2 dfA,inout float gl){float jw=jet.w*uWpG.y;if(jw<=0.001)return;vec2 da=vec2((uv.x-jet.x)*asp,uv.y-jet.y),pAx=vec2(-dir.y,dir.x);float R=max(jet.z,0.015),al=dot(da,dir)/R;if(al<-0.18||al>1.65)return;float pp=dot(da,pAx)/R,lat=abs(pp)/(0.22+max(al,0.0)*0.54);if(lat>1.25)return;float env=smoothstep(-0.14,0.16,al)*smoothstep(1.62,0.24,al)*smoothstep(1.22,0.12,lat)*jw,w1=sin(al*26.0-t*56.0+abs(pp)*14.0),w2=cos(al*16.0-t*40.0-pp*18.0),ps=pp>=0.0?1.0:-1.0;dA+=(dir*(0.0055+0.0028*w1)+pAx*(ps*0.0042*(0.58+0.42*w2)))*env;dfA+=(dir*0.0036+pAx*(ps*0.0018))*env;gl+=env*(0.52+0.48*w1)*0.22;}
float hash12(vec2 p){vec3 p3=fract(vec3(p.xyx)*0.1031);p3+=dot(p3,p3.yzx+33.33);return fract((p3.x+p3.y)*p3.z);}
${AGX_FAST_GLSL}
${FXAA_CORE_GLSL}
vec3 evalFxaa(vec2 uv,vec2 px,vec2 maxUv,out vec3 rgbC,out float edgeW){rgbC=texture2D(tDiffuse,uv).rgb;edgeW=0.0;if(uFxaaMode<0.5||((uFxaaMode>2.5)&&(vUv.x>=0.5)))return rgbC;return evalFxaaConsole(uv,px,maxUv,rgbC,edgeW);}
void main(){vec2 ctr=vUv-0.5,sUv=vUv,pOff=vec2(0.0);float wGlow=0.0,asp=max(uRollWarpMeta.z,0.5);float rwW=uRollWarp.w*uWpG.x;if(rwW>0.001){vec2 d=vUv-uRollWarp.xy,dA=vec2(d.x*asp,d.y);float dist=length(dA),rn=dist/max(uRollWarp.z,0.02);if(rn<1.32){float rD=uRollWarpMeta.x,fl=uRollWarpMeta.y,rs=exp(-pow((rn-0.80)/0.24,2.0)),il=smoothstep(1.12,0.0,rn)*smoothstep(0.12,0.48,rn),rip=sin(rn*20.0-uTime*20.0+atan(dA.y,dA.x)*2.0*rD),amp=rwW*(1.0+fl*0.85);vec2 rad=dist>0.0001?(dA/dist):vec2(0.0),tanD=vec2(-rad.y,rad.x)*rD,dAsp=(rad*(0.014*rs*(0.62+0.38*rip)-0.007*il)+tanD*(0.011*rs))*amp,df=(rad*0.0068+tanD*0.0036)*(rs+0.30*il)*amp*(1.0+fl*1.15);sUv=clamp(vUv+vec2(dAsp.x/asp,dAsp.y),0.0,1.0);pOff=vec2(df.x/asp,df.y);wGlow=rs*(0.55+0.45*rip)*amp;}}if(uRcsJet0.w>0.001||uRcsJet1.w>0.001){vec2 rD=vec2(0.0),rDf=vec2(0.0);evalRcsAirWarp(vUv,uRcsJet0,uRcsDir.xy,asp,uTime,rD,rDf,wGlow);evalRcsAirWarp(vUv,uRcsJet1,uRcsDir.zw,asp,uTime,rD,rDf,wGlow);sUv=clamp(sUv+vec2(rD.x/asp,rD.y),0.0,1.0);pOff+=vec2(rDf.x/asp,rDf.y);}float bwW=uBlastWave.w*uWpG.z;if(bwW>0.001){vec2 bA=vec2((vUv.x-uBlastWave.x)*asp,vUv.y-uBlastWave.y);float bD=length(bA),df=bD-uBlastWave.z,bR=exp(-(df*df)/0.0042)*bwW;if(bR>0.002){vec2 bDir=bD>0.0001?(bA/bD):vec2(0.0);sUv=clamp(sUv+vec2((bDir.x*bR*0.022)/asp,bDir.y*bR*0.022),0.0,1.0);if(uChromaticAberration>0.0001)pOff+=vec2((bDir.x*bR*0.0045)/asp,bDir.y*bR*0.0045);}}vec2 caOff=uChromaticAberration>0.00001?(length(ctr)>0.0001?normalize(ctr):vec2(0.0))*(dot(ctr,ctr)*2.0*uChromaticAberration):vec2(0.0),totSp=caOff+pOff,maxUv=max(uViewportUvScale-uTexelSize*0.5,vec2(0.0)),hUv=clamp(sUv*uViewportUvScale,vec2(0.0),maxUv);vec3 rgbC;float eW;vec3 aaCol=evalFxaa(hUv,uTexelSize,maxUv,rgbC,eW);if(uFxaaMode>1.5&&uFxaaMode<2.5){gl_FragColor=vec4(eW>0.001?mix(vec3(0.05,0.88,0.96),vec3(1.0,0.24,0.16),clamp(eW*1.4,0.0,1.0)):vec3(fxaaLuma(rgbC)*0.42),1.0);return;}vec3 col=dot(totSp,totSp)>1e-10?vec3(sD(hUv+totSp*uViewportUvScale,maxUv).r,aaCol.g,sD(hUv-totSp*uViewportUvScale,maxUv).b):aaCol;if(wGlow>0.001)col+=vec3(0.04,0.11,0.16)*wGlow;if(uFastBloom>0.001){vec2 d1=uTexelSize*4.0;col+=(fbT(hUv+d1,maxUv)+fbT(hUv-d1,maxUv)+fbT(hUv+vec2(d1.x,-d1.y),maxUv)+fbT(hUv+vec2(-d1.x,d1.y),maxUv))*(0.38*uFastBloom);}if(uKawaseBloomStr>0.001)col+=texture2D(tBloom,sUv).rgb*uKawaseBloomStr;if(uSunFlare.w>0.001)col+=evalSunLensFlare(vUv,uSunFlare,uSunFlareCol);${GRADE_VIGNETTE_CORE_GLSL}if(uDesaturate>0.001)col=mix(col,vec3(dot(col,lW))*vec3(0.92,0.95,1.04),clamp(uDesaturate,0.0,1.0));${VIGNETTE_COS_GLSL}col*=mix(1.0,cA*cA*cA*cA,(uVignette+uDesaturate*0.24)*2.2);if(uGrainIntensity>0.001){float tS=fract(uTime*24.0)*113.7;col+=((hash12(gl_FragCoord.xy+tS)-0.5)*0.65+(hash12(floor(gl_FragCoord.xy*0.5)+tS*0.7)-0.5)*0.35)*uGrainIntensity*mix(1.0,0.32,smoothstep(0.45,0.98,lum));}if(uFxaaMode>2.5&&abs(vUv.x-0.5)<uTexelSize.x*1.25)col=vec3(0.12,0.92,1.0);gl_FragColor=vec4(clamp(col,0.0,1.0),1.0);}`;
const CINEMATIC_FRAG_CRUISE_FXAA = /* glsl */ `${CRUISE_UNIFORMS_GLSL}
${CINEMATIC_SAMPLER_GLSL}
${SUN_FLARE_GLSL}
${AGX_FAST_GLSL}
${FXAA_CORE_GLSL}
void main(){vec2 ctr=vUv-0.5,maxUv=max(uViewportUvScale-uTexelSize*0.5,vec2(0.0)),hUv=clamp(vUv*uViewportUvScale,vec2(0.0),maxUv);vec3 rgbC=texture2D(tDiffuse,hUv).rgb;float eW;vec3 col=evalFxaaConsole(hUv,uTexelSize,maxUv,rgbC,eW);if(uKawaseBloomStr>0.001)col+=texture2D(tBloom,vUv).rgb*uKawaseBloomStr;if(uSunFlare.w>0.001)col+=evalSunLensFlare(vUv,uSunFlare,uSunFlareCol);${GRADE_VIGNETTE_CORE_GLSL}${VIGNETTE_COS_GLSL}col*=mix(1.0,cA*cA*cA*cA,uVignette*2.2);gl_FragColor=vec4(clamp(col,0.0,1.0),1.0);}`;
const CINEMATIC_FRAG_CRUISE_NOFXAA = /* glsl */ `${CRUISE_UNIFORMS_GLSL}
${CINEMATIC_SAMPLER_GLSL}
${SUN_FLARE_GLSL}
${AGX_FAST_GLSL}
void main(){vec2 ctr=vUv-0.5,maxUv=max(uViewportUvScale-uTexelSize*0.5,vec2(0.0)),hUv=clamp(vUv*uViewportUvScale,vec2(0.0),maxUv);vec3 col=sD(hUv,maxUv);if(uKawaseBloomStr>0.001)col+=texture2D(tBloom,vUv).rgb*uKawaseBloomStr;if(uSunFlare.w>0.001)col+=evalSunLensFlare(vUv,uSunFlare,uSunFlareCol);${GRADE_VIGNETTE_CORE_GLSL}${VIGNETTE_COS_GLSL}col*=mix(1.0,cA*cA*cA*cA,uVignette*2.2);gl_FragColor=vec4(clamp(col,0.0,1.0),1.0);}`;

function createSunOcclusionProbe(gl) {
  const occTarget = gl?.ANY_SAMPLES_PASSED_CONSERVATIVE;
  const hasOcc = Boolean(
    occTarget &&
    gl?.QUERY_RESULT_AVAILABLE &&
    gl?.QUERY_RESULT &&
    gl?.createQuery &&
    gl?.beginQuery &&
    gl?.endQuery &&
    gl?.getQueryParameter &&
    gl?.deleteQuery
  );
  const geo = new THREE.PlaneGeometry(2, 2);
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({
      colorWrite: false,
      depthWrite: false,
      depthTest: true,
      fog: false,
      side: THREE.DoubleSide,
    })
  );
  mesh.frustumCulled = mesh.visible = mesh.userData.shadowCaster = false;
  mesh.renderOrder = 9999;

  const pending = [];
  const freeQueries = [];
  let activeQuery = null;
  let contextLost = false;
  const isLost = () => contextLost || Boolean(gl?.isContextLost?.());
  mesh.onBeforeRender = () => {
    if (!hasOcc || isLost() || activeQuery || pending.length >= 3) return;
    const q = freeQueries.length > 0 ? freeQueries.pop() : gl.createQuery();
    if (q) gl.beginQuery(occTarget, (activeQuery = q));
  };
  const endActiveQuery = () => {
    if (!activeQuery) return;
    if (!isLost()) {
      gl.endQuery(occTarget);
      pending.push(activeQuery);
    }
    activeQuery = null;
  };
  mesh.onAfterRender = endActiveQuery;
  const [camFwd, sunWorldPos, sunRayDir, sunProj] = Array.from({ length: 4 }, () => new THREE.Vector3());
  const state = {
    enabled: false,
    inView: false,
    rawVis: 0,
    vis: 0,
    uvX: 0.5,
    uvY: 0.5,
    edgeFade: 0,
    sunDist: 495,
    occlusionActive: false,
  };

  function flushQueries({ deleteHandles = true } = {}) {
    const canDelete = deleteHandles && !isLost();
    if (canDelete) {
      while (pending.length) gl.deleteQuery(pending.shift());
      while (freeQueries.length) gl.deleteQuery(freeQueries.pop());
    } else {
      pending.length = 0;
      freeQueries.length = 0;
    }
    activeQuery = null;
    state.occlusionActive = false;
  }

  function setContextLost(lost) {
    contextLost = Boolean(lost);
    flushQueries({ deleteHandles: false });
    state.rawVis = state.vis = 0;
  }

  function pollQueries() {
    if (!hasOcc || isLost()) return;
    while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
      const q = pending.shift();
      state.rawVis = gl.getQueryParameter(q, gl.QUERY_RESULT) ? 1.0 : 0.0;
      if (freeQueries.length < 4) freeQueries.push(q);
      else gl.deleteQuery(q);
    }
    state.occlusionActive = Boolean(activeQuery || pending.length);
  }

  function update({ camera, settings, cinematicPass, dt = 0, biomeMix = 0, jungleMix = 0 }) {
    pollQueries();
    state.enabled = isSunFlareTier(settings) && hasOcc;
    if (!state.enabled || !camera) {
      state.inView = false;
      state.rawVis = state.vis = 0;
      if (cinematicPass?.uniforms?.uSunFlare) cinematicPass.uniforms.uSunFlare.value.w = 0;
      return;
    }
    const farHorizon = (camera.far || 620) > 1000;
    const activeSunDir = (farHorizon && camera.userData?.s4SunDir) || SUN_DIR;
    if (farHorizon) {
      state.sunDist = camera.far * 0.9;
      sunRayDir.copy(activeSunDir).normalize();
      sunWorldPos.copy(camera.position).addScaledVector(sunRayDir, state.sunDist);
    } else {
      sunWorldPos.copy(SUN_DIR).multiplyScalar(520);
      sunRayDir.subVectors(sunWorldPos, camera.position);
      const domeDist = Math.max(sunRayDir.length(), 1);
      sunRayDir.multiplyScalar(1 / domeDist);
      state.sunDist = Math.min(domeDist - 10, (camera.far || 620) * 0.88);
    }
    camera.getWorldDirection(camFwd);
    const inFront = camFwd.dot(sunRayDir) > 0.08;
    sunProj.copy(sunWorldPos).project(camera);

    const uvX = sunProj.x * 0.5 + 0.5;
    const uvY = sunProj.y * 0.5 + 0.5;
    const edgeFade = inFront ? Math.max(0, Math.min(1, 1 - Math.max(-uvX, uvX - 1, -uvY, uvY - 1) / 0.18)) : 0;
    Object.assign(state, { uvX, uvY, edgeFade, inView: inFront && edgeFade > 0.01 });
    if (!state.inView) state.rawVis = 0;

    const targetVis = state.inView ? state.rawVis * edgeFade : 0;
    state.vis += (targetVis - state.vis) * (dt > 0 ? Math.min(1, 1 - Math.exp(-dt * 16.0)) : 0.5);
    if (state.vis < 0.001 && targetVis === 0) state.vis = 0;
    const u = cinematicPass?.uniforms;
    if (u?.uSunFlare) {
      u.uSunFlare.value.set(uvX, uvY, Math.max(camera.aspect || 16 / 9, 0.5), state.vis);
      evalBiomeSunFlareTint(u.uSunFlareCol.value, biomeMix, jungleMix);
    }
  }

  function attachInlineForPass(scene, camera) {
    if (!state.enabled || !state.inView || !camera || !scene || pending.length >= 3) return (mesh.visible = false);
    if (mesh.parent !== scene) scene.add(mesh);
    mesh.position.copy(camera.position).addScaledVector(sunRayDir, state.sunDist);
    mesh.scale.setScalar(state.sunDist * 0.018);
    mesh.lookAt(camera.position);
    mesh.updateMatrixWorld();
    return (mesh.visible = true);
  }

  function detachInlineFromPass() {
    mesh.visible = false;
    endActiveQuery();
  }

  function dispose() {
    flushQueries({ deleteHandles: !isLost() });
    mesh.parent?.remove(mesh);
    mesh.visible = false;
    geo.dispose();
    /** @type {THREE.Material} */ (mesh.material).dispose();
  }

  return {
    update,
    attachInlineForPass,
    detachInlineFromPass,
    pollQueries,
    flushQueries,
    setContextLost,
    dispose,
    getState: () => ({
      ...state,
      pendingCount: pending.length,
      freeCount: freeQueries.length,
      activeQuery: Boolean(activeQuery),
    }),
  };
}

const makeHdrRt = (w, h, depth, samples) =>
  new THREE.WebGLRenderTarget(w, h, {
    format: THREE.RGBAFormat,
    type: THREE.HalfFloatType,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: depth,
    stencilBuffer: depth,
    samples,
  });

function resolveCinematicVariant(u) {
  if (
    u.uRollWarp.value.w > 0.001 ||
    u.uRcsJet0.value.w > 0.001 ||
    u.uRcsJet1.value.w > 0.001 ||
    u.uBlastWave.value.w > 0.001 ||
    u.uChromaticAberration.value > 0.00001 ||
    u.uGrainIntensity.value > 0.001 ||
    u.uDesaturate.value > 0.001 ||
    u.uFastBloom.value > 0.001 ||
    u.uFxaaMode.value > 1.5
  ) {
    return 'full';
  }
  return u.uFxaaMode.value < 0.5 ? 'cruise-nofxaa' : 'cruise-fxaa';
}

function makeCinematicVariantMat(fragmentShader, cacheKey, uniforms) {
  const mat = new THREE.ShaderMaterial({
    name: cacheKey,
    uniforms,
    vertexShader: CINEMATIC_VERT,
    fragmentShader,
  });
  mat.customProgramCacheKey = () => cacheKey;
  return mat;
}

/**
 * Creates the HDR `EffectComposer` post-processing pipeline (`RenderPass` + optional `UnrealBloomPass` or
 * `KawaseBloomPass` + `CinematicLensShader` with AgX tonemapping, FXAA, roll/RCS air-warp, blast wave, and
 * WebGL2 `ANY_SAMPLES_PASSED_CONSERVATIVE` sun lens-flare occlusion probe).
 * Tracks `EXT_disjoint_timer_query_webgl2` per-pass GPU timings and handles `webglcontextlost`/`restored`.
 * @param {{
 *   renderer: THREE.WebGLRenderer,
 *   scene: THREE.Scene,
 *   camera: any,
 *   settings: import('../core/types.js').Settings & Record<string, any>,
 *   isProfilerOpen: () => boolean,
 *   gpuProfile?: import('../core/types.js').GpuProfile | null,
 * }} opts
 * @returns {{
 *   render: () => void,
 *   setCamera: (nextCam: THREE.Camera | null) => void,
 *   getCamera: () => THREE.Camera,
 *   buildComposer: () => void,
 *   resizeRenderer: () => void,
 *   syncBloomMode: (cfg?: Record<string, any>) => void,
 *   pollGpuQueries: () => void,
 *   timeGpuPass: <T>(key: 'offscreen' | 'scene' | 'bloom' | 'grade', fn: () => T) => T,
 *   gpuTimesMs: { offscreen: number | null, scene: number | null, bloom: number | null, grade: number | null },
 *   getGpuDisjointCount: () => number,
 *   setDynamicScale: (resScale: number) => void,
 *   updateSunFlare: (opts?: Record<string, any>) => void,
 *   getSunFlareState: () => Record<string, any>,
 *   getBloomMode: () => string,
 *   getBloomPass: () => any,
 *   getCinematicPass: () => ShaderPass | null,
 *   getActiveCinematicVariant: () => 'full' | 'cruise-fxaa' | 'cruise-nofxaa',
 *   setAaDebugMode: (mode: number | string) => void,
 *   getAaDebugMode: () => number,
 *   getGpuProfile: () => import('../core/types.js').GpuProfile | null,
 *   getEffectiveMsaa: () => number,
 *   getHdrRenderTarget: () => THREE.WebGLRenderTarget | null,
 *   getInternalSize: () => { width: number, height: number },
 *   getAllocatedSize: () => { width: number, height: number },
 *   getRenderTargets: () => Array<{ name: string, rt: THREE.WebGLRenderTarget | null, role: string, usesStencil?: boolean }>,
 *   dispose: () => void,
 * }}
 */
export function createPostFX({ renderer, scene, camera, settings, isProfilerOpen, gpuProfile = null }) {
  const gl = /** @type {WebGL2RenderingContext} */ (renderer.getContext());
  let timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  const sunProbe = createSunOcclusionProbe(gl);
  const gpuTimesMs = { offscreen: null, scene: null, bloom: null, grade: null };
  const pendingGpuQueries = [];
  let activeTimerQ = null;
  let gpuDisjointCount = 0;
  let contextLost = false;
  const isContextLost = () => contextLost || Boolean(gl?.isContextLost?.());

  function resetGpuQueries(deleteHandles = false) {
    activeTimerQ = null;
    sunProbe.setContextLost(!deleteHandles && isContextLost());
    sunProbe.flushQueries({ deleteHandles });
    if (deleteHandles && !isContextLost()) {
      while (pendingGpuQueries.length) gl.deleteQuery(pendingGpuQueries.shift().q);
    } else pendingGpuQueries.length = 0;
    gpuTimesMs.offscreen = gpuTimesMs.scene = gpuTimesMs.bloom = gpuTimesMs.grade = null;
  }

  const onContextLost = () => {
    contextLost = true;
    resetGpuQueries();
  };
  const onContextRestored = () => {
    contextLost = false;
    resetGpuQueries();
    timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  };
  const domEl = renderer?.domElement;
  const bindCtxEv = (m) => {
    domEl?.[m]?.('webglcontextlost', onContextLost);
    domEl?.[m]?.('webglcontextrestored', onContextRestored);
  };
  bindCtxEv('addEventListener');

  function pollGpuQueries() {
    if (isContextLost()) return;
    sunProbe.pollQueries();
    if (!timerExt) return;
    const disjoint = gl.getParameter(timerExt.GPU_DISJOINT_EXT);
    while (pendingGpuQueries.length && gl.getQueryParameter(pendingGpuQueries[0].q, gl.QUERY_RESULT_AVAILABLE)) {
      const item = pendingGpuQueries.shift();
      if (disjoint) gpuDisjointCount += 1;
      else gpuTimesMs[item.passName] = gl.getQueryParameter(item.q, gl.QUERY_RESULT) / 1e6;
      gl.deleteQuery(item.q);
    }
  }

  const beginQ = () => {
    if (activeTimerQ || pendingGpuQueries.length >= 48 || isContextLost() || !timerExt || !isProfilerOpen())
      return null;
    const q = gl.createQuery();
    if (!q) return null;
    gl.beginQuery(timerExt.TIME_ELAPSED_EXT, q);
    activeTimerQ = q;
    return q;
  };
  const endQ = (key, q) => {
    if (!q) return;
    if (activeTimerQ === q) activeTimerQ = null;
    if (!isContextLost()) {
      gl.endQuery(timerExt.TIME_ELAPSED_EXT);
      pendingGpuQueries.push({ passName: key, q });
    }
  };
  const timeGpuPass = (key, fn) => {
    const q = beginQ();
    try {
      return fn();
    } finally {
      endQ(key, q);
    }
  };

  function wrapTimedPass(pass, key, onBefore, onAfter) {
    const origRender = pass.render.bind(pass);
    pass.render = (rend, wb, rb, dt, mask) => {
      const q = beginQ();
      let token = null;
      try {
        if (onBefore) token = onBefore(rend, wb, rb);
        origRender(rend, wb, rb, dt, mask);
      } finally {
        if (onAfter) onAfter(rend, wb, rb, token);
        endQ(key, q);
      }
    };
    return pass;
  }

  const p = ACTIVE_VFX.p;
  const initFx = resolveEffectivePostFxCosts(settings, gpuProfile);
  const CinematicLensShader = {
    uniforms: {
      tDiffuse: uVal(null),
      uTime: uVal(0),
      uExposure: uVal(settings.exposure),
      uGrainIntensity: uVal(initFx.grain),
      uChromaticAberration: uVal(initFx.ca),
      uVignette: uVal(p[15]),
      uDesaturate: uVal(p[14]),
      uGrLo: uVec4(p[7], p[8], p[9], p[13]),
      uGrHi: uVec3(p[10], p[11], p[12]),
      uFastBloom: uVal(0),
      tBloom: uVal(null),
      uKawaseBloomStr: uVal(0),
      uFxaaMode: uVal(settings.fxaa ? 1.0 : 0.0),
      uTexelSize: uVec2(1 / 640, 1 / 360),
      uViewportUvScale: uVec2(1, 1),
      uRollWarp: uVec4(0.5, 0.5, 0, 0),
      uRollWarpMeta: uVec4(1, 0, 16 / 9, 0),
      uRcsJet0: uVec4(0.5, 0.5, 0.05, 0),
      uRcsJet1: uVec4(0.5, 0.5, 0.05, 0),
      uRcsDir: uVec4(0, 1, 0, -1),
      uSunFlare: uVec4(0.5, 0.5, 16 / 9, 0),
      uSunFlareCol: uVec3(p[18], p[19], p[20]),
      uBlastWave: uVec4(0.5, 0.5, 0, 0),
      uWpG: uVec4(p[28], p[29], p[30], p[27]),
    },
    vertexShader: CINEMATIC_VERT,
    fragmentShader: CINEMATIC_FRAG_FULL,
  };

  let composer = null;
  let hdrRenderTarget = null;
  let renderPass = null;
  /** @type {THREE.Camera} */
  let activeCamera = camera;
  let bloomPass = null;
  let bloomOrigSetSize = null;
  let kawaseBloom = null;
  let kawaseOrigSetSize = null;
  let activeBloomMode = 'off';
  const noopBloomStub = { enabled: false, strength: 0 };
  let cinematicPass = null;
  /** @type {Record<'full' | 'cruise-fxaa' | 'cruise-nofxaa', THREE.ShaderMaterial> | null} */
  let cinematicVariants = null;
  /** @type {'full' | 'cruise-fxaa' | 'cruise-nofxaa'} */
  let activeCinematicVariant = 'full';
  let activeMaxW = window.innerWidth;
  let activeMaxH = window.innerHeight;
  let activeInternalW = window.innerWidth;
  let activeInternalH = window.innerHeight;
  let lastCanvasW = 0;
  let lastCanvasH = 0;
  let activeMsaaScaleBucket = null;
  let aaDebugMode = 0;

  const isMsaaActive = () => resolveEffectiveMsaaSamples(settings, gpuProfile) > 0;
  const resolveFxaaModeValue = () =>
    aaDebugMode === 1
      ? 2.0
      : aaDebugMode === 2
        ? 3.0
        : aaDebugMode === 3
          ? 0.0
          : settings.fxaa || shouldFallbackFxaaForMsaa(settings, gpuProfile)
            ? 1.0
            : 0.0;
  const getCeilingScalePct = () =>
    isMsaaActive()
      ? quantizeMsaaDrsScale(settings.resScale)
      : Math.max(25, Number(settings.resCeiling ?? settings.resScale) || 100);
  const getCeilingDpr = () => {
    const nativeDpr = window.devicePixelRatio || 1;
    const cap =
      settings.dprCap === 'native' ? nativeDpr : parseFloat(settings.dprCap) * resolveZoomOutScale(window);
    return Math.min(nativeDpr, cap) * (getCeilingScalePct() / 100);
  };

  function disposeUnrealBloomPass() {
    if (!bloomPass) return;
    bloomPass.dispose?.();
    bloomPass.materialHighPassFilter?.dispose?.();
    bloomPass = bloomOrigSetSize = null;
  }

  function allocateUnrealBloomPass(cfg) {
    const bDiv = parseInt(cfg.bloomDiv, 10) || 2;
    const rawBloom = new UnrealBloomPass(
      new THREE.Vector2(
        Math.max(2, Math.floor(activeInternalW / bDiv)),
        Math.max(2, Math.floor(activeInternalH / bDiv))
      ),
      cfg.bloomStr,
      p[5],
      p[6]
    );
    const hpMat = rawBloom.materialHighPassFilter;
    if (hpMat && !hpMat.userData?._drsPatched) {
      hpMat.uniforms.uViewportUvScale = uVal(new THREE.Vector2(1, 1));
      hpMat.vertexShader = hpMat.vertexShader
        .replace('varying vec2 vUv;', 'varying vec2 vUv;\nuniform vec2 uViewportUvScale;')
        .replace('vUv = uv;', 'vUv = uv * uViewportUvScale;');
      hpMat.customProgramCacheKey = () => 'bloom-highpass-drs-v1';
      hpMat.needsUpdate = true;
      (hpMat.userData ||= {})._drsPatched = true;
    }
    for (const rt of [
      rawBloom.renderTargetBright,
      ...rawBloom.renderTargetsHorizontal,
      ...rawBloom.renderTargetsVertical,
    ]) {
      rt.depthBuffer = rt.stencilBuffer = false;
    }
    bloomOrigSetSize = rawBloom.setSize.bind(rawBloom);
    rawBloom.setSize = () => {};
    bloomPass = wrapTimedPass(rawBloom, 'bloom');
  }

  function ensureBloomPass(mode, cfg) {
    if (mode !== 'unreal') disposeUnrealBloomPass();
    if (mode !== 'kawase' && kawaseBloom) {
      kawaseBloom.dispose?.();
      kawaseBloom = kawaseOrigSetSize = null;
    }
    if (mode === 'unreal' && !bloomPass) allocateUnrealBloomPass(cfg);
    if (mode === 'kawase' && !kawaseBloom) {
      const rawKawase = new KawaseBloomPass(activeInternalW, activeInternalH, cfg.bloomStr, p[2]);
      kawaseOrigSetSize = rawKawase.setSize.bind(rawKawase);
      rawKawase.setSize = () => {};
      kawaseBloom = wrapTimedPass(rawKawase, 'bloom');
      if (kawaseBloom.upMat?.uniforms?.uWideWeight) kawaseBloom.upMat.uniforms.uWideWeight.value = p[3];
    }
  }

  function applyBloomUniforms(mode, cfg) {
    const u = cinematicPass?.uniforms;
    if (!u) return;
    const isKawase = mode === 'kawase';
    u.uFastBloom.value = mode === 'fast' ? cfg.bloomStr * p[4] : 0;
    u.tBloom.value = isKawase && kawaseBloom ? kawaseBloom.getOutputTexture() : null;
    u.uKawaseBloomStr.value = isKawase ? cfg.bloomStr * p[1] : 0;
  }

  function computeInternalDims(resScale = settings.resScale) {
    const ceilingPct = getCeilingScalePct();
    const ratio = Math.max(25, Math.min(ceilingPct, Number(resScale) || ceilingPct)) / ceilingPct;
    return {
      w: Math.min(activeMaxW, Math.max(MIN_VIEWPORT_W_PX, Math.round(activeMaxW * ratio))),
      h: Math.min(activeMaxH, Math.max(MIN_VIEWPORT_H_PX, Math.round(activeMaxH * ratio))),
    };
  }

  function applyDynamicViewport(resScale = settings.resScale) {
    const dims = computeInternalDims(resScale);
    activeInternalW = dims.w;
    activeInternalH = dims.h;
    const uvX = activeInternalW / Math.max(1, activeMaxW);
    const uvY = activeInternalH / Math.max(1, activeMaxH);

    if (hdrRenderTarget) {
      hdrRenderTarget.viewport.set(0, 0, activeInternalW, activeInternalH);
      hdrRenderTarget.scissor.set(0, 0, activeMaxW, activeMaxH);
      hdrRenderTarget.scissorTest = false;
    }
    if (activeInternalW !== lastCanvasW || activeInternalH !== lastCanvasH) {
      lastCanvasW = activeInternalW;
      lastCanvasH = activeInternalH;
      renderer.setSize(activeInternalW, activeInternalH, false);
      const bDiv = parseInt(String(settings.bloomDiv), 10) || 2;
      if (bloomPass && bloomOrigSetSize) {
        bloomOrigSetSize(
          Math.max(2, Math.floor(activeInternalW / bDiv)),
          Math.max(2, Math.floor(activeInternalH / bDiv))
        );
      }
      kawaseOrigSetSize?.(activeInternalW, activeInternalH);
    }
    bloomPass?.materialHighPassFilter?.uniforms?.uViewportUvScale?.value?.set(uvX, uvY);
    kawaseBloom?.setViewportUvScale(uvX, uvY, activeMaxW, activeMaxH);
    const u = cinematicPass?.uniforms;
    u?.uViewportUvScale?.value?.set(uvX, uvY);
    u?.uTexelSize?.value?.set(1 / Math.max(1, activeMaxW), 1 / Math.max(1, activeMaxH));
  }

  function syncBloomMode(cfg = settings, syncViewport = true) {
    const mode = resolveBloomMode(cfg, window, gpuProfile);
    activeBloomMode = mode;
    ensureBloomPass(mode, cfg);
    const midPass = mode === 'unreal' ? bloomPass : mode === 'kawase' ? kawaseBloom : null;
    if (midPass) {
      midPass.strength = cfg.bloomStr;
      midPass.enabled = true;
    } else gpuTimesMs.bloom = null;
    if (composer && renderPass && cinematicPass) {
      composer.passes = midPass ? [renderPass, midPass, cinematicPass] : [renderPass, cinematicPass];
    }
    applyBloomUniforms(mode, cfg);
    if (syncViewport) applyDynamicViewport(cfg.resScale);
  }

  const syncMaxDims = () => {
    const d = getCeilingDpr();
    const rawW = Math.max(MIN_VIEWPORT_W_PX, Math.round(window.innerWidth * d));
    const rawH = Math.max(MIN_VIEWPORT_H_PX, Math.round(window.innerHeight * d));
    const capped = resolveCappedMaxDims(rawW, rawH, settings, gpuProfile, MIN_VIEWPORT_W_PX, MIN_VIEWPORT_H_PX);
    activeMaxW = capped.width;
    activeMaxH = capped.height;
  };

  function resizeRenderer() {
    activeMsaaScaleBucket = isMsaaActive() ? quantizeMsaaDrsScale(settings.resScale) : null;
    syncMaxDims();
    camera.aspect = window.innerWidth / window.innerHeight;
    if (camera.userData?._appliedFocal !== undefined && typeof camera.setFocalLength === 'function') {
      camera.setFocalLength(camera.userData._appliedFocal);
      camera.userData._appliedAspect = camera.aspect;
    } else camera.updateProjectionMatrix();
    renderer.setPixelRatio(1);
    composer.setSize(activeMaxW, activeMaxH);
    lastCanvasW = 0;
    lastCanvasH = 0;
    if (cinematicPass) {
      cinematicPass.uniforms.uExposure.value = settings.exposure;
      cinematicPass.uniforms.uFxaaMode.value = resolveFxaaModeValue();
    }
    applyDynamicViewport(settings.resScale);
  }

  const prewarmQuadCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  function prewarmCinematicVariants() {
    if (!cinematicPass || !cinematicVariants || typeof renderer.compile !== 'function') return;
    const quad = cinematicPass._fsQuad || cinematicPass.fsQuad;
    if (!quad?._mesh) return;
    const prevMat = quad.material;
    const prevRt = renderer.getRenderTarget?.() ?? null;
    try {
      renderer.setRenderTarget?.(null);
      for (const mat of Object.values(cinematicVariants)) {
        quad.material = mat;
        renderer.compile(quad._mesh, prewarmQuadCamera);
      }
    } finally {
      quad.material = prevMat;
      renderer.setRenderTarget?.(prevRt);
    }
  }

  function syncCinematicVariant() {
    if (!cinematicPass || !cinematicVariants) return;
    const next = resolveCinematicVariant(cinematicPass.uniforms);
    if (next === activeCinematicVariant) return;
    activeCinematicVariant = next;
    const mat = cinematicVariants[next];
    cinematicPass.material = mat;
    const quad = cinematicPass._fsQuad || cinematicPass.fsQuad;
    if (quad) quad.material = mat;
    else console.warn('[postfx] ShaderPass quad property not found — variant swap degraded');
  }

  function disposeComposerPasses() {
    sunProbe.flushQueries();
    disposeUnrealBloomPass();
    kawaseBloom?.dispose?.();
    kawaseBloom = kawaseOrigSetSize = null;
    if (cinematicPass) {
      const activeMat = cinematicPass.material;
      cinematicPass.dispose?.();
      if (cinematicVariants) {
        for (const mat of Object.values(cinematicVariants)) {
          if (mat && mat !== activeMat) mat.dispose?.();
        }
        cinematicVariants = null;
      }
      cinematicPass = null;
    }
    activeCinematicVariant = 'full';
    hdrRenderTarget?.dispose();
    composer?.dispose();
    hdrRenderTarget = composer = null;
  }

  function buildComposer() {
    syncMaxDims();
    const initDims = computeInternalDims(settings.resScale);
    activeInternalW = initDims.w;
    activeInternalH = initDims.h;
    disposeComposerPasses();

    hdrRenderTarget = makeHdrRt(activeMaxW, activeMaxH, true, resolveEffectiveMsaaSamples(settings, gpuProfile));
    composer = new EffectComposer(renderer, hdrRenderTarget);
    if (composer.renderTarget2) {
      composer.renderTarget2.dispose();
      composer.renderTarget2 = makeHdrRt(activeMaxW, activeMaxH, false, 0);
      composer.readBuffer = composer.renderTarget1;
      composer.writeBuffer = composer.renderTarget2;
    }
    composer.setPixelRatio(1);
    composer.setSize(activeMaxW, activeMaxH);

    renderPass = wrapTimedPass(
      new RenderPass(scene, activeCamera),
      'scene',
      () => sunProbe.attachInlineForPass(scene, activeCamera),
      (_r, _w, _rb, attached) => attached && sunProbe.detachInlineFromPass()
    );
    cinematicPass = wrapTimedPass(new ShaderPass(CinematicLensShader), 'grade');
    cinematicPass.needsSwap = false;
    cinematicPass.material.name = 'cinematic-full-v2';
    cinematicPass.material.customProgramCacheKey = () => 'cinematic-full-v2';
    cinematicVariants = {
      full: cinematicPass.material,
      'cruise-fxaa': makeCinematicVariantMat(
        CINEMATIC_FRAG_CRUISE_FXAA,
        'cinematic-cruise-fxaa-v2',
        cinematicPass.uniforms
      ),
      'cruise-nofxaa': makeCinematicVariantMat(
        CINEMATIC_FRAG_CRUISE_NOFXAA,
        'cinematic-cruise-nofxaa-v2',
        cinematicPass.uniforms
      ),
    };
    activeCinematicVariant = 'full';
    const u = cinematicPass.uniforms;
    const effFx = resolveEffectivePostFxCosts(settings, gpuProfile);
    u.uExposure.value = settings.exposure;
    u.uGrainIntensity.value = effFx.grain;
    u.uChromaticAberration.value = effFx.ca;
    u.uFxaaMode.value = resolveFxaaModeValue();
    syncBloomMode(settings, false);
    resizeRenderer();
    syncCinematicVariant();
    prewarmCinematicVariants();
  }

  buildComposer();

  return {
    render: () => {
      if (!(bloomPass || kawaseBloom)?.enabled) gpuTimesMs.bloom = null;
      if (kawaseBloom && cinematicPass?.uniforms?.uKawaseBloomStr) {
        cinematicPass.uniforms.uKawaseBloomStr.value = kawaseBloom.enabled ? kawaseBloom.strength * p[1] : 0;
      }
      if (cinematicPass && !cinematicPass.enabled) gpuTimesMs.grade = null;
      syncCinematicVariant();
      composer.render();
    },
    setCamera: (nextCam) => {
      activeCamera = nextCam || camera;
      if (renderPass) renderPass.camera = activeCamera;
    },
    getCamera: () => activeCamera,
    buildComposer,
    resizeRenderer,
    syncBloomMode,
    pollGpuQueries,
    timeGpuPass,
    gpuTimesMs,
    getGpuDisjointCount: () => gpuDisjointCount,
    setDynamicScale: (resScale) => {
      if (isMsaaActive()) {
        if (quantizeMsaaDrsScale(resScale) !== activeMsaaScaleBucket) resizeRenderer();
      } else applyDynamicViewport(resScale);
    },
    updateSunFlare: (opts = {}) => sunProbe.update({ camera: activeCamera, settings, cinematicPass, ...opts }),
    getSunFlareState: () => sunProbe.getState(),
    getBloomMode: () => activeBloomMode,
    getBloomPass: () => kawaseBloom || bloomPass || noopBloomStub,
    getCinematicPass: () => cinematicPass,
    getActiveCinematicVariant: () => activeCinematicVariant,
    setAaDebugMode: (mode) => {
      aaDebugMode = Math.max(0, Math.min(3, Number.parseInt(/** @type {string} */ (mode), 10) || 0));
      if (cinematicPass?.uniforms?.uFxaaMode) cinematicPass.uniforms.uFxaaMode.value = resolveFxaaModeValue();
      syncCinematicVariant();
    },
    getAaDebugMode: () => aaDebugMode,
    getGpuProfile: () => gpuProfile,
    getEffectiveMsaa: () => hdrRenderTarget?.samples ?? 0,
    getHdrRenderTarget: () => hdrRenderTarget,
    getInternalSize: () => ({ width: activeInternalW, height: activeInternalH }),
    getAllocatedSize: () => ({ width: activeMaxW, height: activeMaxH }),
    getRenderTargets: () => {
      const mk = (name, rt, role = 'postfx_2d') => ({ name, rt, role });
      const list = [
        { ...mk('hdr_main', hdrRenderTarget, 'scene_3d'), usesStencil: true },
        mk('hdr_pingpong', composer.renderTarget2),
      ];
      if (bloomPass?.enabled) {
        list.push(mk('bloom_bright', bloomPass.renderTargetBright));
        bloomPass.renderTargetsHorizontal.forEach((h, i) =>
          list.push(mk(`bloom_h${i}`, h), mk(`bloom_v${i}`, bloomPass.renderTargetsVertical[i]))
        );
      } else if (kawaseBloom?.enabled) list.push(...kawaseBloom.getRenderTargets());
      return list;
    },
    dispose: () => {
      bindCtxEv('removeEventListener');
      resetGpuQueries(!isContextLost());
      disposeComposerPasses();
      sunProbe.dispose();
    },
  };
}
