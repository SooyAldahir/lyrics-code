/**
 * Three.js 3D CRT & Cyberpunk Motion Graphics Engine
 * 9:16 Vertical (1080x1920) deterministic & live-playable audiovisual stage:
 * - Pure black void + 3D perspective glowing floor grid
 * - Subtle floor reflection of the glowing code plane
 * - GPU floating luminous particles reacting to music & camera depth
 * - Primary 3D code monolith + deeper parallax ghost memory layer
 * - Cinematic multi-shot virtual camera director (wide, dolly-in, pan, close-up, focus shifts)
 * - Post-processing: UnrealBloom + Optical Depth-of-Field + CRT Phosphor/Scanlines
 */

import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import {
  CodeCanvasRenderer,
  COLOR_PRESETS,
  CODE_TOP_ANCHOR_Y,
  CODE_LINE_HEIGHT,
  computeScrollAndActiveY
} from './code-renderer.js';

export const DEFAULT_ANIMATION_STYLE = 'classic_director';

export const ANIMATION_STYLES = {
  classic_director: {
    id: 'classic_director',
    label: 'Vista actual',
    description: 'Planos cinematográficos alternados sobre el monolito 3D y rejilla.'
  },
  dynamic_follow: {
    id: 'dynamic_follow',
    label: 'Zoom dinámico y seguimiento',
    description: 'Espera en plano completo antes de cantar, acerca a una sola línea en primer plano con enfoque cinematográfico y regresa al plano completo al terminar.'
  }
};

const CinematicCRTShader = {
  uniforms: {
    tDiffuse: { value: null },
    uTime: { value: 0 },
    uResolution: { value: new THREE.Vector2(1080, 1920) },
    uCrtIntensity: { value: 0.45 },
    uDofAmount: { value: 0.35 },
    uFocusX: { value: 0.5 },
    uFocusY: { value: 0.5 },
    uFocusTightness: { value: 1.0 },
    uPulse: { value: 0.0 },
    uGlitch: { value: 0.0 },
    uChromatic: { value: 0.0018 }
  },
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    uniform sampler2D tDiffuse;
    uniform float uTime;
    uniform vec2 uResolution;
    uniform float uCrtIntensity;
    uniform float uDofAmount;
    uniform float uFocusX;
    uniform float uFocusY;
    uniform float uFocusTightness;
    uniform float uPulse;
    uniform float uGlitch;
    uniform float uChromatic;
    varying vec2 vUv;

    float hash(vec2 p) {
      return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
    }

    void main() {
      vec2 centered = vUv - 0.5;
      float distFromCenter = length(centered);

      // Subtle CRT barrel warp (kept minimal to keep typography razor-sharp)
      float warp = 1.0 + distFromCenter * distFromCenter * (0.045 * uCrtIntensity);
      vec2 uv = centered * warp + 0.5;

      // Discreet horizontal scanline micro-glitch on block transitions & strong peaks
      if (uGlitch > 0.01) {
        float band = floor(uv.y * 42.0);
        float bandNoise = hash(vec2(band, floor(uTime * 24.0)));
        if (bandNoise > 0.86) {
          uv.x += (bandNoise - 0.93) * 0.045 * uGlitch;
        }
      }

      // Chromatic aberration at peripheral edges + slight beat pulse
      float ca = (uChromatic + uPulse * 0.0012) * smoothstep(0.18, 0.85, distFromCenter);
      vec2 dir = normalize(centered + vec2(0.0001));

      // Cinematic 2D optical Depth-of-Field blur centered tightly on the single active writing line
      vec2 focusDelta = (uv - vec2(uFocusX, uFocusY)) * vec2(0.62 * uFocusTightness, 1.92 * uFocusTightness);
      float focusDist = length(focusDelta) + distFromCenter * 0.28;
      float blurRadius = smoothstep(0.14, 0.80, focusDist) * uDofAmount * 0.0052;

      vec3 col = vec3(0.0);
      if (blurRadius > 0.0002) {
        // 5-tap bokeh-style optical blur with subtle chromatic split
        vec2 o1 = vec2(blurRadius, blurRadius * 0.5);
        vec2 o2 = vec2(-blurRadius * 0.5, blurRadius);
        vec3 c0 = vec3(
          texture2D(tDiffuse, uv + dir * ca).r,
          texture2D(tDiffuse, uv).g,
          texture2D(tDiffuse, uv - dir * ca).b
        );
        vec3 c1 = texture2D(tDiffuse, uv + o1).rgb;
        vec3 c2 = texture2D(tDiffuse, uv - o1).rgb;
        vec3 c3 = texture2D(tDiffuse, uv + o2).rgb;
        vec3 c4 = texture2D(tDiffuse, uv - o2).rgb;
        col = c0 * 0.34 + (c1 + c2 + c3 + c4) * 0.165;
      } else {
        col = vec3(
          texture2D(tDiffuse, uv + dir * ca).r,
          texture2D(tDiffuse, uv).g,
          texture2D(tDiffuse, uv - dir * ca).b
        );
      }

      // Subtle CRT horizontal scanlines + micro phosphor triad
      float scanline = sin(uv.y * uResolution.y * 1.15) * 0.5 + 0.5;
      float scanMask = 1.0 - (0.14 * uCrtIntensity) * (1.0 - scanline);
      col *= scanMask;

      // Subtle high-frequency CRT phosphor shimmer
      float grain = (hash(uv * uResolution + fract(uTime * 17.3) * 100.0) - 0.5) * 0.025 * uCrtIntensity;
      col += grain;

      // Cinematic vignette preserving pure black edges
      float vig = smoothstep(0.95, 0.32, distFromCenter);
      col *= mix(1.0, vig, 0.48);

      // Clamp out-of-bounds CRT warp
      if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) {
        col = vec3(0.0);
      }

      gl_FragColor = vec4(max(col, 0.0), 1.0);
    }
  `
};

const FloorGridVertexShader = /* glsl */ `
  varying vec3 vWorldPos;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FloorGridFragmentShader = /* glsl */ `
  uniform float uTime;
  uniform vec3 uGridColor;
  uniform vec3 uAccentColor;
  uniform float uPulse;
  uniform float uEnergy;
  varying vec3 vWorldPos;

  float gridLine(vec2 coord, float spacing, float thickness) {
    vec2 p = coord / spacing;
    vec2 grid = abs(fract(p - 0.5) - 0.5) / (fwidth(p) + 0.0001);
    float line = min(grid.x, grid.y);
    return 1.0 - min(line / thickness, 1.0);
  }

  void main() {
    vec2 xz = vWorldPos.xz;
    // Slow futuristic forward grid travel
    xz.y += uTime * 0.45;

    float majorGrid = gridLine(xz, 2.0, 1.35);
    float minorGrid = gridLine(xz, 0.5, 0.85) * 0.32;

    float dist = length(vWorldPos.xz);
    float fade = exp(-dist * 0.085) * smoothstep(26.0, 4.0, dist);

    // Subtle energy wave propagating away from center on beats
    float wave = sin(dist * 1.4 - uTime * 3.5) * 0.5 + 0.5;
    float pulseBoost = 1.0 + uPulse * 0.75 + uEnergy * 0.35;

    vec3 lineCol = mix(uGridColor, uAccentColor, wave * 0.25 * uPulse);
    float intensity = (majorGrid * 0.95 + minorGrid) * fade * pulseBoost;

    // Subtle dark glassy floor sheen near center
    float sheen = exp(-dist * 0.22) * 0.025 * (1.0 + uPulse * 0.5);
    vec3 finalCol = lineCol * intensity + uGridColor * sheen;

    gl_FragColor = vec4(finalCol, clamp(intensity + sheen, 0.0, 1.0));
  }
`;

