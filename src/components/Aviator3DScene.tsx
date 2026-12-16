import { useEffect, useRef } from 'react';
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

interface Aviator3DSceneProps {
  mode: 'hero' | 'flight';
  phase?: 'BETTING' | 'FLYING' | 'CRASHED';
  multiplier?: number;
  className?: string;
}

const _dummyObj = new THREE.Object3D();

function detectSoftwareGl(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function createCloudTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const grad = ctx.createRadialGradient(size / 2, size / 2, 6, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(38, 44, 62, 0.52)');
  grad.addColorStop(0.55, 'rgba(20, 23, 34, 0.25)');
  grad.addColorStop(1, 'rgba(8, 10, 16, 0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function buildAircraftModel(): { group: THREE.Group; flameMesh: THREE.Mesh; engineLight: THREE.PointLight } {
  const group = new THREE.Group();

  const crimsonPaint = new THREE.MeshPhysicalMaterial({
    color: 0xf12e3b,
    metalness: 0.72,
    roughness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.12,
  });

  const darkCarbon = new THREE.MeshStandardMaterial({
    color: 0x161a24,
    metalness: 0.45,
    roughness: 0.58,
  });

  const brushedSilver = new THREE.MeshStandardMaterial({
    color: 0xc5cad3,
    metalness: 0.9,
    roughness: 0.18,
  });

  const cockpitGlass = new THREE.MeshPhysicalMaterial({
    color: 0x0b1222,
    metalness: 0.2,
    roughness: 0.08,
    clearcoat: 1.0,
  });

  // 1. Primary sculpted fuselage (LatheGeometry)
  const fuselagePoints = [
    new THREE.Vector2(0.0, 2.35),
    new THREE.Vector2(0.14, 1.9),
    new THREE.Vector2(0.32, 1.15),
    new THREE.Vector2(0.42, 0.25),
    new THREE.Vector2(0.4, -0.95),
    new THREE.Vector2(0.3, -1.75),
    new THREE.Vector2(0.24, -2.05),
  ];
  const fuselageGeo = new THREE.LatheGeometry(fuselagePoints, 24);
  fuselageGeo.rotateX(Math.PI / 2);
  const fuselage = new THREE.Mesh(fuselageGeo, crimsonPaint);
  fuselage.scale.set(1.12, 0.78, 1.0);
  fuselage.castShadow = true;
  group.add(fuselage);

  // 2. Brushed silver nose cone tip
  const noseGeo = new THREE.ConeGeometry(0.14, 0.58, 20);
  noseGeo.rotateX(Math.PI / 2);
  const nose = new THREE.Mesh(noseGeo, brushedSilver);
  nose.position.set(0, 0, 2.25);
  group.add(nose);

  // 3. Smoked fighter cockpit canopy
  const canopyGeo = new THREE.SphereGeometry(0.27, 20, 14);
  const canopy = new THREE.Mesh(canopyGeo, cockpitGlass);
  canopy.scale.set(0.85, 0.65, 2.45);
  canopy.position.set(0, 0.27, 0.65);
  group.add(canopy);

  // 4. Swept delta main wings (ExtrudeGeometry with bevel)
  const wingShape = new THREE.Shape();
  wingShape.moveTo(0.32, 0.72);
  wingShape.lineTo(2.75, -0.95);
  wingShape.lineTo(2.65, -1.42);
  wingShape.lineTo(0.32, -1.35);
  wingShape.closePath();

  const wingExtrude = new THREE.ExtrudeGeometry(wingShape, {
    depth: 0.06,
    bevelEnabled: true,
    bevelThickness: 0.025,
    bevelSize: 0.025,
    bevelSegments: 2,
  });
  wingExtrude.rotateX(-Math.PI / 2);

  const rightWing = new THREE.Mesh(wingExtrude, crimsonPaint);
  rightWing.position.set(0, -0.02, 0);
  rightWing.castShadow = true;
  group.add(rightWing);

  const leftWing = rightWing.clone();
  leftWing.scale.x = -1;
  group.add(leftWing);

  // 5. Silver wing-edge leading trim
  const trimGeo = new THREE.BoxGeometry(2.65, 0.04, 0.08);
  const rightTrim = new THREE.Mesh(trimGeo, brushedSilver);
  rightTrim.position.set(1.48, 0.02, -0.18);
  rightTrim.rotation.y = 0.61;
  group.add(rightTrim);

  const leftTrim = new THREE.Mesh(trimGeo, brushedSilver);
  leftTrim.position.set(-1.48, 0.02, -0.18);
  leftTrim.rotation.y = -0.61;
  group.add(leftTrim);

  // 6. Dual canted carbon vertical tail fins
  const finShape = new THREE.Shape();
  finShape.moveTo(0, 0);
  finShape.lineTo(0.75, 0);
  finShape.lineTo(1.12, 0.92);
  finShape.lineTo(0.68, 0.92);
  finShape.closePath();
  const finGeo = new THREE.ExtrudeGeometry(finShape, {
    depth: 0.04,
    bevelEnabled: true,
    bevelThickness: 0.015,
    bevelSize: 0.015,
    bevelSegments: 1,
  });
  finGeo.rotateY(Math.PI / 2);

  const rightFin = new THREE.Mesh(finGeo, darkCarbon);
  rightFin.position.set(0.34, 0.14, -1.0);
  rightFin.rotation.z = -0.34;
  group.add(rightFin);

  const leftFin = new THREE.Mesh(finGeo, darkCarbon);
  leftFin.position.set(-0.38, 0.14, -1.0);
  leftFin.rotation.z = 0.34;
  group.add(leftFin);

  // 7. Side air intake nacelles
  const intakeGeo = new THREE.BoxGeometry(0.24, 0.24, 1.35);
  const rightIntake = new THREE.Mesh(intakeGeo, darkCarbon);
  rightIntake.position.set(0.46, -0.04, 0.15);
  group.add(rightIntake);

  const leftIntake = new THREE.Mesh(intakeGeo, darkCarbon);
  leftIntake.position.set(-0.46, -0.04, 0.15);
  group.add(leftIntake);

  // 8. Exhaust nozzle ring + glowing afterburner plume
  const nozzleGeo = new THREE.CylinderGeometry(0.23, 0.27, 0.36, 20);
  nozzleGeo.rotateX(Math.PI / 2);
  const nozzle = new THREE.Mesh(nozzleGeo, darkCarbon);
  nozzle.position.set(0, 0, -2.05);
  group.add(nozzle);

  const flameGeo = new THREE.ConeGeometry(0.21, 1.7, 16);
  flameGeo.rotateX(-Math.PI / 2);
  const flameMat = new THREE.MeshBasicMaterial({
    color: 0xff3b47,
    transparent: true,
    opacity: 0.88,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const flameMesh = new THREE.Mesh(flameGeo, flameMat);
  flameMesh.position.set(0, 0, -3.0);
  group.add(flameMesh);

  const engineLight = new THREE.PointLight(0xf12e3b, 6, 12, 2);
  engineLight.position.set(0, 0, -2.6);
  group.add(engineLight);

  return { group, flameMesh, engineLight };
}

export default function Aviator3DScene({
  mode,
  phase = 'FLYING',
  multiplier = 1.0,
  className = '',
}: Aviator3DSceneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const liveStateRef = useRef({ phase, multiplier, mode });
  liveStateRef.current = { phase, multiplier, mode };

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareGl();
    const width = container.clientWidth || 800;
    const height = container.clientHeight || 480;

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x080a10);
    scene.fog = new THREE.FogExp2(0x080a10, mode === 'hero' ? 0.032 : 0.028);

    const camera = new THREE.PerspectiveCamera(42, width / height, 0.1, 150);
    camera.position.set(mode === 'hero' ? 4.8 : 0.4, mode === 'hero' ? 1.8 : 1.3, mode === 'hero' ? 8.2 : 8.8);

    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
      alpha: false,
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.12;
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    // Studio RoomEnvironment reflection map
    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const envTexture = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = envTexture;
    pmremGenerator.dispose();

    // Balanced warm/cool 3-point aviation lighting rig
    const hemiLight = new THREE.HemisphereLight(0x8aa2c8, 0x10131c, 0.85);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff1e6, 2.1);
    keyLight.position.set(8, 10, 6);
    keyLight.castShadow = !isSoftwareGl;
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xf12e3b, 1.8);
    rimLight.position.set(-7, 2, -6);
    scene.add(rimLight);

    // Build Hero/Flight Aircraft
    const { group: aircraft, flameMesh, engineLight } = buildAircraftModel();
    if (mode === 'hero') {
      aircraft.rotation.set(-0.14, 0.58, -0.22);
      aircraft.position.set(1.1, 0.2, 0);
    } else {
      aircraft.rotation.set(0, Math.PI / 2, 0);
      aircraft.scale.setScalar(0.72);
      aircraft.position.set(-3.2, -1.6, 0);
    }
    scene.add(aircraft);

    // Atmospheric cloud banks (billboarded planes with radial cloud texture)
    const cloudTex = createCloudTexture();
    const cloudMat = new THREE.MeshBasicMaterial({
      map: cloudTex,
      transparent: true,
      depthWrite: false,
      opacity: 0.72,
    });
    const cloudGeo = new THREE.PlaneGeometry(8.5, 4.8);
    const clouds: { mesh: THREE.Mesh; speed: number }[] = [];
    const cloudCount = 26;
    for (let i = 0; i < cloudCount; i++) {
      const mesh = new THREE.Mesh(cloudGeo, cloudMat);
      mesh.position.set(
        (Math.random() - 0.5) * 32,
        (Math.random() - 0.5) * 10 - 1.5,
        -4 - Math.random() * 24,
      );
      mesh.scale.setScalar(0.8 + Math.random() * 1.4);
      scene.add(mesh);
      clouds.push({ mesh, speed: 1.8 + Math.random() * 3.4 });
    }

    // Atmospheric speed particles via InstancedMesh (zero draw-call bloat)
    const particleCount = 140;
    const streakGeo = new THREE.BoxGeometry(0.03, 0.03, 0.75);
    const streakMat = new THREE.MeshBasicMaterial({
      color: 0xc5cad3,
      transparent: true,
      opacity: 0.35,
    });
    const streaks = new THREE.InstancedMesh(streakGeo, streakMat, particleCount);
    streaks.frustumCulled = false;
    const streakCoords = Array.from({ length: particleCount }, () => ({
      x: (Math.random() - 0.5) * 26,
      y: (Math.random() - 0.5) * 14,
      z: (Math.random() - 0.5) * 26,
      speed: 8 + Math.random() * 14,
    }));
    scene.add(streaks);

    // Flight trajectory curve ribbon (only in flight mode)
    const trailPointsCount = 36;
    const trailPositions = new Float32Array(trailPointsCount * 3);
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.BufferAttribute(trailPositions, 3));
    const trailMat = new THREE.LineBasicMaterial({ color: 0xf12e3b, transparent: true, opacity: 0.92 });
    const trailLine = new THREE.Line(trailGeo, trailMat);
    if (mode === 'flight') {
      scene.add(trailLine);
    }

    // Subtle pointer parallax for Hero mode
    const pointer = { x: 0, y: 0 };
    const onPointerMove = (e: PointerEvent) => {
      if (mode !== 'hero') return;
      pointer.x = (e.clientX / window.innerWidth - 0.5) * 2;
      pointer.y = (e.clientY / window.innerHeight - 0.5) * 2;
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });

    const resizeObserver = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const w = Math.max(200, entry.contentRect.width);
        const h = Math.max(160, entry.contentRect.height);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        renderer.setSize(w, h);
      }
    });
    resizeObserver.observe(container);

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    const clock = new THREE.Clock();
    let frameId = 0;
    let disposed = false;

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) return;
        const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (state === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const tick = () => {
      if (disposed) return;
      const delta = Math.min(clock.getDelta(), 0.1);
      const elapsed = clock.getElapsedTime();
      const st = liveStateRef.current;

      // Engine afterburner pulse
      const thrustScale = 0.85 + Math.sin(elapsed * 28) * 0.22;
      flameMesh.scale.set(1, 1, st.phase === 'CRASHED' ? 2.1 : thrustScale);
      engineLight.intensity = 5.5 + Math.sin(elapsed * 24) * 1.4;

      // Move clouds
      const cloudMultiplier = st.mode === 'flight' && st.phase === 'FLYING' ? 2.2 : 1.0;
      for (const c of clouds) {
        c.mesh.position.x -= c.speed * delta * cloudMultiplier;
        if (c.mesh.position.x < -18) {
          c.mesh.position.x = 18;
          c.mesh.position.y = (Math.random() - 0.5) * 9 - 1.2;
        }
      }

      // Move atmospheric speed streaks
      for (let i = 0; i < particleCount; i++) {
        const p = streakCoords[i];
        if (st.mode === 'hero') {
          p.z += p.speed * delta;
          if (p.z > 13) p.z = -13;
          _dummyObj.rotation.set(0, 0, 0);
        } else {
          p.x -= p.speed * delta * (st.phase === 'FLYING' ? 1.5 : 0.45);
          if (p.x < -13) p.x = 13;
          _dummyObj.rotation.set(0, Math.PI / 2, 0);
        }
        _dummyObj.position.set(p.x, p.y, p.z);
        _dummyObj.updateMatrix();
        streaks.setMatrixAt(i, _dummyObj.matrix);
      }
      streaks.instanceMatrix.needsUpdate = true;

      if (st.mode === 'hero') {
        aircraft.position.y = 0.25 + Math.sin(elapsed * 1.35) * 0.28;
        aircraft.position.x = THREE.MathUtils.damp(aircraft.position.x, 1.35 - pointer.x * 0.5, 3, delta);
        aircraft.rotation.z = THREE.MathUtils.damp(
          aircraft.rotation.z,
          -0.2 + Math.sin(elapsed * 0.8) * 0.08 - pointer.x * 0.14,
          3,
          delta,
        );
        aircraft.rotation.x = THREE.MathUtils.damp(
          aircraft.rotation.x,
          -0.12 + pointer.y * 0.08,
          3,
          delta,
        );
        camera.position.x = THREE.MathUtils.damp(camera.position.x, 4.6 + pointer.x * 0.75, 2.5, delta);
        camera.position.y = THREE.MathUtils.damp(camera.position.y, 1.7 - pointer.y * 0.45, 2.5, delta);
        camera.lookAt(0.4, 0.1, 0);
      } else {
        // Flight mode synced to live Aviator round phase & multiplier
        let targetX = -3.4;
        let targetY = -1.75;
        let targetPitch = 0.05;

        if (st.phase === 'BETTING') {
          targetX = -3.6;
          targetY = -1.8 + Math.sin(elapsed * 2.5) * 0.08;
          targetPitch = 0.04;
        } else if (st.phase === 'FLYING') {
          const progress = Math.min(1, Math.log(Math.max(1, st.multiplier)) / Math.log(12));
          targetX = -3.4 + progress * 6.4;
          targetY = -1.75 + Math.pow(progress, 0.82) * 3.55 + Math.sin(elapsed * 3.5) * 0.12;
          targetPitch = 0.16 + progress * 0.24;
        } else if (st.phase === 'CRASHED') {
          targetX = 11.5;
          targetY = 5.5;
          targetPitch = 0.45;
        }

        const dampRate = st.phase === 'CRASHED' ? 3.5 : 5.5;
        aircraft.position.x = THREE.MathUtils.damp(aircraft.position.x, targetX, dampRate, delta);
        aircraft.position.y = THREE.MathUtils.damp(aircraft.position.y, targetY, dampRate, delta);
        aircraft.rotation.set(0, Math.PI / 2, 0);
        aircraft.rotation.x = THREE.MathUtils.damp(aircraft.rotation.x, -targetPitch, 5, delta);

        // Update exponential curve trail beneath the aircraft
        const posAttr = trailGeo.attributes.position as THREE.BufferAttribute;
        const startX = -3.8;
        const startY = -1.9;
        const endX = Math.min(aircraft.position.x, 4.5);
        const endY = Math.min(aircraft.position.y, 2.3);
        for (let i = 0; i < trailPointsCount; i++) {
          const t = i / (trailPointsCount - 1);
          const x = THREE.MathUtils.lerp(startX, endX, t);
          const y = startY + (endY - startY) * Math.pow(t, 1.55);
          posAttr.setXYZ(i, x, y, -0.15);
        }
        posAttr.needsUpdate = true;
        trailLine.visible = st.phase === 'FLYING';

        camera.lookAt(0, 0.1, 0);
      }

      renderer.render(scene, camera);
      if (isSoftwareGl) {
        afterDraw(tick);
      } else {
        frameId = requestAnimationFrame(tick);
      }
    };

    tick();

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      clearTimeout(frameId);
      resizeObserver.disconnect();
      window.removeEventListener('pointermove', onPointerMove);
      envTexture.dispose();
      cloudTex.dispose();
      cloudGeo.dispose();
      cloudMat.dispose();
      streakGeo.dispose();
      streakMat.dispose();
      trailGeo.dispose();
      trailMat.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, [mode]);

  return (
    <div
      ref={containerRef}
      className={`relative w-full h-full overflow-hidden bg-[#080A10] ${className}`}
      aria-label="AVIATOR X 3D Flight Canvas"
    />
  );
}
