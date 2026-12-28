// 3D シーン（空・水面・環・的・破片）。ゲームのルールは main.js 側にある。
import * as THREE from '../vendor/three.min.js';

export const WATER_Y = 0;
export const EYE = new THREE.Vector3(0, 1.8, 0);
const SUN = new THREE.Vector3(0.16, 0.085, -1).normalize();
const MAX_RIPPLES = 8;
const MAX_SHARDS = 260;

const COL = {
  top: new THREE.Color('#04262d'),
  mid: new THREE.Color('#12666a'),
  low: new THREE.Color('#ecd9b4'),
  sun: new THREE.Color('#fff0cf'),
  target: new THREE.Color('#ff4a1c'),
};

const NOISE = /* glsl */`
  float hash(vec2 p){ p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
  float noise(vec2 p){
    vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
    return mix(mix(hash(i), hash(i + vec2(1,0)), f.x), mix(hash(i + vec2(0,1)), hash(i + vec2(1,1)), f.x), f.y);
  }
  float fbm(vec2 p){ float a = .5, s = 0.; for(int i = 0; i < 4; i++){ s += a * noise(p); p = p * 2.03 + 7.1; a *= .5; } return s; }
`;

function makeSky() {
  return new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, fog: false,
    uniforms: {
      time: { value: 0 }, top: { value: COL.top }, mid: { value: COL.mid },
      low: { value: COL.low }, sunCol: { value: COL.sun }, sun: { value: SUN },
    },
    vertexShader: `varying vec3 vDir; void main(){ vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }`,
    fragmentShader: /* glsl */`
      varying vec3 vDir; uniform float time; uniform vec3 top, mid, low, sunCol, sun;
      ${NOISE}
      void main(){
        vec3 d = normalize(vDir); float h = max(d.y, 0.);
        vec3 c = mix(low, mid, smoothstep(0., .26, h));
        c = mix(c, top, smoothstep(.18, .8, h));
        vec2 p = d.xz / (h + .16);
        float cl = smoothstep(.45, .85, fbm(p * vec2(.55, 1.5) + vec2(time * .012, 0.)));
        c = mix(c, mix(low, mid, .35) * 1.1, cl * .38 * smoothstep(.02, .2, h) * (1. - smoothstep(.45, .9, h)));
        float s = max(dot(d, sun), 0.);
        c += sunCol * (pow(s, 10.) * .16 + pow(s, 160.) * .4);
        c = mix(c, sunCol * 3.2, smoothstep(.99935, .99955, s));
        gl_FragColor = vec4(c, 1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

const waterShader = {
  name: 'Water',
  uniforms: {
    tDiffuse: { value: null }, color: { value: null }, textureMatrix: { value: null },
    time: { value: 0 }, deep: { value: new THREE.Color('#032a30') }, haze: { value: COL.low },
    ripples: { value: Array.from({ length: MAX_RIPPLES }, () => new THREE.Vector4(0, 0, -99, 0)) },
  },
  vertexShader: `
    uniform mat4 textureMatrix; varying vec4 vUv; varying vec3 vW;
    void main(){ vUv = textureMatrix * vec4(position, 1.); vec4 w = modelMatrix * vec4(position, 1.); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
  fragmentShader: /* glsl */`
    uniform sampler2D tDiffuse; uniform vec3 color, deep, haze; uniform float time;
    uniform vec4 ripples[${MAX_RIPPLES}]; varying vec4 vUv; varying vec3 vW;
    ${NOISE}
    void main(){
      vec3 toEye = cameraPosition - vW; float dist = length(toEye);
      float nearF = 1. / (1. + dist * .045);
      vec2 p = vW.xz;
      vec2 n = vec2(noise(p * vec2(.5, 1.3) + time * .35), noise(p * vec2(.5, 1.3) - time * .3 + 40.)) - .5;
      n += .5 * (vec2(noise(p * 2.1 - time * .6), noise(p * 2.1 + time * .5 + 9.)) - .5);
      n *= .35;
      float crest = 0.;
      for(int i = 0; i < ${MAX_RIPPLES}; i++){
        vec2 v = p - ripples[i].xy; float t = time - ripples[i].z; float d = length(v);
        float w = sin((d - t * 5.) * 3.2) * exp(-abs(d - t * 5.) * .55) * exp(-t * 1.3) * ripples[i].w * step(0., t);
        n += v / (d + .001) * w * 1.6; crest += max(w, 0.);
      }
      vec2 uv = vUv.xy / vUv.w + n * vec2(.05, .13) * nearF;
      vec3 refl = texture2D(tDiffuse, clamp(uv, .001, .999)).rgb;
      float f = pow(1. - clamp(toEye.y / dist + n.y * .06, 0., 1.), 3.);
      vec3 c = mix(deep, refl * .94, .22 + .78 * f);
      c += haze * crest * .35 * nearF;
      c = mix(c, haze, smoothstep(90., 420., dist) * .75);
      gl_FragColor = vec4(c, 1.);
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
    }`,
};

export class World {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
    this.renderer.toneMapping = THREE.NeutralToneMapping;
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(new THREE.Color('#b9c3a6'), 40, 360);
    this.camera = new THREE.PerspectiveCamera(60, 1, 0.1, 900);
    this.camera.position.copy(EYE);
    this.camera.rotation.order = 'YXZ';
    this.time = 0;
    this.rippleIndex = 0;

    this.skyMat = makeSky();
    const skyGeo = new THREE.SphereGeometry(600, 48, 32);
    this.scene.add(new THREE.Mesh(skyGeo, this.skyMat));
    this.#environment(skyGeo);
    this.#scenery();
    this.#water();
    this.#targetsAndShards();

    const key = new THREE.DirectionalLight('#fff2da', 2.2);
    key.position.set(-6, 9, 7);
    this.scene.add(key);

    this.composer = new THREE.EffectComposer(this.renderer,
      new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 }));
    this.composer.addPass(new THREE.RenderPass(this.scene, this.camera));
    this.composer.addPass(new THREE.UnrealBloomPass(new THREE.Vector2(4, 4), 0.32, 0.6, 1.0));
    this.composer.addPass(new THREE.OutputPass());
    this.quality = 'high';
    this.maxRatio = 1.5;
    addEventListener('resize', () => this.resize());
    this.resize();
  }

  // 空と撮影用ライトを写し込む環境マップ。的のつやはここから生まれる
  #environment(skyGeo) {
    const env = new THREE.Scene();
    env.add(new THREE.Mesh(skyGeo, this.skyMat));
    const box = (x, y, z, w, h, power) => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h),
        new THREE.MeshBasicMaterial({ color: new THREE.Color(power, power * 0.96, power * 0.88), side: THREE.DoubleSide }));
      m.position.set(x, y, z);
      m.lookAt(0, 0, 0);
      env.add(m);
    };
    box(-6, 8, 6, 7, 4, 9);
    box(9, 3, 4, 2, 8, 4);
    const pm = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pm.fromScene(env, 0.01, 0.1, 1000).texture;
    pm.dispose();
  }

  #scenery() {
    const dark = new THREE.MeshStandardMaterial({ color: '#0c4146', roughness: 0.38, metalness: 0.35 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(40, 1.5, 32, 180), dark);
    ring.position.set(0, 9, -115);
    this.scene.add(ring);
    this.ring = ring;
    const slab = new THREE.BoxGeometry(1, 1, 1);
    // x, z, 幅, 高さ
    [[-88, -150, 9, 62], [-70, -190, 7, 88], [-112, -120, 12, 38], [92, -170, 8, 74], [116, -140, 13, 44], [74, -230, 8, 100],
      [-150, -30, 14, 50], [150, -20, 12, 66], [-120, 90, 16, 60], [110, 110, 12, 80], [0, 160, 18, 70]]
      .forEach(([x, z, w, h]) => {
        const m = new THREE.Mesh(slab, dark);
        m.scale.set(w, h, w * 0.45);
        m.position.set(x, h / 2 - 2, z);
        m.rotation.y = -x * 0.006;
        this.scene.add(m);
      });
  }

  #water() {
    this.water = new THREE.Reflector(new THREE.PlaneGeometry(1400, 1400), {
      shader: waterShader, textureWidth: 1024, textureHeight: 1024, clipBias: 0.001, multisample: 4,
    });
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.y = WATER_Y;
    this.scene.add(this.water);
  }

  #targetsAndShards() {
    this.targetGeo = new THREE.SphereGeometry(1, 64, 48);
    const geo = new THREE.TetrahedronGeometry(1);
    const mat = new THREE.MeshPhysicalMaterial({ color: COL.target, roughness: 0.25, clearcoat: 1, emissive: COL.target, emissiveIntensity: 0.25 });
    this.shardMesh = new THREE.InstancedMesh(geo, mat, MAX_SHARDS);
    this.shardMesh.frustumCulled = false;
    this.shards = Array.from({ length: MAX_SHARDS }, () => ({
      life: 0, max: 1, size: 0, p: new THREE.Vector3(), v: new THREE.Vector3(), r: new THREE.Euler(), w: new THREE.Vector3(),
    }));
    this.shardIndex = 0;
    this.dummy = new THREE.Object3D();
    this.scene.add(this.shardMesh);
    this.addDecor();
  }

  // メニュー画面に浮かべる飾りの的
  addDecor() {
    this.decor = [[3.2, 2.5, -11, 0.95], [6.6, 4.6, -15, 0.7], [0.4, 1.5, -17, 0.55]].map(([x, y, z, r]) => {
      const m = this.addTarget(new THREE.Vector3(x, y, z), r);
      m.scale.setScalar(r);
      m.userData.y = y;
      return m;
    });
  }

  updateDecor(visible, still) {
    this.decor.forEach((m, i) => {
      m.visible = visible;
      m.position.y = m.userData.y + (still ? 0 : Math.sin(this.time * 0.7 + i * 2) * 0.16);
    });
  }

  addTarget(pos, radius) {
    const mat = new THREE.MeshPhysicalMaterial({
      color: COL.target, roughness: 0.3, clearcoat: 1, clearcoatRoughness: 0.04, emissive: COL.target, emissiveIntensity: 0.16,
    });
    const mesh = new THREE.Mesh(this.targetGeo, mat);
    mesh.position.copy(pos);
    mesh.scale.setScalar(radius * 0.01);
    this.scene.add(mesh);
    return mesh;
  }

  removeTarget(mesh) {
    this.scene.remove(mesh);
    mesh.material.dispose();
  }

  shatter(pos, radius) {
    const rnd = (a) => (Math.random() - 0.5) * a;
    for (let i = 0; i < 26; i++) {
      const s = this.shards[this.shardIndex++ % MAX_SHARDS];
      s.v.set(rnd(2), rnd(2), rnd(2)).normalize();
      s.p.copy(pos).addScaledVector(s.v, radius * 0.6);
      s.v.multiplyScalar(3 + Math.random() * 6);
      s.w.set(rnd(24), rnd(24), rnd(24));
      s.size = radius * (0.12 + Math.random() * 0.2);
      s.life = s.max = 0.45 + Math.random() * 0.35;
    }
    this.ripple(pos.x, pos.z, 1);
  }

  ripple(x, z, power) {
    this.water.material.uniforms.ripples.value[this.rippleIndex++ % MAX_RIPPLES].set(x, z, this.time, power);
  }

  setQuality(q) {
    this.quality = q;
    const n = q === 'high' ? 1024 : 384;
    this.water.getRenderTarget().setSize(n, n);
    this.resize();
  }

  // 描画が追いつかないとき、解像度だけを下げて操作の軽さを優先する
  easeLoad() {
    if (this.maxRatio === 1) return;
    this.maxRatio = 1;
    this.resize();
  }

  resize() {
    const w = innerWidth, h = innerHeight;
    const ratio = Math.min(devicePixelRatio, this.quality === 'high' ? this.maxRatio : 1);
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(w, h, false);
    this.composer.setPixelRatio(ratio);
    this.composer.setSize(w, h);
    const half = THREE.MathUtils.degToRad(45);
    const aspect = w / h;
    this.camera.aspect = aspect;
    this.camera.fov = Math.min(84, THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(half) / aspect)));
    this.camera.updateProjectionMatrix();
  }

  // 画面端までの水平角（ラジアン）
  get halfFovX() {
    return Math.atan(Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)) * this.camera.aspect);
  }

  render(dt) {
    this.time += dt;
    this.skyMat.uniforms.time.value = this.time;
    this.water.material.uniforms.time.value = this.time;
    this.shards.forEach((s, i) => {
      if (s.life > 0) {
        s.life -= dt;
        s.v.y -= 9 * dt;
        s.p.addScaledVector(s.v, dt);
        s.r.x += s.w.x * dt; s.r.y += s.w.y * dt; s.r.z += s.w.z * dt;
      }
      this.dummy.position.copy(s.p);
      this.dummy.rotation.copy(s.r);
      this.dummy.scale.setScalar(s.life > 0 ? s.size * Math.sqrt(s.life / s.max) : 0);
      this.dummy.updateMatrix();
      this.shardMesh.setMatrixAt(i, this.dummy.matrix);
    });
    this.shardMesh.instanceMatrix.needsUpdate = true;
    if (this.quality === 'high') this.composer.render(dt);
    else this.renderer.render(this.scene, this.camera);
  }
}

export { THREE };