const ParticleVertexShader = /* glsl */ `
  attribute float aSize;
  attribute float aPhase;
  attribute vec3 aColor;
  uniform float uTime;
  uniform float uPulse;
  uniform float uEnergy;
  uniform float uPixelRatio;
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vColor = aColor;
    vec3 pos = position;

    // Organic weightless drift
    pos.y += sin(uTime * 0.55 + aPhase) * 0.45 + mod(uTime * 0.14 + aPhase, 10.0) * 0.08;
    pos.x += cos(uTime * 0.35 + aPhase * 1.3) * 0.35;
    pos.z += sin(uTime * 0.28 + aPhase * 0.7) * 0.4;

    vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
    float depth = -mvPos.z;

    // Soft bokeh size modulation based on distance from focal depth (~5.5)
    float focalDiff = abs(depth - 5.5);
    float bokehExpand = 1.0 + smoothstep(1.0, 7.0, focalDiff) * 0.85;

    gl_PointSize = aSize * bokehExpand * (1.0 + uPulse * 0.35) * uPixelRatio * (18.0 / max(1.2, depth));
    gl_Position = projectionMatrix * mvPos;

    float twinkle = 0.55 + 0.45 * sin(uTime * 1.8 + aPhase * 3.1);
    float depthFade = smoothstep(0.9, 2.5, depth) * smoothstep(24.0, 7.0, depth);
    vAlpha = twinkle * depthFade * (0.55 + uEnergy * 0.45);
  }
`;

const ParticleFragmentShader = /* glsl */ `
  varying vec3 vColor;
  varying float vAlpha;

  void main() {
    vec2 uv = gl_PointCoord - 0.5;
    float d = length(uv);
    if (d > 0.5) discard;
    // Soft luminous bokeh disc
    float core = smoothstep(0.5, 0.05, d);
    float glow = pow(core, 2.2);
    gl_FragColor = vec4(vColor * (1.15 + glow * 0.6), glow * vAlpha);
  }
`;

export class SceneEngine {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.width = options.width || 1080;
    this.height = options.height || 1920;
    this.pixelRatio = options.pixelRatio || 1;

    this.palette = { ...COLOR_PRESETS.neonMatrix };
    this.config = {
      bloomStrength: 0.58,
      crtIntensity: 0.42,
      dofAmount: 0.35,
      cameraIntensity: 1.0,
      particleDensity: 1.0,
      animationStyle: DEFAULT_ANIMATION_STYLE
    };

