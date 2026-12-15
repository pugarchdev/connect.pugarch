"use client";

import React, { useEffect, useRef } from "react";
import * as THREE from "three";

interface MaintenanceThreeSceneProps {
  status: "idle" | "checking" | "healthy" | "maintenance" | "offline";
}

export default function MaintenanceThreeScene({
  status,
}: MaintenanceThreeSceneProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const statusRef = useRef(status);

  useEffect(() => {
    statusRef.current = status;
  }, [status]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let renderer: THREE.WebGLRenderer | null = null;
    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        powerPreference: "high-performance",
      });
    } catch {
      return;
    }

    const scene = new THREE.Scene();
    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;

    const camera = new THREE.PerspectiveCamera(48, width / height, 0.1, 100);
    camera.position.set(0, 0.2, 6.2);

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(width, height);
    container.appendChild(renderer.domElement);

    // Lighting
    const ambientLight = new THREE.AmbientLight(0x94a3b8, 0.8);
    scene.add(ambientLight);

    const keyLight = new THREE.PointLight(0x38bdf8, 4.5, 20);
    keyLight.position.set(3.5, 3, 4);
    scene.add(keyLight);

    const rimLight = new THREE.PointLight(0x818cf8, 3.5, 20);
    rimLight.position.set(-4, -2.5, 3);
    scene.add(rimLight);

    // Orbiting gyroscope rings rig
    const rig = new THREE.Group();
    scene.add(rig);

    // 3 Orbiting gyroscope rings
    const ring1Mat = new THREE.MeshBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.55,
    });
    const ring1 = new THREE.Mesh(
      new THREE.TorusGeometry(1.75, 0.018, 16, 100),
      ring1Mat,
    );
    ring1.rotation.x = Math.PI / 3;
    rig.add(ring1);

    const ring2Mat = new THREE.MeshBasicMaterial({
      color: 0x818cf8,
      transparent: true,
      opacity: 0.4,
    });
    const ring2 = new THREE.Mesh(
      new THREE.TorusGeometry(2.15, 0.014, 16, 100),
      ring2Mat,
    );
    ring2.rotation.y = Math.PI / 4;
    ring2.rotation.x = -Math.PI / 5;
    rig.add(ring2);

    const ring3Mat = new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.25,
    });
    const ring3 = new THREE.Mesh(
      new THREE.TorusGeometry(2.55, 0.01, 16, 120),
      ring3Mat,
    );
    ring3.rotation.z = Math.PI / 6;
    ring3.rotation.y = -Math.PI / 3;
    rig.add(ring3);

    // Orbiting satellite nodes
    const nodeGroup = new THREE.Group();
    const nodeGeo = new THREE.SphereGeometry(0.055, 16, 16);
    const nodeMat = new THREE.MeshBasicMaterial({ color: 0x7dd3fc });
    for (let i = 0; i < 6; i++) {
      const angle = (i / 6) * Math.PI * 2;
      const node = new THREE.Mesh(nodeGeo, nodeMat);
      node.position.set(
        Math.cos(angle) * 2.15,
        Math.sin(angle * 2) * 0.45,
        Math.sin(angle) * 2.15,
      );
      nodeGroup.add(node);
    }
    rig.add(nodeGroup);

    // Starfield particles
    const particleCount = 420;
    const positions = new Float32Array(particleCount * 3);
    for (let i = 0; i < particleCount; i++) {
      positions[i * 3] = (Math.random() - 0.5) * 18;
      positions[i * 3 + 1] = (Math.random() - 0.5) * 12;
      positions[i * 3 + 2] = (Math.random() - 0.5) * 12 - 2;
    }
    const particleGeo = new THREE.BufferGeometry();
    particleGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    const particleMat = new THREE.PointsMaterial({
      color: 0x93c5fd,
      size: 0.035,
      transparent: true,
      opacity: 0.65,
    });
    const particles = new THREE.Points(particleGeo, particleMat);
    scene.add(particles);

    // Pointer parallax
    const pointer = { x: 0, y: 0 };
    const handlePointerMove = (e: PointerEvent) => {
      pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
      pointer.y = -(e.clientY / window.innerHeight) * 2 + 1;
    };
    window.addEventListener("pointermove", handlePointerMove, { passive: true });

    // Resize handling
    const handleResize = () => {
      if (!container || !renderer) return;
      const w = container.clientWidth || window.innerWidth;
      const h = container.clientHeight || window.innerHeight;
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h);
    };
    window.addEventListener("resize", handleResize);

    const clock = new THREE.Clock();
    let rafId = 0;
    const targetColor = new THREE.Color(0x38bdf8);

    const animate = () => {
      rafId = requestAnimationFrame(animate);
      const dt = Math.min(clock.getDelta(), 0.05);
      const elapsed = clock.getElapsedTime();
      const cur = statusRef.current;

      const speedMult = cur === "checking" ? 2.4 : cur === "healthy" ? 1.5 : 1.0;

      if (cur === "healthy") {
        targetColor.setHex(0x10b981);
      } else if (cur === "offline") {
        targetColor.setHex(0xf59e0b);
      } else {
        targetColor.setHex(0x38bdf8);
      }

      ring1Mat.color.lerp(targetColor, 0.08);
      keyLight.color.lerp(targetColor, 0.08);

      ring1.rotation.z += dt * 0.55 * speedMult;
      ring2.rotation.z -= dt * 0.42 * speedMult;
      ring3.rotation.x += dt * 0.28 * speedMult;

      nodeGroup.rotation.y += dt * 0.5 * speedMult;
      nodeGroup.rotation.x = Math.sin(elapsed * 0.6) * 0.18;

      particles.rotation.y += dt * 0.03;
      particles.rotation.x = Math.sin(elapsed * 0.2) * 0.05;

      // Smooth pointer parallax
      rig.position.x += (pointer.x * 0.35 - rig.position.x) * 0.05;
      rig.position.y += (pointer.y * 0.25 - rig.position.y) * 0.05;
      rig.rotation.y += (pointer.x * 0.25 - rig.rotation.y) * 0.04;
      rig.rotation.x += (-pointer.y * 0.2 - rig.rotation.x) * 0.04;

      renderer!.render(scene, camera);
    };

    animate();

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener("pointermove", handlePointerMove);
      window.removeEventListener("resize", handleResize);
      ring1.geometry.dispose();
      ring1Mat.dispose();
      ring2.geometry.dispose();
      ring2Mat.dispose();
      ring3.geometry.dispose();
      ring3Mat.dispose();
      nodeGeo.dispose();
      nodeMat.dispose();
      particleGeo.dispose();
      particleMat.dispose();
      renderer?.dispose();
      if (renderer?.domElement && renderer.domElement.parentNode === container) {
        container.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div
      ref={containerRef}
      aria-hidden="true"
      className="pointer-events-none fixed inset-0 z-0"
    />
  );
}
