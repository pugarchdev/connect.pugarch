"use client";

import { useEffect, useRef } from "react";
import * as THREE from "three";

interface ThreeBackgroundProps {
  className?: string;
}

export default function ThreeBackground({ className = "" }: ThreeBackgroundProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    const width = container.clientWidth || window.innerWidth / 2;
    const height = container.clientHeight || window.innerHeight;

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(55, width / height, 0.1, 1000);
    camera.position.z = 38;

    const renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      powerPreference: "high-performance",
    });
    renderer.setSize(width, height);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.setClearColor(0x000000, 0);
    container.appendChild(renderer.domElement);

    // Interactive pointer state (normalized -1 to 1)
    const pointer = { x: 0, y: 0, targetX: 0, targetY: 0 };
    let pulseIntensity = 0;

    // 1. Minimalist Orbital Rings (subtle, positioned cleanly in depth)
    const coreGroup = new THREE.Group();
    coreGroup.position.set(10, 4, -12);

    const ringGeo1 = new THREE.TorusGeometry(9.5, 0.035, 16, 100);
    const ringMat1 = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.14,
    });
    const outerMesh = new THREE.Mesh(ringGeo1, ringMat1);
    outerMesh.rotation.x = Math.PI / 3;
    coreGroup.add(outerMesh);

    const ringGeo2 = new THREE.TorusGeometry(6.5, 0.025, 16, 80);
    const ringMat2 = new THREE.MeshBasicMaterial({
      color: 0x34d399,
      transparent: true,
      opacity: 0.12,
    });
    const innerMesh = new THREE.Mesh(ringGeo2, ringMat2);
    innerMesh.rotation.y = Math.PI / 4;
    coreGroup.add(innerMesh);

    scene.add(coreGroup);

    // Soft radial glow texture for clean circular particles
    const glowCanvas = document.createElement("canvas");
    glowCanvas.width = 32;
    glowCanvas.height = 32;
    const ctx = glowCanvas.getContext("2d");
    if (ctx) {
      const grad = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
      grad.addColorStop(0, "rgba(255,255,255,1)");
      grad.addColorStop(0.4, "rgba(255,255,255,0.6)");
      grad.addColorStop(1, "rgba(255,255,255,0)");
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, 32, 32);
    }
    const particleTexture = new THREE.CanvasTexture(glowCanvas);

    // 2. Clean Interactive Particle Network
    const particleCount = 55;
    const positions = new Float32Array(particleCount * 3);
    const velocities: { x: number; y: number; z: number }[] = [];
    const baseColors = new Float32Array(particleCount * 3);

    const colorSky = new THREE.Color(0x38bdf8);
    const colorCyan = new THREE.Color(0x06b6d4);
    const colorEmerald = new THREE.Color(0x34d399);

    for (let i = 0; i < particleCount; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 48;
      positions[i * 3 + 1] = (Math.random() - 0.5) * 40;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 20;

      velocities.push({
        x: (Math.random() - 0.5) * 0.028,
        y: (Math.random() - 0.5) * 0.028,
        z: (Math.random() - 0.5) * 0.015,
      });

      const c = i % 5 === 0 ? colorEmerald : i % 2 === 0 ? colorSky : colorCyan;
      baseColors[i * 3] = c.r;
      baseColors[i * 3 + 1] = c.g;
      baseColors[i * 3 + 2] = c.b;
    }

    const particleGeo = new THREE.BufferGeometry();
    particleGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    particleGeo.setAttribute("color", new THREE.BufferAttribute(baseColors, 3));

    const particleMat = new THREE.PointsMaterial({
      size: 0.65,
      map: particleTexture,
      vertexColors: true,
      transparent: true,
      opacity: 0.75,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    });

    const particles = new THREE.Points(particleGeo, particleMat);
    scene.add(particles);

    // 3. Dynamic Connection Lines between nearby particles
    const maxConnections = particleCount * particleCount;
    const linePositions = new Float32Array(maxConnections * 3);
    const lineColors = new Float32Array(maxConnections * 3);

    const lineGeo = new THREE.BufferGeometry();
    lineGeo.setAttribute(
      "position",
      new THREE.BufferAttribute(linePositions, 3).setUsage(THREE.DynamicDrawUsage)
    );
    lineGeo.setAttribute(
      "color",
      new THREE.BufferAttribute(lineColors, 3).setUsage(THREE.DynamicDrawUsage)
    );

    const lineMat = new THREE.LineBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity: 0.18,
      blending: THREE.AdditiveBlending,
    });

    const lines = new THREE.LineSegments(lineGeo, lineMat);
    scene.add(lines);

    // Pointer & click listeners on window so movement works smoothly across the whole panel
    const handlePointerMove = (e: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      const relX = (e.clientX - rect.left) / rect.width;
      const relY = (e.clientY - rect.top) / rect.height;
      pointer.targetX = Math.max(-1.5, Math.min(1.5, relX * 2 - 1));
      pointer.targetY = Math.max(-1.5, Math.min(1.5, -(relY * 2 - 1)));
    };

    const handlePointerDown = () => {
      pulseIntensity = 1.0;
    };

    window.addEventListener("pointermove", handlePointerMove, { passive: true });
    container.addEventListener("pointerdown", handlePointerDown);

    // Resize handling
    const handleResize = () => {
      if (!container) return;
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w === 0 || h === 0) return;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };

    const resizeObserver = new ResizeObserver(handleResize);
    resizeObserver.observe(container);

    // Animation loop
    let animationFrameId: number;
    const clock = new THREE.Clock();

    const animate = () => {
      animationFrameId = requestAnimationFrame(animate);
      const elapsed = clock.getElapsedTime();

      // Smoothly interpolate pointer
      pointer.x += (pointer.targetX - pointer.x) * 0.06;
      pointer.y += (pointer.targetY - pointer.y) * 0.06;
      pulseIntensity *= 0.94;

      // Camera parallax
      camera.position.x = pointer.x * 3.5;
      camera.position.y = pointer.y * 2.5;
      camera.lookAt(0, 0, 0);

      // Rotate geometric core + react to pointer
      outerMesh.rotation.x = elapsed * 0.12 + pointer.y * 0.35;
      outerMesh.rotation.y = elapsed * 0.18 + pointer.x * 0.35;
      innerMesh.rotation.x = -elapsed * 0.22 - pointer.y * 0.45;
      innerMesh.rotation.y = -elapsed * 0.16 + pointer.x * 0.45;

      const coreScale = 1 + pulseIntensity * 0.14 + Math.sin(elapsed * 1.5) * 0.025;
      coreGroup.scale.setScalar(coreScale);

      // Update particle positions & cursor interaction
      const posAttr = particleGeo.getAttribute("position") as THREE.BufferAttribute;
      const posArray = posAttr.array as Float32Array;
      const cursorWorldX = pointer.x * 20;
      const cursorWorldY = pointer.y * 16;

      for (let i = 0; i < particleCount; i++) {
        const ix = i * 3;
        const iy = i * 3 + 1;
        const iz = i * 3 + 2;

        posArray[ix] += velocities[i].x;
        posArray[iy] += velocities[i].y;
        posArray[iz] += velocities[i].z;

        // Gentle boundary wrap/bounce
        if (posArray[ix] > 24 || posArray[ix] < -24) velocities[i].x *= -1;
        if (posArray[iy] > 20 || posArray[iy] < -20) velocities[i].y *= -1;
        if (posArray[iz] > 10 || posArray[iz] < -10) velocities[i].z *= -1;

        // Cursor repulsion/attraction ripple
        const dx = posArray[ix] - cursorWorldX;
        const dy = posArray[iy] - cursorWorldY;
        const distSq = dx * dx + dy * dy;
        if (distSq < 64 && distSq > 0.01) {
          const force = (1 - Math.sqrt(distSq) / 8) * (0.08 + pulseIntensity * 0.25);
          posArray[ix] += (dx / Math.sqrt(distSq)) * force;
          posArray[iy] += (dy / Math.sqrt(distSq)) * force;
        }
      }
      posAttr.needsUpdate = true;

      // Update connection lines
      let vertexIndex = 0;
      const connectionDist = 8.2 + pulseIntensity * 2.5;
      const connectionDistSq = connectionDist * connectionDist;

      for (let i = 0; i < particleCount; i++) {
        const ix = i * 3;
        for (let j = i + 1; j < particleCount; j++) {
          const jx = j * 3;
          const dx = posArray[ix] - posArray[jx];
          const dy = posArray[ix + 1] - posArray[jx + 1];
          const dz = posArray[ix + 2] - posArray[jx + 2];
          const dSq = dx * dx + dy * dy + dz * dz;

          if (dSq < connectionDistSq) {
            const alpha = 1 - Math.sqrt(dSq) / connectionDist;
            linePositions[vertexIndex] = posArray[ix];
            linePositions[vertexIndex + 1] = posArray[ix + 1];
            linePositions[vertexIndex + 2] = posArray[ix + 2];

            linePositions[vertexIndex + 3] = posArray[jx];
            linePositions[vertexIndex + 4] = posArray[jx + 1];
            linePositions[vertexIndex + 5] = posArray[jx + 2];

            lineColors[vertexIndex] = 0.22 * alpha;
            lineColors[vertexIndex + 1] = 0.74 * alpha;
            lineColors[vertexIndex + 2] = 0.97 * alpha;

            lineColors[vertexIndex + 3] = 0.22 * alpha;
            lineColors[vertexIndex + 4] = 0.74 * alpha;
            lineColors[vertexIndex + 5] = 0.97 * alpha;

            vertexIndex += 6;
          }
        }
      }

      lineGeo.setDrawRange(0, vertexIndex / 3);
      (lineGeo.getAttribute("position") as THREE.BufferAttribute).needsUpdate = true;
      (lineGeo.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;

      renderer.render(scene, camera);
    };

    animate();

    return () => {
      cancelAnimationFrame(animationFrameId);
      window.removeEventListener("pointermove", handlePointerMove);
      container.removeEventListener("pointerdown", handlePointerDown);
      resizeObserver.disconnect();
      particleGeo.dispose();
      particleMat.dispose();
      particleTexture.dispose();
      lineGeo.dispose();
      lineMat.dispose();
      ringGeo1.dispose();
      ringMat1.dispose();
      ringGeo2.dispose();
      ringMat2.dispose();
      renderer.dispose();
      if (renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div
      ref={containerRef}
      className={`pointer-events-auto ${className}`}
      aria-hidden="true"
    />
  );
}