    const textureScale = Math.max(1, Number(options.textureScale) || 2);
    this.codeRenderer = new CodeCanvasRenderer(1280, 1920, { scale: textureScale });
    this.initThree();
  }

  initThree() {
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: true
    });
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(this.width, this.height, false);
    this.renderer.setClearColor(0x000000, 1);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.08;

    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x000000);
    this.scene.fog = new THREE.FogExp2(0x000000, 0.045);

    this.camera = new THREE.PerspectiveCamera(44, this.width / this.height, 0.1, 80);
    this.camera.position.set(0, 0.3, 7.6);

    // 1. 3D Perspective Floor Grid
    this.floorY = -2.45;
    const floorGeo = new THREE.PlaneGeometry(64, 64, 1, 1);
    floorGeo.rotateX(-Math.PI / 2);
    this.floorMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uGridColor: { value: new THREE.Color(this.palette.grid) },
        uAccentColor: { value: new THREE.Color(this.palette.tertiary) },
        uPulse: { value: 0 },
        uEnergy: { value: 0.3 }
      },
      vertexShader: FloorGridVertexShader,
      fragmentShader: FloorGridFragmentShader,
      transparent: true,
      depthWrite: false
    });
    this.floorMesh = new THREE.Mesh(floorGeo, this.floorMat);
    this.floorMesh.position.y = this.floorY;
    this.scene.add(this.floorMesh);

    // 2. Primary Code Monolith Texture & Plane (2x HiDPI + GPU Anisotropy for macro close-up crispness)
    this.codeTexture = new THREE.CanvasTexture(this.codeRenderer.canvas);
    this.codeTexture.minFilter = THREE.LinearMipmapLinearFilter;
    this.codeTexture.magFilter = THREE.LinearFilter;
    this.codeTexture.anisotropy = Math.min(8, this.renderer.capabilities.getMaxAnisotropy() || 1);
    this.codeTexture.colorSpace = THREE.SRGBColorSpace;

    const planeW = 2.85;
    const planeH = planeW * (1920 / 1280); // 4.275

    const codeGeo = new THREE.PlaneGeometry(planeW, planeH, 16, 16);
    // Subtle concave terminal curvature for futuristic depth
    const posAttr = codeGeo.attributes.position;
    for (let i = 0; i < posAttr.count; i++) {
      const x = posAttr.getX(i);
      posAttr.setZ(i, (x * x) * 0.035);
    }
    codeGeo.computeVertexNormals();

    this.codeMat = new THREE.MeshBasicMaterial({
      map: this.codeTexture,
      transparent: true,
      depthWrite: false,
      blending: THREE.NormalBlending,
      side: THREE.DoubleSide
    });
    this.codeMesh = new THREE.Mesh(codeGeo, this.codeMat);
    this.codeMesh.position.set(0, 0.35, 0);
    this.scene.add(this.codeMesh);

    // Subtle glass terminal frame border around code monolith
    const frameGeo = new THREE.EdgesGeometry(new THREE.PlaneGeometry(planeW + 0.08, planeH + 0.08));
    this.frameMat = new THREE.LineBasicMaterial({
      color: new THREE.Color(this.palette.primary),
      transparent: true,
      opacity: 0.16
    });
    this.frameLines = new THREE.LineSegments(frameGeo, this.frameMat);
    this.frameLines.position.copy(this.codeMesh.position);
    this.frameLines.position.z = 0.04;
    this.scene.add(this.frameLines);

    // 3. Subtle Floor Reflection of Code Monolith (mirrored & faded vertically!)
    this.reflectionMat = new THREE.ShaderMaterial({
      uniforms: {
        tMap: { value: this.codeTexture },
        uOpacity: { value: 0.22 },
        uTint: { value: new THREE.Color(this.palette.primary) }
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform sampler2D tMap;
        uniform float uOpacity;
        uniform vec3 uTint;
        varying vec2 vUv;
        void main() {
          // Flip vertically for mirror reflection and fade strongly away from floor seam
          vec2 rUv = vec2(vUv.x, 1.0 - vUv.y);
          vec4 tex = texture2D(tMap, rUv);
          float fade = pow(vUv.y, 2.4) * uOpacity;
          vec3 col = mix(tex.rgb, uTint * tex.rgb, 0.25);
          gl_FragColor = vec4(col * fade, tex.a * fade);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const reflGeo = new THREE.PlaneGeometry(planeW, planeH);
    this.reflectionMesh = new THREE.Mesh(reflGeo, this.reflectionMat);
    this.reflectionMesh.position.set(0, this.floorY - (this.codeMesh.position.y - this.floorY) + 0.02, -0.05);
    this.scene.add(this.reflectionMesh);

    // 4. Deeper Parallax Echo Layer (ghost memory code behind primary terminal)
    this.echoTexture = new THREE.CanvasTexture(this.codeRenderer.echoCanvas);
    this.echoTexture.minFilter = THREE.LinearFilter;
    this.echoTexture.magFilter = THREE.LinearFilter;
    this.echoTexture.colorSpace = THREE.SRGBColorSpace;

    this.echoMat = new THREE.MeshBasicMaterial({
      map: this.echoTexture,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    this.echoMesh = new THREE.Mesh(new THREE.PlaneGeometry(planeW * 1.45, planeH * 1.45), this.echoMat);
    this.echoMesh.position.set(1.15, 0.95, -5.6);
    this.scene.add(this.echoMesh);

    // 5. Floating Luminous Particles
    this.buildParticles();

    // 6. Post-Processing Composer (16-bit HalfFloat HDR target + MSAA 4x for zero banding & crisp edges)
    const rtW = Math.max(1, Math.round(this.width * this.pixelRatio));
    const rtH = Math.max(1, Math.round(this.height * this.pixelRatio));
    const maxSamples = this.renderer.capabilities.isWebGL2
      ? Math.min(4, this.renderer.capabilities.maxSamples || 4)
      : 0;
    const renderTarget = new THREE.WebGLRenderTarget(rtW, rtH, {
      type: THREE.HalfFloatType,
      samples: maxSamples
    });
    this.composer = new EffectComposer(this.renderer, renderTarget);
    this.renderPass = new RenderPass(this.scene, this.camera);
    this.composer.addPass(this.renderPass);

    this.bloomPass = new UnrealBloomPass(
      new THREE.Vector2(rtW, rtH),
      this.config.bloomStrength,
      0.48,
      0.24
    );
    this.composer.addPass(this.bloomPass);

    this.crtPass = new ShaderPass(CinematicCRTShader);
    this.crtPass.uniforms.uResolution.value.set(rtW, rtH);
    this.composer.addPass(this.crtPass);

    this.outputPass = new OutputPass();
    this.composer.addPass(this.outputPass);
  }

  buildParticles() {
    const count = 900;
    const positions = new Float32Array(count * 3);
    const sizes = new Float32Array(count);
    const phases = new Float32Array(count);
    const colors = new Float32Array(count * 3);

    this.particleSeeds = [];
    for (let i = 0; i < count; i++) {
      // Deterministic pseudo-random distribution around the 3D stage
      const s1 = Math.sin(i * 12.9898) * 43758.5453;
      const s2 = Math.sin(i * 78.233) * 29431.1234;
      const s3 = Math.sin(i * 45.164) * 19283.9182;
      const r1 = s1 - Math.floor(s1);
      const r2 = s2 - Math.floor(s2);
      const r3 = s3 - Math.floor(s3);

      positions[i * 3] = (r1 - 0.5) * 14.0;
      positions[i * 3 + 1] = -2.0 + r2 * 8.5;
      positions[i * 3 + 2] = -10.0 + r3 * 14.5;

      sizes[i] = 1.8 + ((i * 7) % 10) * 0.48;
      phases[i] = r1 * Math.PI * 2;
      this.particleSeeds.push(i % 4);
    }

    const pGeo = new THREE.BufferGeometry();
    pGeo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    pGeo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    pGeo.setAttribute('aPhase', new THREE.BufferAttribute(phases, 1));
    pGeo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));

    this.particleGeo = pGeo;
    this.particleMat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uPulse: { value: 0 },
        uEnergy: { value: 0.3 },
        uPixelRatio: { value: this.pixelRatio }
      },
      vertexShader: ParticleVertexShader,
      fragmentShader: ParticleFragmentShader,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });

    this.particles = new THREE.Points(pGeo, this.particleMat);
    this.scene.add(this.particles);
    this.recolorParticles();
  }

  recolorParticles() {
    if (!this.particleGeo) return;
    const colAttr = this.particleGeo.attributes.aColor;
    const cList = [
      new THREE.Color(this.palette.primary),
      new THREE.Color(this.palette.secondary),
      new THREE.Color(this.palette.tertiary),
      new THREE.Color(this.palette.text)
    ];
    for (let i = 0; i < colAttr.count; i++) {
      const c = cList[this.particleSeeds[i]];
      colAttr.setXYZ(i, c.r, c.g, c.b);
    }
    colAttr.needsUpdate = true;
  }

  setPalette(palette) {
    this.palette = { ...this.palette, ...palette };
    this.floorMat.uniforms.uGridColor.value.set(this.palette.grid || this.palette.primary);
    this.floorMat.uniforms.uAccentColor.value.set(this.palette.tertiary);
    this.frameMat.color.set(this.palette.primary);
    this.reflectionMat.uniforms.uTint.value.set(this.palette.primary);
    this.recolorParticles();
  }

  setConfig(partial) {
    this.config = { ...this.config, ...partial };
    if (this.bloomPass) {
      this.bloomPass.strength = this.config.bloomStrength;
    }
  }

  /**
   * Deterministic cinematic camera choreography:
   * Alternates smoothly between wide establishing shots (showing 3D floor grid + particles),
   * progressive push-ins, horizontal tracking pans, and close-up macro shots on active line.
   */
  computeCameraShot(t, duration, codeState, audioSample) {
    const camScale = this.config.cameraIntensity ?? 1.0;
    const pulse = audioSample.pulse || 0;
    const energy = audioSample.energy || 0.35;

    // 6-second cinematic shot cadence with smooth cross-blended transitions
    const shotLen = 5.5;
    const shotFloat = t / shotLen;
    const shotIdx = Math.floor(shotFloat) % 4;
    const nextIdx = (shotIdx + 1) % 4;
    const shotFrac = shotFloat - Math.floor(shotFloat);

    // Smooth Hermite blend in the last 25% of each shot so cuts feel fluid and deliberate
    const blendStart = 0.72;
    const rawBlend = Math.max(0, (shotFrac - blendStart) / (1.0 - blendStart));
    const blend = rawBlend * rawBlend * (3 - 2 * rawBlend);

    // Target Y follows active line gracefully in world space
    const activeWorldY = this.codeMesh.position.y + codeState.activeLineNormY * 2.1;
    const cursorWorldX = codeState.cursorNormX * 1.45;

    const getShotPose = (idx, localProg) => {
      // Chorus boosts dynamic proximity/angle slightly
      const chorusBoost = codeState.isChorus ? 1.18 : 1.0;
      switch (idx) {
        case 0:
          // Wide Establishing Shot: low angle showing 3D floor grid, reflections & full monolith
          return {
            pos: new THREE.Vector3(
              Math.sin(t * 0.22) * 0.65 * camScale,
              -0.45 + localProg * 0.45,
              8.1 - localProg * 1.1
            ),
            look: new THREE.Vector3(0, 0.15, 0),
            fov: 45,
            dof: 0.28
          };
        case 1:
          // Close-up Macro keeping both code margins framed while emphasizing active typing & cursor
          return {
            pos: new THREE.Vector3(
              cursorWorldX * 0.12 * camScale,
              activeWorldY + 0.04,
              6.05 - localProg * 0.45
            ),
            look: new THREE.Vector3(cursorWorldX * 0.06, activeWorldY, 0),
            fov: 42,
            dof: 0.54
          };
        case 2:
          // Panoramic Lateral Tracking Sweep across 3D parallax planes
          return {
            pos: new THREE.Vector3(
              (-0.95 + localProg * 1.9) * camScale * chorusBoost,
              0.35 + Math.cos(t * 0.4) * 0.22,
              6.65
            ),
            look: new THREE.Vector3(0, activeWorldY * 0.35 + 0.2, -0.2),
            fov: 43,
            dof: 0.34
          };
        case 3:
        default:
          // Progressive Push-In & Focus Shift on active code block
          return {
            pos: new THREE.Vector3(
              0.45 * camScale * Math.sin(localProg * Math.PI),
              activeWorldY * 0.5 + 0.25,
              7.1 - localProg * 1.65
            ),
            look: new THREE.Vector3(cursorWorldX * 0.08, activeWorldY * 0.65 + 0.1, 0),
            fov: 41,
            dof: 0.44
          };
      }
    };

    const poseA = getShotPose(shotIdx, shotFrac);
    const poseB = getShotPose(nextIdx, 0);

    const pos = poseA.pos.clone().lerp(poseB.pos, blend);
    const look = poseA.look.clone().lerp(poseB.look, blend);
    const fov = poseA.fov + (poseB.fov - poseA.fov) * blend;
    const dof = poseA.dof + (poseB.dof - poseA.dof) * blend;

    // Subtle organic floating breath + beat micro-punch (controlled, minimal)
    pos.x += Math.sin(t * 0.9) * 0.04 * camScale;
    pos.y += Math.cos(t * 1.15) * 0.035 * camScale;
    pos.z -= pulse * 0.14 * camScale * (0.6 + energy * 0.6);

    return { pos, look, fov, dof };
  }

  getDynamicFollowBounds(lines, duration) {
    if (!lines || lines.length === 0) {
      return { vocalStart: 0, vocalEnd: duration || 10 };
    }
    const firstLyric = lines.find((l) => l.role === 'lyric') || lines[0];
    const vocalStart = firstLyric?.startTime ?? 0;

    let lastLyricIdx = -1;
    for (let i = lines.length - 1; i >= 0; i--) {
      if (lines[i].role === 'lyric') {
        lastLyricIdx = i;
        break;
      }
    }
    if (lastLyricIdx === -1) lastLyricIdx = lines.length - 1;
    const lastLyric = lines[lastLyricIdx];
    let vocalEnd = lastLyric.endTime || lastLyric.vocalEndTime || (lastLyric.startTime + 0.5);
    const nextClose = lines[lastLyricIdx + 1];
    if (nextClose && nextClose.role === 'code_decor' && nextClose.startTime <= vocalEnd + 0.45) {
      vocalEnd = Math.max(vocalEnd, nextClose.endTime || nextClose.startTime + 0.25);
    }
    return { vocalStart, vocalEnd };
  }

  /**
   * Evaluate ideal instantaneous camera target at time tau for `dynamic_follow`.
   * Holds a composed wide standby view while waiting for vocals, pushes cleanly into
   * single-line macro tracking when singing begins, pans fluidly left-to-right per word,
   * pulls briefly on stanza closures, and returns to full overview after lyrics end.
   */
  evaluateDynamicFollowTarget(tau, timeline, duration = 30) {
    const lines = timeline?.lines || [];
    const camScale = this.config.cameraIntensity ?? 1.0;
    const planeW = 2.85;
    const planeH = 4.275; // 2.85 * (1920/1280)
    const wideDist = 7.75;
    const clamp01 = (v) => Math.max(0, Math.min(1, v));
    const quintic = (t) => t * t * t * (t * (t * 6 - 15) + 10);

    if (lines.length === 0 || tau < 0) {
      return { focusX: 0, focusY: 0.22, dist: wideDist, fov: 45, dof: 0.14, closeness: 0, blockPulse: 0 };
    }

    const { vocalStart, vocalEnd } = this.getDynamicFollowBounds(lines, duration);

    // 1. Wide standby wait before singing begins -> smooth cinematic push-in on vocal entry
    const zoomBegin = Math.max(0, vocalStart - 0.50);
    const zoomSpan = Math.min(1.40, Math.max(0.75, vocalStart * 0.42 + 0.72));
    const introZoom = quintic(clamp01((tau - zoomBegin) / zoomSpan));

    // 2. Smooth return to full overview after the final lyric finishes
    const outroDelay = 0.28;
    const remOutro = Math.max(0.70, (duration || vocalEnd + 2.0) - (vocalEnd + outroDelay));
    const outroSpan = Math.min(1.75, Math.max(0.75, remOutro * 0.72));
    const outroReturn = quintic(clamp01((tau - (vocalEnd + outroDelay)) / outroSpan));

    const closeness = introZoom * (1.0 - outroReturn);

    // Find active line index at tau
    let activeIdx = 0;
    for (let i = 0; i < lines.length; i++) {
      if (tau >= lines[i].startTime) {
        activeIdx = i;
      } else {
        break;
      }
    }

    const activeLn = lines[activeIdx];
    const { activeCanvasY } = computeScrollAndActiveY(lines, tau, CODE_TOP_ANCHOR_Y, CODE_LINE_HEIGHT);

    // Exact world Y of the single active writing line on the monolith plane
    const normY = 1 - (activeCanvasY / 1920) * 2;
    const activeWorldY = this.codeMesh.position.y + normY * (planeH * 0.5);

    // Real horizontal position of the active writing region along the code line (fractional sub-char)
    const fullText = activeLn.text || '';
    const charTimes = activeLn.charTimes || [];
    const charStarts = activeLn.charStartTimes || [];
    let revealedChars = activeLn.leadingSpaces || 0;
    let subChar = 0;
    if (charTimes.length > 0) {
      for (let c = 0; c < charTimes.length; c++) {
        if (tau >= charTimes[c]) {
          revealedChars++;
        } else {
          const cStart = typeof charStarts[c] === 'number'
            ? charStarts[c]
            : c > 0
              ? charTimes[c - 1]
              : activeLn.startTime;
          if (tau > cStart && charTimes[c] > cStart) {
            subChar = Math.max(0, Math.min(1, (tau - cStart) / (charTimes[c] - cStart)));
          }
          break;
        }
      }
    } else {
      const lineDur = Math.max(0.28, activeLn.typeDuration || 0.5);
      const fracFallback = Math.max(0, Math.min(1, (tau - activeLn.startTime) / lineDur));
      subChar = fracFallback * Math.max(0, fullText.length - revealedChars);
    }

    // Approximate line geometry matching CodeCanvasRenderer (paddingX=88, startX=140, glyph~17.5px on 1280px canvas)
    const startNormX = ((88 + 52) / 1280) * 2 - 1; // ~ -0.78
    const charAdvancePx = 17.5;
    const lineScaleX = fullText.length * charAdvancePx > 1052 ? Math.max(0.68, 1052 / (fullText.length * charAdvancePx)) : 1.0;
    const cursorCanvasX = Math.min(1280 - 88, 140 + (revealedChars + subChar) * charAdvancePx * lineScaleX);
    const cursorNormX = (cursorCanvasX / 1280) * 2 - 1; // -0.78 .. +0.86
    const cursorWorldX = cursorNormX * (planeW * 0.5);

    // Pro single-line macro distance (~2.02..2.42) so only 1 active line dominates sharp focus
    const lineWidthRatio = Math.min(1.0, (fullText.length * charAdvancePx * lineScaleX) / 1052);
    const wideSafety = Math.max(0, lineWidthRatio - 0.68) * 0.85;
    const intensityNorm = Math.max(0.2, Math.min(1.4, camScale));
    const lineProgress = clamp01((tau - activeLn.startTime) / Math.max(0.35, (activeLn.endTime || activeLn.startTime + 0.5) - activeLn.startTime));
    const dynamicPush = (0.10 - 0.22 * lineProgress) * intensityNorm;
    const closeDist = Math.max(1.92, 2.38 - 0.28 * intensityNorm + wideSafety + dynamicPush);

    // Visible horizontal half-width at closeDist (~0.38..0.46 units) -> track dynamically across long lines
    const halfVisW = closeDist * Math.tan((35.5 * Math.PI) / 360) * (9 / 16);
    const maxSafePan = Math.max(0.28, planeW * 0.5 - halfVisW + 0.08);
    const panWeight = Math.min(1.15, camScale) * 0.88;
    const targetPanX = Math.max(-maxSafePan, Math.min(maxSafePan, (cursorWorldX * 0.86 + startNormX * (planeW * 0.5) * 0.08) * panWeight));

    // Gentle mid-song pull-back when a function or code block finishes cleanly (suppressed once outro returns)
    let blockOverviewPulse = 0;
    let blockCenterShiftY = 0;
    for (let i = Math.max(0, activeIdx - 3); i <= Math.min(lines.length - 1, activeIdx + 1); i++) {
      const ln = lines[i];
      const isBlockEnd = ln.kind === 'scope_close' || ln.lineInBlock === (ln.blockLineCount || 1) - 1;
      if (!isBlockEnd) continue;
      const closeStart = Math.max(0, (ln.endTime || ln.startTime) - 0.14);
      const nextLn = lines[i + 1];
      if (!nextLn) continue; // final block uses full outroReturn to zoom all the way out
      const pauseAfter = nextLn.startTime - closeStart;
      if (pauseAfter < 0.38) continue;
      const holdDur = Math.min(2.2, Math.max(0.95, pauseAfter));
      if (tau >= closeStart && tau <= closeStart + holdDur) {
        const u = (tau - closeStart) / holdDur;
        const bell = Math.sin(u * Math.PI);
        const smoothBell = bell * bell;
        if (smoothBell > blockOverviewPulse) {
          blockOverviewPulse = smoothBell;
          const blockRows = Math.max(1, (ln.blockLineCount || 1) - 1);
          blockCenterShiftY = Math.min(0.26, blockRows * 0.045);
        }
      }
    }

    const baseDist = wideDist + (closeDist - wideDist) * closeness;
    const dist = baseDist + blockOverviewPulse * (1.65 + 0.45 * intensityNorm) * closeness;

    // Standby wide float when waiting before song vocals or settling into full outro overview
    const idleFloatX = Math.sin(tau * 0.48) * 0.22 * (1 - closeness) * Math.min(1.2, camScale);
    const idleFloatY = Math.cos(tau * 0.36) * 0.08 * (1 - closeness) * Math.min(1.2, camScale);

    const focusX = targetPanX * closeness * (1 - 0.85 * blockOverviewPulse) + idleFloatX;
    const focusY = 0.22 + (activeWorldY - 0.22) * closeness + blockCenterShiftY * blockOverviewPulse * closeness + idleFloatY;
    const fov = 45 - 9.5 * closeness + 4.2 * blockOverviewPulse * closeness;
    const dof = 0.14 + 0.72 * closeness - 0.28 * blockOverviewPulse * closeness;

    return { focusX, focusY, dist, fov, dof, closeness, blockPulse: blockOverviewPulse };
  }

  /**
   * Deterministic Dynamic Zoom & Follow Camera:
   * Dual-band temporal Gaussian filtering + cinematic Steadicam parallax offset
   * and lateral gimbal roll proportional to horizontal word-tracking velocity.
   */
  computeDynamicFollowCamera(t, duration, codeState, audioSample, timeline) {
    const camScale = this.config.cameraIntensity ?? 1.0;
    const pulse = audioSample.pulse || 0;
    const dur = duration || 30;

    // 1. Responsive X/Y tracking across active single line & transitions
    const xyOffsets = [-0.42, -0.30, -0.20, -0.10, 0.0, 0.08, 0.16];
    const xySigma = 0.19;
    let xyW = 0;
    let sumX = 0;
    let sumY = 0;
    for (let k = 0; k < xyOffsets.length; k++) {
      const off = xyOffsets[k];
      const tau = Math.max(0, Math.min(dur, t + off));
      const w = Math.exp(-(off * off) / (2 * xySigma * xySigma)) * (off > 0 ? 0.74 : 1.0);
      const tgt = this.evaluateDynamicFollowTarget(tau, timeline, dur);
      sumX += tgt.focusX * w;
      sumY += tgt.focusY * w;
      xyW += w;
    }

    // 2. Smooth cinematic zoom depth & optical aperture
    const zOffsets = [-0.85, -0.58, -0.34, -0.14, 0.0, 0.12, 0.24];
    const zSigma = 0.36;
    let zW = 0;
    let sumDist = 0;
    let sumFov = 0;
    let sumDof = 0;
    let sumClose = 0;
    let sumBlock = 0;
    for (let k = 0; k < zOffsets.length; k++) {
      const off = zOffsets[k];
      const tau = Math.max(0, Math.min(dur, t + off));
      const w = Math.exp(-(off * off) / (2 * zSigma * zSigma)) * (off > 0 ? 0.72 : 1.0);
      const tgt = this.evaluateDynamicFollowTarget(tau, timeline, dur);
      sumDist += tgt.dist * w;
      sumFov += tgt.fov * w;
      sumDof += tgt.dof * w;
      sumClose += (tgt.closeness || 0) * w;
      sumBlock += (tgt.blockPulse || 0) * w;
      zW += w;
    }

    const focusX = sumX / xyW;
    const focusY = sumY / xyW;
    const dist = sumDist / zW;
    const fov = sumFov / zW;
    const dof = sumDof / zW;
    const closeness = sumClose / zW;
    const blockPulse = sumBlock / zW;

    // Lateral velocity estimation for pro cinema Steadicam parallax & banking roll
    const tAhead = Math.min(dur, t + 0.16);
    const tBehind = Math.max(0, t - 0.16);
    const dtVel = Math.max(0.05, tAhead - tBehind);
    const velX = (
      this.evaluateDynamicFollowTarget(tAhead, timeline, dur).focusX -
      this.evaluateDynamicFollowTarget(tBehind, timeline, dur).focusX
    ) / dtVel;

    const parallaxLead = Math.max(-0.18, Math.min(0.18, velX * 0.15)) * closeness;
    const roll = Math.max(-0.032, Math.min(0.032, -velX * 0.026)) * Math.min(1.2, camScale) * closeness;

    // Subtle beat depth pulse & smooth macro tracking angle
    const beatPush = pulse * 0.042 * Math.min(1.2, camScale);
    const pos = new THREE.Vector3(
      focusX * 0.84 - parallaxLead,
      focusY - 0.045 * closeness,
      Math.max(1.75, dist - beatPush)
    );
    const look = new THREE.Vector3(focusX, focusY, 0);

    return { pos, look, fov, dof, roll, closeness, blockPulse };
  }

  /**
   * Extensible dispatcher for camera animation presets.
   */
  computeCameraForStyle(t, duration, codeState, audioSample, timeline) {
    const styleId = this.config.animationStyle || DEFAULT_ANIMATION_STYLE;
    if (styleId === 'dynamic_follow') {
      return this.computeDynamicFollowCamera(t, duration, codeState, audioSample, timeline);
    }
    return this.computeCameraShot(t, duration, codeState, audioSample);
  }

  /**
   * Render a single frame at exact timestamp t (seconds).
   */
  renderFrameAt(timeline, t, audioSample = { rms: 0.25, bass: 0.25, mid: 0.2, high: 0.15, pulse: 0, energy: 0.3 }) {
    const codeState = this.codeRenderer.render(timeline, t, this.palette, audioSample);
    this.codeTexture.needsUpdate = true;
    this.echoTexture.needsUpdate = true;

    const isDynamicFollow = this.config.animationStyle === 'dynamic_follow';
    // Subtle monolith breathing & echo parallax (kept gentler in dynamic_follow for crisp zoomed readability)
    this.codeMesh.rotation.y = isDynamicFollow ? Math.sin(t * 0.22) * 0.014 : Math.sin(t * 0.35) * 0.035;
    this.frameLines.rotation.y = this.codeMesh.rotation.y;
    this.echoMesh.position.x = 1.15 + Math.sin(t * 0.25) * (isDynamicFollow ? 0.18 : 0.32);
    this.echoMat.opacity = 0.12 + (audioSample.energy || 0.2) * 0.12;

    // Update Floor Grid & Particle uniforms
    const pulse = audioSample.pulse || 0;
    const energy = audioSample.energy || 0.3;
    this.floorMat.uniforms.uTime.value = t;
    this.floorMat.uniforms.uPulse.value = pulse;
    this.floorMat.uniforms.uEnergy.value = energy;

    this.particleMat.uniforms.uTime.value = t;
    this.particleMat.uniforms.uPulse.value = pulse;
    this.particleMat.uniforms.uEnergy.value = energy;

    // Update Bloom reactively on musical peaks
    this.bloomPass.strength = this.config.bloomStrength * (0.92 + pulse * 0.38 + (codeState.isChorus ? 0.16 : 0));

    // Update Camera Choreography via extensible style dispatcher
    const shot = this.computeCameraForStyle(t, timeline?.duration || 30, codeState, audioSample, timeline);
    this.camera.position.copy(shot.pos);
    this.camera.lookAt(shot.look);
    if (shot.roll) {
      this.camera.rotateZ(shot.roll);
    }
    this.camera.updateMatrixWorld();
    if (Math.abs(this.camera.fov - shot.fov) > 0.05) {
      this.camera.fov = shot.fov;
      this.camera.updateProjectionMatrix();
    }

    // Update Optical DOF & CRT Pass
    // Project active writing point [cursorX, lineY] into screen UV [0..1] so lens focus locks onto the single active line!
    const cursorWorldX = isDynamicFollow ? (codeState.cursorNormX || 0) * 1.425 : 0;
    const focusWorld = new THREE.Vector3(cursorWorldX, this.codeMesh.position.y + codeState.activeLineNormY * 2.1375, 0);
    focusWorld.project(this.camera);
    const focusUvX = Math.max(0.18, Math.min(0.82, (focusWorld.x + 1) * 0.5));
    const focusUvY = Math.max(0.18, Math.min(0.82, (focusWorld.y + 1) * 0.5));

    const closeFocusFactor = isDynamicFollow ? (shot.closeness ?? 1.0) * (1.0 - 0.5 * (shot.blockPulse || 0)) : 0;
    this.crtPass.uniforms.uTime.value = t;
    this.crtPass.uniforms.uCrtIntensity.value = this.config.crtIntensity;
    this.crtPass.uniforms.uDofAmount.value =
      this.config.dofAmount * (isDynamicFollow ? 0.35 + shot.dof * 1.25 : 0.65 + shot.dof * 0.85);
    this.crtPass.uniforms.uFocusX.value = focusUvX;
    this.crtPass.uniforms.uFocusY.value = focusUvY;
    this.crtPass.uniforms.uFocusTightness.value = isDynamicFollow ? 1.0 + 1.95 * closeFocusFactor : 1.0;
    this.crtPass.uniforms.uPulse.value = pulse + (codeState.blockTransitionPulse || 0) * 0.35;
    // Discreet glitch pulse only on brief block transitions or heavy beat hits
    const transGlitch = (codeState.blockTransitionPulse || 0) > 0.72 ? (codeState.blockTransitionPulse - 0.72) * 2.5 : 0;
    const beatGlitch = pulse > 0.86 ? (pulse - 0.86) * 3.0 : 0;
    this.crtPass.uniforms.uGlitch.value = Math.min(1.0, Math.max(transGlitch, beatGlitch) * (0.4 + this.config.crtIntensity * 0.6));

    this.composer.render();
    return codeState;
  }

  dispose() {
    this.composer?.dispose();
    this.renderer?.dispose();
  }
}
