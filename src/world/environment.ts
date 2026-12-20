import * as THREE from 'three';
import { Sky } from 'three/examples/jsm/objects/Sky.js';
import { clamp, lerp, smoothstep } from '../core/math';

/**
 * Day/night cycle + weather: sky dome, sun/moon lights, fog, environment map (PMREM from the sky),
 * stars, rain particles, wetness and per-time-of-day exposure/colour grading values.
 */
export type WeatherKind = 'clear' | 'cloudy' | 'rain' | 'fog';

export class Environment {
  sky: Sky;
  sun: THREE.DirectionalLight;
  hemi: THREE.HemisphereLight;
  /** 0..24 hours */
  hour = 18.2;
  dayLengthMinutes = 24;
  timeScale = 1;
  weather: WeatherKind = 'clear';
  /** smoothed weather intensities */
  cloud = 0;
  rain = 0;
  fogAmt = 0;
  wet = 0;
  night = 0;
  exposure = 1;
  private pmrem: THREE.PMREMGenerator;
  private envRT: THREE.WebGLRenderTarget | null = null;
  private envScene = new THREE.Scene();
  private envSky: Sky;
  private lastEnvHour = -99;
  private lastEnvCloud = -1;
  private stars: THREE.Points;
  private rainMesh: THREE.InstancedMesh;
  private rainOffsets: Float32Array;
  readonly sunDir = new THREE.Vector3();
  private moonLight: THREE.DirectionalLight;
  private weatherTimer = 0;
  autoWeather = true;
  hillsFog = 0;

  constructor(
    private renderer: THREE.WebGLRenderer,
    private scene: THREE.Scene,
  ) {
    this.sky = new Sky();
    this.sky.scale.setScalar(8000);
    scene.add(this.sky);
    this.envSky = new Sky();
    this.envSky.scale.setScalar(1000);
    this.envScene.add(this.envSky);
    const ground = new THREE.Mesh(new THREE.CircleGeometry(900, 16), new THREE.MeshBasicMaterial({ color: 0x3a3c3a }));
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -5;
    this.envScene.add(ground);
    this.pmrem = new THREE.PMREMGenerator(renderer);

    this.hemi = new THREE.HemisphereLight(0xcfe6ff, 0x4a4436, 0.8);
    scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight(0xfff1dc, 3);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    const s = this.sun.shadow.camera;
    s.left = s.bottom = -90;
    s.right = s.top = 90;
    s.near = 1;
    s.far = 600;
    this.sun.shadow.bias = -0.0004;
    this.sun.shadow.normalBias = 0.04;
    scene.add(this.sun, this.sun.target);
    this.moonLight = new THREE.DirectionalLight(0x8aa8ff, 0);
    scene.add(this.moonLight);

    // Stars
    const starGeo = new THREE.BufferGeometry();
    const sp: number[] = [];
    for (let i = 0; i < 2500; i++) {
      const u = Math.random() * 2 - 1;
      const th = Math.random() * Math.PI * 2;
      const r = Math.sqrt(1 - u * u);
      if (u < 0.05) continue;
      sp.push(r * Math.cos(th) * 7000, u * 7000, r * Math.sin(th) * 7000);
    }
    starGeo.setAttribute('position', new THREE.Float32BufferAttribute(sp, 3));
    this.stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0xffffff, size: 14, sizeAttenuation: true, transparent: true, opacity: 0, fog: false, depthWrite: false }));
    scene.add(this.stars);

    // Rain: instanced thin quads around the camera
    const rainGeo = new THREE.PlaneGeometry(0.025, 0.9);
    const rainMat = new THREE.MeshBasicMaterial({ color: 0xaaccff, transparent: true, opacity: 0.35, depthWrite: false });
    const N = 4000;
    this.rainMesh = new THREE.InstancedMesh(rainGeo, rainMat, N);
    this.rainMesh.frustumCulled = false;
    this.rainOffsets = new Float32Array(N * 3);
    for (let i = 0; i < N; i++) {
      this.rainOffsets[i * 3] = (Math.random() - 0.5) * 60;
      this.rainOffsets[i * 3 + 1] = Math.random() * 30;
      this.rainOffsets[i * 3 + 2] = (Math.random() - 0.5) * 60;
    }
    this.rainMesh.visible = false;
    scene.add(this.rainMesh);
    scene.fog = new THREE.Fog(0x9ab8d0, 300, 1800);
  }

  setWeather(w: WeatherKind): void {
    this.weather = w;
    this.weatherTimer = 240 + Math.random() * 300;
  }

  /** Real seconds per in-game hour. */
  get secondsPerHour(): number {
    return (this.dayLengthMinutes * 60) / 24;
  }

  private _m = new THREE.Matrix4();
  private _q = new THREE.Quaternion();
  private _p = new THREE.Vector3();
  private _s = new THREE.Vector3(1, 1, 1);

  update(dt: number, focus: THREE.Vector3, camera: THREE.Camera): void {
    this.hour = (this.hour + (dt * this.timeScale) / this.secondsPerHour) % 24;
    if (this.autoWeather) {
      this.weatherTimer -= dt;
      if (this.weatherTimer <= 0) {
        const r = Math.random();
        this.setWeather(r < 0.55 ? 'clear' : r < 0.78 ? 'cloudy' : r < 0.93 ? 'rain' : 'fog');
      }
    }
    const k = Math.min(1, dt * 0.15);
    const tCloud = this.weather === 'cloudy' ? 0.7 : this.weather === 'rain' ? 1 : this.weather === 'fog' ? 0.5 : 0.05;
    const tRain = this.weather === 'rain' ? 1 : 0;
    const tFog = this.weather === 'fog' ? 1 : this.weather === 'rain' ? 0.35 : 0;
    this.cloud = lerp(this.cloud, tCloud, k);
    this.rain = lerp(this.rain, tRain, k);
    this.fogAmt = lerp(this.fogAmt, tFog, k);
    // Wet roads lag behind rain (dry slowly)
    this.wet = clamp(this.wet + (this.rain > 0.3 ? dt * 0.05 : -dt * 0.01), 0, 1);
    // Fog in the hills
    this.hillsFog = lerp(this.hillsFog, smoothstep(-900, -1080, focus.z) * smoothstep(40, 90, focus.y) * 0.3, Math.min(1, dt * 0.5));

    // Sun position: rises ~6:00 in the east (+x), sets ~19:30 in the west, arcs over the south (ocean)
    const dayT = (this.hour - 6) / 13.5; // 0 sunrise .. 1 sunset
    const elev = Math.sin(dayT * Math.PI) * 62 * (Math.PI / 180);
    const az = Math.PI * (0.5 - dayT); // east -> south -> west
    this.sunDir.set(Math.cos(elev) * Math.sin(az + Math.PI / 2), Math.sin(elev), Math.cos(elev) * Math.cos(az + Math.PI / 2) * 0.6 + 0.35);
    if (dayT < 0 || dayT > 1) this.sunDir.set(this.sunDir.x, Math.min(-0.05, -Math.abs(this.sunDir.y)), this.sunDir.z);
    this.sunDir.normalize();
    const sunH = this.sunDir.y;
    this.night = 1 - smoothstep(-0.12, 0.1, sunH);
    const golden = smoothstep(0.35, 0.02, sunH) * (1 - this.night);

    const u = this.sky.material.uniforms;
    u.turbidity!.value = 4 + this.cloud * 10;
    u.rayleigh!.value = lerp(1.2, 3.2, golden) * (1 - this.cloud * 0.5);
    u.mieCoefficient!.value = 0.004 + this.cloud * 0.02;
    u.mieDirectionalG!.value = 0.85;
    u.sunPosition!.value.copy(this.sunDir).multiplyScalar(1000);
    if (u.cloudCoverage) {
      u.cloudCoverage.value = this.cloud;
    }

    // Lights
    const sunVisible = smoothstep(-0.05, 0.12, sunH);
    const sunColor = new THREE.Color().setHSL(0.09 + 0.04 * (1 - golden), 0.4 + golden * 0.5, 0.65 + 0.2 * (1 - golden));
    this.sun.color.copy(sunColor);
    this.sun.intensity = sunVisible * (2.3 - this.cloud * 1.5);
    this.sun.position.copy(focus).addScaledVector(this.sunDir, 300);
    this.sun.target.position.copy(focus);
    this.sun.castShadow = sunVisible > 0.05;
    this.moonLight.intensity = this.night * 0.35 * (1 - this.cloud * 0.6);
    this.moonLight.position.copy(focus).add(new THREE.Vector3(-150, 300, 100));
    this.moonLight.target = this.sun.target;
    this.hemi.intensity = lerp(0.08, 0.55, 1 - this.night) * (1 - this.cloud * 0.25) + this.cloud * 0.2 * (1 - this.night);
    this.hemi.color.setHSL(0.58, 0.5, lerp(0.35, 0.8, 1 - this.night));
    this.hemi.groundColor.setHSL(0.1, 0.25, lerp(0.05, 0.3, 1 - this.night));

    // Fog colour follows the horizon tint
    const fog = this.scene.fog as THREE.Fog;
    const dayFog = new THREE.Color(0x9ab8d0).lerp(new THREE.Color(0xe8a070), golden * 0.6).lerp(new THREE.Color(0x9a9ea4), this.cloud * 0.7);
    const nightFog = new THREE.Color(0x0a1020);
    fog.color.copy(dayFog).lerp(nightFog, this.night);
    const density = Math.max(this.fogAmt, this.hillsFog);
    fog.near = lerp(260, 20, density);
    fog.far = lerp(this.night > 0.5 ? 1500 : 1900, 260, density);

    // stars
    (this.stars.material as THREE.PointsMaterial).opacity = this.night * (1 - this.cloud) * 0.9;
    this.stars.position.copy(camera.position);
    this.exposure = lerp(1.0, 0.85, golden) + this.night * 0.15;

    // Rain particles follow the camera
    this.rainMesh.visible = this.rain > 0.02;
    if (this.rainMesh.visible) {
      const N = this.rainMesh.count;
      const cam = camera.position;
      const vis = Math.floor(N * this.rain);
      this.rainMesh.count = Math.max(1, vis);
      for (let i = 0; i < vis; i++) {
        let y = this.rainOffsets[i * 3 + 1]! - dt * 22;
        if (y < 0) y += 30;
        this.rainOffsets[i * 3 + 1] = y;
        this._p.set(cam.x + this.rainOffsets[i * 3]!, cam.y - 8 + y, cam.z + this.rainOffsets[i * 3 + 2]!);
        this._q.copy((camera as THREE.PerspectiveCamera).quaternion);
        this._m.compose(this._p, this._q, this._s);
        this.rainMesh.setMatrixAt(i, this._m);
      }
      this.rainMesh.instanceMatrix.needsUpdate = true;
      this.rainMesh.count = N;
      this.rainMesh.count = Math.max(1, vis);
    }

    // The Preetham sky is HDR (values well above 1), so the environment is scaled down hard.
    this.scene.environmentIntensity = lerp(0.32, 0.012, this.night) * (1 - this.cloud * 0.3);
    // Re-render the environment map when the sky changed noticeably
    if (Math.abs(this.hour - this.lastEnvHour) > 0.25 || Math.abs(this.cloud - this.lastEnvCloud) > 0.08) this.updateEnvMap();
  }

  updateEnvMap(): void {
    const u = this.envSky.material.uniforms;
    const s = this.sky.material.uniforms;
    for (const key of ['turbidity', 'rayleigh', 'mieCoefficient', 'mieDirectionalG']) u[key]!.value = s[key]!.value;
    u.sunPosition!.value.copy(s.sunPosition!.value);
    const old = this.envRT;
    this.envRT = this.pmrem.fromScene(this.envScene, 0, 1, 2000);
    this.scene.environment = this.envRT.texture;
    // Night: dim environment reflections so buildings don't glow
    old?.dispose();
    this.lastEnvHour = this.hour;
    this.lastEnvCloud = this.cloud;
  }
}
